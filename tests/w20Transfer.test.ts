import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {Records} from '../desktop/records'
import {initializeOrg} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import {OrganizationQuestion} from '../desktop/organizationQuestion'
import type {PlanEdit,PlanModel} from '../shared/plan'
import {memoryPipe} from './w20ContextQuestion'

const chosen='保留虚构字段顺序',other='另一条不选的答复',memory='任职规则只供原问答',privateText='未发送的成员私聊'
type Example=Awaited<ReturnType<typeof example>>

/** 每例创建独占新根。只用内存守卫和模拟答复，原任职、核对、持久化和分工均经过实际业务入口。 */
async function example(t:TestContext,state:'completed'|'unknown'|'long'='completed'){
  const root=mkdtempSync(join(tmpdir(),'w20-answer-'))
  const records=new Records(root,{initialize:initializeOrg}),{db}=records
  const org=new OrganizationService(db)
  let view=org.handle({op:'open',requestId:randomUUID()}).view!
  /** 任职取得的新修订只用于后续请求，原选择仍带最初版本以测试失效。 */
  function change(op:string,data:object){
    const result=org.handle({op,requestId:randomUUID(),scopeId:view.scope.id,revision:view.scope.revision,...data})
    assert.ok(!result.error&&result.view)
    view=result.view
  }
  change('project',{name:'虚构导出',botId:'research',skills:['项目跟进'],engine:'Codex',selection:[]})
  change('appoint',{botName:'小舟',skills:['代码复核','项目跟进'],engine:'Codex'})
  const {termId,leadRevision}=view.terms[0],postId=view.scope.leadId!,scopeId=view.scope.id
  const reviewer=view.posts.find(p=>p.id!==postId)!.id
  change('draft',{postId,body:privateText,override:''})
  change('remember',{postId,body:memory})
  const rule=view.posts.find(p=>p.id===postId)!.memories[0].id
  let pipe=memoryPipe()
  const driver=new OrganizationQuestion(org,records,true,()=>pipe.pipe)
  t.after(()=>{driver.close();if(db.isOpen)db.close()})
  const address=()=>({scopeId,revision:view.scope.revision,termId,postId,leadRevision})
  // 题面、引用、普通私聊与两份答案均不同，避免用题面或最后一条误充所选结果。
  for(const [i,text] of [chosen,state==='long'?'甲'.repeat(8001):other].entries()){
    change('draft',{postId,termId,leadRevision,body:'本次不带入的题面'+i,override:''})
    pipe=memoryPipe()
    assert.equal(driver.handle({op:'verify',address:address(),selected:[rule]}).state,'checking')
    await setImmediate()
    const ready=driver.handle({op:'status',address:address()})
    assert.ok(ready.state==='ready')
    pipe.frames.push(pipe.guard())
    const unknown=i===1&&state==='unknown'
    // 正常帧必须先有守卫与计量。缺计量模拟真实失联，不能只推送正文绕过原生接收规则。
    if(!unknown)pipe.frames.push({op:'meter',status:200,elapsedMs:22,requestBytes:100,responseBytes:text.length,tokens:null},
      {op:'answer',answer:{text,citations:[1]}})
    assert.equal(driver.handle({op:'send',address:address(),ticket:ready.ticket,fictional:true}).state,'busy')
    await setImmediate()
    assert.equal(driver.handle({op:'status',address:address()}).state,unknown?'unknown':'completed')
  }
  /** 每次重新浏览只使用当页新号。生产历史倒序，选择较早的定稿而不是最近的一条。 */
  function history(){
    const history=driver.handle({op:'history',address:address()})
    assert.ok(history.state==='history'&&history.items.length===2&&history.choices?.[1])
    const select={kind:'answer',entry:'project',scopeId,address:address(),ticket:history.choices[1]}
    return {history,select}
  }
  return {db,org,scopeId,reviewer,postId,root,history,driver,change,address}
}

/** 仿照进程桥返回独立副本，拒绝测试通过直接修改服务对象绕开严格契约。 */
function plan(org:OrganizationService,command:object,requestId:string=randomUUID()){
  return structuredClone(org.handle({op:'plan',requestId,command}))
}

/** 只回传当前方案号和版本。真实确认只带核对号，不带验证、任职或执行依据。 */
function edit(m:PlanModel,edit:PlanEdit){
  const {sessionId,draftId,baseVersion,revision}=m
  return {kind:'edit',scopeId:m.context.scope.id,sessionId,draftId,baseVersion,revision,edit}
}

/** 打开第一条，手动添加独立复核，仅第二步覆盖引擎。原规则、私聊、题面和其他记录不得出现在服务投影。 */
function prepare(h:Example){
  const {select}=h.history()
  const model=plan(h.org,select).plan?.model
  assert.ok(model?.source?.state==='available'&&model.source.text===chosen&&model.source.leadRevision===1)
  assert.equal(model.form.goal,'')
  const [first]=model.form.steps
  assert.equal(first.input,chosen)
  assert.equal(first.override,'')
  assert.deepEqual(first.resourceIds,[])
  for(const text of [memory,other,'题面',privateText])assert.ok(!JSON.stringify(model).includes(text))
  assert.equal(model.form.proposer.role,'lead')
  model.form.goal='核对导出文案'
  model.form.acceptance='列出差异'
  model.form.steps.push({...first,key:randomUUID(),title:'独立核对',input:'只检查字段',postId:h.reviewer,skill:'代码复核',
    override:'Antigravity',requiresDelivery:false,independent:true,dependsOn:[first.key]})
  return model
}

/** 仅检查本次隔离库。转入、保存和预览不得创建活动工作或队列，确认后也不能启动。 */
function counts(h:Example,n:number){
  const count=(name:string)=>h.db.prepare('SELECT count(*) n FROM '+name).get()?.n
  assert.equal(count('plan_versions'),n)
  assert.equal(count('lead_tasks'),n)
  assert.equal(count('org_work'),2*n)
  assert.equal(count('queue_items'),2*n)
  for(const table of ['queue_attempts','queue_calls','task_runs','attempts'])assert.equal(count(table),0)
}

test('T03 选择较早定稿跨保存和确认回查，独立复核单次覆盖，重开仍有原件',async t=>{
  const h=await example(t)
  counts(h,0)
  const first=prepare(h)
  assert.equal(h.db.prepare('SELECT count(*) n FROM plan_drafts').get()?.n,0)
  const saved=plan(h.org,edit(first,{kind:'save',form:first.form})).plan?.model!
  assert.ok(saved.revision)
  plan(h.org,{kind:'close',sessionId:saved.sessionId})
  const reopen=plan(h.org,{kind:'open',entry:'hub',scopeId:h.scopeId,draftId:saved.draftId}).plan?.model!
  assert.deepEqual(reopen.source,first.source)
  const checked=plan(h.org,edit(reopen,{kind:'review',form:reopen.form})).plan?.model!
  counts(h,0)
  assert.ok(checked.reviewId&&checked.review)
  for(const key of [memory,other,privateText,'题面'])assert.ok(!JSON.stringify(checked.review).includes(key))
  const command=edit(checked,{kind:'confirm',reviewId:checked.reviewId}),id=randomUUID()
  const confirmed=plan(h.org,command,id)
  assert.ok(confirmed.plan?.taskId)
  assert.deepEqual(plan(h.org,command,id),confirmed)
  counts(h,1)
  // 出处关联不附带执行资格。仅在正式输入和执行来源里出现选中的第一条答复。
  const rows=h.db.prepare("SELECT body,json_extract(source,'$.engine') engine FROM queue_items ORDER BY ordinal").all()
  assert.deepEqual(rows.map(r=>[r.body,r.engine]),[[chosen,'Codex'],['只检查字段','Antigravity']])
  const next=plan(h.org,{kind:'new',entry:'project',scopeId:h.scopeId,postId:h.reviewer,body:'下一项'}).plan?.model!
  assert.equal(next.form.steps[0].override,'')
  assert.ok(next.context.posts.every(p=>p.engine==='Codex')&&!next.source)
  h.driver.close()
  h.db.close()
  const back=new Records(h.root,{initialize:initializeOrg}),org=new OrganizationService(back.db)
  const service=new OrganizationQuestion(org,back,false,()=>{throw Error('禁止恢复原问答')})
  t.after(()=>{service.close();back.db.close()})
  org.handle({op:'visit',requestId:randomUUID(),targetId:h.scopeId})
  const info=plan(org,{kind:'inspect',entry:'project',scopeId:h.scopeId,taskId:confirmed.plan.taskId}).plan?.model
  assert.ok(info?.readOnly)
  assert.deepEqual(info.source,first.source)
})

test('T03 选择号限定原窗和当页，错误任期、私聊、伪造正文、分页及重复均不能使用',async t=>{
  const h=await example(t)
  const second=new OrganizationService(h.db)
  second.handle({op:'visit',requestId:randomUUID(),targetId:h.scopeId})
  const {select}=h.history()
  assert.equal(plan(second,select).error,'SCOPE_DENIED')
  assert.equal(plan(h.org,{...select,body:'伪造'}).error,'INVALID_REQUEST')
  for(const patch of [{scopeId:randomUUID()},{postId:h.reviewer},{leadRevision:9},{termId:randomUUID()},
    {termId:undefined,leadRevision:undefined}]){
    const current=h.history().select
    assert.equal(plan(h.org,{...current,address:{...current.address,...patch}}).error,'SCOPE_DENIED')
  }
  const expired=h.history().select
  h.history()
  assert.equal(plan(h.org,expired).error,'SCOPE_DENIED')
  const used=h.history().select
  assert.ok(plan(h.org,used).plan?.model)
  assert.equal(plan(h.org,used).error,'SCOPE_DENIED')
  const canceled=h.history().select
  h.driver.handle({op:'cancel',address:h.address()})
  assert.equal(plan(h.org,canceled).error,'SCOPE_DENIED')
  counts(h,0)
})

for(const state of ['long','unknown'] as const)test('T03 过长或待核实的原答复不能签发选择号 '+state,async t=>{
  const h=await example(t,state)
  const {history}=h.history()
  assert.equal(history.choices?.[0],null)
  counts(h,0)
})

for(const scenario of ['撤任','换任','改权限','原件变化'])test('T03 核对后'+scenario+'不再允许确认或重开旧稿',async t=>{
  const h=await example(t)
  const m=prepare(h)
  const checked=plan(h.org,edit(m,{kind:'review',form:m.form})).plan?.model!
  assert.ok(checked.reviewId)
  // 使用第二个本地组织服务模拟原窗仍停在已核对状态，不能依赖切换范围时自动清空的界面保护。
  const admin=new OrganizationService(h.db)
  const {scopeId,postId,revision,leadRevision}=h.address()
  admin.handle({op:'visit',requestId:randomUUID(),targetId:scopeId})
  const send=(op:string,fields:object)=>admin.handle({op,scopeId,revision,requestId:randomUUID(),...fields})
  if(scenario==='撤任'){
    const target={postId},reviewId=send('impact',{target}).reviewId
    assert.ok(send('remove',{target,reviewId}).view)
  }else if(scenario==='换任'){
    const target={postId:h.reviewer,leadRevision},reviewId=send('leadReview',target).reviewId
    assert.ok(send('leadChange',{...target,reviewId}).view)
  }else if(scenario==='改权限'){
    assert.ok(send('configure',{postId,engine:'Codex',skills:['资料整理'],resources:[]}).view)
  }else{
    // 仅在本例虚构库反向替换原件，验证不能用相同编号下后来写入的另一份完整答复。
    h.db.exec('UPDATE organization_answers SET answer=(SELECT answer FROM organization_answers WHERE cursor=2) WHERE cursor=1')
  }
  const reply=plan(h.org,edit(checked,{kind:'confirm',reviewId:checked.reviewId}))
  assert.equal(reply.error,'SOURCE_CHANGED')
  const back=plan(h.org,{kind:'open',entry:'project',scopeId,draftId:checked.draftId})
  assert.ok(back.plan?.problem&&!back.plan.model)
  counts(h,0)
})

test('T03 合成缺出处表的历史库保留只读问答，不补表或签发选择号',t=>{
  // 仅在当次独占新库构造旧结构，既不查找也不删除用户已有数据库。
  const root=mkdtempSync(join(tmpdir(),'w20-no-source-'))
  const records=new Records(root,{initialize:initializeOrg})
  const {db}=records,org=new OrganizationService(db)
  const {scope}=org.handle({op:'open',requestId:randomUUID()}).view!
  const view=org.handle({op:'project',requestId:randomUUID(),scopeId:scope.id,revision:scope.revision,
    name:'虚构旧库',botId:'research',skills:['项目跟进'],engine:'Codex',selection:[]}).view!
  // 原表只保留授权任职的已答复。新服务以既有库模式附着，只允许按原身份读取相应记录。
  db.exec(`CREATE TABLE organization_answers(cursor INTEGER PRIMARY KEY,attempt TEXT,topic TEXT,
    scope TEXT,postId TEXT,botId TEXT,permission INTEGER,termId TEXT,question TEXT,answer TEXT)`)
  const postId=view.scope.leadId!,scopeId=view.scope.id
  db.prepare('INSERT INTO organization_answers VALUES(1,?,?,?,?,?,?,?,?,?)').run(randomUUID(),'本地',scopeId,postId,
    'research',1,'','虚构旧问题',JSON.stringify({state:'completed',text:chosen,excerpts:[],citations:[]}))
  const before=db.prepare('PRAGMA schema_version').get()
  const service=new OrganizationQuestion(org,records,false,()=>{throw Error('不可启动')})
  t.after(()=>{service.close();db.close()})
  const address={scopeId,postId,revision:view.scope.revision}
  const history=service.handle({op:'history',address})
  assert.ok(history.state==='history'&&!history.choices&&history.items[0].state==='completed')
  assert.equal(history.items[0].text,chosen)
  assert.equal(plan(org,{kind:'answer',scopeId,entry:'project',address,ticket:randomUUID()}).error,'SCOPE_DENIED')
  assert.deepEqual(db.prepare('PRAGMA schema_version').get(),before)
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='organization_plan_sources'").get()?.n,0)
})

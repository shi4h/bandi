import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {Records} from '../desktop/records'
import {OrganizationService} from '../desktop/organization'
import {appoint,initializeOrg,revokePost,scopeOf} from '../desktop/orgRecords'
import {registerWork,impactWork} from '../desktop/orgWork'
import {leadTerms,readTerm,reviewLead,changeLead,saveLeadDraft} from '../desktop/lead'

/** 模拟上层用户决定的事务。失败时连同触发器生成的任期、历史和项目入口一起撤销。 */
function decide<T>(db:DatabaseSync,apply:()=>T){
  db.exec('BEGIN')
  try{
    const result=apply()
    db.exec('COMMIT')
    return result
  }catch(error){
    db.exec('ROLLBACK')
    throw error
  }
}

/** 每项检查新建独立测试库，只从同一虚构样本开启第二条连接。 */
function sample(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'bandi-lead-'))
  /** 使用真实建表和重开逻辑，确保恢复没有重建旧对话。 */
  function connect(){
    const records=new Records(root,{initialize:initializeOrg})
    t.after(()=>records.db.close())
    return records.db
  }
  const db=connect(),project=randomUUID()
  const personal=String(db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id)
  // 同时准备专属首任、公共成员和另一位专属候选。所有人都只在同一项目任职。
  const [first,second,third]=decide(db,()=>{
    db.prepare("INSERT INTO org_scopes(id,kind,name) VALUES(?,'project','虚构商城')").run(project)
    const scope=scopeOf(db,project)
    return [
      appoint(db,scope,{botName:'小林',engine:'Codex',skills:['项目跟进']},true),
      appoint(db,scope,{botId:'research',engine:'Antigravity',skills:['资料整理']}),
      appoint(db,scope,{botName:'小禾',engine:'Codex',skills:['代码复核']})
    ]
  })
  return {db,project,personal,first,second,third,connect}
}

test('LEAD-01 两条连接先核对同一版本，后确认者需刷新，工作与待批申请不改派',t=>{
  const {db,project,personal,first,second,third,connect}=sample(t)
  const other=connect()
  assert.deepEqual(leadTerms(db,personal),[])
  // 同一项工作保留首任交付和原执行人。预览或换任都不能改动已确认任务字段。
  decide(db,()=>registerWork(db,project,{id:'step',title:'核对表头',postId:third,
    requiresDeliveryPostId:first,approvalId:'模拟申请'}))
  const work=db.prepare('SELECT * FROM org_work WHERE scope=?')
  const snapshot=work.all(project)
  const a=reviewLead(db,project,{leadRevision:1,postId:second})
  const b=reviewLead(other,project,{leadRevision:1,postId:third})
  // 预览仅说明原任、候选及权限版本，不能提前改变入口。
  assert.equal(a.previous,'小林')
  assert.equal(a.candidate,'资料 Bot')
  assert.equal(b.previousPostId,first)
  assert.equal(leadTerms(db,project).length,1)
  decide(db,()=>changeLead(db,project,a))
  // 第二个窗口使用原版本不能覆盖本轮任命，即使重新选择了刚刚上任的同一个人。
  assert.throws(()=>decide(other,()=>changeLead(other,project,b)),/REVISION_CONFLICT/)
  assert.throws(()=>reviewLead(other,project,a),/REVISION_CONFLICT/)
  assert.deepEqual(leadTerms(other,project).map(row=>row.postId),[second,first])
  assert.equal(reviewLead(other,project,{...b,leadRevision:2}).previousPostId,second)
  assert.deepEqual(work.all(project),snapshot)
  // 撤销旧任的普通权限另行处理，才会暂停依赖其交付的步骤，现任和任期版本不受影响。
  decide(other,()=>{
    impactWork(other,project,{postId:first},true)
    revokePost(other,scopeOf(other,project),first)
  })
  assert.equal(work.get(project)?.state,'paused')
  assert.equal(scopeOf(db,project).leadRevision,2)
  assert.equal(scopeOf(db,project).leadId,second)
})

test('LEAD-01 同一 Bot 再任获新对话，原稿仍可按任期回查，旧请求不能更新新任期',t=>{
  const {db,project,first,second,personal,connect}=sample(t)
  const original=leadTerms(db,project)[0]
  const saved={postId:first,termId:original.termId,leadRevision:1,body:'首任未发',override:'Antigravity'} as const
  decide(db,()=>saveLeadDraft(db,project,saved))
  // 刻意放入另一条直接联系草稿，换任不应在两种对话之间复制文本。
  db.prepare("UPDATE org_posts SET draft='个人私聊' WHERE id=?").run(first)
  decide(db,()=>changeLead(db,project,{postId:second,leadRevision:1}))
  decide(db,()=>changeLead(db,project,{postId:first,leadRevision:2}))
  const other=connect()
  const [current,previous,history]=leadTerms(other,project)
  // 按项目和任期保留旧署名。默认入口只投影本任期草稿，不能沿用前任或该成员旧任期的默认覆盖。
  assert.equal(current.postId,first)
  assert.equal(current.leadRevision,3)
  assert.equal(current.draft,'')
  assert.equal(current.override,'')
  assert.notEqual(current.termId,original.termId)
  // 当前、历史和空缺时点按版本排序，通知时间相同时仍可确定交接顺序。
  assert.equal(current.endedAt,null)
  assert.equal(previous.endedAt,current.startedAt)
  assert.equal(history.endedAt,previous.startedAt)
  assert.equal(history.name,'小林')
  assert.equal(history.draft,undefined)
  // 用户回查原任期时才提供正文，不向继任者发送或复制。
  const old=readTerm(other,project,history.termId)
  assert.equal(old.draft,'首任未发')
  assert.equal(old.override,'Antigravity')
  assert.equal(db.prepare('SELECT draft FROM org_posts WHERE id=?').get(first)?.draft,'个人私聊')
  assert.throws(()=>readTerm(db,personal,history.termId),/SCOPE_DENIED/)
  // 即使把旧稿的版本改成新值，仍须核对原任期和实际收件人。
  assert.throws(()=>decide(db,()=>saveLeadDraft(db,project,{...saved,leadRevision:3})),/REVISION_CONFLICT/)
  assert.throws(()=>decide(db,()=>saveLeadDraft(db,project,{...saved,postId:second})),/SCOPE_DENIED/)
  assert.equal(readTerm(db,project,current.termId).draft,'')
})

test('LEAD-01 撤任形成空缺，补任不继承原稿或原有访问权限，旧任重入也不能越权回查',t=>{
  const {db,project,first,second}=sample(t)
  decide(db,()=>changeLead(db,project,{postId:second,leadRevision:1}))
  const term=leadTerms(db,project)[0]
  // 公共身份拥有草稿后被解除项目任职，不得从空缺状态读取旧对话。
  decide(db,()=>saveLeadDraft(db,project,{postId:second,termId:term.termId,leadRevision:2,body:'离任稿',override:''}))
  decide(db,()=>revokePost(db,scopeOf(db,project),second))
  const [vacant,history]=leadTerms(db,project)
  assert.equal(vacant.postId,null)
  assert.equal(vacant.name,'待指定')
  // 历史署名独立保留，撤权后原文只存服务端，不能再靠旧任期或最新版本取回。
  assert.equal(history.name,'资料 Bot')
  assert.equal(history.readable,false)
  assert.throws(()=>readTerm(db,project,term.termId),/SCOPE_DENIED/)
  assert.throws(()=>readTerm(db,project,vacant.termId),/SCOPE_DENIED/)
  assert.throws(()=>reviewLead(db,project,{leadRevision:3,postId:second}),/SCOPE_DENIED/)
  // 同一公共 Bot 重新加入，取得不同任职。补任从空缺的最新版本继续。
  const postId=decide(db,()=>appoint(db,scopeOf(db,project),{botId:'research',engine:'Codex',skills:['资料整理']}))
  const refill=reviewLead(db,project,{leadRevision:3,postId})
  assert.equal(refill.previous,null)
  assert.throws(()=>reviewLead(db,project,{leadRevision:2,postId:first}),/REVISION_CONFLICT/)
  decide(db,()=>changeLead(db,project,refill))
  // 原任职的草稿没有删除或转移给新任职；重新获权也不恢复原对话权限。
  assert.equal(leadTerms(db,project)[0].leadRevision,4)
  assert.equal(leadTerms(db,project)[0].draft,'')
  assert.throws(()=>readTerm(db,project,term.termId),/SCOPE_DENIED/)
  assert.equal(db.prepare('SELECT draft FROM org_lead_terms WHERE termId=?').get(term.termId)?.draft,'离任稿')
})

test('LEAD-01 拒绝越界、重复和无事务换任，后续保存失败不留半条交接记录',t=>{
  const {db,project,personal,first,second}=sample(t)
  const other=scopeOf(db,personal).leadId!
  assert.throws(()=>reviewLead(db,project,{leadRevision:1,postId:other}),/SCOPE_DENIED/)
  assert.throws(()=>reviewLead(db,personal,{leadRevision:1,postId:first}),/SCOPE_DENIED/)
  assert.throws(()=>reviewLead(db,project,{leadRevision:1,postId:first}),/INVALID_REQUEST/)
  // 数据约束也不允许通过范围表直接写入其他范围的成员。
  const set=db.prepare('UPDATE org_scopes SET leadId=?,leadRevision=? WHERE id=?')
  assert.throws(()=>set.run(other,2,project),/SCOPE_DENIED/)
  assert.throws(()=>set.run(second,4,project),/REVISION_CONFLICT/)
  const proposal=reviewLead(db,project,{leadRevision:1,postId:second})
  assert.throws(()=>changeLead(db,project,proposal),/INVALID_REQUEST/)
  // 用户决定还需持久化回执。模拟其失败时，应同时恢复旧入口、原署名和原任期。
  const before=leadTerms(db,project)
  assert.throws(()=>decide(db,()=>{
    changeLead(db,project,proposal)
    throw Error('模拟回执保存失败')
  }),/模拟回执保存失败/)
  assert.deepEqual(leadTerms(db,project),before)
  assert.equal(scopeOf(db,project).leadId,first)
})

/** 通过受限服务进入项目。保存原请求便于模拟重送和另一个窗口以旧版本提交。 */
function windowFor(db:DatabaseSync,project:string){
  const service=new OrganizationService(db)
  const home=service.handle({op:'open',requestId:randomUUID()}).view!
  let view=service.handle({op:'select',requestId:randomUUID(),scopeId:home.scope.id,
    revision:home.scope.revision,targetId:project}).view!
  /** 以窗口当前收到的修订为准，不能在提交前读取新库修订替换旧决定。 */
  function intent(op:string,data:object={}){
    // 固定首次项目会让切回个人空间后的建项目请求被误拒绝。切换时跟随窗口当前范围，已构造的旧请求保持原值。
    return {op,scopeId:view.scope.id,revision:view.scope.revision,requestId:randomUUID(),...data}
  }
  /** 仅成功回执推进普通视图。冲突时的原选择和最新快照由调用方另行比对。 */
  function run(action:ReturnType<typeof intent>){
    const reply=service.handle(action)
    assert.equal(reply.error,undefined,action.op+' 收到 '+reply.error)
    assert.equal(reply.requestId,action.requestId)
    if(reply.view)view=reply.view
    return reply
  }
  return {service,intent,run,get view(){return view}}
}

test('LEAD-01 组织服务分开核对直接联系和负责人对话，撤权后历史正文与旧回执均失效',t=>{
  const {db,project,first,second}=sample(t)
  const {intent,run,service,view}=windowFor(db,project)
  const address={termId:view.terms[0].termId,postId:first,leadRevision:1}
  run(intent('draft',{postId:first,body:'仅私聊内容',override:'Antigravity'}))
  run(intent('remember',{postId:first,body:'仅原任职规则'}))
  const draft=intent('draft',{...address,body:'首任的草稿',override:''})
  run(draft)
  // 同一任职的两个入口分别预览，不能共用草稿、本次引擎或未知范围的来源。
  const direct=run(intent('input',{postId:first})).input!
  const role=run(intent('input',address)).input!
  assert.deepEqual([direct.draft,direct.engine],['仅私聊内容','Antigravity'])
  assert.deepEqual([role.draft,role.engine,role.sources],['首任的草稿','Codex',[]])
  assert.deepEqual(role.memories.map(row=>row.body),['仅原任职规则'])
  // 仅换任后，显式历史入口可按原署名查阅；旧任期的输入和保存回执不能成为现任的入口。
  const candidate={postId:second,leadRevision:1}
  const {reviewId}=run(intent('leadReview',candidate))
  const after=run(intent('leadChange',{...candidate,reviewId})).view!
  const term=after.terms[0]
  assert.equal(run(intent('term',{termId:address.termId})).term?.draft,'首任的草稿')
  assert.equal(service.handle(intent('input',address)).error,'REVISION_CONFLICT')
  assert.equal(service.handle(draft).error,'REVISION_CONFLICT')
  // 强行使用原任期配上新收件人也不能改变继任草稿，独立私聊仍留在原成员名下。
  const forged={...address,postId:second,leadRevision:2}
  assert.equal(service.handle(intent('draft',{...forged,body:'不应保存',override:''})).error,'SCOPE_DENIED')
  const next=run(intent('input',{postId:second,leadRevision:2,termId:term.termId})).input!
  assert.deepEqual([next.draft,next.memories,next.sources],['',[],[]])
  assert.equal(run(intent('input',{postId:first})).input?.draft,'仅私聊内容')
  // 撤销原任的普通任职后，禁止借先前已成功的回执或手动回查重新取得旧稿。
  const target={postId:first}
  const impact=run(intent('impact',{target}))
  const revoked=run(intent('remove',{target,reviewId:impact.reviewId})).view!
  assert.doesNotMatch(JSON.stringify(revoked),/仅原任职规则|仅私聊内容|首任的草稿|不应保存/)
  assert.equal(service.handle(draft).error,'SCOPE_DENIED')
  assert.equal(service.handle(intent('term',{termId:address.termId})).error,'SCOPE_DENIED')
})

test('LEAD-01 窗口核对号不可转用或篡改，过时决定只返回最新快照，原决定重送不重复换任',t=>{
  const {db,project,second,third,connect}=sample(t)
  const a=windowFor(db,project),b=windowFor(connect(),project)
  const choose={postId:second,leadRevision:1},alternative={postId:third,leadRevision:1}
  const canceled=a.run(a.intent('leadReview',choose))
  a.run(a.intent('cancel'))
  assert.equal(a.service.handle(a.intent('leadChange',{...choose,reviewId:canceled.reviewId})).error,'REVISION_CONFLICT')
  // 同一项目的另一个窗口仍须自行展示核对页。临时核对号也不能与其他候选组合。
  const check=a.run(a.intent('leadReview',choose))
  assert.equal(b.service.handle(b.intent('leadChange',{...choose,reviewId:check.reviewId})).error,'REVISION_CONFLICT')
  assert.equal(a.service.handle(a.intent('leadChange',{...alternative,reviewId:check.reviewId})).error,'REVISION_CONFLICT')
  assert.equal(leadTerms(db,project).length,1)
  // 各自预览后，同版先确认的窗口成功，后确认的窗口只拿到新任快照。
  const review=a.run(a.intent('leadReview',choose)),other=b.run(b.intent('leadReview',alternative))
  const confirm=a.intent('leadChange',{...choose,reviewId:review.reviewId})
  const stale=b.intent('leadChange',{...alternative,reviewId:other.reviewId})
  const committed=a.run(confirm).view!
  const conflict=b.service.handle(stale)
  assert.equal(conflict.error,'REVISION_CONFLICT')
  assert.equal(conflict.view?.scope.leadId,second)
  assert.equal(conflict.view?.scope.leadRevision,2)
  // 双击同一决定返回原任期。相同请求号篡改候选只能拒绝，不能再换一次人。
  assert.deepEqual(a.run(confirm).view?.terms,committed.terms)
  assert.equal(a.service.handle({...confirm,...alternative}).error,'REQUEST_CONFLICT')
  assert.equal(leadTerms(db,project).length,2)
})

test('LEAD-01 同名项目复用公共负责人，按实际范围重选，不接受其他项目的任职或历史',t=>{
  const {db,project,personal,second}=sample(t)
  decide(db,()=>changeLead(db,project,{postId:second,leadRevision:1}))
  const {intent,run,service,view}=windowFor(db,project)
  const term=view.terms[0]
  run(intent('draft',{postId:second,termId:term.termId,leadRevision:2,body:'甲项目负责人草稿',override:''}))
  // 经个人入口创建同名无目录项目。相同公共身份不会复用上个项目的任职、对话和规则。
  run(intent('select',{targetId:personal}))
  const create=intent('project',{name:view.scope.name,botId:'research',engine:'Codex',skills:['资料整理'],selection:[]})
  const another=run(create).view!
  const [entry]=another.terms
  assert.equal(another.terms.length,1)
  assert.notEqual(entry.postId,second)
  assert.notEqual(entry.termId,term.termId)
  assert.equal(entry.draft,'')
  // 首任随创建回执幂等。即使旧任职有效，新项目也不能按其编号读取旧项目历史或将其选为候选。
  assert.equal(run(create).view?.terms[0].termId,entry.termId)
  assert.equal(service.handle(intent('term',{termId:term.termId})).error,'SCOPE_DENIED')
  assert.equal(service.handle(intent('leadReview',{postId:second,leadRevision:1})).error,'SCOPE_DENIED')
  const returned=run(intent('select',{targetId:project})).view!
  assert.equal(returned.terms[0].draft,'甲项目负责人草稿')
  assert.equal(returned.terms[0].termId,term.termId)
  // 再次进入乙只恢复乙的空任期，所有切换不产生任何问答执行尝试。
  assert.deepEqual(run(intent('select',{targetId:another.scope.id})).view?.terms,[entry])
  assert.equal(db.prepare('SELECT count(*) AS n FROM attempts').get()?.n,0)
})

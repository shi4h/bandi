import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {test,type TestContext} from 'node:test'
import {OrganizationService} from '../desktop/organization'
import {checkTools} from '../desktop/tools'
import type {OrgView,Scope} from '../shared/org'
import {plans} from './authFixture'
import {freshRecords} from './briefFixture'

type Send=Parameters<typeof plans>[0]
const privateText='只在步骤输入里保留的虚构说明'

/** 用项目当前修订组成只读请求。不允许窗口附加账号或传入候选客户端，重检也要重新向本机服务发起。 */
function request(scope:Scope) {
  return {op:'engineCheck' as const,requestId:randomUUID(),scopeId:scope.id,revision:scope.revision}
}

/** 每例仅新建一份空白临时组织库。测试运行器将 PATH 置空且不注入队列执行端，确认分工只能产生等待记录。 */
function setup(t:TestContext) {
  assert.equal(process.env.PATH??'','')
  const {db}=freshRecords(t)
  const service=new OrganizationService(db)
  // 保持与正式窗口相同的分工命令和结构化拷贝，不能直接改动服务持有的核对快照。
  const send:Send=action=>{
    const answer=service.handle({...action,requestId:randomUUID()})
    assert.equal(answer.error,undefined)
    return structuredClone(answer)
  }
  /** 方案确认与记录追加都可能提升项目修订。沿用项目页的同步步骤，不能让旧修订被拒代替来源校验。 */
  function current(scope:Scope) {
    const view=send({op:'sync',scopeId:scope.id,revision:scope.revision}).view!
    return request(view.scope)
  }
  /** 分开建立两个项目任职，即使同名任务也不能互查。保留同款默认引擎，复核只通过该步覆盖来选择另一款。 */
  function project(name:string) {
    const root=send({op:'open'}).view!.scope
    const created=send({op:'project',scopeId:root.id,revision:root.revision,name,selection:[],
      botName:'交付',engine:'Codex',skills:['项目跟进']}).view!
    const {id:scopeId,revision}=created.scope
    return send({op:'appoint',scopeId,revision,botName:'复核',engine:'Codex',skills:['代码复核']}).view!
  }
  /** 通过窗口真实确认一份开发、复核及独立旁支分工。没有运行端，也没有审批或测试结果。 */
  function publish(view:OrgView,override:''|'Antigravity'='Antigravity') {
    const scopeId=view.scope.id
    const {submit,edit}=plans(send,scopeId)
    const model=submit({kind:'new',scopeId,entry:'project',body:'核对两列顺序'}).model!
    const [base]=model.form.steps
    const actor=view.posts.find(post=>post.name==='复核')!.id
    // 前序只给复核依赖；旁支不依赖执行者，后续改派时应继续使用初次确认的原引擎。
    const dev={...base,key:'dev',title:'修改模板',input:privateText}
    const review={...base,key:'review',title:'复核字段',postId:actor,skill:'代码复核' as const,
      independent:true,dependsOn:['dev'],override,input:'核对差异与测试'}
    const side={...base,key:'side',title:'整理说明',input:'无关说明',requiresDelivery:false}
    const form={...model.form,steps:[dev,review,side],acceptance:'只核实两列顺序'}
    // 使用正式核对号确认。预览期间即使再查引擎，也不能令核对号失效或提前给出草案步骤。
    const checked=edit(model,{kind:'review',form}).model!
    assert.deepEqual(send(request(view.scope)).engineCheck!.steps,[])
    const result=edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
    assert.equal(result.version,1)
    return {scopeId,taskId:result.taskId!,submit,edit}
  }
  return {db,service,project,publish,send,current}
}

test('DUAL-01 只列本项目已确认分工和单步引擎，不能泄露入口以外的资料或生成尝试',t=>{
  const {db,project,publish,send,current}=setup(t)
  const a=project('商城甲'),first=publish(a)
  const b=project('服务乙')
  publish(b,'')
  // 两个复核人默认都用 Codex。只有甲本步骤明确改用 Antigravity，乙同名方案不能被解释为跨引擎。
  const same=send(current(b.scope)).engineCheck!
  assert.deepEqual(same.steps.map(row=>row.engine),['Codex','Codex','Codex'])
  const view=send({op:'visit',targetId:a.scope.id}).view!
  const before=db.prepare('SELECT total_changes() n').get()!.n
  const report=send(request(view.scope)).engineCheck!
  // 同时核查 E01 至 E04 原因和本机操作限制。只读检查不能为任一种引擎或执行端生成可复用的通行凭据。
  assert.deepEqual(report.steps.map(row=>row.engine),['Codex','Antigravity','Codex'])
  assert.ok(report.steps.every(row=>row.taskId===first.taskId&&row.version===1))
  assert.deepEqual(report.clients.map(row=>row.status),['未检测到','未检测到'])
  assert.match(report.clients[1].reasons[0],/隔离登录/)
  assert.ok(report.clients.every(row=>row.reasons.some(text=>text.includes('命令审批'))))
  // 核验投影的字段白名单，不向页面回传输入、任职编号、配置、路径、账号引用或队列许可。
  assert.deepEqual(Object.keys(report.steps[0]).sort(),['engine','executor','name','status','stepId','taskId','title','version'])
  assert.ok(!JSON.stringify(report).includes(privateText))
  assert.doesNotMatch(JSON.stringify(report),/accountRef|paths|proofKey|attemptId|服务乙/)
  assert.deepEqual(send(request(view.scope)).engineCheck!.steps,report.steps)
  // 读请求不会登记组织决定，也不会占用并发名额、消耗额度或以模拟调用补齐未获准的真实记录。
  assert.equal(db.prepare('SELECT total_changes() n').get()!.n,before)
  for (const table of ['queue_attempts','plan_sample_attempts','queue_calls','attempts','task_runs'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get()!.n,0)
})

test('DUAL-01 追加冻结后仅按新版核对，跨版保留的旁支仍对应原工作号',t=>{
  const {project,publish,send,current}=setup(t)
  const view=project('研发甲'),{scope}=view
  const {submit,edit,scopeId,taskId}=publish(view)
  const first=send(current(scope)).engineCheck!.steps
  const body='只调整复核步骤引擎'
  // 仅记录时仍以原确认版为准。未接收、未启动的步骤不能在工作清单中被草案覆盖。
  const proposal=submit({kind:'append',scopeId,taskId,baseVersion:1,entry:'project',body}).model!
  const recorded=edit(proposal,{kind:'record',body,affected:['review']}).model!
  assert.deepEqual(send(current(scope)).engineCheck!.steps,first.map((step,index)=>index===1?{...step,status:'已暂停'}:step))
  recorded.form.steps[1].override=''
  const preview=edit(recorded,{kind:'review',form:recorded.form}).model!
  assert.equal(edit(preview,{kind:'confirm',reviewId:preview.reviewId!}).version,2)
  // 只显示一次当前版本。逻辑名未变的复核已重建，不能据此借用旧工作号或原来指定的另一引擎。
  const next=send(current(scope)).engineCheck!.steps
  assert.equal(next.length,3)
  assert.ok(next.every(step=>step.version===2&&step.engine==='Codex'))
  assert.notEqual(next[1].stepId,first[1].stepId)
  assert.equal(next[2].stepId,first[2].stepId)
})

test('DUAL-01 受限窗口拒绝未进入的项目、旧任职修订和个人或团队入口',t=>{
  const {service,send,project}=setup(t)
  const root=send({op:'open'}).view!.scope
  assert.equal(service.handle(request(root)).error,'SCOPE_DENIED')
  const team=send({op:'team',scopeId:root.id,revision:root.revision,name:'虚构小组'}).view!.scope
  assert.equal(service.handle(request(team)).error,'SCOPE_DENIED')
  // 页面自报目标、安装位置或核验结果都不能改变该窗口实际绑定的范围。
  const a=project('商城甲'),b=project('商城乙')
  assert.equal(service.handle(request(a.scope)).error,'SCOPE_DENIED')
  const check=request(b.scope)
  for (const extra of [{profileRef:'旧资料试验'},{evidence:{allowed:true}},{path:'虚构程序'},{engine:'Codex'}])
    assert.equal(service.handle({...check,...extra}).error,'INVALID_REQUEST')
  assert.equal(service.handle(check,['虚构目录']).error,'INVALID_REQUEST')
  // 原项目仍可见也须重新获取修订。响应只能提示重核，不附带新负责人或其他范围的记录。
  send({op:'appoint',scopeId:b.scope.id,revision:b.scope.revision,botName:'新成员',engine:'Codex',skills:['项目跟进']})
  assert.deepEqual(service.handle(check),{requestId:check.requestId,error:'REVISION_CONFLICT'})
})

test('DUAL-01 无执行端的项目即使有已确认分工也不能调度，批复和复核仍无记录',t=>{
  const {service,project,publish,db,current}=setup(t)
  const view=project('虚构项目')
  publish(view)
  const original=service.handle(current(view.scope)).engineCheck!
  const command={kind:'dispatch',scopeId:view.scope.id}
  const result=service.handle({op:'queue',command,requestId:randomUUID()})
  // 调度必须在领取前停下。等待工作与并发名额独立，不用假线程或回合制造失败、拒绝或完成。
  assert.equal(result.error,'SCOPE_DENIED')
  assert.deepEqual(service.handle(current(view.scope)).engineCheck!.steps,original.steps)
  assert.equal(db.prepare('SELECT count(*) n FROM queue_attempts').get()!.n,0)
  assert.equal(db.prepare("SELECT count(*) n FROM queue_items WHERE state='queued' AND attemptId IS NULL").get()!.n,3)
  assert.equal(db.prepare("SELECT count(*) n FROM org_work WHERE hasAttempt<>0 OR approvalId IS NOT NULL").get()!.n,0)
})

test('DUAL-01 已完成和已撤回不再列入，失联步骤保留，追问不增加步骤数',t=>{
  const {db,project,publish,send,current}=setup(t)
  const view=project('虚构项目')
  publish(view)
  const rows=send(current(view.scope)).engineCheck!.steps
  // 只做状态投影反例，直接替换虚构工作状态，不模拟、调度或宣称任何客户端已完成。
  const change=db.prepare('UPDATE org_work SET state=? WHERE scope=? AND id=?')
  for(const [index,state] of ['done','withdrawn','unknown'].entries())change.run(state,view.scope.id,rows[index].stepId)
  db.prepare(`INSERT INTO queue_items(id,scope,taskId,step,lane,source,body,state)
    SELECT ?,scope,taskId,step,lane,source,'不外送的追问','queued' FROM queue_items WHERE step=?`)
    .run(randomUUID(),rows[2].stepId)
  assert.deepEqual(send(current(view.scope)).engineCheck!.steps,[{...rows[2],status:'待核实'}])
})

test('DUAL-01 来源丢失、越界或引擎异常时整次重查，不用联系人配置或追问补位',t=>{
  const {db,service,project,publish,current}=setup(t)
  const view=project('虚构项目'),{scope}=view
  publish(view)
  const bound=current(scope)
  assert.equal(service.handle(bound).engineCheck?.steps.length,3)
  const original=db.prepare('SELECT id,source FROM queue_items ORDER BY ordinal LIMIT 1').get()!
  const source=JSON.parse(String(original.source))
  const update=db.prepare('UPDATE queue_items SET source=? WHERE id=?')
  // 来源字段在正常产品均由本机签发。这里仅破坏本次库快照，验证查询不会回传部分清单。
  for(const delta of [{engine:'Antigravity'},{engine:'其他客户端'},{scope:randomUUID()},{taskId:randomUUID()},{step:randomUUID()},{postId:null}]){
    update.run(JSON.stringify({...source,...delta}),original.id)
    const reply=service.handle({...bound,requestId:randomUUID()})
    assert.equal(reply.error,'REVISION_CONFLICT')
    assert.equal(reply.engineCheck,undefined)
  }
  // 缺完整来源时不能默认回到 Codex。损坏的排队记录始终留在测试库，不动已确认方案。
  update.run('{}',original.id)
  assert.equal(service.handle({...bound,requestId:randomUUID()}).error,'REVISION_CONFLICT')
})

test('DUAL-01 确认映射缺卡或丢失活动工作时不显示部分清单',t=>{
  const {db,project,publish,service,current}=setup(t)
  const view=project('虚构核对')
  publish(view)
  const bound=current(view.scope)
  const steps=service.handle(bound).engineCheck!.steps
  assert.equal(steps.length,3)
  // 逐次撤掉同一步骤的不同关联。比较前恢复本例原始记录，不换任务、不留伪造执行结果。
  for(const sql of ['DELETE FROM lead_task_steps WHERE scope=? AND step=?',
    'UPDATE org_work SET active=0 WHERE scope=? AND id=?']){
    db.exec('SAVEPOINT missing')
    assert.equal(db.prepare(sql).run(view.scope.id,steps[1].stepId).changes,1)
    const reply=service.handle({...bound,requestId:randomUUID()})
    assert.equal(reply.error,'REVISION_CONFLICT')
    assert.equal(reply.engineCheck,undefined)
    db.exec('ROLLBACK TO missing; RELEASE missing')
  }
})

test('DUAL-01 只读检查不枚举历史、打开文件或拉起程序，入口探测只核对本平台固定名称',t=>{
  const {project,publish,service,current}=setup(t)
  const view=project('无外部历史')
  publish(view)
  const bound=current(view.scope)
  const dir=fs.mkdtempSync(join(tmpdir(),'bandi-dual-empty-'))
  // 正式检查使用运行器的空 PATH。另用唯一的新空目录核对工具探测，观察器不接触系统目录、其他程序或历史。
  const paths:string[]=[],unexpected:string[]=[]
  const stat=fs.statSync
  // Windows 逐个检查六个带后缀的入口，Mac 只查两个无后缀文件，其他平台继续禁止探测。
  const names=process.platform==='win32'?['codex.exe','codex.cmd','codex.bat','agy.exe','agy.cmd','agy.bat']:
    process.platform==='darwin'?['codex','agy']:[]
  const allow=names.map(name=>join(dir,name))
  try {
    t.mock.method(fs,'statSync',(path:fs.PathLike,options:fs.StatOptions)=>{
      paths.push(String(path))
      if (!allow.includes(String(path))) throw Error('不在本轮入口清单')
      return stat(path,options)
    })
    // 即使产品吞掉错误，也须留下探针命中记录。直接拒绝意外入口，不能让回归测试真正读取或执行。
    for(const name of ['readFileSync','readdirSync','opendirSync','openSync','writeFileSync'] as const)
      t.mock.method(fs,name,()=>{unexpected.push(name);throw Error('禁止目录和文件操作')})
    for(const name of ['exec','execFile','spawn','spawnSync','execFileSync','fork'] as const)
      t.mock.method(childProcess,name,()=>{unexpected.push(name);throw Error('禁止启动程序')})
    syncBuiltinESMExports()
    // 查询只用已确认的本地分工与状态。不允许扫描任职目录或从用户其他工具查找相近线程。
    const result=service.handle(bound)
    assert.equal(result.engineCheck?.steps.length,3)
    assert.deepEqual(paths,[])
    checkTools('相对路径')
    assert.deepEqual(paths,[])
    checkTools(dir)
    assert.deepEqual(paths,allow)
    assert.deepEqual(unexpected,[])
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    fs.rmdirSync(dir)
  }
})

test('DUAL-01 入口核对期间项目修订已变化时拒绝交回旧步骤',t=>{
  const {project,publish,service,current,db}=setup(t)
  const view=project('变更项目')
  publish(view)
  const bound=current(view.scope),now=Date.now()
  // 在入口检查完成的同一时点推进项目修订。原本只在读取前核对，可能将已经失效的分工交回窗口。
  t.mock.method(Date,'now',()=>{
    db.prepare('UPDATE org_scopes SET revision=revision+1 WHERE id=?').run(view.scope.id)
    return now
  },{times:1})
  const answer=service.handle(bound)
  assert.equal(answer.error,'REVISION_CONFLICT')
  assert.equal(answer.engineCheck,undefined)
})

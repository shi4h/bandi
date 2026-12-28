import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {initializeAuth,recoverAuth} from '../desktop/authRecords'
import {recoverQueue} from '../desktop/queueSchedule'
import {AuthService} from '../desktop/authService'
import {InboxService} from '../desktop/inboxService'
import {taskCards} from '../desktop/leadTasks'
import {initializeOrg,scopeOf} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import {directory} from '../desktop/projectIndex'
import {Records} from '../desktop/records'
import type {ActionKind,AuthDesk} from '../shared/auth'
import {recordAuthChange,seedAuth} from './authFixture'

/** 每例分离新数据库和虚构项目父目录。仅回收本次创建且目录身份未变的临时根，不复用旧样本。 */
function isolated(t:TestContext,approval=true){
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-auth-cards-'))
  const identity=directory(root).identity,home=join(root,'模拟项目')
  const records=new Records(root,approval?{approval:true,initialize:initializeAuth}:{initialize:initializeOrg})
  const {db}=records
  t.after(()=>{
    db.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===identity)
    rmSync(root,{recursive:true,maxRetries:3})
  })
  // 本轮只在此目录内写入并撤销虚构 CSV。命令场景仅拒绝，不拉起命令、模型或任何外部客户端。
  mkdirSync(home)
  for(const name of ['前端','服务','小程序'])mkdirSync(join(home,name))
  writeFileSync(join(home,'前端','导出模板.csv'),'姓名,电话,房间\n用户备注,保持,原样\n',{flag:'wx'})
  const target=seedAuth(db,home)
  const inbox=new InboxService(records)
  /** 模拟原项目或主会话读卡；不能从跨项目的主会话开启具体操作。 */
  function step(main=false){
    const card=taskCards(db,main?undefined:target.scopeId).find(card=>card.taskId===target.taskId)!
    return card.steps.find(row=>row.id===target.stepId)!
  }
  /** 按原总览列表协议读取，核对待办和进行中两组，避免单组正确而另组重复报告。 */
  function list(group:'pending'|'running'='pending'){
    return inbox.handle({kind:'list',filter:{group}}).view!
  }
  return {db,home,inbox,target,step,list}
}

/** 原服务创建申请并收取决定。只暂停执行领取，让测试真实观察批准后、回执前的原工作卡。 */
function trial(t:TestContext){
  const sample=isolated(t)
  const {db,home,target}=sample
  const jobs:(()=>Promise<void>)[]=[]
  const service=new AuthService({db,home,owner:()=>target.scopeId,notify:()=>{},schedule:run=>jobs.push(run)})
  t.after(()=>service.close())
  service.seed(target)
  /** 读取当前核对页后再答复，保证旧申请号不会被本例误作新意图。 */
  function submit(command:object):AuthDesk{
    const answer=service.handle({target,requestId:randomUUID(),...command})
    assert.equal(answer.error,undefined)
    assert.ok(answer.desk)
    return answer.desk
  }
  /** 同一业务步骤的每次答复都只针对刚核实的一条实际申请。 */
  function decide(allow:boolean){
    const {stamp,entries}=submit({op:'read'})
    return submit({op:'decide',stamp,approvalId:entries.at(-1)!.approvalId,allow,reason:allow?'':'虚构拒绝详情'})
  }
  /** 重提、命令和撤销必须使用新请求，不能沿用已答复的申请。 */
  function propose(kind:ActionKind){
    return submit({op:'propose',kind,stamp:submit({op:'read'}).stamp})
  }
  /** 每次领取只消费一次已批准的测试工作，未批准时绝不自动运行。 */
  function run(){
    assert.equal(jobs.length,1)
    return jobs.shift()!()
  }
  return {...sample,submit,service,decide,propose,run}
}

test('AUTH-01 原步骤只出现一次待授权，拒写后标记受阻，重提时旧总览定位失效',t=>{
  const {step,list,inbox,submit,decide,propose,target}=trial(t)
  const {scopeId,taskId,stepId}=target
  const current=step(),first=list()
  assert.deepEqual([current.approval,current.actionLabel,step(true).actionLabel],['待授权','查看操作',undefined])
  assert.deepEqual([first.pending,first.items.length,first.notices.length],[1,1,1])
  // 确认定位原步骤，排队中的依赖仍可展示，但不能再给申请步骤一份笼统的执行中。
  const row=first.items[0]
  assert.deepEqual(inbox.destination(scopeId,row),{page:'work',taskId,stepId})
  assert.equal(row.kind,'approval')
  assert.ok(list('running').items.every(item=>!item.title.includes(current.title)))
  // 页面传输中只可出现摘要和工作编号，不能用原审批号、补丁、输出或含路径的内容核权。
  const {entries,attemptId}=submit({op:'read'})
  const serialized=JSON.stringify([current,first,list('running')])
  for(const value of [entries[0].approvalId,attemptId,'用户备注','导出模板.csv','姓名,房间,电话'])
    assert.ok(!serialized.includes(value))
  // 拒绝回执会清空待批标识，卡片不得退回“执行中”，也不能外显用户填写的原因。
  decide(false)
  assert.deepEqual([step().status,step().approval,list().pending],['受阻','已拒绝写入',0])
  assert.ok(!JSON.stringify([step(),list('running')]).includes('虚构拒绝详情'))
  assert.throws(()=>inbox.destination(scopeId,row),/REVISION_CONFLICT/)
  // 同一任务重新申请产生另一份决定，旧通知不会定位到同名的新动作。
  propose('write')
  assert.notEqual(list().items[0].key,row.key)
  assert.throws(()=>inbox.destination(scopeId,row),/REVISION_CONFLICT/)
})

test('AUTH-01 批准等待结果、实际写入、单独拒命令与独立撤销都不能宣称已验收',async t=>{
  const {step,list,decide,run,propose,submit}=trial(t)
  decide(true)
  assert.deepEqual([step().approval,step().status,list().pending],['已授权','等待结果',0])
  // 实际写入仅限本轮虚构文件，另行提出的固定程序仍须获得独立许可。
  await run()
  assert.equal(step().approval,'写入成功')
  propose('command')
  assert.equal(list().pending,1)
  decide(false)
  assert.deepEqual([step().approval,step().status,list().pending],['已拒绝命令','受阻',0])
  // 反向操作拥有自己的请求和回执。原写入成功、拒绝测试和撤销不能互相覆盖。
  propose('undo')
  assert.match(list().items[0].reason,/撤销/)
  decide(true)
  await run()
  const {entries}=submit({op:'read'})
  assert.deepEqual(entries.map(row=>row.state),['succeeded','denied','succeeded'])
  assert.deepEqual([step().approval,list().pending],['撤销成功',0])
  assert.match(step().reason,/尚未验收/)
})

test('AUTH-01 已领取未保存回执的操作只提示待核实，不能显示成功或自动另发许可',async t=>{
  const {db,step,list,service,decide,run,target,inbox}=trial(t)
  decide(true)
  const underway=run()
  // 同步写入返回后、服务保存回执前关闭。模拟重开只核对账本，不据虚构文件的当前字节猜测结果。
  service.close()
  await underway
  recoverAuth(db)
  assert.equal(step().status,'待核实')
  assert.deepEqual(list().items.map(row=>row.kind),['unknown'])
  // 真实重开还会核对队列占用。总览只能有一个待核实项，且必须能看到缺失回执的原步骤。
  recoverQueue(db)
  const {items}=list()
  assert.deepEqual(items.map(row=>row.kind),['unknown'])
  const {key,stamp}=items[0]
  const location=inbox.handle({kind:'locate',ref:{key,stamp}}).location
  assert.ok(location?.state==='live')
  assert.deepEqual(location.target,{page:'work',taskId:target.taskId,stepId:target.stepId})
})

test('AUTH-01 追加冻结时撤下原申请，仅保留可核对的过期结果',t=>{
  const {db,target,step,list}=trial(t)
  recordAuthChange(db,target)
  assert.deepEqual([step().approval,step().actionLabel],['已失效','查看操作'])
  assert.ok(!list().items.some(item=>item.kind==='approval'))
})

test('AUTH-01 刚到期且服务尚未扫过时，总览撤下旧待办但不代替服务写入决定',t=>{
  const {db,step,list,submit}=trial(t)
  const pending=submit({op:'read'}).entries[0]
  assert.equal(list().pending,1)
  // 只模拟本例两次读取间越过截止时间。服务计时器尚未运行，摘要必须独立作失效判断。
  t.mock.method(Date,'now',()=>Date.parse(pending.expiresAt))
  assert.deepEqual([step().approval,list().pending],['已失效',0])
  assert.equal(db.prepare('SELECT state FROM auth_actions WHERE id=?').get(pending.approvalId)?.state,'pending')
})

test('AUTH-01 收回原执行者目录授权，项目卡和原通知均不再展示动作',t=>{
  const {db,target,step,list,inbox}=trial(t)
  const row=list().items[0],scopeId=target.scopeId
  const org=new OrganizationService(db,false,true)
  const view=org.handle({op:'visit',targetId:scopeId,requestId:randomUUID()}).view!
  // 使用组织配置入口收回资源，保留任务与同名任职，不能通过已有卡片继续定位。
  const reply=org.handle({op:'configure',scopeId,requestId:randomUUID(),revision:scopeOf(db,scopeId).revision,
    postId:view.posts[0].id,skills:['项目跟进'],engine:'Codex',resources:[]})
  assert.equal(reply.error,undefined)
  assert.deepEqual([step().approval,step().actionLabel,list().pending],[undefined,undefined,0])
  assert.throws(()=>inbox.destination(scopeId,row),/REVISION_CONFLICT/)
})

test('AUTH-01 新建 P2 对照库没有专用表，普通模拟标记不产生可操作入口',t=>{
  const {db,target,step,list}=isolated(t,false)
  db.prepare('UPDATE org_work SET approvalId=? WHERE id=? AND scope=?').run(randomUUID(),target.stepId,target.scopeId)
  // 旧模拟标记仍按原卡规则显示，不能因本次新增审批表而获得实际申请或执行能力。
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='auth_actions'").get(),undefined)
  assert.deepEqual([step().approval,step().actionLabel,list().pending],['结果待核对',undefined,0])
})

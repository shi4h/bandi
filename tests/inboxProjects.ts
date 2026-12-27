import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {projectOutcome,projectSources} from '../desktop/inboxProjects'
import {combine,listItems} from '../desktop/inboxList'
import {changeLead} from '../desktop/lead'
import {registerLeadTask} from '../desktop/leadTasks'
import {OrganizationService} from '../desktop/organization'
import {appoint,initializeOrg,revokePost,scopeOf} from '../desktop/orgRecords'
import {impactWork,registerWork} from '../desktop/orgWork'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan,readPlanHistory} from '../desktop/planWork'
import {arm} from '../desktop/queueState'
import {atomic,enqueue,itemOf} from '../desktop/queueRecords'
import {claim,startFact} from '../desktop/queueSchedule'
import {questionSource} from '../desktop/queueSource'
import type {PlanCommand,PlanEdit,PlanModel} from '../shared/plan'
import type {PlanStep} from '../shared/planRules'
import type {QueueCommand,QueueSignal} from '../shared/queue'

type Fixture=ReturnType<typeof fixture>
type Work=ReturnType<typeof project>
const secret='正文不得出现在总览'

/** 每例只开一份新的内存样本。通过同一隔离窗口验证三种入口的原始回执，测试永不打开个人库。 */
function fixture(t:TestContext) {
  const db=new DatabaseSync(':memory:'),personal=randomUUID()
  t.after(()=>db.close())
  db.exec('BEGIN IMMEDIATE; CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
  initializeOrg(db,personal)
  db.exec('COMMIT')
  const service=new OrganizationService(db,false,true)
  /** 经原分工桥办理实际草案，不能用插入一条模拟待办代替来源。 */
  function plan(command:PlanCommand,requestId:string=randomUUID()) {
    const reply=service.handle({op:'plan',command,requestId})
    assert.equal(reply.error,undefined)
    assert.ok(reply.plan)
    assert.equal(reply.plan.problem,undefined)
    return reply.plan
  }
  /** 始终传回当前窗口签发的稿号、核对号和版本，允许原请求号只读重查。 */
  function edit(m:PlanModel,edit:PlanEdit,requestId?:string) {
    const {sessionId,draftId,baseVersion,revision}=m
    return plan({kind:'edit',scopeId:m.context.scope.id,sessionId,draftId,baseVersion,revision,edit},requestId)
  }
  /** 仅走隔离模拟队列，明确区分受理和启动。 */
  function queue(command:QueueCommand) {
    const reply=service.handle({op:'queue',command,requestId:randomUUID()})
    assert.equal(reply.error,undefined)
    assert.ok(reply.queue)
    return reply.queue.view
  }
  return {db,service,personal,plan,edit,queue}
}

/** 用同名项目、同名任务和彼此独立的成员构造对照。首步之后可选串行复核或并行处理。 */
function project(ctx:Fixture,depends=true,taskId:string=randomUUID()) {
  const {db,service,personal}=ctx,scope=randomUUID()
  const steps=atomic(db,()=>{
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'虚构商城','project')").run(scope)
    const current=scopeOf(db,scope)
    const steps:PlanStep[]=['A','B','C'].map((key,i)=>({key,title:['开发登录','核对登录','整理材料'][i],
      postId:appoint(db,current,{botName:['小林','小禾','小周'][i],skills:['项目跟进'],engine:'Codex'},!i),
      skill:'项目跟进',override:'',input:secret,resourceIds:[],dependsOn:i&&depends?['A']:[],independent:false,requiresDelivery:false}))
    // 首版发布时直接生成工作与队列，确保总览定位的是真实原卡。
    const review=reviewPlan(planContext(db,scope,false),{goal:'商城登录',acceptance:'仅本地模拟',basis:'',feedback:'',
      proposer:{role:'user',postId:'',leadRevision:0},deliveryId:steps[0].postId,deliverySkill:'项目跟进',steps})
    publishPlan(db,scope,{taskId,draftId:randomUUID(),baseVersion:0,requestId:randomUUID(),review})
    return steps
  })
  // 项目会话与详情须先被原组织窗口选中，主会话汇总不能给其他窗口授予权限。
  const home=service.handle({op:'open',requestId:randomUUID()}).view!.scope
  const reply=service.handle({op:'select',requestId:randomUUID(),targetId:scope,scopeId:personal,revision:home.revision})
  assert.equal(reply.view?.scope.id,scope)
  return {scope,taskId,steps}
}

/** 只对开发登录首步发送精确模拟回执，其他步骤的影响交给计划与队列自动判定。 */
function signal({queue}:Fixture,signal:QueueSignal) {
  const {itemId,token}=queue({kind:'list'}).groups[0].rows[0]
  return queue({kind:'sample',signal,itemId,token})
}

/** 真实记录补充并用相同请求号重查。重复受理仍沿用同一份草案及其冻结记录。 */
function record({plan,edit}:Fixture,{scope,taskId}:Work) {
  const body='仅模拟验证码五分钟'
  const model=plan({kind:'append',scopeId:scope,taskId,entry:'hub',baseVersion:1,body}).model!
  const request=randomUUID(),change:PlanEdit={kind:'record',affected:['A'],body}
  const saved=edit(model,change,request)
  const replay=edit(model,change,request)
  assert.deepEqual(replay.draftIds,saved.draftIds)
  return saved.model!
}

test('同一补充三入口共用一个决定，冻结下游不重复，原号重查只读，撤任后不回显',t=>{
  const ctx=fixture(t),work=project(ctx)
  const {db,plan,edit}=ctx,{scope,taskId}=work
  const {draftId}=record(ctx,work)
  const sources=projectSources(db)
  assert.equal(sources.length,1)
  const [original]=sources
  assert.deepEqual(original.target,{page:'plan',draftId,taskId})
  assert.doesNotMatch(JSON.stringify(original),/验证码|正文不得/)
  // 各入口只是原草案的新查看现场，切换入口不复制补充，也不改变决定印记。
  for (const entry of ['hub','project','detail'] as const) {
    const {model}=plan({kind:'open',scopeId:scope,entry,draftId})
    assert.equal(model?.history.events.filter(e=>e.draftId===draftId).length,1)
    assert.deepEqual(projectSources(db,scope),sources)
  }
  // 确认前必须重新核对，原录入通知在纳入后只能得到已核实的版本。
  const m=plan({kind:'open',scopeId:scope,entry:'detail',draftId}).model!
  const checked=edit(m,{kind:'review',form:m.form}).model!
  const request=randomUUID(),confirm={kind:'confirm',reviewId:checked.reviewId!} as const
  assert.equal(edit(checked,confirm,request).version,2)
  assert.equal(edit(checked,confirm,request).version,2)
  assert.ok(!projectSources(db).some(r=>r.decision===original.decision))
  assert.match(projectOutcome(db,original)!,/已纳入 v2/)
  // 即便拥有原引用，撤权后也不能借“回查已处理”还原原事项。
  atomic(db,()=>revokePost(db,scopeOf(db,scope),work.steps[0].postId))
  assert.equal(projectOutcome(db,original),undefined)
})

test('在途补充的停止与接收分别留证，不把停止当成已纳入，不为下游生成审批',t=>{
  const ctx=fixture(t),work=project(ctx)
  const {db,queue,edit}=ctx
  queue({kind:'capacity',capacity:2,expected:0})
  queue({kind:'budget',taskId:work.taskId,version:1,amount:2,revision:0})
  queue({kind:'dispatch'})
  const saved=record(ctx,work)
  const original=projectSources(db)
  assert.deepEqual(original.map(x=>x.kind),['unknown'])
  // 停止后原标识不变，但核实对象已变，旧操作不再有效。
  signal(ctx,'stopped')
  const [stopped]=projectSources(db)
  assert.equal(stopped.decision,original[0].decision)
  assert.notEqual(stopped.revision,original[0].revision)
  assert.match(stopped.reason,/等待接收/)
  // 接收仍非用户确认。拒绝本次变更只留下只读结论，不能复活原冻结的审批。
  signal(ctx,'received')
  const [received]=projectSources(db)
  assert.equal(received.decision,stopped.decision)
  assert.equal(received.kind,'dispatch')
  assert.match(received.reason,/已接收/)
  edit(saved,{kind:'cancel',reason:secret})
  assert.match(projectOutcome(db,received)!,/已拒绝/)
  assert.equal(projectSources(db).length,0)
})

test('同名同号任务按项目隔离，待批只计原申请，过期、撤任和旁支变化分别核验',t=>{
  const ctx=fixture(t),a=project(ctx),b=project(ctx,true,a.taskId)
  const {db}=ctx
  // 此处只构造一个模拟待批事实，原审批号相同但范围不同。确认前不得有任何真实副作用。
  db.prepare("UPDATE org_work SET approvalId='申请内容不得返回' WHERE title='开发登录'").run()
  const approvals=projectSources(db).filter(r=>r.kind==='approval')
  assert.equal(new Set(approvals.map(row=>row.decision)).size,2)
  assert.doesNotMatch(JSON.stringify(approvals),/申请内容|正文不得/)
  const first=projectSources(db,a.scope)
  assert.ok(first.every(row=>row.scopeId===a.scope))
  // 撤任路径可只更新工作状态而不置 expired，旧待批必须立即失效。
  atomic(db,()=>{
    const postId=b.steps[0].postId
    impactWork(db,b.scope,{postId},true)
    revokePost(db,scopeOf(db,b.scope),postId)
  })
  assert.deepEqual(projectSources(db,a.scope),first)
  assert.equal(projectSources(db,b.scope).length,0)
  db.prepare('UPDATE org_work SET expired=1 WHERE scope=?').run(a.scope)
  assert.ok(!projectSources(db).some(row=>row.kind==='approval'))
  assert.throws(()=>projectSources(db,''),/SCOPE_DENIED/)
})

test('额度耗尽只有一项，失联或失败不退款，追加后原提示只读且不会自动启动',t=>{
  const ctx=fixture(t),work=project(ctx,false)
  const {queue,db}=ctx,{taskId}=work
  queue({kind:'capacity',capacity:3,expected:0})
  queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  queue({kind:'dispatch'})
  const list=projectSources(db)
  assert.deepEqual(list.map(i=>i.kind),['running','budget'])
  const budget=list[1]
  assert.match(budget.progress!,/已用 1 \/ 1.*剩余 0.*未知/)
  // 失联与额度是同一任务的两个独立决定。核实失败后不退款，预算版本不变。
  signal(ctx,'unknown')
  const [unknown,blocked]=projectSources(db)
  assert.equal(unknown.kind,'unknown')
  assert.deepEqual(blocked,budget)
  signal(ctx,'failed')
  assert.match(projectOutcome(db,unknown)!,/失败/)
  assert.deepEqual(projectSources(db).map(row=>row.kind),['failure','budget'])
  // 追加只改变额度条件，不允许总览读取顺便调度。
  queue({kind:'budget',taskId,version:1,amount:2,revision:1})
  assert.match(projectOutcome(db,budget)!,/已追加/)
  assert.deepEqual(projectSources(db).map(row=>row.kind),['failure','dispatch'])
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,1)
})

test('名额占满仍保留已耗尽任务的一份额度决定，释放名额不产生新通知',t=>{
  const ctx=fixture(t),{db,queue}=ctx,{taskId}=project(ctx,false)
  // 两项均未设置时只显示等待配置；没有用户追加记录，不能假称额度已耗尽。
  assert.ok(!projectSources(db).some(row=>row.kind==='budget'))
  queue({kind:'capacity',capacity:1,expected:0})
  queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  const full=queue({kind:'dispatch'})
  // 调度器仍按原优先级解释并发瓶颈。总览独立保留共享额度决定，不能按两个等待者重复计数。
  assert.deepEqual(full.groups[0].rows.map(row=>row.status),['执行中','等待名额','等待名额'])
  const budgets=projectSources(db).filter(row=>row.kind==='budget')
  assert.equal(budgets.length,1)
  assert.match(budgets[0].progress!,/已用 1 \/ 1.*剩余 0/)
  signal(ctx,'done')
  assert.deepEqual(projectSources(db).filter(row=>row.kind==='budget'),budgets)
  // 追加后，原额度结论只读。恢复可调度条件不能让回查动作启动任何一个等待者。
  queue({kind:'budget',taskId,version:1,amount:1,revision:1})
  assert.match(projectOutcome(db,budgets[0])!,/已追加/)
  assert.ok(!projectSources(db).some(row=>row.kind==='budget'))
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,1)
})

test('预留占满名额和额度时只提示一次，证实未启动退还预留不能冒充追加额度',t=>{
  const ctx=fixture(t),{db,queue}=ctx,{taskId}=project(ctx,false)
  queue({kind:'capacity',capacity:1,expected:0})
  queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  const {itemId}=token(ctx,0)
  // 停在领取事务之后，尚无任何启动事实。其他两项此时共享一个被预留占满的额度。
  atomic(db,()=>arm(db,itemOf(db,itemId)))
  const ticket=claim(db,itemOf(db,itemId))
  assert.ok(ticket)
  const budgets=projectSources(db).filter(row=>row.kind==='budget')
  assert.equal(budgets.length,1)
  assert.match(budgets[0].progress!,/已用 0 \/ 1.*预留 1.*剩余 0/)
  // 明确未启动只归还预留。旧提示既无追加事实，也不能再被核作当前待办。
  startFact(db,ticket,'notStarted')
  assert.equal(projectOutcome(db,budgets[0]),undefined)
  assert.ok(!projectSources(db).some(row=>row.kind==='budget'))
})

test('等待前序或失权时，即使额度与名额均已耗尽也不产生额度决定',t=>{
  const ctx=fixture(t),{db,queue}=ctx,{taskId}=project(ctx)
  queue({kind:'capacity',capacity:1,expected:0})
  queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  queue({kind:'dispatch'})
  // 两步都依赖第一步完成，不可仅根据剩余次数推断已有用户决定。
  assert.ok(!projectSources(db).some(row=>row.kind==='budget'))
  // 在独立库复核无依赖的两条旁支。只撤销这两项的原任职，第一条继续占用。
  const other=fixture(t),work=project(other,false)
  other.queue({kind:'capacity',capacity:1,expected:0})
  other.queue({kind:'budget',taskId:work.taskId,version:1,amount:1,revision:0})
  other.queue({kind:'dispatch'})
  assert.ok(projectSources(other.db).some(row=>row.kind==='budget'))
  atomic(other.db,()=>{
    for (const step of work.steps.slice(1)) revokePost(other.db,scopeOf(other.db,work.scope),step.postId)
  })
  assert.deepEqual(projectSources(other.db).map(row=>row.kind),['running'])
})

test('已暂停和待批的工作不能被解释成追加额度即可启动',t=>{
  const ctx=fixture(t),{db,queue}=ctx,{scope,taskId,steps}=project(ctx,false)
  queue({kind:'capacity',capacity:1,expected:0})
  queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  // 一个暂停，一个有独立申请。总览只能给这两条各自的处理入口。
  queue({kind:'act',...token(ctx,1),action:'pause'})
  db.prepare("UPDATE org_work SET approvalId='虚构许可' WHERE scope=? AND postId=?").run(scope,steps[2].postId)
  queue({kind:'dispatch'})
  assert.deepEqual(projectSources(db).map(row=>row.kind).sort(),['approval','failure','running'])
})

test('原负责人草案换任即失效，已确认分工不改派，普通取消可回查',t=>{
  const ctx=fixture(t),work=project(ctx)
  const {db,plan,edit}=ctx,{scope,steps}=work
  const first=plan({kind:'new',entry:'project',scopeId:scope,postId:steps[0].postId,leadRevision:1,body:secret}).model!
  edit(first,{kind:'save',form:{...first.form,acceptance:'核对'}})
  const before=projectSources(db)
  assert.equal(before.filter(r=>r.target.page==='plan').length,1)
  // 只有负责人身份的草案受任期约束，原执行者没有被撤任，已确认步骤仍然有效。
  atomic(db,()=>changeLead(db,scope,{postId:steps[1].postId,leadRevision:1}))
  assert.deepEqual(projectSources(db),before.filter(row=>row.target.page!=='plan'))
  const own=plan({kind:'new',entry:'project',scopeId:scope,body:secret}).model!
  const saved=edit(own,{kind:'save',form:{...own.form,acceptance:'核对'}}).model!
  const item=projectSources(db).find(row=>row.target.page==='plan')!
  assert.doesNotMatch(JSON.stringify(item),/正文不得/)
  edit(saved,{kind:'cancel',reason:secret})
  assert.match(projectOutcome(db,item)!,/已取消/)
})

test('同任务两个独立待批分别计数，已拒绝和已经开始的回合不生成新申请',t=>{
  const {db,personal}=fixture(t)
  const taskId=randomUUID(),planId=randomUUID(),postId=scopeOf(db,personal).leadId!
  const steps=Array.from({length:4},()=>randomUUID())
  atomic(db,()=>{
    // 使用组织模块现成的待批模拟数据结构，第三项明确拒绝，第四项已启动，均不能被当成新的决定。
    steps.forEach((id,i)=>registerWork(db,personal,{id,title:'同名待核对',planId,postId,
      approvalId:randomUUID(),state:i===3?'running':'waiting'}))
    db.prepare("UPDATE org_work SET state='paused' WHERE scope=? AND id=?").run(personal,steps[2])
    registerLeadTask(db,personal,{taskId,planId,version:1,title:'虚构范围测试',deliveryId:postId,
      proposerId:null,refusedWorkIds:[steps[2]]})
  })
  const approvals=projectSources(db)
  assert.deepEqual(approvals.map(row=>row.target),steps.slice(0,2).map(stepId=>({page:'work',taskId,stepId})))
  assert.equal(new Set(approvals.map(row=>row.decision)).size,2)
})

test('主会话拆句从草案到首版任务，模拟完成只进近期，不携带原句或路径',t=>{
  const {db,personal,plan,edit,queue}=fixture(t)
  const message='核对 C:/虚构/内部记录'
  const batch=plan({kind:'batch',message,items:[{index:0,scopeId:personal}]})
  const [draft]=projectSources(db)
  assert.equal(draft.kind,'dispatch')
  assert.doesNotMatch(JSON.stringify(draft),/虚构|内部记录/)
  // 首版草案没有正式任务号，确认后的历史只能按原草案编号回查。
  const model=plan({kind:'open',entry:'hub',draftId:batch.draftIds![0],scopeId:personal}).model!
  const ready=edit(model,{kind:'review',form:{...model.form,acceptance:'仅核对本地记录'}}).model!
  const {taskId}=edit(ready,{kind:'confirm',reviewId:ready.reviewId!})
  assert.ok(taskId)
  assert.match(projectOutcome(db,draft)!,/已确认 v1/)
  // 派发和验收分开。即使模拟端已完成，近期结果只给回查原任务的入口。
  queue({kind:'capacity',capacity:1,expected:0})
  queue({kind:'budget',taskId,version:1,revision:0,amount:1})
  const [waiting]=projectSources(db)
  assert.equal(waiting.kind,'dispatch')
  const first=queue({kind:'dispatch'}).groups[0].rows[0]
  queue({kind:'sample',signal:'done',itemId:first.itemId,token:first.token})
  assert.match(projectOutcome(db,waiting)!,/原尝试已完成/)
  const rows=projectSources(db)
  assert.deepEqual(rows.map(row=>row.kind),['recent'])
  assert.deepEqual(rows[0].target,{page:'queue',taskId,itemId:first.itemId})
  assert.doesNotMatch(JSON.stringify(rows),/虚构|内部记录|已验收/)
})

test('长会话投影只读，排队消息不增加决定，读取没有真实调用',t=>{
  const {db,personal}=fixture(t),lane=randomUUID()
  atomic(db,()=>{
    const source=questionSource(db,personal,secret)
    for (let i=0;i<480;i++) enqueue(db,source,source.input,lane)
  })
  // 禁止所有写入后计时一次。性能数字只供本地观察，不作为硬阈值或真实引擎性能。
  db.exec('PRAGMA query_only=ON')
  const start=performance.now()
  const rows=projectSources(db)
  t.diagnostic('本机合成 480 条同会话等待消息，读取 '+Math.round(performance.now()-start)+' 毫秒')
  assert.equal(rows.length,1)
  assert.equal(rows[0].group,'running')
  assert.doesNotMatch(JSON.stringify(rows),/正文不得/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,0)
})

/** 每次取当前队列核对号，只返回指定位置的原项身份。后续消息和重试都须从本次快照分别取号。 */
function token({queue}:Fixture,index:number) {
  const {itemId,token}=queue({kind:'list'}).groups[0].rows[index]
  return {itemId,token}
}

test('整步撤回不能把其他步骤的完成算为整项交付，正式移除该步后才按新版计算',t=>{
  const ctx=fixture(t),{db,queue}=ctx,{scope,taskId}=project(ctx,false)
  queue({kind:'capacity',capacity:3,expected:0})
  queue({kind:'budget',taskId,version:1,amount:3,revision:0})
  queue({kind:'act',...token(ctx,2),action:'withdraw'})
  // 首版仍有一个未启动的完整步骤。单凭其余两步完成不能标为整项已完成。
  const pending=projectSources(db).find(row=>row.kind==='dispatch')!
  assert.equal(queue({kind:'dispatch'}).groups[0].status,'执行中')
  for (const i of [0,1]) queue({kind:'sample',...token(ctx,i),signal:'done'})
  const partial=queue({kind:'list'}).groups[0]
  assert.deepEqual(partial.rows.map(row=>row.status),['已完成','已完成','已撤回'])
  assert.equal(partial.status,'部分撤回')
  assert.ok(!projectSources(db).some(row=>row.kind==='recent'))
  // 新版明确删除未启动的第三步，已完成的独立工作沿用原身份，旧通知不能指向新版本。
  const {snapshot}=readPlanHistory(db,scope,taskId).versions[0].review
  const form={...snapshot.form,steps:snapshot.form.steps.slice(0,2)}
  const review=reviewPlan(planContext(db,scope,false),form,snapshot)
  atomic(db,()=>publishPlan(db,scope,{taskId,draftId:randomUUID(),baseVersion:1,requestId:randomUUID(),review}))
  const current=queue({kind:'list'}).groups[0]
  assert.deepEqual([current.version,current.rows.length,current.status],[2,2,'待核对成果'])
  assert.deepEqual(projectSources(db).map(row=>[row.kind,row.version]),[['recent',2]])
  // 已完成的结果只在真正空待办下提示，不能增加一条待办，也不能出现在另一个项目的空筛选中。
  const entries=combine(projectSources(db))
  const view=listItems(entries,{kind:'list',filter:{group:'pending'}})
  assert.deepEqual([view.pending,view.total,view.items.length,view.latest?.version],[0,0,0,2])
  assert.equal(listItems(entries,{kind:'list',filter:{group:'pending',scopeId:randomUUID()}}).latest,undefined)
  assert.equal(projectOutcome(db,pending),undefined)
})

test('已派发通知只认原回合，撤回后续消息不撤回原步骤，重试成功不能改写首轮失败',t=>{
  const ctx=fixture(t),{db,queue}=ctx,{taskId,scope,steps}=project(ctx,false)
  queue({kind:'capacity',capacity:3,expected:0})
  queue({kind:'budget',taskId,version:1,amount:5,revision:0})
  const [pending]=projectSources(db)
  assert.equal(pending.kind,'dispatch')
  assert.equal(projectOutcome(db,pending),undefined)
  // 等待时追加调用次数不是启动。调度多项时必须核实待办指向的那一条。
  queue({kind:'budget',taskId,version:1,amount:1,revision:1})
  assert.equal(projectOutcome(db,pending),undefined)
  queue({kind:'dispatch'})
  assert.match(projectOutcome(db,pending)!,/已启动/)
  queue({kind:'follow',...token(ctx,0),body:'这是同一会话的第二条'})
  queue({kind:'act',...token(ctx,3),action:'withdraw'})
  // 原尝试有确切失败记录。同一位置重试完成后，回查原调度仍只能显示首次失败。
  signal(ctx,'failed')
  assert.match(projectOutcome(db,pending)!,/失败/)
  queue({kind:'act',...token(ctx,0),action:'retry'})
  for (const i of [0,1,2]) queue({kind:'sample',...token(ctx,i),signal:'done'})
  assert.match(projectOutcome(db,pending)!,/失败/)
  // 仅撤回追发时原工作仍有完整的完成证据，队列和总览都可提示用户核对成果。
  assert.equal(queue({kind:'list'}).groups[0].status,'待核对成果')
  assert.deepEqual(projectSources(db).map(row=>row.kind),['recent'])
  // 已完成的回合也须保有原任职，撤权后只允许通用失效提示。
  atomic(db,()=>revokePost(db,scopeOf(db,scope),steps[0].postId))
  assert.equal(projectOutcome(db,pending),undefined)
})

test('中途暂停再恢复属于另一决定，不能以恢复或其他步骤启动补证旧调度',t=>{
  const ctx=fixture(t),{db,queue}=ctx,{taskId}=project(ctx,false)
  queue({kind:'capacity',capacity:3,expected:0})
  queue({kind:'budget',taskId,version:1,amount:3,revision:0})
  const [pending]=projectSources(db)
  assert.equal(pending.kind,'dispatch')
  // 同一任务另两步先启动，原条目随后由独立的恢复决定启动，原调度引用始终不能借用新决定。
  queue({kind:'act',...token(ctx,0),action:'pause'})
  queue({kind:'dispatch'})
  assert.equal(projectOutcome(db,pending),undefined)
  queue({kind:'act',...token(ctx,0),action:'resume'})
  signal(ctx,'done')
  assert.equal(projectOutcome(db,pending),undefined)
})

test('仅有预留或已证实未启动时不报告原调度成功，即使原位置重试后已经完成',t=>{
  const ctx=fixture(t),{db,queue}=ctx,{taskId}=project(ctx)
  queue({kind:'capacity',capacity:1,expected:0})
  queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  const pending=projectSources(db).find(row=>row.kind==='dispatch')!
  const {itemId}=token(ctx,0)
  // 在真实队列领取与启动之间停下，模拟执行端确认这次未能启动。名额退回不能凭空补出成功证据。
  atomic(db,()=>arm(db,itemOf(db,itemId)))
  const ticket=claim(db,itemOf(db,itemId))
  assert.ok(ticket)
  assert.equal(projectOutcome(db,pending),undefined)
  startFact(db,ticket,'notStarted')
  assert.equal(projectOutcome(db,pending),undefined)
  // 重试属于新回合。不能越过未启动的尝试去找下一次成功。
  queue({kind:'act',...token(ctx,0),action:'retry'})
  signal(ctx,'done')
  assert.equal(projectOutcome(db,pending),undefined)
})

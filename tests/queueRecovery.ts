import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import type {QueueCommand,QueueRow} from '../shared/queue'
import {Records} from '../desktop/records'
import {OrganizationService} from '../desktop/organization'
import {initializeOrg} from '../desktop/orgRecords'
import {listWork,withdrawWork} from '../desktop/orgWork'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan,readPlanHistory,recordChange} from '../desktop/planWork'
import {arm} from '../desktop/queueState'
import {atomic,items} from '../desktop/queueRecords'
import {claim,recoverQueue,startFact} from '../desktop/queueSchedule'
import {finish} from '../desktop/queueFacts'

/** 新建本次独有的测试目录。只回收对应的合成库，不递归清理目录或复用个人应用路径。 */
function isolated(t:TestContext,close?:()=>void) {
  const parent=realpathSync(tmpdir()),dir=mkdtempSync(join(parent,'bandi-test-queue-'))
  const file=join(dir,'bandi-p2.sqlite')
  t.after(()=>{
    // Windows 不允许删除打开的 SQLite 文件。先关闭本例最后一条连接，避免分散清理钩子顺序造成占用。
    close?.()
    assert.equal(dirname(dir),parent)
    assert.equal(realpathSync(dir),dir)
    unlinkSync(file)
    rmdirSync(dir)
  })
  return {dir,file}
}

/** 每例均从本地用户确认的个人任务开始，独立执行步骤只有本机文字，没有任何项目目录。 */
function seed(db:DatabaseSync) {
  const scope=String(db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id)
  const taskId=randomUUID(),context=planContext(db,scope,false)
  const postId=context.scope.leadId!
  const review=reviewPlan(context,{goal:'整理虚构清单',acceptance:'列出三项',deliverySkill:'项目跟进',
    proposer:{role:'user',postId:'',leadRevision:0},deliveryId:postId,basis:'',feedback:'',
    steps:[{key:'a',title:'列清单',input:'按三个样本排序',postId,skill:'项目跟进',override:'',resourceIds:[],
      dependsOn:[],requiresDelivery:true,independent:false}]})
  atomic(db,()=>publishPlan(db,scope,{taskId,baseVersion:0,draftId:randomUUID(),requestId:randomUUID(),review}))
  return {scope,taskId}
}

/** 本地组织桥和队列模拟能力须分别启用。测试每次服务重开均重新建立连接，不改写既有业务库。 */
function session(db:DatabaseSync) {
  const service=new OrganizationService(db,false,true)
  /** 常规请求必须返回本机回执，以下测试另对拒绝路径直接断言错误码。 */
  function send(command:QueueCommand) {
    const result=service.handle({op:'queue',requestId:randomUUID(),command})
    assert.equal(result.error,undefined)
    assert.ok(result.queue)
    return result.queue.view
  }
  return {db,send,service}
}

/** 显式设置一个测试名额和一次调用额度。核验时仅为持有者签发一次预留，尚无启动事实。 */
function fixture(t:TestContext) {
  let db:DatabaseSync
  const {dir}=isolated(t,()=>{if (db?.isOpen) db.close()})
  const open=()=>new Records(dir,{initialize:initializeOrg}).db
  db=open()
  const {scope,taskId}=seed(db),api=session(db)
  api.send({kind:'capacity',capacity:1,expected:0})
  api.send({kind:'budget',taskId,version:1,revision:0,amount:1})
  /** 模拟进程在任意阶段退出，重开只核实本库未终结尝试，不再次调用执行端。 */
  function reopen() {
    db.close()
    db=open()
    recoverQueue(db)
    return session(db)
  }
  return {...api,scope,taskId,reopen}
}

/** 主动拆开预留与启动，以检验中间失联时额度、当前尝试和展示的实际边界。 */
function reserve(db:DatabaseSync) {
  atomic(db,()=>arm(db,items(db)[0]))
  const ticket=claim(db,items(db)[0])
  assert.ok(ticket)
  return ticket
}

/** 模拟回执必须来自此次查看的精确条目，不能用历史按钮作用于下一次尝试。 */
function address({itemId,token}:QueueRow) {
  return {itemId,token}
}

test('预留后失联重开只待核实，证实未启动才退款，须另行重试',t=>{
  const old=fixture(t)
  reserve(old.db)
  // 故意在领取后、启动事实落库前断开连接，重开时既不能扣为已用，也不能让其他请求复用。
  const {db,send}=old.reopen()
  const view=send({kind:'list'}),group=view.groups[0],first=group.rows[0]
  assert.deepEqual([view.occupied,group.budget.used,group.budget.held,first.status],[1,0,1,'待核实'])
  assert.deepEqual(first.signals,['started','notStarted'])
  assert.equal(send({kind:'dispatch'}).groups[0].rows[0].attempts,0)
  // 只有确定未启动的回执归还本次预留。单纯调度不可再试，用户确认重试后另建一个尝试。
  const denied=send({kind:'sample',signal:'notStarted',...address(first)})
  assert.deepEqual([denied.occupied,denied.groups[0].budget.held],[0,0])
  const same=send({kind:'dispatch'}).groups[0].rows[0]
  assert.equal(same.attempts,0)
  assert.equal(send({kind:'act',action:'retry',...address(same)}).groups[0].budget.used,1)
  // 复测保留两次尝试的先后，防止覆盖未启动的旧记录后只剩最终计量看似正确。
  const states=db.prepare('SELECT state FROM queue_attempts ORDER BY rowid').all()
  assert.deepEqual(states.map(x=>x.state),['notStarted','running'])
})

test('未知预留重开后补到实际启动，原尝试只计一次，停止未核实前不释放',t=>{
  const old=fixture(t),ticket=reserve(old.db)
  startFact(old.db,ticket,'unknown')
  const first=old.reopen()
  const held=first.send({kind:'list'}).groups[0].rows[0]
  // 启动证据迟到时只把原预留转为一次消耗，名额应从领取起一直保留到核实终态。
  const active=first.send({kind:'sample',signal:'started',...address(held)})
  assert.deepEqual([active.occupied,active.groups[0].budget.held,active.groups[0].budget.used],[1,0,1])
  first.send({kind:'act',action:'stop',...address(active.groups[0].rows[0])})
  // 进程重开不代表收到停止依据。旧线程、错回合与不对应的凭证不得影响真实预留。
  const second=old.reopen()
  const prior=second.send({kind:'list'})
  const row=prior.groups[0].rows[0]
  assert.deepEqual([prior.occupied,row.status,row.attempts],[1,'待核实',1])
  for (const key of ['id','turnId','threadId'])
    assert.throws(()=>atomic(second.db,()=>finish(second.db,{...ticket,[key]:randomUUID()},'stopped')),/REVISION_CONFLICT/)
  // 错误凭据被拒绝后，原回合仍可正常结算。确认停止后不能再用同一尝试改报完成。
  const result=second.send({kind:'sample',signal:'stopped',...address(row)})
  assert.equal(result.occupied,0)
  assert.equal(result.groups[0].budget.used,1)
  assert.equal(second.db.prepare('SELECT id FROM queue_attempts').get()?.id,ticket.id)
  assert.throws(()=>atomic(second.db,()=>finish(second.db,ticket,'done')),/REVISION_CONFLICT/)
})

test('失败后旧组织卡不可撤回既有执行，增加额度不重新发起',t=>{
  const {scope,taskId,db,send}=fixture(t)
  const first=send({kind:'dispatch'}).groups[0].rows[0]
  const failed=send({kind:'sample',signal:'failed',...address(first)})
  assert.equal(failed.occupied,0)
  // 失败后工作卡可能显示暂停，但已有实际尝试。展示能力和直接撤回入口必须同时受限。
  const [step]=listWork(db,scope)
  assert.equal(step.canWithdraw,false)
  assert.throws(()=>atomic(db,()=>withdrawWork(db,scope,step.id)),/REVISION_CONFLICT/)
  // 上次失败的回合保留原有调用数，只有用户确认原配置后才能另行启动。
  send({kind:'budget',taskId,version:1,amount:1,revision:1})
  const waiting=send({kind:'dispatch'}).groups[0].rows[0]
  assert.deepEqual([waiting.status,waiting.attempts],['失败',1])
  const retried=send({kind:'act',action:'retry',...address(waiting)})
  assert.equal(retried.groups[0].budget.used,2)
  assert.equal(db.prepare('SELECT count(DISTINCT threadId) AS n FROM queue_attempts').get()?.n,2)
})

test('只预留时收到补充，核实未启动后无需伪造原执行者签收',t=>{
  const {db,send,scope,taskId}=fixture(t)
  const ticket=reserve(db)
  startFact(db,ticket,'unknown')
  // 补充先于未启动凭据到达，登记时仍按可能在途的尝试处理，不能预先排除接收要求。
  const target={taskId,baseVersion:1,draftId:randomUUID(),requestId:randomUUID()}
  atomic(db,()=>recordChange(db,scope,{...target,entry:'hub',body:'补充核对项',affected:['a']}))
  const row=send({kind:'list'}).groups[0].rows[0]
  send({kind:'sample',signal:'notStarted',...address(row)})
  // 只有明确未启动才允许按等待项重新核对。确认第二版不生成原版的接收或执行证据。
  const base=readPlanHistory(db,scope,taskId).versions[0].review.snapshot
  const steps=base.form.steps.map(step=>({...step,input:step.input+' 补充核对项'}))
  const review=reviewPlan(planContext(db,scope,false),{...base.form,steps},base)
  atomic(db,()=>publishPlan(db,scope,{...target,review,requestId:randomUUID()}))
  const events=readPlanHistory(db,scope,taskId).events
  assert.deepEqual(events.map(event=>event.label),['已确认','已记录，等待接收','已纳入计划'])
  assert.equal(send({kind:'list'}).groups[0].budget.used,0)
})

test('普通问题在原会话有序受理，中断后不复用更早的成功线程',t=>{
  const {db,send}=fixture(t)
  // 首次成功后模拟一次中断，再发送新问题。三个请求都走普通问答入口，不应消耗任务额度。
  for (const [i,signal] of (['done','failed','done'] as const).entries()) {
    const view=send({kind:'question',body:'第 '+(i+1)+' 个虚构问题？'})
    const group=view.groups.find(g=>!g.taskId)!
    assert.equal(view.groups.length,2)
    assert.equal(group.budget.used,0)
    send({kind:'sample',signal,...address(group.rows[i])})
  }
  // 第三条由用户主动发出，前一条的失败不会被重试，也不借用第一条的旧成功现场。
  const actual=db.prepare('SELECT threadId,turnId FROM queue_attempts ORDER BY rowid').all()
  assert.equal(actual.length,3)
  assert.equal(actual[0].threadId,actual[1].threadId)
  assert.notEqual(actual[1].threadId,actual[2].threadId)
  assert.equal(new Set(actual.map(a=>a.turnId)).size,3)
})

test('模拟端权限独立于分工试验，副窗不得借主会话发送或设置名额',t=>{
  const {db,scope}=fixture(t)
  for (const service of [new OrganizationService(db),new OrganizationService(db,true,true)]) {
    // 明示个人范围也不能绕过入口限制，拒绝必须发生在创建任何尝试之前。
    const submit=(command:QueueCommand)=>service.handle({op:'queue',command,requestId:randomUUID()})
    for (const cmd of [{kind:'question',body:'未授权问题'},{kind:'capacity',capacity:8,expected:1},{kind:'list'}] as const)
      assert.equal(submit(cmd).error,'SCOPE_DENIED')
    assert.equal(submit({kind:'list',scopeId:scope}).error,'SCOPE_DENIED')
  }
  // 即使允许队列模拟，也不得由窗口传入引擎覆盖已核对的执行配置。
  const raw=new OrganizationService(db,false,true)
  assert.equal(raw.handle({op:'queue',requestId:randomUUID(),command:{kind:'dispatch',engine:'Codex'}}).error,'INVALID_REQUEST')
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,0)
})

test('本轮合成的试验库版本 1 至 4 都只读拒绝，不补建队列、预留和任务事实',t=>{
  for (const version of [1,2,3,4]) {
    const {dir,file}=isolated(t)
    const db=new DatabaseSync(file)
    db.exec(`PRAGMA application_id=0x42445032;PRAGMA user_version=${version};CREATE TABLE marker(id TEXT)`)
    db.close()
    // 所有文件由本例刚刚创建，逐字节检查拒绝打开不改变旧样本。
    const before=readFileSync(file)
    assert.throws(()=>new Records(dir,{initialize:initializeOrg}),/DATABASE_CONFLICT/)
    assert.deepEqual(readFileSync(file),before)
  }
})

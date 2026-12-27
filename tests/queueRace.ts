import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {isMainThread,parentPort,Worker,workerData} from 'node:worker_threads'
import {OrganizationService} from '../desktop/organization'
import {appoint,initializeOrg,revokePost,scopeOf} from '../desktop/orgRecords'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan,readPlanHistory,recordChange} from '../desktop/planWork'
import {atomic} from '../desktop/queueRecords'
import type {QueueCommand,QueueRow} from '../shared/queue'
import type {PlanStep} from '../shared/planRules'

type Session={db:DatabaseSync,service:OrganizationService}
type Case=Session & {file:string,taskId:string}
type Actor={file:string,gate:SharedArrayBuffer,command:QueueCommand}

/** 两个独立工作线程和重开观察者都使用新的连接。等待仅限测试数据库争用，不重试业务命令。 */
function connect(file:string):Session {
  const db=new DatabaseSync(file,{timeout:5000})
  return {db,service:new OrganizationService(db,false,true)}
}

/** 测试只走受限本地队列入口，没有真实执行器或网络配置。所有成功用例必须返回可观察的队列视图。 */
function submit({service}:Session,command:QueueCommand,requestId:string=randomUUID()) {
  const result=service.handle({op:'queue',command,requestId})
  assert.equal(result.requestId,requestId)
  assert.equal(result.error,undefined)
  assert.ok(result.queue)
  return result.queue.view
}

/** 直接确认一个或两个无依赖步骤，使用不同执行者与会话。两项共享本任务的额度，不绑定目录。 */
function seed(db:DatabaseSync,pair:boolean) {
  const scope=randomUUID(),taskId=randomUUID()
  db.exec('BEGIN IMMEDIATE; CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
  initializeOrg(db,randomUUID())
  db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'虚构商城','project')").run(scope)
  const project=scopeOf(db,scope)
  const steps:PlanStep[]=(pair?['核对登录','整理提示']:['核对登录']).map((title,index)=>{
    const postId=appoint(db,project,{botName:index?'小禾':'小林',skills:['项目跟进'],engine:'Codex'},!index)
    return {key:'step'+index,title,input:'仅使用虚构样本',postId,skill:'项目跟进',override:'',dependsOn:[],
      resourceIds:[],requiresDelivery:false,independent:false}
  })
  // 仅调用正式方案登记，不手工写入队列表、预留表或模拟端回执。确认本身不得触发启动。
  const review=reviewPlan(planContext(db,scope,false),{goal:'商城登录核对',acceptance:'按项列出可核对结论',
    basis:'',feedback:'',proposer:{role:'user',postId:'',leadRevision:0},deliveryId:steps[0].postId,deliverySkill:'项目跟进',steps})
  publishPlan(db,scope,{taskId,baseVersion:0,draftId:randomUUID(),requestId:randomUUID(),review})
  db.exec('COMMIT')
  return taskId
}

/** 每例单独建库，初始两个名额、一次任务额度。只销毁本例已知文件，拒绝清理其他位置或递归遍历。 */
async function isolated<T>(pair:boolean,run:(context:Case)=>Promise<T>) {
  const parent=realpathSync(tmpdir())
  const root=mkdtempSync(join(parent,'bandi-queue-race-'))
  const file=join(root,'测试.sqlite')
  const current=connect(file)
  try {
    const taskId=seed(current.db,pair)
    // 重开必须替换清理逻辑持有的同一个连接引用，否则新连接会在 Windows 上继续占用临时文件。
    const state=Object.assign(current,{file,taskId})
    const configured=submit(state,{kind:'capacity',capacity:2,expected:0})
    assert.equal(configured.occupied,0)
    const ready=submit(state,{kind:'budget',taskId,version:1,amount:1,revision:0})
    // 分别设置额度与名额后仍不自动启动。两个独立步骤必须使用不同会话，避免串行限制掩盖超额启动。
    assert.equal(ready.groups.length,1)
    assert.equal(ready.occupied,0)
    assert.equal(new Set(ready.groups[0].rows.map(row=>row.lane)).size,pair?2:1)
    return await run(state)
  } finally {
    if (current.db.isOpen) current.db.close()
    assert.equal(dirname(root),parent)
    assert.equal(realpathSync(root),root)
    unlinkSync(file)
    rmdirSync(root)
  }
}

/** 关闭完整服务再重开同一本次虚构库。禁止替服务重填状态、续派或人工修正预留。 */
function reopen(context:Case) {
  context.db.close()
  Object.assign(context,connect(context.file))
}

/** 两个连接先看到同一份待发列表再同时提交。服务空调度也可成功，因此只用持久化事实判定谁获胜。 */
function compete({file,gate,command}:Actor) {
  const current=connect(file)
  try {
    const before=submit(current,{kind:'list'})
    assert.equal(before.occupied,0)
    assert.equal(before.groups[0].budget.used,0)
    const ready=new Int32Array(gate)
    // 原子计数确保两个工作线程都完成预检，才允许其中任何一个执行写请求。
    if (Atomics.add(ready,0,1)===0) assert.notEqual(Atomics.wait(ready,0,1,10000),'timed-out')
    else Atomics.notify(ready,0)
    const requestId=randomUUID()
    const result=current.service.handle({op:'queue',requestId,command})
    assert.equal(result.requestId,requestId)
    // 数据库忙、未返回视图或范围错误都不能解释为计划中的业务冲突。
    if (result.error) assert.equal(result.error,'REVISION_CONFLICT')
    else assert.ok(result.queue)
    parentPort!.postMessage(result.error?'修订冲突':'已受理')
  } finally {current.db.close()}
}

/** 独立线程使用相同临时构建，只有 SQLite 文件和同步计数器共享。退出后聚合结果，防止提前重开。 */
function launch(actor:Actor):Promise<string> {
  return new Promise((resolve,reject)=>{
    const thread=new Worker(__filename,{workerData:actor})
    let answer:string|undefined
    thread.once('message',message=>{answer=message})
    thread.once('error',reject)
    // 消息可能先于连接关闭到达，必须等线程正常退出再让主线程重开临时库。
    thread.once('exit',code=>{
      if (code===0&&answer) resolve(answer)
      else reject(Error('缺少独立连接的队列结果'))
    })
  })
}

/** 两端均已退出才允许清理。并发失败时保留原断言错误，不把第二个连接未退出误报为清理失败。 */
async function race(file:string,second:QueueCommand) {
  const gate=new SharedArrayBuffer(4)
  const left=launch({file,gate,command:{kind:'dispatch'}})
  const right=launch({file,gate,command:second})
  const outcomes=await Promise.allSettled([left,right])
  return outcomes.map(row=>{
    if (row.status==='rejected') throw row.reason
    return row.value
  })
}

/** 对照服务视图、计量表和模拟执行尝试。受理数不代替启动数，未终结的已启动尝试仍应占一个名额。 */
function snapshot(context:Case,phase:string) {
  const {db}=context
  const {capacity,occupied,groups}=submit(context,{kind:'list'})
  const {budget,rows}=groups[0]
  const attempts=db.prepare(`SELECT a.id,a.state,a.startedAt,a.endedAt,q.ordinal FROM queue_attempts a
    JOIN queue_items q ON q.id=a.itemId ORDER BY a.rowid`).all()
  const calls=db.prepare('SELECT attemptId,state FROM queue_calls ORDER BY rowid').all()
  // 同一尝试不管收到几个重复回执都只能关联一个预留，真实受理记录必须可与服务状态逐项核对。
  assert.deepEqual(attempts.map(a=>a.id).sort(),calls.map(c=>c.attemptId).sort())
  assert.equal(rows.reduce((total,row)=>total+row.attempts,0),attempts.length)
  assert.equal(budget.used,attempts.filter(row=>row.startedAt!==null).length)
  assert.equal(budget.held,calls.filter(call=>call.state==='held').length)
  assert.equal(occupied,calls.filter(call=>call.state==='held'||call.state==='started').length)
  // 每次真实落库的模拟尝试须先预留、再启动。回执重放不能在同一尝试下重复写入任一事件。
  const labels=db.prepare('SELECT label FROM queue_events WHERE attemptId=? ORDER BY seq')
  for (const attempt of attempts) {
    const launch=labels.all(attempt.id).map(event=>event.label).filter(label=>label==='已预留'||label==='模拟已启动')
    assert.deepEqual(launch,attempt.startedAt?['已预留','模拟已启动']:['已预留'])
  }
  // 只保留相对顺序、受理及终态时点，禁止记录线程、回合、输入、路径或任何内部编号。
  return {阶段:phase,任务状态:groups[0].status,名额:capacity,占用:occupied,上限:budget.limit,已启动:budget.used,
    待核实预留:budget.held,剩余:budget.limit-budget.used-budget.held,额度修订:budget.revision,
    已启动结果未知:attempts.filter(row=>row.state==='unknown'&&row.startedAt!==null).length,
    尚未启动项:rows.filter(row=>row.attempts===0).length,
    步骤:rows.map(({title,status,attempts})=>({步骤:title,状态:status,尝试数:attempts})),
    模拟尝试:attempts.map(({ordinal,state,startedAt,endedAt})=>({步骤序号:ordinal,状态:state,开始:startedAt,结束:endedAt}))}
}

/** 只投影已落库事件的先后、时点和标签。事件明细可能包含内部引用，不用于脱敏证据。 */
function events({db}:Session) {
  const rows=db.prepare(`SELECT e.seq,e.at,e.label,q.ordinal FROM queue_events e
    JOIN queue_items q ON q.id=e.itemId ORDER BY e.seq`).all()
  assert.ok(rows.length)
  return rows.map(({seq,at,label,ordinal})=>({顺序:seq,步骤序号:ordinal,时点:at,事件:label}))
}

/** 旧请求原样重送须返回既有决定。原号换命令必须冲突，重送前后工作、计量与事件均不变化。 */
function replay(context:Case,command:QueueCommand) {
  const requestId=randomUUID()
  submit(context,command,requestId)
  const before=snapshot(context,'核对重送'),recorded=events(context)
  submit(context,command,requestId)
  // 原号改成调度请求，即使当前没有可执行项，也必须显式拒绝，不能只凭状态未变判定成功。
  const conflict=context.service.handle({op:'queue',requestId,command:{kind:'dispatch'}})
  assert.equal(conflict.error,'REQUEST_CONFLICT')
  assert.deepEqual(snapshot(context,'核对重送'),before)
  assert.deepEqual(events(context),recorded)
}

/** 仅使用当前步骤签发的决定凭据，每次状态变化后重新定位，防止把过期号当作用户执行许可。 */
function target(context:Case,match:(row:QueueRow)=>boolean) {
  const row=submit(context,{kind:'list'}).groups[0].rows.find(match)
  assert.ok(row)
  return {itemId:row.itemId,token:row.token}
}

/** 两次调度只可启动一个步骤。失去回执后先重开复查，追加一次不会自行触发调度。 */
async function lastCall(context:Case) {
  const history=[snapshot(context,'已确认并配置，未调度')]
  assert.equal(history[0].已启动,0)
  const results=await race(context.file,{kind:'dispatch'})
  const first=snapshot(context,'两连接调度同一任务，仅一次启动')
  assert.equal(first.已启动,1)
  assert.equal(first.占用,1)
  assert.ok(first.步骤.some(step=>step.状态==='等待额度'))
  // 不预设哪条连接先获写锁，按已启动事实定位失联的尝试，保留其编号用于后续区分。
  const running=target(context,row=>row.attempts===1)
  replay(context,{kind:'sample',signal:'unknown',...running})
  const unknown=snapshot(context,'模拟失联，保持占用')
  // 重开不是启动或停止事实，旧活动尝试与未开始步骤不能悄悄交换状态。
  assert.equal(unknown.占用,1)
  assert.ok(unknown.步骤.some(step=>step.状态==='待核实'))
  reopen(context)
  assert.deepEqual(snapshot(context,unknown.阶段),unknown)
  // 同一追加请求重放后只能增加一次上限和一次修订，不能替待核实的尝试补发调用。
  replay(context,{kind:'budget',taskId:context.taskId,version:1,revision:1,amount:1})
  const added=snapshot(context,'重开后单独追加一次，未自动启动')
  assert.deepEqual([added.上限,added.额度修订,added.已启动,added.占用],[2,2,1,1])
  // 同任务的独立步骤取得新额度，未知尝试仍不重发；重复调度不能多启动一项。
  submit(context,{kind:'dispatch'})
  submit(context,{kind:'dispatch'})
  const next=snapshot(context,'再调度，独立项取得追加额度')
  assert.deepEqual(next.步骤.map(step=>step.尝试数),[1,1])
  assert.equal(next.占用,2)
  // 另一项失败只释放自己的名额；再次调度不能重试失败项或覆盖原失联状态。
  const other=target(context,row=>row.itemId!==running.itemId)
  replay(context,{kind:'sample',signal:'failed',...other})
  submit(context,{kind:'dispatch'})
  const failed=snapshot(context,'独立项失败后未重发，原未知占用仍在')
  assert.deepEqual([failed.已启动,failed.占用],[2,1])
  assert.deepEqual(new Set(failed.步骤.map(step=>step.状态)),new Set(['失败','待核实']))
  history.push(first,unknown,added,next,failed)
  return {两个调度请求:results,核对:history,事件:events(context)}
}

/** 同一项撤回与调度抢占互斥。只要一方实际启动，另一方必须被拒绝，反之不能留下任何尝试。 */
async function withdrawal(context:Case) {
  const selected=target(context,row=>row.actions.includes('withdraw'))
  const [dispatch,withdraw]=await race(context.file,{kind:'act',action:'withdraw',...selected})
  const state=snapshot(context,'撤回与调度竞争后')
  const row=context.db.prepare('SELECT state FROM queue_items WHERE id=?').get(selected.itemId)
  // 调度可在撤回后空转并正常返回，须用最终条目与尝试数判断，不能要求两个请求恰有一个报错。
  if (row?.state==='withdrawn') {
    assert.equal(withdraw,'已受理')
    assert.deepEqual([state.已启动,state.占用,state.模拟尝试.length],[0,0,0])
  } else {
    assert.equal(row?.state,'running')
    assert.equal(withdraw,'修订冲突')
    assert.deepEqual([state.已启动,state.占用,state.模拟尝试.length],[1,1,1])
  }
  return {调度请求:dispatch,撤回请求:withdraw,结果:state,事件:events(context)}
}

/** 停止请求只表达意图，重放和重开都不能释放并发名额。模拟端确认停止后仍保留已启动次数。 */
async function stopping(context:Case) {
  submit(context,{kind:'dispatch'})
  const running=target(context,row=>row.actions.includes('stop'))
  replay(context,{kind:'act',action:'stop',...running})
  const pending=snapshot(context,'请求停止，尚未收到终态')
  assert.equal(pending.占用,1)
  assert.equal(pending.步骤[0].状态,'停止中')
  // 重开后从当前列表取得停止回执的入口，不能复用请求打断前的旧令牌。
  reopen(context)
  assert.deepEqual(snapshot(context,pending.阶段),pending)
  const waiting=target(context,row=>row.signals.includes('stopped'))
  replay(context,{kind:'sample',signal:'stopped',...waiting})
  const stopped=snapshot(context,'模拟停止已核实，重放不重复结算')
  assert.deepEqual([stopped.已启动,stopped.占用],[1,0])
  assert.equal(stopped.步骤[0].状态,'已停止')
  assert.ok(stopped.模拟尝试[0].结束)
  return {核对:[pending,stopped],事件:events(context)}
}

/** 只为本轮唯一虚构步骤注入待批事实。额度与逐次操作许可独立，调度不得代替用户批准。 */
async function pendingApproval(context:Case) {
  const {db,taskId}=context
  const pending=db.prepare(`UPDATE org_work SET approvalId='模拟待批' WHERE id IN
    (SELECT step FROM queue_items WHERE taskId=?) AND state='waiting' AND approvalId IS NULL`).run(taskId)
  assert.equal(pending.changes,1)
  const before=snapshot(context,'已登记虚构待批申请')
  assert.equal(before.步骤[0].状态,'等待授权')
  // 先追加、再调度，两次决定均没有授权原操作。等待项不会被算成已启动或预留中。
  replay(context,{kind:'budget',taskId,version:1,revision:1,amount:1})
  submit(context,{kind:'dispatch'})
  const after=snapshot(context,'追加并调度后仍等待独立授权')
  assert.deepEqual([after.上限,after.占用,after.待核实预留,after.已启动,after.模拟尝试.length],[2,0,0,0,0])
  assert.deepEqual(after.步骤,before.步骤)
  assert.equal(db.prepare("SELECT count(*) n FROM org_work WHERE approvalId='模拟待批' AND expired=0").get()?.n,1)
  return {核对:[before,after],事件:events(context)}
}

/** 同一工作收到两份不同要求。停止只结算一次，补充要分别留证；另一项改版也不能丢掉原尝试。 */
async function overlapping(context:Case,advance:boolean) {
  const {db,taskId}=context
  const {scopeId:scope}=submit(context,{kind:'dispatch'}).groups[0]
  const recorded={taskId,baseVersion:1,draftId:randomUUID(),requestId:randomUUID(),
    entry:'hub' as const,affected:['step0'],body:'仅在本机核对'}
  atomic(db,()=>recordChange(db,scope,recorded))
  if (advance) {
    // 仅变更第二项。第一项的执行仍属于首版原会话，后续补充证据也应指向原始登记版。
    const base=readPlanHistory(db,scope,taskId).versions[0].review.snapshot
    const steps=base.form.steps.map(step=>step.key==='step1'?{...step,input:'另核独立项'}:step)
    const review=reviewPlan(planContext(db,scope,false),{...base.form,steps},base)
    atomic(db,()=>publishPlan(db,scope,{...recorded,requestId:randomUUID(),draftId:randomUUID(),review}))
  } else {
    // 同一执行尝试的第二条变更不能复用第一条的补充编号或接收回执。
    atomic(db,()=>recordChange(db,scope,{...recorded,draftId:randomUUID(),requestId:randomUUID(),
      entry:'project',body:'核对输入的边界'}))
  }
  // 停止核实只释放原尝试的占用，补充是否送达仍须单独取得接收证据。
  const first=target(context,row=>row.signals.includes('stopped'))
  replay(context,{kind:'sample',signal:'stopped',...first})
  assert.equal(snapshot(context,'核实原尝试停止').占用,0)
  const receive=target(context,row=>row.signals.includes('received'))
  replay(context,{kind:'sample',signal:'received',...receive})
  // 首版补充按原版登记，不能把别的步骤版本变化或另一条记录的接收事实当作已纳入。
  const history=readPlanHistory(db,scope,taskId)
  const changes=history.events.filter(row=>row.label==='已记录，等待接收')
  assert.equal(changes.length,advance?1:2)
  // 按补充编号逐条匹配，避免一条补充多记回执、另一条漏记时总数仍然相符。
  for (const change of changes) {
    const own=history.events.filter(row=>row.draftId===change.draftId)
    assert.deepEqual(own.map(row=>[row.version,row.label]),[[1,'已记录，等待接收'],[1,'已核实停止'],[1,'已接收']])
  }
  return {补充数:changes.length,当前版本:history.versions.length,回执版本:1,结算:snapshot(context,'已接收，尚未纳入'),事件:events(context)}
}

/** 一份追加覆盖两名执行者，其中一人失去任职。不能虚构接收，也不能阻碍另一项真正结束后的名额回收。 */
async function revoked(context:Case) {
  const {db,taskId}=context
  submit(context,{kind:'budget',taskId,version:1,revision:1,amount:1})
  const {scopeId:scope}=submit(context,{kind:'dispatch'}).groups[0]
  assert.equal(snapshot(context,'两个步骤同时执行').占用,2)
  // 临时撤任只经过组织层，模拟端仍须按各自原会话和回合确认终态。
  const steps=readPlanHistory(db,scope,taskId).versions[0].review.snapshot.form.steps
  atomic(db,()=>{
    recordChange(db,scope,{taskId,baseVersion:1,draftId:randomUUID(),requestId:randomUUID(),
      entry:'hub',affected:['step0','step1'],body:'共同核对边界'})
    revokePost(db,scopeOf(db,scope),steps[1].postId)
  })
  // 先核实失权者的停止，再核实仍在任者。每次只释放一个名额，不能因共享补充而一并结算。
  for (const i of [1,0]) {
    const item=target(context,row=>row.title===steps[i].title)
    const view=submit(context,{kind:'sample',signal:'stopped',...item})
    assert.equal(view.occupied,i)
  }
  // 两份模拟终态已核实，但失权成员不得接收原补充。错误接收不能通过全任务计量间接触发。
  const result=snapshot(context,'两次终态独立释放，未代失权成员接收')
  assert.equal(result.已启动,2)
  assert.ok(!readPlanHistory(db,scope,taskId).events.some(event=>event.label==='已接收'))
  return {结果:result,事件:events(context)}
}

/** 显式证据模式与常规回归执行相同的业务断言，测试代码只输出白名单数据，不自行写入项目证据目录。 */
async function report() {
  const summary={工作项:'QUEUE-01',运行时:'Electron '+process.versions.electron,
    范围:'两个真实 SQLite 连接竞争本地队列，执行、失联、停止及失败均由模拟端产生。未调用真实引擎，客户端用量及费用未知。',
    最后一次调用:await isolated(true,lastCall),撤回竞争:await isolated(false,withdrawal),
    停止回执:await isolated(false,stopping),独立授权:await isolated(false,pendingApproval),
    同步多份补充:await isolated(true,c=>overlapping(c,false)),跨版保留执行:await isolated(true,c=>overlapping(c,true)),
    补充后撤任:await isolated(true,revoked)}
  process.stdout.write(JSON.stringify(summary))
}

if (!isMainThread) compete(workerData)
else if (process.env.BANDI_QUEUE_RACE==='evidence') report().catch(error=>{console.error(error);process.exitCode=1})
else {
  test('两个服务抢最后一次调用，未知保留，重开追加一次，独立步骤失败不重发',async()=>{await isolated(true,lastCall)})
  test('两个服务同时撤回和调度同一步骤，实际启动与撤回仅一方生效',async()=>{await isolated(false,withdrawal)})
  test('停止未核实保留占用，重启和回执重放不改变计量及事件',async()=>{await isolated(false,stopping)})
  test('追加任务额度及调度不批准原待批操作，也不生成虚假的启动尝试',async()=>{await isolated(false,pendingApproval)})
  test('同一工作有两份补充，停止只结算一次并分别核实原记录',async()=>{await isolated(true,c=>overlapping(c,false))})
  test('独立项改版不阻断保留项回执，停止和接收仍关联原记录版本',async()=>{await isolated(true,c=>overlapping(c,true))})
  test('多步骤补充期间一人撤任，不阻碍其他已结束工作释放占用',async()=>{await isolated(true,revoked)})
}

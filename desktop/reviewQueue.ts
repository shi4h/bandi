import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {ReviewTarget} from '../shared/review'
import {finish} from './queueFacts'
import {meterBlock} from './queueMeter'
import {attemptOf,enqueue,fingerprint,itemOf,meterTarget,type Item} from './queueRecords'
import {allocate,applyStart,original,type Ticket} from './queueSchedule'
import {checkSource} from './queueSource'
import {barrier,before,isIsolatedProject,needsParent,syncStep} from './queueState'
import {isReviewStore} from './records'
import {authorizeReview} from './reviewAccess'
import {binding,editions,type Evidence,type ReviewBinding} from './reviewRecords'

type Role='developer'|'reviewer'

/** 拒绝错版、非原尝试和不具备启动条件的请求，由上层撤回整个决定事务，不补做模拟动作。 */
function conflict():never {
  throw Error('REVISION_CONFLICT')
}

/** 仅在原专用库的决定事务内解析任务。工作号、分工版和真实前置边必须一致，不能让旧版步骤为新版提供输入。 */
function confirmed(db:DatabaseSync,key:ReviewTarget) {
  if (!db.isTransaction||!isReviewStore(db)) throw Error('INVALID_REQUEST')
  const work=binding(db,key)
  authorizeReview(db,work)
  return work
}

/** 按原分工和工作号取最新活动回合。重测会另建会话，不能让旧完成记录遮住本次暂停或撤回。 */
function lastItem(db:DatabaseSync,{scopeId,taskId}:ReviewTarget,step:string) {
  const row=db.prepare(`SELECT id FROM queue_live WHERE scope=? AND taskId=? AND step=?
    ORDER BY ordinal DESC LIMIT 1`).get(scopeId,taskId,step)
  return row?itemOf(db,String(row.id),scopeId):undefined
}

/** 入口只说明原回合为何受阻，不从状态推断用户批准。项目撤回可能只改变工作卡，排队项仍显示未启动。 */
function stepBlock(item:Item,label:string):string {
  const {state,workState}=item
  if (state==='withdrawn'||workState==='withdrawn') return label+'步骤已撤回。'
  if (state==='stopped') return label+'回合已停止。'
  if (state==='failed') return label+'回合失败。'
  // 重开后审批成功只证明文件操作结果，开发回合本身仍须核实，不能把下游暂停当作唯一原因。
  if (state==='unknown'||state==='stopping'||workState==='unknown') return label+'回合待核实。'
  if (state==='paused'||workState==='paused'||item.queueHold) return label+'步骤已暂停。'
  if (item.expired) return label+'步骤授权已失效。'
  return ''
}

/** 为已核权的原任务和总览提供同一个纯数据库原因。空串只表示队列无阻碍，不授予执行、恢复或验收资格。 */
export function reviewBlock(db:DatabaseSync,source:ReviewBinding,row?:Evidence):string {
  if (row&&['reviewed','submitted','accepted'].includes(row.stage)) return ''
  const {target}=source
  const developer=lastItem(db,target,source.developer),reviewer=lastItem(db,target,source.reviewer)
  // 分工或工作号失效时不得把原来的授权回执转给新的步骤。初次待授权和复核等待开发均属正常。
  if (!developer||!reviewer||developer.source.version!==target.version||reviewer.source.version!==target.version)
    return '原分工步骤已变化，请重新核对。'
  const reason=stepBlock(developer,'开发')||stepBlock(reviewer,'复核')
  if (reason) return reason
  // 受控提议在两份审批回执齐备时已结算。再次要求运行态会把真实首版挡住，普通演练仍由准备首版结束开发。
  const expected=isIsolatedProject(db)&&isReviewStore(db)?'done':'running'
  if (!row&&source.kind==='export'&&(developer.state!==expected||developer.workState!==expected))
    return '原开发回合已变化，请重新核对。'
  if (row?.stage!=='testing'&&row?.stage!=='ready') return ''
  // 新版补测和再次复核可从已完成状态另起回合，不能套用普通队列对已完成步骤的禁用判断。
  const next=row.stage==='testing'?developer:reviewer
  const blocked=meterBlock(db,meterTarget(next))
  return blocked?{capacity:'等待执行名额。',budget:'任务调用额度不足。',directory:'等待目录释放。',session:'等待同一会话结束。'}[blocked]:''
}

/** 从原步骤最后一条记录核对实际来源。外层已在事务外检查磁盘，这里只重验本版任职、授权、依赖和队列事实。 */
function latest(db:DatabaseSync,key:ReviewTarget,step:string) {
  const {scopeId,taskId,version}=key
  const item=lastItem(db,key,step)
  if (!item) conflict()
  // 专用入口不接收追发输入，不能通过另一条相似消息更换执行来源或覆盖被外部暂停的工作。
  const {source}=item
  if (source.scope!==scopeId||source.taskId!==taskId||source.version!==version||source.step!==step||
    source.input!==item.body||item.queueHold||item.expired||item.approvalId||before(db,item)||needsParent(db,item)) conflict()
  checkSource(db,source,false)
  return item
}

/** 按上层已核实的两份审批回执定位开发尝试。已结算的受控提议只查证，不重复释放调用名额。 */
export function endDevelopment(db:DatabaseSync,key:ReviewTarget,attemptId:string):void {
  const work=confirmed(db,key)
  if (work.kind!=='export') conflict()
  const item=latest(db,key,work.developer)
  if (item.attemptId!==attemptId||db.prepare(`SELECT 1 FROM auth_actions
    WHERE attemptId=? AND state IN ('pending','approved','running','unknown')`).get(attemptId)) conflict()
  // 受控提议已由原宿主结束，即使数据库标签显示完成，也要核对占用和原始启动登记。
  if (isIsolatedProject(db)) {
    requireCompletion(db,item)
    registered(db,item,attemptOf(db,item),'ended')
    return
  }
  // 普通演练仍只结算本次进行中的开发，未决操作不得靠清除临时标记绕过。
  const attempt=attemptOf(db,item)
  if (item.state!=='running'||item.workState!=='running'||attempt.state!=='running'||!attempt.startedAt||attempt.endedAt) conflict()
  finish(db,attempt,'done')
}

/** 工作卡和原尝试都须有明确终态。仅有“已完成”标签不足以继续交接，更不能据此重启同一回合。 */
function requireCompletion(db:DatabaseSync,prior:Item) {
  if (prior.state!=='done'||prior.workState!=='done') conflict()
  const attempt=attemptOf(db,prior)
  if (attempt.state!=='done'||!attempt.startedAt||!attempt.endedAt) conflict()
}

/** 退回或漂移后确需重测或复核时另建会话。保留旧输入、回合和耗用记录，不替换原任务。 */
function repeat(db:DatabaseSync,prior:Item) {
  requireCompletion(db,prior)
  // 先让工作卡反映新条目的等待状态，随后按正常分工复查名额。任一步失败由整个决定事务一起回滚。
  const fresh=enqueue(db,prior.source,prior.source.input,randomUUID())
  syncStep(db,fresh)
  return itemOf(db,fresh.id,prior.scope)
}

/** 交付退回或原件变化后，只有新建的未测试版可重测。绝不能把再次执行解释为授予新的文件操作。 */
function testAgain(db:DatabaseSync,work:ReturnType<typeof confirmed>,developer:Item) {
  const history=editions(db,work)
  const prior=history.at(-2),current=history.at(-1)
  if (!prior||current?.stage!=='testing'||current.test) conflict()
  // 退回产生新成果，原件变化产生同一版的新取证记录。两者都必须保留旧尝试，不重用开发回合。
  const returned=prior.stage==='returned'&&current.version===prior.version+1
  const changed=prior.stage==='stale'&&current.version===prior.version&&work.kind==='export'
  if (!returned&&!changed) conflict()
  return repeat(db,developer)
}

/** 登录首测走原步骤，导出只接收首版命令后的内存复测。独立复核必须等开发完成才能启动。 */
function candidate(db:DatabaseSync,key:ReviewTarget,role:Role) {
  const work=confirmed(db,key)
  const developer=latest(db,key,work.developer)
  if (role==='developer') {
    if (developer.state==='done') return testAgain(db,work,developer)
    if (work.kind!=='login') conflict()
    return developer
  }
  // 两个 Bot 的独立性由原分工核对。这里再按本次输入检查开发步骤是否真正完成。
  if (role!=='reviewer') conflict()
  requireCompletion(db,developer)
  const reviewer=latest(db,key,work.reviewer)
  return reviewer.state==='done'?repeat(db,reviewer):reviewer
}

/** 只供上层显式决定调用的同步内存计算。预留、启动、结果和计量在同一写事务，不在锁内做文件或外部调用。 */
export function runReviewStep<T>(db:DatabaseSync,key:ReviewTarget,role:Role,operation:()=>T):{attemptId:string,result:T} {
  const controlled=isIsolatedProject(db)
  // 受控库内只有退回后的二版本机补测走同步调用。复核须另行领取真实会话，不能在此以模拟端补齐。
  if (controlled) {
    const work=confirmed(db,key),last=editions(db,work).at(-1)
    if (role!=='developer'||work.kind!=='export'||last?.version!==2||last.stage!=='testing') conflict()
  }
  const item=candidate(db,key,role)
  // 专用等待标记位于依赖和额度判断之后。其余阻碍即使由用户主动提出复核也不能跳过。
  if (item.state!=='queued'||item.attemptId||barrier(db,item)!=='review') conflict()
  const ticket=allocate(db,item)
  const origin=controlled?'recheck':'sample'
  applyStart(db,ticket,'started',origin)
  // 只结算本次实际调用。异常由调用方回滚，异步回调不得被误记为已取得同步回执。
  const result=operation()
  if (result instanceof Promise) throw Error('INVALID_REQUEST')
  finish(db,ticket,'done',origin)
  return {attemptId:ticket.id,result}
}

/** 按尝试号查验计量与首次登记的会话、回合及分工版，返回计量原件供在途比对，不凭已占名额推测调用归属。 */
function registered(db:DatabaseSync,item:Item,ticket:Ticket,state:'held'|'ended') {
  const call=db.prepare(`SELECT c.* FROM queue_calls c JOIN plan_sample_attempts p
    ON c.scope=p.scope AND c.taskId=p.taskId AND c.attemptId=p.attemptId
    WHERE c.scope=? AND c.taskId=? AND c.sessionId=? AND c.attemptId=? AND c.state=?
    AND p.step=? AND p.version=? AND p.threadId=? AND p.turnId=?`)
    .get(item.scope,item.taskId,item.lane,ticket.id,state,item.step,item.source.version,ticket.threadId,ticket.turnId)
  if (!call) conflict()
  return call
}

/** 本次预留本身会占用名额。只认可这一笔、同一修订及全部计量原件，拒绝撤回、失联和其他回合冒领。 */
function reservation(db:DatabaseSync,key:ReviewTarget,ticket:Ticket) {
  const {item,attempt}=original(db,ticket)
  // 原步骤必须仍属当前任务。重开、暂停或追加导致的状态变化不能被原预留遮掩。
  if (item.scope!==key.scopeId||item.taskId!==key.taskId||item.source.version!==key.version||
      item.state!=='claimed'||item.workState!=='running'||attempt.state!=='claimed'||attempt.startedAt||
      item.expired||item.queueHold||item.approvalId||before(db,item)||needsParent(db,item)) conflict()
  const call=registered(db,item,ticket,'held')
  return fingerprint([item,attempt,call])
}

export type ReviewHold={ticket:Ticket,stamp:string}

/** 仅在决定事务内为原始等待的独立复核步骤预留一次，复用正式依赖、会话、目录和额度约束。 */
export function reserveReview(db:DatabaseSync,key:ReviewTarget):ReviewHold {
  if (!isIsolatedProject(db)) conflict()
  const work=confirmed(db,key)
  requireCompletion(db,latest(db,key,work.developer))
  const item=latest(db,key,work.reviewer)
  // 不能借新消息或已终止的复核尝试重发。只有未动过的复核步骤可占用本次预算。
  const count=db.prepare('SELECT count(*) AS n FROM queue_items WHERE scope=? AND taskId=? AND step=?')
    .get(key.scopeId,key.taskId,work.reviewer)
  if (work.kind!=='export'||item.state!=='queued'||item.attemptId||barrier(db,item)!=='review'||count?.n!==1||
      db.prepare('SELECT 1 FROM queue_attempts WHERE itemId=?').get(item.id)) conflict()
  const ticket=allocate(db,item)
  return {ticket,stamp:reservation(db,key,ticket)}
}

/** 仅为同一受控复核的在途核验豁免自身占位；别的请求仍须经过常规名额判断。 */
export function verifyReviewHold(db:DatabaseSync,work:ReviewBinding,hold:ReviewHold) {
  if (!isIsolatedProject(db)||!isReviewStore(db)||work.kind!=='export') conflict()
  // 在途跳过的是已预留名额，不能因此忽略上游过期、撤回或出现新的操作。
  requireCompletion(db,latest(db,work.target,work.developer))
  const reviewer=latest(db,work.target,work.reviewer)
  if (reviewer.id!==hold.ticket.itemId||reservation(db,work.target,hold.ticket)!==hold.stamp) conflict()
}

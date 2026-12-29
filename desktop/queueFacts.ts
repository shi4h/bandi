import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {QueueSignal} from '../shared/queue'
import {observeSampleSignal,requiredStarts} from './planWork'
import {settleCall} from './queueMeter'
import {attemptOf,itemOf,logEvent,move,type Item} from './queueRecords'
import {checkSource} from './queueSource'
import {applyStart,original,requireCallOrigin,type CallOrigin,type Ticket} from './queueSchedule'
import {frozen,pauseLater,syncStep} from './queueState'

type Change={taskId:string,draftId:string,version:number,requestId:string,proof:string}
type Signal='received'|'stopped'

/** 只找当前回合已被明确冻结的补充。跨版本仍须绑定同一实际尝试，不能靠同名步骤补证。 */
function pending(db:DatabaseSync,item:Item,kind:Signal) {
  if (!item.taskId||!item.attemptId) return []
  // 一次执行可以同时收到多份补充。每份只排除自己已拒绝、纳入或已经取得本类凭证的记录。
  return db.prepare(`SELECT taskId,draftId,version,requestId,proof FROM plan_events r
    WHERE scope=? AND taskId=? AND kind='recorded'
    AND EXISTS(SELECT 1 FROM json_each(r.proof,'$.started') WHERE json_extract(value,'$.attemptId')=?)
    AND NOT EXISTS(SELECT 1 FROM plan_events x WHERE x.scope=r.scope AND x.taskId=r.taskId
      AND x.draftId=r.draftId AND x.kind IN ('rejected','included',?))`)
    .all(item.scope,item.taskId,item.attemptId,kind) as Change[]
}

/** 每个受影响回合都须有各自的终态。只要仍有一个未核实，就不能替整个分工登记停止依据。 */
function evidence(db:DatabaseSync,started:ReturnType<typeof requiredStarts>) {
  const read=db.prepare(`SELECT id AS attemptId,threadId,turnId FROM queue_attempts WHERE id=?
    AND startedAt IS NOT NULL AND endedAt IS NOT NULL`)
  return started.flatMap(({attemptId})=>{
    const row=read.get(attemptId)
    return row?[{attemptId:String(row.attemptId),threadId:String(row.threadId),turnId:String(row.turnId),
      receiptId:randomUUID()}]:[]
  })
}

/** 先核实停止，再按单独的模拟接收动作形成另一组凭证。终态和接收均不直接批准新分工。 */
function reportChanges(db:DatabaseSync,item:Item,kind:Signal) {
  for (const change of pending(db,item,kind)) {
    const started=requiredStarts(db,item.scope,change.taskId,change.proof)
    const receipts=evidence(db,started)
    if (!receipts.length||receipts.length!==started.length) continue
    // 无关步骤的改版不会重建当前回合。用最新任务基线重新鉴别，回执由原补充记录保管。
    const version=db.prepare('SELECT max(version) AS v FROM plan_versions WHERE scope=? AND taskId=?')
      .get(item.scope,change.taskId)?.v
    observeSampleSignal(db,item.scope,{kind,receipts,taskId:change.taskId,draftId:change.draftId,
      baseVersion:Number(version),requestId:randomUUID(),original:change.requestId})
    logEvent(db,item,kind==='stopped'?'已核实补充涉及的停止':'模拟已接收补充','仍需用户确认新版。')
  }
}

/** 追加后任职可能仍有效但目录已失权。接收时复核全部原执行者，不能用某一位的资格代替整组。 */
export function checkReceivers(db:DatabaseSync,item:Item,files:boolean) {
  const related=pending(db,item,'received')
  if (!related.length||pending(db,item,'stopped').length) throw Error('REVISION_CONFLICT')
  const lookup=db.prepare('SELECT id FROM queue_live WHERE scope=? AND taskId=? AND attemptId=?')
  for (const change of related) {
    // 同一补充可能同时冻结多条运行分支，已替换的尝试不能由后任接收。
    const started=requiredStarts(db,item.scope,change.taskId,change.proof)
    for (const {attemptId} of started) {
      const hit=lookup.get(item.scope,item.taskId,attemptId)
      if (!hit) throw Error('REVISION_CONFLICT')
      // 在事务外核对实际目录，持锁时只重查权限和版本。无权再接收不影响已经发生的停止记录。
      checkSource(db,itemOf(db,String(hit.id),item.scope).source,files)
    }
  }
}

/** 仅在全部冻结回合已经确证结束、且没有接收凭证时，提供独立的演练入口。 */
export function canReceive(db:DatabaseSync,item:Item) {
  if (!frozen(item)||!['stopped','failed','done'].includes(item.state)) return false
  try {checkReceivers(db,item,false);return true}
  catch {return false}
}

/** 打断只标记请求并暂停后续，不结算本次尝试。全任务暂停也须逐个等待独立回执。 */
export function interrupt(db:DatabaseSync,item:Item) {
  const next=move(db,item,'stopping','已请求打断，收到明确结束回执前仍占用名额。')
  db.prepare("UPDATE queue_attempts SET state='stopping' WHERE id=?").run(item.attemptId)
  logEvent(db,next,'已请求打断',next.reason)
  syncStep(db,next)
  pauseLater(db,next)
}

// 结束时写入的说明还会在用户验收后回看。只记录本次执行事实，当前验收状态由版本记录给出。
const messages={done:'模拟执行已完成，成果验收单独记录。',failed:'执行失败，不会自动重试。',
  stopped:'已核实停止，原调用仍计入已用次数。',unknown:'结果未知，保留原占用，请核实。'}
const names={done:'模拟完成',failed:'模拟失败',stopped:'已核实停止',unknown:'结果待核实'}

/** 按实际来源、结束事实和任务归属生成提示。普通问题不创建任务，不能要求本人验收不存在的成果。 */
function outcome(origin:CallOrigin,signal:keyof typeof messages,taskId:string|null) {
  // 原生客户端的回合终态只证明本步已结束。文件、命令、独立复核和整版验收各有自己的证据。
  if(origin==='native'&&signal==='done')return ['本机回合已结束','已收到本步回报，请核对操作记录及交付依据。']
  if(origin==='native'&&signal==='failed')return ['本机回合未通过','本次执行未通过，受影响的后续工作已暂停。']
  // 真实开发命令的失败不能沿用模拟标题。只凭原提议服务核实的独立回执进入此分支。
  if (origin==='proposal'&&signal==='failed') return ['开发测试未通过','原列序的虚构空房间号样例中，电话错位。已保留写入，依赖复核暂停。']
  if (origin==='handoff'&&signal==='failed') return ['复核意见未通过','Antigravity 未同时确认列顺序与空房间号用例，不能提交本版。']
  if (signal==='done') {
    // 启动计量共用一套入口，成功语义各自独立，不能把内存复测写成另一次外部调用。
    if (origin==='handoff') return ['独立复核已收件','Antigravity 已核对本版两项证据，等待逐项确认。']
    if (origin==='recheck') return ['本机补测已结束','本版两项内存检查已结束，请核对实际观察。']
    // 只读任务没有本机操作。若沿用开发提议的文案，会把收到列顺序误报为写入和测试均已完成。
    if (origin==='readonly') return ['只读提议已核对','表头顺序为姓名、房间、电话。未写入、未运行命令。']
    if (origin==='readStep') return ['文字核对已收件',taskId?'已收到本步文字答复，未执行本机操作，任务成果待本人核对。':
      '已收到本题文字答复，未创建任务，未执行本机操作。']
    if (origin==='proposal') return ['开发步骤已核对','提议已核对，写入和测试各有本机回执。独立复核和验收另行确认。']
  }
  return [names[signal],messages[signal]]
}

/** 在原决定事务内按来源、凭证和真实终态核销。旧回放或错回合不能多释放名额，演练回执不结算专用工作。 */
export function finish(db:DatabaseSync,ticket:Ticket,signal:keyof typeof messages,origin:CallOrigin='sample') {
  // 两份本地操作完成与开发终态之间仍可能断管。拒绝默认模拟来源，防止内部误调替专用宿主确认完成。
  requireCallOrigin(db,origin)
  const {item,attempt}=original(db,ticket)
  if (!attempt.startedAt||!['running','stopping','unknown'].includes(item.state)) throw Error('REVISION_CONFLICT')
  if (signal==='unknown') {
    // 结果不明时不能再重复登记失联，也不能把结束时间写成收到失联通知的时刻。
    if (item.state==='unknown') throw Error('REVISION_CONFLICT')
    db.prepare("UPDATE queue_attempts SET state='unknown' WHERE id=?").run(ticket.id)
  } else {
    // 已启动的调用无论成功、失败或中断都记一次。丢失回执走上方分支，不释放名额。
    settleCall(db,ticket.id,'ended')
    db.prepare(`UPDATE queue_attempts SET state=?,endedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id=?`).run(signal,ticket.id)
  }
  // 撤权或追加造成的外部冻结由原分工处理。只有正常回执可以直接推进旧工作卡。
  const [title,detail]=outcome(origin,signal,item.taskId)
  const next=move(db,item,signal,detail)
  logEvent(db,next,title,detail)
  if (frozen(item)&&signal!=='unknown') closeFrozen(db,next,origin)
  else syncStep(db,next)
  // 用户已经决定暂停时，即便回合恰好正常结束，也不能让刚暂停的下游偷偷继续。
  if (signal!=='done'||frozen(item)||item.state==='stopping') pauseLater(db,next)
}

/** 冻结后按原工作号核销。受控提议、补测或复核的终态不等于已经收到新要求，禁止补写模拟停止回执。 */
function closeFrozen(db:DatabaseSync,item:Item,origin:CallOrigin) {
  if (origin==='sample') reportChanges(db,item,'stopped')
  // 同一补充还可能牵涉其他运行项。按每个实际终态更新工作卡，避免已结束项仍在等待他人回执。
  db.prepare(`UPDATE org_work SET state='paused',reason='原回合已结束，需重新核对分工。'
    WHERE scope=? AND id=? AND state='unknown' AND queueHold=0`).run(item.scope,item.step)
}

/** 普通演练按钮只指定下一条模拟事实。按已登记的原尝试核实，不接收专用包的启动、终态或补充接收。 */
export function sample(db:DatabaseSync,item:Item,signal:QueueSignal) {
  // 模拟接收分支不会调用启动或结算方法。入口另查一次，避免拿专用补充的旧工作直接补写接收。
  requireCallOrigin(db,'sample')
  if (signal==='started'||signal==='notStarted') {
    applyStart(db,attemptOf(db,item),signal)
    // 多条同时冻结时，最后到达的未启动证明也可能补齐其他已终结回合所需的证据。
    if (signal==='notStarted'&&frozen(item)) reportChanges(db,item,'stopped')
    return signal==='started'?'已核实原回合启动，仍占用名额。':'已确认未启动，预留已退还。'
  }
  // 接收仅补足新要求的签收凭证，不得作为完成或用户同意改派的证据。
  if (signal==='received') {
    if (!canReceive(db,item)) throw Error('REVISION_CONFLICT')
    reportChanges(db,item,'received')
    return '已单独记录模拟接收，请回原任务核对新版。'
  }
  // 结束与失联都绑定当前尝试，避免下一次重试沿用旧决定。
  finish(db,attemptOf(db,item),signal)
  return messages[signal]
}

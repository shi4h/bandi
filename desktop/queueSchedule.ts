import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {reserveCall,settleCall} from './queueMeter'
import {atomic,attemptOf,itemOf,items,logEvent,meterTarget,move,type Attempt,type Item} from './queueRecords'
import {barrier,frozen,pauseLater,pauseOne,syncStep} from './queueState'
import {checkSource} from './queueSource'

export type Ticket=Pick<Attempt,'id'|'itemId'|'threadId'|'turnId'>

/** 不凭标题、活动窗口或同一会话猜回合。已替换的尝试、重复终态及错配回执都无权推进队列。 */
export function original(db:DatabaseSync,ticket:Ticket) {
  const item=itemOf(db,ticket.itemId)
  const attempt=attemptOf(db,item)
  if (attempt.id!==ticket.id||attempt.threadId!==ticket.threadId||attempt.turnId!==ticket.turnId||attempt.endedAt)
    throw Error('REVISION_CONFLICT')
  return {item,attempt}
}

/** 在写事务中只预留一次，保存唯一尝试与回合。后续普通问题、任务重试均不借用个人聊天线程。 */
function allocate(db:DatabaseSync,item:Item) {
  const id=randomUUID(),turnId=randomUUID()
  if (!reserveCall(db,meterTarget(item),id)) throw Error('REVISION_CONFLICT')
  // 同会话按原配置顺序继续。用户明确重试已中断的工作时，用独立的新线程避免带入已失败回合。
  const prior=db.prepare(`SELECT a.threadId,a.state FROM queue_attempts a JOIN queue_items i ON i.id=a.itemId
    WHERE i.lane=? ORDER BY a.rowid DESC LIMIT 1`).get(item.lane)
  // 只看最后一次实际结果。跳过失败回合去找更早的成功线程，可能把新问题发给一个过期上下文。
  const threadId=item.attemptId||prior?.state!=='done'?randomUUID():String(prior.threadId)
  db.prepare(`INSERT INTO queue_attempts(id,itemId,threadId,turnId,state) VALUES(?,?,?,?,'claimed')`)
    .run(id,item.id,threadId,turnId)
  // PLAN-01 只接收本机模拟端核实过的原尝试，后续追加必须能回指冻结时的版本和工作号。
  if (item.taskId) db.prepare('INSERT INTO plan_sample_attempts VALUES(?,?,?,?,?,?,?)')
    .run(item.scope,item.taskId,item.source.version,item.step,id,threadId,turnId)
  const next=move(db,item,'claimed','已预留，尚未核实启动。',id)
  logEvent(db,next,'已预留','已锁定本次调用与会话，尚未证明已启动。')
  // 工作卡也须先占位，换任和改派才能看到这一笔尚未收到回执的尝试。
  syncStep(db,next)
  return {id,itemId:item.id,threadId,turnId}
}

/** 来源失效时仅暂停原修订的未启动分支。返回本次是否写入暂停，供主会话刷新实际受影响的工作卡。 */
function blockSource(db:DatabaseSync,candidate:Item) {
  return atomic(db,()=>{
    const remaining=db.prepare("SELECT 1 FROM queue_live WHERE id=? AND revision=? AND state='queued'")
      .get(candidate.id,candidate.revision)
    if (!remaining) return false
    // 原件核验期间可能已撤回或被外部冻结。保留先行决定，也不重复通知工作卡。
    const fresh=itemOf(db,candidate.id)
    if (frozen(fresh)||fresh.workState==='withdrawn') return false
    pauseOne(db,fresh,'配置、权限或来源已变化，请重新核对原分工。')
    pauseLater(db,fresh)
    return true
  })
}

/** 领取候选条目，仅成功时返回新凭证。批量调度可传入变动范围集合，收集未能启动但已暂停的项目。 */
export function claim(db:DatabaseSync,candidate:Item,changed?:Set<string>) {
  if (candidate.state!=='queued'||barrier(db,candidate)) return
  try {
    checkSource(db,candidate.source,true)
    // 原件检查不占写锁。取得写权后重查同一修订的前序与额度，以免两个窗口同时通过。
    return atomic(db,()=>{
      const item=itemOf(db,candidate.id)
      if (item.revision!==candidate.revision||item.state!=='queued'||barrier(db,item)) return
      // 只有持久化的来源可以驱动领取。窗口不能覆盖本次引擎、目标或额度。
      checkSource(db,item.source,false)
      return allocate(db,item)
    })
  } catch (error) {
    // 仅明确失效的来源能转为暂停，写入失败原样上报，不能误记成启动或失败后自动重试。
    if (!(error instanceof Error)||!['SCOPE_DENIED','SOURCE_CHANGED'].includes(error.message)) throw error
    // 若只按启动数通知，主会话调度时所有来源失效就会显示旧等待状态。只登记事务确已暂停的范围。
    if (blockSource(db,candidate)) changed?.add(candidate.scope)
  }
}

/** 已有预留但还未获得明确结论。只记录待核实，不能按等待时长退款或重试。 */
function unresolved(db:DatabaseSync,item:Item,why:string) {
  const next=move(db,item,'unknown',why)
  db.prepare("UPDATE queue_attempts SET state='unknown' WHERE id=?").run(item.attemptId)
  logEvent(db,next,'结果待核实',why)
  syncStep(db,next)
  pauseLater(db,next)
}

/** 仅独立队列演练服务重开时调用一次。新窗口、只读观察者和并发连接不宣告原服务失联。 */
export function recoverQueue(db:DatabaseSync) {
  atomic(db,()=>{
    for (const item of items(db)) {
      if (!['claimed','running','stopping'].includes(item.state)) continue
      // 关闭应用不代表回合结束。按原尝试是否已启动区分补证入口，不能提前释放任一占用。
      const attempt=attemptOf(db,item)
      if (!attempt.endedAt) unresolved(db,item,attempt.startedAt?
        '服务已重开，原回合是否结束待核实，继续占用名额。':'启动回执缺失，保留预留，请核实原尝试。')
    }
  })
}

/** 原尝试明确未启动才归还额度，失联后人工核实到已启动则保留原尝试，绝不再次发起。 */
export function applyStart(db:DatabaseSync,ticket:Ticket,fact:'started'|'notStarted'|'unknown') {
  if (!db.isTransaction) throw Error('INVALID_REQUEST')
  const {item,attempt}=original(db,ticket)
  if (!['claimed','unknown'].includes(item.state)||attempt.startedAt) throw Error('REVISION_CONFLICT')
  if (fact==='unknown') return unresolved(db,item,'启动结果未知，保留占用，禁止重新投递。')
  // 只有确定事实可结算。确证未启动仍要留一条失败记录，避免再调度时悄悄重发。
  settleCall(db,ticket.id,fact)
  if (fact==='notStarted') {
    db.prepare(`UPDATE queue_attempts SET state='notStarted',endedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id=?`).run(ticket.id)
    const next=move(db,item,'failed','已证实未启动，预留已退还。')
    logEvent(db,next,'确定未启动')
    // 预留期间发生撤权时，原工作没有执行效果，仍保留外部冻结，不能交还队列恢复。
    if (frozen(item)) db.prepare(`UPDATE org_work SET state='paused',reason='已核实未启动，需重新确认分工。'
      WHERE scope=? AND id=? AND state='unknown'`).run(item.scope,item.step)
    else syncStep(db,next)
    return pauseLater(db,next)
  }
  // 启动时间在此表示收到模拟端确认的本机时点。与预留分开，不按确认耗时推算客户端实际用量。
  db.prepare(`UPDATE queue_attempts SET state='running',startedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id=?`).run(ticket.id)
  db.prepare('UPDATE org_work SET hasAttempt=1 WHERE scope=? AND id=?').run(item.scope,item.step)
  const next=move(db,item,'running','隔离模拟端已启动。')
  // 事件和工作卡必须同时承认本次启动，避免已有调用被组织页当成待发工作撤回。
  logEvent(db,next,'模拟已启动',item.source.engine+' · '+item.source.executor)
  syncStep(db,next)
}

/** 启动事实来自已经结束的模拟端交互。只在短事务中按原凭证更新，不在写锁内等待回执。 */
export function startFact(db:DatabaseSync,ticket:Ticket,fact:'started'|'notStarted'|'unknown') {
  return atomic(db,()=>applyStart(db,ticket,fact))
}

/** 在隔离包中按可选范围调度，返回实际变动的范围。投递期间不持有写锁，等待项不阻挡其他会话。 */
export function schedule(db:DatabaseSync,scope?:string) {
  const changed=new Set<string>()
  for (const item of items(db,scope)) {
    if (item.state!=='queued'||!item.armed) continue
    const ticket=claim(db,item,changed)
    if (!ticket) continue
    // 只消费本次新签发的凭证。重放、刷新和重启均不能依靠已有凭证再次开始。
    startFact(db,ticket,'started')
    changed.add(item.scope)
  }
  return changed
}

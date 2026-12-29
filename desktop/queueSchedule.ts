import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {reserveCall,settleCall} from './queueMeter'
import {atomic,attemptOf,itemOf,items,logEvent,meterTarget,move,type Attempt,type Item} from './queueRecords'
import {barrier,frozen,isIsolatedProject,pauseLater,pauseOne,syncStep} from './queueState'
import {checkSource} from './queueSource'
import {isNativeWorkStore} from './records'
import {nativeQueuePorts} from './nativeQueueBridge'

export type Ticket=Pick<Attempt,'id'|'itemId'|'threadId'|'turnId'>
export type CallOrigin='sample'|'proposal'|'recheck'|'handoff'|'readonly'|'readStep'|'native'

/** 仅拒绝专用连接中的演练来源。内部直接调用可能绕过窗口禁令，故在写入原尝试、额度或接收事实前再次分流。 */
export function requireCallOrigin(db:DatabaseSync,origin:CallOrigin) {
  // 原生工作台旧入口曾允许模拟终态推进真实工作。按已核准的物理库隔开来源，运行器失联后也不能降级。
  if (isNativeWorkStore(db)!==(origin==='native')||origin==='native'&&!nativeQueuePorts.has(db)) throw Error('SCOPE_DENIED')
  if (isIsolatedProject(db)&&origin==='sample') throw Error('SCOPE_DENIED')
  // 并发核对只属于受控项目。普通模拟库不能持有此来源，防止把演练写成只读核对。
  if ((origin==='readonly'||origin==='readStep')&&!isIsolatedProject(db)) throw Error('SCOPE_DENIED')
}

// 消费同一套额度时也要说明实际端点，避免把本机补测写成外发或把独立引擎写成模拟会话。
const starts:Record<CallOrigin,[string,string]>={
  native:['本机客户端已启动','已取得本次启动回执，正在等待客户端回报。'],
  sample:['模拟已启动','隔离模拟端已启动。'],
  readonly:['只读核对已启动','本回合仅核对虚构表头，不授予写入或执行命令的权限。'],
  readStep:['文字核对已启动','仅核对本人选择的虚构文字，不传项目资料、不执行操作。'],
  proposal:['提议回合已启动','已核实只读提议回合，操作另行核对。'],
  recheck:['本机补测已启动','已开始核对本版列顺序与空房间号用例。'],
  handoff:['独立复核已启动','已核实 Antigravity 的本次独立会话和回合。']
}

/** 不凭标题、活动窗口或同一会话猜回合。已替换的尝试、重复终态及错配回执都无权推进队列。 */
export function original(db:DatabaseSync,ticket:Ticket) {
  const item=itemOf(db,ticket.itemId)
  const attempt=attemptOf(db,item)
  if (attempt.id!==ticket.id||attempt.threadId!==ticket.threadId||attempt.turnId!==ticket.turnId||attempt.endedAt)
    throw Error('REVISION_CONFLICT')
  return {item,attempt}
}

/** 普通调度和专用复核各自核对准入后，在同一写事务按原条目预留。返回唯一尝试凭证，不代表已启动。 */
export function allocate(db:DatabaseSync,item:Item) {
  const id=randomUUID(),turnId=randomUUID()
  if (!reserveCall(db,meterTarget(item),id)) throw Error('REVISION_CONFLICT')
  // 同会话按原配置顺序继续。用户明确重试已中断的工作时，用独立的新线程避免带入已失败回合。
  const prior=db.prepare(`SELECT a.threadId,a.state FROM queue_attempts a JOIN queue_items i ON i.id=a.itemId
    WHERE i.lane=? ORDER BY a.rowid DESC LIMIT 1`).get(item.lane)
  // 只看最后一次实际结果。跳过失败回合去找更早的成功线程，可能把新问题发给一个过期上下文。
  const threadId=item.attemptId||prior?.state!=='done'?randomUUID():String(prior.threadId)
  db.prepare(`INSERT INTO queue_attempts(id,itemId,threadId,turnId,state) VALUES(?,?,?,?,'claimed')`)
    .run(id,item.id,threadId,turnId)
  // 旧演练另存尝试以核对其原测试协议。正式补充只取真实队列的来源和尝试，避免演练表充当执行依据。
  if (item.taskId&&!isNativeWorkStore(db)) db.prepare('INSERT INTO plan_sample_attempts VALUES(?,?,?,?,?,?,?)')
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
export function claim(db:DatabaseSync,candidate:Item,changed?:Set<string>,validateNative?:(item:Item)=>void) {
  if (candidate.state!=='queued'||barrier(db,candidate)) return
  try {
    // 原生连接除分工和原件外还要逐项核对本次模型、客户端以及发送正文。普通调度器不能借领取函数绕过。
    if(isNativeWorkStore(db)){
      if(!validateNative||!nativeQueuePorts.has(db))return
      validateNative(candidate)
    }else checkSource(db,candidate.source,true)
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

/** 仅由独占队列服务在重开时调用一次。新窗口、只读观察者和并发连接不宣告原服务失联。 */
export function recoverQueue(db:DatabaseSync) {
  atomic(db,()=>{
    // 排队时原页面已核过配置，进程重开后该选择与限时票都不再有效。只撤销未领取的调度权，保留任务和额度。
    if(isNativeWorkStore(db))db.prepare(`UPDATE queue_items SET armed=0,revision=revision+1,
      reason='应用已重开，请重新核对执行内容。' WHERE state='queued' AND armed>0`).run()
    // 仅实际重开服务才撤下旧尝试的调度标记。保留名额、预留和已用次数，补到终态也不能连带派发。
    const disarm=db.prepare('UPDATE queue_items SET armed=0 WHERE id=? AND attemptId=? AND armed>0')
    for (const item of items(db)) {
      if (!['claimed','running','stopping','unknown'].includes(item.state)) continue
      const attempt=attemptOf(db,item)
      if (attempt.endedAt) continue
      // 重开前已经待核实的回合也属于旧服务。沿用其原事件和核对号，不再写一次失联或重复暂停下游。
      disarm.run(item.id,attempt.id)
      if (item.state==='unknown') continue
      unresolved(db,item,attempt.startedAt?
        '服务已重开，原回合是否结束待核实，继续占用名额。':'启动回执缺失，保留预留，请核实原尝试。')
    }
  })
}

/** 按原凭证登记启动。专用连接只接纳宿主核验的来源，只有明确未启动才退款，来源本身不提供额外授权。 */
export function applyStart(db:DatabaseSync,ticket:Ticket,fact:'started'|'notStarted'|'unknown',origin:CallOrigin='sample') {
  if (!db.isTransaction) throw Error('INVALID_REQUEST')
  // 只在调度器拦截会漏掉直接传入原预留号的模拟启动或退款，必须先核对来源再接触预留。
  requireCallOrigin(db,origin)
  const {item,attempt}=original(db,ticket)
  // 用户可能在启动回执到达前已点停止。只有原生同号回执能补记事实，不能把停止中的工作改回运行。
  const stopping=origin==='native'&&item.state==='stopping'
  if (!stopping&&!['claimed','unknown'].includes(item.state)||attempt.startedAt) throw Error('REVISION_CONFLICT')
  // 重开后再收到同一次启动失联会重复写事件、使核实按钮无故过期。仅接受新证据，保留原预留和修订。
  if (fact==='unknown'&&item.state==='unknown') throw Error('REVISION_CONFLICT')
  if (fact==='unknown') return unresolved(db,item,'启动结果未知，保留占用，禁止重新投递。')
  // 只有确定事实可结算。确证未启动仍要留一条失败记录，避免再调度时悄悄重发。
  settleCall(db,ticket.id,fact)
  if (fact==='notStarted') {
    db.prepare(`UPDATE queue_attempts SET state='notStarted',endedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id=?`).run(ticket.id)
    const next=move(db,item,stopping?'stopped':'failed','已证实未启动，预留已退还。')
    logEvent(db,next,'确定未启动')
    // 预留期间发生撤权时，原工作没有执行效果，仍保留外部冻结，不能交还队列恢复。
    if (frozen(item)) db.prepare(`UPDATE org_work SET state='paused',reason='已核实未启动，需重新确认分工。'
      WHERE scope=? AND id=? AND state='unknown'`).run(item.scope,item.step)
    else syncStep(db,next)
    return pauseLater(db,next)
  }
  // 启动时间指宿主核实本次调用的本机时点，不推算远端实际开始时间、费用或副作用。
  const state=stopping?'stopping':'running'
  db.prepare(`UPDATE queue_attempts SET state=?,startedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE id=?`).run(state,ticket.id)
  db.prepare('UPDATE org_work SET hasAttempt=1 WHERE scope=? AND id=?').run(item.scope,item.step)
  const [title,reason]=starts[origin]
  const next=move(db,item,state,stopping?item.reason:reason)
  // 事件和工作卡必须同时承认本次启动，避免已有调用被组织页当成待发工作撤回。
  logEvent(db,next,title,item.source.engine+' · '+item.source.executor)
  syncStep(db,next)
}

/** 启动事实来自已经结束的模拟端交互。只在短事务中按原凭证更新，不在写锁内等待回执。 */
export function startFact(db:DatabaseSync,ticket:Ticket,fact:'started'|'notStarted'|'unknown') {
  return atomic(db,()=>applyStart(db,ticket,fact))
}

/** 在隔离包中按可选范围调度，返回实际变动的范围。投递期间不持有写锁，等待项不阻挡其他会话。 */
export function schedule(db:DatabaseSync,scope?:string) {
  const changed=new Set<string>()
  // 新项目中的原生回执与模拟调度严格互斥。即使后续补足复核额度，也不能由模拟器替真实引擎领取。
  if (isIsolatedProject(db)||isNativeWorkStore(db)) return changed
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

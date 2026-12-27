import type {DatabaseSync} from 'node:sqlite'
import type {QueueAction,QueueSignal} from '../shared/queue'
import {attemptOf,itemOf,items,logEvent,meterTarget,move,type Item,type QueueState} from './queueRecords'
import {meterBlock,meterView} from './queueMeter'
import {descendants} from './queueImpact'

const labels:Record<QueueState,string>={
  queued:'等待调度',paused:'已暂停',claimed:'正在启动',running:'执行中',stopping:'停止中',
  unknown:'待核实',failed:'失败',stopped:'已停止',done:'已完成',withdrawn:'已撤回'
}
const waits={
  session:['等待前序','同一会话按顺序执行。'],directory:['等待目录','所选目录与运行中的工作重叠。'],
  capacity:['等待名额','并发名额未设置或已占满。'],budget:['等待额度','任务可用调用次数不足。'],
  dependency:['等待依赖','前置步骤尚未完成。'],approval:['等待授权','原操作需独立处理，不随调用额度放行。'],
  held:['已暂停','步骤权限或分工发生变化，请重新核对。'],ready:['等待调度','可调度，尚未启动。']
} as const

/** 预留、停止请求和失联都可能已有执行效果，只有明确终态能结束这次占用。 */
export function occupied(item:Item) {
  return ['claimed','running','stopping','unknown'].includes(item.state)
}

/** 交还旧方案、撤权和撤回的决定权。普通队列恢复不可覆盖其他流程设置的暂停。 */
export function frozen(item:Item) {
  return !item.queueHold&&(item.workState==='paused'||item.workState==='unknown')
}

/** 总览和队列从当前活动工作判断是否缺少整步。单独撤回一条追发只改变回合，不能抹掉原步骤的完成事实。 */
export function stepWithdrawn(item:Item) {
  return item.workState==='withdrawn'
}

/** 同一会话只允许最早的未决条目继续，普通问题可由用户选择跳过已结束的失败回合。 */
export function before(db:DatabaseSync,item:Item) {
  const ended=item.taskId?"'done','withdrawn'":"'done','withdrawn','failed','stopped'"
  return Number(db.prepare(`SELECT count(*) AS total FROM queue_items
    WHERE lane=? AND ordinal<? AND state NOT IN (${ended})`).get(item.lane,item.ordinal)?.total)
}

/** 依赖必须取本范围的实际工作编号。被替换、撤回或部分完成的前序都不提供有效输入。 */
export function needsParent(db:DatabaseSync,item:Item) {
  if (!item.step) return false
  return !!db.prepare(`SELECT 1 FROM org_work_edges e JOIN org_work w ON w.scope=e.scope AND w.id=e.parent
    WHERE e.scope=? AND e.child=? AND (w.active=0 OR w.state<>'done')`).get(item.scope,item.step)
}

/** 先讲清楚必须满足的前序，再看可调配的资源。写事务中依旧重新检查，显示原因不等于预留。 */
export function barrier(db:DatabaseSync,item:Item):keyof typeof waits|'' {
  if (frozen(item)||item.workState==='withdrawn'||item.workState==='done') return 'held'
  if (before(db,item)) return 'session'
  if (needsParent(db,item)) return 'dependency'
  // 队列只调度已确认的输入，不能把额度或恢复决定解释成对待批动作的许可。
  if (item.approvalId) return 'approval'
  if (item.step&&item.workState!=='waiting') return 'held'
  const blocked=meterBlock(db,meterTarget(item))
  if (blocked) return blocked
  // 已追加次数必须在用户再次调度后才能供等待者使用，避免挤占原核准次数之外的新额度。
  if (!item.armed) return 'ready'
  const meter=meterView(db,item.scope,item.taskId)
  return item.taskId&&meter.used+meter.held>=item.armed?'ready':''
}

/** 仅点调度或明确提交本回合时记下当前额度上限。配额变化本身不启动任何工作。 */
export function arm(db:DatabaseSync,item:Item) {
  const limit=item.taskId?meterView(db,item.scope,item.taskId).limit:1
  db.prepare("UPDATE queue_items SET armed=? WHERE id=? AND state='queued'").run(limit,item.id)
}

/** 计算用户当前可执行的操作。界面与提交前复核共用规则，避免两窗根据过时按钮恢复旧权限。 */
export function options(db:DatabaseSync,item:Item) {
  const actions:QueueAction[]=[],signals:QueueSignal[]=[]
  const {state,step}=item
  const released=item.workState==='withdrawn'||item.workState==='done'
  const locked=frozen(item)||released
  // 待核实只允许补查原执行证据。停止中的正常完成回执也可能先于停止回执到达。
  if (occupied(item)) {
    // 进程重开时可能只有预留而无启动回执。不能依据面板操作伪造已经完成的执行。
    if (state==='unknown'&&!attemptOf(db,item).startedAt)
      return {actions,signals:['started','notStarted'] as QueueSignal[],canFollow:false}
    if (state==='running'&&!locked) actions.push('stop')
    if (state!=='claimed') signals.push('done','failed')
    if (state==='stopping'||state==='unknown'||frozen(item)) signals.push('stopped')
    if (state==='running'||state==='stopping') signals.push('unknown')
  }
  // 失权时可撤回尚未启动的原等待工作，不能用恢复或重试重新投给其他执行者。
  if (!released&&(state==='paused'||state==='queued')) actions.push('withdraw')
  if (!locked&&state==='queued') actions.push('pause')
  if (!locked&&!item.approvalId&&!before(db,item)&&!needsParent(db,item)) {
    if (state==='paused') actions.push('resume')
    if (state==='failed'||state==='stopped') actions.push('retry')
  }
  return {actions,signals,canFollow:!!step&&!locked&&state==='running'}
}

/** 展示最新等待理由。撤权和外部冻结优先于排队时留下的旧状态，但不能掩盖已核实的执行事实。 */
export function describe(db:DatabaseSync,item:Item) {
  if (item.workState==='withdrawn'&&!item.attemptId) return {status:'已撤回',reason:item.workReason||'未启动。'}
  // 撤权后收到完成回执只能证明原回合结束。任务成果仍待重新核对，不能在列表误标成可交付。
  if (item.state==='done'&&frozen(item)) return {status:'已暂停',reason:item.workReason||waits.held[1]}
  if (frozen(item)&&(occupied(item)||item.state==='queued'||item.state==='paused'))
    return {status:occupied(item)?'待核实':'已暂停',reason:item.workReason||waits.held[1]}
  if (item.state!=='queued') return {status:labels[item.state],reason:item.reason}
  const [status,reason]=waits[barrier(db,item)||'ready']
  return {status,reason}
}

/** 同一会话排在本条之后的工作和当前依赖下游受影响。独立步骤、其他任务与原来完成的项不动。 */
function impacted(db:DatabaseSync,item:Item) {
  const affected=descendants(db,item)
  return items(db,item.scope).filter(next=>next.taskId===item.taskId&&next.state==='queued'&&
    (next.lane===item.lane&&next.ordinal>item.ordinal||next.step&&affected.has(next.step)))
}

/** 工作卡按会话首个未决回合归并。末项结束前不把该步骤交给下游；外部冻结的原许可永不恢复。 */
export function syncStep(db:DatabaseSync,entry:Item) {
  if (!entry.step) return
  const item=itemOf(db,entry.id)
  if (frozen(item)||item.workState==='withdrawn') return
  const current=db.prepare(`SELECT state,reason FROM queue_items WHERE lane=?
    AND state NOT IN ('done','withdrawn') ORDER BY ordinal LIMIT 1`).get(item.lane)
  // 已经完成的执行保留历史，撤回无后续工作时只有从未完成过的步骤才标为撤回。
  const completed=db.prepare("SELECT 1 FROM queue_items WHERE lane=? AND state='done'").get(item.lane)
  const state=current?workStatus(String(current.state)):completed?'done':'withdrawn'
  const hold=Number(state==='paused'||state==='unknown')
  // 未启动时的排队位置在队列面板展示，组织页仍沿用标准工作状态，避免将等待名额算作执行中。
  db.prepare(`UPDATE org_work SET state=?,queueHold=?,reason=?,
    expired=CASE WHEN ?=1 AND approvalId IS NOT NULL THEN 1 ELSE expired END
    WHERE scope=? AND id=? AND active=1`).run(state,hold,current?.reason??'',hold,item.scope,item.step)
}

/** 只有准备执行且有据可查的当前回合才表示运行，停止请求尚未释放运行资格。 */
function workStatus(state:string) {
  if (state==='queued') return 'waiting'
  if (state==='unknown') return 'unknown'
  if (['claimed','running','stopping'].includes(state)) return 'running'
  return 'paused'
}

/** 暂停不改动已登记的输入、先后和占用。恢复必须另行核验，不能跟随前序回执自动重发。 */
export function pauseOne(db:DatabaseSync,item:Item,reason:string) {
  const next=move(db,item,'paused',reason)
  logEvent(db,next,'已暂停',reason)
  syncStep(db,next)
}

/** 同一条后续可能同时依赖多个上游。已经冻结的工作保留原始原因，不在此处改变旧决定。 */
export function pauseLater(db:DatabaseSync,item:Item) {
  for (const later of impacted(db,item)) {
    if (!frozen(later)&&later.workState!=='withdrawn') pauseOne(db,later,'前序已暂停或中断，请核实后恢复。')
  }
}

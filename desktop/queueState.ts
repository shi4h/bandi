import type {DatabaseSync} from 'node:sqlite'
import type {QueueAction,QueueSignal} from '../shared/queue'
import {attemptOf,itemOf,items,logEvent,meterTarget,move,type Item,type QueueState} from './queueRecords'
import {meterBlock,meterView} from './queueMeter'
import {descendants} from './queueImpact'
import {isApprovalStore,isNativeWorkStore,isReviewStore} from './records'
import {nativeQueuePorts} from './nativeQueueBridge'
import {canRetryReview} from './nativeDeliverySource'
import {binding} from './reviewRecords'
import {readingPorts} from './queueReadingBridge'

// 专用服务以自己的数据库连接登记，不能用历史消息、标题或文件名猜测。窗口无开关，服务重开必须重新登记。
const projects=new WeakSet<DatabaseSync>()

/** 仅由 W17 宿主明确指定原提议包或新双仓包。重开须重新登记连接，库内标签本身不提供执行权。 */
export function isolateProject(db:DatabaseSync,kind:'proposal'|'delivery'='proposal') {
  if (!isApprovalStore(db)||isReviewStore(db)!==(kind==='delivery')) throw Error('SCOPE_DENIED')
  if (kind==='delivery') {
    // W16 也使用交付表。重开时只认单个专用封存绑定，防止旧演练包切换用途，空库先登记再造样。
    const rows=db.prepare('SELECT scope AS scopeId,taskId,planVersion AS version FROM review_tasks LIMIT 2').all()
    if (rows.length>1) throw Error('SCOPE_DENIED')
    const first=rows[0]
    if (first&&binding(db,{scopeId:String(first.scopeId),taskId:String(first.taskId),
      version:Number(first.version)}).origin!=='project') throw Error('SCOPE_DENIED')
  }
  projects.add(db)
}

/** 本连接是否由受控项目宿主管理，供队列展示、提交和模拟调度统一核对。 */
export function isIsolatedProject(db:DatabaseSync) {
  return projects.has(db)
}

const labels:Record<QueueState,string>={
  queued:'等待调度',paused:'已暂停',claimed:'正在启动',running:'执行中',stopping:'停止中',
  unknown:'待核实',failed:'失败',stopped:'已停止',done:'已完成',withdrawn:'已撤回'
}
// 手动核对只补结原号，不会调度别项。若暂时没有新的调度通知，告知用户现有的逐项重核办法。
export const nativeReady='本步已确认，尚未领取。若需立即重新核对，请先暂停本步，再恢复排队。'
const waits={
  session:['等待前序','同一会话按顺序执行。'],directory:['等待目录','所选目录与运行中的工作重叠。'],
  capacity:['等待名额','并发名额未设置或已占满。'],budget:['等待额度','任务可用调用次数不足。'],
  dependency:['等待依赖','前置步骤尚未完成。'],approval:['等待授权','原操作需独立处理，不随调用额度放行。'],
  review:['等待复核操作','请回原任务核对指定版本，普通调度不能代为启动测试或复核。'],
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
  // 这里只问能否绕过前序。同一会话有上千条等待时，逐条统计全部前件会使读取时间随消息数平方增长。
  return !!db.prepare(`SELECT 1 FROM queue_items
    WHERE lane=? AND ordinal<? AND state NOT IN (${ended}) LIMIT 1`).get(item.lane,item.ordinal)
}

/** 列表共用按子步骤查前序的查询，绝不缓存前序是否完成。每个步骤都只能查询本范围的实际编号。 */
export function parentReader(db:DatabaseSync) {
  const query=db.prepare(`SELECT 1 FROM org_work_edges e JOIN org_work w ON w.scope=e.scope AND w.id=e.parent
    WHERE e.scope=? AND e.child=? AND (w.active=0 OR w.state<>'done') LIMIT 1`)
  return (item:Item)=>!!item.step&&!!query.get(item.scope,item.step)
}

/** 依赖必须取本范围的实际工作编号。被替换、撤回或部分完成的前序都不提供有效输入。 */
export function needsParent(db:DatabaseSync,item:Item) {
  return !!item.step&&parentReader(db)(item)
}

/** 专用任务按原本机步骤号限定，避免仅凭标题命中普通工作。沿用的工作在换版后也不能改从普通队列发起。 */
function reviewOnly(db:DatabaseSync,item:Item) {
  return !!(item.step&&isReviewStore(db)&&db.prepare(`SELECT 1 FROM review_tasks
    WHERE scope=? AND taskId=? AND (developer=? OR reviewer=?) LIMIT 1`).get(item.scope,item.taskId,item.step,item.step))
}

/** 先查步骤和权限。列表可提供本次快照的前项判断，写操作始终使用数据库里最新的实际阻碍。 */
function stepBarrier(db:DatabaseSync,item:Item,reading?:QueueReading):keyof typeof waits|'' {
  if (frozen(item)||item.workState==='withdrawn'||item.workState==='done') return 'held'
  if (reading?.prior??before(db,item)) return 'session'
  if (reading?.needsParent?.(item)??needsParent(db,item)) return 'dependency'
  // 队列只调度已确认的输入，不能把额度或恢复决定解释成对待批动作的许可。
  if (item.approvalId) return 'approval'
  if (item.step&&item.workState!=='waiting') return 'held'
  return ''
}

/** 先讲清楚必须满足的前序，再看可调配的资源。写事务中依旧重新检查，显示原因不等于预留。 */
export function barrier(db:DatabaseSync,item:Item):keyof typeof waits|'' {
  const waiting=stepBarrier(db,item)
  if(waiting)return waiting
  const blocked=meterBlock(db,meterTarget(item))
  if (blocked) return blocked
  // 专用步骤必须先满足同样的依赖、目录和额度限制。这里只标明还须回原任务确认，不让调度器领取。
  if (reviewOnly(db,item)) return 'review'
  // 已追加次数必须在用户再次调度后才能供等待者使用，避免挤占原核准次数之外的新额度。
  if (!item.armed) return 'ready'
  const meter=meterView(db,item.scope,item.taskId)
  return item.taskId&&meter.used+meter.held>=item.armed?'ready':''
}

/** 仅点调度或明确提交本回合时记下当前额度上限。配额变化本身不启动任何工作。 */
export function arm(db:DatabaseSync,item:Item) {
  // 普通调度不能给尚未明确交接的测试或复核留下可由后续回执触发的启动标记。
  if (reviewOnly(db,item)) return
  const limit=item.taskId?meterView(db,item.scope,item.taskId).limit:1
  db.prepare("UPDATE queue_items SET armed=? WHERE id=? AND state='queued'").run(limit,item.id)
}

/** 计算用户当前可执行的操作。界面与提交前复核共用规则，避免两窗根据过时按钮恢复旧权限。 */
export function options(db:DatabaseSync,item:Item) {
  const actions:QueueAction[]=[],signals:QueueSignal[]=[]
  const {state,step}=item
  const released=item.workState==='withdrawn'||item.workState==='done'
  const locked=frozen(item)||released
  // 只检查审批表会漏掉启动到首份申请之间的空档，失联后还能伪造退款。专用包只接受停止意图，不提供模拟回执。
  if (isIsolatedProject(db)) {
    if (state==='running'&&!locked) actions.push('stop')
    // 普通问题本地受理后可能一直缺证。仅没有预留的本题可取回原稿，已停止或失联不能伪装成未发。
    const reading=readingPorts.get(db)
    if (reading&&!item.taskId&&!step&&item.source.questionReceipt&&!item.attemptId&&(state==='queued'||state==='paused')) {
      actions.push('withdraw')
      // 原受控模式一律禁用恢复，导致撤回前题后未发的下一题只能再次撤回。仅本人已核实的未启动后题可重新排队。
      if (reading.canResumeQuestion(item)) actions.push('resume')
    }
    return {actions,signals,canFollow:false}
  }
  // 正式队列只能对原生回执结算。启动尚未答复时也能请求停止，但不据此退还次数或释放同目录名额。
  const native=isNativeWorkStore(db)
  // 旧逻辑仅按占用中的尝试限制模拟按钮。拒绝后先停再重试会换尝试号，导致原回执失联且步骤可被模拟完成。
  // 改按原确认版的实际步骤查专用记录，停止后也不开放通用重试；新工作、个人问题和普通演练保持原规则。
  const controlled=reviewOnly(db,item)||step&&item.attemptId&&isApprovalStore(db)&&db.prepare(
    'SELECT 1 FROM auth_actions WHERE scope=? AND taskId=? AND version=? AND step=? LIMIT 1'
  ).get(item.scope,item.taskId,item.source.version,step)
  // 待核实只允许补查原执行证据。停止中的正常完成回执也可能先于停止回执到达。
  if (occupied(item)) {
    // 进程重开时可能只有预留而无启动回执。不能依据面板操作伪造已经完成的执行。
    if (native) {
      if ((state==='claimed'||state==='running')&&!locked) actions.push('stop')
      // 被暂停、改派或另有独立申请的工作仍由原流程处理。本人只能查原回执，不能手填确认或强制退款。
      if(state==='unknown'&&item.attemptId&&step&&item.workState==='unknown'&&!locked&&!item.approvalId)
        actions.push('reconcile')
      return {actions,signals,canFollow:!!step&&!locked&&state==='running'}
    }
    if (state==='unknown'&&!attemptOf(db,item).startedAt)
      return {actions,signals:controlled?[]:['started','notStarted'] as QueueSignal[],canFollow:false}
    if (state==='running'&&!locked) actions.push('stop')
    // 重开或失联后的回合由队列暂停，并非外部冻结。沿用原停止核实入口释放占用，不据此推断写入或测试结果。
    if (!controlled&&state!=='claimed') signals.push('done','failed')
    if (state==='stopping'||state==='unknown'||frozen(item)) signals.push('stopped')
    if (state==='running'||state==='stopping') signals.push('unknown')
  }
  if (controlled) return {actions,signals,canFollow:false}
  // 失权时可撤回尚未启动的原等待工作，不能用恢复或重试重新投给其他执行者。
  if (!released&&(state==='paused'||state==='queued')) actions.push('withdraw')
  if (!locked&&state==='queued') actions.push('pause')
  if (['paused','failed','stopped'].includes(state)&&!locked&&!item.approvalId&&!before(db,item)&&!needsParent(db,item)) {
    if (!native||canRetryReview(db,item.source)) actions.push(state==='paused'?'resume':'retry')
  }
  return {actions,signals,canFollow:!!step&&!locked&&state==='running'}
}

export type QueueReading={prior:boolean,meter:Pick<ReturnType<typeof meterView>,'limit'|'used'|'held'>,
  needsParent?:ReturnType<typeof parentReader>}

/** 升级前可能已点过重试。队列和总览均先核对原尝试，再判断是否需要派发或追加额度。 */
export function blockedRetry(db:DatabaseSync,item:Item) {
  if(item.attemptId&&isNativeWorkStore(db)&&!canRetryReview(db,item.source))return '本版不能补核，请查看原交付记录。'
}

/** 展示最新等待理由。撤权和外部冻结优先于旧排队状态，reading 仅是当前只读快照，不能作为领取凭证。 */
export function describe(db:DatabaseSync,item:Item,reading?:QueueReading) {
  if (item.workState==='withdrawn'&&!item.attemptId) return {status:'已撤回',reason:item.workReason||'未启动。'}
  // 撤权后收到完成回执只能证明原回合结束。任务成果仍待重新核对，不能在列表误标成可交付。
  if (item.state==='done'&&frozen(item)) return {status:'已暂停',reason:item.workReason||waits.held[1]}
  if (frozen(item)&&(occupied(item)||item.state==='queued'||item.state==='paused'))
    return {status:occupied(item)?'待核实':'已暂停',reason:item.workReason||waits.held[1]}
  // 授权和补问都占用原生尝试，不能将其标为完成或新排一次。仅原回合有权更新本次等候类型。
  const stage=nativeQueuePorts.get(db)?.stage(item)
  if (stage==='approval') return {status:'等待授权',reason:item.reason}
  if (stage==='question') return {status:'等待用户',reason:item.reason}
  // 本机尝试已取得确定失败时给主会话和队列相同的终态，用原原因区分未启动与执行后失败。
  if(isNativeWorkStore(db)&&item.state==='failed')return {status:'已失败',reason:item.reason}
  if (item.state!=='queued') return {status:labels[item.state],reason:item.reason}
  const blocked=blockedRetry(db,item)
  if(blocked)return {status:'待核实',reason:blocked}
  // 本步仍须本人确认时，不消耗名额、目录或调用次数。不能把能核对的待派发步骤误标成已经排队。
  if (isNativeWorkStore(db)&&!item.armed){
    const waiting=stepBarrier(db,item,reading)
    if(waiting)return {status:waits[waiting][0],reason:waits[waiting][1]}
    // 初次确认允许一并明确新增额度。额度已耗尽时必须先单独追加，不能仍提示可直接投递。
    const {limit,used,held}=reading?.meter??meterView(db,item.scope,item.taskId)
    if(limit>0&&used+held>=limit)return {status:waits.budget[0],reason:waits.budget[1]}
    return {status:'待派发',reason:item.reason||'请先核对本步的输入、引擎和本次调用。'}
  }
  const block=barrier(db,item)
  // 原回执补结或追加新额度后，已确认项可能没有其他阻碍。正式窗口没有“调度”按钮，不能继续提示点击调度。
  if(isNativeWorkStore(db)&&item.armed&&(!block||block==='ready'))return {status:'等待调度',reason:nativeReady}
  const [status,reason]=waits[block||'ready']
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

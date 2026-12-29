import type {DatabaseSync} from 'node:sqlite'
import type {BriefRisk,BriefWait} from '../shared/brief'
import {deadlineTime} from '../shared/briefOrder'
import type {InboxGroup,InboxKind,InboxRef} from '../shared/inbox'
import {briefAccess,projectVisibility,type BriefAccess} from './briefAccess'
import {combine} from './inboxList'
import {projectSources} from './inboxProjects'
import type {InboxSource} from './inboxSource'
import {attemptOf,fingerprint,itemOf,type Item} from './queueRecords'
import {needsParent} from './queueState'
import {isNativeWorkStore} from './records'

// 任务号和整体可见性只供本机服务回查授权字段。窗口只能使用受控引用，不接收任务、成员或资料正文。
export type BriefFact={
  ref:InboxRef,kind:InboxKind,group:InboxGroup,taskId?:string,version?:number,taskVisible:boolean,
  waiter:BriefWait,since?:string,blocker:BriefRisk
}
type Status=Pick<BriefFact,'waiter'|'since'|'blocker'>
type State='full'|'partial'|'unknown'

/** 等待时长只来自本轮状态的明确起点。缺失时区、无效日期或未来时间都交给上层显示未知。 */
function since(at:string) {
  const time=deadlineTime({state:'known',at})
  return time!==undefined&&time<=Date.now()?at:undefined
}

/** 队列组别同时包含排队与在途。只认同一尝试已核实的启动事实，等待前序不等于等待外部协作。 */
function queueStatus(db:DatabaseSync,source:InboxSource,row:Item):Status {
  const {kind}=source
  // 真实回合虽占用名额，但等待本人批准或补充答案期间不再属于 AI 执行。整版提交也按原决定区分。
  if(isNativeWorkStore(db)&&(kind==='approval'||kind==='answer'||source.wholeTask&&source.briefWait==='user'))
    return {waiter:'user',blocker:kind,since:since(source.at)}
  // 总览只在本机首次无前序无额度时提供待核对的起点，不能把并发等待或追发的旧入列时间参与比较。
  if (kind==='budget'||kind==='dispatch') return {waiter:'user',blocker:kind,since:since(source.at)}
  if (kind==='failure') {
    if (row.state==='paused') return {waiter:'user',blocker:'paused'}
    // 总览把待处理的停止和失败合在同组，用户主动中止并已核实的回合仍要按原事实区分。
    if (row.state==='stopped') return {waiter:'user',blocker:'stopped',since:since(row.at)}
    return {waiter:'user',blocker:'failure',since:since(row.at)}
  }
  // 预留和停止未核实期间不能报告在执行。未知回合保留原决定，不新增用户审批。
  if (row.state==='queued') return {waiter:'unknown',blocker:needsParent(db,row)?'dependency':'queued'}
  if (row.state==='running'&&row.attemptId) {
    const attempt=attemptOf(db,row)
    if (attempt.state==='running'&&attempt.startedAt&&!attempt.endedAt) return {waiter:'ai',blocker:'running'}
  }
  return {waiter:'unknown',blocker:'unknown'}
}

/** 只从类型、原步骤的结构化标记和可信状态计算阻塞。普通排队、标题和聊天里的期限或“等外部”均不采信。 */
function status(db:DatabaseSync,source:InboxSource,row?:Item):Status {
  if (row) return queueStatus(db,source,row)
  const {kind,target,briefWait,at}=source
  if (target.page==='work'&&kind==='running'&&briefWait==='external')
    return {waiter:'external',blocker:'external',since:since(at)}
  // 退回和来源失效须由用户回到原任务处理。明确交接才计为等用户，不能把结果未明的命令也归作本人答复。
  const waiting=briefWait==='user'&&(kind==='accept'||kind==='answer'||kind==='unknown')
  if (target.page==='work'&&(kind==='approval'||waiting))
    return {waiter:'user',blocker:kind,since:since(at)}
  if (target.page==='plan'&&(kind==='dispatch'||kind==='confirm'))return {waiter:'user',blocker:kind,since:since(at)}
  return {waiter:'unknown',blocker:'unknown'}
}

/** 同一项目的先后顺序按原业务来源保留。总览按时间排序仅用于展示，不能暗中影响未选择时长的简报。 */
function entries(db:DatabaseSync,scopeId:string) {
  const sources=projectSources(db,scopeId).filter(row=>row.group!=='recent')
  const position=new Map(sources.map((row,index)=>[row,index]))
  // 已交付成果不再占用未完成任务的截止位置。同一有效决定按总览的身份和印记去重。
  return combine(sources).sort((left,right)=>position.get(left.source)!-position.get(right.source)!)
}

/** 只交付必要的结构化事实和有效性印记。缺现任或无法核实时没有可用计数，不冒充完整的零项项目。 */
function snapshot(access:BriefAccess,state:State,facts:BriefFact[]) {
  const {leadRevision,permission}=access
  const stamp=fingerprint([permission,leadRevision,state,facts])
  return {state,leadRevision,permission,stamp,facts}
}

/** 任务级额度、调度和成果不可拆为按成员可见的份额。明确的独立工作只使用本次原决定所指的步骤。 */
function collect(db:DatabaseSync,access:BriefAccess) {
  if (!access.postId) return snapshot(access,'unknown',[])
  const inspect=projectVisibility(db,access)
  const facts:BriefFact[]=[]
  let partial=false
  for (const {source,item} of entries(db,access.scopeId)) {
    const {kind,target,version,group}=source
    if (target.page==='chat'||target.page==='personal') throw Error('SCOPE_DENIED')
    // 只有服务端从单一项目原业务表签发的目标可检索。另一窗口或同名任务不能补齐步骤归属。
    const row=target.page==='queue'?itemOf(db,target.itemId,access.scopeId):undefined
    if (row&&row.taskId!==target.taskId) throw Error('REVISION_CONFLICT')
    // 有独立原件的步骤申请与外部依赖仅指向该步骤。整体验收、任务额度和调度则不能拆分授权。
    // 正式队列的核对是单步决定，既有演练的调度与所有整版交付则必须查全部步骤的授权。
    const whole=source.wholeTask||kind==='budget'||kind==='dispatch'&&!isNativeWorkStore(db)
    const step=target.page==='work'&&(kind==='approval'||source.briefWait==='external')?target.stepId:
      whole?undefined:row?.step??undefined
    // 全任务字段不随单步开放。部分可见时不能传出隐藏数量、名称、资料或原件定位。
    const {visible,taskVisible}=inspect(source,step)
    if (!visible||target.taskId&&!taskVisible) partial=true
    if (!visible) continue
    facts.push({ref:{key:item.key,stamp:item.stamp},kind,group,taskId:target.taskId,version,taskVisible,...status(db,source,row)})
  }
  return snapshot(access,partial?'partial':'full',facts)
}

/** 仅读取一个明确的项目；本轮资格、业务状态和来源须来自同一快照。调用方已持事务时不提交或回滚它。 */
export function briefFacts(db:DatabaseSync,scopeId:string) {
  const own=!db.isTransaction
  if (own) db.exec('BEGIN')
  try {
    // 用户没有该项目查看资格时直接拒绝。现任空缺或来源不可证时不得沿用上次统计和定位引用。
    const access=briefAccess(db,scopeId)
    try {return collect(db,access)}
    catch {return snapshot(access,'unknown',[])}
  } finally {if (own) db.exec('ROLLBACK')}
}

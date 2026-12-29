import type {AgentPolicy,AgentStart,AgentTask,Job} from '../shared/agent'
import type {ToolSettings} from '../shared/local'

/** 只在当前任务板内存中持有，不向客户端、日志或持久层传递排队快照。 */
export type AgentIntent={
  body:string; revision:number; dirty:boolean
  project:string; tree?:string; task?:string; latest?:string
  route:string; policy?:string; active?:string; after?:string
}
type Prior=Pick<Job,'id'|'project'|'tree'|'taskId'|'state'|'approvals'>
type Progress={blocked:boolean; busy:boolean; prior?:Prior}
type ReferenceTarget={scopeId:string;chatId:string;project:string;root?:string;task?:string;latest?:string;creating:boolean;recipient:string}
export type ProjectReference={id:string;target?:ReferenceTarget;source?:string}

/** 核对 choice 所绑定的执行对象与参考目录，返回本次仍能使用的选择。Mac 保留原有手选项目，不绑定 Windows 临时范围。 */
export function currentReference(choice:ProjectReference|undefined,now:ReferenceTarget,source?:string) {
  if(!choice?.target)return choice
  // 自动识别项目名不会触发手动切换；执行项目、任一目录身份或任务轮次变化都要当场撤下旧参考。
  const {target}=choice
  if(!source||source!==choice.source||!now.root||now.root!==target.root)return
  if(now.scopeId!==target.scopeId||now.chatId!==target.chatId||now.project!==target.project||now.recipient!==target.recipient||
    now.task!==target.task||now.latest!==target.latest||now.creating!==target.creating)return
  return choice
}

/** 受理后仅消费 submitted 所指的那一次参考。若迟到回执撞上同名新选择，保留新选择给下一份草稿。 */
export function afterSubmission(current:ProjectReference|undefined,submitted:ProjectReference) {
  return submitted.target&&current===submitted?undefined:current
}
type Route={
  scopeId:string;chatId:string;botId:string;permission:number;skillRevision:number
  picked:string;focus?:string;path?:string;root?:string;reference:string;referenceRoot?:string;replyTo?:string
  role:AgentStart['role'];engine:AgentStart['engine'];fresh:boolean;worktree:boolean
  overrides:Partial<Pick<AgentPolicy,'permission'|'test'|'review'>>;tools:ToolSettings;assignment?:AgentTask['choice']
}

/** 固化 route 中的任务目标和工具分工。客户端忙闲不是本人选择，流式进度不应取消同一任务的排队。 */
export function agentRoute({tools,...route}:Route) {
  return JSON.stringify({...route,choice:tools.choice,roles:tools.roles,versions:tools.versions})
}

/** 每个任务板独占一次访问。React 重绘前可收到多个事件，原地撤回意图比等下一次渲染更早。 */
export class AgentVisit {
  pending?:AgentIntent
  private serial=0

  /** 进入下一次操作并返回本地序号。即使切回同一个项目，旧请求也不能影响新页面。 */
  restart() {
    this.pending=undefined
    return ++this.serial
  }

  /** ticket 是发送操作时的本地序号。只允许当前操作据回执改变界面，不据旧回执重新执行。 */
  current(ticket:number) {
    return ticket===this.serial
  }

  /** 仅消费本次排队快照。同文重输会有独立的对象，旧页面的清理或轮询回调不可代为提交。 */
  take(expected:AgentIntent) {
    if(this.pending!==expected)return false
    this.pending=undefined
    return true
  }
}

/** 比对 expected（本人按发送时的目标）与 now（当前界面）。保存草稿只能前进一个版本，不能借相同正文跨版本接续。 */
function sameIntent(expected:AgentIntent,now:AgentIntent) {
  if(expected.body!==now.body||expected.route!==now.route||expected.project!==now.project||
    expected.task!==now.task||expected.latest!==now.latest||expected.tree!==now.tree)return false
  // 仅 Mac 原有目录选择允许先等待首次加载偏好。已展示过的策略中途消失也视为失效。
  if(expected.policy!==undefined&&expected.policy!==now.policy)return false
  return expected.revision===now.revision&&expected.dirty===now.dirty||
    expected.dirty&&!now.dirty&&now.revision===expected.revision+1
}

/** 在原页确定待发动作。expected 记录按下发送时的回合，progress.prior 必须取本批最新视图，不能取旧分页。
 * 等待自动保存时也要绑定原回合，否则停止、失联或换任务后可能把追加误当作新请求。 */
export function pendingAction(expected:AgentIntent,now:AgentIntent,progress:Progress):'keep'|'wait'|'send' {
  if(progress.blocked||!sameIntent(expected,now))return 'keep'
  const {prior}=progress
  if(expected.after) {
    // 只能等本任务同一轮正常结束。新任务占位、待确认、缺原件都只保稿。
    if(!expected.task||expected.active!==expected.after||expected.latest!==expected.after||
      !prior||prior.id!==expected.after||prior.taskId!==expected.task||prior.project!==expected.project||
      prior.tree!==expected.tree||prior.approvals.length)return 'keep'
    if(prior.state==='running')return now.active===prior.id?'wait':'keep'
    if(prior.state!=='ended'||now.active)return 'keep'
  } else if(expected.active!==now.active)return 'keep'
  // 普通回合仅等待原稿同步，不能在等待期间切换到另一轮追加或把原轮追加变成重发。
  return progress.busy?'wait':'send'
}

/** 重新编辑前检查现稿和目标。主会话任务已不可见时不可退回最近任务，项目页原有无任务号会话仍可查看。 */
export function retryIssue(body:string,job:Pick<Job,'taskId'|'project'|'tree'>,tasks?:AgentTask[]) {
  if(body)return '请先处理现有草稿。'
  if(job.taskId&&tasks&&!tasks.some(task=>task.id===job.taskId&&task.project===job.project&&task.tree===job.tree))
    return '原任务已变化，请先核对任务。'
  return ''
}

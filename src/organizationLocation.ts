import type {OrgView} from '../shared/org'

// 位置仅用于重新进入项目。负责人是角色，普通联系人是精确任职，两者不能靠同一个名字互相替代。
type Place={scopeId:string}&(
  {kind:'lead'|'overview'}|
  {kind:'member',postId:string,permission:number}|
  {kind:'task',taskId:string,version:number,stepId?:string}
)
export type ProjectPlace=Place
type Selection={contact?:{postId:string,termId?:string},taskId?:string,stepId?:string,fromBrief:boolean}
const id=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const reference=/^[A-Za-z0-9_-]{1,100}$/

// 只记录主工作台最后核实的位置，恢复时仍需重查权限。
const projectSlot='bandi.recovery.primary'

/** 首次进入和恢复都只联系该项目的现任。职责空缺或未获准读取时返回空值，不能自动改投同名成员。 */
export function defaultContact(view:OrgView){
  const {scope,terms}=view
  if(scope.kind!=='project'||!scope.leadId)return
  const term=terms[0]
  // 任职、范围、修订同时一致才允许恢复。只凭“负责人”标签会在任期结束后误报定位成功。
  if(term?.scopeId===scope.id&&term.postId===scope.leadId&&term.readable&&term.leadRevision===scope.leadRevision&&!term.endedAt)
    return {postId:scope.leadId,termId:term.termId}
}

/** 只有已核验的位置编号可写。主动回到个人聊天、总览或非项目范围后清除，失联时不覆盖原位置。 */
export function rememberProject(place?:Place){
  if (!window.recoveryTrial) return
  try {
    if (place) localStorage.setItem(projectSlot,JSON.stringify(place))
    else localStorage.removeItem(projectSlot)
  } catch {
    // 存储空间不足时不借用聊天的草稿区，也不能因此阻止用户正常导航。
    try {localStorage.removeItem(projectSlot)} catch {return}
  }
}

/** 本地记录不授予权限。只认列出的字段与编号形态，拒绝附带正文、简报凭据或任职决定的旧位置。 */
function decode(raw:string):Place|undefined {
  const value=JSON.parse(raw)
  if (!value||typeof value.scopeId!=='string'||!id.test(value.scopeId)) return
  const {scopeId,kind,postId,permission,taskId,version,stepId}=value
  const size=Object.keys(value).length
  // 不能将无权限版本的成员视为默认联系人；任务与步骤也不按显示文字补齐。
  if (size===2&&(kind==='lead'||kind==='overview')) return {scopeId,kind}
  if (size===4&&kind==='member'&&typeof postId==='string'&&id.test(postId)&&Number.isSafeInteger(permission)&&permission>0)
    return {scopeId,kind,postId,permission}
  // 任务和精确步骤使用各自的字段集合，遇到额外授权、路径或任意正文时放弃位置。
  if (kind!=='task'||typeof taskId!=='string'||!reference.test(taskId)||!Number.isSafeInteger(version)||version<1) return
  if (size===4) return {scopeId,kind,taskId,version}
  if (size===5&&typeof stepId==='string'&&reference.test(stepId)) return {scopeId,kind,taskId,version,stepId}
}

/** 仅在演练包首次进入或本人明确重连时读取。损坏的位置作废，不能因此按标题寻找替代项目。 */
export function previousProject():Place|undefined {
  if (!window.recoveryTrial) return
  try {
    const raw=localStorage.getItem(projectSlot)
    if (raw===null) return
    // 存储键属于本地页面，仍只作位置提示。能否重新进入取决于服务返回的最新项目快照。
    const place=decode(raw)
    if (place) return place
  } catch {
    // 宿主拒绝访问或记录损坏均不能启动跨项目查询，保留正常的手动导航。
  }
  rememberProject()
}

/** 只投影本次已确认的项目位置。简报查看权限仅本次有效，重启最多回到项目概况，不登记旧卡片。 */
export function projectPlace(view:OrgView,selection:Selection):Place|undefined {
  if (view.scope.kind!=='project') return
  const scopeId=view.scope.id
  const {contact,taskId,stepId,fromBrief}=selection
  const overview:Place={scopeId,kind:'overview'}
  if (fromBrief) return overview
  // 只存角色，不保存前任身份、草稿或引擎覆盖。重新进入时由最新有效任期解析联系人。
  if (contact?.termId) return {scopeId,kind:'lead'}
  if (contact){
    const post=view.posts.find(item=>item.id===contact.postId)
    return post?{scopeId,kind:'member',postId:post.id,permission:post.permission}:overview
  }
  // 明确原步骤只保留精确编号与原分工版本，不复用旧审批、任务联系人或请求上下文。
  const card=view.cards.find(item=>item.scopeId===scopeId&&item.taskId===taskId)
  if (!card||!reference.test(card.taskId)||stepId!==undefined&&!reference.test(stepId)) return overview
  return {scopeId,kind:'task',taskId:card.taskId,version:card.version,stepId}
}

/** 仅从服务本次返回的当前项目找原成员或任务。目标失效时展示概况和原因，不从旧记录拼接任务卡。 */
export function canLocate(view:OrgView,place:Place):boolean {
  if (view.scope.kind!=='project'||view.scope.id!==place.scopeId) return false
  if (place.kind==='lead') return !!defaultContact(view)
  if (place.kind==='member') return view.posts.some(post=>post.id===place.postId&&post.permission===place.permission)
  if (place.kind!=='task') return true
  const card=view.cards.find(item=>item.scopeId===place.scopeId&&item.taskId===place.taskId&&item.version===place.version)
  // 用户能看任务不代表仍可定位已撤销申请。另核原工作可见性，绝不借定位重新打开批准弹窗。
  if (!card||!place.stepId) return !!card
  return card.steps.some(step=>step.id===place.stepId)&&
    view.work.some(work=>work.id===place.stepId&&work.status!=='已撤回'&&!work.approvalExpired)
}

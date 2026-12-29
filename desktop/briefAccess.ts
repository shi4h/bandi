import type {DatabaseSync} from 'node:sqlite'
import type {InboxSource} from './inboxSource'
import {fingerprint} from './queueRecords'
import {isNativeWorkStore} from './records'
import {nativeDeliveryStatus} from './nativeDeliverySource'

type Lead={leadRevision:number,postId:string|null,termId:string|null,botId:string|null,permission:number|null}
type Task={version:number,all:boolean,steps:Set<string>}
export type BriefAccess=ReturnType<typeof briefAccess>

/** 仅核实用户已选项目的现任和目录授权。目录名、路径、任期对话及成员记忆都不属于简报权限依据。 */
export function briefAccess(db:DatabaseSync,scopeId:string) {
  if (!scopeId) throw Error('SCOPE_DENIED')
  // 本机项目目录是用户的可见范围。个人总管和团队任职均不能代替项目现任，同一 Bot 重任也要核对新任期。
  const lead=db.prepare(`SELECT s.leadRevision,p.id AS postId,t.termId,b.id AS botId,p.permission
    FROM org_scopes s LEFT JOIN org_lead_terms t ON t.scope=s.id AND t.leadRevision=s.leadRevision
    AND t.endedAt IS NULL AND t.postId=s.leadId
    LEFT JOIN org_posts p ON p.scope=t.scope AND p.id=t.postId AND p.active=1
    LEFT JOIN org_bots b ON b.id=p.botId AND (b.home IS NULL OR b.home=s.id)
    WHERE s.id=? AND s.kind='project'`).get(scopeId) as Lead|undefined
  // 找不到项目必须撤掉卡片；项目仍在但任期空缺或资格不明只显示未知，不读取项目工作。
  if (!lead) throw Error('SCOPE_DENIED')
  const postId=lead.botId&&lead.termId&&lead.leadRevision>0&&Number(lead.permission)>0?lead.postId:null
  const grants=postId?db.prepare(`SELECT r.id,CASE WHEN json_valid(r.catalog) THEN json_extract(r.catalog,'$.version') END AS version
    FROM org_grants g JOIN org_resources r ON r.scope=g.scope AND r.id=g.resource AND r.active=1
    WHERE g.scope=? AND g.postId=? ORDER BY r.id`).all(scopeId,postId):[]
  // 权限修订与可用档案一起绑定。未记录版本的目录不能仅凭仍有授权行就当作可读。
  const resources=new Set(grants.filter(r=>typeof r.version==='string'&&r.version).map(r=>String(r.id)))
  const permission=fingerprint([scopeId,lead,grants])
  return {scopeId,postId,leadRevision:lead.leadRevision,permission,resources}
}

/** 只按当前版实际步骤建立权限交集。独立待批可单独显示，任务级事实则要求整版所涉步骤均可见。 */
function taskRights(db:DatabaseSync,access:BriefAccess,taskId:string,version:number):Task {
  const rows=db.prepare(`SELECT s.step,w.active,r.resource
    FROM lead_tasks t JOIN lead_task_steps s ON s.scope=t.scope AND s.plan=t.plan
    JOIN org_work w ON w.scope=s.scope AND w.id=s.step AND w.plan=s.workGroup
    LEFT JOIN org_work_resources r ON r.scope=w.scope AND r.step=w.id
    WHERE t.scope=? AND t.taskId=? AND t.version=?`).all(access.scopeId,taskId,version)
  // 上游已按用户权限和最新方案签发原项。此处不借用其他版本的工作号，也不从负责人身份推断有权读资料。
  if (!rows.length||rows.some(row=>row.active!==1)) throw Error('REVISION_CONFLICT')
  const steps=new Set(rows.map(row=>String(row.step)))
  const count=steps.size
  for (const row of rows) {
    if (row.resource!==null&&!access.resources.has(String(row.resource))) steps.delete(String(row.step))
  }
  return {version,steps,all:steps.size===count}
}

/** 调用方在简报快照中选择期限后才枚举本项目的在办任务。仅返回可核权的任务版本，不读取任何期限值。 */
export function visibleDeadlines(db:DatabaseSync,scopeId:string) {
  const access=briefAccess(db,scopeId)
  if (!access.postId) throw Error('SCOPE_DENIED')
  // 任务最新确认版可以沿用旧工作号。先确定版本再查活动步骤，避免旧方案的在办状态复活已归档期限。
  const native=isNativeWorkStore(db)
  const rows=db.prepare(`SELECT t.taskId,t.version FROM lead_tasks t WHERE t.scope=?
    AND t.version=(SELECT max(version) FROM lead_tasks WHERE scope=t.scope AND taskId=t.taskId)
    AND EXISTS(SELECT 1 FROM lead_task_steps s JOIN org_work w ON w.scope=s.scope AND w.plan=s.workGroup AND w.id=s.step
      WHERE s.scope=t.scope AND s.plan=t.plan AND w.active=1 AND w.state<>'withdrawn' AND (?=1 OR w.state<>'done'))
    ORDER BY t.rowid`).all(scopeId,Number(native))
  // 没有独立待办的进行中任务也可有明确期限。整项缺权时只报告部分可见，不泄露任务号或隐藏数量。
  const tasks:{taskId:string,version:number}[]=[]
  let partial=false
  for (const row of rows) {
    const taskId=String(row.taskId),version=Number(row.version)
    // 原生任务须待本人验收才退出期限计算。全部步骤结束、准备提交和退回重做仍有待完成事项。
    if(native&&nativeDeliveryStatus(db,scopeId,taskId,version)==='accepted')continue
    if(taskRights(db,access,taskId,version).all)tasks.push({taskId,version})
    else partial=true
  }
  return {partial,tasks}
}

/** 只查项目内正式保存的原草案及其修订。现任必须实际参与且有权访问所选目录，不能借项目入口取个人未发稿。 */
function seesDraft(db:DatabaseSync,access:BriefAccess,source:InboxSource) {
  if (source.target.page!=='plan'||!source.displayRevision||!access.postId) return false
  // 仅展开参与任职和目录编号，不把目标、验收条件、补充文字等自由文本读入简报。
  const rows=db.prepare(`SELECT json_extract(form,'$.proposer.postId') AS author,
    json_extract(form,'$.deliveryId') AS owner,json_extract(s.value,'$.postId') AS executor,r.value AS resource
    FROM plan_drafts d JOIN json_each(d.form,'$.steps') s LEFT JOIN json_each(s.value,'$.resourceIds') r
    WHERE d.scope=? AND d.draftId=? AND d.revision=? AND d.status='open'`)
    .all(access.scopeId,source.target.draftId,source.displayRevision)
  // 参与人的其他项目、同名 Bot 和已经结束的任期均不补足本份草案的授权。
  return rows.some(row=>[row.author,row.owner,row.executor].includes(access.postId))&&
    rows.every(row=>row.resource===null||access.resources.has(String(row.resource)))
}

/** 在一次只读快照中复用本项目授权清单。返回单项可见性与整项可见性，后者约束影响、期限等任务字段。 */
export function projectVisibility(db:DatabaseSync,access:BriefAccess) {
  const tasks=new Map<string,Task>()
  /** 原步骤号只从本机工作卡或队列取。缺少精确步骤的调度、共享额度与验收都不能从某个可见步骤推导。 */
  return function inspect(source:InboxSource,step?:string) {
    const {target,version}=source
    if (source.scopeId!==access.scopeId||!access.postId||target.page==='personal'||target.page==='chat')
      throw Error('SCOPE_DENIED')
    if (!target.taskId) return {visible:seesDraft(db,access,source),taskVisible:false}
    // 同一任务只有当前版参与本轮查看。草案与任务分别核对，避免用待确认的改派提前改变授权。
    if (!version) throw Error('REVISION_CONFLICT')
    const task=tasks.get(target.taskId)??taskRights(db,access,target.taskId,version)
    if (task.version!==version) throw Error('REVISION_CONFLICT')
    tasks.set(target.taskId,task)
    // 只读的步骤决定不能顺带开放其他步骤的任务级信息。
    const permitted=step?task.steps.has(step):task.all
    const visible=permitted&&(target.page!=='plan'||seesDraft(db,access,source))
    return {visible,taskVisible:task.all}
  }
}

import type {DatabaseSync} from 'node:sqlite'
import {taskDraft,taskTarget} from '../shared/taskTarget'
import type {TaskCard,TaskContact,TaskDraft,TaskTarget} from '../shared/leadTasks'
import {actionProjector} from './authProjection'
import {isNativeWorkStore,isReviewStore} from './records'
import {items,type Item} from './queueRecords'
import {nativeCardReader} from './queueView'
import {initialReviewStep,reviewSummary} from './reviewSummary'

// 已确认版本固定提议、交付和执行署名。任期只决定项目联系人，换任不更改任何方案版本。
export const leadTasksSchema=`
  CREATE TABLE lead_tasks(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,plan TEXT NOT NULL,title TEXT NOT NULL,
    proposerId TEXT,proposer TEXT NOT NULL,deliveryId TEXT NOT NULL,deliveryName TEXT NOT NULL,
    PRIMARY KEY(scope,taskId,version),UNIQUE(scope,plan),
    FOREIGN KEY(scope,proposerId) REFERENCES org_posts(scope,id),
    FOREIGN KEY(scope,deliveryId) REFERENCES org_posts(scope,id));
  CREATE TABLE lead_task_steps(
    scope TEXT NOT NULL,plan TEXT NOT NULL,step TEXT NOT NULL,executor TEXT NOT NULL,refused INTEGER NOT NULL,
    -- 工作组标识跨方案修订保持不变，每个确认版本分别固定本版的步骤清单。
    workGroup TEXT NOT NULL,
    PRIMARY KEY(scope,plan,step),FOREIGN KEY(scope,plan) REFERENCES lead_tasks(scope,plan),
    FOREIGN KEY(scope,workGroup,step) REFERENCES org_work(scope,plan,id));
  -- 每次重新就任和任务改派都重新起稿。旧记录仅保留在原收件人、任职和方案版本之下。
  CREATE TABLE lead_task_drafts(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,role TEXT NOT NULL,
    postId TEXT NOT NULL,leadRevision INTEGER NOT NULL,permission INTEGER NOT NULL,
    revision INTEGER NOT NULL,mode TEXT NOT NULL,body TEXT NOT NULL,
    PRIMARY KEY(scope,taskId,version,role,postId,leadRevision,permission),
    FOREIGN KEY(scope,taskId,version) REFERENCES lead_tasks(scope,taskId,version),
    FOREIGN KEY(scope,postId) REFERENCES org_posts(scope,id));
`

type ConfirmedTask=Pick<TaskCard,'taskId'|'title'|'version'> & {
  planId:string,proposerId:string|null,deliveryId:string,refusedWorkIds?:string[],workGroup?:string,workOrder?:string[]
}

/** 仅登记本项目或个人空间有效任职的原署名，不能靠同名 Bot 或团队任职补齐缺失的分工。 */
function signedName(db:DatabaseSync,scope:string,postId:string) {
  const row=db.prepare(`SELECT b.name FROM org_posts p JOIN org_bots b ON p.botId=b.id
    JOIN org_scopes s ON s.id=p.scope WHERE s.kind IN ('personal','project') AND s.id=? AND p.id=? AND p.active=1
    AND (b.home IS NULL OR b.home=s.id)`).get(scope,postId)
  if (!row) throw Error('SCOPE_DENIED')
  return String(row.name)
}

/** 沿用原编号时按当前方案登记。若按入库时间排列，保留的旁支会跳到新前序之前。 */
function orderedWork(db:DatabaseSync,scope:string,workGroup:string,order?:string[]) {
  const rows=db.prepare('SELECT * FROM org_work WHERE scope=? AND plan=? AND active=1 ORDER BY rowid').all(scope,workGroup)
  if (!order) return rows
  // 新旧工作混排时仍以本版核对的拓扑顺序为准，遗漏、重复或其他工作组均不得登记。
  const rank=new Map(order.map((id,index)=>[id,index]))
  if (rank.size!==order.length || rank.size!==rows.length || rows.some(row=>!rank.has(String(row.id))))
    throw Error('REVISION_CONFLICT')
  return rows.sort((a,b)=>rank.get(String(a.id))!-rank.get(String(b.id))!)
}

/** 只接收服务内已确认的分工。核对本版全部活动步骤和拒绝事实，再在调用方事务内固定版本。 */
export function registerLeadTask(db:DatabaseSync,scope:string,input:ConfirmedTask) {
  const {taskId,title,version,planId,proposerId,deliveryId,workGroup=planId}=input
  if (!db.isTransaction || !taskId || !title.trim() || !planId) throw Error('INVALID_REQUEST')
  const prior=db.prepare('SELECT max(version) AS version FROM lead_tasks WHERE scope=? AND taskId=?').get(scope,taskId)
  if (Number(prior?.version)+1!==version) throw Error('REVISION_CONFLICT')
  // 原提议人和交付人可兼任。执行者只从同一计划下的原步骤解析，不从现任负责人推断。
  const proposer=proposerId===null?'用户':signedName(db,scope,proposerId)
  const delivery=signedName(db,scope,deliveryId)
  const refused=new Set(input.refusedWorkIds)
  const rows=orderedWork(db,scope,workGroup,input.workOrder)
  const steps=rows.map(row=>{
    // 只有明确拒绝且已暂停的申请才展示拒绝。普通暂停、撤权不能代替拒绝事实。
    const rejected=refused.delete(String(row.id))
    if (rejected && (!row.approvalId || row.state!=='paused')) throw Error('INVALID_REQUEST')
    if (row.deliveryPostId && row.deliveryPostId!==deliveryId) throw Error('REVISION_CONFLICT')
    return {id:row.id,executor:signedName(db,scope,String(row.postId)),rejected}
  })
  // 禁止向同一方案补挂其他范围、尚未登记的步骤或拒绝记录。
  if (!steps.length || refused.size) throw Error('INVALID_REQUEST')
  db.prepare('INSERT INTO lead_tasks VALUES(?,?,?,?,?,?,?,?,?)')
    .run(scope,taskId,version,planId,title,proposerId,proposer,deliveryId,delivery)
  const insert=db.prepare('INSERT INTO lead_task_steps VALUES(?,?,?,?,?,?)')
  for (const step of steps) insert.run(scope,planId,step.id,step.executor,Number(step.rejected),workGroup)
}

// 任务卡的原提议人取首版。若取最新改派提议人，用户调整后会把最初提出任务的负责人错标为用户。
// 同范围同任务各版署名仍由版本详情单独回查，步骤、交付人和申请状态则取当前版本。
const cardsSql=`
  SELECT t.scope AS scopeId,s.name AS scopeName,t.taskId,t.title,t.version,first.proposer,
    CASE WHEN s.kind='project' THEN s.leadRevision ELSE 0 END AS leadRevision,
    l.id AS leadId,b.name AS leadName,l.permission AS leadPermission,
    t.deliveryId,t.deliveryName,d.permission AS deliveryPermission,d.active AS deliveryActive,
    w.id,w.title AS stepTitle,w.state,w.reason,w.approvalId,w.expired,r.executor,r.refused
  FROM lead_tasks t JOIN org_scopes s ON s.id=t.scope AND s.kind IN ('personal','project')
    JOIN lead_tasks first ON first.scope=t.scope AND first.taskId=t.taskId AND first.version=1
    JOIN org_posts d ON d.scope=t.scope AND d.id=t.deliveryId
    LEFT JOIN org_posts l ON s.kind='project' AND l.scope=t.scope AND l.id=s.leadId AND l.active=1
    LEFT JOIN org_bots b ON b.id=l.botId AND (b.home IS NULL OR b.home=s.id)
    JOIN lead_task_steps r ON r.scope=t.scope AND r.plan=t.plan
    JOIN org_work w ON w.scope=r.scope AND w.plan=r.workGroup AND w.id=r.step
  WHERE ($scope IS NULL OR t.scope=$scope) AND t.version=(
    SELECT max(version) FROM lead_tasks WHERE scope=t.scope AND taskId=t.taskId)
  ORDER BY t.rowid DESC,r.rowid`

const labels={waiting:'等待中',running:'执行中',done:'已完成',paused:'已暂停',unknown:'待核实',withdrawn:'已撤回'}
type CardRow=Omit<TaskCard,'steps'|'lead'|'delivery'|'schedule'|'review'|'reviewStepId'> & {
  leadId:string|null,leadName:string|null,leadPermission:number,deliveryId:string,deliveryName:string,
  deliveryPermission:number,deliveryActive:number,id:string,stepTitle:string,state:keyof typeof labels,
  reason:string,approvalId:string|null,executor:string,refused:number,expired:number
}

/** 申请人固定为发起操作的步骤执行者，卡片仅作回查，不下发任何可操作的许可编号。 */
function stepSummary(row:CardRow,actions:ReturnType<typeof actionProjector>,project:boolean):TaskCard['steps'][number] {
  const {id,stepTitle:title,state,reason,executor}=row
  const step={id,title,status:labels[state],reason,executor}
  if(actions){
    // 专用库的临时待批号在拒绝、领取或完成时会清除。必须回查原操作，不能因此误报步骤仍在顺利执行。
    const {scopeId,taskId,version}=row
    const action=actions({scopeId,taskId,version,stepId:id},row.approvalId)
    if(!action)return step
    // 追加导致暂停或失联时保留原工作状态，操作回执不能让任务自动恢复或被标为已验收。
    const status=state==='running'?action.status:step.status
    const detail=state!=='running'&&reason?reason+' '+action.reason:action.reason
    return {...step,status,reason:detail,applicant:executor,approval:action.approval,...(project?{actionLabel:'查看操作'}:{})}
  }
  if (!row.approvalId) return step
  // 拒绝记录优先于后续撤权。已结束操作没有授权结果时不推断成功。
  let approval=state==='waiting'?'待授权':'结果待核对'
  if (row.expired || ['paused','withdrawn','unknown'].includes(state)) approval='已失效'
  if (row.refused) approval='已拒绝'
  return {...step,applicant:executor,approval}
}

/** 一次收集当前可见范围的原队列，任务和步骤都用实际编号关联。工作卡不再根据 org_work 猜测等待方。
 * 用户撤回一条追发或单步结束时，仍须按整个队列和交付版本判断，不能在其他入口提前报完成。
 */
function projectQueue(db:DatabaseSync,cards:TaskCard[],scopeId?:string) {
  const tasks=new Map<string,Item[]>()
  const read=nativeCardReader(db)
  for(const item of items(db,scopeId)) {
    if(!item.taskId||!item.step)continue
    const key=JSON.stringify([item.scope,item.taskId])
    if(!tasks.has(key))tasks.set(key,[])
    tasks.get(key)!.push(item)
  }
  for(const card of cards) {
    const entries=tasks.get(JSON.stringify([card.scopeId,card.taskId]))
    if(!entries?.length)continue
    // 每组仅计算一次。汇总只传文字，不把队列正文、运行核对号或另一个项目的许可带到主会话。
    const summary=read(entries,card.version)
    card.queueStatus=summary.status
    for(const step of card.steps) {
      const status=summary.steps.get(step.id)
      if(status)Object.assign(step,status)
    }
  }
}

/** 省略范围仅供本机主会话汇总，空编号没有通配含义。不同项目即使任务号相同也分别生成卡片。 */
export function taskCards(db:DatabaseSync,scopeId?:string):TaskCard[] {
  if (scopeId!==undefined && !scopeId) throw Error('SCOPE_DENIED')
  // 本机列表曾对每张工作卡单独取队列与任职，导致反复读取和跨修订拼接。只读快照不持写锁或访问目录。
  if(!isNativeWorkStore(db)||db.isTransaction)return readCards(db,scopeId)
  db.exec('BEGIN')
  try{return readCards(db,scopeId)}
  finally{db.exec('ROLLBACK')}
}

/** 按实际确认版与原任职汇总同一帧工作。调用者已有事务时仅借用，不能结束外层任务或授权决定。 */
function readCards(db:DatabaseSync,scopeId?:string):TaskCard[] {
  const rows=db.prepare(cardsSql).all({$scope:scopeId??null}) as CardRow[]
  const cards:TaskCard[]=[]
  const actions=actionProjector(db)
  for (const row of rows) {
    // 已排序的同一任务行相邻，不能按标题合并。撤任后保留交付署名，禁用联系入口。
    const {scopeName,taskId,title,version,proposer,leadRevision}=row
    const summary=stepSummary(row,actions,scopeId!==undefined)
    const last=cards.at(-1)
    if (last?.scopeId===row.scopeId && last.taskId===taskId) {
      last.steps.push(summary)
      continue
    }
    // 负责人空缺不能由交付人顶替，交付人换任与否只看已确认方案。
    const lead=row.leadId && row.leadName?
      {postId:row.leadId,name:row.leadName,permission:row.leadPermission,active:true}:null
    const delivery={postId:row.deliveryId,name:row.deliveryName,permission:row.deliveryPermission,active:!!row.deliveryActive}
    const card:TaskCard={scopeId:row.scopeId,scopeName,taskId,title,version,proposer,leadRevision,lead,delivery,steps:[summary]}
    // 仅原项目提供准备入口，工作总览和简报只用当前有效的阶段定位，不能看到交接内容。
    if (isReviewStore(db)) {
      const target={scopeId:row.scopeId,taskId,version}
      card.review=reviewSummary(db,target)
      if (scopeId) card.reviewStepId=card.review?.stepId??initialReviewStep(db,target)
    }
    cards.push(card)
  }
  if(cards.length&&isNativeWorkStore(db))projectQueue(db,cards,scopeId)
  return cards
}

/** 从原项目回查唯一目标，先检验身份再返回对应草稿。失权和目标变化均不得改投现任。 */
export function openTaskContact(db:DatabaseSync,scope:string,target:TaskTarget):TaskContact {
  const {taskId,version,postId,permission,role,leadRevision}=taskTarget.parse(target)
  const row=db.prepare(`SELECT b.name,p.permission,t.version,s.leadId,s.leadRevision,t.deliveryId,
      d.body,d.mode,d.revision
    FROM lead_tasks t JOIN org_scopes s ON s.id=t.scope AND (s.kind='project' OR (s.kind='personal' AND $role='delivery'))
    JOIN org_posts p ON p.scope=t.scope AND p.id=$postId AND p.active=1
    JOIN org_bots b ON b.id=p.botId AND (b.home IS NULL OR b.home=s.id)
    LEFT JOIN lead_task_drafts d ON d.scope=t.scope AND d.taskId=t.taskId AND d.version=t.version
      AND d.postId=p.id AND d.permission=p.permission AND d.role=$role AND d.leadRevision=$leadRevision
      -- 连同查询也约束到仍有效的目标，不为失效入口读取已换任或已改派的草稿。
      AND d.version=$version AND d.permission=$permission
      AND d.postId=CASE WHEN $role='lead' THEN s.leadId ELSE t.deliveryId END
      AND d.leadRevision=CASE WHEN $role='lead' THEN s.leadRevision ELSE 0 END
    WHERE t.scope=$scope AND t.taskId=$taskId ORDER BY t.version DESC LIMIT 1`)
    .get({$scope:scope,$taskId:taskId,$postId:postId,$role:role,$leadRevision:leadRevision,
      $version:version,$permission:permission})
  // 交付人以方案版本为准，负责人还必须匹配原任期，防止同一人复任时恢复旧稿。
  if (!row) throw Error('SCOPE_DENIED')
  const recipient=role==='lead'?row.leadId:row.deliveryId
  const term=role==='lead'?row.leadRevision:0
  if (row.version!==version || row.permission!==permission || recipient!==postId || term!==leadRevision)
    throw Error('REVISION_CONFLICT')
  // 只返回该任务的当前版本，绝不装配对话、执行上下文或其他收件人的输入。
  return {target,name:String(row.name),body:String(row.body??''),revision:Number(row.revision??0),
    mode:(row.mode??'discuss') as TaskDraft['mode']}
}

/** 仅在组织事务内保存本地意图，拒绝旧修订，不推进步骤、不审批、不生成新任务或方案。 */
export function saveTaskDraft(db:DatabaseSync,scope:string,draft:TaskDraft):TaskContact {
  if (!db.isTransaction) throw Error('INVALID_REQUEST')
  const {target,mode,body,revision}=taskDraft.parse(draft)
  const contact=openTaskContact(db,scope,target)
  if (contact.revision!==revision) throw Error('REVISION_CONFLICT')
  // 版本核验后仍按完整主键写入，避免同一 Bot 多项工作、角色复任或同名任务串用。
  const {taskId,version,postId,role,permission,leadRevision}=target
  db.prepare(`INSERT INTO lead_task_drafts VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET body=excluded.body,mode=excluded.mode,revision=excluded.revision`)
    .run(scope,taskId,version,role,postId,leadRevision,permission,revision+1,mode,body)
  return {...contact,mode,body,revision:revision+1}
}

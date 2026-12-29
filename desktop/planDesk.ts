import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {PlanCommand,PlanDraft,PlanList,PlanModel,PlanPart,PlanScope,PlanTask} from '../shared/plan'
import type {PlanContext,PlanForm} from '../shared/planRules'
import {scopeOf} from './orgRecords'
import {bindings,inspect} from './orgFolders'
import {PlanRuleError} from './planRules'
import {readPlanHistory} from './planWork'
import {lastBatch,withProgress} from './planProgress'
import {isNativeWorkStore} from './records'
import {projectStepRules} from './queueSource'
import {nativeDeliveryFeedback} from './nativeDeliverySource'
import {namedScopes,taskParts,workIntent} from '../shared/workIntent'
import {originTasks,recordManagerAnswer} from './nativePlanSource'
import {suggestPlan} from './nativePlan'

// 混合原文只属于用户的个人视图。项目草案只关联批次和分句位置，不拼入相邻原文或完整个人聊天。
export const planDeskSchema=`
  CREATE TABLE plan_batches(
    requestId TEXT PRIMARY KEY,personal TEXT NOT NULL REFERENCES org_scopes,message TEXT NOT NULL);
  -- 原问答只存一份。关联仅保留当前本机回合编号和摘要，不能进入执行材料或恢复外部线程。
  CREATE TABLE plan_manager_sources(batch TEXT PRIMARY KEY REFERENCES plan_batches,
    job TEXT NOT NULL,proof TEXT NOT NULL);
  CREATE TABLE plan_drafts(
    draftId TEXT PRIMARY KEY,scope TEXT NOT NULL REFERENCES org_scopes,taskId TEXT NOT NULL,
    baseVersion INTEGER NOT NULL,revision INTEGER NOT NULL,entry TEXT NOT NULL,body TEXT NOT NULL,
    form TEXT NOT NULL,recorded INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'open',
    batch TEXT REFERENCES plan_batches,part INTEGER,UNIQUE(batch,part));
  CREATE INDEX open_drafts ON plan_drafts(scope,status);
  CREATE TABLE plan_receipts(
    requestId TEXT PRIMARY KEY,digest TEXT NOT NULL,scope TEXT NOT NULL REFERENCES org_scopes,
    result TEXT NOT NULL,at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
`

type Batch=Extract<PlanCommand,{kind:'batch'}>
type Prepare=Extract<PlanCommand,{kind:'new'|'open'|'append'|'inspect'}>
export type DraftData=Pick<PlanModel,'draftId'|'taskId'|'baseVersion'|'revision'|'entry'|'body'|'form'|'recorded'>
type DraftRow=Omit<DraftData,'form'|'recorded'>&{form:string,recorded:number,status:string}

/** 只列本机可见的个人和项目入口。同名用持久的本地序号区分，不以名称代替范围标识。 */
function scopes(db:DatabaseSync) {
  return db.prepare("SELECT id,name,kind,rowid AS number FROM org_scopes WHERE kind<>'team' ORDER BY rowid").all() as PlanScope[]
}

/** 主会话需要多个范围的本机摘要，项目页只取本范围。未选中的正文、目录和历史不会跟着摘要传递。 */
export function planList(db:DatabaseSync,scopeId?:string):PlanList {
  const options=scopes(db).filter(item=>!scopeId||item.id===scopeId)
  if (!options.length) throw Error('SCOPE_DENIED')
  const rows=db.prepare(`SELECT scope AS scopeId,draftId,json_extract(form,'$.goal') AS goal,taskId,
    baseVersion,revision,entry,recorded FROM plan_drafts WHERE status='open' AND (? IS NULL OR scope=?) ORDER BY rowid DESC`)
    .all(scopeId??null,scopeId??null)
  // 仅有 LEAD 示例署名但没有已确认方案的旧样本不能追加，严禁按展示文本重建计划。
  const tasks=db.prepare(`SELECT v.scope AS scopeId,v.taskId,t.title AS goal,v.version,t.deliveryName AS delivery
    FROM plan_versions v JOIN lead_tasks t USING(scope,taskId,version)
    WHERE (? IS NULL OR v.scope=?) AND v.version=(SELECT max(version) FROM plan_versions
    WHERE scope=v.scope AND taskId=v.taskId) ORDER BY v.rowid DESC`).all(scopeId??null,scopeId??null) as Omit<PlanTask,'progress'>[]
  // 只有主会话回查整批去向。项目和详情入口仍只返回本范围的进度，不读主会话的其他分句。
  const batch=scopeId?undefined:lastBatch(db)
  const linked=originTasks(db,scopeId)
  return {scopes:options,...(linked?{originTasks:linked}:{}),tasks:withProgress(db,tasks,scopeId),...(batch?{batch}:{}),
    drafts:rows.map(row=>({...row,recorded:!!row.recorded}) as PlanDraft)}
}

/** 只读任职的结构化权限。拆单前不枚举目录，不取草稿、规则、会话或外部历史。 */
export function planContext(db:DatabaseSync,scopeId:string,checkFiles=true):PlanContext {
  const scope=scopeOf(db,scopeId)
  if (scope.kind==='team') throw Error('SCOPE_DENIED')
  const chief=db.prepare(`SELECT p.botId FROM org_scopes s JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId
    WHERE s.kind='personal' AND p.active=1`).get()
  // 不能从项目负责人推断总管资格，个人默认身份还要在当前范围找到实际任职。
  const rows=db.prepare(`SELECT p.id,p.botId,p.skills,p.engine,p.permission,b.name FROM org_posts p
    JOIN org_bots b ON b.id=p.botId WHERE p.scope=? AND p.active=1 AND (b.home IS NULL OR b.home=p.scope)
    ORDER BY p.rowid`).all(scopeId)
  const grants=db.prepare('SELECT resource FROM org_grants WHERE scope=? AND postId=?')
  const posts=rows.map(row=>({...row,skills:JSON.parse(String(row.skills)),
    resources:grants.all(scopeId,row.id).map(g=>String(g.resource))}) as PlanContext['posts'][number])
  // 目录核验在写事务外进行，版本和授权再按范围修订复查。界面只拿到别名和档案版本。
  const files=checkFiles?bindings(db,scopeId):[]
  const resources=inspect(files).resources.map(({id,name,available},i)=>({id,name,available,version:files[i].index.version}))
  if (scopeOf(db,scopeId).revision!==scope.revision) throw Error('REVISION_CONFLICT')
  const result={scope,posts,resources,chiefBotId:String(chief?.botId??'')}
  if(!isNativeWorkStore(db))return result
  // 拆单和队列核权不需要读取全部规则；只有打开该范围的分工才提供相应任职可选的本地原文。
  const rules=checkFiles?posts.flatMap(post=>projectStepRules(db,scope.id,post.id).map(rule=>({...rule,postId:post.id}))):[]
  return {...result,native:true,rules}
}

/** 明确的项目名优先使用最长匹配。正文指向多个不同范围须用户分开表述，不用“最近项目”猜测。 */
function matches(text:string,options:PlanScope[]) {
  const names=[...new Set(options.map(s=>s.name))].sort((a,b)=>b.length-a.length)
  const found=new Set<string>()
  for (let i=0;i<text.length;) {
    const hit=names.find(name=>text.startsWith(name,i))
    if (hit) found.add(hit)
    i+=hit?.length??1
  }
  return options.filter(s=>found.has(s.name))
}

/** 任务引用与明示的项目不一致时先澄清，不能因窗口选中了 A 就把点名 B 的文字带入 A。 */
export function checkDestination(db:DatabaseSync,scopeId:string,text:string) {
  const found=(isNativeWorkStore(db)?namedScopes:matches)(text,scopes(db))
  if (found.length&&(!found.some(row=>row.id===scopeId)||new Set(found.map(row=>row.name)).size>1))
    throw new PlanRuleError('文字指向其他范围。请先分开要求，或重新选择对应任务。')
}

/** 只有本机用户能决定未标明目标的分句去向。疑问和含糊追问保留原话，优先引导去原任务。 */
export function splitMessage(db:DatabaseSync,message:string):PlanPart[] {
  const options=scopes(db)
  const native=isNativeWorkStore(db)
  const parts=native?taskParts(message,options):message.split(/[，,；;。\r\n]+/u).map(text=>text.trim()).filter(Boolean)
  if (!parts.length||parts.length>24) throw new PlanRuleError('请分成 1 至 24 条独立要求。')
  return parts.map((text,index)=>{
    const named=native?namedScopes(text,options):matches(text,options)
    // “个人清单”明确指个人，不把无目录的工作投给最近的项目。
    if(native&&!named.length&&/^个人(?:清单|任务)/.test(text))named.push(...options.filter(s=>s.kind==='personal'))
    // 问答不自动转为任务。要追问时必须在任务列表选择具体卡片。
    if (/[?？]$|(?:吗|呢|么)$/.test(text)) return {index,text,choices:[],reason:'普通问题请留在聊天中。'}
    if (native?workIntent(text,options)==='append':/(刚才|之前|上次|那个|那项|这项|前面|原任务)/.test(text))
      return {index,text,choices:[],followUp:true,reason:'请点“追加要求”选择具体任务。'}
    if (new Set(named.map(s=>s.name)).size>1) return {index,text,choices:[],reason:'多个范围共用一段，请分开写。'}
    // 同名也要逐项选择，未明确指向时允许从本机目标列表显式指定一个范围。
    const choices=(named.length?named:options).map(s=>s.id)
    const reason=!named.length?'请选择这段话的去向。':named.length>1?'存在同名范围，请按编号选择。':undefined
    return {index,text,choices,scopeId:reason?undefined:choices[0],reason}
  })
}

/** 只建议已在任的交付人，验收条件始终由用户补充。指定来源已失效时不能静默改投其他人。 */
function initial(context:PlanContext,text:string,source?:{postId?:string,leadRevision?:number}):PlanForm {
  const {posts,scope,chiefBotId}=context
  const post=posts.find(p=>p.id===(source?.postId??scope.leadId))
  if (source?.postId&&!post) throw Error('SCOPE_DENIED')
  const leadRevision=source?.leadRevision??0
  if (leadRevision&&(scope.kind!=='project'||scope.leadId!==source?.postId||scope.leadRevision!==leadRevision))
    throw Error('REVISION_CONFLICT')
  // 没有当前任职时不给空缺项目私自补任。用户须先补充可承担分工的人员。
  const candidate=post??posts[0]
  if (!candidate) throw new PlanRuleError('该范围暂无有效成员，请先添加任职。')
  const {id,skills:[skill]}=candidate
  const role=!source?.postId?'user':leadRevision?'lead':candidate.botId===chiefBotId?'chief':'member'
  const form:PlanForm={goal:text,basis:'',feedback:'',acceptance:'',deliveryId:id,deliverySkill:skill,
    proposer:{role,postId:source?.postId??'',leadRevision},
    steps:[{key:randomUUID(),title:text.slice(0,100)||'完成目标',input:text,postId:id,skill,
      override:'',resourceIds:[],dependsOn:[],requiresDelivery:true,independent:false}]}
  return context.native?suggestPlan(context,form,candidate):form
}

/** 仅向获选范围写入本段目标。原批次与子项同事务落库，未选择、重复或被篡改的去向不能混入。 */
export function createBatch(db:DatabaseSync,requestId:string,cmd:Batch) {
  const parts=splitMessage(db,cmd.message)
  const personal=scopes(db).find(s=>s.kind==='personal')!
  db.prepare('INSERT INTO plan_batches VALUES(?,?,?)').run(requestId,personal.id,cmd.message)
  if(cmd.originJob)recordManagerAnswer(db,requestId,cmd.originJob)
  const selected=new Set<number>()
  const draftIds=cmd.items.map(({index,scopeId})=>{
    const part=parts[index]
    if (selected.has(index)||!part?.choices.includes(scopeId)) throw Error('SCOPE_DENIED')
    selected.add(index)
    // 草案只取这一分句。首次打开时再检查实际来源和成员，不在用户选去向时扫描项目。
    const form=initial(planContext(db,scopeId,false),part.text)
    const draftId=randomUUID()
    db.prepare(`INSERT INTO plan_drafts(draftId,scope,taskId,baseVersion,revision,entry,body,form,batch,part)
      VALUES(?,?,'',0,1,'hub','',?,?,?)`).run(draftId,scopeId,JSON.stringify(form),requestId,index)
    return draftId
  })
  return {draftIds,notice:'已生成 '+draftIds.length+' 份独立草案，逐项核对后再确认。'}
}

/** 以范围和稳定编号取回用户的本地草案。取消和已确认的旧稿只能经相应记录回查。 */
export function loadDraft(db:DatabaseSync,scope:string,draftId:string):DraftData {
  const row=db.prepare(`SELECT draftId,taskId,baseVersion,revision,entry,body,form,recorded,status
    FROM plan_drafts WHERE scope=? AND draftId=?`).get(scope,draftId) as DraftRow|undefined
  if (!row) throw Error('SCOPE_DENIED')
  if (row.status!=='open') throw Error('REVISION_CONFLICT')
  const {form,recorded,status,...data}=row
  return {...data,form:JSON.parse(form),recorded:!!recorded}
}

/** 只读打开任务时定位到当前确认版。提出变更后另起草稿，任何入口都不能原地改写已确认方案。 */
export function startModel(db:DatabaseSync,cmd:Prepare):PlanModel {
  if ('body' in cmd) checkDestination(db,cmd.scopeId,cmd.body)
  const context=planContext(db,cmd.scopeId)
  const seed={draftId:randomUUID(),entry:cmd.entry,revision:0,recorded:false}
  const taskId='taskId' in cmd?cmd.taskId:''
  const stored=cmd.kind==='open'?loadDraft(db,cmd.scopeId,cmd.draftId):undefined
  const original=stored?.taskId??taskId
  const history=original?readPlanHistory(db,cmd.scopeId,original):{versions:[],events:[]}
  const latest=history.versions.at(-1)
  // 退回意见只在当前任务的原范围内供本人重新拟定，不会自动加入别的分工或个人上下文。
  if(context.native&&latest&&original)context.returned=nativeDeliveryFeedback(db,cmd.scopeId,original,latest.version)
  if (original&&!latest) throw Error('SCOPE_DENIED')
  if (cmd.kind==='append'&&cmd.baseVersion!==latest?.version) throw Error('REVISION_CONFLICT')
  // 会话在本窗口持有，禁止把另一窗口打开的核对号移来确认。只展示用户显式指定的任务。
  const body='body' in cmd?cmd.body:''
  const data=stored??{...seed,taskId,baseVersion:latest?.version??0,body:taskId?body:'',
    // 追加是用户的新提议，基线仍按原署名展示。原负责人已经换任时不能将它误判为旧任提议的草案。
    form:cmd.kind==='new'?initial(context,body,cmd):cmd.kind==='append'?
      asUser(latest!.review.snapshot.form):latest!.review.snapshot.form}
  const model={...data,context,history,sessionId:randomUUID(),readOnly:cmd.kind==='inspect'}
  return {...model,warning:conflict(model)}
}

/** 对照基线与来源。已确认版本保留历史署名，只有未确认的负责人提议受换任核对约束。 */
export function conflict(model:PlanModel) {
  if (model.readOnly) return
  const version=model.history.versions.at(-1)?.version??0
  if (model.baseVersion!==version) return '基于 v'+model.baseVersion+' 的草案已过期，当前为 v'+version+'。请重新比较。'
  const {proposer}=model.form
  const {scope}=model.context
  if (proposer.role==='lead'&&(proposer.leadRevision!==scope.leadRevision||scope.leadId!==proposer.postId))
    return '原项目负责人已换任，来源已变化。请重新核对提议人。'
}

/** 变更由用户另行提出，不将原方案中的 Bot 署名当作它已同意新提议。 */
export function asUser(form:PlanForm):PlanForm {
  return {...form,proposer:{role:'user',postId:'',leadRevision:0}}
}

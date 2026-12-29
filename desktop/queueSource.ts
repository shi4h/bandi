import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {PlanReview,PlanSnapshot,PlanStep} from '../shared/planRules'
import {bindings,inspect} from './orgFolders'
import {planContext} from './planDesk'
import {isNativeWorkStore} from './records'
import {resolveLocal,sameDirectory} from './projectIndex'
import {nativeDeliverySourceCurrent} from './nativeDeliverySource'

// 仅在本机服务和队列存储中流转。路径用于执行前核验和目录占用，不能作为窗口回执或授权凭据。
export type QueueSource={
  scope:string,taskId:string|null,step:string|null,version:number,postId:string,permission:number,
  engine:'Codex'|'Antigravity',title:string,executor:string,input:string,paths:string[],stamp:string
  // 只有受控个人普通问答绑定本地受理号。模拟记录和旧记录没有此字段，不能据相同提问或名称推断授权。
  questionReceipt?:string
  // 只由本机服务登记同一会话的后续问题。即使逐字重复原工作，也不再拥有初始开发或签收权限。
  follow?:true
}
type Post=PlanSnapshot['posts'][number]
type Work={id:string,postId:string,deliveryPostId:string|null}
type Plan={
  taskId:string,version:number,scope:string,authorized:(post:Post,skill:PlanStep['skill'])=>boolean,
  review:PlanReview,steps:Map<string,PlanStep>,
  ids:Map<string,string>,work:Map<string,Work>,granted:Map<string,Bound[]>
}
type Bound=ReturnType<typeof bindings>[number]
type ProjectRule={id:string,body:string,confirmed:string}

/** 方案和原生执行只查本项目、本任职下本人已确认且未撤销的规则。相同 Bot 的其他项目和个人记忆不在查询范围。 */
export function projectStepRules(db:DatabaseSync,scope:string,postId:string):ProjectRule[] {
  if(!isNativeWorkStore(db))return []
  return permittedRules(db,scope,postId)
}

/** 分工面板按任职展示可选规则；检查某次计划时只问其中明确勾选的原编号，避免反复读取未选规则。 */
function permittedRules(db:DatabaseSync,scope:string,postId:string,ids?:string[]):ProjectRule[] {
  const filter=ids?'AND r.id IN (SELECT value FROM json_each(?))':''
  return db.prepare(`SELECT r.id,r.body,r.confirmed FROM org_rules r
    JOIN org_scopes s ON s.id=r.scope AND s.kind='project'
    JOIN org_posts p ON p.scope=r.scope AND p.id=r.postId AND p.active=1
    JOIN org_bots b ON b.id=p.botId AND (b.home IS NULL OR b.home=p.scope)
    WHERE r.scope=? AND r.postId=? AND r.revoked IS NULL AND r.confirmed<>'' AND trim(r.body)<>'' ${filter} ORDER BY r.rowid`)
    .all(scope,postId,...ids?[JSON.stringify(ids)]:[]) as ProjectRule[]
}

/** 只返回本次明确选择的规则和处理方式。遗漏、重复、撤销任一项都拒绝整步，宿主只向执行者附上选为采用的正文。 */
export function selectedStepRules(db:DatabaseSync,scope:string,step:PlanStep) {
  const choices=step.rules??[]
  if(!choices.length)return []
  if(!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const rows=permittedRules(db,scope,step.postId,choices.map(row=>row.id))
  const available=new Map(rows.map(row=>[row.id,row]))
  return choices.map(({id,choice})=>{
    // 同一规则不能同时忽略和采用，不能静默删掉失效选项后继续发送另一份输入。
    const rule=available.get(id)
    if(!rule||!['apply','skip'].includes(choice))throw Error('SCOPE_DENIED')
    available.delete(id)
    return {...rule,choice}
  })
}

/** 摘要只用于判断原输入是否仍一致。领取时还须依据当前范围、任职、方案与目录逐项核权。 */
function digest(facts:unknown){
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex')
}

/** 解析同一确认版的快照和工作映射。项目诊断与入队共用逻辑步骤键，不按姓名、展示顺序或当前引擎重新配对。 */
export function confirmedPlan(row:{review:unknown,mapping:unknown}) {
  const review:PlanReview=JSON.parse(String(row.review))
  const ids=new Map<string,string>(JSON.parse(String(row.mapping)))
  const steps=new Map(review.snapshot.form.steps.map(step=>[step.key,step]))
  return {review,ids,steps}
}

/** 从原方案解析逻辑键对应的任职与这一步的实际选择。单步覆盖仅绑定该步，不改成员默认引擎或其他任务。 */
export function assignedStep(plan:ReturnType<typeof confirmedPlan>,key:string) {
  const step=plan.steps.get(key)
  const actor=plan.review.snapshot.posts.find(post=>post.id===step?.postId)
  if (!step||!actor) throw Error('REVISION_CONFLICT')
  return {step,actor,engine:step.override||actor.engine}
}

/** 仅取本步需要的任职资格。沿用分工的在职、项目归属、权限版本、默认引擎和能力约束，不读取其他项目或草稿。 */
function authorityReader(db:DatabaseSync){
  const read=db.prepare(`SELECT p.permission,p.engine,p.skills FROM org_posts p
    JOIN org_bots b ON b.id=p.botId AND (b.home IS NULL OR b.home=p.scope)
    WHERE p.scope=? AND p.id=? AND p.active=1`)
  const checked=new Map<string,boolean>()
  return (scope:string,post:Post,skill:PlanStep['skill'])=>{
    // 同名成员和跨范围任职不可相互替代。每次快照后丢弃全部判断，不能带到新一轮调用。
    const key=JSON.stringify([scope,post.id,post.permission,post.engine,skill])
    if(checked.has(key))return checked.get(key)!
    const row=read.get(scope,post.id)
    const skills=row&&JSON.parse(String(row.skills))
    const allowed=!!row&&row.permission===post.permission&&row.engine===post.engine&&Array.isArray(skills)&&skills.includes(skill)
    checked.set(key,allowed)
    return allowed
  }
}

/** 同一只读快照按项目复用任职，按实际任务取最新确认版。单次领取、重试及权限变动后不得复用旧快照。 */
function planReader(db:DatabaseSync){
  const allowed=authorityReader(db)
  const grants=new Map<string,Map<string,Bound[]>>()
  const latest=db.prepare(`SELECT v.version,v.review,v.mapping,v.workGroup FROM plan_versions v
    JOIN org_scopes s ON s.id=v.scope AND s.kind IN ('personal','project')
    WHERE v.scope=? AND v.taskId=? ORDER BY v.version DESC LIMIT 1`)
  const active=db.prepare(`SELECT id,postId,deliveryPostId FROM org_work WHERE scope=? AND plan=? AND active=1`)
  return (scope:string,taskId:string):Plan=>{
    const row=latest.get(scope,taskId)
    if(!row)throw Error('SCOPE_DENIED')
    // 只取当前的活动工作身份。禁止目录扫描，领取和运行事务需要的额外校验仍由各自入口执行。
    const rows=active.all(scope,row.workGroup) as Work[]
    const confirmed=confirmedPlan({review:row.review,mapping:row.mapping})
    // 同一项目多个任务可共用同一份经任职过滤的授权目录档案，工作和确认版始终独立。
    const granted=grants.get(scope)??new Map<string,Bound[]>()
    grants.set(scope,granted)
    return {taskId,version:Number(row.version),scope,...confirmed,work:new Map(rows.map(w=>[w.id,w])),granted,
      authorized:(post,skill)=>allowed(scope,post,skill)}
  }
}

/** 仅对本步骤所选目录取已授权档案。旁支失权要保留原工作标识供回查，但不得带出部分路径继续执行。 */
function folders(db:DatabaseSync,plan:Plan,step:PlanStep,actor:Post,owner?:Post){
  const {scope,authorized,review:{snapshot}}=plan
  if(!authorized(actor,step.skill)||owner&&!authorized(owner,snapshot.form.deliverySkill))
    return {rows:[],error:'SCOPE_DENIED'}
  const rows:Bound[]=[]
  if(!step.resourceIds.length)return {rows}
  // 同一人执行多步时仅在本次读取中复用其授权档案，下一次领取或恢复仍从数据库重查。
  const granted=plan.granted.get(actor.id)??bindings(db,scope,actor.id)
  plan.granted.set(actor.id,granted)
  // 档案按精确任职过滤，再与确认版中本步骤实际选中的编号相交。不同顺序不改变同一组来源。
  for(const id of [...step.resourceIds].sort()){
    const row=granted.find(item=>item.id===id)
    if(!row)return {rows:[],error:'SCOPE_DENIED'}
    // 失效版本即使路径和别名没有变化也不能继续使用，必须先让用户重新核对。
    if(row.index.version!==snapshot.resources.find(item=>item.id===id)?.version)
      return {rows:[],error:'SOURCE_CHANGED'}
    rows.push(row)
  }
  return {rows}
}

/** 由逻辑步骤解析本版实际工作编号。无关分支改版不影响摘要，前序重建、交付变动只关联所需步骤。 */
function resolveStep(db:DatabaseSync,plan:Plan,key:string){
  const {review:{snapshot},scope,ids,taskId,version}=plan
  const {form}=snapshot
  const {step,actor,engine}=assignedStep(plan,key)
  const work=plan.work.get(ids.get(key)??'')
  if(!work||step.postId!==work.postId)throw Error('REVISION_CONFLICT')
  // 只有明确依赖交付权限的工作才要求原交付人在任，换项目负责人不影响这里的执行身份。
  const owner=step.requiresDelivery?snapshot.posts.find(post=>post.id===form.deliveryId):undefined
  if(step.requiresDelivery&&!owner||work.deliveryPostId!==(owner?.id??null))throw Error('REVISION_CONFLICT')
  const foldersForStep=folders(db,plan,step,actor,owner)
  const {rows}=foldersForStep
  let error=foldersForStep.error
  // 摘要依赖原目标、验收条件和已确认的局部输入，不能拼入其他步骤正文或前任聊天。
  const sources=rows.map(row=>[row.id,row.index.version])
  const parents=step.dependsOn.map(parent=>ids.get(parent)).sort()
  const delivery=owner&&[owner,form.deliverySkill,form.basis,form.feedback]
  // 版本号与当前项目负责人不是实际执行配置，只有发生改派或来源变化才需要使摘要过期。
  const facts:unknown[]=[scope,taskId,work.id,form.goal,form.acceptance,key,step.title,step.input,step.skill,
    step.independent,step.override,actor,delivery,parents,sources]
  // 本次采用或忽略的选择同样绑定编号、实际正文、确认时间和当前有效状态。无关规则的变动不干扰此步骤。
  if(step.rules?.length){
    try {
      const rules=selectedStepRules(db,scope,step)
      const selected=snapshot.rules?.filter(rule=>rule.key===step.key)??[]
      // 防止核对后、等待项首次登记前规则发生变化。即使仍有同号规则，也要与本人确认的正文和时间一致。
      if(selected.length!==rules.length||rules.some((rule,index)=>{
        const prior=selected[index]
        return rule.id!==prior.id||rule.choice!==prior.choice||rule.body!==prior.body||rule.confirmed!==prior.confirmed
      }))error='SOURCE_CHANGED'
      facts.push(rules)
    }
    catch {error='SCOPE_DENIED'}
  }
  const stamp=digest(facts)
  // 单步覆盖仅用于本次实际执行，不使用联系人草稿或其他步骤的临时引擎。
  const source:QueueSource={scope,taskId,step:work.id,version,postId:actor.id,permission:actor.permission,
    engine,title:step.title,executor:actor.name,input:step.input,
    paths:rows.map(row=>row.index.candidate.path),stamp}
  return {source,rows,error}
}

/** 按最新确认方案的拓扑序登记来源。允许在发布事务中使用，此时只读取数据库，不构成启动许可。 */
export function stepSources(db:DatabaseSync,scope:string,taskId:string):QueueSource[]{
  const plan=planReader(db)(scope,taskId)
  return plan.review.order.map(key=>resolveStep(db,plan,key).source)
}

/** 普通问答只取个人默认总管与当次文字，不继承任务、目录或成员草稿的引擎覆盖。 */
export function questionSource(db:DatabaseSync,scope:string,input:string):QueueSource{
  const context=planContext(db,scope,false)
  const post=context.posts.find(p=>p.id===context.scope.leadId&&p.botId===context.chiefBotId)
  if(context.scope.kind!=='personal'||!post)throw Error('SCOPE_DENIED')
  const text=input.trim()
  if(!text||text.length>8000)throw Error('SOURCE_CHANGED')
  // 对话来源不使用任务号和步骤号占位，不能冒充可用任务次数或复用其他步骤的尝试。
  const {id:postId,engine,permission,name:executor}=post
  const stamp=digest([scope,postId,permission,engine,text])
  return {scope,taskId:null,step:null,version:0,postId,permission,engine,executor,title:'普通问答',input:text,paths:[],stamp}
}

/** 旧版来源须能在原版定位到相同实际工作，且最新版本仍保留该工作。不能只比较名称或逻辑步骤键。 */
function retainedKey(db:DatabaseSync,plan:Plan,source:QueueSource){
  const key=plan.review.order.find(item=>plan.ids.get(item)===source.step)
  if(!key||source.version>plan.version)throw Error('REVISION_CONFLICT')
  if(source.version===plan.version)return key
  // 改版后无关工作沿用原编号。旧版不存在或已换步时，即使其余字段相同也不准沿用旧来源。
  const row=db.prepare('SELECT mapping FROM plan_versions WHERE scope=? AND taskId=? AND version=?')
    .get(source.scope,plan.taskId,source.version)
  if(!row||new Map(JSON.parse(String(row.mapping))).get(key)!==source.step)throw Error('REVISION_CONFLICT')
  return key
}

/** 在比对摘要之外逐项核验实际传输字段，防止持有旧摘要的输入替换执行者、目录或正文。 */
function compare(expected:QueueSource,actual:QueueSource){
  if(expected.postId!==actual.postId||expected.permission!==actual.permission)throw Error('SCOPE_DENIED')
  if(expected.engine!==actual.engine||expected.title!==actual.title||expected.executor!==actual.executor||
    expected.input!==actual.input||expected.stamp!==actual.stamp||JSON.stringify(expected.paths)!==JSON.stringify(actual.paths))
    throw Error('SOURCE_CHANGED')
}

/** 同一工作可有多条追问。无论读取列表还是准备投递，原件、版本和语义必须逐项与确认分工比对。 */
function verifyStep(db:DatabaseSync,source:QueueSource,plan:Plan) {
  const result=resolveStep(db,plan,retainedKey(db,plan,source))
  if(result.error)throw Error(result.error)
  compare(result.source,source)
  return result.rows
}

/** 限本次只读列表。按任务连续核对，保留当前方案，避免逐项重复解析全项目任职及长历史中的同一条分工。 */
export function queueSourceReader(db:DatabaseSync) {
  const read=planReader(db)
  let previous:Plan|undefined
  return (source:QueueSource)=>{
    if(!source.taskId)return checkSource(db,source,false)
    if(!previous||previous.scope!==source.scope||previous.taskId!==source.taskId)
      previous=read(source.scope,source.taskId)
    verifyStep(db,source,previous)
  }
}

/** 派发前传 true 核验全部原件，事务内传 false 只查授权。运行时只复核目录身份，具体写入另查操作基线。 */
export function checkSource(db:DatabaseSync,source:QueueSource,files:boolean|'running'):void{
  if(source.taskId===null){
    if(source.step!==null||source.version!==0)throw Error('REVISION_CONFLICT')
    return compare(questionSource(db,source.scope,source.input),source)
  }
  // 只复查本步骤以及真正需要的交付任职；同一计划其他分支的失效目录不应阻断本步骤。
  const rows=verifyStep(db,source,planReader(db)(source.scope,source.taskId))
  if(!files||!rows.length)return
  // 拒绝在写事务内触碰文件系统，也不按队列中缓存的路径打开目录。
  if(db.isTransaction)throw Error('REVISION_CONFLICT')
  if(files==='running'){
    // 写入后旧目录清单必然变化。核对实际根与祖先，不能因已获准的改动撤销本步，也不能接受同名新目录。
    if(!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
    for(const {index:{candidate}} of rows)
      if(resolveLocal(candidate.path)!==candidate.path||!sameDirectory(candidate))throw Error('SOURCE_CHANGED')
    return
  }
  const {resources}=inspect(rows)
  for(const [index,resource] of resources.entries()){
    if(resource.available)continue
    // 原生依赖只允许同一任务、同一目录内已逐项核实的写后版本。移动、替身、其他内容漂移一律重新核对。
    if(!isNativeWorkStore(db)||!resource.needsRefresh||
      !nativeDeliverySourceCurrent(db,source,rows[index].index.candidate))throw Error('SOURCE_CHANGED')
  }
}

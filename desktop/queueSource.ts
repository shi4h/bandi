import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {PlanContext,PlanReview,PlanSnapshot,PlanStep} from '../shared/planRules'
import {bindings,inspect} from './orgFolders'
import {planContext} from './planDesk'

// 仅在本机服务和队列存储中流转。路径用于执行前核验和目录占用，不能作为窗口回执或授权凭据。
export type QueueSource={
  scope:string,taskId:string|null,step:string|null,version:number,postId:string,permission:number,
  engine:'Codex'|'Antigravity',title:string,executor:string,input:string,paths:string[],stamp:string
  // 只有受控个人普通问答绑定本地受理号。模拟记录和旧记录没有此字段，不能据相同提问或名称推断授权。
  questionReceipt?:string
}
type Post=PlanSnapshot['posts'][number]
type Work={id:string,postId:string,deliveryPostId:string|null}
type Plan={
  taskId:string,version:number,context:PlanContext,review:PlanReview,steps:Map<string,PlanStep>,
  ids:Map<string,string>,work:Map<string,Work>,granted:Map<string,Bound[]>
}
type Bound=ReturnType<typeof bindings>[number]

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

/** 只从指定任务的最新确认版定位工作组。历史版本和同名任务均不能为一项新执行提供来源。 */
function currentPlan(db:DatabaseSync,scope:string,taskId:string):Plan{
  const row=db.prepare(`SELECT version,review,mapping,workGroup FROM plan_versions
    WHERE scope=? AND taskId=? ORDER BY version DESC LIMIT 1`).get(scope,taskId)
  if(!row)throw Error('SCOPE_DENIED')
  // 只取持久化的活动工作身份；等待、执行、撤回等状态由队列领取事务单独核对。
  const rows=db.prepare(`SELECT id,postId,deliveryPostId FROM org_work WHERE scope=? AND plan=? AND active=1`)
    .all(scope,row.workGroup) as Work[]
  const confirmed=confirmedPlan({review:row.review,mapping:row.mapping})
  // 读取权限时关闭目录扫描，发布和领取事务不能为验证一个步骤而扫描整个项目。
  const context=planContext(db,scope,false)
  return {taskId,version:Number(row.version),context,...confirmed,work:new Map(rows.map(w=>[w.id,w])),granted:new Map()}
}

/** 同一提议人或项目联系人不能代替执行者。按原任职编号、权限版、默认引擎和本次能力共同复查。 */
function authorized(context:PlanContext,post:Post,skill:PlanStep['skill']){
  const current=context.posts.find(p=>p.id===post.id)
  return current&&current.permission===post.permission&&current.engine===post.engine&&current.skills.includes(skill)
}

/** 仅对本步骤所选目录取已授权档案。旁支失权要保留原工作标识供回查，但不得带出部分路径继续执行。 */
function folders(db:DatabaseSync,plan:Plan,step:PlanStep,actor:Post,owner?:Post){
  const {context,review:{snapshot}}=plan
  if(!authorized(context,actor,step.skill)||owner&&!authorized(context,owner,snapshot.form.deliverySkill))
    return {rows:[],error:'SCOPE_DENIED'}
  const rows:Bound[]=[]
  if(!step.resourceIds.length)return {rows}
  // 同一人执行多步时仅在本次读取中复用其授权档案，下一次领取或恢复仍从数据库重查。
  const granted=plan.granted.get(actor.id)??bindings(db,context.scope.id,actor.id)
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
  const {review:{snapshot},context,ids,taskId,version}=plan
  const {form}=snapshot
  const {step,actor,engine}=assignedStep(plan,key)
  const work=plan.work.get(ids.get(key)??'')
  if(!work||step.postId!==work.postId)throw Error('REVISION_CONFLICT')
  // 只有明确依赖交付权限的工作才要求原交付人在任，换项目负责人不影响这里的执行身份。
  const owner=step.requiresDelivery?snapshot.posts.find(post=>post.id===form.deliveryId):undefined
  if(step.requiresDelivery&&!owner||work.deliveryPostId!==(owner?.id??null))throw Error('REVISION_CONFLICT')
  const {rows,error}=folders(db,plan,step,actor,owner)
  // 摘要依赖原目标、验收条件和已确认的局部输入，不能拼入其他步骤正文或前任聊天。
  const sources=rows.map(row=>[row.id,row.index.version])
  const parents=step.dependsOn.map(parent=>ids.get(parent)).sort()
  const delivery=owner&&[owner,form.deliverySkill,form.basis,form.feedback]
  // 版本号与当前项目负责人不是实际执行配置，只有发生改派或来源变化才需要使摘要过期。
  const scope=context.scope.id
  const stamp=digest([scope,taskId,work.id,form.goal,form.acceptance,key,step.title,step.input,step.skill,
    step.independent,step.override,actor,delivery,parents,sources])
  // 单步覆盖仅用于本次实际执行，不使用联系人草稿或其他步骤的临时引擎。
  const source:QueueSource={scope,taskId,step:work.id,version,postId:actor.id,permission:actor.permission,
    engine,title:step.title,executor:actor.name,input:step.input,
    paths:rows.map(row=>row.index.candidate.path),stamp}
  return {source,rows,error}
}

/** 按最新确认方案的拓扑序登记来源。允许在发布事务中使用，此时只读取数据库，不构成启动许可。 */
export function stepSources(db:DatabaseSync,scope:string,taskId:string):QueueSource[]{
  const plan=currentPlan(db,scope,taskId)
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

/** 写前传 true 在事务外核验原件，提交时传 false 只复查数据库。目录失败不可自动刷新后替换确认依据。 */
export function checkSource(db:DatabaseSync,source:QueueSource,files:boolean):void{
  if(source.taskId===null){
    if(source.step!==null||source.version!==0)throw Error('REVISION_CONFLICT')
    return compare(questionSource(db,source.scope,source.input),source)
  }
  // 只复查本步骤以及真正需要的交付任职；同一计划其他分支的失效目录不应阻断本步骤。
  const plan=currentPlan(db,source.scope,source.taskId)
  const result=resolveStep(db,plan,retainedKey(db,plan,source))
  if(result.error)throw Error(result.error)
  compare(result.source,source)
  if(!files||!result.rows.length)return
  // 拒绝在写事务内触碰文件系统，也不按队列中缓存的路径打开目录。
  if(db.isTransaction)throw Error('REVISION_CONFLICT')
  if(inspect(result.rows).resources.some(item=>!item.available))throw Error('SOURCE_CHANGED')
}

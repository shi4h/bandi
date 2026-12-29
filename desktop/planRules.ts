import {planForm,type PlanContext,type PlanForm,type PlanReview,type PlanSnapshot,type PlanStep} from '../shared/planRules'
import {orgLabel,orgSourceLabel} from '../shared/orgLabels'

type Member=PlanContext['posts'][number]
type Post=PlanSnapshot['posts'][number]
type ChangeSet={changes:string[],affected:string[]}
type PlanNames=Pick<PlanSnapshot,'posts'|'resources'>

// 只允许向窗口传回这里的固定业务提示，底层异常或来自其他范围的数据不得拼接到原因中。
export class PlanRuleError extends Error {}

/** 只认服务端已核实的当前任职。找不到原编号时不能改投同名人或其新任职。 */
function member(context:PlanContext,id:string,skill?:PlanStep['skill']):Member{
  const post=context.posts.find(row=>row.id===id)
  if(!post||!post.botId||!Number.isSafeInteger(post.permission)||post.permission<1)
    throw new PlanRuleError('成员未在当前范围任职，请重新选择。')
  // 只检查本次需要的能力，不接受表单替成员增加能力或另选引擎兜底。
  if(skill&&!post.skills.includes(skill))throw new PlanRuleError('当前任职没有所选能力，请重新核对分工。')
  if(post.engine!=='Codex'&&post.engine!=='Antigravity')throw new PlanRuleError('成员默认引擎无效，请检查配置。')
  return post
}

/** 按提议身份核对来源，项目换任或同一 Bot 再上任时旧负责人提议均需用户重选。 */
function proposerName(context:PlanContext,source:PlanForm['proposer']){
  const {role,postId,leadRevision}=source
  const {scope,chiefBotId}=context
  if(role!=='lead'&&leadRevision!==0)throw new PlanRuleError('只有项目负责人提议需要指定任期。')
  if(role==='user'){
    if(postId)throw new PlanRuleError('用户拟定不能同时指定 Bot 提议人。')
    return '用户'
  }
  // 总管须在当前范围另有任职，个人空间的默认身份不能替代项目授权。
  const post=member(context,postId)
  if(role==='chief'&&post.botId!==chiefBotId)throw new PlanRuleError('请选择当前范围内有任职的默认总管。')
  if(role==='lead'&&(scope.kind!=='project'||scope.leadId!==postId||!leadRevision||scope.leadRevision!==leadRevision))
    throw new PlanRuleError('项目负责人任期已变化，请重新核对提议来源。')
  return post.name
}

/** 对单一步骤查验目录授权。用户看得到绑定不等于执行者能读；来源已变化必须先刷新再核对。 */
function checkResources(context:PlanContext,step:PlanStep,executor:Member){
  if(new Set(step.resourceIds).size!==step.resourceIds.length)throw new PlanRuleError('同一步骤不能重复选入相同目录。')
  for(const id of step.resourceIds){
    if(!executor.resources.includes(id))throw new PlanRuleError('执行者未获所选目录的授权，请核对当前任职。')
    // 禁止用空版本、原路径或已失效的引用补齐当前来源。
    const source=context.resources.find(row=>row.id===id)
    if(!source?.available||!source.version)throw new PlanRuleError('目录已失效或来源有变，请刷新档案并重新选择。')
  }
}

/** 按逻辑步骤键遍历本版依赖。先序可排在表单后面，但登记工作时必须先登记上游。 */
function stepOrder(steps:PlanStep[],actors:Map<string,string>){
  const byKey=new Map(steps.map(step=>[step.key,step]))
  const active=new Set<string>(),completed=new Map<string,Set<string>>()
  if(byKey.size!==steps.length)throw new PlanRuleError('方案内的步骤编号不能重复。')
  /** 每个节点只求一次上游成员集合，共用前序不会误报成环，间接依赖也不能自审。 */
  function visit(key:string):Set<string>{
    if(active.has(key))throw new PlanRuleError('存在循环依赖，请调整前序步骤。')
    const known=completed.get(key)
    if(known)return known
    const step=byKey.get(key)
    if(!step)throw new PlanRuleError('前序步骤不在本版方案中，请重新选择。')
    // 依赖关系是集合，重复引用不能视作多次完成或多个独立证据。
    if(new Set(step.dependsOn).size!==step.dependsOn.length)throw new PlanRuleError('步骤不能重复指定同一前序。')
    active.add(key)
    const upstream=new Set<string>()
    for(const parent of step.dependsOn)for(const bot of visit(parent))upstream.add(bot)
    // 按实际执行身份检查，不能仅凭不同步骤号证明复核独立。
    const actor=actors.get(key)!
    if(step.independent&&!upstream.size)throw new PlanRuleError('独立复核须指定至少一个前序步骤。')
    if(step.independent&&upstream.has(actor))throw new PlanRuleError('独立复核不能由直接或间接前序的执行者自审。')
    upstream.add(actor)
    active.delete(key)
    // Map 的首次写入顺序即前序先于后续的登记顺序，同一方案多次核对保持一致。
    completed.set(key,upstream)
    return upstream
  }
  for(const step of steps)visit(step.key)
  return [...completed.keys()]
}

/** 规则只能由该任职主动选择。确认快照记录当时的正文和时间，撤销后不得用旧文本继续出站。 */
function selectedRules(context:PlanContext,form:PlanForm) {
  const selected:NonNullable<PlanSnapshot['rules']>=[]
  for(const step of form.steps){
    const used=new Set<string>()
    for(const choice of step.rules??[]){
      const rule=context.rules?.find(r=>r.id===choice.id&&r.postId===step.postId)
      if(!context.native||!rule||used.has(choice.id))throw new PlanRuleError('项目规则已失效、重复或不属于执行者，请重新选择。')
      used.add(choice.id)
      selected.push({...choice,key:step.key,body:rule.body,confirmed:rule.confirmed})
    }
  }
  return selected
}

/** 开发许可仅对现有原件生效。提前拒绝不能履行的研发组合，避免排队或计费后才知道需要另一任职或目录。 */
function validateDevelopment(context:PlanContext,form:PlanForm){
  if(!context.native)return
  const developers=form.steps.filter(s=>s.skill==='代码开发')
  if(!developers.length)return
  const writer=developers[0]
  if(context.scope.kind!=='project'||developers.length!==1||writer.resourceIds.length!==1||
    (writer.override||member(context,writer.postId).engine)!=='Codex')
    throw new PlanRuleError('每项研发交付需要一名 Codex 开发者和一个已授权的项目目录。多目录分析请选择只读能力。')
  // 复核不沿用开发者的客户端、聊天或权限。实际材料投递时再由用户核对一次。
  const reviewers=form.steps.filter(s=>s.skill==='代码复核'||s.independent)
  if(reviewers.length>1||reviewers.some(step=>!step.independent||!step.dependsOn.includes(writer.key)||
    step.resourceIds.length!==1||step.resourceIds[0]!==writer.resourceIds[0]||
    (step.override||member(context,step.postId).engine)!=='Antigravity'))
    throw new PlanRuleError('请让一位不同的 Antigravity 复核人勾选独立复核，等待代码开发，并选取同一目录。')
}

/** 保存、预览和确认共同使用本次权限。只投影被选中的任职和来源，不复制成员对象或对话。 */
function inspectPlan(context:PlanContext,input:PlanForm){
  if(!context.scope.id||!['project','personal'].includes(context.scope.kind))
    throw new PlanRuleError('请先选择个人空间或单一项目。')
  const parsed=planForm.safeParse(input)
  if(!parsed.success)throw new PlanRuleError('请核对目标、验收条件、唯一交付人和步骤字段。')
  // Zod 严格校验并复制表单，避免调用者后续编辑草稿时改写已核对的依据。
  const form=parsed.data
  const proposer=proposerName(context,form.proposer)
  const owner=member(context,form.deliveryId,form.deliverySkill)
  const participants=new Set([form.proposer.postId,owner.id].filter(Boolean))
  const selected=new Set<string>(),actors=new Map<string,string>()
  for(const step of form.steps){
    // 每一步都使用自己的执行任职和目录，不借助交付人、提议人或相邻步骤的权限。
    const executor=member(context,step.postId,step.skill)
    checkResources(context,step,executor)
    participants.add(executor.id)
    actors.set(step.key,executor.botId)
    for(const id of step.resourceIds)selected.add(id)
  }
  // 确认时按服务端事实重建，成员权限和目录版本的改变会使旧确认失效。
  const posts=context.posts.filter(p=>participants.has(p.id)).map(({id,name,permission,engine})=>({id,name,permission,engine}))
  const resources=context.resources.filter(r=>selected.has(r.id)).map(({id,name,version})=>({id,name,version}))
  const snapshot:PlanSnapshot={form,proposer,delivery:owner.name,posts,resources}
  const rules=selectedRules(context,form)
  if(rules.length)snapshot.rules=rules
  validateDevelopment(context,form)
  return {snapshot,order:stepOrder(form.steps,actors),owner}
}

/** 仅校验可保存的本范围草案，不产生确认、派发、执行或操作授权。 */
export function validateDraft(context:PlanContext,form:PlanForm):void{
  inspectPlan(context,form)
}

/** 接手预览仅显示本版选中且接手人获授的来源。全项目清单只用来核对同名，不能把未授权条目带入预览。 */
function handover(snapshot:PlanSnapshot,owner:Member,names?:PlanNames){
  const {form,resources}=snapshot
  // 过去只写目录名和索引前缀，同名项目仓在右侧对不上步骤或授权列表。先筛选可见范围，再沿用列表短号。
  const visible=resources.filter(item=>owner.resources.includes(item.id))
  const sources=directoryNames(visible,names)
  // 依据和意见仅来自用户单独填写的交接字段，空值绝不以任职记忆、聊天或执行历史填充。
  return ['任务目标　'+form.goal,'验收条件　'+form.acceptance,'交接依据　'+(form.basis||'未指定'),
    '待解决意见　'+(form.feedback||'未指定'),'可见目录　'+(sources||'无'),
    '排除前任私聊、私人记忆、执行线程、未授权目录和原操作许可。']
}

/** 用稳定编号比较集合，重排目录或依赖列表不表示扩大范围。 */
function sameItems(before:string[],after:string[]){
  const set=new Set(before)
  return before.length===after.length&&after.every(key=>set.has(key))
}

/** 按本版留存的成员默认值展示实际引擎，避免旧版被后来修改的默认配置覆盖。 */
function engine(step:PlanStep,post:Post){
  return step.override?'本次 '+step.override:'默认 '+post.engine
}

/** 目录同时比较编号和完整版本。展示短版本供用户定位，不能靠同名和短前缀判断相等。 */
function directories(snapshot:PlanSnapshot,step:PlanStep){
  return snapshot.resources.filter(r=>step.resourceIds.includes(r.id))
}

/** 目录变更按版本定位，同名位置在确认页仍须核对各自的授权来源。 */
function directoryNames(rows:PlanSnapshot['resources'],names?:PlanNames){
  return rows.map(row=>names?orgSourceLabel(row,names.resources):row.name+' · '+row.version.slice(0,8)).join('、')
}

/** 同名成员换任时显示任职尾号，避免两处姓名相同让用户误以为没有改派。 */
function distinguish(person:Post,other:Post,names?:PlanNames){
  if(names)return orgLabel(person,names.posts)
  return person.name===other.name&&person.id!==other.id?person.name+' · '+person.id.slice(-6):person.name
}

/** 同键步骤核对原值与新值，只有本步或其前序变动才需要使原证据失效。 */
function stepChanges(base:PlanSnapshot,next:PlanSnapshot,old:PlanStep,step:PlanStep,names?:PlanNames){
  const previous=base.posts.find(p=>p.id===old.postId)!,current=next.posts.find(p=>p.id===step.postId)!
  const changes:string[]=[]
  /** 字段的显示文本可能同名，涉及身份和范围时以稳定编号比较。 */
  function compare(label:string,a:string,b:string,different=a!==b){
    if(different)changes.push(label+' '+(a||'无')+' → '+(b||'无'))
  }
  compare('名称',old.title,step.title)
  compare('输入',old.input,step.input)
  compare('执行者',distinguish(previous,current,names),distinguish(current,previous,names),old.postId!==step.postId)
  compare('能力',old.skill,step.skill)
  compare('引擎',engine(old,previous),engine(step,current))
  // 同一执行者授权发生变化也必须重新核对，不因默认值名称相同沿用旧批准。
  if(previous.id===current.id)compare('任职权限','v'+previous.permission,'v'+current.permission)
  compare('交付人参与',old.requiresDelivery?'需要':'无需',step.requiresDelivery?'需要':'无需')
  compare('独立复核',old.independent?'是':'否',step.independent?'是':'否')
  // 忽略冲突和改用项目规则都是本次任务决定，必须让对应执行者及其下游按新版重新核对。
  const beforeRules=base.rules?.filter(r=>r.key===old.key)??[]
  const afterRules=next.rules?.filter(r=>r.key===step.key)??[]
  compare('本次项目规则',beforeRules.length+' 条',afterRules.length+' 条',JSON.stringify(beforeRules)!==JSON.stringify(afterRules))
  // 依赖只按逻辑步骤键比较，界面顺序变化不影响依赖图。
  if(!sameItems(old.dependsOn,step.dependsOn)){
    const from=base.form.steps.filter(s=>old.dependsOn.includes(s.key)).map(s=>s.title)
    const to=next.form.steps.filter(s=>step.dependsOn.includes(s.key)).map(s=>s.title)
    compare('前序',from.join('、'),to.join('、'),true)
  }
  const before=directories(base,old),after=directories(next,step)
  // 原目录同路径更新也会产生新来源版本，不能只比较资源编号。
  const changed=!sameItems(old.resourceIds,step.resourceIds)||
    before.some(a=>!after.some(b=>a.id===b.id&&a.version===b.version))
  compare('目录或来源版本',directoryNames(before,names),directoryNames(after,names),changed)
  return changes
}

/** 变更传播使用新旧依赖图并集，避免删除一条边后遗漏旧方案中仍等待原证据的下游。 */
function downstream(steps:PlanStep[],direct:Set<string>){
  const edges=new Map<string,string[]>()
  for(const step of steps)for(const parent of step.dependsOn){
    const children=edges.get(parent)??[]
    children.push(step.key)
    edges.set(parent,children)
  }
  // 新旧两图即使各自无环，合并时也可能出现反向依赖。按已访问编号去重，只沿下游传播。
  const affected=new Set(direct)
  for(const key of affected)for(const child of edges.get(key)??[])affected.add(child)
  return [...affected]
}

/** 单独比较交付身份、能力和权限依据，交付人不执行具体步骤时也要重新核对。 */
function deliveryChange(base:PlanSnapshot,next:PlanSnapshot,names?:PlanNames){
  const previous=base.posts.find(p=>p.id===base.form.deliveryId)!,current=next.posts.find(p=>p.id===next.form.deliveryId)!
  if(previous.id===current.id&&previous.permission===current.permission&&previous.engine===current.engine&&
    base.form.deliverySkill===next.form.deliverySkill)return
  // 新旧任职即使姓名一致也不能继承旧权限，展示本版采用的实际配置。
  const before=[distinguish(previous,current,names),base.form.deliverySkill,previous.engine,'权限 v'+previous.permission]
  const after=[distinguish(current,previous,names),next.form.deliverySkill,current.engine,'权限 v'+current.permission]
  return '交付人及配置 '+before.join(' · ')+' → '+after.join(' · ')
}

/** 任务目标适用于全部步骤。交付安排和交接资料只直接约束显式需要交付人参与的步骤。 */
function differences(base:PlanSnapshot,next:PlanSnapshot,names?:PlanNames):ChangeSet{
  const before=base.form,after=next.form
  const changes:string[]=[],direct=new Set<string>()
  const all=[...before.steps,...after.steps]
  for(const [key,label] of [['goal','目标'],['acceptance','验收条件'],['basis','交接依据'],['feedback','待解决意见']] as const){
    if(before[key]===after[key])continue
    // 改变验收口径时，独立分支的旧证据也不能为新目标背书。
    changes.push(label+' '+(before[key]||'无')+' → '+(after[key]||'无'))
    for(const step of all)if(key==='goal'||key==='acceptance'||step.requiresDelivery)direct.add(step.key)
  }
  const delivery=deliveryChange(base,next,names)
  if(delivery){
    changes.push(delivery)
    for(const step of all)if(step.requiresDelivery)direct.add(step.key)
  }
  // 对应关系只看稳定逻辑编号，不把重排或同名当作替换，也不把提议人变更当成业务改版。
  const prior=new Map(before.steps.map(s=>[s.key,s]))
  for(const step of after.steps){
    const old=prior.get(step.key)
    const actor=next.posts.find(p=>p.id===step.postId)!
    const name=names?orgLabel(actor,names.posts):actor.name
    const edits=old?stepChanges(base,next,old,step,names):['新增步骤，由 '+name+' 执行']
    prior.delete(step.key)
    if(!edits.length)continue
    // 本步变化只向下游传递，另一个项目与不相关分支均不受影响。
    direct.add(step.key)
    changes.push(step.title+' · '+edits.join('，'))
  }
  for(const step of prior.values()){
    changes.push('删除步骤 '+step.title)
    direct.add(step.key)
  }
  if(!changes.length)throw new PlanRuleError('分工与原方案相同，请先修改目标、交付要求或具体步骤。')
  return {changes,affected:downstream(all,direct)}
}

/** 首次核对或以已确认原版为基线重算，返回登记顺序、差异、受影响步骤与最小接手清单。 */
export function reviewPlan(context:PlanContext,form:PlanForm,base?:PlanSnapshot):PlanReview{
  const {snapshot,order,owner}=inspectPlan(context,form)
  // 本机同名短号只辅助核对。把上版已撤任的署名也纳入辨重，避免改派前后看起来是同一人；快照仍保存原名。
  const names=context.native?{posts:[...context.posts,...(base?.posts??[])],
    resources:[...context.resources,...(base?.resources??[])]}:undefined
  const change=base?differences(base,snapshot,names):{changes:['首次分工'],affected:[...order]}
  return {snapshot,order,handover:handover(snapshot,owner,names),...change}
}

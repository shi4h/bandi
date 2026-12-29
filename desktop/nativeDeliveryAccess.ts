import type {DatabaseSync} from 'node:sqlite'
import type {DeliveryEdition,DeliveryIssue,DeliveryTarget} from '../shared/nativeDelivery'
import {bindings} from './orgFolders'
import {confirmedPlan,selectedStepRules} from './queueSource'
import {deliveryVersions,type Edition} from './nativeDeliveryRecords'

/** 按原计划版本重读参与者和任务映射。历史读取明确指定旧版，当前决定仍严格限定在任务最新确认版。 */
function planAt(db:DatabaseSync,target:DeliveryTarget,historical:boolean) {
  const {scopeId,taskId,version}=target
  // 每版都有自己的任务行。只按版本相等联表会让旧决定重新可用，当前操作还须排除更高版。
  const row=db.prepare(`SELECT v.review,v.mapping,t.title FROM plan_versions v JOIN lead_tasks t USING(scope,taskId,version)
    WHERE v.scope=? AND v.taskId=? AND v.version=? AND (?=1 OR NOT EXISTS (
      SELECT 1 FROM lead_tasks n WHERE n.scope=t.scope AND n.taskId=t.taskId AND n.version>t.version))`)
    .get(scopeId,taskId,version,Number(historical))
  if(!row)throw Error('REVISION_CONFLICT')
  const {review:{snapshot},ids}=confirmedPlan({review:row.review,mapping:row.mapping})
  const steps=snapshot.form.steps.map(step=>({...step,id:ids.get(step.key)!}))
  const owner=snapshot.posts.find(post=>post.id===snapshot.form.deliveryId)
  if(!owner||steps.some(step=>!step.id))throw Error('SCOPE_DENIED')
  return {title:String(row.title),snapshot,owner,steps}
}
type Plan=ReturnType<typeof planAt>

/** 核实原任职归属、权限代次和能力。不能用同名新成员的有效任职，替换原交付人或原执行者的批准范围。 */
function authorized(db:DatabaseSync,scopeId:string,post:Plan['owner'],skill:string) {
  return !!db.prepare(`SELECT 1 FROM org_posts p JOIN org_bots b ON p.botId=b.id AND (b.home IS NULL OR b.home=p.scope)
    WHERE p.scope=? AND p.id=? AND p.permission=? AND p.active=1 AND p.engine=?
    AND EXISTS(SELECT 1 FROM json_each(p.skills) WHERE value=?)`).get(scopeId,post.id,post.permission,post.engine,skill)
}

/** 只给最新确认分工提供当前操作依据，历史版本永不取得提交、撤销、执行或签收权限。 */
export function deliveryPlan(db:DatabaseSync,target:DeliveryTarget) {
  const plan=planAt(db,target,false)
  checkDeliveryAccess(db,target.scopeId,plan)
  return plan
}

/** 历史与当前版本逐版核验。合法刷新目录档案不会抹去原证据，但换根、移除授权或撤销已选规则后不再提供原文。 */
function checkDeliveryAccess(db:DatabaseSync,scope:string,plan:Plan,edition?:Edition) {
  if(!authorized(db,scope,plan.owner,plan.snapshot.form.deliverySkill))throw Error('SCOPE_DENIED')
  for(const step of plan.steps) {
    const post=plan.snapshot.posts.find(row=>row.id===step.postId)
    if(!post||!authorized(db,scope,post,step.skill))throw Error('SCOPE_DENIED')
    const rows=step.resourceIds.length?bindings(db,scope,post.id):[]
    if(!step.resourceIds.every(id=>rows.some(row=>row.id===id)))throw Error('SCOPE_DENIED')
    // 代码交付曾按原件展示整份差异。即便目录名称不变，也不能把另一物理根当作原开发、复核的同一授权。
    if(edition?.rootId&&(step.id===edition.developer||step.id===edition.reviewer)) {
      const root=rows.find(row=>row.id===step.resourceIds[0])?.index.candidate
      if(step.resourceIds.length!==1||root?.identity!==edition.rootId)throw Error('SCOPE_DENIED')
    }
    const rules=selectedStepRules(db,scope,step)
    const previous=plan.snapshot.rules?.filter(rule=>rule.key===step.key)??[]
    if(rules.length!==previous.length||rules.some(({id,choice,body,confirmed},index)=>{
      const saved=previous[index]
      return saved.id!==id||saved.choice!==choice||saved.body!==body||saved.confirmed!==confirmed
    }))throw Error('SCOPE_DENIED')
  }
}

/** 旧实现仅核当前任职就返回历版输入和差异。逐版追踪每条退回意见的来源，失权版连标题、时间和摘要一起隐藏。 */
export function visibleDeliveries(db:DatabaseSync,target:DeliveryTarget) {
  const editions:DeliveryEdition[]=[],issues=new Map<string,DeliveryIssue>()
  let lastIssue=0
  for(const entry of deliveryVersions(db,target)) {
    const {view}=entry
    // 意见号只在服务端按原件累计，不能因为页面隐藏一版就把新意见重编号到旧项。
    for(const item of view.returned??[])lastIssue=Math.max(lastIssue,item.number)
    try {
      const plan=planAt(db,entry.target,true)
      checkDeliveryAccess(db,target.scopeId,plan,entry)
      // 新版输入、测试和材料里可能已经引用上版原文。仅过滤意见卡仍会间接泄露，故同源检查失败时整版隐藏。
      if(view.issues.some(item=>{
        const prior=issues.get(item.id)
        return !prior||prior.number!==item.number||prior.body!==item.body
      }))continue
      for(const item of view.returned??[])issues.set(item.id,item)
      editions.push(view)
    } catch { /* 缺失原确认依据时只排除对应版本，不向页面暴露旧执行者和文件信息。 */ }
  }
  return {editions,lastIssue}
}

/** 只认与当前交付原件同号、按原任职完整可见的记录。用于运行和撤销时重查，不能仅依赖最初展示时的权限。 */
export function assertVisibleDelivery(db:DatabaseSync,edition:Edition) {
  if(!visibleDeliveries(db,edition.target).editions.some(row=>row.id===edition.view.id))
    throw Error('SCOPE_DENIED')
}

/** 未决意见跨版本仍按原编号处理。原来源失权时拒绝组装，既不能把隐藏的文字带入新题，也不能静默当作已完成。 */
export function outstandingIssues(db:DatabaseSync,prior?:Edition):DeliveryIssue[] {
  if(!prior)return []
  const issues=[...prior.view.issues.filter(issue=>!issue.resolvedAt),...prior.view.returned??[]]
  if(issues.length)assertVisibleDelivery(db,prior)
  return issues.map(({id,number,body})=>({id,number,body}))
}

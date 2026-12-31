import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {DeliveryDecision,DeliveryTarget,DeliveryView,NativeDeliveryCommand} from '../shared/nativeDelivery'
import {deliveryRoot} from './nativeDeliveryIntent'
import {deliveryPlan,visibleDeliveries} from './nativeDeliveryAccess'
import {blockedReview,reviewPassed} from './nativeDeliveryVerdict'
import {latestDelivery,saveDelivery,type Edition} from './nativeDeliveryRecords'
import {safeText} from './nativeReviewEvidence'
import {collectDelivery,deliveryResults,type Results} from './nativeDeliveryParts'
import {deliveryCurrent} from './nativeDeliverySource'
import {canUndo} from './nativeDeliveryUndo'
import {nativeChangeVerified} from './nativeQueueChanges'
import {atomic,fingerprint} from './queueRecords'

type Decision=Extract<NativeDeliveryCommand,{op:'collect'|'resolve'|'submit'|'return'|'accept'}>
type Snapshot=ReturnType<typeof deliverySnapshot>
const stale='原件或测试依据已变化。本版不能继续提交、验收或撤销，请核对原目录并重新确认分工。'

/** 有未决定的补充、进行中的回合或失联占用时禁止整版验收。本人须先处理这些未决事项，再核对实际成果。 */
function unfinished(db:DatabaseSync,{scopeId,taskId}:DeliveryTarget) {
  return !!db.prepare(`SELECT 1 FROM plan_events e WHERE e.scope=? AND e.taskId=? AND e.kind='recorded'
    AND NOT EXISTS (SELECT 1 FROM plan_events d WHERE d.scope=e.scope AND d.taskId=e.taskId
      AND d.draftId=e.draftId AND d.kind IN ('rejected','included'))
    UNION ALL SELECT 1 FROM queue_calls WHERE scope=? AND taskId=? AND state IN ('held','started') LIMIT 1`)
    .get(scopeId,taskId,scopeId,taskId)
}

/** 文件交付的结论须同时关联开发、测试、显式选定的复核和各步骤的实际终态。答复类成果只核对整版输入输出。 */
function proved(edition:Edition,results:Results) {
  const {view}=edition
  if(view.parts&&fingerprint(view.parts)!==results.stamp)return false
  if(!edition.rootId)return view.after===results.stamp&&view.attemptId===results.latest
  if(!view.approvedAt||!view.writtenAt||view.checks?.status!=='passed'||view.checks.exitCode!==0||
    !results.parts.some(row=>row.step===edition.developer&&row.attemptId===view.attemptId))return false
  // 不能凭客户端返回了任意一条答复就认定审核通过，必须是原收件人、原尝试、原文和本人批准的材料。
  if(!edition.reviewRequired)return true
  const review=view.review
  return !!review?.finishedAt&&!!review.materials&&review.decision==='approved'&&!review.filtered&&!review.failure&&
    reviewPassed(review.text)&&results.parts.some(row=>
      row.step===edition.reviewer&&row.attemptId===review.attemptId&&row.answer===review.text)
}

/** 在短事务之外核对写后文件，发现漂移即撤下旧的待验收资格。已签收或已退回的版本只保留当时的历史决定。 */
function fileValid(db:DatabaseSync,edition:Edition) {
  try {
    const root=deliveryRoot(db,edition)
    return db.isTransaction||deliveryCurrent(root,edition)
  } catch {return false}
}

/** 先组装真实执行依据，再计算当前可见操作。同一快照兼作用户核对以及写事务内的最终比对，事务内不访问磁盘。 */
export function deliverySnapshot(db:DatabaseSync,target:DeliveryTarget,session:string) {
  const {scopeId,taskId,version}=target
  const plan=deliveryPlan(db,target)
  const saved=latestDelivery(db,scopeId,taskId)
  const latest=saved?.edition
  const edition=latest?.target.version===version?latest:undefined
  const {editions,lastIssue}=visibleDeliveries(db,target)
  // 旧意见已经写进本版输入时，原授权撤销后不能从本版重读或消费上次展示的决定号。
  if(edition&&!editions.some(row=>row.id===edition.view.id))throw Error('SCOPE_DENIED')
  const available:DeliveryDecision[]=[]
  const busy=unfinished(db,target)
  const stage=edition?.view.stage
  let reason:string|undefined,results:Results|undefined,changed=false
  // 原件可能发生变化而目录绑定尚未刷新。只在已签收写入、当前无在途调用且版本仍可操作时永久撤下旧资格。
  if(edition?.rootId&&edition.view.writtenAt&&stage&&['reviewing','ready','pending','rejected'].includes(stage)) {
    if(!fileValid(db,edition)) {
      reason=stale
      if(!db.isTransaction&&!busy) {
        edition.view.stage='stale'
        edition.view.reason=stale
        // 历史投影按版本独立读取。此处原件已经过期，首个回包也要反映失效，不能保留上次的待验收标记。
        saved!.seal=saveDelivery(db,edition,saved!.seal)
        editions[editions.length-1]=edition.view
        changed=true
      }
    } else {
      if(canUndo(db,edition))available.push('prepareUndo')
      // 旧版可能在过滤后补核甚至提交。仅更正未决版的展示和操作，原封存及已作出的决定保持原样。
      reason=blockedReview(edition.view)
      if(reason){
        const current=editions.at(-1)!
        current.reason=reason
        if(stage!=='rejected')current.stage='unknown'
      }
    }
  }
  // 只有任务完整完成后才能整理或提交。缺少回执保持可回看原片段，不允许从已有的单步总结推断其余步骤。
  if(!reason&&(!edition||stage==='ready'||stage==='pending')) {
    if(busy)reason='请先处理本任务未决定的补充，或等待在途工作核实结束。'
    else {
      try {results=deliveryResults(db,target,plan)}
      catch {reason='有步骤的授权或原件已变化，请回到原任务核对。'}
      if(!reason&&!results)reason='等待本版所有步骤都收到实际完成回执和非空答复。'
    }
  }
  if(results) {
    if(!edition) {
      if(plan.steps.some(row=>row.skill==='代码开发'))reason='未取得本版真实的开发与测试证明。'
      else available.push('collect')
    } else if(!proved(edition,results))reason='本版回报、测试或独立复核未能对应同一实际尝试。'
    else if(stage==='ready') {
      // 原任务重新派发会继承未决意见。按稳定编号逐项核对，不能让一次提交动作替代任何一条核实。
      available.push(edition.view.issues.some(row=>!row.resolvedAt)?'resolve':'submit','return')
    } else if(stage==='pending')available.push('accept','return')
  }
  const current=editions.at(-1)
  if(current&&edition&&results&&!current.parts)current.parts=results.parts
  // 即使用户在旧页面点击，重开服务、换版或回执变化都使旧按钮失效。请求号仅用于去重，不能代表本版材料。
  const stamp=fingerprint([session,target,saved?.seal,results?.stamp,available,reason])
  const view:DeliveryView={...target,title:plan.title,editions,stamp,available,reason}
  return {view,saved,plan,results,changed,lastIssue}
}

/** 对应当前材料只允许执行已经展示的决定。票据核销另有单独入口，文件写入绝不包含在整版验收事务内。 */
export function requireDecision(command:Exclude<NativeDeliveryCommand,{op:'read'|'discardUndo'}>,snapshot:Snapshot) {
  const {view,saved}=snapshot
  const op=command.op==='undo'?'prepareUndo':command.op
  if(view.stamp!==command.stamp||!view.available.includes(op)||
    'edition' in command&&command.edition!==saved?.edition.view.id)throw Error('REVISION_CONFLICT')
}

/** 本人退回多条具体意见后跨版保持原编号。逐条核实仅更新该意见，任何新增要求都必须重新走原任务的改版流程。 */
function decide(db:DatabaseSync,command:Decision,snapshot:Snapshot,at:string) {
  const {saved,plan,results,view:{scopeId,taskId,version},lastIssue}=snapshot
  if(!results)throw Error('REVISION_CONFLICT')
  if(command.op==='collect')return collectDelivery(db,{scopeId,taskId,version},plan,results,saved?.edition)
  if(!saved)throw Error('REVISION_CONFLICT')
  const {edition}=saved,{view}=edition
  view.parts=results.parts
  if(command.op==='resolve') {
    const issue=view.issues.find(row=>row.id===command.issue&&!row.resolvedAt)
    if(!issue)throw Error('REVISION_CONFLICT')
    issue.resolvedAt=at
  } else if(command.op==='return') {
    if(new Set(command.reasons).size!==command.reasons.length)throw Error('DUPLICATE_ISSUE')
    // 即使上一轮意见已全部解决也不复用编号。历史版本及对应意见在退回后保持原样。
    for(const body of command.reasons)safeText(body)
    view.returned=command.reasons.map((body,index)=>({id:randomUUID(),number:lastIssue+index+1,body}))
    view.stage='returned'
    view.decidedAt=at
  } else if(command.op==='submit') {
    view.stage='pending'
    view.submittedAt=at
  } else {
    view.stage='accepted'
    view.decidedAt=at
  }
  return edition
}

/** 同一事务内核实最新尝试并封存本次决定。本人验收后才登记对应补充的验证，不能从其他步骤的启动推断接收。 */
export function commitDecision(db:DatabaseSync,command:Decision,session:string,origin:()=>boolean) {
  const {scopeId,taskId,version}=command,target={scopeId,taskId,version}
  return atomic(db,()=>{
    const snapshot=deliverySnapshot(db,target,session)
    requireDecision(command,snapshot)
    if(!origin())throw Error('SCOPE_DENIED')
    const at=new Date().toISOString(),edition=decide(db,command,snapshot,at)
    // 写入时再次绑定版本及决定前的封存号。即使同一页并发点了两个不同按钮也只能有一个生效。
    const prior=snapshot.saved?.seal
    const seal=saveDelivery(db,edition,command.op==='collect'?undefined:prior)
    db.prepare('INSERT INTO native_delivery_events VALUES(?,?,?,?,?,?,?)')
      .run(command.requestId,edition.view.id,command.op,fingerprint(command),at,prior??'',seal)
    if(command.op==='accept')nativeChangeVerified(db,{...target,receipt:edition.view.id})
  })
}

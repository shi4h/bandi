import type {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import type {Candidate} from '../shared/projectIndex'
import type {QueueSource} from './queueSource'
import {checkoutEntries,permittedPath,readCheckoutTextSync} from './checkoutFiles'
import {digest,gitScope,rules} from './checkoutGitScope'
import {checkedProject} from './nativeCheckout'
import {directory,scanDirectory} from './projectIndex'
import {latestDelivery,type Edition} from './nativeDeliveryRecords'
import {assertVisibleDelivery,deliveryPlan,outstandingIssues} from './nativeDeliveryAccess'
import {safeText} from './nativeReviewEvidence'
import {blockedReview} from './nativeDeliveryVerdict'

/** 旧入口从不补建新表，也不能凭一张同名任务卡取得真实回执。读投影不会启动 Git 或访问磁盘。 */
function enabled(db:DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='native_deliveries'").get()
}

/** 投递、运行详情和复核共用的原文守卫。写入提议前日志已存提示，因此即使还没有本版交付也须核对上版意见。 */
export function assertNativeDeliverySource(db:DatabaseSync,source:QueueSource) {
  if(!source.taskId||source.follow||!enabled(db))return
  const edition=latestDelivery(db,source.scope,source.taskId)?.edition
  if(!edition)return
  if(edition.target.version<source.version) {
    // 跨版的开发提示可能带入旧意见。无关的一般问答没有自动交接，仍按其自己的队列行核权。
    if(!source.paths.length||!edition.view.returned?.length&&!edition.view.issues.some(row=>!row.resolvedAt))return
    const plan=deliveryPlan(db,{scopeId:source.scope,taskId:source.taskId,version:source.version})
    if(plan.steps.some(step=>step.id===source.step&&step.skill==='代码开发'))outstandingIssues(db,edition)
    return
  }
  if(edition.target.version!==source.version)throw Error('SCOPE_DENIED')
  if(edition.developer===source.step||edition.reviewer===source.step)assertVisibleDelivery(db,edition)
  if(edition.reviewer===source.step)return edition.view
}

/** 只给用户重新拟定原任务分工时回看本版退回要求。调用方仍须核对项目访问权，禁止把历史意见自动加入其他任务。 */
export function nativeDeliveryFeedback(db:DatabaseSync,scopeId:string,taskId:string,version:number) {
  if(!enabled(db))return ''
  const latest=latestDelivery(db,scopeId,taskId)?.edition
  if(!latest||latest.target.version!==version||latest.view.stage!=='returned')return ''
  try {
    const feedback=outstandingIssues(db,latest).map(item=>'#'+item.number+' '+item.body).join('\n')
    safeText(feedback)
    return feedback
  } catch {return ''}
}

/** 只取本分工的最新签收状态。步骤完成只能进入待验收，历史版结论绝不覆盖新分工或自动触发执行。 */
export function nativeDeliveryStatus(db:DatabaseSync,scopeId:string,taskId:string,version:number) {
  if(!enabled(db))return
  try {
    const saved=latestDelivery(db,scopeId,taskId)?.edition
    if(!saved||saved.target.version!==version)return
    const {stage}=saved.view
    if(stage==='ready'||stage==='pending')return blockedReview(saved.view)?'stale' as const:'pending' as const
    if(stage==='returned'||stage==='accepted'||stage==='stale')return stage
    if(stage==='undone'||stage==='unknown')return 'stale' as const
  } catch {return 'stale' as const}
}

/** 只承认本层独立 Git。既有静态文件协议逐段拒绝链接、未授权工作树和对象替换，提交号与索引共同绑定。 */
export function deliveryGit(root:Candidate) {
  const current=gitScope({root:root.path,allowedRoots:[],allow:path=>permittedPath(root.path,path),
    verify:()=>{checkedProject(root.path,root.identity)}})
  if(!current?.head)throw Error('请先选择已有本地提交的独立 Git 仓库。')
  return {head:current.head,git:current.identity}
}

/** 核对除指定文件以外的本次可见清单。批准一份补丁只能解释该文件的变化，不能顺便认领其他修改。 */
export function deliveryInventory(root:Candidate,except:string) {
  checkedProject(root.path,root.identity)
  const pending=[''],stamps:unknown[]=[]
  let found=false,count=0
  for(let index=0;index<pending.length;index++) {
    const folder=pending[index],path=join(root.path,folder)
    const layer=checkoutEntries(root.path,folder)
    // 不读取排除项正文，仍记录排除数量、目录身份与差异规则，防止新增链接或子目录替换改变本次边界。
    count+=layer.entries.length+layer.skipped
    if(count>4096||pending.length>128)throw Error('SOURCE_LIMIT')
    stamps.push([folder,directory(path).identity,layer.skipped,rules(path,!folder)])
    for(const item of layer.entries) {
      if(item.kind==='folder')pending.push(item.path)
      else if(item.path===except&&item.kind==='file')found=true
      else stamps.push([item.path,item.kind,item.stamp])
    }
  }
  checkedProject(root.path,root.identity)
  if(!found)throw Error('SOURCE_CHANGED')
  return digest(JSON.stringify(stamps))
}

/** 重读原后态、同目录其余原件和开发时 Git 基线。一次审批后本人继续编辑、同名替换、变更分支均使证据失效。 */
export function deliveryCurrent(root:Candidate,edition:Edition) {
  try {
    if(root.identity!==edition.rootId||!edition.nextStamp||!edition.catalog)return false
    if(deliveryGit(root).git!==edition.git||deliveryInventory(root,edition.path)!==edition.inventory)return false
    // 目录档案只标识代码类文件的版本，目标还要核实物理印记和完整字节，避免改回相同字节仍被接受。
    if(scanDirectory(root).version!==edition.catalog)return false
    const actual=readCheckoutTextSync(root.path,edition.path)
    return actual.version===edition.nextStamp&&actual.text===edition.nextText&&digest(actual.text)===edition.view.after
  } catch {return false}
}

/** 允许原尝试继续，或用户在原队列明确发起一次新核对。核对失败和明确否决的语义不同，不能重投刷过否决。 */
export function checkPriorReview(db:DatabaseSync,edition:Edition) {
  const {target,reviewer,view:{review}}=edition
  if(review?.text||blockedReview(edition.view))throw Error('REVISION_CONFLICT')
  if(!review)return
  const row=db.prepare(`SELECT a.state,a.endedAt,a.startedAt,n.submitted_at,n.state AS logged,q.attemptId,
      n.started_at,n.ended_at,n.answer,n.engine,c.state AS meter
    FROM queue_attempts a JOIN queue_live q ON q.id=a.itemId
    JOIN native_run_log n ON n.attempt_id=a.id AND n.item_id=q.id AND n.scope_id=q.scope AND n.task_id=q.taskId
    JOIN queue_calls c ON c.attemptId=a.id AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane
    WHERE q.scope=? AND q.taskId=? AND q.step=? AND a.id=? AND n.step=q.step AND n.version=?`)
    .get(target.scopeId,target.taskId,reviewer!,review.attemptId,target.version)
  // 同一尝试完成握手时会再核对。绝不从“待核实”占用恢复旧许可。
  if(row?.attemptId===review.attemptId&&row.endedAt===null&&review.decision==='approved'&&
    (row.state==='claimed'||row.state==='running'))return
  // 0.2.0 的只读复核若有明确失败终态却未签收正文，旧逻辑永远要求从开发重来。
  // 必须同时有原尝试、投递、受理、终态和结清额度。任何已签收结论（包括否决）均不可通过本路径重审。
  if(edition.view.stage==='rejected'&&review.decision==='approved'&&review.materials&&
    row?.state==='failed'&&row.logged==='failed'&&row.engine==='Antigravity'&&row.meter==='ended'&&row.answer===''&&
    row.submitted_at&&row.started_at&&row.startedAt&&row.ended_at&&row.endedAt)return
  if(row?.state!=='notStarted'||row.logged!=='notStarted'||!row.endedAt||row.startedAt||row.submitted_at)
    throw Error('OUTCOME_UNKNOWN')
}

/** 队列按钮与提交前重查只读同一份复核封存。普通步骤、追问、未进入交接的尝试沿用队列规则。 */
export function canRetryReview(db:DatabaseSync,source:QueueSource) {
  if(!source.taskId||source.follow||source.engine!=='Antigravity'||!source.paths.length)return true
  try {
    if(!enabled(db))return true
    const edition=latestDelivery(db,source.scope,source.taskId)?.edition
    if(edition?.target.version===source.version&&edition.reviewer===source.step)checkPriorReview(db,edition)
    return true
  } catch {return false}
}

/** 追加来源验证只对原开发步骤及其同版直接下游有效。调用方仍须先按普通队列核实任职、目录授权及原版快照。 */
export function nativeDeliverySourceCurrent(db:DatabaseSync,source:QueueSource,root:Candidate):boolean {
  if(db.isTransaction||!source.taskId||!source.step||source.paths.length!==1||
    source.paths[0]!==root.path||!enabled(db))return false
  try {
    const edition=latestDelivery(db,source.scope,source.taskId)?.edition
    if(!edition||edition.target.version!==source.version)return false
    if(edition.view.stage==='rejected') {
      // 失败后的目录已包含经批准的原改动。仅允许同版同一步在无否决、已结清的只读复核上重新核对。
      if(source.follow||source.step!==edition.reviewer||source.engine!=='Antigravity'||!edition.reviewRequired||
        edition.view.checks?.status!=='passed'||edition.view.review?.decision!=='approved'||edition.view.review.text)return false
      checkPriorReview(db,edition)
    } else if(!['testing','reviewing','ready','pending'].includes(edition.view.stage))return false
    // 仅允许原队列中的同一行读取证明。即使另一任务位于同一目录，也不能借本次写入修复旧索引。
    const record=db.prepare(`SELECT 1 FROM queue_live q JOIN org_posts p ON p.scope=q.scope AND p.id=?
      WHERE q.scope=? AND q.taskId=? AND q.step=? AND p.active=1 AND p.permission=?
        AND json_extract(q.source,'$.stamp')=? AND json_extract(q.source,'$.postId')=?
        AND (q.step=? OR EXISTS(SELECT 1 FROM org_work_edges e WHERE e.scope=q.scope AND e.child=q.step AND e.parent=?))`)
      .get(source.postId,source.scope,source.taskId,source.step,source.permission,source.stamp,source.postId,edition.developer,edition.developer)
    return !!record&&deliveryCurrent(root,edition)
  } catch {return false}
}

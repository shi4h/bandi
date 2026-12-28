import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import type {ReviewTarget} from '../shared/review'
import type {PlanReview} from '../shared/planRules'
import {bindings} from './orgFolders'
import {fingerprint} from './queueRecords'
import {checkSource,stepSources} from './queueSource'
import type {ReviewBinding} from './reviewRecords'
import type {SnapshotInput} from './reviewSnapshot'

export type ReviewHost={db:DatabaseSync,home:string,git:string}

/** 用已确认的分工、两名不同的执行者和原始依赖建立本地归属，不读取任一人的历史、记忆和聊天正文。 */
export function reviewSource(db:DatabaseSync,target:ReviewTarget,files:boolean) {
  const {scopeId,taskId,version}=target
  const plan=db.prepare(`SELECT p.review,t.title,t.deliveryId,t.deliveryName FROM lead_tasks t
    JOIN plan_versions p USING(scope,taskId,version) WHERE t.scope=? AND t.taskId=? AND t.version=?
    AND t.version=(SELECT max(version) FROM plan_versions WHERE scope=t.scope AND taskId=t.taskId)`)
    .get(scopeId,taskId,version)
  if (!plan) throw Error('SCOPE_DENIED')
  // 只支持本轮已明确指定的两步分工。新步骤、追加参与者或扩大授权必须重新核对，不能自动扩张复核范围。
  const steps=stepSources(db,scopeId,taskId)
  const [dev,review]=steps
  const form=(JSON.parse(String(plan.review)) as PlanReview).snapshot.form
  if (steps.length!==2||!dev.step||!review.step||!form.steps[1].independent||
      dev.postId!==plan.deliveryId||dev.postId===review.postId) throw Error('SCOPE_DENIED')
  // 计划规则在派发时按 Bot 身份校验独立性，原表被替换或复核人失去必要任职时也不能走旧入口。
  const pair=db.prepare(`SELECT 1 FROM org_work_edges e
    JOIN org_posts a ON e.scope=a.scope AND a.id=? AND a.active=1
    JOIN org_posts b ON e.scope=b.scope AND b.id=? AND b.active=1
    WHERE e.scope=? AND e.parent=? AND e.child=? AND a.botId<>b.botId`)
    .get(dev.postId,review.postId,scopeId,dev.step,review.step)
  if (!pair) throw Error('SCOPE_DENIED')
  // 事务内与卡片只查当前权限。磁盘查询仅用于原项目交付页，避免跨项目总览扫描其他检出。
  for (const source of steps) checkSource(db,source,files)
  return {target,developer:dev.step,reviewer:review.step,developerPost:dev.postId,reviewerPost:review.postId,
    owner:String(plan.deliveryName),reviewerName:review.executor,taskTitle:String(plan.title),source:fingerprint(steps)}
}

/** 两个工作和负责人均按首次登记的方案核权。仅切换项目负责人不更换本任务的交付人或复核者。 */
export function authorizeReview(db:DatabaseSync,source:ReviewBinding,files=false) {
  const current=reviewSource(db,source.target,files)
  if (current.source!==source.source||source.developer!==current.developer||source.reviewer!==current.reviewer||
      current.developerPost!==source.developerPost||current.reviewerPost!==source.reviewerPost||
      source.owner!==current.owner||source.reviewerName!==current.reviewerName||source.taskTitle!==current.taskTitle)
    throw Error('SCOPE_DENIED')
}

/** 只允许本轮指定检出与复核步骤明确选择的两个资源相交。目录来自服务端登记，不使用界面的名称拼路径。 */
export function snapshotInput(host:ReviewHost,source:ReviewBinding,verify:()=>void):SnapshotInput {
  const {home,db,git}=host
  const {scopeId,taskId}=source.target
  const [dev,review]=stepSources(db,scopeId,taskId)
  if (source.kind!=='export'||review.paths.length!==2||dev.paths.length!==1) throw Error('SCOPE_DENIED')
  /** 项目可绑定更多资源，只从通过权限检查的原档案按完整检出位置识别这一份，拒绝同名副本。 */
  const rows=bindings(db,scopeId,source.reviewerPost)
  /** 返回已获准查看的根身份。复核人需要两仓授权，开发者不能据此取得服务端文件。 */
  function rootOf(name:string) {
    const root=join(home,name)
    const matched=rows.filter(row=>row.index.candidate.path===root)
    if (matched.length!==1||!review.paths.includes(root)||name==='前端'&&dev.paths[0]!==root)
      throw Error('SCOPE_DENIED')
    return {id:matched[0].id,root,identity:matched[0].index.candidate.identity}
  }
  return {home,git,verify,front:rootOf('前端'),service:rootOf('服务')}
}

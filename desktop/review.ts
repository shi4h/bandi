import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {localDecision,taskRecord} from './dispatch'
import {readDocument,type DocumentVersion} from './document'
import {feedbackStatus,type FeedbackItem} from './feedback'
import type {Address,Records} from './records'

export type ReviewStatus={
  accepted:boolean;canAccept:boolean;reason?:string;acceptedAt?:number;reviewId?:string
}
const decision=z.strictObject({
  version:z.int().positive(),deliveryId:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:z.uuid()
})
type Decision=z.infer<typeof decision>
type Plan=ReturnType<typeof taskRecord>

// 一项任务只有一份验收决定。两个窗口可分别登记受理回执，但不能替换版本、正文摘要或首次决定的时间。
export const reviewSchema=`
  CREATE TABLE document_acceptances(
    taskId TEXT PRIMARY KEY, reviewId TEXT NOT NULL UNIQUE, deliveryId TEXT NOT NULL,
    version INTEGER NOT NULL, digest TEXT NOT NULL, acceptedAt INTEGER NOT NULL,
    FOREIGN KEY(taskId,version) REFERENCES documents(taskId,version),
    FOREIGN KEY(deliveryId,version) REFERENCES documents(deliveryId,version));
  CREATE TABLE acceptance_requests(
    requestId TEXT PRIMARY KEY,reviewId TEXT NOT NULL REFERENCES document_acceptances(reviewId));
  CREATE TRIGGER record_acceptance_request BEFORE INSERT ON acceptance_requests BEGIN
    SELECT RAISE(ABORT,'REQUEST_CONFLICT') WHERE EXISTS(SELECT 1 FROM accepted_requests WHERE id=NEW.requestId);
    INSERT INTO accepted_requests VALUES(NEW.requestId);
  END;
  CREATE TRIGGER immutable_acceptance BEFORE UPDATE ON document_acceptances BEGIN
    SELECT RAISE(ABORT,'REVISION_CONFLICT');
  END;
`

/** 仅向窗口解释可操作的阻断原因，不泄露其他任务的版本、路径或正文。 */
function blocked(reason:string):ReviewStatus {
  return {accepted:false,canAccept:false,reason}
}

/** 逐条检查本版的人工决定。明确保留仅适用于非必需项，已解决项须有可在本版定位的实际回应。 */
function reviewed(item:FeedbackItem,doc:DocumentVersion) {
  if (item.needsReview || !item.decision || !item.decisionVersion) return false
  if (item.decision==='pending') return !item.required
  // 人工修改后，受影响的证据不能凭旧版的回应或决定直接过关。
  return !!item.reply?.trim() && !!item.paragraph && item.evidenceVersion===doc.version &&
    !!doc.paragraphs[item.paragraph-1]
}

/** 核对同队列的完成尝试与已冻结的出处。人工版沿用执行依据，不能要求人工改写后的正文等于模型候选。 */
function completed(records:Records,plan:Plan,doc:DocumentVersion) {
  if (plan.state!=='submitted'||plan.pending || !isDeepStrictEqual(doc.sources,JSON.parse(plan.sources))) return false
  const row=records.db.prepare(`SELECT result FROM task_runs
    WHERE queue=? AND id=? AND state='submitted'`).get(plan.queueId,doc.attemptId)
  return typeof row?.result==='string' && !!row.result.trim() && (doc.author==='user'||row.result===doc.body)
}

/** 在同一快照核对用户指定版本及当前任务状态。只有正式保存的最新成果有资格接受，查阅旧版不产生决定。 */
function status(records:Records,address:Address,confirmationId:string,plan:Plan,seen:{version:number;deliveryId?:string;digest?:string}):ReviewStatus {
  const doc=readDocument(records,address,confirmationId)
  if (!doc) return blocked('文档尚未完整保存。')
  if (doc.version!==seen.version || (seen.deliveryId!==undefined && seen.deliveryId!==doc.deliveryId) ||
      (seen.digest!==undefined && seen.digest!==doc.digest)) return blocked('请打开最新版本重新核对。')
  // 已验收的决定独立于导出结果，刷新时不能因导出取消或失败重新开放验收。
  const saved=records.db.prepare('SELECT reviewId,deliveryId,version,digest,acceptedAt FROM document_acceptances WHERE taskId=?')
    .get(plan.taskId)
  if (saved) {
    if (saved.deliveryId!==doc.deliveryId || saved.version!==doc.version || saved.digest!==doc.digest)
      return blocked('本任务已有其他验收决定。')
    return {accepted:true,canAccept:false,reviewId:String(saved.reviewId),acceptedAt:Number(saved.acceptedAt)}
  }
  // 队列未知、退回或意见未决时均不能验收。最后一条意见解决后仍须用户单独确认本版。
  if (!completed(records,plan,doc)) return blocked('任务结果或依据尚未核实。')
  const feedback=feedbackStatus(records,address,confirmationId,doc.version)
  if (feedback.returned) return blocked('此版已退回，请等待新版。')
  if (!feedback.items.every(item=>reviewed(item,doc))) return blocked('请先逐条核对意见及本版依据。')
  return {accepted:false,canAccept:true}
}

/** 当前权限下查询一版的验收状态，支持复用外层读事务。未发布或缺少依据时不把候选当作可验收正文。 */
export function reviewStatus(records:Records,address:Address,confirmationId:string,version:number):ReviewStatus {
  if (!Number.isSafeInteger(version)||version<1) throw Error('INVALID_REQUEST')
  const read=()=>{
    const plan=taskRecord(records,address,confirmationId)
    try {return status(records,address,confirmationId,plan,{version})}
    catch (error) {
      // 文档读取会再次核对摘要与引用。损坏时停用验收，权限异常仍须交由上层拒绝访问。
      if (error instanceof Error && error.message==='SOURCE_CHANGED') return blocked('正文或引用不完整，请重新核实。')
      throw error
    }
  }
  return records.db.isTransaction?read():localDecision(records,false,read)
}

/** 以全局请求登记核对重复意图，其他业务操作的编号不能充当验收回执。同意同一份成果可以共享首次决定。 */
function repeated(records:Records,taskId:string,input:Decision) {
  const row=records.db.prepare(`SELECT a.taskId,a.deliveryId,a.version,a.digest FROM accepted_requests r
    LEFT JOIN acceptance_requests q ON q.requestId=r.id
    LEFT JOIN document_acceptances a ON a.reviewId=q.reviewId WHERE r.id=?`).get(input.requestId)
  if (!row) return false
  if (row.taskId!==taskId || row.deliveryId!==input.deliveryId || row.version!==input.version ||
      row.digest!==input.digest) throw Error('REQUEST_CONFLICT')
  return true
}

/** 将用户明确确认的编号、版本和正文摘要一次写入。独立于派发、意见核对、文件导出和长期记忆授权。 */
export function acceptDocument(records:Records,address:Address,confirmationId:string,request:Decision):ReviewStatus {
  const parsed=decision.safeParse(request)
  if (!parsed.success) throw Error('INVALID_REQUEST')
  const input=parsed.data
  return localDecision(records,true,()=>{
    const plan=taskRecord(records,address,confirmationId)
    const duplicate=repeated(records,plan.taskId,input)
    const current=status(records,address,confirmationId,plan,input)
    if (!current.canAccept && !current.accepted) throw Error('REVISION_CONFLICT')
    if (duplicate) return current
    // 先取写锁再读版本。新编号只增加一行回执，不能让两个视图产生两次有效决定。
    const reviewId=current.reviewId??randomUUID()
    const acceptedAt=current.acceptedAt??Date.now()
    if (!current.accepted) records.db.prepare(`INSERT INTO document_acceptances
      (taskId,reviewId,deliveryId,version,digest,acceptedAt) VALUES(?,?,?,?,?,?)`)
      .run(plan.taskId,reviewId,input.deliveryId,input.version,input.digest,acceptedAt)
    // 最后登记回执，失败时连同决定和全局请求编号一起回滚。
    records.db.prepare('INSERT INTO acceptance_requests(requestId,reviewId) VALUES(?,?)').run(input.requestId,reviewId)
    return {accepted:true,canAccept:false,reviewId,acceptedAt}
  })
}

import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {reviewAuthorization,reviewMaterial,sendReview,type ProjectReviewHost} from './projectReview'
import {finish} from './queueFacts'
import {atomic} from './queueRecords'
import {applyStart} from './queueSchedule'
import {isIsolatedProject} from './queueState'
import {isReviewStore} from './records'
import {verifyEvidence} from './reviewEvidence'
import {reserveReview,type ReviewHold} from './reviewQueue'
import {replayReview,saveDecision,saveEdition,type Evidence} from './reviewRecords'
import {projectOpinion,projectReceipt} from './reviewSession'

const reply=z.union([projectOpinion,z.strictObject({
  attemptId:z.uuid(),status:z.enum(['authentication_required','denied','unknown'])
})])
type Answer=z.infer<typeof reply>
type Result={status:'reviewed'|'authentication_required'|'denied'|'unknown'|'rejected'}
type Pending={host:ProjectReviewHost,auth:ReturnType<typeof reviewAuthorization>,
  input:ReturnType<typeof reviewMaterial>['input'],hold:ReviewHold}

/** 只在本次双仓实测库受理原窗口的二版交接。先核原件和单次许可，再在短事务内按本次输入预留原复核步骤。 */
function reserve(host:ProjectReviewHost,raw:unknown):Pending {
  const {db}=host
  if (!isIsolatedProject(db)||!isReviewStore(db)) throw Error('SCOPE_DENIED')
  const auth=reviewAuthorization(host,raw),{seen}=auth
  const {input}=reviewMaterial(host,seen)
  // Git 核验时任职、原件或额度可能变化。写入前重查原任务，不从控制器接收队列号或指定人员。
  const hold=atomic(db,()=>{
    if (replayReview(db,seen)||!isDeepStrictEqual(reviewMaterial(host,seen).input,input)) throw Error('REVISION_CONFLICT')
    return reserveReview(db,seen.target)
  })
  return {host,auth,input,hold}
}

/** 失联、异号、撤权和不明结果都没有未启动证明，保留原名额不补发。已关闭的连接交由原服务重开核实。 */
function unresolved({host,hold}:Pending,status:'denied'|'unknown'):Result {
  const {db}=host
  try {
    atomic(db,()=>applyStart(db,hold.ticket,'unknown','handoff'))
    return {status}
  } catch {return {status:'unknown'}}
}

/** 完整收件仅推进到待逐条核对。原生调用、原版本和交接事件在同一事务内落账，失败时不得留下半份签收。 */
function settle(job:Pending,answer:Answer):Result {
  const {host,auth,input,hold}=job,{db}=host,{ticket}=hold,{seen}=auth
  if (answer.status==='denied'||answer.status==='unknown') return unresolved(job,answer.status)
  // 适配器关闭后和真正落账前重验一次，防止另一个窗口在收件间隙更换权限、撤掉原件或改写审批。
  if (!isDeepStrictEqual(reviewMaterial(host,seen,hold).input,input)) throw Error('REVISION_CONFLICT')
  return atomic(db,()=>{
    const {source,row,input:actual}=reviewMaterial(host,seen,hold)
    if (replayReview(db,seen)||!isDeepStrictEqual(actual,input)) throw Error('REVISION_CONFLICT')
    // 仅限 session/new 明确拒绝认证，适配器尚未发送 prompt。其他错误不允许据此退还预算。
    if (answer.status==='authentication_required') {
      applyStart(db,ticket,'notStarted','handoff')
      return {status:answer.status}
    }
    if (answer.status!=='candidate') throw Error('OUTCOME_UNKNOWN')
    // 有原生关联和实际意见才核实启动。否定意见仍算一次已结束的调用，不能签收、重试或代替本人解决。
    applyStart(db,ticket,'started','handoff')
    if (!answer.columns||!answer.empty) {
      finish(db,ticket,'failed','handoff')
      return {status:'rejected'}
    }
    const session=projectReceipt(input,answer,{sessionId:ticket.threadId,receiptId:randomUUID(),at:new Date().toISOString()})
    const next:Evidence={...row,stage:'reviewed',session,attemptId:ticket.id}
    // 与后续本人核对沿用同一个持久证据校验器。缺任一交接依据时整笔回滚，再按未知处理。
    finish(db,ticket,'done','handoff')
    saveEdition(db,source,next,row)
    saveDecision(db,seen,next,row)
    verifyEvidence(db,source,next)
    return {status:'reviewed'}
  })
}

/** W17 独立复核宿主入口。raw 仅是本人所见的 handoff 请求，真实输入由宿主重建，传输不持写锁、不自动重试。 */
export async function projectHandoff(host:ProjectReviewHost,raw:unknown):Promise<Result> {
  let job:Pending
  try {job=reserve(host,raw)} catch {return {status:'denied'}}
  try {
    const {auth,input,hold}=job,attemptId=hold.ticket.id
    // 只有本轮预留号可以消费本次许可。错投或附加字段一律保留待核实，不透出原始诊断和会话摘要。
    const parsed=reply.safeParse(await sendReview(host,auth,{attemptId,input},hold))
    if (!parsed.success||parsed.data.attemptId!==attemptId) return unresolved(job,'unknown')
    const {grant,seen}=auth
    if (host.authorization?.(seen.requestId)!==grant||grant.requestId!==seen.requestId||
        grant.stamp!==seen.stamp||grant.eligible()!==true||!grant.route.current()) return unresolved(job,'denied')
    return settle(job,parsed.data)
  } catch {return unresolved(job,'unknown')}
}

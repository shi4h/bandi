import type {DatabaseSync} from 'node:sqlite'
import {askCli} from './providers/cliSession'
import {reviewNativeProject} from './nativeReview'
import {safeText} from './nativeReviewEvidence'
import {deliveryAttempt,deliveryPreview,deliveryTarget,type DeliveryRun} from './nativeDeliveryIntent'
import {deliveryCurrent} from './nativeDeliverySource'
import {latestDelivery,saveDelivery,type Edition} from './nativeDeliveryRecords'
import {liveApproval} from './nativeDeliveryWrite'
import {blockedReview,filteredVerdict,privateFailure,reviewPassed} from './nativeDeliveryVerdict'

const now=()=>new Date().toISOString()
const retryHint='请在原队列核对失败记录。重试须重新授权，可能再次计费。'

/** 原许可只对当次请求有效。开始新决定前收好旧记录，同版补复核不覆盖第一次交接的失败依据。 */
function keepPriorReview(view:Edition['view']) {
  const prior=view.review
  if(!prior)return
  if(prior.text||blockedReview(view))throw Error('REVISION_CONFLICT')
  // 日志按尝试保留已核对材料。只复制必要字段，避免重复进入下一次交接提示或被当作本次结论。
  const {attemptId,reviewer,decision,at,finishedAt,filtered}=prior
  const failure=prior.failure??view.reason??'上次未取得可签收的复核结论。'
  view.previousReviews=[...view.previousReviews??[],{attemptId,reviewer,decision,at,finishedAt,failure,filtered}]
}

/** 回报缺失时区分客户端明确给出的停止原因和班底未能核准的结果，绝不把原生错误文本或部分正文转成交付。 */
function explainFailure(terminal:string,error:unknown) {
  if(terminal==='max_tokens')return '独立复核达到客户端输出上限，未取得完整结论。'
  if(terminal==='max_turn_requests')return '独立复核达到客户端请求上限，未取得完整结论。'
  if(terminal==='refusal')return '独立复核客户端拒绝完成本次请求。'
  if(terminal==='cancelled'||terminal==='interrupted')return '独立复核已中断，未取得完整结论。'
  // 出现路径或凭据时仅报告类别；不能为保留回执而把敏感原文写入任务或交付页。
  if(error instanceof Error&&error.message==='REVIEW_PRIVATE')return privateFailure
  return terminal==='end_turn'?'独立复核回合已结束，正文或同版材料未能核实。':'独立复核未返回可签收的完整结果。'
}

/** 复核专用的独立空目录材料交接。只允许经本人确认的文件、差异和检查摘要，不转交开发者聊天、历史或工具许可。 */
export async function reviewDelivery(db:DatabaseSync,input:DeliveryRun,send=askCli) {
  const {source,root,attemptId,run}=input
  const target=deliveryTarget(source)
  if(run.prompt!==deliveryPreview(db,input))throw Error('SOURCE_CHANGED')
  const saved=latestDelivery(db,target.scopeId,target.taskId)
  if(!saved||saved.edition.reviewer!==source.step)throw Error('REVISION_CONFLICT')
  const {edition}=saved,{view}=edition
  let seal=saved.seal,answer='',sent=false,terminal='',declined=false
  let oversized:ReturnType<typeof filteredVerdict>|undefined
  // 原始提示会在另一客户端收到。审批时展示最终发出的规则和材料正文，协议里不拼接任何不可见的上下文。
  const current=liveApproval(()=>{
    deliveryAttempt(db,input)
    if(!deliveryCurrent(root,edition))throw Error('SOURCE_CHANGED')
  })
  const review={...run,text:(value:string)=>{answer=value}}
  try {
    await reviewNativeProject(review,root,edition.path,async packet=>{
      if(!current()||packet.packet.excerpts.length||packet.packet.project)throw Error('SOURCE_CHANGED')
      const materials=packet.packet.rule+'\n'+packet.packet.question
      if(materials.length>48000)throw Error('复核材料过长，请缩小范围。')
      // 同一确认入口复用原任务的时间限制和一次性应答。不能用写文件、执行测试或分工批准替另一客户端授权。
      const result=await run.ask({title:'允许交给 Antigravity 独立复核？',options:['拒绝','允许一次'],
        detail:'仅发送下列文字，使用当前客户端登录和独立空目录。可能计费并保留记录，不允许任何工具。\n'+materials},current)
      const decision=!current()?'expired':result==='允许一次'?'approved':'refused'
      keepPriorReview(view)
      view.review={attemptId,reviewer:source.executor,decision,at:now()}
      if(decision!=='approved') {
        // 拒绝发生在真正投递前。保留已通过的开发和测试，原队列确证未投递后才允许本人手动重试。
        declined=true
        view.stage=deliveryCurrent(root,edition)?'reviewing':'stale'
        view.reason=(decision==='expired'?'复核许可过期':'已拒绝交接')+'，未发送。'+
          (view.stage==='stale'?'原件已变化，请重新确认分工。':'可在队列中重试原复核步骤，重新核对投递和材料。')
        seal=saveDelivery(db,edition,seal)
        throw Error('SCOPE_DENIED')
      }
      // 真实投递前留存收件材料。客户端握手后还需复核同一份 Git 差异及原任务的本次投递资格。
      // 只有独立新许可可以从上一次失败进入复核。屏幕上的“重试”本身不改变交付或启动客户端。
      view.stage='reviewing'
      view.reason=undefined
      view.review.materials=materials
      seal=saveDelivery(db,edition,seal)
      return send({...packet,submitted:()=>{packet.submitted?.();sent=true},
        ended:state=>{packet.ended?.(state);terminal=state},
        // 超长正文只就地分类。预览和中断都不能登记否决。
        onOversize:text=>{if(sent&&terminal==='end_turn')oversized=filteredVerdict(text)},
        beforeSend:async()=>!!await packet.beforeSend?.()&&current()})
    })
    deliveryAttempt(db,input)
    // 即便通道异常返回正文，也必须同时拿到本次投递和终态回调。断线时不能用部分输出构造肯定结论。
    if(!sent||!terminal)throw Error('OUTCOME_UNKNOWN')
    // 达到输出上限也可能已有首段 [PASS]，只有同号自然结束才允许核对完整答复。
    if(terminal!=='end_turn')throw Error('INCOMPLETE_REVIEW')
    if(!view.review||!deliveryCurrent(root,edition))throw Error('SOURCE_CHANGED')
    // 同号自然结束且原件核实后才分类。过滤失败时不把原文写入交付或运行日志。
    try {safeText(answer)} catch(error) {
      if(error instanceof Error&&error.message==='REVIEW_PRIVATE')view.review.filtered=filteredVerdict(answer)
      throw error
    }
    view.review.text=answer
    view.review.finishedAt=now()
    // 需要严格的独立结论和非空依据。拒绝或材料不足也保留原回执，不能把客户端正常退出当成复核通过。
    const passed=reviewPassed(answer)
    view.stage=passed?'ready':'rejected'
    if(!passed)view.reason='独立复核未通过或缺少明确依据，请核对原答复。'
    saveDelivery(db,edition,seal)
    run.text(answer)
    if(!passed)throw Error(view.reason)
  } catch(error) {
    if(declined||view.stage==='rejected')throw Error(view.reason)
    if(view.stage!=='reviewing')throw error
    // 未投题、已投题断线和原件变化分别保留。无从证明已结束时保留未知占用，不让队列自动发第二份。
    const unknown=sent&&(!terminal||error instanceof Error&&error.message==='OUTCOME_UNKNOWN')
    view.stage=unknown?'unknown':!deliveryCurrent(root,edition)?'stale':sent?'rejected':'reviewing'
    const failure=oversized?'独立复核答复超长，未签收正文。':explainFailure(terminal,error)
    if(sent&&terminal&&view.review?.attemptId===attemptId) {
      if(oversized&&view.stage==='rejected')view.review.filtered=oversized
      view.review.failure=failure
      view.review.finishedAt=now()
    }
    // 丢失终态只保留待核实，原件漂移必须回原分工。可补核时也要求重新确认额度、发送和交接。
    view.reason=unknown?'复核结果待核实，不会重新投递。':view.stage==='stale'?'复核原件已变化，请重新确认分工。':
      sent?blockedReview(view)??failure+retryHint:
      '未能核实复核交接条件，未投递。请检查原件和登录状态，重新核对。'
    saveDelivery(db,edition,seal)
    throw Error(unknown?'OUTCOME_UNKNOWN':view.reason)
  }
}

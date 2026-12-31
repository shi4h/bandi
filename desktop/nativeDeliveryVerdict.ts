import type {DeliveryEdition,DeliveryReview} from '../shared/nativeDelivery'

// 98bfbde 对被过滤的完整答复只留下这一种原因。仅精确识别旧记录，空答及截断另有原因。
export const privateFailure='独立复核答复含疑似路径或敏感字段，未签收正文。'

/** 与项目复核相同，只认开头独立的否决标签。仅在本次完整答复被过滤时使用。 */
export function filteredVerdict(answer:string) {
  return /^\[FAIL\](?:\s|$)/.test(answer.trim())?'denied':'other'
}

export function filteredReason(review:DeliveryReview) {
  if(review.filtered==='denied')return '独立复核已否决本版，敏感正文已过滤。请重新确认分工。'
  if(review.failure===privateFailure&&review.filtered!=='other')
    return '旧版复核正文已过滤，无法核实原结论。本版不能补核或验收，请重新确认分工。'
}

/** 旧版允许补核后把过滤记录转入同版历史。后一次许可和答复不能补足原结论。 */
export function blockedReview(view:DeliveryEdition) {
  for(const review of [view.review,...view.previousReviews??[]]) {
    const reason=review&&filteredReason(review)
    if(reason)return reason
  }
}

/** 收件和提交使用相同的结论规则。相互矛盾的结论、重复标签或仅确认收到补充，均不能作为独立复核依据。 */
export function reviewPassed(text?:string) {
  const [first,...lines]=(text??'').trim().split(/\r?\n/)
  if(first.trim()!=='[PASS]')return false
  // 只校验结论结构，不据关键词猜测语义。原文仍交给本人核对，签收码和孤立标点不能替代文字依据。
  const body=lines.join('\n').replace(/已接收补充-[0-9a-f]{16}/gi,'')
  return !/\[(?:PASS|FAIL|UNKNOWN)\]/i.test(body)&&/\p{L}/u.test(body)
}

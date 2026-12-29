/** 收件和提交使用相同的结论规则。相互矛盾的结论、重复标签或仅确认收到补充，均不能作为独立复核依据。 */
export function reviewPassed(text?:string) {
  const [first,...lines]=(text??'').trim().split(/\r?\n/)
  if(first.trim()!=='[PASS]')return false
  // 只校验结论结构，不据关键词猜测语义。原文仍交给本人核对，签收码和孤立标点不能替代文字依据。
  const body=lines.join('\n').replace(/已接收补充-[0-9a-f]{16}/gi,'')
  return !/\[(?:PASS|FAIL|UNKNOWN)\]/i.test(body)&&/\p{L}/u.test(body)
}

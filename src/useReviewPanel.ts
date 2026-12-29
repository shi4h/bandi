import {useCallback,useLayoutEffect,useRef,useState} from 'react'
import type {ReviewAction,ReviewCommand,ReviewDesk,ReviewIssue,ReviewTarget} from '../shared/review'
import type {} from '../shared/auth'

export type Decision={op:Exclude<ReviewAction,'return'|'resolve'>}|{op:'return',reason:string}|{op:'resolve',item:ReviewIssue['item']}|
  {op:'prepare',provideExample:true,compareColumns:true}|{op:'handoff',manualReview:true}
type Screen={desk?:ReviewDesk,error?:string,changed?:boolean,reading?:boolean,saving?:boolean}
const errors:Record<string,string>={
  SCOPE_DENIED:'当前任务或目录已无权查看，请返回原项目。',
  SOURCE_CHANGED:'本次差异或依据已变化，请重新核对，旧证据不能用于验收。',
  REVISION_CONFLICT:'分工或交付版本已变化，请重新核对原任务。',
  REQUEST_CONFLICT:'本次决定与原记录不一致，请先核对已保存的结果。',
  OUTCOME_UNKNOWN:'尚未核实本次结果，请重新核对记录，不要重复提交。',
  SOURCE_UNSUPPORTED:'当前文件或仓库无法用于此次复核，请检查交付范围。',
  SOURCE_LIMIT:'本次内容超过可复核范围，请先缩小交付范围。',
  OFFLINE:'暂时无法读取本机交付记录，请恢复连接后重新核对。'
}

/** 只采纳同次请求、同项目、同任务和原分工版的记录。提交失联不能据此断言决定已失败。 */
async function request(command:ReviewCommand):Promise<Screen> {
  const fallback=command.op==='read'?errors.OFFLINE:errors.OUTCOME_UNKNOWN
  try {
    const reply=await window.reviewDelivery?.(command)
    if (!reply||reply.requestId!==command.requestId) return {error:fallback}
    // 失权、冲突或返回目标不符时，不展示回包内可能附带的原文或另一份任务证据。
    if (reply.error) return {error:errors[reply.error]??fallback}
    const {scopeId,taskId,version}=command.target,actual=reply.desk?.target
    if (!actual||scopeId!==actual.scopeId||taskId!==actual.taskId||version!==actual.version) return {error:fallback}
    return {desk:reply.desk}
  } catch {return {error:fallback}}
}

/** 每次开窗单独核对本版。跨窗通知只能重读，不能把别处已更新的证据视为用户在此看过的内容。 */
export function useReviewPanel(target:ReviewTarget) {
  const [screen,show]=useState<Screen>({reading:true})
  const {scopeId,taskId,version}=target
  const count=useRef(0),saving=useRef(false),changed=useRef(false)
  const visible=useRef<ReviewDesk|undefined>(undefined),seen=useRef('')

  /** 同项目还有其他步骤，自动重读保留未变内容和滚动。只在本人重新核对后开放已变更的决定。 */
  const read=useCallback(async(automatic=false)=>{
    if (saving.current) {changed.current=true;return}
    const ticket=++count.current
    visible.current=undefined
    show(previous=>automatic&&previous.desk?{...previous,reading:true}:{reading:true})
    // 并发通知只展示最后一次响应。按完整分工目标读取，不复用旧任务的取证号。
    const reply=await request({op:'read',target:{scopeId,taskId,version},requestId:crypto.randomUUID()})
    if (ticket!==count.current) return
    const desk=reply.desk
    if (!automatic) seen.current=desk?.stamp??''
    // 自动刷新可显示新的状态，旧页上尚未确认的退回意见和按钮均不可直接沿用。
    const different=!!desk&&desk.stamp!==seen.current
    if (!different) visible.current=desk
    show({...reply,changed:different})
  },[scopeId,taskId,version])

  useLayoutEffect(()=>{
    const release=window.onActionChange?.(scope=>{if (scope===scopeId) void read(true)})
    void read()
    // 离开原任务时废弃未返回的读取和决定，已由服务记录的操作不会因关窗而撤销。
    return ()=>{count.current++;release?.()}
  },[read,scopeId])

  /** 单击仅处理本页允许的一个动作。返回是否收到明确记录，只有确认成功才可清掉本窗退回草稿。 */
  async function act(desk:ReviewDesk,decision:Decision) {
    if (saving.current||visible.current!==desk||!desk.available.includes(decision.op)) return
    const ticket=++count.current
    saving.current=true
    visible.current=undefined
    // 同步锁先于异步通信，避免连点跨过渲染时差。结果未回时不能用旧证据再作决定。
    show({desk,saving:true})
    const result=await request({...decision,target:desk.target,stamp:desk.stamp,requestId:crypto.randomUUID()})
    if (ticket!==count.current) return
    saving.current=false
    // 同一决定可能伴随多份通知。仅成功后合并核对一次，失败由用户明确重读，绝不重放决定。
    const verify=changed.current
    changed.current=false
    seen.current=result.desk?.stamp??''
    if (verify&&result.desk) {await read(true);return true}
    visible.current=result.desk
    show(result)
    return !!result.desk
  }
  return {screen,read,act}
}

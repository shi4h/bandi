import {useEffect,useRef,useState} from 'react'
import {CheckCircle2,ShieldCheck} from 'lucide-react'
import type {CodexStatus,LocalBridge} from '../shared/local'

type Request=NonNullable<LocalBridge['codex']>
type Props={request:Request;disabled:boolean;running:boolean;reviewExpiry?:number;closeReview:()=>void}

/** 只接受宿主确认的有效期限。无时间或已过期时不展示可用状态，用户可以主动再验。 */
function current(result:CodexStatus):CodexStatus {
  if(result.state!=='ready')return result
  if(!result.expiresAt||!Number.isSafeInteger(result.expiresAt))return {state:'blocked'}
  return result.expiresAt>Date.now()?result:{state:'idle'}
}

/** 每次只读取一次宿主状态。点击才调用验证，等待期间关掉重复入口，重载及定时刷新只查状态。 */
function useVerification(request:NonNullable<LocalBridge['documentCheck']>,running:boolean) {
  const [status,show]=useState<CodexStatus>()
  const start=useRef<(()=>void)|undefined>(undefined)
  useEffect(()=>{
    let active=true,timer:number|undefined
    /** 请求失败一律撤下可用状态，不回显后台异常原文，也不自动重试付费验证。 */
    async function read(op:'status'|'verify') {
      start.current=undefined
      if(op==='verify')show({state:'checking'})
      let next:CodexStatus
      try {
        // 未挂载独立宿主时不展示操作入口，不能因为前端有桥接方法就推断已配置接收者。
        const result=await request(op)
        if(!result){if(active)show(undefined);return}
        next=current(result)
      }
      catch {next={state:'blocked'}}
      // 切换引擎或离开工作空间后，不接受前一视图的回执，也不保留定时器。
      if(!active)return
      show(next)
      if(next.state==='idle'||next.state==='blocked') {
        start.current=()=>void read('verify')
        return
      }
      // 状态轮询串行执行。到期只重新取状态，资料问答仍由独立的发送前核对决定。
      const delay=next.expiresAt?Math.min(1000,Math.max(0,next.expiresAt-Date.now())):1000
      timer=window.setTimeout(()=>void read('status'),delay)
    }
    void read('status')
    return ()=>{active=false;start.current=undefined;window.clearTimeout(timer)}
  // 回答终态往往早于下一次轮询。切换在途状态立即重读，避免已完成的历史旁仍显示“正在回答”。
  },[request,running])
  return {status,start}
}

/** 文档使用另一组独立核验题。只有用户点击才发四题，成功后仍需核对资料和生成额度。 */
export function DocumentVerification({request,disabled}:{request:NonNullable<LocalBridge['documentCheck']>;disabled:boolean}) {
  const {status,start}=useVerification(request,false)
  if(!status)return null
  const verify=status.state==='idle'||status.state==='blocked'
  // 沿用工作台已有风险提示与状态组件，避免把问答已核验误作任务已批准。
  return <section className="codexVerification spread" aria-label="只读文档验证">
    {verify?<><p className="small">{status.state==='blocked'?'上次核验不可用。':''}文档生成单独向第三方中转发送 4 道虚构验证题，可能计费。HTTP 明文可能暴露密钥和内容。</p>
      <button className="btn row" disabled={disabled} onClick={()=>start.current?.()}><ShieldCheck/>验证文档生成</button></>:
      <span className="small">{status.state==='ready'?'文档生成已验证，仍需逐次确认。':status.state==='checking'?'正在核验文档生成，尚未发送原件。':'正在等待文档回执。'}</span>}
  </section>
}

/** 在输入框旁说明验证范围、代价与状态。权限丢失或批次改变时撤下旧核对，保留原文供重新检查。 */
export function CodexVerification({request,disabled,running,reviewExpiry,closeReview}:Props) {
  const {status,start}=useVerification(request,running)
  const state=status?.state,expiresAt=status?.expiresAt
  const available=state==='ready'&&expiresAt!==undefined
  const canVerify=state==='idle'||state==='blocked'
  useEffect(()=>{
    // 仅核对已有批次。新题受理后转为忙碌，不能抹去该次本地受理反馈。
    if(reviewExpiry&&(canVerify||available&&reviewExpiry!==expiresAt))closeReview()
  },[reviewExpiry,canVerify,available,expiresAt,closeReview])
  return <section className="codexVerification spread" aria-label="第三方 Codex 验证">
    <div className="flex" aria-live="polite">
      {available&&<div className="row verified"><CheckCircle2/><b>第三方 Codex 已验证</b>
        <small>有效至 {new Date(expiresAt).toLocaleTimeString()}，不自动续期。仅限虚构问题和虚构资料。</small></div>}
      {state==='checking'&&<p>正在验证第三方 Codex，可继续编辑虚构问题。验证不会发送草稿。</p>}
      {state==='busy'&&<p>{running?'第三方 Codex 正在回答。请等待本次回执。':'正在核对第三方 Codex 状态…'}</p>}
      {!state&&<p>正在读取第三方 Codex 验证状态…</p>}
      {state==='blocked'&&<p className="warm">第三方 Codex 验证不可用，请核对本机配置。</p>}
      {canVerify&&<p id="codex-risk" className="small">验证会向本机已选第三方中转发送 4 道虚构题，可能计费，不自动续期。
        <span className="warm">HTTP 明文可能泄露密钥和内容。</span>仅限虚构问题和虚构资料。</p>}
    </div>
    {canVerify&&<button type="button" className="btn" disabled={disabled} aria-describedby="codex-risk"
      onClick={()=>{
        // 从缺证预览直接验证时，旧面板仍会写着“仅可本地预览”。撤掉旧快照，保稿并要求本人重新核对。
        if(!start.current)return
        closeReview()
        start.current()
      }}><ShieldCheck/>验证第三方 Codex</button>}
  </section>
}

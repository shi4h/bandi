import {useLayoutEffect,useRef} from 'react'
import {CheckCircle2,FileText,ShieldAlert,X} from 'lucide-react'
import type {Review} from '../desktop/question'
import type {Snapshot} from '../shared/local'

type Props={review:Review;data:Snapshot;close:()=>void;delivery?:Review['delivery'];disabled:boolean;send:()=>void}

/** 用同一修订的已保存正文、授权选区及服务检查构造核对页，避免编辑器新稿被误认成本次消息。 */
export function ReviewPanel({review,data,close,delivery,disabled,send}:Props) {
  const region=useRef<HTMLElement>(null)
  // 从长历史切到核对时先展示开头的范围与接收方，不能把原滚动位置带到确认按钮。
  useLayoutEffect(()=>{
    const feed=region.current?.parentElement
    if (feed) feed.scrollTop=0
  },[review])
  if (review.scopeId!==data.scopeId || review.chatId!==data.chatId || review.revision!==data.revision) return null
  const chars=review.materials.reduce((n,item)=>n+item.characters,0)
  return <section ref={region} className="review" aria-label="发送前核对">
    <div className="spread">
      <h2>发送前核对</h2>
      <button className="center" onClick={close} aria-label="关闭核对"><X/></button>
    </div>
    <div className="reviewBox">
      <div className="spread">
        <b>{data.scope} · {data.bot} · {review.engine}</b>
        <span className="pill a">未发送</span>
      </div>
      {delivery&&<div className="delivery">
        <div><b>接收方</b>　{delivery.recipient}</div>
        <div>模型 {delivery.model} · 客户端 {delivery.version}</div>
        <p className="warm">{delivery.notice}</p>
      </div>}
      {/* 核对只读当前快照。长内容保留原换行和空格，不将正文夹带进确认请求。 */}
      <div className="questionBody" role="group" aria-label="本次消息"><b>本次消息</b><p>{data.draft.body}</p></div>
      <p className="explain">问题 {review.questionSize} 字 · 资料 {chars} 字 · {delivery?.cli?'OnCue 仅传入本题与选区':'不含历史消息和记忆'}</p>
      {review.materials.map(item=><div className="pair" key={item.id}>
        <FileText/><small>#{item.first}{item.last!==item.first?'–'+item.last:''}</small><span className="flex">{item.name} · {item.location}</span>
        <small>{item.characters} 字</small>
      </div>)}
      {delivery?.cli?<small>请核对客户端的服务商与传输设置。使用 HTTP 明文中转时，密钥与内容可能暴露。</small>:
        <small>按正文统计，模型用量未知。{delivery?'仅发规则、问题和所选片段，禁止写入和执行命令。':'仅可本地预览。'}未验证系统级目录与网络隔离。</small>}
    </div>
    <h3 className="row"><ShieldAlert/>{delivery?.cli?'本机调用方式':'问答权限核对'}</h3>
    {review.checks.map(check=><div className="pair" key={check.id}>
      <b>{check.label}</b>{check.passed&&<CheckCircle2/>}<span className="mute">{check.reason}</span>
    </div>)}
    {delivery&&<div className="spread confirmSend">
      <small>本次核对有效至 {new Date(delivery.expiresAt).toLocaleTimeString()}</small>
      <button className="btn primary" disabled={disabled} onClick={send}>确认发送</button>
    </div>}
  </section>
}

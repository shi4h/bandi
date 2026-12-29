import {useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import type {HistoryItem} from '../desktop/history'
import {MessageBody} from './MessageBody'
import type {TaskStatus} from '../shared/local'
import {DocumentVerification} from './CodexVerification'
import {TaskPanel} from './TaskPanel'
import {MemoryPanel} from './MemoryPanel'
import {DecisionPanel} from './DecisionPanel'
import {FileText,X} from 'lucide-react'
import type {Preview} from '../desktop/sources'
import {nativeDocumentReady,nativeDocumentSource,type useWorkspace} from './useWorkspace'
import './personalUsage.css'

type Workspace=ReturnType<typeof useWorkspace>
const states={running:'回答中',unknown:'待核实',completed:window.bandi.tools?'已回答':'已完成',failed:'失败',stopped:'已停止'}

/** 用量只取对应临时线程或 ACP 本回合的整数总量。这里只显示本机收到这些回执的用时，不推算供应商费用。 */
function QuestionUsage({item}:{item:HistoryItem}) {
  const data=item.usage
  if(!data)return null
  const time=(value:number|null)=>value===null?'未取得':value.toLocaleString('zh-CN')+' 毫秒'
  const unit=item.engine==='Codex'?'Codex 本次临时线程的累计总量':'ACP 本回合终态总量'
  // 用量和项目读取明细分开，避免把无项目的个人问答误标为访问过目录。
  return <details className="personalUsage small" aria-label="本题用量与响应">
    <summary>{data.tokens===null?'用量未知':data.tokens.toLocaleString('zh-CN')+' Token'} · 首次可见文字 {time(data.firstMs)}</summary>
    <p>自本机领取后　投递 {time(data.submittedMs)} · 启动 {time(data.startedMs)} · 终态 {time(data.endedMs)}</p>
    {data.firstFromFinal&&<p>首段取自终稿，未收到更早的文字片段。</p>}
    <p>本题结构化输入 {data.packetBytes.toLocaleString('zh-CN')} 字节。用量按{unit}记录，费用未知。</p>
    <p>重开仅回看班底的本地记录。再次提问将使用新的临时会话，停止跟踪无法确认远端是否停止。</p>
  </details>
}

/** 本轮可见问答只供本人选取文字。资料页和主会话共用草稿，自动填入会使撤权后的原答被误当成新任务正文。 */
function Excerpt({item,close}:{item:HistoryItem;close:()=>void}) {
  const text=useRef<HTMLTextAreaElement>(null)
  return <DecisionPanel title="摘取本轮原文" busy={false} close={close}>
    <div className="choices">
      <p className="explain">可只选取需要的文字，按 Ctrl+C 复制，再粘贴到本次问题中。粘贴的文字会随新草稿保存。</p>
      <fieldset>
        <label>本轮提问和回答<textarea readOnly rows={6} ref={text} value={'提问\n'+item.question+'\n\n回答\n'+item.text}/></label>
      </fieldset>
      <p className="small">原件和操作许可不会随文字复制。发送前请核对接收方和完整问题。主会话中可在支持追问的答复下点“接着问”。</p>
    </div>
    <div className="footer row">
      <button className="link" onClick={()=>text.current?.select()}>选中全部原文</button>
      <span className="flex"/>
      <button className="btn" onClick={close}>返回对话记录</button>
    </div>
  </DecisionPanel>
}

/** 展示 workspace 当前聊天的原始回执和出处。avatar 用于助手头像，原生客户端与旧工作台按桥能力分别提供操作。 */
export function History({workspace:w,avatar}:{workspace:Workspace;avatar:ReactNode}) {
  const {items,before}=w.history
  const last=items.at(-1)
  // 旧验证入口只显示一处独立核验。本机工作台逐条查实际问答来源，不以最新一条带引用的答复代替授权。
  const cited=[...items].reverse().find(item=>item.state==='completed'&&item.sources.length&&item.engine==='Codex')
  const region=useRef<HTMLElement>(null)
  const follow=useRef(true)
  const anchor=useRef<{node:Element;top:number}|undefined>(undefined)
  const modal=useRef<HTMLDialogElement>(null)
  const [file,setFile]=useState<Preview>()
  const [task,setTask]=useState<{item:HistoryItem;initial:TaskStatus}>()
  const [memory,setMemory]=useState<HistoryItem>()
  const [excerpt,setExcerpt]=useState<string>()
  const disabled=w.busy||!!w.error
  // 初次打开定位最新回答，向前翻页时用原首条定位，避免跳回末尾。
  useLayoutEffect(()=>{
    const feed=region.current?.parentElement
    if (!feed) return
    follow.current=true
    feed.scrollTop=feed.scrollHeight
    anchor.current=undefined
    // 读者上翻后不再抢回滚动位置，回到末尾才跟随新的回答片段。
    const track=()=>{follow.current=feed.scrollHeight-feed.scrollTop-feed.clientHeight<36}
    feed.addEventListener('scroll',track)
    return ()=>feed.removeEventListener('scroll',track)
  },[last?.attemptId])
  useLayoutEffect(()=>{
    const feed=region.current?.parentElement
    if (feed && follow.current) feed.scrollTop=feed.scrollHeight
  },[last?.seq,last?.state])
  useLayoutEffect(()=>{
    const previous=anchor.current,feed=region.current?.parentElement
    if (previous&&feed&&previous.node.isConnected)
      feed.scrollTop+=previous.node.getBoundingClientRect().top-previous.top
    anchor.current=undefined
  },[items[0]?.attemptId])

  /** 翻页前记录原首条的实际位置，上一页长短不一时仍保留阅读位置。 */
  function earlier() {
    const first=region.current?.querySelector('article')
    if (!before||!first) return
    anchor.current={node:first,top:first.getBoundingClientRect().top}
    void w.readHistory({op:'chat.history',before})
  }
  useLayoutEffect(()=>{
    if (file&&!w.error) modal.current?.showModal()
    else modal.current?.close()
  },[file,w.error])

  // 断线时撤下旧版本的决定，用户重连后需主动打开。
  useLayoutEffect(()=>{
    if (w.error) {setTask(undefined);setMemory(undefined)}
    setExcerpt(undefined)
  },[w.error,last?.attemptId])

  /** 只查看本条定稿所对应的草案或已受理任务。重开只查询状态，不能重新确认或启动。 */
  async function openTask(item:HistoryItem) {
    try {
      const result=await w.card({op:'task.status',attemptId:item.attemptId})
      if (result.status) setTask({item,initial:result.status})
    } catch (cause) {w.setReason(cause instanceof Error?cause.message:'无法查看草案')}
  }

  /** 每次回查都要重新选原件，取消、失联或换聊天时不保留上次片段。 */
  async function inspect(attemptId:string,index:number) {
    setFile(await w.readHistory({op:'chat.source',attemptId,index}))
  }
  return <section ref={region} aria-label="对话记录" className="history">
    {before&&<div className="center"><button className="link" disabled={disabled}
      onClick={earlier}>加载更早记录</button></div>}
    {items.map(item=><article key={item.attemptId}>
      <div className={'row userRow'+(window.bandi.tools?' outgoing':'')}>
        <span className="userBadge">我</span>
        <div className="flex">
          {!window.bandi.tools&&<div className="msgAuthor"><b>你</b></div>}
          <div className="user">{item.question}</div>
        </div>
      </div>
      <div className="row agent">{avatar}<div className="flex">
        <div className="row agentMeta">{w.mainChat?<b>{item.engine}</b>:<><b>{w.data?.bot}</b><span className="small">{item.engine}</span></>}
          {item.requestedModel&&<span className="small">指定模型 · {item.requestedModel}</span>}
          <span className={'pill'+(item.state==='completed'?'':' a')}>
            {states[item.state==='running'&&w.error?'unknown':item.state]}</span></div>
        {item.projectFiles?.length&&<details className="projectFiles small">
          <summary>{window.bandi.nativeWindowControls?'OnCue':'班底'} 已读取 {item.projectFiles.length} 个文件</summary>
          {item.projectFiles.map(path=><div key={path}>{path}</div>)}
        </details>}
        {/* 原生客户端支持代码和表格。旧工作台仍逐字核对答复，避免 Markdown 改写原文。 */}
        {item.text&&(window.bandi.tools?<MessageBody text={item.text}/>:<p className="msg">{item.text}</p>)}
        {item.state!=='running'&&item.usage&&<QuestionUsage item={item}/>}
        {(window.bandi.tools||window.bandi.codex)&&item.state==='running'&&!w.error&&<div className="row decisions">
          <button className="btn" disabled={disabled}
            onClick={()=>void w.readHistory({op:'chat.stopTracking',attemptId:item.attemptId})}>停止跟踪</button>
          <small>{window.bandi.tools?'停止本地接收后，客户端仍可能继续处理并产生费用。':'停止后结果待核实，第三方可能继续处理和计费。'}</small>
        </div>}
        {item.reason&&<p className="warm">{item.reason}</p>}
        {!item.reason&&(item.state==='unknown'||(item.state==='running'&&w.error))&&
          <p className="warm">结果待核实，未重新执行。</p>}
        {/* 只按原题的本地受理和已落库增量解释未知状态。客户端续接缺证时不展示可执行的恢复动作。 */}
        {item.state==='unknown'&&item.pendingReceipt&&!w.error&&<details className="projectFiles small">
          <summary>查看本机回执</summary>
          <p>已受理 1 次 · 本机领取 {item.pendingReceipt.claimed?1:0} 次 · 已保存 {item.pendingReceipt.deltas} 段回报</p>
          <p>远端结果和费用未知。原会话续接未验证，重开只查本机记录。</p>
        </details>}
        {!!item.sources.length&&<div className="citations">{item.sources.map((source,index)=><button className="citation link row" key={index}
          title={'选择原件核对出处 · '+source.version.slice(0,10)} disabled={disabled}
          onClick={()=>inspect(item.attemptId,index)}><FileText/>{source.name} · {source.location}</button>)}</div>}
        {item.state==='completed'&&<div className="row decisions">
          <button className="btn" disabled={disabled} onClick={()=>openTask(item)}>转为任务</button>
          <button className="link" disabled={disabled} onClick={()=>setMemory(item)}>提议记忆</button>
          {/* 只取仍可见的最新定稿，绝不将历史摘要、项目文件或旧版记忆自动拼进草稿。 */}
          {item===last&&item.usage&&w.data?.isolation==='personal'&&!w.data.project&&
            <button className="link" disabled={disabled} onClick={()=>setExcerpt(item.attemptId)}>摘取本轮原文</button>}
          {/* 只提示原答复的成文路径，不在翻页或点击转任务时启动模型。非本机答复沿用原来的本地草案。 */}
          {nativeDocumentSource(item,w.data)&&<small className="small">{nativeDocumentReady(w.tools,w.data)?
            '转为任务后，可核对引用并用本机 Codex 生成文档。':'可查看文档或保存草案。生成需选用本机 Codex。'}</small>}
        </div>}
        {!window.bandi.tools&&item===cited&&window.bandi.documentCheck&&<DocumentVerification request={window.bandi.documentCheck} disabled={disabled}/>}
      </div></div>
    </article>)}
    {task&&!w.error&&<TaskPanel workspace={w} {...task} close={()=>setTask(undefined)}/>}
    {memory&&!w.error&&<MemoryPanel workspace={w} item={memory} close={()=>setMemory(undefined)}/>}
    {last&&last.attemptId===excerpt&&last.state==='completed'&&last.usage&&!w.error&&w.data?.isolation==='personal'&&
      !w.data.project&&<Excerpt item={last} close={()=>setExcerpt(undefined)}/>}
    <dialog className="picker" aria-label="历史出处" ref={modal} onClose={()=>setFile(undefined)}>
      <div className="spread"><h2>历史出处</h2><button aria-label="关闭出处" onClick={()=>modal.current?.close()}><X/></button></div>
      {file&&!w.error&&<div className="source"><b>{file.name}</b>
        {file.error?<p className="warm">{file.error}</p>:file.parts.map(part=><div key={part.location}>
          <span className="small">{part.location} · {file.version.slice(0,10)}</span><p className="msg">{part.text}</p>
        </div>)}</div>}
    </dialog>
  </section>
}

import {useEffect,useRef,useState} from 'react'
import type {QueueGroup,QueueRow,ReadingCommand,ReadingResult} from '../shared/queue'
import {usePermitDeadline} from './usePermitDeadline'

type Props={scopeId?:string;row:QueueRow;group:QueueGroup;disabled:boolean;back:()=>void}
type Decision=ReadingCommand['decision']

/** 只回显当前条目确认版的原文字和本人决定。切换条目、容量不足或失权后卸下旧预览，不能把其他回报当作本题。 */
export function QueueReading(props:Props) {
  const {row,group,back}=props
  return <>
    <div className="spread"><h3>只读核对</h3><button className="link" onClick={back}>返回队列</button></div>
    <small>{group.scope} · {group.goal}{group.taskId&&' · v'+group.version}</small>
    <div className="queueTarget">
      <b>{row.title}</b>
      <p>{row.executor} · Codex · 本机已选第三方中转</p>
      <p>仅发送{row.reading==='receipt'?'本次补充和签收要求':group.taskId?'本步输入':'本题文字'}，不带目录、资料或历史。禁止工具与本机操作。</p>
    </div>
    {row.reading?<ReadingDecision {...props}/>:<p role="status">{row.status}　{row.reason}</p>}
  </>
}

/** 使用原队列桥请求本条目。按 group 区分名额及任务计次，无完整回执时不重投，也不重新发起验证。 */
function ReadingDecision({scopeId,row,group,disabled}:Props) {
  const [result,setResult]=useState<ReadingResult|{state:'expired'}>()
  const [locked,setLocked]=useState(false)
  const [fiction,agree]=useState(false)
  const active=useRef('')
  const {itemId,token}=row
  const deadline=result?.state==='ready'?result.expiresAt??0:undefined
  // 原先只在检查中轮询，静置超时后仍能点击旧票。仅清原题待确认状态，不影响已主动提交的在途请求。
  const currentPermit=usePermitDeadline(locked?undefined:deadline,at=>{
    if(!Object.is(at,deadline)||active.current)return
    expire()
  })

  /** 撤下已过期的一次发送和原勾选。随后只读一次原条目状态，释放原宿主的失效资格，不启动新四题。 */
  function expire() {
    setResult({state:'expired'})
    agree(false)
    void request({action:'status'},true)
  }

  /** 每次只发送用户当下明确选择的决定，服务端按临时编号核对。迟到的应答不能覆盖切换后的界面。 */
  async function request(decision:Decision,expiryCheck=false) {
    if (active.current) return
    // 休眠恢复时按钮事件可能先于计时器。点击也要凭本次票检查，绝不把超时的命令交给服务试投。
    if(decision.action==='send'&&(result?.state!=='ready'||decision.ticket!==result.ticket||!currentPermit())){
      expire()
      return
    }
    const requestId=active.current=crypto.randomUUID()
    const command={kind:'reading' as const,itemId,scopeId,token,decision}
    setLocked(true)
    try {
      const response=await window.organization?.({op:'queue',requestId,command})
      if (active.current!==requestId) return
      const value=response?.queue?.reading
      if (response?.requestId!==requestId||response.error||!value) throw Error('OUTCOME_UNKNOWN')
      // 只读失效核对不能让原许可复活。若对端已有另一笔在途或完成，按真实结果显示。
      if(!expiryCheck||value.state==='busy'||value.state==='done'||value.state==='unknown')setResult(value)
    } catch {
      // 缺失回执时保留队列的实际状态。本人可重新查看原条目，不把传输异常解释为从未受理。
      if (active.current===requestId) setResult({state:'unknown'})
    } finally {
      if (active.current===requestId) {
        active.current=''
        setLocked(false)
      }
    }
  }
  useEffect(()=>{
    void request({action:'status'})
    return ()=>{active.current=''}
  },[itemId,token,scopeId])
  useEffect(()=>{
    if (locked||result?.state!=='checking') return
    const query=setTimeout(()=>void request({action:'status'}),450)
    return ()=>clearTimeout(query)
  },[locked,result])
  const busy=disabled||locked
  // 普通问题仅占用本机名额。不能套用步骤计次与任务验收提示，也不能把本地登记写成已发送。
  const receipt=row.reading==='receipt'
  const subject=receipt?'签收':group.taskId?'本步':'本题'
  if (!result) return <p>正在核对原文…</p>
  return <>
    {'question' in result&&<>
      <h4>{subject}输入</h4>
      <p className="excerpt" data-reading-input="">{result.question}</p>
    </>}
    {result.state==='done'?<>
      <h4>{subject}答复</h4>
      <p className="excerpt" data-reading-answer="">{result.text}</p>
      <p className="explain">已收到文字答复，未执行本机操作，{group.taskId?'成果仍待本人核对。':'未创建任务。'}</p>
      {/* 本地核对单独决定。只有原版明确签收且本版全文与逐行验收条件一致时，服务才会提供核对号。 */}
      {result.lines&&<div className="source">
        <p>按本版验收条件逐行比对 {result.lines.count} 行原文。仅查文字，不验证程序行为或开发交付。</p>
        {result.lines.passed?<b>已验证（仅规则原文）</b>:result.lines.ticket&&
          <button className="btn" disabled={busy} onClick={()=>request({action:'checkLines',ticket:result.lines!.ticket!})}>
            本地核对并保存逐行结果</button>}
      </div>}
    </>:<>
      <p className="warm">外发可能计费。HTTP 明文传输可能暴露密钥和内容。</p>
      {result.state==='idle'&&<>
        <label><input type="checkbox" disabled={busy} checked={fiction}
          onChange={event=>agree(event.target.checked)}/>已核对，输入全为虚构，仅需文字答复</label>
        <p>先向同一中转发送 4 道验证题，不发送{subject}输入，不扣任务额度。</p>
        <button className="btn" disabled={busy||!fiction}
          onClick={()=>request({action:'verify',fiction:true,intent:result.intent})}>仅验证{subject} 4 题</button>
      </>}
      {result.state==='checking'&&<p role="status">正在单独验证{subject}，尚未发送本题。</p>}
      {result.state==='ready'&&<>
        <p>核验至 {new Date(result.expiresAt).toLocaleTimeString('zh-CN')}。{receipt?
          '签收占本任务 1 次额度，不启动原步骤，不确认新版。':group.taskId?
          '本题占 1 次额度，收到文字答复即结束此步。':'本题占 1 个并发名额，不扣任务额度，不建任务。'}</p>
        <button className="btn primary" disabled={busy}
          onClick={()=>request({action:'send',ticket:result.ticket,textOnly:true})}>只发送{subject}一次</button>
      </>}
      {(result.state==='ready'||result.state==='checking')&&
        <button className="link" disabled={busy} onClick={()=>request({action:'cancel',intent:result.intent})}>取消本次核验</button>}
      {result.state==='busy'&&<p role="status">已预留，请在原条目核对进度。</p>}
      {result.state==='expired'&&<p role="status" className="warm">本次核验已到期，请重新核对。</p>}
      {result.state==='blocked'&&<p role="alert">核验已取消或条件有变，请返回原条目核对。</p>}
      {result.state==='unknown'&&<p role="alert">结果待核实，请刷新队列，勿重复投递。</p>}
    </>}
  </>
}

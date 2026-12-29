import {useEffect,useRef,useState} from 'react'
import type {QueueGroup,QueueRow} from '../shared/queue'
import type {NativeDecision,NativeRunAnswer,NativeTrace} from '../shared/nativeRun'
import {usePermitDeadline} from './usePermitDeadline'
import './nativeRun.css'

type ApprovalProps={item:NativeDecision,locked:boolean,respond:(body:string)=>void}

/** 每张操作卡绑定当前许可和原文。新申请必须重新选择，不能借上一次的勾选、输入或旧截止时间自动决定。 */
function ApprovalForm({item,locked,respond}:ApprovalProps){
  const [value,write]=useState('')
  const [expired,expire]=useState(false)
  const valid=usePermitDeadline(item.expiresAt,()=>expire(true))
  const disabled=locked||expired
  // 只给批准或填写回答建立显式路径，拒绝不需要额外勾选。提交前和宿主都复验同一个时限。
  function answer(text:string) {
    if(disabled||!valid())return expire(true)
    if(text.trim())respond(text.trim())
  }
  return <section className="reviewBox nativeApproval" aria-label={item.title}>
    <h3>{item.title}</h3>
    <pre tabIndex={0} className="excerpt">{item.detail}</pre>
    <small>{expired?'核对已过期，未授权。':'仅本次有效 · '+new Date(item.expiresAt).toLocaleTimeString()+' 到期'}</small>
    {item.input?<><textarea aria-label="补充回答" rows={3} value={value} maxLength={2000} disabled={disabled}
      onChange={e=>write(e.target.value)}/>
      <div className="row queueButtons">{item.options.map(option=><button key={option} className="btn" disabled={disabled}
        onClick={()=>write(option)}>{option}</button>)}
      <button className="btn primary" disabled={disabled||!value.trim()} onClick={()=>answer(value)}>提交本次回答</button></div>
    </>:<div className="row queueButtons">{item.options.map(option=>
      <button key={option} className={option==='拒绝'?'btn':'btn primary'} disabled={disabled}
        onClick={()=>answer(option)}>{option}</button>)}</div>}
  </section>
}

/** 分别显示启动和首响，均从实际投递起计。服务未报告用量时不显示零，也不按文字长度推测费用。 */
function timings(run:NativeTrace){
  const since=(time?:string)=>run.submittedAt&&time?Math.max(0,Date.parse(time)-Date.parse(run.submittedAt))+' ms':'未报告'
  return ['启动 '+since(run.startedAt),'首响 '+since(run.firstAt),
    run.tokens===undefined?'Token 未报告':run.tokens.toLocaleString()+' Token'].join(' · ')
}

/** 在同一步内展示每次真实尝试的输入、执行及操作依据。工具退出、模型答复和本人验收分别说明。 */
function Trace({run}:{run:NativeTrace}){
  return <article className="queueTarget">
    <b>{run.stage} · {run.engine} · {run.model}</b>
    <p className="small">v{run.version} · {run.submittedAt?new Date(run.submittedAt).toLocaleString():'尚无投递记录'}</p>
    <p className="small">{timings(run)}</p>
    {run.receipt&&<p>停止核查 · {run.receipt.query==='active'?'查到原回合在途':'无在途查询证据'} · {
      run.receipt.end==='interrupted'||run.receipt.end==='cancelled'?'客户端确认中断':
      run.receipt.end==='completed'?'客户端已完成':'终态待核实'}</p>}
    {run.detail&&<p className="warm">{run.detail}</p>}
    {run.answer&&<p className="excerpt" aria-label="本步回报">{run.answer}</p>}
    <details className="source"><summary>核对的输入</summary><pre className="excerpt">{run.input}</pre></details>
    {run.actions.filter(a=>a.answer).map(a=><details className="source" key={a.id}>
      <summary>{a.title} · {a.answer}</summary>
      <pre className="excerpt">{a.detail}</pre>
      <small>申请于 {new Date(a.requestedAt).toLocaleString()}{a.decidedAt?' · 决定于 '+new Date(a.decidedAt).toLocaleString():''}</small>
    </details>)}
    {run.steps.map(step=><details className="source" key={step.id}>
      <summary>{step.title} · {{active:'执行中',failed:'失败',done:'结束',pending:'待核实'}[step.state]}</summary>
      {step.detail&&<pre className="excerpt">{step.detail}</pre>}
    </details>)}
  </article>
}

/** 只读取当前打开的任务步骤。定时刷新不搬动焦点和滚动条，旧页回包及提交前的并发读取不可覆盖最新决定。 */
export function NativeRunPanel({group,row}:{group:QueueGroup,row:QueueRow}){
  const [data,show]=useState<NativeRunAnswer>()
  const [status,announce]=useState('')
  const [busy,wait]=useState(false)
  const [reload,refresh]=useState(0)
  const lock=useRef(false),sequence=useRef(0)
  const {scopeId,taskId}=group,{itemId}=row
  useEffect(()=>{
    const request=window.bandi.nativeRun
    if(!taskId||!request)return
    const target={scopeId,taskId,itemId}
    let active=true,timer:ReturnType<typeof setTimeout>
    /** 仅对活动项跟随进度；重连后按原号读取，绝不因轮询自动发送或签收。 */
    async function poll(){
      if(lock.current)return
      const count=++sequence.current
      try{
        const result=await request!({...target,requestId:crypto.randomUUID(),op:'read'})
        if(!active||count!==sequence.current)return
        show(result)
        const live=result.runs?.[0]
        if(result.pending||live&&!['本步完成','本步未完成','已停止','待核实','未投递'].includes(live.stage))
          timer=setTimeout(poll,result.pending?1500:650)
      }catch{if(active&&count===sequence.current)show({requestId:'',error:'执行记录暂时不可用，请重新读取。'})}
    }
    void poll()
    return ()=>{active=false;clearTimeout(timer)}
  },[itemId,scopeId,taskId,row.revision,reload])
  /** 同步锁住本次决定。断线不重投，等原尝试回查后再给出可用动作。 */
  async function respond(attemptId:string,action:NativeDecision,answer:string){
    if(lock.current||!taskId||!action.permit||!window.bandi.nativeRun)return
    lock.current=true
    wait(true)
    ++sequence.current
    try{
      const result=await window.bandi.nativeRun({op:'answer',requestId:crypto.randomUUID(),scopeId,taskId,itemId,
        attemptId,decisionId:action.id,permit:action.permit,answer})
      show(result)
      announce(result.notice??result.error??'')
    }catch{announce('未收到决定回执，请查看原尝试，不要重复操作。')}
    finally{lock.current=false;wait(false);refresh(n=>n+1)}
  }
  const current=data?.runs?.[0]
  const pending=current?.actions.find(action=>action.permit&&!action.answer)
  return <div className="nativeRun">
    <div className="spread"><h3>{row.title} · {row.executor}</h3>
      <button className="link" disabled={busy} onClick={()=>refresh(n=>n+1)}>刷新回报</button></div>
    <p role="status" className={data?.error?'warm':'small'}>{data?.error||status||(!data?'正在读取执行记录…':row.reason)}</p>
    {pending&&current&&<ApprovalForm key={pending.permit} item={pending} locked={busy}
      respond={text=>void respond(current.attemptId,pending,text)}/>}
    {data?.runs?.map(run=><Trace key={run.attemptId} run={run}/>)}
    {data?.runs?.length===0&&<p className="explain">暂未收到本步执行回报，请按队列状态核对。</p>}
  </div>
}

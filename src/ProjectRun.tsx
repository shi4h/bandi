import {useEffect,useRef,useState} from 'react'
import {ListChecks,Square,X} from 'lucide-react'
import {createPortal} from 'react-dom'
import type {LocalBridge,ProjectStatus} from '../shared/local'

type Request=NonNullable<LocalBridge['projectRun']>
const titles={
  idle:'核对虚构项目',checking:'核对本机 Codex…',running:'正在生成提议',approval:'操作待核对',
  unknown:'提议待核实',done:'开发已完成',stopped:'已拒绝并停止',unavailable:'无可用提议通道'
}

/** 只展示专用宿主的实际状态。页面重载仅重读，用户点击之外不允许产生验证、审批或重试。 */
export function ProjectRun({request,visible}:{request:Request;visible:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [status,set]=useState<ProjectStatus>()
  const sequence=useRef(0)
  const state=status?.state
  useEffect(()=>{
    let timer:number|undefined
    const seq=++sequence.current
    /** 进度轮询只在原页面且未结束时继续，出错撤下可操作入口，不能用旧快照恢复投递。 */
    async function read() {
      const next=await request('status').catch(()=>({state:'unavailable' as const,bytes:0}))
      if(seq!==sequence.current)return
      set(next)
      if(['checking','running','approval'].includes(next.state))
        timer=window.setTimeout(read,next.state==='running'?180:600)
    }
    void read()
    return ()=>{sequence.current++;window.clearTimeout(timer)}
  },[request,state])

  /** 先撤销在途状态查询，再执行本人对当前唯一提议的决定，断管不以自动重试弥补。 */
  async function decide(op:'begin'|'stop') {
    const seq=++sequence.current
    dialog.current?.close()
    const result=await request(op).catch(()=>({state:'unknown' as const,bytes:0}))
    if(sequence.current===seq)set(result)
  }

  // 会话筛选和搜索会隐藏普通项目入口，但在途提议必须随时可停。终态和空闲入口继续尊重原筛选。
  if(!status||!state||!visible&&!['running','checking'].includes(state))return null
  return <section aria-label="虚构项目提议" className="projectRun">
    {state==='idle'?<button className="nav" onClick={()=>dialog.current?.showModal()}>
      <span className="navBadge proj"><ListChecks/></span><span className="flex">{titles.idle}</span></button>:<>
      <div className="row small"><ListChecks/><b>{titles[state]}</b></div>
      {/* 进度按间隔抽样。完成后不把最后一次观察误当成整份回执的字节数。 */}
      {status.bytes>0&&(state==='running'||state==='unknown')&&<small className="mute">已接收 {status.bytes.toLocaleString()} 字节</small>}
      {state==='running'&&<button className="link row" onClick={()=>void decide('stop')}><Square/>停止跟踪提议</button>}
      {state==='unknown'&&<small className="warm">未重发，远端可能仍在执行。</small>}
      {state==='approval'&&<small>请到工作总览查看原项，分别核对写入和测试。</small>}
    </>}
    {createPortal(<dialog ref={dialog} aria-label="虚构项目核对">
      <div className="tabs spread"><b className="on">虚构项目核对</b>
        <button aria-label="关闭项目核对" onClick={()=>dialog.current?.close()}><X/></button></div>
      <div className="details">
        <section className="detailCard">
          <h3>调整导出模板</h3>
          <p>小林 · Codex · 本机已选第三方中转</p>
          <p>原表头　姓名、电话、房间</p>
          <p>约定顺序　姓名、房间、电话</p>
        </section>
        <section className="detailCard">
          <h3>仅发送一次</h3>
          <p>仅发虚构列名、随机题号和规则。不发送目录、备注和历史。原生只读，写入和测试另行决定。</p>
          <p className="warm">请求可能计费，HTTP 明文可能暴露内容和认证。停止跟踪不会取消远端执行。</p>
          <p>当前是临时工作台，退出后不保留。收到提议后请在 100 秒内从工作总览打开原项，核对写入并准备测试。</p>
        </section>
        <div className="spread projectDecision"><button className="btn" onClick={()=>dialog.current?.close()}>取消</button>
          <button className="btn primary" disabled={state!=='idle'} onClick={()=>void decide('begin')}>仅发送本题</button></div>
      </div>
    </dialog>,document.body)}
  </section>
}

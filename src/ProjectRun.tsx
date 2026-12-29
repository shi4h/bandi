import {useEffect,useRef,useState} from 'react'
import {ListChecks,Square,X} from 'lucide-react'
import {createPortal} from 'react-dom'
import {deskDecisionSeconds,type LocalBridge,type ProjectStatus} from '../shared/local'
import {ProjectPair,ProjectTask} from './ProjectSelection'

type Request=NonNullable<LocalBridge['projectRun']>
const titles={
  idle:'核对虚构项目',checking:'核对本机 Codex…',running:'正在生成提议',approval:'操作待核对',
  unknown:'提议待核实',done:'开发已完成',stopped:'已拒绝并停止',failed:'开发测试未通过',unavailable:'无可用提议通道'
}

/** 只展示 request 返回的真实结算。撤销后停止不等于拒绝写入，不能从按钮或本地倒计时推断执行结果。 */
export function ProjectRun({request,visible}:{request:Request;visible:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [status,set]=useState<ProjectStatus>()
  const [locked,lock]=useState(false)
  const [revision,reset]=useState(0)
  const sequence=useRef(0)
  const state=status?.state
  useEffect(()=>{
    let timer:number|undefined
    const seq=++sequence.current
    /** 工作区初次握手尚未结束时隐藏入口，原页仅短轮询状态。出错撤下可操作入口，不能用旧快照恢复投递。 */
    async function read() {
      const next=await request('status').catch(()=>({state:'unavailable' as const,bytes:0}))
      if(seq!==sequence.current)return
      set(next)
      if('desk' in next&&next.desk==='waiting'||['checking','running','approval'].includes(next.state))
        timer=window.setTimeout(read,next.state==='running'?180:600)
    }
    void read()
    return ()=>{sequence.current++;window.clearTimeout(timer)}
  },[request,state])

  /** 本机两步选择不关闭核对页，也不触发投递。只有已确认任务上的发送和停止才离开当前页，断管不重发。 */
  async function decide(op:Parameters<Request>[0]) {
    if (locked) return
    lock(true)
    const seq=++sequence.current
    if (typeof op==='string') dialog.current?.close()
    const result=await request(op).catch(()=>({state:'unknown' as const,bytes:0}))
    if(sequence.current===seq)set(result)
    lock(false)
  }

  // 会话筛选和搜索会隐藏普通项目入口，但在途提议必须随时可停。终态和空闲入口继续尊重原筛选。
  if(!status||!state||status.desk==='waiting'||!visible&&!['running','checking'].includes(state))return null
  return <section aria-label="虚构项目提议" className="projectRun">
    {state==='idle'?<button className="nav" onClick={()=>dialog.current?.showModal()}>
      <span className="navBadge proj"><ListChecks/></span><span className="flex">{titles.idle}</span></button>:<>
      <div className="row small"><ListChecks/><b>{state==='stopped'&&status.reversed?'已撤销并停止':titles[state]}</b></div>
      {/* 进度按间隔抽样。完成后不把最后一次观察误当成整份回执的字节数。 */}
      {status.bytes>0&&(state==='running'||state==='unknown')&&<small className="mute">已接收 {status.bytes.toLocaleString()} 字节</small>}
      {state==='running'&&<button className="link row" onClick={()=>void decide('stop')}><Square/>停止跟踪提议</button>}
      {state==='unknown'&&<small className="warm">未重发，远端可能仍在执行。</small>}
      {state==='failed'&&<small className="warm">原列序样例的电话错位。写入保留，复核已暂停。</small>}
      {state==='approval'&&<small>请到工作总览查看原项，分别核对写入和测试。</small>}
    </>}
    {createPortal(<dialog ref={dialog} aria-label="虚构项目核对" onClose={()=>reset(n=>n+1)}>
      <div className="tabs spread"><b className="on">虚构项目核对</b>
        <button aria-label="关闭项目核对" onClick={()=>dialog.current?.close()}><X/></button></div>
      <div className="details" key={revision}>
        {state!=='idle'?<p role="alert">本次通道已关闭或结果待核实。请核对原任务，不会重新发送。</p>:
          status.selection==='available'?<ProjectPair locked={locked} close={()=>dialog.current?.close()} decide={decide}/>:
          status.selection==='bound'?<ProjectTask desk={status.desk==='active'} locked={locked} close={()=>dialog.current?.close()} decide={decide}/>:<>
        <section className="detailCard">
          <h3>调整导出模板</h3>
          {status.selection==='confirmed'&&<p>导出服务 · {status.title} · {status.task}</p>}
          <p>小林 · Codex · 本机已选第三方中转</p>
          <p>原表头　姓名、电话、房间</p>
          <p>约定顺序　姓名、房间、电话</p>
          {status.originalOrder&&<p>只改首行。本机另验原列序的虚构空房间号样例，样例不外发，不迁移数据。</p>}
        </section>
        <section className="detailCard">
          <h3>仅发送一次</h3>
          <p>仅发虚构列名、随机题号和规则。不发送目录、备注和历史。原生只读，写入和测试另行决定。</p>
          <p className="warm">请求可能计费，HTTP 明文可能暴露内容和认证。停止跟踪不会取消远端执行。</p>
          {/* 工作区保留本轮决定，重开无新执行资格。临时工作台沿用原回收约定。 */}
          <p>{status.desk==='active'?'本工作区保留本轮记录。重开后不恢复此次发送权限。':'当前是临时工作台，退出后不保留。'}
            收到提议后，请从工作总览打开原项。写入与测试分别授权，两步须在 {deskDecisionSeconds} 秒内完成。</p>
        </section>
        <div className="spread projectDecision"><button className="btn" onClick={()=>dialog.current?.close()}>取消</button>
          <button className="btn primary" disabled={locked} onClick={()=>void decide('begin')}>仅发送本题</button></div>
        </>}
      </div>
    </dialog>,document.body)}
  </section>
}

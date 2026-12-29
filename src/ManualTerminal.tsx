import {useCallback,useLayoutEffect,useRef,useState,type SyntheticEvent} from 'react'
import {ChevronDown,ChevronUp,SquareTerminal} from 'lucide-react'
import type {TerminalView} from '../shared/manualTerminal'
import type {CheckoutResource as Resource} from '../shared/checkout'
import {DecisionPanel} from './DecisionPanel'
import {CheckoutPath} from './CheckoutPath'
import {terminalRequest,terminalTarget,useManualTerminal} from './useManualTerminal'
import './manualTerminal.css'

type Props={scopeId:string,resource?:Resource,resources:Resource[]}
const statusText={running:'运行中',stopping:'正在结束',ended:'已结束',unknown:'待核实'}
const errors:Record<string,string>={
  CLOSE_INTERRUPTED:'关窗核对中断了终端操作，未发送的按键不会补发。请刷新终端并核对原会话。',
  SOURCE_CHANGED:'初始目录已移动或替换，请重新核对绑定。',
  SCOPE_DENIED:'当前项目无法继续访问该终端，请核对目录授权。',
  TERMINAL_UNAVAILABLE:'本机终端暂不可用，请检查终端组件和系统支持。',
  INVALID_REQUEST:'本次操作未通过核对，请重新查看终端。',
  REVISION_CONFLICT:'终端状态已变化，请重新核对。'
}

/** 按主窗当前项目获取会话标签。刷新只读取列表，绝不因切回目录、展开或失联重试而新建进程。 */
function useSessions(scopeId:string) {
  const [sessions,setSessions]=useState<TerminalView[]>([])
  const [selected,select]=useState('')
  const [expanded,expand]=useState(false)
  const [busy,lock]=useState(true)
  const [error,setError]=useState('')
  const generation=useRef(0)

  /** 异常先撤下输出，失权或来源变化则连旧标签也移除。未知结果需要用户主动核对，不能补发上一个动作。 */
  const report=useCallback((code:string)=>{
    // 关窗中断时只收起待核实的屏幕，保留原进程标签供刷新。真实撤权或目录替换仍须清除全部旧标签。
    expand(false)
    if (code==='SOURCE_CHANGED'||code==='SCOPE_DENIED') setSessions([])
    setError(errors[code]??'终端操作结果待核实，请先刷新并核对输出，避免重复执行。')
  },[])
  /** 只取当前项目仍有权看到的末次会话。刷新后保留原选择，若已失效则不自动展开其他目录。 */
  const refresh=useCallback(async()=>{
    const ticket=++generation.current
    lock(true)
    expand(false)
    setError('')
    const reply=await terminalRequest({kind:'list',scopeId})
    if (ticket!==generation.current) return
    lock(false)
    if (reply.error||!reply.sessions) return report(reply.error??'OUTCOME_UNKNOWN')
    setSessions(reply.sessions.filter(item=>item.scopeId===scopeId))
  },[scopeId,report])

  useLayoutEffect(()=>{
    void refresh()
    // 收起时只更新标签。其他项目、旧会话和逐字输出均不进入 React 状态。
    const release=window.onManualTerminal?.(({session,data})=>{
      if (session.scopeId!==scopeId||data!==undefined) return
      setSessions(list=>list.map(row=>row.sessionId===session.sessionId&&row.resourceId===session.resourceId?session:row))
    })
    return ()=>{generation.current++;release?.()}
  },[scopeId,refresh])

  /** 由打开按钮或结束确认触发，目标为选定绑定根或弹窗中的固定会话。迟到回执不能改变后续选择。 */
  async function change(resourceId:string,ending?:TerminalView) {
    if (busy) return
    const ticket=++generation.current
    lock(true)
    setError('')
    // 首次启动先用保守字符尺寸，屏幕附着后依实际宽度校准。结束只传旧会话标识。
    const reply=await terminalRequest(ending?{kind:'end',...terminalTarget(ending)}:
      {kind:'open',scopeId,resourceId,cols:80,rows:12})
    if (ticket!==generation.current) return
    lock(false)
    const session=reply.session
    if (reply.error) return report(reply.error)
    if (session?.scopeId!==scopeId||session.resourceId!==resourceId||ending&&ending.sessionId!==session.sessionId)
      return report('OUTCOME_UNKNOWN')
    // 一个根目录只显示它最近一次会话，结束不删除其他目录的标签、历史或文件。
    setSessions(list=>{
      // 退出通知可能比“已请求结束”的回执先到。终态不能再被同一会话的旧回执覆盖成正在结束。
      if (list.some(item=>item.sessionId===session.sessionId&&item.status==='ended')) return list
      return [...list.filter(item=>item.resourceId!==resourceId),session]
    })
    select(session.sessionId)
    if (!ending) expand(true)
  }
  return {sessions,selected,select,expanded,expand,busy,error,refresh,change,report}
}

/** xterm 默认会在粘贴时读取剪贴板。提前拦截粘贴和拖入，既不读取来源，也不让浏览器代为打开文件。 */
function blockImport(event:SyntheticEvent) {
  event.preventDefault()
  event.stopPropagation()
}

type ConsoleProps={session:TerminalView,report:(code:string)=>void,waiting:(pending:boolean)=>void,busy:boolean}

/** 只挂载用户展开的会话。打开另一个会话或结束请求已发出时封住旧屏幕，避免切换期间再键入。 */
function Console({session,report,waiting,busy}:ConsoleProps) {
  const {host,truncated}=useManualTerminal(session,report,waiting)
  return <>
    {truncated&&<small className="warm">较早的输出已截去，仅显示最近片段。</small>}
    <div className="manualScreen" ref={host} aria-label="终端输出" inert={busy}
      onPasteCapture={blockImport} onDragOverCapture={blockImport} onDropCapture={blockImport}/>
  </>
}

/** 同名根附带编号并保留完整路径供核对；初始位置只说明进程启动处，手动切目录后仍沿用该标记。 */
function label(item:TerminalView,resources:Resource[]) {
  const name=resources.find(row=>row.id===item.resourceId)?.name
  const suffix=resources.filter(row=>row.name===name).length>1?' · '+item.resourceId.slice(-6):''
  const exit=item.status==='ended'&&item.exitCode!==undefined?'（退出码 '+item.exitCode+'）':''
  return (name??'原目录')+suffix+' · '+statusText[item.status]+exit
}

/** 当前文件目录只决定新开的位置。已有终端保留自己独立的选中项，切换文件或浏览其他根时不会改变输入目标。 */
function TerminalDock({scopeId,resource,resources}:Props) {
  const desk=useSessions(scopeId)
  const [ending,confirm]=useState<TerminalView>()
  // 逐键核权时只禁用会卸载当前屏幕或切换进程的动作，后续按键仍可继续排队，离开项目不受阻。
  const [typing,waiting]=useState(false)
  const locked=desk.busy||typing
  const list=desk.sessions.filter(item=>resources.some(row=>row.id===item.resourceId&&row.available))
  const session=list.find(row=>row.sessionId===desk.selected)??list[0]
  const open=!!session&&desk.expanded
  const directory=resource?.available&&resources.find(row=>row.id===resource.id&&row.available)
  const alreadyOpen=list.some(row=>row.resourceId===resource?.id&&row.status!=='ended')
  const target=session?.initialPath||resource?.path
  // 不把仅收起当作结束。待核实的进程也不能静默启动替代者。
  const canEnd=session&&(session.status==='running'||session.status==='unknown')
  return <section className={'manualTerminal col'+(open?' open':'')} aria-label="手动终端">
    <div className="manualTools row" aria-busy={locked}>
      <h3 className="center"><SquareTerminal/>手动终端</h3>
      {list.length>1?<select aria-label="终端会话" value={session.sessionId} disabled={locked}
        onChange={event=>{desk.select(event.target.value);desk.expand(true)}}>
        {list.map(item=><option key={item.sessionId} value={item.sessionId} title={item.initialPath}>
          {label(item,resources)}</option>)}
      </select>:session&&<span className="pill" title={session.initialPath}>{label(session,resources)}</span>}
      <div className="flex"/>
      {desk.error?<button className="btn" onClick={desk.refresh} disabled={locked}>刷新终端</button>:
        !alreadyOpen&&<button className="btn" disabled={!directory||locked} title={resource?.path}
          onClick={event=>{if (event.isTrusted&&directory) void desk.change(directory.id)}}>打开终端</button>}
      {canEnd&&<button className="link" disabled={locked} onClick={()=>confirm(session)}>结束终端</button>}
      {session&&!desk.error&&<button className="link center" aria-expanded={open} disabled={locked}
        onClick={()=>desk.expand(!open)}>{open?<ChevronDown/>:<ChevronUp/>}{open?'收起终端':'展开终端'}</button>}
    </div>
    {target&&<p className="manualOrigin small" title={target}>初始目录　<CheckoutPath path={target}/></p>}
    {session&&directory&&!alreadyOpen&&session.resourceId!==directory.id&&
      <p className="manualOrigin small" title={directory.path}>新开位置　<CheckoutPath path={directory.path}/></p>}
    {desk.error?<p className="small warm" role="alert">{desk.error}</p>:
      !directory&&!session?<p className="small">请先选择可用的绑定目录。</p>:
      <p className="small">{session&&session.status!=='running'?'当前会话只读。':open?'键入前先核对未完成的输入。Shift + Tab 移出焦点。':session?'收起不结束进程。':''}按本机用户权限执行，Bot 无权输入。</p>}
    {open&&<Console key={session.sessionId} session={session} report={desk.report} waiting={waiting} busy={desk.busy}/>}
    {ending&&session?.sessionId===ending.sessionId&&canEnd&&<DecisionPanel title="结束终端" busy={locked}
      close={()=>confirm(undefined)}>
      <p>将结束这个终端及其中运行的程序，未保存的内容可能丢失。只想隐藏面板时可选择收起终端。</p>
      <p className="small">初始目录　<bdi>{ending.initialPath}</bdi></p>
      <div className="row manualActions">
        <button className="btn" disabled={locked} onClick={()=>confirm(undefined)}>取消</button>
        <button className="btn primary" disabled={locked} onClick={event=>{
          if (!event.isTrusted) return
          confirm(undefined)
          void desk.change(ending.resourceId,ending)
        }}>确认结束</button>
      </div>
    </DecisionPanel>}
  </section>
}

/** 项目或绑定授权改变时同步卸载原屏幕，避免新页面短暂显示旧输出。单纯选择其他目录不重置会话。 */
export function ManualTerminal(props:Props) {
  const key=JSON.stringify([props.scopeId,...props.resources.map(item=>[item.id,item.path,item.available])])
  return <TerminalDock key={key} {...props}/>
}

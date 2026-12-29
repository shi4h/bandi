import {useLayoutEffect,useRef,useState} from 'react'
import {RefreshCw} from 'lucide-react'
import {DecisionPanel} from './DecisionPanel'
import {Quantity,QueueCard,type Choice} from './QueueCards'
import {QueueDetails,hasDraft,recovery,release,restore} from './QueueDetails'
import {QueueReading} from './QueueReading'
import {useQueue} from './useQueue'
import type {QueueView} from '../shared/queue'
import './queuePanel.css'

type Props={scopeId?:string,focusId?:string,focusTask?:{scopeId:string,taskId:string},initial?:QueueView,
  onClose:()=>void,onChanged:()=>void}

/** 按 scopeId 创建项目面板，省略时展示主会话汇总。切换时重建视图，防止旧应答串入。 */
export function QueuePanel(props:Props){
  if(!window.queueTrial)return null
  return <QueueDesk key={props.scopeId??'hub'} {...props}/>
}

/** 名额属于本机，调用额度属于单项任务。关闭或切换只释放视图，不代替用户暂停、打断或撤回。 */
function QueueDesk({scopeId,focusId,focusTask,initial,onClose,onChanged}:Props){
  const [selected,select]=useState<Choice>()
  const [opened,open]=useState<string>()
  const [revision,advance]=useState(0)
  /** next 指定待核对的条目，留空回到记录。仅明确切换时重建右栏，避免后台更新打断正在输入的文字。 */
  function choose(next?:Choice){
    open(undefined)
    select(next)
    advance(n=>n+1)
  }
  const service=useQueue({scopeId,initial,onChanged,receive:(answer,{command,lane})=>{
    // 受理回执可能迟于下一次编辑。原文不再匹配时保留当前输入框，不让旧应答把用户带回列表。
    if('body' in command&&!release(scopeId,lane,command.body))return
    // 撤回成功不代表仍有权取回正文，失权时只展示服务提示，不从旧缓存恢复。
    if(answer.restored&&!answer.restoreBlocked)restore(scopeId,answer.restored)
    if(['follow','act','taskPause'].includes(command.kind))choose()
  }})
  const {busy,view,pending,notice,error,refresh,submit,verify}=service
  // 同版离线队列也有工作台预载，原先会误示可能计费。按服务本次实际派发能力标注，旧投影沿用原提示。
  // 受控项目仍提醒外发风险；页面标签不改变服务对每次派发、审批和回执的独立核权。
  const native=view?!!view.native:!!window.bandi.tools&&!window.bandi.nativeWindowControls
  const controlled=native||(view?.simulated===undefined?typeof window.bandi.projectRun==='function':!view.simulated)
  // 回执未核实或旧稿冲突未解决前阻止新的队列操作，仍保留刷新、核对原请求和处理草稿的入口。
  const disabled=busy||!!pending||!!recovery(scopeId)
  const list=useRef<HTMLDivElement>(null)
  const moved=useRef(false)
  const [missing,setMissing]=useState(false)
  // 原任务可能有多次尝试或多个参与者。首次定位只找原队列项，推送更新不挪动焦点，更不能自动调度。
  useLayoutEffect(()=>{
    if (!view||!focusId&&!focusTask||moved.current) return
    moved.current=true
    // 任务入口必须同时匹配项目和任务号，操作待办仍严格指向原条目，不能借服务推荐项换成另一条决定。
    const id=focusId??view.groups.find(g=>g.scopeId===focusTask?.scopeId&&g.taskId===focusTask?.taskId)?.focusId
    if(!id)return setMissing(true)
    const row=list.current?.querySelector<HTMLElement>('[data-queue-item="'+CSS.escape(id)+'"]')
    if (!row) return setMissing(true)
    // 来自主会话的在途授权直接定位真实回合；待派发项只定位按钮，用户尚未点核对时不读取执行正文。
    if(view.native&&view.groups.some(group=>group.rows.some(item=>item.itemId===id&&item.native==='activity')))open(id)
    row.tabIndex=-1
    row.focus({preventScroll:true})
    row.scrollIntoView({block:'center'})
  },[focusId,focusTask,view])
  const controls={scopeId,disabled,submit}
  // 只保留用户选过的工作编号。每次刷新按同一条目重新定位，不能把旧项目的预览交给现行分工。
  const group=opened?view?.groups.find(g=>g.rows.some(r=>r.itemId===opened)):undefined
  const row=group?.rows.find(r=>r.itemId===opened)
  return <DecisionPanel title="执行队列" busy={busy} close={onClose} error={error}>
    <div className="spread queueHeader">
      <div className="row"><span className="pill a">{native?'本机客户端':controlled?'受控项目':'隔离演练'}</span>
        <span className="explain">{controlled?'外部执行可能计费，实际结果以原回执为准。':'仅模拟执行与回执，不调用外部引擎。'}</span></div>
      <button className="link row" disabled={busy} onClick={()=>refresh()}><RefreshCw/>刷新队列</button>
    </div>
    {pending&&<div className="spread">
      <span className="warm" title={pending.requestId}>请求 {pending.requestId.slice(0,8)} 待核实。按原编号重查，不创建新请求。</span>
      <button className="btn" disabled={busy} onClick={verify}>核对原请求</button>
    </div>}
    {view&&<>
      <div className="spread queueToolbar">
        <div className="row">
          {/* 普通问答可先单独占用一席。未配置时不能显示成“1 / 0”，也不能误示已给任务开放派发名额。 */}
          <b>并发名额　{view.native&&!view.capacity?'未设置，已占 '+view.occupied:view.occupied+' / '+view.capacity}</b>
          {view.native&&!scopeId&&view.managerOccupied!==undefined&&<span className="small">
            总管问答占用 {view.managerOccupied} 个{!view.capacity?'（未设置前最多 1 个）':''}
          </span>}
          {!scopeId&&<Quantity label="并发名额" button="设置名额" disabled={disabled} key={view.capacity}
            apply={capacity=>submit({kind:'capacity',capacity,expected:view.capacity})}/>}
        </div>
        {view.native?<span className="small">逐步核对后执行，每次操作另行授权。</span>:
          view.reading?<span className="small">设置名额并追加额度后，逐项核对虚构文字。</span>:
          <button className="btn primary" disabled={disabled}
            onClick={()=>submit({kind:'dispatch',scopeId})}>调度就绪项</button>}
      </div>
      <div className="queueBoard">
        <div className="choices queueList" ref={list}>
          {missing&&<p role="alert" className="warm">原队列项已失效，请返回总览核对。</p>}
          {!view.groups.length&&<p className="explain">暂无排队工作。请先确认任务分工。</p>}
          {view.groups.map(group=><QueueCard {...controls} key={JSON.stringify([group.scopeId,group.taskId??group.rows[0]?.itemId])}
            group={group} selected={selected} choose={choose} hasDraft={hasDraft} opened={opened}
            read={view.reading||view.native?id=>{choose();open(id)}:undefined}/>)}
        </div>
        <aside className="choices queueDetails" key={revision}>
          {view.reading&&row&&group?<QueueReading key={row.token} scopeId={scopeId} row={row} group={group}
            disabled={disabled} back={()=>choose()}/>:<QueueDetails {...controls} disabled={busy||!!pending}
            view={view} choice={selected} opened={opened} back={()=>choose()} finish={choose}/>}
        </aside>
      </div>
      <div className="footer queueFooter">
        <span className="small">{scopeId?'仅调度当前范围。':'调低名额不会打断运行项。'}额度按{controlled?'本机':'本机模拟'}启动次数计算，成员和重试共享。</span>
        {notice&&<p role="status">最近回执　{notice}</p>}
      </div>
    </>}
  </DecisionPanel>
}

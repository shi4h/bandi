import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {ChevronRight,Inbox,PanelRight,RefreshCw,ShieldCheck,X} from 'lucide-react'
import {inboxLabels,type InboxGroup,type InboxItem,type InboxKind,type InboxView} from '../shared/inbox'
import type {InboxDesk} from './useInbox'
import './inboxPage.css'

const groups={pending:'待我处理',running:'进行中',recent:'近期交付'} as const
const empty={pending:'暂无待处理事项',running:'暂无进行中的工作',recent:'暂无近期交付'}
const kinds=Object.keys(inboxLabels) as InboxKind[]
// 旧专用服务没有正式提交或退回入口，筛选项按当前宿主能力展示，结果始终以服务重新核权为准。
const native=typeof window!=='undefined'&&!!window.bandi?.tools&&!window.bandi.nativeWindowControls
const pendingKinds=kinds.filter(kind=>kind!=='running'&&kind!=='recent'&&
  (native||!['confirm','collect','submit','returned'].includes(kind)))

// 每个窗口只有一个总览。离开时只记筛选标识和位置，失权后不能靠历史缓存取回标题或说明。
type Place={filter:string,key?:string,index:number,offset:number,focus:boolean}
let previous:Place|undefined

/** 以原项按钮或首个可见行为锚点，保留相对滚动高度。后台增删行时不能仅凭原来的像素位置找任务。 */
function remember(list:HTMLElement,filter:string,chosen?:string) {
  const rows=Array.from(list.querySelectorAll<HTMLElement>('[data-inbox-key]'))
  const {top,bottom}=list.getBoundingClientRect()
  const active=rows.find(row=>row.contains(document.activeElement))??rows.find(row=>row.dataset.inboxKey===chosen)
  // 长列表中用户可能已滚离原焦点，此时以实际在看的位置为准。
  const row=active&&active.getBoundingClientRect().top<bottom&&active.getBoundingClientRect().bottom>top?
    active:rows.find(item=>item.getBoundingClientRect().bottom>top)
  if (!row) return
  previous={filter,key:row.dataset.inboxKey,index:rows.indexOf(row),offset:row.getBoundingClientRect().top-top,focus:row===active}
}

/** 仅恢复相同筛选下的可见项。原项失效时停在邻近行，聚焦本身不能触发定位或确认。 */
function restore(list:HTMLElement,place:Place) {
  const rows=Array.from(list.querySelectorAll<HTMLElement>('[data-inbox-key]'))
  const exact=rows.find(row=>row.dataset.inboxKey===place.key)
  const row=exact??rows[Math.min(place.index,rows.length-1)]
  if (!row) return
  // 原行消失或内容变短时不沿用超出行高的偏移，保证至少能看到目标。
  const bounds=row.getBoundingClientRect()
  const offset=exact&&place.offset>-bounds.height&&place.offset<list.clientHeight?place.offset:0
  list.scrollTop+=bounds.top-list.getBoundingClientRect().top-offset
  if (place.focus&&document.activeElement===document.body) row.querySelector('button')?.focus({preventScroll:true})
}

/** 从总览暂离后等待本次分页重验完成才恢复一次。切换筛选回到开头，后续推送和加载更多保留浏览位置。 */
function useListPosition({filter,view,busy,error}:InboxDesk) {
  const list=useRef<HTMLElement>(null)
  const chosen=useRef<string|undefined>(undefined)
  const returning=useRef(previous)
  const identity=JSON.stringify([filter.group??'pending',filter.scopeId,filter.botId,filter.kind])
  useLayoutEffect(()=>{
    const area=list.current!
    area.scrollTop=0
    chosen.current=undefined
    // 离开前可能因核对权限撤下全部旧行。点击时已经保存的位置仍可供新列表比对。
    return ()=>remember(area,identity,chosen.current)
  },[identity])
  useLayoutEffect(()=>{
    const saved=returning.current
    if (!saved||busy||!view||error) return
    returning.current=undefined
    if (identity===saved.filter&&list.current) restore(list.current,saved)
  },[identity,view,busy,error])
  /** 按下查看时先记当前行。请求期间按钮可能被禁用而失去焦点，不能据此误判用户想回到首行。 */
  function mark(key:string) {
    chosen.current=key
    if (list.current) remember(list.current,identity,key)
  }
  return {list,mark}
}

/** 重名范围或成员按本次可见候选次序区分，选项和行使用相同标记。实际筛选始终只传标识。 */
function displayName(options:InboxView['scopes'],id:string,name:string) {
  const matches=options.filter(option=>option.name===name)
  const index=matches.findIndex(option=>option.id===id)
  return matches.length>1&&index>=0?name+' · '+(index+1):name
}

/** 选项只取本次服务返回的可见对象。筛选暂不可用时允许清除，不把旧标识误显示为全部。 */
function Limit({label,options,value,change}:{label:string,options:InboxView['scopes'],value?:string,change:(id?:string)=>void}) {
  return <select aria-label={label} value={value??''} onChange={event=>change(event.target.value||undefined)}>
    <option value="">全部{label==='Bot'?' Bot':'范围'}</option>
    {value&&!options.some(option=>option.id===value)&&<option value={value} disabled>{label}不可用</option>}
    {options.map(option=><option value={option.id} key={option.id}>{displayName(options,option.id,option.name)}</option>)}
  </select>
}

/** 三组计数直接来自同一快照。切组仍看选定的范围和成员，清掉只适用于待办的类型，避免隐藏筛选。 */
function Filters({filter,filterBy,view,busy}:InboxDesk) {
  const group=filter.group??'pending'
  const narrowed=!!(filter.scopeId||filter.botId||filter.kind)
  return <div className="inboxControls">
    <div className="tabs row" role="group" aria-label="事项分组">
      {(Object.keys(groups) as InboxGroup[]).map(id=><button key={id} aria-label={groups[id]} disabled={busy}
        aria-pressed={group===id} className={group===id?'on':''}
        onClick={()=>{if(group!==id) filterBy({...filter,group:id,kind:undefined})}}>
        {groups[id]}{view&&<span>{view.counts[id]}</span>}
      </button>)}
    </div>
    <fieldset disabled={busy} className="row" aria-label="筛选事项">
      <Limit label="工作范围" options={view?.scopes??[]} value={filter.scopeId} change={scopeId=>filterBy({...filter,scopeId})}/>
      <Limit label="Bot" options={view?.bots??[]} value={filter.botId} change={botId=>filterBy({...filter,botId})}/>
      {group==='pending'&&<select aria-label="事项类型" value={filter.kind??''}
        onChange={event=>filterBy({...filter,kind:event.target.value as InboxKind||undefined})}>
        <option value="">全部类型</option>
        {pendingKinds.map(kind=><option value={kind} key={kind}>{inboxLabels[kind]}</option>)}
      </select>}
      {narrowed&&<button className="link" onClick={()=>filterBy({group})}>清除筛选</button>}
      {view&&<small>共 {view.total} 项</small>}
    </fieldset>
  </div>
}

/** 行只显示本次授权的摘要。点击转交同一决定及状态标识，避免同名任务、旧版本或另一个窗口的处理结果串用。 */
function Item({item,view,busy,open}:{item:InboxItem,view:InboxView,busy:boolean,open:()=>void}) {
  const at=new Date(item.at)
  return <article className="reviewBox inboxItem" data-inbox-key={item.key} data-inbox-stamp={item.stamp}>
    <div className="spread">
      <div className="row flex"><span className={item.group==='pending'?'pill a':'pill'}>{inboxLabels[item.kind]}</span>
        <span className="small">{displayName(view.scopes,item.scopeId,item.scopeName)}
          {item.botName&&' · '+displayName(view.bots,item.botId??'',item.botName)}
          {item.version!==undefined&&' · v'+item.version}</span></div>
      <small>{Number.isNaN(at.getTime())?'时间未知':at.toLocaleString('zh-CN')}</small>
    </div>
    <div className="spread"><h3 className="flex">{item.title}</h3>
      <button className="link row" disabled={busy} onClick={open}>查看原项<ChevronRight/></button>
    </div>
    <p>{item.reason}</p>
    {item.progress&&<p className="small">进度　{item.progress}</p>}
  </article>
}

/** 总览的筛选结果独立滚动。无结果、服务失联和首次核对分别显示，不把尚未返回的快照当成零项。 */
function Results(desk:InboxDesk) {
  const {busy,error,view,filter,locate,more}=desk
  const {list,mark}=useListPosition(desk)
  const narrowed=!!(filter.scopeId||filter.botId||filter.kind)
  const latest=view?.latest
  return <section className="feed inboxResults" ref={list} aria-label="事项列表" aria-busy={busy}>
    <div>
      {!view&&!error&&<p className="explain">正在核对事项…</p>}
      {view&&!view.total&&!error&&<div className="welcome col">
        <Inbox/><h3>{narrowed?'没有符合筛选条件的事项':empty[filter.group??'pending']}</h3>
        {narrowed&&<p className="mute">可以调整范围、Bot 或清除筛选。</p>}
      </div>}
      {view&&latest&&<section aria-label="最近一次交付">
        <Item item={latest} view={view} busy={busy||!!error}
          open={()=>{mark(latest.key);locate({key:latest.key,stamp:latest.stamp})}}/>
      </section>}
      {view?.items.map(item=><Item key={item.key} item={item} view={view} busy={busy||!!error}
        open={()=>{mark(item.key);locate({key:item.key,stamp:item.stamp})}}/>)}
      {view?.cursor&&<div className="center"><button className="btn" disabled={busy||!!error} onClick={more}>加载更多</button></div>}
    </div>
  </section>
}

/** 右栏按已加载的去重行汇总类型，明确区分当前页和全量。只展示本机统计，不把其他范围带入对话。 */
function Summary({view,close}:{view?:InboxView,close?:()=>void}) {
  const loaded=new Map<InboxKind,number>()
  for (const item of view?.items??[]) loaded.set(item.kind,(loaded.get(item.kind)??0)+1)
  return <>
    <div className="tabs spread"><b className="on">总览摘要</b>
      {close&&<button aria-label="关闭摘要" onClick={close}><X/></button>}</div>
    <div className="details">
      <h3>当前列表</h3>
      {view?<p className="small">已显示 {view.items.length} 项，共 {view.total} 项</p>:<p className="small">暂未核实</p>}
      {Array.from(loaded,([kind,count])=><div className="pair" key={kind}>
        <span className="field">{inboxLabels[kind]}</span><b>{count}</b> 项
      </div>)}
      <div className="line"/>
      <h3>待办计数</h3>
      <p className="explain">同一决定只计一次。一项任务有多个独立请求时，分别计数。</p>
      <p className="explain">打开前会重新核对权限和状态。已结束的请求只能回看。</p>
      <div className="scopeNote"><ShieldCheck/>跨范围摘要仅供你查看，不会发送给 Bot。</div>
    </div>
  </>
}

/** 导航由工作空间提供。宽屏沿用三栏，窄屏只在用户要求时展开摘要，查看下一项交给原待办服务核对。 */
export function InboxPage({nav,desk,compare}:{nav:ReactNode,desk:InboxDesk,compare:()=>void}) {
  const {view,filter,busy,error,notice,refresh,next}=desk
  const drawer=useRef<HTMLDialogElement>(null)
  const [collapsed,collapse]=useState(false)
  const pending=(filter.group??'pending')==='pending'
  useEffect(()=>{
    const query=matchMedia('(max-width:1120px)')
    // 跨过三栏断点时解除原抽屉的模态焦点，避免宽屏已有摘要却仍挡住列表。
    const resize=()=>{drawer.current?.close();collapse(false)}
    query.addEventListener('change',resize)
    return ()=>query.removeEventListener('change',resize)
  },[])
  /** 收起宽屏栏时保留列表挂载。窄屏交给原生对话框管理焦点，关闭时回到触发按钮。 */
  function toggle() {
    if (matchMedia('(max-width:1120px)').matches) drawer.current?.showModal()
    else collapse(!collapsed)
  }
  return <div className="frame inboxPage" data-folded={collapsed}>
    {nav}
    <main className="chat col">
      <div className="top spread">
        <h2>工作总览</h2>
        <div className="row headActions">
          <button className="link row" disabled={busy} onClick={compare}>项目简报<ChevronRight/></button>
          <button className="link row" disabled={busy} onClick={refresh}><RefreshCw/>刷新</button>
          <button className="row" aria-label="切换摘要" onClick={toggle}><PanelRight/>摘要</button>
          {pending&&<button className="btn primary" disabled={busy||!!error||!view?.total} onClick={next}>查看下一项</button>}
        </div>
      </div>
      {error&&<p role="alert" className="warning">{error}</p>}
      {notice&&<p role="status" className="inboxNotice">{notice}</p>}
      <Filters {...desk}/>
      <Results {...desk}/>
    </main>
    <aside className="right"><Summary view={view}/></aside>
    <div role="toolbar" aria-orientation="vertical" className="utilRail" aria-label="右侧工具栏">
      <button className={'railBtn'+(!collapsed?' active':'')} title="展开或收起摘要" aria-label="右侧工具：切换摘要" onClick={toggle}>
        <PanelRight/>
      </button>
      <button className="railBtn" title="刷新总览" aria-label="右侧工具：刷新总览" disabled={busy} onClick={refresh}>
        <RefreshCw/>
      </button>
    </div>
    <dialog ref={drawer} aria-label="总览摘要"><Summary view={view} close={()=>drawer.current?.close()}/></dialog>
  </div>
}

import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {Bell,ChevronRight,Ellipsis,Folder,LayoutList,MessageSquare,PanelsTopLeft,UserRound,Users} from 'lucide-react'
import type {OrgView} from '../shared/org'
import type {InboxDesk} from './useInbox'
import avatar from './bot.svg'
import './workspaceNav.css'

type Scopes=OrgView['scopes']
type Binding={view:OrgView,busy:boolean,select:(id:string)=>void}
export type RenderNav=(binding?:Binding)=>ReactNode
type Props={
  scopes:Scopes,active?:string,busy:boolean,select:(id:string)=>void
}
type Menu=Props&{
  chats:{chatId:string,title:string}[],chatId?:string,lockedChat?:string,openChat:(id:string)=>void,home?:InboxDesk,
  showHome:()=>void,overview:boolean,unread:number,reminders:()=>void,returning:boolean
}

/** 仅读取侧栏名称和稳定编号。组织页已有当前清单，返回个人页时重读，绝不通过打开所有项目来填导航。 */
export function useScopes(enabled:boolean,inside:boolean) {
  const [scopes,set]=useState<Scopes>([])
  useEffect(()=>{
    if (!enabled||inside) return
    let active=''
    /** 用户切换页面或另一个窗口新建项目时只接受最后一份目录，不能借旧响应重新选中项目。 */
    function refresh(){
      const requestId=crypto.randomUUID()
      active=requestId
      void window.organization!({op:'scopes',requestId}).then(reply=>{
        if (active===requestId) set(reply.requestId===requestId&&!reply.error?reply.scopes??[]:[])
      }).catch(()=>{if(active===requestId)set([])})
    }
    refresh()
    const release=window.onOrgChange?.(refresh)
    return ()=>{active='';release?.()}
  },[enabled,inside])
  return scopes
}

/** 组织管理和同窗切换使用相同范围。显示重名时补稳定编号，点击只传该行的编号，不能改投同名负责人。 */
export function ScopeLinks({scopes,select,busy,active}:Props) {
  return <>{(['project','team'] as const).map(kind=>{
    const list=scopes.filter(row=>row.kind===kind)
    if (!list.length&&kind==='team') return null
    return <div key={kind}><div className="sub">{kind==='project'?'项目':'团队'}</div>
      {list.map(item=><button className={'nav'+(active===item.id?' active':'')} key={item.id} disabled={busy}
        data-scope-id={item.id} onClick={()=>select(item.id)}>
        {kind==='project'?<Folder/>:<Users/>}
        <span>{item.name}{list.some(other=>other.name===item.name&&other.id!==item.id)&&' · '+item.id.slice(-6)}</span>
      </button>)}
      {!list.length&&<p className="navEmpty mute">暂无项目</p>}
    </div>
  })}</>
}

/** 只有用户在窗口选项里明确要求才打开副窗。项目列表不再并列展示新窗口操作，避免把它当成必经入口。 */
function WindowOptions({busy}:{busy:boolean}) {
  const [shown,show]=useState(false)
  const trigger=useRef<HTMLButtonElement>(null)
  if (!window.openOrgWindow) return null
  return <div className="windowOptions" onBlur={event=>{
    if (!event.currentTarget.contains(event.relatedTarget)) show(false)
  }} onKeyDown={event=>{
    if (event.key==='Escape') {show(false);trigger.current?.focus()}
  }}>
    <button ref={trigger} className="nav" aria-expanded={shown} disabled={busy} onClick={()=>show(!shown)}>
      <Ellipsis/>窗口选项</button>
    {shown&&<button className="nav windowExtra" disabled={busy} onClick={()=>{
      show(false)
      void window.openOrgWindow?.()
    }}><PanelsTopLeft/>另开组织窗口</button>}
  </div>
}

// 位置只属于当前窗口的导航。切换中栏时保留左侧滚动位置，不将其他项目的表单或输入留在页面上。
let lastTop=0

/** 主窗始终保留相同的个人聊天、总览和项目入口。只改变当前选中项，侧栏不打开聊天之外的业务决定。 */
export function WorkspaceNav(props:Menu) {
  const {busy,chats,chatId,openChat,scopes,active,select,home,showHome,overview,returning}=props
  const root=useRef<HTMLElement>(null)
  const personal=scopes.find(scope=>scope.kind==='personal')
  const pending=home?.view?.pending
  useLayoutEffect(()=>{
    const nav=root.current!
    nav.scrollTop=lastTop
    return ()=>{lastTop=nav.scrollTop}
  },[])
  // 保留长清单的选择，进入列表外的原任务时仅滚动到当前项目，不滚动主内容。
  useLayoutEffect(()=>{
    root.current?.querySelector('.nav.active')?.scrollIntoView({block:'nearest'})
  },[active,chatId,overview,scopes.length])
  return <nav className="side col workspaceNav" ref={root} aria-label="工作空间">
    <div className="scope row"><span className="scopeicon center"><UserRound/></span><b>个人空间</b></div>
    {chats.map((chat,index)=><div key={chat.chatId}>
      <button className={'nav'+(chat.chatId===chatId?' active':'')}
        disabled={busy||!!props.lockedChat&&props.lockedChat!==chat.chatId} onClick={()=>openChat(chat.chatId)}>
        {index?<span className="avatar"><img src={avatar} alt=""/></span>:<MessageSquare/>}{chat.title}</button>
      {!index&&home&&<>
        <div className="navInbox row">
          <button aria-label="工作总览" className={'nav flex'+(overview?' active':'')} disabled={busy}
            onClick={showHome}><LayoutList/>工作总览
            {pending!==undefined&&pending>0&&<span className="pill">{pending}</span>}</button>
          <button className="navBell center" title="通知记录" aria-label="通知记录" disabled={busy}
            data-unread={props.unread>0} onClick={props.reminders}><Bell/></button>
        </div>
        {returning?<button disabled={busy} className="link row navNext" onClick={showHome}>返回总览<ChevronRight/></button>:
          !overview&&!!pending&&<button className="link row navNext" disabled={busy||home.busy}
            onClick={home.next}>查看下一项<ChevronRight/></button>}
      </>}
      {!index&&<div className="sub">常用 Bot</div>}
    </div>)}
    <div className="sub">组织与项目</div>
    <button className={'nav'+(personal&&active===personal.id?' active':'')} disabled={busy||!personal}
      onClick={()=>personal&&select(personal.id)}><Users/>AI 组织</button>
    <ScopeLinks scopes={scopes} select={select} busy={busy} active={active}/>
    <WindowOptions busy={busy}/>
  </nav>
}

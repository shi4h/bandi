import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {Bell,ChevronRight,Folder,History,LayoutList,LogOut,MessageSquare,Plus,Search,Users,X} from 'lucide-react'
import {turnHint,type AgentTask} from '../shared/agent'
import type {Chat} from '../desktop/records'
import type {OrgView} from '../shared/org'
import type {InboxDesk} from './useInbox'
import {ProjectRun} from './ProjectRun'
import avatar from './bot.svg'
import './workspaceNav.css'

type Scopes=OrgView['scopes']
type Binding={view:OrgView,busy:boolean,select:(id:string)=>void}
type SourceList={tasks:AgentTask[];current?:string;open:(task:AgentTask)=>void;history:()=>void}
export type RenderNav=(binding?:Binding,source?:SourceList)=>ReactNode
type Props={
  scopes:Scopes,active?:string,busy:boolean,select:(id:string)=>void,query:string
}
type Menu=Omit<Props,'query'>&{
  source?:SourceList;chats:Chat[],chatId?:string,lockedChat?:string,openChat:(id:string)=>void,home?:InboxDesk,
  changeProject:(id?:string)=>Promise<void>;center?:boolean;showCenter?:(id:string)=>void
  showHome:()=>void,overview:boolean,unread:number,reminders:()=>void,returning:boolean
  briefing:boolean,returnBrief?:()=>void
}
type NavFilter='all'|'chat'|'project'

/** 仅读取侧栏名称和稳定编号。组织页已有当前清单，返回个人页时重读，绝不通过打开所有项目来填导航。 */
export function useScopes(enabled:boolean,inside:boolean) {
  const [scopes,set]=useState<Scopes>([])
  useEffect(()=>{
    if (!enabled||inside) return
    let active=''
    /** 用户切换页面或项目清单失效时只接受最后一份目录，不能借旧响应重新选中项目。 */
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
function ScopeLinks({scopes,select,busy,active,query}:Props) {
  const keyword=query.trim().toLowerCase()
  return <>{(['project','team'] as const).map(kind=>{
    const all=scopes.filter(row=>row.kind===kind)
    const list=keyword?all.filter(row=>row.name.toLowerCase().includes(keyword)):all
    if (!list.length&&(kind==='team'||keyword||window.bandi.tools)) return null
    return <div key={kind}><div className="sub">{kind==='team'?'团队':window.bandi.tools?'组织项目':'项目'}</div>
      {list.map(item=><button className={'nav'+(active===item.id?' active':'')} key={item.id} disabled={busy}
        data-scope-id={item.id} onClick={()=>select(item.id)}>
        <span className={'navBadge '+(kind==='project'?'proj':'team')}>{kind==='project'?<Folder/>:<Users/>}</span>
        <span className="flex">{item.name}{all.some(other=>other.name===item.name&&other.id!==item.id)&&' · '+item.id.slice(-6)}</span>
      </button>)}
      {!list.length&&<p className="navEmpty mute">暂无项目</p>}
    </div>
  })}</>
}

// 位置只属于当前窗口的导航。切换中栏时保留左侧滚动位置，不将其他项目的表单或输入留在页面上。
let lastTop=0

/** 主窗采用 Mira 极窄图标轨（#efeff0）+ 搜索筛选列表（#f7f7f8）+ 左下角白色状态底卡结构。 */
export function WorkspaceNav(props:Menu) {
  const {busy,chats,chatId,openChat,scopes,active,select,home,showHome,overview,returning}=props
  const root=useRef<HTMLElement>(null)
  const [query,setQuery]=useState('')
  const [filter,setFilter]=useState<NavFilter>('all')
  const personal=scopes.find(scope=>scope.kind==='personal')
  const pending=props.briefing?undefined:home?.view?.pending
  const keyword=query.trim().toLowerCase()
  const primaryChat=chats[0]
  const inChat=!overview&&!active
  const inOrg=!!active
  const showChats=filter==='all'||filter==='chat'
  const showProjects=filter==='all'||filter==='project'
  const visibleChats=chats.filter(c=>!c.project).map(chat=>window.bandi.tools&&chat.title==='资料 Bot'?
    {...chat,title:'资料整理'}:chat).filter(chat=>chat.title.toLowerCase().includes(keyword))
  const projects=chats.filter(c=>c.project)
  const byProject=new Map<string,AgentTask[]>()
  for(const task of props.source?.tasks??[]) {
    if(task.closed)continue
    const rows=byProject.get(task.project)??[]
    rows.push(task)
    byProject.set(task.project,rows)
  }
  const projectMatches=(chat:Chat)=>chat.title.toLowerCase().includes(keyword)||chat.project?.path.toLowerCase().includes(keyword)
  const taskMatches=(task:AgentTask)=>task.title.toLowerCase().includes(keyword)
  const visibleProjects=projects.filter(chat=>projectMatches(chat)||byProject.get(chat.chatId)?.some(taskMatches))
  const projectCount=projects.length+scopes.filter(s=>s.kind==='project').length
  const [problem,setProblem]=useState('')
  /** 通过 changeProject 添加目录或移除 id（可选 string）所指的聊天。失败时在项目列表显示提示。 */
  async function changeProject(id?:string) {
    setProblem('')
    try {
      await props.changeProject(id)
      if(!id)setQuery('')
    } catch(error){setProblem(error instanceof Error?error.message:'项目操作失败，请重试。')}
  }
  const hasVisibleProjects=scopes.some(s=>(s.kind==='project'||s.kind==='team')&&(!keyword||s.name.toLowerCase().includes(keyword)))
  const showOrgBtn=!keyword||'ai 组织'.includes(keyword)

  useLayoutEffect(()=>{
    const nav=root.current!
    nav.scrollTop=lastTop
    return ()=>{lastTop=nav.scrollTop}
  },[])
  useLayoutEffect(()=>{
    root.current?.querySelector('.nav.active')?.scrollIntoView({block:'nearest'})
  },[active,chatId,overview,scopes.length])

  return <>
    {/* 左侧极窄快捷图标轨（Mira 精确底色 #efeff0） */}
    <div role="toolbar" aria-orientation="vertical" className="iconRail" aria-label="快捷导轨">
      <button className={'railBtn'+(inChat?' active':'')} title="主会话与对话" aria-label="快捷进入对话"
        disabled={busy||!primaryChat||(!!props.lockedChat&&props.lockedChat!==primaryChat.chatId)}
        onClick={()=>primaryChat&&openChat(primaryChat.chatId)}>
        <MessageSquare/>
      </button>
      {home&&<button className={'railBtn'+(overview?' active':'')} title="工作总览" aria-label="快捷进入总览"
        disabled={busy} onClick={showHome}>
        <LayoutList/>
        {pending!==undefined&&pending>0&&<span className="railBadge">{pending>99?'99':pending}</span>}
      </button>}
      <button className={'railBtn'+(inOrg?' active':'')} title="AI 组织与项目" aria-label="快捷进入组织"
        disabled={busy||!personal} onClick={()=>personal&&select(personal.id)}>
        <Users/>
      </button>
      <div className="railBottom">
        {home&&!props.briefing&&<button className="railBtn" title="通知记录" aria-label="快捷查看通知"
          disabled={busy} onClick={props.reminders}>
          <Bell/>
          {props.unread>0&&<span className="railBadge">{props.unread>99?'99':props.unread}</span>}
        </button>}
      </div>
    </div>

    <nav className="side col workspaceNav" ref={root} aria-label="工作空间">
      {/* Mira 极简头部：大标题 + 绿色在线状态点 */}
      <div className="scope col">
        <div className="spread">
          <b>个人空间</b>
          {home&&!props.briefing&&<button className="navBell center" title="通知记录" aria-label="通知记录" disabled={busy}
            data-unread={props.unread>0} onClick={props.reminders}><Bell/></button>}
        </div>
        <div className="scopeMeta"><span className="scopeDot"/>本机已连接</div>
      </div>

      {/* Mira 实测圆角搜索框（#e7e7e8） */}
      <div className="navSearchWrap sidebarSearch">
        <Search className="navSearchIcon" aria-hidden="true"/>
        <input type="search" className="navSearch" aria-label="筛选会话或项目" placeholder={props.source?'搜索项目、任务或会话':'搜索会话或项目'}
          value={query} onChange={e=>setQuery(e.target.value)}/>
      </div>

      {/* Mira 胶囊筛选（选中态群青蓝 #3f5aad） */}
      <div className="navFilterTabs row" role="group" aria-label="侧栏视图筛选">
        <button className={'navFilterTab'+(filter==='all'?' active':'')} onClick={()=>setFilter('all')}>全部</button>
        <button className={'navFilterTab'+(filter==='chat'?' active':'')} onClick={()=>setFilter('chat')}>会话</button>
        <button className={'navFilterTab'+(filter==='project'?' active':'')} onClick={()=>setFilter('project')}>项目</button>
      </div>

      {showChats&&visibleChats.map((chat,index)=>{
        const isFirst=!keyword&&index===0||primaryChat?.chatId===chat.chatId
        return <div key={chat.chatId}>
          <button className={'nav'+(chat.chatId===chatId&&!props.center?' active':'')}
            disabled={busy||!!props.lockedChat&&props.lockedChat!==chat.chatId} onClick={()=>openChat(chat.chatId)}>
            {!isFirst?<span className="avatar"><img src={avatar} alt=""/></span>:
              <span className="navBadge chat"><MessageSquare/></span>}
            <span className="flex">{chat.title}</span></button>
          {isFirst&&props.showCenter&&!keyword&&<button className={'nav'+(props.center?' active':'')} disabled={busy||!!props.lockedChat}
            onClick={()=>props.showCenter?.(chat.chatId)}><span className="navBadge inbox"><LayoutList/></span><span className="flex">任务中心</span></button>}
          {isFirst&&props.source&&!keyword&&<button className="nav" disabled={busy} onClick={props.source.history}>
            <span className="navBadge inbox"><History/></span><span className="flex">Bot 对话记录</span></button>}
          {isFirst&&home&&!keyword&&<>
            <div className="navInbox row">
              <button aria-label="工作总览" className={'nav flex'+(overview?' active':'')} disabled={busy}
                onClick={showHome}><span className="navBadge inbox"><LayoutList/></span><span className="flex">工作总览</span>
                {pending!==undefined&&pending>0&&<span className="pill">{pending}</span>}</button>
            </div>
            {props.returnBrief&&<button className="link row navNext" disabled={busy} onClick={props.returnBrief}>返回简报<ChevronRight/></button>}
            {returning?<button disabled={busy} className="link row navNext" onClick={showHome}>返回总览<ChevronRight/></button>:
              !overview&&!!pending&&<button className="link row navNext" disabled={busy||home.busy}
                onClick={home.next}>查看下一项<ChevronRight/></button>}
          </>}
          {isFirst&&!keyword&&visibleChats.length>1&&<div className="sub">{window.bandi.tools?'资料工具':'常用 Bot'}</div>}
        </div>
      })}

      {showProjects&&window.bandi.tools&&<>
        <div className="sub spread">本地项目
          <button className="link row projectAdd" disabled={busy||!!props.lockedChat} aria-label="添加项目"
            onClick={()=>void changeProject()}><Plus/>添加项目</button>
        </div>
        {problem&&<p className="navEmpty warm" role="alert">{problem}</p>}
        {visibleProjects.map(({chatId:id,title,project})=><div key={id}><div className="row localProject">
          <button className={'nav flex'+(id===chatId?' active':'')} title={project?.path}
            disabled={busy||!!props.lockedChat} onClick={()=>openChat(id)}>
            <span className="navBadge proj"><Folder/></span><span className="flex">{title}
              {projects.some(other=>other.title===title&&other.chatId!==id)&&<small dir="rtl"><bdi dir="ltr">{project?.path}</bdi></small>}</span>
          </button>
          <button className="center removeProject" title="从 OnCue 移除，保留磁盘文件" aria-label={'移除项目 '+title}
            disabled={busy||!!props.lockedChat} onClick={()=>void changeProject(id)}><X/></button>
        </div>
        {byProject.get(id)?.filter(task=>title.toLowerCase().includes(keyword)||taskMatches(task)).map(task=>
          <button key={task.id} className="sideItem" aria-pressed={props.source?.current===task.id} disabled={busy}
            title={task.title+' · '+task.status} onClick={()=>props.source?.open(task)}>
            <span className="statusDot" data-status={task.status} aria-label={task.status}/>
            <span className="flex">{task.title}</span>{task.choice&&<small className="engineMini">{turnHint(task.choice)}</small>}
          </button>)}
        </div>)}
      </>}
      {showProjects&&(showOrgBtn||hasVisibleProjects||!keyword)&&<div className="sub">{window.bandi.tools?'协作':'组织与项目'}</div>}
      {/* 侧栏改版后若把提议一同放入筛选分支，在途切到会话就无法停止。保留同一组件，由它区分闲置和在途。 */}
      {window.bandi.projectRun&&<ProjectRun request={window.bandi.projectRun} visible={showProjects&&!keyword}/>}
      {showProjects&&<>
        {showOrgBtn&&<button className={'nav'+(personal&&active===personal.id?' active':'')} disabled={busy||!personal}
          onClick={()=>personal&&select(personal.id)}><span className="navBadge org"><Users/></span><span className="flex">AI 组织</span></button>}
        <ScopeLinks scopes={scopes} select={select} busy={busy} active={active} query={query}/>
      </>}

      {keyword&&!visibleChats.length&&!visibleProjects.length&&!showOrgBtn&&!hasVisibleProjects&&
        <p className="navEmpty mute">没有匹配“{query}”的条目</p>}

      {/* Mira 左下角白色圆角状态底卡：展示本机状态与退出应用 */}
      <div className="workspaceExit">
        <div className="sideStatusCard">
          <div className="spread sideStatusHead">
            <span>本机工作台</span>
            <small>{projectCount} 项目</small>
          </div>
          <div className="sideStatusBar" aria-hidden="true"><span/></div>
          <button className="nav exitBtn" disabled={busy} onClick={()=>void window.bandi.control('quit')}><LogOut/>退出应用</button>
        </div>
      </div>
    </nav>
  </>
}

import {useEffect,useId,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {Bell,BookOpen,ChevronRight,Columns3,Ellipsis,Folder,History,LayoutGrid,LayoutList,List,LogOut,MessageSquare,Plus,Search,Settings,SlidersHorizontal,Trash2,Users,X} from 'lucide-react'
import {ScheduleHints} from './SchedulingAdvice'
import {actorLabel,taskStatusLabel,type ProjectMember,type AgentView,agentRoles,turnHint,type AgentReply,type AgentPolicy,type AgentTask,type Job} from '../shared/agent'
import {ownerRoute} from '../shared/policy'
import type {ToolSettings} from '../shared/local'
import {boardTasks,projectTone,stageOwner,type BoardTask,type BoardView} from './boardTasks'
import {RoleAvatar,roleLabel} from './RoleAvatar'
import {projectChoices,projectLabel} from './CommandPalette'
import type {Chat} from '../desktop/records'
import type {OrgView} from '../shared/org'
import type {InboxDesk} from './useInbox'
import {ProjectRun} from './ProjectRun'
import avatar from './bot.svg'
import './workspaceNav.css'

type Scopes=OrgView['scopes']
type Binding={view:OrgView,busy:boolean,select:(id:string)=>void}
type SourceList={
  team?:ProjectMember[];owners?:AgentView['owners'];manageMembers?:(postId?:string)=>void
  tasks:AgentTask[];current?:string;open:(task:AgentTask)=>void;history:()=>void
  view?:BoardView;project?:string;jobs?:Job[];tools?:ToolSettings
  pendingMemory?:Record<string,number>;projectRoles?:AgentPolicy['roles'];onAdded?:(id:string)=>void;historyOpen?:boolean;onCenter?:()=>void
  advice?:(project:string,action:'list'|'clear')=>Promise<AgentReply>
  onMemory?:(project:string)=>void;onSettings?:(project:string)=>void;onTeam?:(role?:keyof typeof agentRoles)=>void;onView?:(view:BoardView,project?:string)=>void
}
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

/** 用 props（Menu，宿主导航与可选任务来源）返回本机工作台或原会话导航。 */
export function WorkspaceNav(props:Menu) {
  if(props.source?.onView)return <WorkbenchNav {...props} source={props.source}/>
  return <ChatNav {...props}/>
}

/** 依据 props（Menu，个人及组织范围）返回原会话、组织页的搜索和快捷入口。 */
function ChatNav(props:Menu) {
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
  const taskMatches=(task:AgentTask)=>[task.title,task.displayTitle].join(' ').toLowerCase().includes(keyword)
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
            <span className="flex">{task.displayTitle??task.title}</span>{task.choice&&<small className="engineMini">{turnHint(task.choice)}</small>}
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

const shortcuts=[['board','项目看板',Columns3],['chat','主会话',MessageSquare],['members','成员队列',List],['pending','待我确认',Bell]] as const

/** 用 label（string，本机项目显示名）、pending（可选 number，记忆候选数）、disabled（boolean）和三个操作回调渲染项目菜单。
 * 浏览器负责弹层的外围点击与 Esc 关闭。调用回调前收起菜单，防止关闭弹层把焦点从新窗口夺走。 */
function ProjectMenu({label,pending=0,disabled,open,memory,settings,remove}:{label:string;pending?:number;disabled:boolean;open:()=>void;memory?:()=>void;settings?:()=>void;remove:()=>void}) {
  const id=useId()
  const menu=useRef<HTMLDivElement>(null)
  const hint=pending>0?pending+' 条记忆待确认':undefined
  /** 先恢复触发按钮的焦点，再执行 action（无参回调，已绑定稳定项目编号）。 */
  function choose(action:()=>void) {
    menu.current?.hidePopover()
    action()
  }
  return <>
    <button className="projectMore boardIcon" aria-label={label+' 项目操作'} aria-description={hint} title={hint??'项目操作'} aria-haspopup="menu"
      disabled={disabled} popoverTarget={id}><Ellipsis/>{hint&&<small aria-hidden="true">{pending}</small>}</button>
    <div id={id} ref={menu} role="menu" className="projectMenu" aria-label={label+' 项目操作'} popover="auto"
      onToggle={event=>{if(event.newState==='open')menu.current?.querySelector('button')?.focus()}}
      onKeyDown={event=>{
        if(event.key==='Escape')event.stopPropagation()
        if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return
        event.preventDefault()
        const buttons=[...event.currentTarget.querySelectorAll('button')]
        const index=buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next=event.key==='ArrowDown'?index+1:index-1
        const target=event.key==='Home'?0:event.key==='End'?buttons.length-1:(next+buttons.length)%buttons.length
        buttons[target].focus()
      }}>
      {memory&&<button role="menuitem" aria-description={hint} className="row" onClick={()=>choose(memory)}><BookOpen/>管理灵魂与记忆</button>}
      {settings&&<button role="menuitem" className="row" onClick={()=>choose(settings)}><Settings/>项目设置</button>}
      <button role="menuitem" className="row" onClick={()=>choose(open)}><Folder/>打开项目会话</button>
      <hr/>
      <button role="menuitem" className="row remove" title="移除关联并关闭定时检查，保留磁盘文件" onClick={()=>choose(remove)}><Trash2/>移除项目</button>
    </div>
  </>
}

/** 按任职匹配实时阶段。同一公共成员在不同项目分行展示，人数按身份统计。 */
function TeamGroup({rows,source,busy,projects}:{rows:BoardTask[];source:SourceList;busy:boolean;projects:ReturnType<typeof projectChoices>}) {
  const [expanded,setExpanded]=useState(false)
  const id=useId()
  const current=rows.filter(row=>row.column!=='已完成'&&!['已取消','已停止'].includes(row.task.status))
  const running=source.jobs?.filter(job=>job.state==='running'&&!job.approvals.length&&(!source.project||job.project===source.project))
    .map(job=>({...job,...stageOwner(job)}))??[]
  // 尚未关联目录或读取旧版快照时，仍可从九个岗位模板进入全局配置。
  const roster=source.team?.length?source.team.map(person=>({person,role:person.roles[0]})):
    (Object.keys(agentRoles) as (keyof typeof agentRoles)[]).map(role=>({role,person:undefined}))
  const members=roster.map(({person,role})=>{
    const member=person?actorLabel(person):agentRoles[role]
    const owned=current.filter(row=>person?row.actor?.postId===person.postId:row.member===member)
    const entry=owned.find(row=>row.working)??owned[0]
    const job=running.find(item=>person?item.actor?.postId===person.postId:roleLabel(item.role)===member)
    const legacy=role==='owner'?ownerRoute(source.projectRoles,source.tools?.roles):source.tools?.roles[role]
    const route=[source.projectRoles?.[role],person?.route,legacy].find(value=>value?.engine)
    const configured=route?.engine||source.tools?.choice
    const engine=job?.engine||entry?.engine||configured||'自动'
    const unavailable=!job&&!entry&&configured&&configured!=='relay'&&!source.tools?.versions[configured]
    const project=person&&projects.get(person.project)
    const duties=person&&(person.roles.map(key=>agentRoles[key]).join('、')||'待分工')
    const idle=unavailable?'未检测到客户端':duties||route?.model||'空闲'
    const status=job?.phase||(entry?entry.task.status+' · '+(entry.task.displayTitle??entry.task.title):idle)
    const detail=project?projectLabel(project)+' · '+status:status
    const title=[engine,job?.model||route?.model,detail].filter(Boolean).join(' · ')
    const settings=person?()=>source.manageMembers?.(person.postId):source.onTeam&&(()=>source.onTeam?.(role))
    return {key:person?.postId??role,identity:person?.botId??role,member,entry,settings,title,unavailable,engine,detail,
      working:!!job||!!entry?.working,role:job?.actor?.role??entry?.actor?.role??role}
  })
  const active=members.filter(row=>row.working)
  const count=(items:typeof members)=>new Set(items.map(row=>row.identity)).size
  const manage=source.team?.length?source.manageMembers:source.onTeam
  return <section className="cueSection teamGroup">
    <div className="spread">
      <button className="row cueToggle" aria-label="我的班底" aria-expanded={expanded} aria-controls={id} onClick={()=>setExpanded(!expanded)}>
        我的班底 <small>{count(members)}</small><ChevronRight/>
      </button>
      {manage&&<button className="row cueManage" aria-label="班底管理" aria-haspopup="dialog" disabled={busy} onClick={()=>manage()}>
        <SlidersHorizontal/>管理</button>}
    </div>
    {!expanded&&<button className="teamSummary spread" aria-label="展开班底" onClick={()=>setExpanded(true)}>
      <span className="row">{(active.length?active:members).slice(0,3).map(({key,role})=>
        <RoleAvatar key={key} role={role} size={active.length?38:29} working={active.length>0}/>)}</span>
      <small>{active.length?count(active)+' 人工作中':'当前空闲'}</small>
    </button>}
    <div id={id} hidden={!expanded}>{expanded&&members.map(({key,member,role,working,settings,entry,engine,unavailable,title,detail})=>
      <div className="teamEntry row" key={key}>
        <button className="teamMember row flex" disabled={busy||!entry&&!settings} title={title}
          onClick={()=>entry?source.open(entry.task):settings?.()}>
          <RoleAvatar role={role} size={working?42:36} working={working}/>
          <span className="flex"><span className="spread"><b>{member}</b><small>{engine}</small></span>
            <small className={unavailable?'warm':''}>{detail}</small></span>
        </button>
        {settings&&<button className="boardIcon teamSettings" aria-label={'设置'+member} title={'设置'+member}
          aria-haspopup="dialog" disabled={busy} onClick={settings}><Settings/></button>}
      </div>)}
    </div>
  </section>
}

/** 展示 project（string 项目编号）和 label（含同名消歧）的负责人。group 是本项目 AgentTask[]，pending 是待处理编号集合。source 提供当前视图和操作，busy 锁定导航。
 * 展开时向宿主查询当前项目的建议，优先显示用户聚焦项，其次显示待确认或活动任务。返回原生可折叠区域。 */
function ProjectOwner({project,label,group,pending,source,busy}:{project:string;label:string;group:AgentTask[];pending:Set<string>;source:SourceList;busy:boolean}) {
  const [advice,setAdvice]=useState<AgentReply['advice']>()
  const [problem,setProblem]=useState('')
  const generation=useRef(0)
  /** 按 action（查询或清除）刷新建议，返回 Promise<boolean>。旧响应不覆盖较新的清除结果。 */
  async function refresh(action:'list'|'clear') {
    const request=++generation.current
    const result=await source.advice?.(project,action)
    if(request!==generation.current||!result)return false
    setProblem(result.error??'')
    setAdvice(result.advice)
    return !!result.advice
  }
  const waiting=group.filter(task=>task.status==='待确认'||pending.has(task.id))
  const running=group.filter(task=>task.active&&task.status!=='待确认')
  const task=group.find(item=>item.id===source.current)??waiting[0]??running[0]??group[0]
  const status=task?.decision?.failure?'验收未通过':waiting.length?waiting.length+' 待处理':running.length?running.length+' 执行中':'空闲'
  const plan=task?.coordination
  const owner=source.owners?.[project]
  const working=running.some(item=>item.role===agentRoles.owner&&(!owner||item.actor?.postId===owner.postId))
  return <details className="projectOwner" onToggle={event=>{
    if(event.target===event.currentTarget&&event.currentTarget.open)void refresh('list')
  }}>
    <summary className="row" aria-label={label+' 项目负责人'}>
      <RoleAvatar role="owner" size={22} working={working}/><span className="flex">项目负责人{owner&&' · '+owner.name}</span>
      <small className={waiting.length?'warm':''}>{status}</small><ChevronRight size={13}/>
    </summary>
    <div className="ownerOverview">
      {task?<>
        <div className="spread ownerTaskRow">
          <button className="link" disabled={busy} onClick={()=>source.open(task)}>{task.displayTitle??task.title}</button>
          <small>{task.deliveryStage||taskStatusLabel(task)}</small>
        </div>
        {plan?.source==='owner'&&<p>负责人安排 · {plan.role==='owner'?'直接处理':agentRoles[plan.role]}<br/>{plan.reason}</p>}
      </>:<p>可在主会话交代第一项任务。</p>}
      {source.onTeam&&<button className="link" disabled={busy} onClick={()=>source.onTeam?.('owner')}>班底模型与提示词</button>}
      {problem&&<small role="alert">{problem}</small>}
      {advice&&<ScheduleHints advice={advice} clear={()=>refresh('clear')}/>}
    </div>
  </details>
}

/** 返回常驻导航。props（Menu 与 SourceList）中的目录、回合及任务均来自当前工作空间，菜单按聊天编号寻址。
 * 项目行筛选看板；进入独立项目走原会话切换，以保留草稿保存和订阅核验。 */
function WorkbenchNav(props:Menu&{source:SourceList}) {
  const {source,chats,scopes,busy,openChat,home,showHome}=props
  const {tasks,jobs=[],project='',view='chat',onView}=source
  const [folded,fold]=useState(false)
  const [problem,setProblem]=useState('')
  const projects=projectChoices(chats)
  const primary=chats[0]
  const personal=scopes.find(scope=>scope.kind==='personal')
  const {rows,decisions,requests}=boardTasks(tasks,jobs)
  const pendingTasks=new Set(decisions.map(row=>row.task.id))
  const scoped=project?rows.filter(row=>row.task.project===project):rows
  const pending=decisions.filter(row=>!project||row.task.project===project).length+
    requests.filter(row=>!project||row.job.project===project).length
  const byProject=new Map<string,AgentTask[]>()
  for(const task of tasks) {
    const group=byProject.get(task.project)??[]
    group.push(task)
    byProject.set(task.project,group)
  }
  const locked=busy||!!props.lockedChat
  const listing=view==='chat'?'board':view
  const activeView=props.center||source.historyOpen?undefined:view
  const id=useId()
  const projectList=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    projectList.current?.querySelector('.localProject .active')?.scrollIntoView({block:'nearest'})
  },[project,projects.size,folded])
  /** 添加目录或按 target（可选 string，项目编号）调用原宿主移除确认。取消时保持订阅和筛选。 */
  async function changeProject(target?:string) {
    setProblem('')
    try {
      await props.changeProject(target)
      if(!target)fold(false)
    }catch(error){setProblem(error instanceof Error?error.message:'项目操作失败，请重试。')}
  }
  return <nav className="side col workspaceNav cueNav" aria-label="工作空间">
    <div className="cueBrand row"><span aria-hidden="true">{[0,60,120,180,240,300].map(angle=><i key={angle} style={{transform:'rotate('+angle+'deg)'}}/>)}</span>OnCue</div>
    <div className="cueNavMain">
      {shortcuts.map(([target,label,Icon])=><button key={target} className={'nav'+(activeView===target?' active':'')}
        aria-label={label} aria-current={activeView===target?'page':undefined} disabled={busy}
        onClick={()=>onView?.(target,target==='chat'?'':project)}>
        <Icon/>{label}{target==='pending'&&<small className="pendingCount">{pending}</small>}
      </button>)}
      <button className={'nav'+(source.historyOpen?' active':'')} aria-current={source.historyOpen?'page':undefined} disabled={busy} onClick={source.history}><History/>Bot 对话记录</button>
    </div>
    <section className="cueSection" aria-label="项目">
      <div className="spread">
        <button className="row cueToggle" aria-expanded={!folded} aria-controls={id} onClick={()=>fold(!folded)}>项目<ChevronRight/></button>
        <button className="row cueManage projectAdd" disabled={locked} onClick={()=>void changeProject()}><Plus/>添加项目</button>
      </div>
      {problem&&<p className="navEmpty warm" role="alert">{problem}</p>}
      <div id={id} ref={projectList} hidden={folded} className="cueProjects">
        <button className={'nav allProjects'+(!project?' active':'')} disabled={busy} aria-pressed={!project} aria-label="全部项目"
          onClick={()=>onView?.(listing,'')}><LayoutGrid/><span className="flex">全部项目</span><small>{tasks.length}</small></button>
        {[...projects].map(([key,choice])=>{
          const label=projectLabel(choice)
          const group=byProject.get(key)??[]
          const current=group.filter(task=>!task.closed)
          return <div className="cueProject" key={key}>
            <div className="row localProject">
              <button className={'nav flex'+(project===key?' active':'')} title={choice.path} disabled={busy}
                aria-pressed={project===key} aria-label={label} onClick={()=>onView?.(listing,key)}>
                <i className="repoDot" style={{background:projectTone(key)}}/><span className="flex">{choice.title}
                  {choice.duplicate&&<small dir="rtl"><bdi dir="ltr">{choice.path}</bdi></small>}</span><small>{group.length}</small>
              </button>
              <ProjectMenu label={label} pending={source.pendingMemory?.[key]} disabled={locked} open={()=>openChat(key)} remove={()=>void changeProject(key)}
                memory={source.onMemory?()=>source.onMemory?.(key):undefined}
                settings={source.onSettings?()=>source.onSettings?.(key):undefined}/>
            </div>
            <ProjectOwner project={key} label={label} group={group} pending={pendingTasks} source={source} busy={busy}/>
            {current.slice(0,3).map(task=><button key={task.id} className="sideItem" aria-pressed={activeView==='chat'&&source.current===task.id} disabled={busy}
              title={task.title+' · '+task.status} onClick={()=>source.open(task)}>
              <span className="statusDot" data-status={task.status} aria-label={task.status}/><span className="flex">{task.displayTitle??task.title}</span>
            </button>)}
            {current.length>3&&<button className="link moreTasks" disabled={busy} onClick={()=>onView?.('board',key)}>全部 {group.length} 项任务</button>}
          </div>
        })}
      </div>
    </section>
    <TeamGroup projects={projects} source={source} rows={scoped} busy={busy}/>
    <div className="cueSection cueNavExtra">
      {window.bandi.projectRun&&<ProjectRun request={window.bandi.projectRun} visible/>}
      <details open={props.center||!!props.unread}><summary>更多工具{props.unread>0?' · '+props.unread:''}</summary>
        {primary&&props.showCenter&&<button className={props.center?"nav active":"nav"} disabled={locked} onClick={()=>{
          source.onCenter?.()
          props.showCenter?.(primary.chatId)
        }}><LayoutList/>任务中心</button>}
        {home&&<button className="nav" disabled={busy} onClick={showHome}><LayoutGrid/>工作总览</button>}
        {home&&<button className="nav" disabled={busy} onClick={props.reminders}><Bell/>通知记录{props.unread>0&&<small>{props.unread}</small>}</button>}
        {!!home?.view?.pending&&<button className="nav" disabled={busy||home.busy} onClick={home.next}>查看下一项<ChevronRight/></button>}
        {chats.filter(chat=>!chat.project&&chat!==primary).map(chat=><button className="nav" key={chat.chatId}
          disabled={busy||!!props.lockedChat&&props.lockedChat!==chat.chatId} onClick={()=>openChat(chat.chatId)}>
          <BookOpen/>{chat.title==='资料 Bot'?'资料整理':chat.title}</button>)}
        {personal&&<button className="nav" disabled={busy} onClick={()=>props.select(personal.id)}><Users/>AI 组织</button>}
        <ScopeLinks scopes={scopes} select={props.select} busy={busy} query=""/>
        <button className="nav" disabled={busy} onClick={()=>void window.bandi.control('quit')}><LogOut/>退出应用</button>
      </details>
    </div>
  </nav>
}

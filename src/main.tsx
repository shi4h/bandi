import {lazy,Suspense,useEffect,useRef,useState,type ReactNode} from 'react'
import {useEngineSettings} from './EngineSettings'
import {useDraftLineBreak} from './useDraftLineBreak'
import {AgentBoard,mainProject} from './AgentBoard'
import {turnHint,type AgentStart} from '../shared/agent'
import {chatTarget,cliEngines,roleLabels,workRoles,type ToolSettings,type CliEngine} from '../shared/local'
import {createRoot} from 'react-dom/client'
import {ArrowUp,ChevronRight,Folder,Files,MessageSquare,Minus,Moon,PanelRight,RefreshCw,ShieldCheck,Square,Sun,UserRound,X} from 'lucide-react'
import {useWorkspace} from './useWorkspace'
import {protectDrafts} from './useExitDrafts'
import {ReviewPanel} from './ReviewPanel'
import {CodexVerification} from './CodexVerification'
import {MemoryList} from './MemoryPanel'
import {History} from './History'
import {Materials} from './Materials'
import {Organization} from './Organization'
import {useWorkbench} from './useWorkbench'
import {InboxPage} from './InboxPage'
import {BriefPage} from './BriefPage'
import {LeadTasks} from './LeadTasks'
import {PlanSpace,PlanTools,unsavedReplies} from './PlanSpace'
import {unsavedQueue} from './QueueDetails'
import {unconfirmedQueue} from './useQueue'
import {useThemeMode,type ThemeMode} from './themeMode'
import type {TaskCard} from '../shared/leadTasks'
import logo from './logo.svg'
import bandiLogo from './bandi.svg'
import avatar from './bot.svg'
import './theme.css'
import './workspace.css'

type Workspace=ReturnType<typeof useWorkspace>
// 原生工作台共用任务板，Windows 目录只可经选框取得，不给草稿路径赋予任何项目权限。
const nativeWindows=!!window.bandi.tools&&!window.bandi.nativeWindowControls
const managerLabel=nativeWindows?'班底总管':'OnCue 总管'
const CheckoutPage=lazy(()=>import('./CheckoutPage'))

/** 按 size（number，像素）返回头像。main（boolean）标记通用问答，独立联系人使用自己的图标。 */
function Avatar({size=34,main=false}:{size?:number;main?:boolean}) {
  if (main) return <span className="avatar assistantIcon" style={{width:size,height:size}}><MessageSquare/></span>
  return <span className="avatar" style={{width:size,height:size}}><img src={avatar} alt=""/></span>
}

/** 返回标题栏元素，展示范围 scope（string）、theme（ThemeMode）及可选 settings（ReactNode）。点击主题调用 onToggleTheme（无参回调）。 */
function Bar({scope,theme,onToggleTheme,settings}:{scope:string;theme:ThemeMode;onToggleTheme:()=>void;settings?:ReactNode}) {
  const native=window.bandi.nativeWindowControls
  return <header className={native?'bar mac':'bar'}><div className="row brand"><img src={native?logo:bandiLogo} alt=""/>{native?'OnCue':'班底'}</div>
    <span className="vline"/><div className="row trail flex">工作空间 <ChevronRight/><span>{scope}</span></div>
    <div className="row barActions">
      {settings}
      <button className="row themeBtn" aria-label="切换浅色或深色主题"
        title={theme==='light'?'当前为浅色模式，点击切换深色':'当前为深色模式，点击切换浅色'}
        onClick={onToggleTheme}>{theme==='light'?<Sun/>:<Moon/>}<span>{theme==='light'?'浅色':'深色'}</span></button>
      {!native&&<>
        <span className="vline"/>
        <button aria-label="最小化" onClick={()=>window.bandi.control('min')}><Minus/></button>
        <button aria-label="切换最大化" onClick={()=>window.bandi.control('max')}><Square/></button>
        <button className="winClose" aria-label="退出" title="关闭当前窗口" onClick={()=>window.bandi.control('quit')}><X/></button>
      </>}
    </div></header>
}

/** 显示 workspace（Workspace）当前项目的文件名列表，返回可搜索的详情区域。
 * 选择路径只修改问题草稿，close（可选函数）在小屏上收起详情，发送时由服务重新核实原件。 */
function ProjectPicker({workspace:w,close}:{workspace:Workspace;close?:()=>void}) {
  const [query,setQuery]=useState('')
  const files=w.projectPaths.filter(path=>path.toLowerCase().includes(query.trim().toLowerCase()))
  const draft=w.draft?.body??''
  return <section className="detailCard">
    <h3>项目文件</h3>
    <p className="explain projectPath" title={w.data?.project?.path}><bdi dir="ltr">{w.data?.project?.path}</bdi></p>
    <input className="navSearch fileSearch" type="search" aria-label="搜索项目文件" placeholder="搜索文件，点击加入问题"
      value={query} onChange={event=>setQuery(event.target.value)}/>
    <div className="projectChoices">
      {files.map(path=><button key={path} title={path} disabled={w.sending||w.switching||!!w.error||draft.length+path.length+2>64000}
        onClick={()=>{
          w.update({body:(draft?draft+' ':'')+path+' '})
          close?.()
          document.querySelector<HTMLTextAreaElement>('[aria-label="草稿"]')?.focus()
        }}>{path}</button>)}
      {!files.length&&<p className="small">{query?'列表中没有匹配项，可直接在问题中输入相对路径。':'尚未找到支持的源码或说明文件。'}</p>}
    </div>
  </section>
}

/** 根据 workspace 当前授权展示接收方。local 表示具备原生桥，target 是草稿意向，缺少客户端时隐藏旧默认值。 */
function Details({workspace:w,close,local,target}:{workspace:Workspace;close?:()=>void;local:boolean;target:ReturnType<typeof chatTarget>}) {
  const d=w.data
  const answering=window.bandi.tools&&w.history.items.find(item=>item.state==='running')
  const protectedChat=d?.isolation==='system'
  /** 复用本机的空对话创建和保稿流程。窄窗关闭当前详情再切换，原稿、附件和验证均不随新对话带入。 */
  function requireIsolation() {
    close?.()
    void w.newChat('system')
  }
  // 已进入资料问答就按右侧接收方发送。Windows 不从历史页借用上次的项目执行权限。
  const managed=!nativeWindows&&!protectedChat&&local&&!w.clientIssue&&w.mainChat&&!d?.project&&!d?.references.length&&!answering
  return <><div className="tabs spread"><b className="on">本次对话</b>
    {close&&<button aria-label="关闭详情" onClick={close}><X/></button>}</div>
    <div className="details">
      {d?.project&&<ProjectPicker key={d.chatId} workspace={w} close={close}/>}
      {local&&w.clientIssue&&!protectedChat?<section className="detailCard"><h3>本机草稿</h3>
        <p className="explain">{w.clientIssue}</p></section>:managed?<section className="detailCard"><h3>{managerLabel}</h3>
        <p className="explain">{nativeWindows?'从左侧添加项目，输入项目名交代任务。':'输入项目名或文件夹路径即可交代任务。'}手选资料后，仅按选区进行问答。</p></section>:<section className="detailCard">
        <h3>{protectedChat?'本机草稿':answering?'正在回答':'接收方'}</h3>
        {w.mainChat?<><div className="row"><Avatar main/><div><b>{answering?.engine||target.engine}</b>
          <div className="small">{answering?'本机客户端':target.role?roleLabels[target.role]:'通用助手'}</div></div></div>
          <p className="explain">{d?.project?'每次发送时自动读取项目说明、入口和相关源码。可在问题里写相对路径，优先读取指定文件。':
            '在左侧添加本地项目后，就能直接问代码。单次引用可用输入框上方的“引用项目”。'}</p></>:d&&<><div className="row"><Avatar/><div><b>{d.bot}</b><div className="small">{d.scope} · 资料整理</div></div></div>
          <p className="explain">{d.description}。</p></>}
        {d&&<><div className="pair"><span className="field">默认引擎</span>{d.defaultEngine}</div>
          <div className="pair"><span className="field">{answering?'下一题引擎':'本次引擎'}</span>{target.engine}</div>
          {target.role&&<div className="pair"><span className="field">{answering?'下一题模型':'指定模型'}</span>{target.model||'客户端默认'}</div>}
          <div className="pair"><span className="field">有效权限</span>{protectedChat?'仅本地核对':local?'本机客户端问答':w.delivery?'本题只读问答':
            window.bandi.codex?'逐题核对后只读':'仅本地预览'}</div>
          <div className="small detailMeta">{w.mainChat?'每题独立会话':'资料整理 v'+d.skillRevision+' · 任职 v'+d.permission} · 跨会话记忆关闭</div></>}
      </section>}
      {(!d?.project||!!d.references.length)&&<section className="detailCard">
        <h3>{d?.project?'额外资料':'引用资料'}</h3>{d?.references.length?d.references.map(ref=>
          <div className="reference" key={ref.id}><b>{ref.name}</b><div className="small">{ref.location} · {ref.version.slice(0,10)}</div>
            {ref.error&&<span className="warm">{ref.error}</span>}</div>):<p className="mute">尚未选择资料</p>}
      </section>}
      {/* 专用进程隔离了 PATH，沿用普通窗口的入口探测会让已实测的引擎同时显示未检测到。 */}
      <section className="detailCard">
        {protectedChat?<><h3>需要系统级隔离</h3>
          <p className="explain">尚未验证目录和网络隔离。本对话保留原要求，切换引擎不会开放发送。</p></>:
          local?<><h3>本机客户端</h3><p className="explain">使用客户端自己的登录和模型配置。可在右上角设置中更换默认引擎。</p></>:window.bandi.codex?<><h3>执行引擎</h3>
          <p className="explain">本机已选第三方 Codex。请在输入框上方查看验证状态。</p>
          {/* 严格要求只在本人新建的对话上成立。用详情卡说明当前限制，不在原对话无声更换策略。 */}
          {d?.isolation==='personal'&&w.memorySelection&&<div className="detailMeta">
            <button className="link" disabled={w.busy||!!w.error||w.running} onClick={requireIsolation}>新建对话并要求系统级隔离</button>
            <p className="small">暂时只能在本机保稿和核对，不会带入当前内容。</p>
          </div>}</>:<>
        <div className="spread"><h3>执行引擎</h3>
          <button className="link row" disabled={w.busy||!!w.error} onClick={()=>w.open(d)}><RefreshCw/>重新检测</button></div>
        {(['Codex','Antigravity'] as const).map(name=><div className="pair spread" key={name}>{name}
          <span className="pill a">{w.busy?'检查中':d?.tools[name]??'未知'}</span></div>)}
        <p className="explain">{d&&new Date(d.tools.checked).toLocaleTimeString()} · 仅检查本机命令入口</p></>}
        {/* 两种隔离等级不能挤成同一行链接。先交代当前等级，再按独立按钮明确新建范围。 */}
        {nativeWindows&&d&&<div className="detailMeta chatActions">
          <button className="link" disabled={w.busy||!!w.error||w.running} onClick={()=>{close?.();void w.newChat()}}>新建空白对话</button>
          {!protectedChat&&<button className="link" disabled={w.busy||!!w.error||w.running} onClick={requireIsolation}>新建对话并要求系统级隔离</button>}
        </div>}
        {w.delivery?<div className="reference"><b>本题接收方</b><div>{w.delivery.recipient}</div>
          <div className="small">{w.delivery.model} · {w.delivery.version}</div></div>:
          !local&&!window.bandi.codex&&<details><summary>如何核对发送条件？</summary>未检测到工具时，请检查安装和 PATH。核对发送内容时会检查当前目标、范围权限和记忆隔离。</details>}
      </section>
      <div className="scopeNote"><ShieldCheck/>{protectedChat?'仅保存本机草稿。不会启动验证或把本对话发给引擎。':managed?'项目任务沿用项目设置和当前任务分工。':local?'每题使用独立临时目录。请核对接收方和选区，客户端可能保留本次记录。':'发送前需核对接收方和本次选区。禁用写文件和命令，未验证系统级目录与网络隔离。'}</div>
    </div></>
}

/** 只在个人主会话显示本机任务摘要。窗口切出、任务版号或任职变化后重查，不进入模型输入。 */
function useTaskCards(visible:boolean,epoch:number) {
  const [cards,setCards]=useState<TaskCard[]>([])
  useEffect(()=>{
    const query=window.organization
    // 后台刷新时先清空整列会让下方按钮在按下和松开间移位。离开、授权变化及读取失败仍立即撤下旧卡。
    if (!visible||!query) {setCards([]);return}
    let active=''
    /** 用请求号区分失效通知前后的结果，失败时保留个人聊天，不显示过时的联系人。 */
    function load(background=false){
      const requestId=crypto.randomUUID()
      active=requestId
      // 普通排队更新不卸载用户正在查看的卡。只有权限变化或无法复查才撤下旧详情。
      if (!background) setCards([])
      void query!({op:'hub',requestId}).then(reply=>{
        if (active===requestId) setCards(reply.requestId===requestId&&!reply.error?reply.cards??[]:[])
      }).catch(()=>{if (active===requestId) setCards([])})
    }
    const release=window.onOrgChange?.((_id,keepPlan)=>load(keepPlan===true))
    const releaseQueue=window.onQueueChange?.(()=>load(true))
    load(true)
    return ()=>{active='';release?.();releaseQueue?.()}
  },[visible,epoch])
  return visible?cards:[]
}

/** 复用已验证的同窗文件页。workspace 只给出当前聊天登记，tools 决定任务板，navigation 为原导航。
 * 选择文件时保留任务板的未提交分工，切换聊天则由上层的聊天号销毁整页。 */
function AgentFrame({workspace:w,tools,navigation}:{workspace:Workspace;tools:ToolSettings;navigation:ReactNode}) {
  const data=w.data!,project=data.project
  const [browsing,browse]=useState(false)
  const [collapsed,collapse]=useState(false)
  const drawer=useRef<HTMLDialogElement>(null)
  const canRead=nativeWindows&&!!window.checkout&&!!project
  const files=browsing&&canRead&&!w.error&&!w.switching
  // 详情弹层只能属于当前目录。窗口放宽时立即收起，恢复 Mira 原有的右栏。
  useEffect(()=>{
    if(!files)return
    const media=matchMedia('(max-width:1120px)')
    const close=()=>{drawer.current?.close();collapse(false)}
    media.addEventListener('change',close)
    return ()=>media.removeEventListener('change',close)
  },[files])
  /** 仅在当前项目内选择详情展现方式，窄窗使用本页抽屉，宽窗收放右侧栏。 */
  function toggle() {
    if(matchMedia('(max-width:1120px)').matches)drawer.current?.showModal()
    else collapse(!collapsed)
  }
  // 文件协议修订从一开始。页面没有选择其他位置的权力，宿主会按订阅和目录身份重验每次请求。
  const id=data.chatId
  const view=files&&project?{scope:{id,name:data.title,revision:data.revision+1},
    resources:[{id,name:project.name,path:project.path,overlap:false,available:true}]}:undefined
  return <div className={'frame'+(files?' organization'+(collapsed?' collapsed':''):'')}>
    {navigation}
    <div style={{display:files?'none':'contents'}}>
      <AgentBoard workspace={w} tools={tools} questions={()=>w.setQuestions(id)}
        files={canRead?()=>{collapse(false);browse(true)}:undefined}/>
    </div>
    {view&&<Suspense fallback={<main className="center" role="status">正在打开文件…</main>}>
      <CheckoutPage key={id} view={view} initial={id} back={()=>browse(false)} drawer={drawer} details={toggle}/>
    </Suspense>}
  </div>
}

/** 按当前工作区、作用域和本机客户端能力显示主窗。核对页与任务板共用草稿，切换后不得改变资料的收件范围。 */
function App() {
  const w=useWorkspace(), d=w.data
  const {mode:theme,toggle:toggleTheme}=useThemeMode()
  const settings=useEngineSettings(w)
  // 工具桥代表原生工作台。旧偏好已失效或检测尚未返回时也留在本机，不能落入旧的验证和发送流程。
  const local=!!window.bandi.tools
  const automatic=local&&w.mainChat&&!d?.project
  const target=chatTarget(automatic?'':w.draft?.engine??'',d?.defaultEngine??'',local&&w.mainChat?settings.tools?.roles:undefined)
  const engine=target.engine
  const version=settings.tools?.versions[engine as CliEngine]
  /** 按 title（string）渲染当前页标题栏和全局引擎设置，返回 React 元素。 */
  const header=(title:string)=><><Bar scope={title} theme={theme} onToggleTheme={toggleTheme} settings={settings.button}/>{settings.panel}</>

  const dialog=useRef<HTMLDialogElement>(null)
  const [collapsed,setCollapsed]=useState(false)
  const {questions,setQuestions}=w
  // 引擎尚未选定或要求系统隔离时只保稿。按钮、回车及保存后排队的提交共用这一限制。
  const canWork=!!(local&&settings.tools&&!w.clientIssue&&w.mainChat&&d?.isolation!=='system')
  // Windows 从「资料与历史」删除最后一条引用时，原先会重新选中最近项目，误把普通问题变成项目任务。
  // 该页始终走个人问答并保留核对页，只有明确回到任务板才允许项目派发。Mac 沿用既有目录派发。
  const destination=!nativeWindows&&canWork&&automatic&&d&&!d.references.length?mainProject(w):undefined
  const blocked=w.clientIssue||w.pathIssue||!!(destination?.folder&&'error' in destination.folder)
  const command:AgentStart|undefined=destination?{kind:'start',project:destination.folder?'draft':destination.selected||'manager',
    role:'auto',engine:'',permission:'ask',fresh:false,worktree:false,test:false,review:false}:undefined
  const agent=canWork&&questions!==d?.chatId&&!w.running&&!w.review&&!d?.references.length
  const shell=useWorkbench(w)
  const {org,overview,nav,overlay}=shell
  const disabled=!!w.error||w.busy
  // 主会话清稿约半秒后会自动保存，原先连带禁用已入库草案，恰好按下按钮会丢失点击。
  // 仅允许独立的分工操作与个人草稿保存并行。切换、断线、主动发送及分工自身的在途保护保留。
  const planBusy=disabled&&!(nativeWindows&&w.saving&&!w.error&&!w.sending&&!w.switching)
  // 选好客户端后原来切换到另一套空项目列表，导致主会话无法跟进组织任务。两个视图订阅同一批工作卡。
  const [epoch,advance]=useState(0)
  const hub=(!agent||nativeWindows)&&!!window.organization&&!org&&!overview&&!shell.briefing&&!w.error&&!w.review&&
    !d?.project&&d?.title==='主会话'&&d.isolation!=='system'
  const cards=useTaskCards(hub,epoch)
  // 侧栏位置只在当前主窗内生效，重开或换聊天不恢复其他范围的记录。
  const taskPosition=useRef<{chat:string,task:string,offset:number}|undefined>(undefined)
  // 本地待办数含运行中的回答。失联后无法继续确认进度，才把这些尝试一并提示为待核实。
  const unknown=(d?.pending??0)-(w.running&&!w.error?1:0)
  // 视口回到三栏时关闭模态层，避免隐藏抽屉继续截获键盘。
  useEffect(()=>{
    const query=matchMedia('(max-width:1120px)')
    const resize=()=>{dialog.current?.close();setCollapsed(false)}
    query.addEventListener('change',resize)
    return ()=>query.removeEventListener('change',resize)
  },[])
  const scope=d?.scope??'个人空间'
  // 版本冲突时服务未打开任何工作空间，不能展示看似可用的入口或重试写入。
  if (w.incompatible) return <><div className="ambientBg" aria-hidden="true"/><div className="page">
    <Bar scope={scope} theme={theme} onToggleTheme={toggleTheme}/>
    <main className="center col flex"><h2 role="alert">{w.error}</h2>
      <button className="btn" onClick={()=>window.bandi.control('quit')}>关闭窗口</button>
    </main></div></>
  // 切换时移除原范围的全部详情，保留个人聊天的保存状态，避免跨范围复用草稿或附件。
  if (org&&window.organization) return <><div className="ambientBg" aria-hidden="true"/><div className="page">
    {header(shell.orgTitle)}
    <Organization key={shell.visit} entry={org.entry} initialScope={org.scopeId} restore={org.restore} createProject={org.createProject} tools={settings.tools}
      jump={org.jump} proof={org.proof} drafts={shell.drafts} nav={nav} back={shell.back} onScope={shell.setOrgTitle}/>{overlay}</div></>
  if (shell.briefing&&window.onInboxChange) return <><div className="ambientBg" aria-hidden="true"/><div className="page">
    {header('项目简报')}
    <BriefPage nav={nav()} desk={shell.brief} back={shell.showHome}/></div></>
  if (overview&&window.onInboxChange) return <><div className="ambientBg" aria-hidden="true"/><div className="page">
    {header('工作总览')}
    <InboxPage nav={nav()} desk={shell.desk} compare={shell.showBrief}/>{overlay}</div></>
  if(agent&&d&&settings.tools){
    const board=<AgentFrame key={d.chatId} workspace={w} tools={settings.tools} navigation={nav()}/>
    return <><div className="ambientBg" aria-hidden="true"/><div className="page">
      {header(scope)}{hub?<PlanSpace entry="hub" hub={{cards,taskPosition,enter:shell.openTask,overview:shell.showHome}}
        changed={()=>advance(n=>n+1)} disabled={planBusy}>{board}</PlanSpace>:board}{overlay}</div></>
  }
  return <><div className="ambientBg" aria-hidden="true"/><div className={'page'+(collapsed?' collapsed':'')}>
    {header(scope)}
    <div className="frame">{window.organization?nav():<nav className="side col">
      <div className="scope row"><span className="scopeicon center"><UserRound/></span><b>{scope}</b></div>
      {d?.chats.map((chat,index)=><div key={chat.chatId}>
        {index===1&&<div className="sub">常用 Bot</div>}
        <button className={'nav'+(d.chatId===chat.chatId?' active':'')} disabled={disabled}
          onClick={()=>w.open(d,chat.chatId)}>{index?<Avatar size={24}/>:<MessageSquare/>}{chat.title}</button>
      </div>)}
      <div className="sub">项目</div><div className="nav mute"><Folder/>暂无项目</div>
    </nav>}
    <main className="chat col"><div className="top spread"><div className="row flex">
      {d?.project?<Folder/>:d?.title===d?.bot&&d&&<Avatar/>}<h2 title={d?.project?.path}>{d?.title??'主会话'}</h2><span className="tag">{d?.project?'本地项目 · 只读':scope}</span></div>
      <div className="row headActions">{canWork&&<button className="link" disabled={!!d?.references.length||w.running||!!w.review}
        title="移除手选资料并结束问答后切换" onClick={()=>setQuestions('')}>{d?.project?'返回项目':'返回主会话'}</button>}{d&&<MemoryList key={d.chatId} workspace={w}/>}
      <button className="row topAction" aria-label="切换详情" onClick={()=>matchMedia('(max-width:1120px)').matches?
        dialog.current?.showModal():setCollapsed(!collapsed)}><PanelRight/>详情</button></div></div>
      {w.error&&<div className="warning spread" role="alert">{w.error}<button className="link" disabled={w.busy} onClick={()=>w.open(d)}>重新连接</button></div>}
      {unknown>0&&<div className="warning">有 {unknown} 项尝试待核实，未重新执行。</div>}
      <section className="feed col">
        {hub&&window.onInboxChange&&<div className="spread briefGuide">
          <span className="small">AI 总管 · 项目简报尚未授权</span>
          <button className="link row" onClick={shell.showHome}>去总览选择项目和字段<ChevronRight/></button>
        </div>}
        {hub&&<PlanSpace entry="hub" changed={()=>advance(n=>n+1)} disabled={disabled}>
          <PlanTools body={w.draft?.body}/>
          {!!cards.length&&<LeadTasks cards={cards} busy={disabled||w.dirty}
            enter={shell.openTask}/>}
        </PlanSpace>}
        {w.review&&d?<ReviewPanel data={d} review={w.review} close={w.closeReview}
        delivery={w.delivery} disabled={disabled||!!blocked} send={()=>void w.send()}/>:
        d&&w.history.items.length?<History key={d.chatId} workspace={w} avatar={<Avatar main={w.mainChat}/>}/>:cards.length?null:<div className="welcome col">
        <Avatar size={60} main={w.mainChat}/><h1>{d?.project?'想了解这个项目的哪一部分？':d?.title===d?.bot&&d?'想整理哪些资料？':'今天想推进什么？'}</h1>
        {d?.project?<><p className="mute projectPath">{d.project.path}</p>
          <button className="btn" disabled={disabled||!!w.draft?.body} onClick={()=>{
            w.update({body:'这个项目是做什么的？请结合源码介绍主要功能、入口和启动方式。'})
            document.querySelector<HTMLTextAreaElement>('[aria-label="草稿"]')?.focus()
          }}>这个项目是做什么的？</button></>:w.mainChat?<p className="mute">{w.clientIssue?'可先编辑草稿，选择客户端后再发送。':'向 '+engine+' 提问，输入 @ 可选择参考资料。'}</p>:<><p className="mute">在个人空间整理资料，无需创建项目。</p>
        <button className="btn primary" disabled={disabled} onClick={()=>document.querySelector<HTMLButtonElement>('[aria-label="选择资料"]')?.click()}><Files/>整理资料</button>
        <small>UTF-8 Markdown、TXT 或静态 XLSX · 每份最多 1 MiB</small></>}
      </div>}</section>
      {d&&<div className="bottom">
        {/* 合并任务派发时与原隔离提示共用一处分支。强隔离先保稿，失联占用暂停原聊天，避免开启会计费的验证。 */}
        {d.isolation==='system'?<p role="status" className="codexVerification warm">本对话要求系统级隔离。缺少证明，已暂停验证和发送，可在本机保存草稿。</p>:
          d.project&&!local?<div className="warning">项目问答需要在设置里选择本机客户端。</div>:local?<div className="codexVerification row" role="status">
          {settings.detecting?'正在检测本机客户端…':w.clientIssue||w.pathIssue?<span className="warm">{w.clientIssue||w.pathIssue}</span>:
          destination?<><ShieldCheck/>{destination.folder&&'error' in destination.folder?destination.folder.error:
            destination.path||destination.project?.title||managerLabel}　{destination.choice&&turnHint(destination.choice)}</>:
          version?<><ShieldCheck/>{w.running?'下一题 · ':''}本机 {engine} · {target.model||version}<span className="small">{d.project?'发送时附带相关源码片段，可能计费。':
            w.review?.memory?'本题含一条个人记忆，请核对原文。':automatic?(d.references.length?'本次仅根据所选资料回答。':'本次独立问答，未附带资料。'):'发送时调用，可能计费。仅限虚构资料。'}</span></>:
            settings.tools?'未检测到 '+engine+'，请在右上角设置中重新检测或切换引擎。':'正在检测本机客户端…'}
        </div>:window.bandi.codex&&engine==='Codex'&&(unknown>0?
          <p className="codexVerification warm">本次对话有待核实的回答，已暂停发送。可继续保存草稿。</p>:
          <CodexVerification request={window.bandi.codex} running={w.running} disabled={disabled||w.running}
            reviewExpiry={w.delivery?.expiresAt} closeReview={w.closeReview}/>)}
        <div className="compose">
        <Materials key={d.chatId} workspace={w} projectEnabled={!nativeWindows&&local&&!!settings.tools&&w.mainChat&&!d.project}/>
        <Composer workspace={w} tools={settings.tools} unavailable={local?!!blocked||d.isolation==='system'||!destination&&!version:!!d.project} command={command}/>
      </div><div className="center hint" role="status">{w.reason||(d.isolation==='system'?'仅核对本机原稿和选区':w.running&&!w.error?
        '回答中，可继续编辑下一题':local?(blocked?'当前只保存草稿':nativeWindows?'Enter 核对 · Alt + Enter 换行':'Enter 发送 · Option / Alt + Enter 换行'):'发送前请核对资料、接收方和本次权限')}</div></div>}
    </main>
    <aside className="right"><Details workspace={w} local={local} target={target}/></aside>
    <div role="toolbar" aria-orientation="vertical" className="utilRail" aria-label="右侧工具栏">
      <button className={'railBtn'+(!collapsed?' active':'')} title="展开或收起详情" aria-label="右侧工具：切换详情"
        onClick={()=>matchMedia('(max-width:1120px)').matches?dialog.current?.showModal():setCollapsed(!collapsed)}>
        <PanelRight/>
      </button>
      <div className="railBottom">
        <button className="railBtn" title={theme==='light'?'切换深色模式':'切换浅色模式'} aria-label="右侧工具：切换主题"
          onClick={toggleTheme}>{theme==='light'?<Moon/>:<Sun/>}</button>
      </div>
    </div>
    <dialog ref={dialog} aria-label="对话详情"><Details workspace={w} local={local} target={target} close={()=>dialog.current?.close()}/></dialog>
    </div>{overlay}</div></>
}
/** 用 workspace（Workspace）和 tools（可选 ToolSettings）渲染输入区。unavailable（boolean）标记引擎缺失，command（可选 AgentStart）派发主会话任务。 */
function Composer({workspace:w,tools,unavailable,command}:{workspace:Workspace;tools?:ToolSettings;unavailable:boolean;command?:AgentStart}) {
  const d=w.data!,draft=w.draft!
  const lineBreak=useDraftLineBreak(w.update)
  const disabled=!!w.error||w.busy
  const direct=!!window.bandi.tools
  const role=workRoles.find(name=>name===draft.engine)
  const automatic=w.mainChat&&!d.project&&direct
  const locked=w.switching||w.sending
  const canSend=!locked&&!w.error&&(!w.busy||w.saving)&&!d.pending&&!w.running&&!unavailable&&!!draft.body.trim()
  /** 预检携带任职与能力版本，服务重新读取资料，失败继续保留原输入。不可通过快捷键跳过确认。 */
  function check() {
    void w.run({op:'chat.check',permission:d.permission,skillRevision:d.skillRevision})
      .catch(()=>w.setReason('请核对本地服务和草稿版本'))
  }
  return <>
    <textarea aria-label="草稿" placeholder={d.project?'直接问项目，也可以写出相对路径，如 src/main.tsx…':
      automatic&&!nativeWindows&&!d.references.length?'输入问题，或粘贴文件夹路径并描述需求…':w.mainChat?'输入问题，输入 @ 选择资料…':'写下想交给资料 Bot 的问题，输入 @ 快速选择资料…'} maxLength={64000}
      readOnly={locked} value={draft.body} onChange={e=>w.update({body:e.target.value})}
      onKeyDown={event=>{
        // 中文输入法选词时回车只用于确认候选字。长按发送键也不能重复提交。
        if (event.nativeEvent.isComposing || event.keyCode===229) return
        if (direct && event.key==='Enter' && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
          event.preventDefault()
          if (locked || event.repeat) return
          // 受控草稿在重绘后恢复选区，避免撤掉换行再切换客户端时带回已删除的换行。
          if (event.altKey) lineBreak(event.currentTarget)
          else if (canSend) {
            // 资料页按 Enter 只展示原稿与实际选段，防止绕过既有确认按钮或刷新刚过期的查验。
            if(nativeWindows){if(!w.busy&&!w.review)check()}
            else void w.send(command)
          }
          return
        }
        if (event.key==='@' && !draft.body && !disabled) {
          event.preventDefault()
          document.querySelector<HTMLButtonElement>('[aria-label="选择资料"]')?.click()
        }
      }}/>
    <div className="spread composeFooter"><div className="row">
      {d.project&&tools&&!w.clientIssue&&<select aria-label="本次用途" disabled={locked} value={role??''}
        onChange={e=>w.update({engine:e.target.value as typeof draft.engine})}>
        <option value="">通用问答</option>
        {workRoles.map(name=><option key={name} value={name}>{roleLabels[name]}</option>)}
      </select>}
      {!automatic&&!w.clientIssue&&(role&&tools?<b className="small">{tools.roles[role].engine||d.defaultEngine}</b>:
      <select aria-label="本次引擎" disabled={locked} value={draft.engine}
        onChange={e=>w.update({engine:e.target.value as typeof draft.engine})}>
        <option value="">默认 · {d.defaultEngine}</option>
        {tools?cliEngines.map(name=><option key={name} value={name}
          disabled={!tools.versions[name]}>{name}</option>):
          <><option>Codex</option><option>Antigravity</option></>}
      </select>)}<span className="small">{w.dirty?'尚未保存':'草稿已同步'}</span></div>
      {nativeWindows?<button className="btn primary" disabled={!canSend||w.busy} onClick={check}>
        {w.review?'重新核对':'核对发送内容'}</button>:direct?<button className="send" disabled={!canSend} title="发送 (Enter)" aria-label="发送" onClick={()=>void w.send(command)}><ArrowUp/></button>:
        <div className="row"><button className="link" disabled={disabled||unavailable} onClick={check}>核对发送内容</button>
          {!w.delivery&&<button className="send" disabled aria-label="发送"><ArrowUp/></button>}</div>}
    </div>
  </>
}

// 标题栏与侧栏共用主页面的草稿统计，退出前统一核对。
protectDrafts({queue:unsavedQueue,reply:unsavedReplies,submitting:unconfirmedQueue})
// Windows 继续使用安装入口对应的“班底”窗口名，Mac 的原生标题和应用名称一致。
if(window.bandi.nativeWindowControls)document.title='OnCue'
createRoot(document.getElementById('root')!).render(<App/>)

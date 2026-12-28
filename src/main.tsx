import {useEffect,useRef,useState} from 'react'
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
import avatar from './bot.svg'
import './theme.css'
import './workspace.css'

type Workspace=ReturnType<typeof useWorkspace>

/** 使用设计稿中的资料 Bot 头像，不叠加未经证实的在线标记。 */
function Avatar({size=34}:{size?:number}) {
  return <span className="avatar" style={{width:size,height:size}}><img src={avatar} alt=""/></span>
}

/** 返回标题栏元素，展示范围 scope（string）与主题 theme（ThemeMode），点击主题调用 onToggleTheme（无参回调）。Mac 使用原生窗口按钮。 */
function Bar({scope,theme,onToggleTheme}:{scope:string;theme:ThemeMode;onToggleTheme:()=>void}) {
  const native=window.bandi.nativeWindowControls
  return <header className={native?'bar mac':'bar'}><div className="row brand"><img src={logo} alt=""/>Bandi</div>
    <span className="vline"/><div className="row trail flex">工作空间 <ChevronRight/><span>{scope}</span></div>
    <div className="row barActions">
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

/** 专用窗口按宿主验证第三方目标，详情区的路径检测只解释本机命令入口，不能替代本次核对。 */
function Details({workspace:w,close}:{workspace:Workspace;close?:()=>void}) {
  const d=w.data
  return <><div className="tabs spread"><b className="on">本次对话</b>
    {close&&<button aria-label="关闭详情" onClick={close}><X/></button>}</div>
    <div className="details">
      <section className="detailCard">
        <h3>接收方</h3>
        {d&&<><div className="row"><Avatar/><div><b>{d.bot}</b><div className="small">{d.scope} · 资料整理</div></div></div>
          <p className="explain">{d.description}。</p></>}
        {d&&<><div className="pair"><span className="field">默认引擎</span>{d.defaultEngine}</div>
          <div className="pair"><span className="field">本次引擎</span>{w.draft?.engine||d.defaultEngine}</div>
          <div className="pair"><span className="field">有效权限</span>{w.delivery?'本题只读问答':
            window.bandi.codex?'逐题核对后只读':'仅本地预览'}</div>
          <div className="small detailMeta">资料整理 v{d.skillRevision} · 任职 v{d.permission} · 跨会话记忆关闭</div></>}
      </section>
      <section className="detailCard">
        <h3>引用资料</h3>{d?.references.length?d.references.map(ref=>
          <div className="reference" key={ref.id}><b>{ref.name}</b><div className="small">{ref.location} · {ref.version.slice(0,10)}</div>
            {ref.error&&<span className="warm">{ref.error}</span>}</div>):<p className="mute">尚未选择资料</p>}
      </section>
      {/* 专用进程隔离了 PATH，沿用普通窗口的入口探测会让已实测的引擎同时显示未检测到。 */}
      <section className="detailCard">
        {window.bandi.codex?<><h3>执行引擎</h3>
          <p className="explain">本机已选第三方 Codex。请在输入框上方查看验证状态，每次发送前单独核对。</p></>:<>
        <div className="spread"><h3>执行引擎</h3>
          <button className="link row" disabled={w.busy||!!w.error} onClick={()=>w.open(d)}><RefreshCw/>重新检测</button></div>
        {(['Codex','Antigravity'] as const).map(name=><div className="pair spread" key={name}>{name}
          <span className="pill a">{w.busy?'检查中':d?.tools[name]??'未知'}</span></div>)}
        <p className="explain">{d&&new Date(d.tools.checked).toLocaleTimeString()} · 仅检查本机命令入口</p></>}
        {w.delivery?<div className="reference"><b>本题接收方</b><div>{w.delivery.recipient}</div>
          <div className="small">{w.delivery.model} · {w.delivery.version}</div></div>:
          !window.bandi.codex&&<details><summary>如何核对发送条件？</summary>未检测到工具时，请检查安装和 PATH。核对发送内容时会检查当前目标、范围权限和记忆隔离。</details>}
      </section>
      <div className="scopeNote"><ShieldCheck/>发送前需核对接收方和本次选区。禁用写文件和命令，未验证系统级目录与网络隔离。</div>
    </div></>
}

/** 只在个人主会话显示本机任务摘要。窗口切出、任务版号或任职变化后重查，不进入模型输入。 */
function useTaskCards(visible:boolean,epoch:number) {
  const [cards,setCards]=useState<TaskCard[]>([])
  useEffect(()=>{
    const query=window.organization
    setCards([])
    if (!visible||!query) return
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
    const release=window.onOrgChange?.(()=>load())
    const releaseQueue=window.onQueueChange?.(()=>load(true))
    load()
    return ()=>{active='';release?.();releaseQueue?.()}
  },[visible,epoch])
  return visible?cards:[]
}

/** 个人主会话和直接联系使用各自草稿。只在当前引擎有独立验证入口时显示，不能用验证代替发送确认。 */
function App() {
  const w=useWorkspace(), d=w.data
  const {mode:theme,toggle:toggleTheme}=useThemeMode()

  const dialog=useRef<HTMLDialogElement>(null)
  const [collapsed,setCollapsed]=useState(false)
  const shell=useWorkbench(w)
  const {org,overview,nav,overlay}=shell
  const disabled=!!w.error||w.busy
  // 分工只在隔离入口开放，个人问题仍走原聊天。新方案落库后才刷新任务卡。
  const [epoch,advance]=useState(0)
  const hub=!!window.organization&&!org&&!overview&&!shell.briefing&&!w.error&&!w.review&&d?.title==='主会话'
  const cards=useTaskCards(hub,epoch)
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
    <Bar scope={shell.orgTitle} theme={theme} onToggleTheme={toggleTheme}/>
    <Organization key={shell.visit} entry={org.entry} initialScope={org.scopeId} restore={org.restore}
      jump={org.jump} proof={org.proof} drafts={shell.drafts} nav={nav} back={shell.back} onScope={shell.setOrgTitle}/>{overlay}</div></>
  if (shell.briefing&&window.onInboxChange) return <><div className="ambientBg" aria-hidden="true"/><div className="page">
    <Bar scope="项目简报" theme={theme} onToggleTheme={toggleTheme}/>
    <BriefPage nav={nav()} desk={shell.brief} back={shell.showHome}/></div></>
  if (overview&&window.onInboxChange) return <><div className="ambientBg" aria-hidden="true"/><div className="page">
    <Bar scope="工作总览" theme={theme} onToggleTheme={toggleTheme}/>
    <InboxPage nav={nav()} desk={shell.desk} compare={shell.showBrief}/>{overlay}</div></>
  return <><div className="ambientBg" aria-hidden="true"/><div className={'page'+(collapsed?' collapsed':'')}>
    <Bar scope={scope} theme={theme} onToggleTheme={toggleTheme}/>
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
      {d?.title===d?.bot&&d&&<Avatar/>}<h2>{d?.title??'主会话'}</h2><span className="tag">{scope}</span></div>
      <div className="row headActions">{d&&<MemoryList key={d.chatId} workspace={w}/>}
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
        delivery={w.delivery} disabled={disabled} send={w.send}/>:
        d&&w.history.items.length?<History key={d.chatId} workspace={w} avatar={<Avatar/>}/>:cards.length?null:<div className="welcome col">
        <Avatar size={60}/><h1>{d?.title===d?.bot&&d?'想整理哪些资料？':'今天想推进什么？'}</h1>
        <p className="mute">在个人空间整理资料，无需创建项目。</p>
        <button className="btn primary" disabled={disabled} onClick={()=>document.querySelector<HTMLButtonElement>('[aria-label="选择资料"]')?.click()}><Files/>整理资料</button>
        <small>UTF-8 Markdown、TXT 或静态 XLSX · 每份最多 1 MiB</small>
      </div>}</section>
      {d&&<div className="bottom">
        {/* 重开失联会话后旧验证入口可能再次计费。按当前聊天的未知占用暂停发送，保留原稿和其他会话。 */}
        {window.bandi.codex&&(w.draft?.engine||d.defaultEngine)==='Codex'&&(unknown>0?
          <p className="codexVerification warm">本次对话有待核实的回答，已暂停发送。可继续保存草稿。</p>:
          <CodexVerification request={window.bandi.codex} running={w.running} disabled={disabled||w.running}
            reviewExpiry={w.delivery?.expiresAt} closeReview={w.closeReview}/>)}
        <div className="compose">
        <Materials key={d.chatId} workspace={w}/>
        <Composer workspace={w}/>
      </div><div className="center hint" role="status">{w.reason||(w.running&&!w.error?
        '回答中，可继续编辑下一题':'发送前请核对资料、接收方和本次权限')}</div></div>}
    </main>
    <aside className="right"><Details workspace={w}/></aside>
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
    <dialog ref={dialog} aria-label="对话详情"><Details workspace={w} close={()=>dialog.current?.close()}/></dialog>
    </div>{overlay}</div></>
}
/** 输入区只允许保存和核对。仅主栏的独立确认按钮发送，输入法、回车和工具恢复均不能发送。 */
function Composer({workspace:w}:{workspace:Workspace}) {
  const d=w.data!,draft=w.draft!
  const disabled=!!w.error||w.busy
  /** 预检携带任职与能力版本，服务重新读取资料，失败继续保留原输入。 */
  function check() {
    void w.run({op:'chat.check',permission:d.permission,skillRevision:d.skillRevision})
      .catch(()=>w.setReason('请核对本地服务和草稿版本'))
  }
  return <>
    <textarea aria-label="草稿" placeholder="写下想交给资料 Bot 的问题，输入 @ 快速选择资料…" maxLength={64000}
      readOnly={w.switching} value={draft.body} onChange={e=>w.update({body:e.target.value})}
      onKeyDown={event=>{
        // 原生合成按键交还输入法，任何配置下普通回车也只换行。
        if (event.nativeEvent.isComposing || event.keyCode===229) return
        if (event.key==='@' && !draft.body && !disabled) {
          event.preventDefault()
          document.querySelector<HTMLButtonElement>('[aria-label="选择资料"]')?.click()
        }
      }}/>
    <div className="spread composeFooter"><div className="row">
      <select aria-label="本次引擎" disabled={w.switching} value={draft.engine}
        onChange={e=>w.update({engine:e.target.value as typeof draft.engine})}>
        <option value="">默认 · {d.defaultEngine}</option>
        <option>Codex</option><option>Antigravity</option>
      </select><span className="small">{w.dirty?'尚未保存':'草稿已同步'}</span></div>
      <div className="row"><button className="link" disabled={disabled} onClick={check}>核对发送内容</button>
        {!w.delivery&&<button className="send" disabled aria-label="发送"><ArrowUp/></button>}</div>
    </div>
  </>
}

// 标题栏与侧栏共用主页面的草稿统计，退出前统一核对。
protectDrafts({queue:unsavedQueue,reply:unsavedReplies,submitting:unconfirmedQueue})
createRoot(document.getElementById('root')!).render(<App/>)

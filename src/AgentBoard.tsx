import {applyAuthorization,parseDeliveryRequest} from '../shared/authorization'
import {policyPending} from '../shared/policy'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowDown,ArrowUp,CheckCircle2,ChevronDown,ChevronRight,ClipboardList,ExternalLink,FileCode2,Folder,FolderOpen,GitBranch,Image as ImageIcon,ListChecks,PanelRightOpen,Plus,Search,Settings2,Square,X,Zap} from 'lucide-react'
import {roleSpecs} from '../shared/roles'
import {allowsGoal,agentRoles,approvalNotices,defaultPolicy,folderRequest,resolveRole,permissions,cliEngines,turnChoice,turnHint,newTaskBody,type AgentCommand,type AgentTask,type AgentPolicy,type AgentStart,type AgentView,type Approval,type Job} from '../shared/agent'
import type {ToolSettings} from '../shared/local'
import type {Workspace} from './DecisionPanel'
import {CodeBlock} from './MessageBody'
import {CommandPalette,projectChoices,projectLabel} from './CommandPalette'
import {TeamDialog} from './TeamDialog'
import {actorLabel,dispatchRoles,identityOf,taskStatusLabel,modelRoute,type Member,type ModelRoute} from '../shared/agent'
import {useMentionPicker} from './MentionPicker'
import {BotHistory,type HistoryTarget} from './BotHistory'
import {BoardTools,TaskBoard,type BoardView} from './TaskBoard'
import {projectTone} from './boardTasks'
import {RoleAvatar} from './RoleAvatar'
import {FailureNotice,deliveryStopped} from './TaskReport'
import {PersonalDesk,PersonalReceipt,type PersonalResult} from './PersonalDesk'
import {deskActions,deskIntent,type DeskAction} from '../shared/personalDesk'
import {ContextBoardButton} from './ContextBoard'
import {MemoryDialog} from './ProjectMemory'
import {mentionsProject,projectSearchText} from '../shared/agent'
import type {ThemeMode} from './themeMode'
import {Inspector,type InspectorTab,type TerminalAccess} from './Inspector'
import {TaskRow,jobStates as states} from './TaskRow'
import {ProjectSettingsDialog} from './ProjectSettingsDialog'
import {EditionDialog} from './EditionDialog'
import {DeliverDialog} from './DeliverDialog'
import type {RenderNav} from './WorkspaceNav'
import logo from './logo.svg'
import './agent.css'

const mergeKey='oncue.notify.merge'
const inspectorKey='oncue.inspector.collapsed'
const modeKey='oncue.composer.delegation'
const modes={manual:'手动 · 逐项确认',batch:'半自动 · 确认整版后派发',auto:'自主 · 本次授权内派发'}
type Mode=keyof typeof modes
function savedMode():Mode {
  try {
    const value=localStorage.getItem(modeKey)
    if(value==='batch'||value==='auto')return value
  } catch { /* 本机存储不可用时，回到逐项确认。 */ }
  return 'manual'
}
const fastModeKey='oncue.composer.fastMode'
/** 读取本机宽窗检查栏折叠偏好（boolean），首次进入默认按需收起，让主对话更宽敞。 */
function readInspectorCollapsed() {
  try {
    const saved=localStorage.getItem(inspectorKey)
    return saved===null?true:saved==='true'
  }catch {return true}
}
/** 读取本机快速直跑偏好（boolean），默认 false（先出方案）。 */
function readFastMode() {
  try {return localStorage.getItem(fastModeKey)==='true'}catch {return false}
}
/** 读取本机提示合并开关 boolean，存储不可用时默认开启。 */
function readMerge() {
  try {return localStorage.getItem(mergeKey)!=='false'}catch {return true}
}

type Appearance={theme?:ThemeMode;toggleTheme?:()=>void}
type AgentProps=Appearance&{nav:RenderNav;terminal:TerminalAccess;workspace:Workspace;tools:ToolSettings;questions:()=>void;onTeam?:(role?:keyof typeof agentRoles)=>void;onEngines?:()=>void}
type TaskToast={id:string;task:AgentTask;projectName:string;status:string;detail:string}
type ImageAttachment={path:string;name:string;preview:string}
const {lead,owner,...selectableRoles}=agentRoles
const options={auto:'自动分工',...selectableRoles}
const confirmWords=/^(?:确认|确认执行|同意|好|好的|可以|行|开始|开始吧|按这个做|按方案执行|就这么办|执行吧|ok|yes)[。！!~\s]*$/i
// 只补充当前任务的口语表达。整句匹配，避免把条件、问题或指定分支截断成提交请求。
const commitIntent=/^(?:那|请|帮我|麻烦|直接|就)?\s*(?:只|仅)?提交(?:一下)?(?:我们|咱们)?(?:刚才|刚刚|这次|本次|当前)?(?:修改|改动|改)?的?(?:代码|文件|改动|变更)(?:并推送)?[。！!]?$/

/** 判断 task（AgentTask）能否选择工作区文件，返回 boolean。进行中和执行中断的任务先处理原回合。 */
function readyForCommit(task:AgentTask) {
  if(!allowsGoal(task,'inspectGit'))return false
  if(task.edition&&task.edition!=='accepted'&&task.edition!=='unsealed')return false
  return !task.active&&!task.pending&&!task.proposal&&!['待核实','失败','已停止','已取消'].includes(task.status)
}

/** 根据 task（AgentTask）和 latest（可选 Job，任务最新回合）判断能否从卡片打开文件清单，返回 boolean。
 * 快照重叠发生在只读预检，当前回合通常没有增删统计。已撤销、指定分支和已执行的交付不可从旧卡续接。 */
function canSelectFiles(task:AgentTask,latest?:Job) {
  if(!readyForCommit(task))return false
  if(task.edition==='accepted')return true
  if(latest&&deliveryStopped(latest)) {
    const target=latest.confirmedPlan?.delivery
    return !task.closed&&latest.deliveryIssue?.kind==='scope'&&!!target?.commit&&!target.branch&&
      !!latest.authorization?.commit&&!latest.deliveryUnclear&&latest.deliveryIssue.reason.startsWith('冲突需要确定业务逻辑')
  }
  return !!(task.added||task.removed)
}


/** 根据 w（Workspace，草稿及在册项目）、picked（string，先前选择）、last（可选 Job）、fallback（新任务默认项目编号）
 * 和 pinned（boolean，是否为当前草稿重新指定目标）返回本轮目录及候选。 */
export function mainProject(w:Workspace,picked='',last?:Job,fallback='',pinned=false) {
  const d=w.data!,draft=w.draft!.body.trim()
  const body=projectSearchText(draft).trim()
  const projects=d.chats.filter(c=>c.project)
  const folder=d.project?undefined:folderRequest(draft)
  const path=folder&&'path' in folder?folder.path:undefined
  const mentions=projects.filter(c=>mentionsProject(body,c.title))
  const recent=projects.find(c=>c.chatId===w.recentProject)?.chatId
  const followUp=/^(继续|接着|然后|下一步|刚才|上一个)/.test(body)?last?.project:''
  const across=recent&&mentions.some(chat=>chat.chatId!==recent)&&/(?:另外|同时|分别|顺便)/.test(body)
  const global=across||/^(?:总管|你好[！!。]?$|你是谁)|(?:所有|全部|各个|跨)(?:项目|任务)/.test(body)
  const automatic=mentions.length===1?mentions[0].chatId:mentions.length?'':fallback||recent||followUp||last?.project||
    (projects.length===1?projects[0].chatId:'')
  // 主会话点名另一项目时，旧任务只作默认目标。正文中仅作参考或引述的名称不解除聚焦。
  const redirected=mentions.length>1||mentions.some(chat=>mentionsProject(body,chat.title,true))
  let selected=d.project?d.chatId:redirected&&!pinned?automatic:picked||automatic
  if(!d.project&&(picked==='manager'||global))selected=''
  if(folder)selected=projects.find(c=>c.project?.path===path)?.chatId??''
  const project=projects.find(c=>c.chatId===selected)
  const task=folder&&'task' in folder?folder.task:draft
  const choice=d.project?undefined:turnChoice(task,project?.title??path?.split('/').at(-1))
  return {folder,path,mentions,selected,project,choice,newTask:!d.project&&newTaskBody(task,project?.title)!==undefined}
}

/** 渲染 tasks（AgentTask[]，按最近活动排序）、names（项目编号到本机显示资料的映射）和 current（当前任务编号）。
 * open（接收 AgentTask 的回调）切换到该任务，expanded（可选 boolean）显示完整任务中心，返回 React 元素。 */
function TaskList({tasks,names,current,open,expanded=false}:{tasks:AgentTask[];names:ReturnType<typeof projectChoices>;current?:string;open:(task:AgentTask)=>void;expanded?:boolean}) {
  const [filter,setFilter]=useState('')
  const [project,setProject]=useState('')
  const [status,setStatus]=useState('')
  const [limit,more]=useState(20)
  const [board,showBoard]=useState(false)
  const groups=[['待执行','排队中','已暂停'],['执行中','待确认'],['需处理','待处理','失败','待核实','已停止','已取消'],['待验收'],['已完成']]
  const rows=tasks.filter(task=>(!project||task.project===project)&&(!status||task.status===status)&&
    [task.title,task.displayTitle].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  /** 把 task（AgentTask）渲染成可打开的任务条目，在列表和看板中共用。 */
  function card(task:AgentTask) {
    const project=names.get(task.project)
    const name=project&&projectLabel(project)
    return <button key={task.id} aria-label={project?.duplicate?name+' · '+(task.displayTitle??task.title)+' · '+task.status:undefined}
      className="jobLink" aria-pressed={current===task.id} onClick={()=>open(task)}>
      <small className="spread"><b>{name} · {task.rounds} 轮</b><b>{task.priority?'加急 · ':''}{taskStatusLabel(task)}</b></small>
      <span>{task.displayTitle??task.title}</span>
      {task.status==='执行中'?<small>{task.phase}</small>:task.choice&&<small>{turnHint(task.choice)}</small>}
      {!!task.pending&&<small>待执行 {task.pending} 条</small>}
    </button>
  }
  return <section className={'taskList '+(expanded?'taskExplorer':'detailCard')} aria-label="项目任务">
    <div className="spread"><h3>任务 · {rows.length} / {tasks.length}</h3>
      {expanded&&<div className="row"><button className="btn" aria-pressed={!board} onClick={()=>showBoard(false)}>列表</button>
        <button className="btn" aria-pressed={board} onClick={()=>showBoard(true)}>看板</button></div>}</div>
    <div className={expanded?'taskFilters row':''}>
    <input className="navSearch fileSearch" type="search" aria-label="搜索任务" placeholder="搜索任务" value={filter} onChange={e=>setFilter(e.target.value)}/>
    <div className="row"><select aria-label="筛选项目" value={project} onChange={e=>setProject(e.target.value)}>
      <option value="">所有项目</option>{[...names].map(([id,entry])=>
        <option key={id} value={id} aria-label={entry.duplicate?projectLabel(entry):undefined}>{projectLabel(entry)}</option>)}</select>
      <select aria-label="筛选状态" value={status} onChange={e=>setStatus(e.target.value)}><option value="">所有状态</option>
        {groups.flat().filter(name=>name!=='待执行'&&name!=='需处理').map(name=><option key={name}>{name}</option>)}</select></div></div>
    {board?<div className="taskColumns">{groups.map(group=>{
      const matches=rows.filter(row=>group.includes(row.status))
      return <section key={group[0]}><h4 className="spread">{group[0]}<span>{matches.length}</span></h4>{matches.map(card)}</section>
    })}</div>:rows.slice(0,limit).map(card)}
    {!board&&rows.length>limit&&<button className="link" onClick={()=>more(limit+20)}>显示更多任务</button>}
    {!rows.length&&<p className="explain">{tasks.length?'没有匹配的任务':'在主会话发送项目需求即可创建任务。'}</p>}
  </section>
}

/** 返回项目与主会话执行界面。nav（RenderNav）提供项目导航，terminal（TerminalAccess）提供受权终端入口。workspace 为当前绑定，tools 为本机设置，questions 切回原资料问答。 */
export function AgentBoard({workspace:w,tools,questions,nav,terminal,theme,toggleTheme,onTeam,onEngines}:AgentProps) {
  const d=w.data!,draft=w.draft!
  const jump=d.project?undefined:w.boardJump?.current
  const [board,setBoard]=useState<BoardView>(jump?.view??'chat')
  const [boardProject,setBoardProject]=useState(jump?.project??'')
  const [memory,setMemory]=useState<{project:string;job?:string} | undefined>(jump?.memory?{project:jump.memory}:undefined)
  const [destination,setDestination]=useState<{job:Job;approval:Approval}>()
  const [sourceTask,setSourceTask]=useState(jump?.task)
  useEffect(()=>{if(!d.project&&w.boardJump)w.boardJump.current=undefined},[d.chatId])
  const projects=d.chats.filter(c=>c.project)
  const [picked,pick]=useState(d.project?d.chatId:jump?.task?jump.project??'':'')
  const [pinned,pinDraft]=useState(false)
  // 每次手选都有独立身份，即使又选中同一个项目，旧回执也不能消费这次选择。
  const [reference,refer]=useState<{project:string}>()
  const [managerScope,setManagerScope]=useState<AgentStart['managerScope']>()
  const [mode,setMode]=useState(savedMode)
  const [delegated,setDelegated]=useState('')
  const [callLimit,setCallLimit]=useState('')
  const [view,setView]=useState<AgentView>()
  const [error,setError]=useState('')
  const [config,setConfig]=useState(false)
  const [merge,changeMerge]=useState(readMerge)
  const [fastMode,setFastMode]=useState(readFastMode)
  const [editionTarget,setEditionTarget]=useState<AgentTask>()
  const [repairMode,setRepairMode]=useState(false)
  function openRepair(task:AgentTask) {
    if(!task.decision?.failure?.canRepair||task.decision.job!==task.latest)return
    openTask(task)
    setRepairMode(true)
    setEditionTarget(task)
  }
  const [deliverTarget,setDeliverTarget]=useState<{task:AgentTask;push:boolean;request?:string}>()
  const [toasts,setToasts]=useState<TaskToast[]>([])
  const seenTasks=useRef<Map<string,string>|null>(null)
  const [dragging,setDragging]=useState(false)
  const [attachments,setAttachments]=useState<ImageAttachment[]>([])
  const [scrolledUp,setScrolledUp]=useState(false)
  const [collapsed,setCollapsed]=useState(readInspectorCollapsed)
  const [inspectorTab,setInspectorTab]=useState<{tab:InspectorTab;seq:number}>()
  /** 用 value（boolean）设置宽窗折叠状态，焦点跟随开关移动，窄窗抽屉独立控制。 */
  function collapseInspector(value:boolean) {
    setCollapsed(value)
    try {localStorage.setItem(inspectorKey,String(value))}catch { /* 只读环境仅在当前工作台生效。 */ }
    requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(value?'.restoreInspector':'.collapseInspector')?.focus())
  }
  /** 展开右侧检查栏（窄窗则打开抽屉）并切到指定页签。 */
  function openInspector(tab:InspectorTab) {
    setInspectorTab(prev=>({tab,seq:(prev?.seq??0)+1}))
    if(matchMedia('(width < 1024px)').matches)showDrawer(true)
    else if(collapsed)collapseInspector(false)
  }
  const [palette,showPalette]=useState(false)
  const [history,showHistory]=useState<HistoryTarget>()
  const [personal,setPersonal]=useState<{action:DeskAction;body?:string}>()
  const [receipt,setReceipt]=useState<PersonalResult>()
  const [boardSend,setBoardSend]=useState<{body:string;project:string}>()
  useEffect(()=>{
    /** 接收 event（KeyboardEvent），输入框内也允许切换命令面板，尊重其他模态窗口。 */
    function shortcut(event:KeyboardEvent) {
      if(!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='k'||event.repeat||event.isComposing)return
      if(document.querySelector('dialog[open]:not(.commandPalette)'))return
      event.preventDefault()
      showPalette(value=>!value)
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  },[])
  const [fresh,newSession]=useState(false)
  const beforeNewTask=useRef('')
  const [worktree,toggleTree]=useState(false)
  const [pickedTree,setTree]=useState<{tree?:string;cwd?:string}>()
  const [pickedTask,setFocus]=useState<string>()
  const [summary,setSummary]=useState('')
  const [teamDialog,setTeamDialog]=useState<{project:string;postId?:string}>()
  const nominationKey='oncue.draft.recipient.'+d.chatId
  const [needsRecipient,requireRecipient]=useState(()=>{
    try {return !!draft.body.trim()&&localStorage.getItem(nominationKey)==='selected'}catch {return false}
  })
  const [nomination,setNomination]=useState<{project:string;member:Member;role:typeof dispatchRoles[number];route?:ModelRoute}>()
  function nominate(value:typeof nomination) {
    requireRecipient(false)
    setNomination(value)
    try {
      if(value)localStorage.setItem(nominationKey,'selected')
      else localStorage.removeItem(nominationKey)
    }catch { /* 只读窗口仅在本次会话保留点名。 */ }
  }
  const [role,setRole]=useState<AgentStart['role']>('auto')
  const [engine,setEngine]=useState<AgentStart['engine']>('')
  const [overrides,override]=useState<Partial<Pick<AgentPolicy,'test'|'review'>>>({})
  const [turnPermission,setTurnPermission]=useState<{target:string;task?:string;value:AgentPolicy['permission']}>()
  const [preview,setPreview]=useState<{path:string;source:string}>()
  const [filter,search]=useState('')
  const [older,setOlder]=useState<Job[]>([])
  const [before,setBefore]=useState<number>()
  const [pending,queue]=useState<{body:string;target:string;task?:string;nomination?:typeof nomination;reference?:typeof reference;managerScope?:typeof managerScope;callLimit:string;grant:string}>()
  const [stopping,setStopping]=useState('')
  const [drawer,showDrawer]=useState(false)
  const [sources,showSources]=useState(false)
  useLayoutEffect(()=>{if(sources)document.querySelector<HTMLButtonElement>('.sourceList.open>.closePane')?.focus()},[sources])
  useEffect(()=>{
    const media=matchMedia('(width < 1024px)')
    const close=()=>{showDrawer(false);showSources(false)}
    media.addEventListener('change',close)
    return ()=>media.removeEventListener('change',close)
  },[])
  const feed=useRef<HTMLElement>(null),follow=useRef(true),editor=useRef<HTMLTextAreaElement>(null)
  const current=useRef(w)
  current.current=w
  const overview=!d.project&&/^(?:请|帮我|现在|目前|当前|查看|汇总|列出|列一下|看看|有哪些|所有|全部|各个|一下|在执行的|正在执行的|的|\s)*(?:项目|任务)(?:列表|总览|状态|进度|在执行|在运行|执行情况|有哪些|怎么样|如何|了|呢|吗|[？?。\s])*$/i.test(draft.body)
  // 新订阅可能先于列表返回。移除项目后若继续从旧回合推断最近项目，轮询会不断请求失效的编号。
  const registered=new Set(projects.map(chat=>chat.chatId))
  // 推送和轮询只更新首页。更早的派发记录回原任务核对，避免把旧快照当作当前验收结论。
  const currentIds=new Set(view?.jobs.map(job=>job.id))
  const jobs=[...older.filter(row=>!currentIds.has(row.id)),...(view?.jobs??[])]
    .filter(row=>row.manager||registered.has(row.project))
  const newest=[...jobs].reverse()
  const last=newest.find(job=>job.origin===d.chatId&&!job.scheduled&&!job.manager)
  const tasks=view?.tasks?.filter(task=>registered.has(task.project))??[]
  const {folder,path,mentions,selected,project,choice,newTask}=mainProject(w,fresh?'':picked,last,fresh?picked:'',pinned)
  // 草稿编辑期间暂时解除原项目的绑定。删除点名仍能回到原任务，受理后才消费旧选择。
  const switchingProject=!d.project&&!!picked&&picked!=='manager'&&selected!==picked
  const focus=switchingProject?undefined:pickedTask
  const tree=switchingProject?undefined:pickedTree
  const conversations=view?.conversations??[]
  const focused=tasks.find(task=>task.id===focus&&task.project===selected)??conversations.find(task=>task.id===focus&&task.project===selected)
  const creating=newTask||fresh||worktree
  const latestTask=tasks.find(task=>task.project===selected&&(!folder||!task.tree)&&(!tree||task.tree===tree.tree))
  // 全部记录中的咨询只指向看到的回合。点选「继续咨询」才绑定原卡及其执行设置。
  const delivery=!d.project&&!folder?parseDeliveryRequest(draft.body):undefined
  const latestTurn=newest.find(job=>job.origin===d.chatId&&!job.scheduled&&job.question!=='/compact')
  const recentConsultation=!focus&&!creating&&!folder&&!reference&&!delivery&&!commitIntent.test(draft.body.trim())&&
    latestTurn?.project===selected&&latestTurn.tree===tree?.tree&&latestTurn.state==='ended'&&latestTurn.consultation?
    conversations.find(row=>row.latest===latestTurn.id&&!row.closed):undefined
  const currentTask=creating?undefined:focus?focused:recentConsultation??(latestTask?.closed?undefined:latestTask)
  const currentTitle=currentTask?.displayTitle??currentTask?.title??''
  const continuing=currentTask
  const autoDelivery=!creating&&!focus&&!!delivery
  // 发送时带上看到的任务版本。跨页或多个目标仍由宿主核对，页面不替用户指定交付权限。
  const subject=delivery?.subject
  const intended=subject?tasks.filter(task=>task.project===selected&&(!tree||tree.tree===task.tree)&&task.title.includes(subject)):[]
  const deliveryTask=autoDelivery&&subject?(intended.length===1?intended[0]:undefined):continuing??latestTask
  const deliveryFor=delivery&&!creating&&!reference&&!deliveryTask?.active&&!deliveryTask?.pending&&!deliveryTask?.proposal&&
    (!subject||deliveryTask?.title.includes(subject))?deliveryTask?.latest:undefined
  const currentJob=jobs.find(job=>currentTask?.latest===job.id)
  const savedChoice=recentConsultation?undefined:continuing?.choice
  const assignment=choice&&'error' in choice?choice:choice?{...savedChoice,...choice}:savedChoice
  const manager=!d.project&&!folder&&!selected
  const budgeted=!!callLimit||!!continuing?.budget
  const canDelegate=!d.project&&!folder&&!continuing&&!reference&&!delivery&&(manager||!!project)
  const batching=canDelegate&&mode!=='manual'
  const directMode=fastMode&&!budgeted&&!batching
  const staleScope=managerScope?.projects.some(({project,revision})=>
    !projects.some(chat=>chat.chatId===project&&chat.revision===revision))
  const policy=!selected?defaultPolicy:view?.project===selected?view.policy:undefined
  const targetTree=folder||manager||creating&&!d.project?undefined:tree?.tree??continuing?.tree
  // 显式聚焦、全部记录和新建即使指向同一项目，也属于不同的本轮选择。权限和待发送草稿共用目标。
  const target=JSON.stringify([selected,path,focus,tree?.tree,fresh,worktree,newTask,continuing?.closed?continuing.latest:null])
  const chosen={...policy,...overrides}
  if(turnPermission?.target===target&&turnPermission.task===continuing?.id)chosen.permission=turnPermission.value
  /** 只为当前草稿目标记录 value（AgentPolicy 权限档位），不修改项目默认设置。 */
  function choosePermission(value:AgentPolicy['permission']) {
    setTurnPermission({target,task:continuing?.id,value})
  }
  const grant=JSON.stringify([mode,target,project?.revision,managerScope,chosen.permission,callLimit,nomination])
  const enabled=batching&&(mode==='batch'?(!manager||!!managerScope):delegated===grant)
  useEffect(()=>{setDelegated('')},[grant])
  const activeJobs=view?.jobs.filter(job=>job.state==='running'||job.state==='attention'&&job.approvals.length>0)??[]
  const active=activeJobs.find(job=>job.project===(manager?d.chatId:selected)&&job.tree===targetTree)
  // 普通交付复用宿主的完整句解析。弹窗仅查询 Git，提交与推送由用户核对分支、文件后另行确认。
  const quickCommitPrompt=!d.project&&!folder&&!reference&&!attachments.length&&!active&&!!currentTask?.latest&&
    (!currentTask.closed||currentTask.edition==='accepted')&&!currentTask.consultation&&readyForCommit(currentTask)&&(!focus||focused?.id===currentTask.id)&&
    (delivery?delivery.commit&&!delivery.branch&&!delivery.subject:commitIntent.test(draft.body.trim()))
  const pickCommitTask=quickCommitPrompt&&!focus&&tasks.some(task=>task.project===selected&&!task.consultation&&
    task.id!==currentTask.id&&(!tree||task.tree===tree.tree)&&(!task.closed||task.tree!==currentTask.tree))
  const working=newest.filter(job=>!job.manager&&(job.state==='running'||job.approvals.length))
  const notices=approvalNotices(working,merge)
  const [epoch,reload]=useState(0)
  const waitingForManager=manager&&active?.managerScoped&&!overview
  const locked=!!w.error||w.switching||w.sending
  const steering=!!active&&(manager||!creating&&(!continuing||continuing.id===active.taskId))&&!overview
  // 先按手选或点名范围判断唯一性。最近项目和任务只能核对目标，不能替用户排除其他回合。
  const explicitProject=!!selected&&(picked===selected||mentions.length===1)
  const stopCandidates=activeJobs.filter(job=>{
    if(manager&&picked==='manager')return job.manager&&job.project===d.chatId
    if(!explicitProject)return true
    return job.project===selected&&(!focus||job.taskId===focus)&&(!tree||job.tree===tree.tree)
  })
  const onlyJob=stopCandidates.length===1?stopCandidates[0]:undefined
  // 切换聚焦期间，旧列表可能只含原任务的回合。
  const stopTarget=!creating&&!overview&&view?.taskId===focus&&onlyJob&&
    (manager||steering&&onlyJob.id===active.id)?onlyJob:undefined
  const stoppingHere=stopTarget?.id===stopping
  const inspectedProject=board==='chat'?selected:boardProject
  const designated=nomination?.project===inspectedProject?nomination:undefined
  const roster=view?.project===(inspectedProject||undefined)?view?.team:undefined
  const resolved=d.project?resolveRole(draft.body,designated?.role??role):undefined
  useEffect(()=>{
    if(!nomination||nomination.project===inspectedProject)return
    if(draft.body.trim()) {
      setNomination(undefined)
      requireRecipient(true)
    } else nominate(undefined)
  },[inspectedProject,nomination,draft.body])
  const readRole=!!resolved&&roleSpecs[resolved].mode==='read'
  const trustHint='只读仅回答分析；写入与命令在按需确认档需要你批准'
  const permission=manager||readRole?'read':chosen.permission??'ask'
  const effective=policy?.permission==='read'||permission==='read'?'read':policy?.permission==='ask'?'ask':permission
  const displayRole=designated?.role??resolved??'lead'
  const agentName=policy?.roles?.[displayRole]?.engine||designated?.member.route.engine||tools.roles[displayRole]?.engine||d.defaultEngine
  // 移除关联后清除失效的筛选和发送目标，避免沿用已移除项目的工作树或记录。
  useEffect(()=>{
    if(boardProject&&!registered.has(boardProject))setBoardProject('')
    if(reference&&!registered.has(reference.project))refer(undefined)
    if(!d.project&&picked&&picked!=='manager'&&!registered.has(picked))openTask()
    if(view?.tasks?.some(task=>!registered.has(task.project))){
      setOlder([])
      setBefore(undefined)
      setView(undefined)
      showHistory(undefined)
      reload(n=>n+1)
    }
  },[d.chats])
  useEffect(()=>{
    let live=true,timer:ReturnType<typeof setTimeout>|undefined,inFlight=false,queuedPush=false
    const hasPush=!!window.bandi.onAgentChange
    /** 同步当前项目的可见状态；切换后丢弃迟到快照，优先响应主进程推送事件并大幅降低空闲/运行轮询。 */
    async function refresh() {
      if(inFlight){queuedPush=true;return}
      inFlight=true
      if(timer){clearTimeout(timer);timer=undefined}
      try {
        const result=await current.current.agent({kind:'list',project:inspectedProject||undefined,taskId:focus,summary:!!summary,
          members:board==='members'?true:undefined})
        if(!live)return
        if(result.view)setView(result.view)
        if(result.error&&!current.current.switching)setError(result.error)
        const interval=hasPush?(result.view?.busy.length?1500:8000):(result.view?.busy.length?200:2500)
        timer=setTimeout(()=>{void refresh()},interval)
      } finally {
        inFlight=false
        if(live&&queuedPush){queuedPush=false;void refresh()}
      }
    }
    const off=window.bandi.onAgentChange?.(()=>{if(live)void refresh()})
    void refresh()
    return ()=>{live=false;off?.();if(timer)clearTimeout(timer)}
  },[epoch,inspectedProject,summary,focus,d.chats,board])
  useEffect(()=>{setOlder([]);setBefore(undefined)},[focus])
  // 仅在进入任务或目标版本变化后核实一次。轮询状态刷新及执行/排队中不重复扫描 Git。
  useEffect(()=>{
    if(!focused?.latest||focused.active||focused.pending||focused.proposal||focused.consultation||['执行中','排队中'].includes(focused.status))return
    let live=true
    void current.current.agent({kind:'audit',project:focused.project,taskId:focused.id,latest:focused.latest}).then(reply=>{
      if(live&&reply.audit)reload(n=>n+1)
    })
    return ()=>{live=false}
  },[focused?.id,focused?.latest,focused?.active,focused?.pending,focused?.proposal,focused?.consultation])
  useEffect(()=>{
    if(!view?.tasks||!sourceTask)return
    setSourceTask(undefined)
    openSource(picked,sourceTask)
  },[view,sourceTask])
  useLayoutEffect(()=>{
    if(!destination||board!=='chat'||!feed.current)return
    if(document.getElementById('job-'+destination.job.id)){
      locate(destination.job,destination.approval)
      setDestination(undefined)
    }
  },[destination,board,view])
  useEffect(()=>{override({});setConfig(false)},[selected,path])
  // 在返回旧任务前丢弃上次的临时值。渲染和发送时也直接核对目标，避免等待 effect 的间隙串用。
  useLayoutEffect(()=>{setTurnPermission(undefined)},[target,continuing?.id])
  useLayoutEffect(()=>{refer(undefined);toggleTree(false)},[selected])
  useLayoutEffect(()=>{setManagerScope(undefined)},[manager,d.chatId,board])
  useLayoutEffect(()=>{
    if(staleScope){setManagerScope(undefined);queue(undefined);setError('总管项目范围已变化，请重新勾选。')}
  },[staleScope])
  // 在已有草稿上主动改选执行项目时，优先采用本次选择，直至发送或清空。
  useLayoutEffect(()=>{if(!draft.body.trim()){pinDraft(false);setAttachments([]);setManagerScope(undefined)}},[draft.body])
  useLayoutEffect(()=>{
    if(feed.current&&follow.current)feed.current.scrollTop=feed.current.scrollHeight
  },[view,summary,receipt])
  // 监听后台非聚焦任务的状态完成/卡审批跃迁，弹出非侵入轻提示。
  useEffect(()=>{
    if(!tasks.length)return
    const prev=seenTasks.current
    const nextMap=new Map(tasks.map(task=>[task.id,task.status]))
    seenTasks.current=nextMap
    if(!prev)return
    const arrived:TaskToast[]=[]
    for(const task of tasks) {
      const beforeStatus=prev.get(task.id)
      if((beforeStatus==='执行中'||beforeStatus==='排队中')&&['待验收','待确认','失败','待处理','待核实'].includes(task.status)&&(board!=='chat'||focus!==task.id)) {
        const p=choices.get(task.project)
        const projectName=p?projectLabel(p):'项目'
        const diff=task.added!==undefined||task.removed!==undefined?` (+${task.added??0} −${task.removed??0})`:''
        arrived.push({id:task.id+':'+Date.now(),task,projectName,status:task.status,detail:(task.displayTitle??task.title)+diff})
      }
    }
    if(!arrived.length)return
    setToasts(current=>[...arrived,...current.filter(item=>!arrived.some(a=>a.task.id===item.task.id))].slice(0,2))
    const ids=new Set(arrived.map(item=>item.id))
    const timer=setTimeout(()=>setToasts(current=>current.filter(item=>!ids.has(item.id))),8000)
    return ()=>clearTimeout(timer)
  },[tasks])
  /** 刷新操作结果。command 为任务或偏好指令，返回 Promise<boolean>，失败时保留编辑状态。 */
  async function perform(command:Parameters<Workspace['agent']>[0]) {
    if(command.kind==='stop')setStopping(command.job)
    const result=await w.agent(command)
    if(command.kind==='stop'&&!result.accepted)setStopping('')
    if(command.kind==='control'&&command.action==='retry'&&result.accepted)follow.current=true
    if(command.kind==='confirmStopped'&&result.accepted){setOlder([]);setBefore(undefined)}
    if(command.kind==='batch'&&result.accepted){setOlder([]);setBefore(undefined)}
    if(command.kind==='proposal'&&result.accepted){
      setOlder(rows=>rows.map(row=>row.id===command.job&&row.proposal?{...row,proposal:{...row.proposal,
        status:command.action==='confirm'?'confirmed':'cancelled'}}:row))
      follow.current=true
    }
    // 列表刷新只覆盖最新一页，已加载的历史卡也必须同步宿主重发的确认范围及编号。
    if(command.kind==='dispatch'&&(result.replacement||result.accepted)) {
      setOlder(rows=>rows.map(row=>row.id===command.job?{...row,assignments:row.assignments?.map(task=>
        task.id===command.assignment?result.replacement??{...task,started:true}:task)}:row))
    }
    setError(result.error??'')
    reload(n=>n+1)
    return !!result.accepted
  }
  /** 派发或追加一份当前已保存的草稿。自动保存期间按回车会延迟到同一份草稿保存成功。 */
  async function submit() {
    if(locked||!draft.body.trim())return
    if(needsRecipient)return setError('草稿原有点名，请重新选择收件人。')
    const actionType=!d.project&&deskIntent(draft.body)
    if(actionType&&['none','grant'].includes(applyAuthorization(draft.body,true).event.kind)){
      if(!window.bandi.personalDesk)return setError('请在本机工作台打开个人任务。')
      setPersonal({action:actionType,body:draft.body})
      return
    }
    if(!d.project&&/^\s*[@＠][^\s]*\s*$/.test(draft.body))return setError('请在点名后写下需求。')

    if(folder&&'error' in folder)return setError(folder.error)
    if(focus&&!creating&&!focused)return setError('任务已变化，请重新选择。')
    if(manager&&reference&&!overview)return setError('请指定执行项目后再引用其他项目。')
    // 停止和按钮一样只发送当下的回合编号，不能等草稿保存后重新推断目标。
    const action=project?draft.body.replace(project.title,'').replace(/\s/g,''):draft.body.trim()
    if(!/^(?:请)?取消[。！!]*$/.test(action)&&/^(?:请)?(?:停止|取消|中止)(?:当前|这个|本次)?的?(?:任务|执行|回答)?[。！!]*$/.test(action)) {
      if(!stopTarget)return setError('请在要结束的任务旁点击「停止」。')
      if(await perform({kind:'stop',job:stopTarget.id})&&current.current.draft?.body===draft.body)w.update({body:''})
      return
    }
    if(w.busy||stoppingHere||(!policy&&!overview)){queue({body:draft.body,target,nomination,task:continuing?.id,reference,managerScope,callLimit,grant});return}
    if(quickCommitPrompt&&currentTask) {
      if(pickCommitTask)return setError('有多个任务或工作树，请点选要提交的任务。')
      setError('')
      setDeliverTarget({task:currentTask,push:delivery?.push??draft.body.includes('并推送'),request:draft.body})
      return
    }
    follow.current=true
    if(overview) {
      setManagerScope(undefined)
      setSummary(draft.body)
      w.update({body:''})
      setError('')
      return
    }
    setSummary('')
    if(/^(?:请)?暂停(?:当前|这个|本次)?的?(?:任务|执行|回答)?[。！!]*$/.test(action)) {
      if(!active?.replayable)return setError('请在要暂停的任务旁点击「暂停」。')
      if(await perform({kind:'control',job:active.id,action:'pause'})&&current.current.draft?.body===draft.body)w.update({body:''})
      return
    }
    // 主会话补充与草稿消费一同写库，切换任务或退出窗口后仍能按原任务继续。
    // 全部记录中即便只有一个运行回合，其他任务也可能保留授权。候选资格由宿主查完整队列。
    const unfocused=!d.project&&!focus&&!creating&&!manager&&!folder&&applyAuthorization(draft.body,true).event.kind!=='none'
    if(waitingForManager)return setError('本轮已提供项目摘要，请等总管回复后再发送。')
    if(callLimit&&(!/^[1-9]\d*$/.test(callLimit)||!Number.isSafeInteger(Number(callLimit))))return setError('请输入有效的正整数调用上限。')
    if(callLimit&&(continuing||steering))return setError('请为新任务设置调用上限，已有任务请从原卡设置或追加。')
    if(designated&&(!roster?.some(m=>m.postId===designated.member.postId&&m.permissionVersion===designated.member.permissionVersion&&
      m.roles.includes(designated.role))||folder||manager))return setError('点名成员已失效，请重新选择项目和成员。')
    if(designated?.route&&!modelRoute.safeParse(designated.route).success)return setError('请核对本次客户端和模型 ID。')
    if(steering&&designated&&(d.project||!active.taskId))return setError('请等当前回合结束后再点名。')
    if(batching&&mode==='auto'&&!enabled&&(callLimit||manager&&managerScope))return setError('请勾选本次自主派发授权，或改用手动模式。')
    if(enabled&&manager&&!managerScope)return setError('请勾选本次允许派发的项目。')
    if(enabled&&chosen.permission==='edit')return setError('请将权限上限改为分析或按需确认。')
    if(enabled&&mode==='auto'&&!callLimit)return setError('请设置本次自主派发的累计调用上限。')
    if(steering&&(d.project||!active.taskId)&&!unfocused&&!autoDelivery) {
      // 旧版回合没有任务编号，追加回执也不带最近项目，显式保留追加成功的目标。
      if(await perform({kind:'steer',job:active.id})&&!d.project&&selected!==picked) {
        pick(selected)
        setFocus(undefined)
        setTree(undefined)
      }
      return
    }
    // 可见列表只决定是否建议推断文字归属。即便只显示一个回合，宿主也会按 unfocused 核对所有撤销候选。
    const checkOthers=unfocused&&(!active?.taskId||tasks.some(task=>task.project===selected&&!task.closed&&task.id!==active.taskId))
    const command:AgentStart={kind:'start',role:designated?.role??role,...(designated&&identityOf(designated.member)),
      project:path?'draft':manager?'manager':selected,engine:designated?.route?.engine??engine,
      ...(designated?.route?.model&&{model:designated.route.model}),worktree:!manager&&worktree,
      delegation:enabled?{mode,projectRevision:manager?undefined:project?.revision}:undefined,
      managerScope:manager?managerScope:undefined,
      callLimit:callLimit?Number(callLimit):undefined,
      unfocused:unfocused||undefined,plan:!d.project&&(!directMode||!!delivery||manager&&chosen.permission==='read')||undefined,
      manual:!d.project&&pinned||undefined,
      tree:autoDelivery?tree?.tree:targetTree,taskId:manager||path||autoDelivery||recentConsultation?undefined:continuing?.id,
      expected:focus&&!creating&&!manager&&!folder?focused?.latest:!autoDelivery&&!unfocused?recentConsultation?.latest:undefined,
      deliveryFor:manager?undefined:deliveryFor,reopen:continuing?.closed?continuing.latest:undefined,fresh,reference:reference?.project,
      infer:!designated&&!d.project&&!callLimit&&!creating&&!focus&&!manager&&!folder&&!choice&&
        (checkOthers||!steering||working.filter(job=>job.project===selected).length>1),
      permission:chosen.permission!,review:!!chosen.review,test:!!chosen.test}
    if(await perform(command)) {
      nominate(undefined)
      if(path||manager||switchingProject||creating&&!d.project){pick('');setTree(undefined)}
      if(creating||path||manager||switchingProject)setFocus(undefined)
      // 只有受理成功才消费本次提交的权限和参考项目，失败时保留供重试。
      refer(value=>value===reference?undefined:value)
      setManagerScope(value=>value===managerScope?undefined:value)
      setDelegated('')
      setCallLimit('')
      setTurnPermission(value=>value===turnPermission?undefined:value)
      newSession(false)
      toggleTree(false)
    }
  }
  // 交由主会话重新计算任务和策略。切换筛选或改写正文时取消这一次发送。
  useEffect(()=>{
    if(!boardSend)return
    setBoardSend(undefined)
    if(board==='chat'&&boardSend.body===draft.body&&(!boardSend.project||selected===boardSend.project))void submit()
    else setError('目标已改变，请核对执行项目后发送。')
  },[boardSend])
  useEffect(()=>{
    if(!pending)return
    // 等待草稿、停止回执或权限加载时如用户切换了目录，保留正文并取消原发送意图。
    if(pending.nomination!==nomination||pending.grant!==grant||staleScope||pending.callLimit!==callLimit||pending.managerScope!==managerScope||pending.body!==draft.body||pending.target!==target||pending.reference!==reference||
      pending.task&&pending.task!==continuing?.id)return queue(undefined)
    if(w.busy||stoppingHere||(!overview&&!policy&&!error))return
    queue(undefined)
    if(policy||overview)void submit()
  },[pending,grant,nomination,w.busy,stoppingHere,draft.body,target,continuing?.id,reference,managerScope,callLimit,staleScope,policy,overview,error,view])
  /** 在项目 id（UUID）内预览 path（相对路径）；job（可选任务）限定工作树，移除行号后交给服务复核目录。 */
  async function file(id:string,path:string,job?:Job) {
    const root=projects.find(p=>p.chatId===id)?.project
    if(!root)return
    const relative=path.replace(/:\d+(?::\d+)?$|#L\d+$/,'').replace(/^\.\//,'')
    const cwd=job?.cwd??root.path
    const result=await w.agent({kind:'file',project:id,tree:job?.tree,path:relative.startsWith(cwd+'/')?relative.slice(cwd.length+1):relative})
    if(result.file!==undefined)setPreview({path,source:result.file})
    else setError(result.error??'文件不可读。')
  }
  /** 调用宿主安全外部打开：支持在编辑器或 Finder 打开当前项目、工作树或单文件。 */
  async function reveal(app:'finder'|'editor',targetPath?:string,job?:Job) {
    const targetProject=job?.project??selected
    if(!targetProject||targetProject==='manager')return
    const cleanPath=targetPath?.replace(/:\d+(?::\d+)?$|#L\d+$/,'').replace(/^\.\//,'')
    const result=await w.agent({kind:'reveal',project:targetProject,tree:job?.tree??tree?.tree,path:cleanPath||undefined,app})
    if(result.error)setError(result.error)
  }
  const windows=!!window.bandi.tools&&!window.bandi.nativeWindowControls
  const fileScope=JSON.stringify([d.chatId,selected,targetTree,worktree])
  const currentScope=useRef(fileScope)
  currentScope.current=fileScope
  useLayoutEffect(()=>{if(windows)setAttachments([])},[windows,fileScope])
  /** Windows 只把宿主核实过的项目相对路径写入草稿。先取完拖放数据，再等待核验。 */
  async function handleDrop(event:React.DragEvent) {
    event.preventDefault()
    setDragging(false)
    if(locked)return
    const root=project?.project?.path
    const paths:string[]=[]
    const files=Array.from(event.dataTransfer.files,item=>window.bandi.getFilePath?.(item)??'')
    for(const raw of files) {
      if(windows) {
        if(!raw||!selected||worktree)return setError('请选择已有项目或工作树，再拖入其中的文件。')
        const result=await w.agent({kind:'referencePath',project:selected,tree:targetTree,path:raw})
        if(!result.file)return setError(result.error??'无法引用该文件。')
        paths.push(/\s/.test(result.file)?'"'+result.file+'"':result.file)
        continue
      }
      if(!raw)continue
      if(root&&raw.startsWith(root+'/'))paths.push(raw.slice(root.length+1))
      else paths.push(/\s/.test(raw)?`"${raw}"`:raw)
    }
    if(!paths.length) {
      const text=event.dataTransfer.getData('text/plain').trim()
      if(text)paths.push(text)
    }
    if(!paths.length)return
    if(windows&&(currentScope.current!==fileScope||current.current.draft?.body!==draft.body))return setError('项目或草稿已变化，请重新拖入。')
    const addition=paths.join(' ')
    const next=(draft.body?(draft.body.endsWith(' ')||draft.body.endsWith('\n')?draft.body:draft.body+' '):'')+addition+' '
    if(next.length<=64000)w.update({body:next})
    editor.current?.focus()
  }
  /** Windows 先由本人选择当前检出内的新图片，Mac 沿用宿主隔离附件目录。 */
  function handlePaste(event:React.ClipboardEvent<HTMLTextAreaElement>) {
    if(locked)return
    const items=Array.from(event.clipboardData?.items??[])
    const imageItem=items.find(item=>['image/png','image/jpeg','image/webp'].includes(item.type))
    if(!imageItem)return
    const blob=imageItem.getAsFile()
    if(!blob)return
    event.preventDefault()
    if(windows&&(!selected||worktree))return setError('请选择已有项目或工作树，再粘贴截图。')
    const mime=imageItem.type as 'image/png'|'image/jpeg'|'image/webp'
    const reader=new FileReader()
    reader.onload=async()=>{
      const dataUrl=typeof reader.result==='string'?reader.result:''
      const comma=dataUrl.indexOf(',')
      if(comma<0)return
      const data=dataUrl.slice(comma+1)
      if(windows&&currentScope.current!==fileScope)return setError('项目已变化，请重新粘贴。')
      const result=await w.agent({kind:'attachImage',mime,data,...(windows?{project:selected,tree:targetTree}:{})})
      if(result.error||!result.attachment){setError(result.error??'截图粘贴失败，请重试。');return}
      if(windows&&currentScope.current!==fileScope)return setError('截图已保存，项目已变化，请重新引用。')
      const {path:savedPath,name}=result.attachment
      setAttachments(prev=>[...prev,{path:savedPath,name,preview:dataUrl}])
      const tag=`[截图附件: ${savedPath}]`
      const base=current.current.draft?.body??''
      const next=(base?base+'\n':'')+tag
      if(next.length<=64000)w.update({body:next})
    }
    reader.readAsDataURL(blob)
  }
  /** 移除已粘贴的截图附件并同步从草稿中删除对应路径标记。 */
  function removeAttachment(targetPath:string) {
    setAttachments(prev=>prev.filter(item=>item.path!==targetPath))
    const tag=`[截图附件: ${targetPath}]`
    const next=draft.body.replace('\n'+tag,'').replace(tag,'').trimStart()
    if(next!==draft.body)w.update({body:next})
  }
  /** 将 body（问题正文）放入当前输入框，用户再次发送前不执行。 */
  function fill(body:string) {
    if(draft.body.trim())return setError('请先处理现有草稿。')
    w.update({body})
    editor.current?.focus()
  }
  const choices=projectChoices(projects)
  const managerNames=managerScope?.projects.flatMap(({project})=>{
    const choice=choices.get(project)
    return choice?[projectLabel(choice)]:[]
  }).join('、')
  const projectOptions=Array.from(choices,([id,entry])=><option value={id} key={id}
    aria-label={entry.duplicate?projectLabel(entry):undefined}>{projectLabel(entry)}</option>)
  /** 返回 id（项目编号）在重名时的完整标签，唯一项目沿用 fallback（原显示名）。 */
  function localName(id:string,fallback:string) {
    const choice=choices.get(id)
    return choice?.duplicate?projectLabel(choice):fallback
  }
  const header=project?localName(project.chatId,project.title):path?.split('/').at(-1)??'总管'
  const directory=path??tree?.cwd??(targetTree?newest.find(job=>job.tree===targetTree)?.cwd:project?.project?.path)
  /** 切换 task（可选 AgentTask），省略时回到主会话全部记录。切换后取消尚未提交的发送意图。 */
  function openTask(task?:AgentTask) {
    w.setTaskCenter(false)
    setBoard('chat')
    showSources(false)
    showHistory(undefined)
    queue(undefined)
    setManagerScope(undefined)
    setCallLimit('')
    if(task&&!draft.body.trim())nominate(undefined)
    setFocus(task?.id)
    pinDraft(!!task&&!!draft.body.trim())
    pick(task?.project??'')
    setTree(task?.tree?{tree:task.tree}:undefined)
    refer(undefined)
    newSession(false)
    toggleTree(false)
    setSummary('')
    setError('')
    follow.current=true
    showDrawer(false)
    requestAnimationFrame(()=>editor.current?.focus())
  }
  /** 跳到 viewName（BoardView）并按 projectId（可选项目 UUID）筛选。taskId 只用于记忆来源跳转。 */
  function switchBoard(viewName:BoardView,projectId='',taskId?:string) {
    if(d.project){
      if(w.boardJump)w.boardJump.current={view:viewName,project:projectId,task:taskId}
      w.setTaskCenter(false)
      void w.open(d,d.chats[0].chatId)
      return
    }
    openTask()
    setBoard(viewName)
    setBoardProject(projectId)
    if(viewName==='chat'&&projectId)pick(projectId)
  }
  /** 打开 projectId（项目编号）的记忆，job（可选回合编号）仅用于手动提取。 */
  function manage(projectId:string,job?:string){
    showSources(false)
    if(d.project&&projectId!==d.chatId){
      if(w.boardJump)w.boardJump.current={view:'chat',memory:projectId}
      void w.open(d,d.chats[0].chatId)
      return
    }
    setMemory({project:projectId,job})
  }
  /** 核实 projectId、taskId（两个 UUID）对应的记忆来源，回到主会话后才切换任务。 */
  function openSource(projectId:string,taskId:string){
    setMemory(undefined)
    if(d.project)return switchBoard('chat',projectId,taskId)
    const task=tasks.find(task=>task.project===projectId&&task.id===taskId)
    if(!task){setError('来源任务已不可用，请刷新项目。');return}
    openTask(task)
  }
  /** 续接 job（Job）所属的原任务或旧项目会话。 */
  function resume(job:Job) {
    const task=tasks.find(row=>row.id===job.taskId||!!job.taskId&&row.relatedTaskId===job.taskId)
    if(task)return openTask(task)
    const conversation=conversations.find(row=>row.project===job.project&&row.id===job.taskId)
    if(conversation)return openTask(conversation)
    openTask()
    pick(job.manager?'manager':job.project)
    setTree(job.tree?job:undefined)
  }
  const runningCount=focus?tasks.filter(task=>task.status==='执行中'||task.status==='待确认').length:working.length
  const approvalCount=view?.pendingApprovals??notices.length
  /** 定位 job（Job 任务记录）并暂停自动跟随，approval（可选 Approval）指定本回合中待处理的表单。 */
  function locate(job:Job,approval?:Approval) {
    follow.current=false
    showDrawer(false)
    const form=approval&&document.getElementById('approval-'+job.id+'-'+approval.id)
    const destination=form??document.getElementById('job-'+job.id)
    destination?.scrollIntoView({block:'start'})
  }
  /** 复用主会话新建入口，项目独立页只切到本轮新会话。 */
  function createTask() {
    // 重复点新建也只记住最初的手选值，避免把自动推断的默认项目当作手选。
    if(!fresh)beforeNewTask.current=picked
    openTask()
    pick(selected)
    newSession(true)
  }
  function cancelNewTask() {
    const previous=beforeNewTask.current
    pick(previous==='manager'||registered.has(previous)?previous:'')
    newSession(false)
  }
  /** 按 id（string 在册项目编号）切换项目，项目独立页先经过保存与订阅核验。 */
  function jumpProject(id:string) {
    if(d.project)return void w.open(d,id)
    openTask()
    pick(id)
  }
  /** 将提及绑定到 id（项目编号或 manager）或 task（可选 AgentTask），已有正文时沿用本轮手选规则。 */
  function mentionTarget(id:string,task?:AgentTask) {
    if(task)openTask(task)
    else jumpProject(id)
    pinDraft(!!draft.body.trim())
  }
  /** 通过系统选框添加项目。仅在成功绑定后用 body（已移除当前提及的草稿 string）替换原搜索片段。 */
  async function addMentionProject(body:string) {
    try {
      const added=await w.changeProject(undefined,id=>{
        if(draft.body!==body)w.update({body})
        mentionTarget(id)
      })
      if(!added)editor.current?.focus()
    } catch(cause) {setError(cause instanceof Error?cause.message:'添加项目失败，请重试。')}
  }
  const picker=useMentionPicker({body:draft.body,locked:locked||!!d.project||w.taskCenter,busy:w.busy,
    members:roster,nominate:(member,role)=>{
      const project=member.project??inspectedProject
      if(!inspectedProject)mentionTarget(project)
      nominate({project,member,role})
    },
    projects:choices,tasks,tools,routes:view?.project===inspectedProject?view?.policy?.roles:undefined,
    fallback:d.defaultEngine,update:body=>w.update({body}),target:mentionTarget,add:addMentionProject,error:setError})
  useEffect(()=>window.bandi.onMenuCommand?.(command=>{
    if(document.querySelector('dialog[open]:not(.commandPalette)'))return
    if(command==='command-palette')showPalette(value=>!value)
    else {showPalette(false);createTask()}
  }),[selected,picked,fresh])
  /** 从左侧导航或命令面板打开当前工作空间的对话记录，保留主会话选择。 */
  function openHistory(){showSources(false);showHistory({})}
  const navProject=board==='chat'?(d.project?d.chatId:focused?.project??''):boardProject
  function manageMembers(postId?:string) {
    const project=roster?.find(person=>person.postId===postId)?.project||inspectedProject
    if(project)setTeamDialog({project,postId})
    else if(projects.length)setTeamDialog({project:projects[0].chatId})
    else onTeam?.()
  }
  const commands=teamDialog?<TeamDialog key={teamDialog.project} workspace={w} project={teamDialog.project} initial={teamDialog.postId}
    settings={onTeam} close={()=>{setTeamDialog(undefined);reload(n=>n+1)}}/>:personal?<PersonalDesk action={personal.action} close={()=>setPersonal(undefined)} done={result=>{
    if(personal.body&&current.current.draft?.body===personal.body)w.update({body:''})
    openTask()
    setReceipt(result)
    setPersonal(undefined)
  }}/>:memory?<MemoryDialog key={memory.project+memory.job} workspace={w} project={memory.project} job={memory.job}
    close={()=>{setMemory(undefined);reload(n=>n+1)}} openTask={openSource}/>:history?<BotHistory workspace={w} target={history}
    openTask={openTask} showNav={()=>showSources(true)} close={()=>showHistory(undefined)}/>:palette&&<CommandPalette projects={choices} tasks={tasks} close={()=>showPalette(false)} openProject={jumpProject} openTask={openTask}
    actions={[
    ...(notices.length?[{label:`处理下一项待确认 (${notices.length})`,run:()=>locate(notices[0].job,notices[0].approval)}]:[]),
    {label:'新建任务',run:createTask},{label:'待我确认',run:()=>switchBoard('pending')},{label:'项目看板',run:()=>switchBoard('board')},
    {label:'成员队列',run:()=>switchBoard('members')},{label:'Bot 对话记录',run:openHistory},
    ...(!d.project?[{label:fastMode?'切换为先出方案模式':'切换为快速直跑模式',run:()=>{
      const next=!fastMode
      setFastMode(next)
      try {localStorage.setItem(fastModeKey,String(next))}catch { /* 当前会话生效 */ }
    }}]:[]),
    {label:collapsed?'展开任务检查栏':'收起任务检查栏',run:()=>collapseInspector(!collapsed)},
    ...(selected&&!manager?[{label:'在编辑器中打开当前项目',run:()=>void reveal('editor')},
      {label:'在 Finder 中打开当前项目',run:()=>void reveal('finder')}]:[]),
    {label:'任务中心',run:()=>{
      if(d.project)void w.open(d,d.chats[0].chatId)
      setBoard('chat')
      w.setTaskCenter(true)
    }},{label:d.project?'问答与资料':'资料与历史',run:questions},
    ...(!d.project&&window.bandi.personalDesk?(Object.keys(deskActions) as DeskAction[]).map(action=>({label:deskActions[action],run:()=>setPersonal({action})})):[]),
    ...(onEngines?[{label:'AI 引擎与客户端设置',run:onEngines}]:[]),
    ...(onTeam||roster?.length?[{label:'班底管理',run:()=>manageMembers()}]:[]),...(toggleTheme?[{label:'切换浅色/深色',run:toggleTheme}]:[]),
    ...(selected&&policy?[{label:'项目设置',run:()=>{setBoard('chat');w.setTaskCenter(false);setConfig(true)}},
      {label:'管理灵魂与记忆',run:()=>manage(selected)}]:[])]}/>
  const navigation=<div className={'sourceList col'+(sources?' open':'')} onKeyDown={e=>{if(e.key==='Escape')showSources(false)}}>
    <button className="closePane" onClick={()=>showSources(false)}>关闭侧栏</button>
    {nav(undefined,{tasks,current:board==='chat'&&!w.taskCenter?focused?.id:undefined,history:openHistory,open:openTask,jobs,tools,view:board,
      team:roster,owners:view?.owners,manageMembers,
      pendingMemory:view?.pendingMemory,projectRoles:inspectedProject?view?.policy?.roles:undefined,
      historyOpen:!!history&&!history.job,onAdded:id=>{if(!d.project&&!draft.body.trim())switchBoard('chat',id)},
      onCenter:()=>{showSources(false);showHistory(undefined);setBoard('chat')},
      project:navProject,onView:switchBoard,onMemory:manage,onSettings:projectId=>{
        switchBoard('chat',projectId)
        setConfig(true)
      },onTeam,advice:(project,action)=>w.agent({kind:'advice',project,action})})}
  </div>
  if(w.taskCenter&&!d.project)return <>{commands}{navigation}<main className="chat col agentCenter">
    <div className="top spread"><button className="closePane" onClick={()=>showSources(true)}>侧栏</button><h2>任务中心</h2><div className="row">
      <button className="link" onClick={()=>switchBoard('chat')}>返回主会话</button>
      <button className="btn primary" onClick={createTask}>＋ 新任务</button></div></div>
    {error&&<div role="alert" className="warning">{error}</div>}
    {view?.notificationFailed&&<div role="status" className="warning">系统通知发送失败。请在 Mac「系统设置 → 通知」中检查 OnCue 或 Electron 的通知权限。后台进度同时显示在 Dock 角标。</div>}
    <TaskList expanded tasks={tasks} names={choices} open={openTask}/>
  </main></>
  if(board!=='chat'&&!d.project)return <>{commands}{navigation}
    <TaskBoard key={board} view={board} tasks={tasks} jobs={jobs} names={choices} running={view?.running} held={view?.held} concurrency={view?.concurrency}
      theme={theme} toggleTheme={toggleTheme} tools={tools} onEngines={onEngines??(()=>onTeam?.())}
      project={boardProject} onProject={setBoardProject}
      contextBoard={<ContextBoardButton key={boardProject} project={boardProject} tasks={[...tasks,...conversations]} workspace={w}/>}
      open={openTask} repair={openRepair} locate={(job,approval)=>{resume(job);setDestination({job,approval})}} perform={perform}
      onChat={()=>switchBoard('chat',boardProject)} showNav={()=>showSources(true)}
      create={()=>{beforeNewTask.current=boardProject;switchBoard('chat',boardProject);newSession(true)}}
      notice={error&&<p className="warning" role="alert">{error}</p>}>
      <form className="boardComposer row" onSubmit={event=>{
        event.preventDefault()
        if(locked||!draft.body.trim()||pending)return
        switchBoard('chat',boardProject)
        setBoardSend({body:draft.body,project:boardProject})
      }}>
        <RoleAvatar role="总管" size={29}/><input className="flex" aria-label="看板需求" maxLength={64000} placeholder="告诉总管你想做什么…"
          {...picker.field} disabled={locked} onKeyDown={e=>{
            if(!picker.handleKey(e)&&e.key==='Enter'&&(e.nativeEvent.isComposing||e.keyCode===229||e.repeat))e.preventDefault()
          }}/>
        {designated&&<button type="button" className="link" aria-label="取消点名" onClick={()=>nominate(undefined)}>
          {actorLabel(designated.member)} · {agentRoles[designated.role]} ×</button>}
        {picker.button}{picker.popup}
        <button className="send" aria-label="发送看板需求" disabled={locked||!draft.body.trim()||!!pending} type="submit"><ArrowUp/></button>
      </form>
    </TaskBoard></>
  const sidebar=<><div className="tabs spread"><b className="on">任务与项目</b></div>
    <div className="details"><section className="detailCard">
      {!d.project&&<><h3>OnCue 总管</h3><p>{projects.length} 个项目 · {runningCount} 项执行中 · {approvalCount} 项待确认</p>
        {!!view?.tokens&&<p className="small">累计用量 · {view.tokens.toLocaleString()} tokens</p>}
        <button className="link" onClick={()=>{openTask();setSummary('任务进度')}}>查看全部项目进度</button></>}
      {!manager&&<><h3>执行目录</h3><b className="row"><Folder/>{header}</b></>}
      <p className="explain projectPath" title={directory}><bdi dir="ltr">{directory}</bdi></p>
      <div className="stackTags row">{view?.stack?.map(name=><span key={name} className="pill">{name}</span>)}</div>
      {policy?.memory&&<details><summary>项目记忆</summary><p>{policy.memory}</p></details>}
      {!!view?.handoffs?.length&&view.project===selected&&<details className="handoff"><summary>旧版交接摘要 · 最近 {view.handoffs.length} 条</summary>
        {view.handoffs.map((note,i)=><p key={i}>{note}</p>)}
        <button className="link" onClick={()=>{if(window.confirm('清空当前项目所有工作树的全部旧版交接摘要？任务记录和任务上下文会保留。'))void perform({kind:'forget',project:selected})}}>清空旧版交接摘要</button></details>}
      {!!view?.next&&<p className="small">下次检查 · {new Date(view.next).toLocaleString()}</p>}
      {d.project&&!tree&&<><input type="search" className="navSearch fileSearch" placeholder="搜索项目文件" aria-label="搜索项目文件" value={filter} onChange={e=>search(e.target.value)}/>
        <div className="projectChoices">{w.projectPaths.filter(p=>p.toLowerCase().includes(filter.toLowerCase())).map(path=>
          <button key={path} className="row" onClick={()=>void file(selected,path)}><FileCode2/>{path}</button>)}</div></>}
    </section>
    {!!notices.length&&<section className="detailCard"><h3>待你确认 · {notices.length}</h3>
      {notices.map(({job,approval},i)=><button key={job.id+':'+approval.id+':'+i} className="jobLink" onClick={()=>locate(job,approval)}>{localName(job.project,job.name)} · {approval.title}</button>)}</section>}
    {!d.project?<TaskList tasks={tasks} names={choices} current={currentTask?.id} open={openTask}/>:
    <section className="detailCard"><h3>执行记录 · {view?.total??0}</h3>
      {newest.slice(0,12).map(job=><button className="jobLink" key={job.id} onClick={()=>locate(job)}>
        <span>{job.question}</span><small>{localName(job.project,job.name)} · {job.approvals.length?'待确认':job.phase===policyPending?policyPending:states[job.state]}</small></button>)}
      {!jobs.length&&<p className="explain">发送需求后在这里跟进执行进度。</p>}
      {!!view?.tokens&&<small>客户端报告用量 · {view.tokens.toLocaleString()} tokens</small>}
    </section>}</div></>
  const permissionButton=<button className="trustPill" disabled={!policy||manager||readRole}
    title={trustHint} aria-label={'本轮权限：'+permissions[permission]+'。'+trustHint}
    onClick={()=>choosePermission(permission==='read'?'ask':permission==='ask'?'edit':'read')}>
    {permissions[permission]}</button>
  const treeOption=tree&&!folder?<button className="link" onClick={()=>setTree(undefined)}>工作树 {tree.tree?.slice(0,8)} ×</button>:
    <label title="基于 HEAD 在项目旁创建 oncue 分支和独立目录"><input type="checkbox" checked={worktree} onChange={e=>toggleTree(e.target.checked)}/>独立工作树</label>
  // 主会话复用自动归属和项目策略。只在用户打开顶栏项目标签后展示本轮手动覆盖项。
  const hasOptions=!d.project&&projects.length>0
  const changedPermission=policy&&!manager&&permission!==policy.permission
  const inspectedJob=newest.find(job=>job.question!=='/compact'&&(focus?job.taskId===focus:!selected||job.project===selected))
  const pendingProposalJob=!creating&&currentTask?newest.find(job=>job.taskId===currentTask.id&&job.id===currentTask.latest&&
    job.proposal?.status==='pending'&&job.state==='attention'&&allowsGoal(job,'revise')):undefined
  const quickConfirmProposal=!!pendingProposalJob&&allowsGoal(pendingProposalJob,'confirm')&&confirmWords.test(draft.body.trim())
  /** 打开 task（AgentTask）的文件确认窗。若 latest（可选 Job）为受阻回合，沿用仍有效的推送选择。 */
  function selectFiles(task:AgentTask,latest?:Job) {
    const push=task.edition!=='accepted'&&(!latest||!deliveryStopped(latest)||!!(latest.confirmedPlan?.delivery?.push&&latest.authorization?.push))
    setDeliverTarget({task,push})
  }
  return <>
    {commands}{navigation}
    <main className="chat col agentDesk"><div className="top spread">
      <button className="topAction mobileJobs" aria-expanded={sources} onClick={()=>{showDrawer(false);showSources(!sources)}}>侧栏</button>
      <div className="row flex"><img src={logo} width="24" alt=""/><h2>{localName(d.chatId,d.title)}</h2>
        {hasOptions?<button className="tag turnTarget" aria-label="本轮选项" title={header+' · 本轮选项'} popoverTarget="turn-options">
          <span>{header}</span>{changedPermission&&<small>{permissions[effective]}</small>}<ChevronDown size={12}/>
        </button>:<span className="tag">{d.project?'项目智能体':'总管'}</span>}
      </div>
      <div className="row"><BoardTools perform={d.project?undefined:perform} running={view?.running} held={view?.held} concurrency={view?.concurrency} theme={theme} toggleTheme={toggleTheme} tools={tools} onEngines={onEngines??(()=>onTeam?.())}/>{!d.project&&<button className="topAction row" onClick={createTask}>＋ 新任务</button>}
        <button className="boardIcon" aria-label="命令面板" title="搜索项目、任务或命令 (⌘K)" onClick={()=>showPalette(true)}><Search size={16}/></button>
        {selected&&<button className="topAction row" onClick={()=>setConfig(true)} disabled={!policy}><Settings2/>项目设置</button>}
        {collapsed&&<button className="restoreInspector row topAction" aria-label="展开任务检查栏" aria-controls="task-inspector" aria-expanded={false}
          title="展开任务检查栏" onClick={()=>collapseInspector(false)}><PanelRightOpen size={15}/>检查栏
          {inspectedJob?.diff&&(inspectedJob.added!==undefined||inspectedJob.removed!==undefined)&&
            <small className="diffBadge">+{inspectedJob.added??0} −{inspectedJob.removed??0}</small>}
        </button>}
        <button className="topAction row mobileJobs" aria-expanded={drawer} onClick={()=>{showSources(false);showDrawer(!drawer)}}><ListChecks/>任务</button></div></div>
      {hasOptions&&<div className="agentTools turnOptions" id="turn-options" popover="auto" role="group" aria-label="本轮选项">
        <label>执行项目<select aria-label="执行项目" value={folder||switchingProject?'':picked} disabled={!!folder} onChange={e=>{
          openTask()
          pick(e.target.value)
          pinDraft(!!draft.body.trim())
        }}>
          <option value="">自动 · {header}</option><option value="manager">OnCue 总管</option>{projectOptions}</select></label>
        {canDelegate&&<label>总管派发<select aria-label="总管派发" value={mode} disabled={w.sending} onChange={event=>{
          const next=event.target.value as Mode
          setMode(next)
          try {localStorage.setItem(modeKey,next)}catch { /* 本窗口保留选择。 */ }
        }}>{Object.entries(modes).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>}
        {(!continuing||callLimit)?<>
          <label>累计调用上限 <input aria-label="累计调用上限" inputMode="numeric" placeholder="可选" style={{width:90}}
            value={callLimit} disabled={w.sending} onChange={e=>setCallLimit(e.target.value.trim())}/></label>
          <small>从首次调用计数，含分工、测试、独审和重试。用尽后须追加。{manager&&'本次总管与派发任务共享。'}</small>
        </>:<small>在原任务卡设置或追加累计调用预算。</small>}
        {manager?<>
          <label>派发权限上限<select aria-label="派发权限上限" value={chosen.permission??'ask'} disabled={w.sending}
            onChange={e=>choosePermission(e.target.value as AgentPolicy['permission'])}>
            <option value="read">分析</option><option value="ask">开发 · 按需确认</option></select></label>
          <b>本次提供给总管模型</b>
          <small>勾选项目后提供项目名、任务数、最近任务的标题、目标、状态、阶段、风险和待答数，供汇报或分工。</small>
          {projects.map(({chatId,title,revision})=><label key={chatId}>
            <input type="checkbox" disabled={steering||w.sending} checked={!!managerScope?.projects.some(row=>row.project===chatId)}
              onChange={e=>{
                const rows=managerScope?.projects??[]
                const next=e.target.checked?[...rows,{project:chatId,revision}]:rows.filter(row=>row.project!==chatId)
                setManagerScope(next.length?{projects:next,results:false}:undefined)
              }}/>{localName(chatId,title)}</label>)}
          <label><input type="checkbox" disabled={!managerScope||steering||w.sending} checked={!!managerScope?.results}
            onChange={e=>managerScope&&setManagerScope({...managerScope,results:e.target.checked})}/>附上最近问题和回报</label>
        </>:<label>参考项目<select aria-label="参考项目" value={reference?.project??''}
          onChange={e=>refer(e.target.value?{project:e.target.value}:undefined)}><option value="">无</option>{projectOptions}</select></label>}
        {batching&&<small>{manager?'多项目请逐行写明项目名。':''}{mode==='auto'&&'勾选授权后本次生效。'}建树、整合和受控操作仍逐次审批，交付版本由本人签收。</small>}
        {batching&&mode==='auto'&&<label><input type="checkbox" checked={enabled} disabled={w.sending||!callLimit||manager&&!managerScope||chosen.permission==='edit'}
          onChange={e=>setDelegated(e.target.checked?grant:'')}/>授权本次自主派发 · {manager?managerNames:project?.title} · {permissions[chosen.permission??'ask']} · {callLimit||'请设置上限'} 次</label>}
        {!manager&&<>
          <div className="spread">本轮权限{permissionButton}</div>
          {policy&&permission!==effective&&<small>项目限制为{permissions[effective]}</small>}
          {treeOption}
          {selected&&<div className="row turnRevealRow">
            <button type="button" className="link row" onClick={()=>void reveal('editor')}><ExternalLink size={13}/>编辑器打开</button>
            <button type="button" className="link row" onClick={()=>void reveal('finder')}><FolderOpen size={13}/>Finder 打开</button>
          </div>}
        </>}
      </div>}
      {!!notices.length&&<button className="triageBar" onClick={()=>locate(notices[0].job,notices[0].approval)}>待你确认 {notices.length} 项</button>}
      {w.error&&<div className="warning spread">{w.error}<button className="link" onClick={()=>void w.open(d)}>重新连接</button></div>}
      <section className="feed col" ref={feed} onScroll={e=>{
        const node=e.currentTarget
        const gap=node.scrollHeight-node.clientHeight-node.scrollTop
        follow.current=gap<64
        setScrolledUp(gap>240)
      }}>
        {jobs.length||summary||receipt&&!focus?<div className="history">
          {(older.length?before:view?.older)&&<button className="link" onClick={async()=>{
            const result=await w.agent({kind:'list',project:selected||undefined,taskId:focus,before:before??view?.older})
            if(result.view){follow.current=false;setBefore(result.view.older);setOlder([...result.view.jobs,...older])}
          }}>加载更早记录</button>}
          {jobs.map(job=>{
            const owner=tasks.find(row=>row.id===job.taskId&&row.project===job.project)
            const latest=owner?.latest===job.id&&!owner.active&&!owner.pending?owner:undefined
            const superseded=owner?.latest&&owner.latest!==job.id&&job.finished
            const task=latest?.closed?undefined:latest
            const canCommit=!!task&&canSelectFiles(task,job)
            const canFinish=!!task&&allowsGoal(task,'finish')&&!job.diff&&!task.edition&&!task.consultation&&!task.proposal
            const budgetOwner=owner??conversations.find(row=>row.id===job.taskId&&row.project===job.project)
            const budgetTarget=!d.project&&budgetOwner?.latest===job.id&&!budgetOwner.closed?budgetOwner.id:undefined
            return <TaskRow key={job.id} names={choices} job={job} historical={!currentIds.has(job.id)}
              budgetTarget={budgetTarget} budget={job.manager?view?.budgets?.[job.id]:budgetTarget?budgetOwner?.budget:undefined}
              repair={task?.decision?.failure?.canRepair?()=>openRepair(task):undefined}
              edition={superseded?'history':latest?.edition} inspectEdition={latest?.edition?()=>setEditionTarget(latest):undefined}
              latest={!!task} file={path=>void file(job.project,path,job)}
              perform={perform} manage={manage} openSource={openSource} fileGrant={view?.fileGrants?.[job.id]}
              inspectDiff={job.diff?()=>{resume(job);openInspector('差异')}:undefined}
              commit={canCommit?()=>selectFiles(task,job):undefined}
              finish={canFinish?async()=>{
                if(await perform({kind:'finish',project:task.project,taskId:task.id,latest:task.latest,closed:true}))openTask()
              }:undefined}
              history={()=>showHistory({project:job.project,taskId:job.taskId&&tasks.find(row=>row.relatedTaskId===job.taskId)?.id||job.taskId,job})}
              control={action=>void perform({kind:'control',job:job.id,action})}
              dispatch={async assignment=>{
                follow.current=true
                await perform({kind:'dispatch',job:job.id,assignment})
              }}
              answer={(approval,value)=>void perform({kind:'answer',job:job.id,approval,value})}
              resume={()=>resume(job)}
              stop={()=>void perform({kind:'stop',job:job.id})} retry={()=>{
                resume(job);fill(job.question)
              }}/>
          })}
          {summary&&<section className="detailCard" aria-label="任务汇总">
            <div className="spread"><h3>{summary} · {projects.length} 个项目，{working.length} 项执行中</h3>
              <button aria-label="关闭任务汇总" onClick={()=>setSummary('')}><X/></button></div>
            {view?.summary?.map(row=><button className="jobLink" key={row.project} onClick={()=>{
              openTask();pick(row.project)
            }}><b>{localName(row.project,row.name)} · {row.count} 项任务</b>　{row.phase??'暂无任务'}
              <span>{row.question}</span><small>{row.result}</small></button>)}
            {!projects.length&&<p>粘贴文件夹路径和需求即可开始第一项任务。</p>}</section>}
          {receipt&&!focus&&<PersonalReceipt key={receipt.id} result={receipt}/>}
        </div>:<div className="agentWelcome col"><RoleAvatar role="总管" size={58}/>
          <h1>{d.project?'在 '+d.title+' 中开始工作':'今天想推进什么？'}</h1>
          <p>{d.project?'输入需求，智能体会在当前目录中阅读、执行和验证。':'直接和 OnCue 聊天，或粘贴文件夹路径，让总管安排工作。'}</p>
          {(d.project?['这个项目是做什么的？','检查当前 Git 变更，找出需要修复的问题']:['查看全部任务进度','帮我梳理今天的开发计划']).map(text=><button key={text} className="spread" onClick={()=>{
            if(!d.project&&text==='查看全部任务进度')setSummary(text)
            else fill(text)
          }}>{text}<ChevronRight/></button>)}
        </div>}
      </section>
      {scrolledUp&&jobs.length>0&&<button type="button" className="scrollLatestBtn row" onClick={()=>{
        follow.current=true
        setScrolledUp(false)
        feed.current?.scrollTo({top:feed.current.scrollHeight,behavior:'smooth'})
      }}><ArrowDown size={14}/>{working.length?'查看实时进展':'回到最新'}</button>}
      <div className="bottom">
        {needsRecipient&&<p className="agentHint warm">这份草稿曾点名成员，请重新选择。
          <button className="link" onClick={()=>nominate(undefined)}>取消原点名</button></p>}
        {!d.project&&<div className="agentHint taskContext" aria-label="当前任务">
          {focused&&<button className="link" onClick={()=>openTask()}>全部记录</button>}
          {currentTask?<><i className="repoDot" style={{background:projectTone(currentTask.project)}}/><strong title={currentTask.title}>{currentTitle.length>24?currentTitle.slice(0,24)+'…':currentTitle}</strong>{!currentTask.decision?.failure&&<span className="taskStatusTag">{currentTask.consultation?'咨询':taskStatusLabel(currentTask)}</span>}
            {currentTask.decision?.failure&&<FailureNotice compact decision={currentTask.decision} repair={()=>openRepair(currentTask)}/>}
            {!active&&canSelectFiles(currentTask,currentJob)&&
              <button className="link" title="选择要提交的文件，保留当前草稿" onClick={()=>selectFiles(currentTask,currentJob)}>提交代码</button>}
            {currentTask.latest&&currentTask.edition&&!active&&!currentTask.pending&&<button className="link" onClick={()=>setEditionTarget(currentTask)}>核对交付版本</button>}
            {currentTask.latest&&(currentTask.closed||allowsGoal(currentTask,'finish'))&&!currentJob?.diff&&!currentTask.edition&&currentTask.status!=='待核实'&&!currentTask.consultation&&!active&&!currentTask.pending&&!currentTask.proposal&&<button className="link" onClick={async()=>{
              if(await perform({kind:'finish',project:currentTask.project,taskId:currentTask.id,latest:currentTask.latest,closed:!currentTask.closed})) {
                if(currentTask.closed)openTask(currentTask)
                else openTask()
              }
            }}>{currentTask.closed?'重新打开':'标记完成'}</button>}
            <button className="link row" title="开启一项新任务" onClick={createTask}><Plus size={12}/>新任务</button></>:!manager&&<strong>新任务 · {header}</strong>}
          {fresh&&<button className="link" onClick={cancelNewTask}>取消新建</button>}
          <button type="button" className={'modeChip row'+(directMode?' fast':'')} aria-pressed={directMode} disabled={budgeted||batching}
            title={directMode?'快速直跑：新任务跳过方案确认直接执行':'先出方案：改动任务先拟定方案，确认后再执行'}
            onClick={()=>{
              const next=!fastMode
              setFastMode(next)
              try {localStorage.setItem(fastModeKey,String(next))}catch { /* 当前会话生效 */ }
            }}>{batching?enabled?modes[mode]:'手动 · 本轮未授权派发':directMode?<><Zap size={12}/>快速直跑</>:<><ClipboardList size={12}/>先出方案</>}</button>
        </div>}
        {!!callLimit&&!overview&&<p className="agentHint">累计调用上限 {callLimit} 次 · {manager?'含总管和派发任务':'本任务全部成员共享'}</p>}
        {quickCommitPrompt&&!pickCommitTask&&<div className="agentHint quickConfirmBar spread" role="status">
          <span>按回车选择要提交的文件</span>
          <button type="button" className="btn primary" disabled={locked||!!pending} onClick={()=>void submit()}>打开快速提交</button>
        </div>}
        {quickConfirmProposal&&pendingProposalJob?.taskId&&pendingProposalJob.proposal&&<div className="agentHint quickConfirmBar spread" role="status">
          <span>检测到待确认{pendingProposalJob.proposal.delivery?'交付':'方案'} v{pendingProposalJob.proposal.version}，可直接点击确认：</span>
          <button className="btn primary" onClick={async()=>{
            const ok=await perform({kind:'proposal',action:'confirm',project:pendingProposalJob.project,
              taskId:pendingProposalJob.taskId!,job:pendingProposalJob.id,version:pendingProposalJob.proposal!.version})
            if(ok)w.update({body:''})
          }}>{pendingProposalJob.proposal.delivery?'确认交付':'确认执行方案'} v{pendingProposalJob.proposal.version}</button>
        </div>}
        {!quickConfirmProposal&&pendingProposalJob?.taskId&&pendingProposalJob.proposal&&!pendingProposalJob.proposal.delivery&&<div className="agentHint proposalGuideBar row" role="status">
          <span>正在审阅方案 v{pendingProposalJob.proposal.version} · 输入修改意见即可直接修订</span>
          {!draft.body.trim()&&<div className="row revisionChips">
            {['缩小修改范围','补充单元测试','保持向后兼容'].map(chip=><button key={chip} type="button" className="revisionChip"
              onClick={()=>{w.update({body:`请修订方案：${chip}。`});editor.current?.focus()}}>{chip}</button>)}
          </div>}
        </div>}
        {d.project&&<details className="agentTools" open>
          <summary>执行选项</summary>
          <div className="row">
            <label><input type="checkbox" checked={fresh} onChange={e=>newSession(e.target.checked)}/>新会话</label>
            {treeOption}
            <label><input type="checkbox" checked={!!chosen.test} onChange={e=>override({...overrides,test:e.target.checked})}/>测试</label>
            <label><input type="checkbox" checked={!!chosen.review} onChange={e=>override({...overrides,review:e.target.checked})}/>审核</label>
          </div>
        </details>}
        {folder?<p className="agentHint projectPath">{'error' in folder?folder.error:(project?'执行目录 · ':'发送后关联并在此目录执行 · ')+path}</p>:
          manager&&!overview&&(managerScope?<p className="agentHint projectPath">本次向总管模型提供 {managerNames} 的任务摘要{managerScope.results?'及最近问题和回报':''}。</p>:
            mentions.length>1&&<p className="agentHint">需要分工时，请在「本轮选项」勾选项目。</p>)}
        {worktree&&!manager&&<p className="agentHint">将在项目旁从 HEAD 创建独立工作树与 oncue 分支。</p>}
        {reference&&<p className="agentHint">参考项目的说明及相关代码片段将随本次需求提供给模型。</p>}
        {!!roster&&!!selected&&!folder&&<div className="agentHint row">
          <select aria-label="点名成员" value={designated?designated.member.postId+':'+designated.role:''} onChange={e=>{
            const [postId,role]=e.target.value.split(':')
            const member=roster.find(m=>m.postId===postId)
            nominate(member?{project:selected,member,role:role as typeof dispatchRoles[number]}:undefined)
          }}><option value="">按岗位分工</option>
            {roster.flatMap(m=>dispatchRoles.filter(r=>m.roles.includes(r)).map(r=><option key={m.postId+r} value={m.postId+':'+r}>
              {actorLabel(m)} · {agentRoles[r]}{m.defaults.includes(r)?'（默认）':''}</option>))}
          </select><button type="button" className="link" onClick={()=>setTeamDialog({project:selected,postId:designated?.member.postId})}>管理项目班底</button>
          {designated&&<>
            <select aria-label="本次客户端" value={designated.route?.engine??engine} onChange={e=>{
              const engine=e.target.value as AgentStart['engine']
              nominate({...designated,route:{engine,model:''}})
            }}><option value="">默认 · {agentName}</option>{cliEngines.map(name=><option key={name}>{name}</option>)}</select>
            {!!(designated.route?.engine??engine)&&<input aria-label="本次模型 ID" placeholder="本次模型 ID（可选）" maxLength={100}
              value={designated.route?.model??''} onChange={e=>nominate({...designated,route:{engine:designated.route?.engine??engine,model:e.target.value}})}/>}
          </>}
        </div>}
        {choice&&assignment&&<p className="agentHint" role="status">任务分工　{turnHint(assignment)}</p>}
        {delivery&&!quickCommitPrompt&&!manager&&!w.sending&&<div className="agentHint" role="status">{deliveryFor&&!deliveryTask?.budget?'发送后自动预检 · ':'交付确认 · '}{delivery.commit?'提交':''}{delivery.push?delivery.commit?'并推送':'推送':''} · {delivery.branch??'当前分支'}</div>}
        {(autoDelivery||pickCommitTask)&&error&&/选择|点选/.test(error)&&<div className="agentHint deliveryPickChips row">
          <span>点选要交付的任务：</span>
          {tasks.filter(row=>row.project===selected).slice(0,6).map(task=><button key={task.id} type="button" className="btn"
            onClick={()=>openTask(task)}>{task.displayTitle??task.title}{task.tree?' · 工作树 '+task.tree.slice(0,8):''}</button>)}
        </div>}
        {w.sending&&<div className="agentHint" role="status">正在确认任务归属和执行环境…</div>}
        {creating&&active&&policy?.parallel&&!worktree&&!d.project&&<div className="agentHint">当前目录忙，Git 项目将从 HEAD 创建独立分支和工作树。</div>}
        {error&&<div className="agentHint warm spread" role="alert">{error}<button onClick={()=>setError('')}><X/></button></div>}
        {w.dirty&&!w.error&&w.reason==='草稿尚未保存'&&<p className="agentHint warm" role="alert">{w.reason}</p>}
        {!!attachments.length&&<div className="agentHint attachmentBar row" aria-label="已附加截图">
          {attachments.map(item=><span key={item.path} className="attachmentChip row">
            <img src={item.preview} alt={item.name}/><span><ImageIcon size={12}/>{item.name}</span>
            <button type="button" aria-label={'移除截图 '+item.name} onClick={()=>removeAttachment(item.path)}><X size={12}/></button>
          </span>)}
        </div>}
        <div className={(d.project?'compose':'compose mainCompose')+(dragging?' dragging':'')}
          onDragOver={event=>{event.preventDefault();if(!locked)setDragging(true)}}
          onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setDragging(false)}}
          onDrop={handleDrop}>
          {!d.project&&<RoleAvatar role={focused?.role??'总管'} size={29}/>}
          <textarea ref={editor} aria-label="草稿" maxLength={64000} readOnly={locked}
            {...(d.project?{value:draft.body,onChange:(e:React.ChangeEvent<HTMLTextAreaElement>)=>w.update({body:e.target.value})}:picker.field)}
            placeholder={d.project?'描述要完成的工作，或输入 /compact 压缩 Codex 上下文…':continuing?.closed?'发送后重新打开并继续这项任务…':continuing?'补充这项任务的要求（可拖入文件或粘贴截图）…':'告诉总管你想做什么（可拖入文件或粘贴截图）…'}
            onPaste={handlePaste}
            onKeyDown={event=>{
              if(picker.handleKey(event))return
              if(event.key!=='Enter'||event.nativeEvent.isComposing||event.keyCode===229||event.shiftKey||event.metaKey||event.ctrlKey)return
              event.preventDefault()
              if(locked||event.repeat)return
              if(event.altKey){const input=event.currentTarget;input.setRangeText('\n',input.selectionStart,input.selectionEnd,'end');w.update({body:input.value})}
              else void submit()
            }}/>
          {!d.project&&<>{picker.button}{picker.popup}</>}
          <div className={d.project?'spread composeFooter':'row mainSend'}>
            {resolved&&<div className="row"><select aria-label="执行角色" disabled={!!designated} value={designated?.role??role} onChange={e=>setRole(e.target.value as AgentStart['role'])}>
              {Object.entries(options).map(([id,name])=><option key={id} value={id}>{id==='auto'&&draft.body?'自动 · '+options[resolved]:name}</option>)}</select>
            {!designated&&<select aria-label="执行引擎" value={engine} onChange={e=>setEngine(e.target.value as AgentStart['engine'])}>
              <option value="">默认 · {agentName}</option>{cliEngines.map(name=><option key={name} disabled={!tools.versions[name]}>{name}</option>)}</select>}
            <select aria-label="本次权限" disabled={readRole}
              value={readRole?'read':chosen.permission??'ask'} onChange={e=>choosePermission(e.target.value as AgentPolicy['permission'])}>
              {Object.entries(permissions).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></div>}
          <div className="row">{stopTarget&&<button className="btn" onClick={()=>void perform({kind:'stop',job:stopTarget.id})}><Square/>停止</button>}
            <button className="send" disabled={locked||!draft.body.trim()||!!pending} aria-label={steering?'追加要求':'发送'} onClick={()=>void submit()}><ArrowUp/></button>
          </div></div>
        </div>
        <div className="center hint">{stoppingHere?'正在停止，结束后可发送下一条':waitingForManager?'本轮已提供项目摘要，请等总管回复后再发送':
          steering?active.taskId&&!d.project?'执行中 · 补充要求会在本轮结束后发送':'执行中 · Codex 回合可追加要求':
          <>{!manager&&<><GitBranch/>{header}　·　</>}Enter 发送　Shift + Enter 换行</>}</div>
      </div>
    </main>
    <Inspector key={focus??selected} job={inspectedJob}
      file={inspectedJob?path=>void file(inspectedJob.project,path,inspectedJob):undefined}
      onReveal={(selected&&!manager)||inspectedJob?(app,filePath)=>void reveal(app,filePath,inspectedJob):undefined}
      preferredTab={inspectorTab}
      terminal={terminal} details={sidebar} collapse={()=>collapseInspector(true)} close={drawer?()=>showDrawer(false):undefined}/>
    {!!toasts.length&&<div className="taskToasts col" aria-live="polite" aria-label="后台任务通知">
      {toasts.map(item=><div key={item.id} className="taskToast row">
        <i className="repoDot" style={{background:projectTone(item.task.project)}}/>
        <div className="flex">
          <b>{item.projectName} · {item.status}</b>
          <small>{item.detail}</small>
        </div>
        <button type="button" className="btn primary" onClick={()=>{
          setToasts(prev=>prev.filter(row=>row.id!==item.id))
          openTask(item.task)
        }}>{item.status==='待确认'?'立即处理':'立即查看'}</button>
        <button type="button" className="center" aria-label="关闭通知" onClick={()=>setToasts(prev=>prev.filter(row=>row.id!==item.id))}><X size={14}/></button>
      </div>)}
    </div>}
    {editionTarget&&<EditionDialog task={editionTarget} repairMode={repairMode}
      started={()=>{openTask(editionTarget);setFastMode(false)}} agent={cmd=>w.agent(cmd)}
      close={()=>{setRepairMode(false);setEditionTarget(undefined);reload(n=>n+1)}}
      repair={()=>{
        openTask(editionTarget)
        setFastMode(false)
        fill('修改原方案范围内的交付内容，逐条返修退回意见并重新测试和审核')
      }}/>}
    {deliverTarget&&<DeliverDialog task={deliverTarget.task} initialPush={deliverTarget.push}
      projectName={localName(deliverTarget.task.project,choices.get(deliverTarget.task.project)?.title??'项目')}
      hasDraft={!!draft.body.trim()&&!deliverTarget.request}
      agent={cmd=>w.agent(cmd)}
      onCommitted={()=>{
        if(deliverTarget.request&&current.current.draft?.body===deliverTarget.request)w.update({body:''})
      }}
      close={()=>{setDeliverTarget(undefined);reload(n=>n+1)}}
      onFillDraft={()=>{openTask(deliverTarget.task);if(!draft.body.trim())fill('提交刚才修改的代码')}}/>}
    {config&&policy&&<ProjectSettingsDialog key={selected} stamp={view?.policyStamp} tools={tools} merge={merge} setMerge={value=>{
      changeMerge(value)
      try {localStorage.setItem(mergeKey,String(value))}catch { /* 只读环境仅在当前工作台生效。 */ }
    }} theme={theme} toggleTheme={toggleTheme} policy={policy} openMemory={selected?()=>manage(selected):undefined} close={()=>setConfig(false)} save={async (value,stamp)=>{
      if(await perform({kind:'save',project:selected,policy:value,stamp})){override({});setTurnPermission(undefined);setConfig(false)}
    }}/>}
    {preview&&<dialog className="codePreview" ref={node=>{if(node&&!node.open)node.showModal()}} onCancel={()=>setPreview(undefined)}>
      <div className="spread"><b>{preview.path}</b><button aria-label="关闭文件" onClick={()=>setPreview(undefined)}><X/></button></div>
      <CodeBlock source={preview.source} lang={preview.path.split('.').pop()??''}/>
      <button className="btn primary" disabled={locked} onClick={()=>{
        w.update({body:(draft.body?draft.body+' ':'')+preview.path+' '});setPreview(undefined);editor.current?.focus()
      }}><CheckCircle2/>加入问题</button>
    </dialog>}
  </>
}

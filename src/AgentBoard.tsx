import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {useDraftLineBreak} from './useDraftLineBreak'
import {ArrowUp,CheckCircle2,ChevronRight,FileCode2,Folder,GitBranch,ListChecks,Settings2,Square,X} from 'lucide-react'
import {adjacentTask,containsWindowsPath,mentionsProject,requestedProject,defaultPolicy,folderRequest,resolveRole,permissions,cliEngines,turnChoice,turnHint,newTaskBody,type AgentTask,type AgentPolicy,type AgentStart,type AgentView,type Approval,type Job} from '../shared/agent'
import type {ToolSettings} from '../shared/local'
import type {Workspace} from './DecisionPanel'
import {AgentVisit,agentRoute,afterSubmission,currentReference,pendingAction,retryIssue,type AgentIntent,type ProjectReference} from './agentIntent'
import {CodeBlock,MessageBody} from './MessageBody'
import oncueLogo from './logo.svg'
import bandiLogo from './bandi.svg'
import './agent.css'
import {PlanTools,useHub} from './PlanSpace'
import {canAskInstead,workIntent} from '../shared/workIntent'
import {HubTasks} from './LeadTasks'

type AgentProps={workspace:Workspace;tools:ToolSettings;questions:()=>void;files?:()=>void}
const states={running:'执行中',ended:'回合结束',failed:'执行异常',attention:'待处理',stopped:'已停止',interrupted:'待核实'}
const options={auto:'自动分工',development:'主力开发',analysis:'需求分析',review:'代码审核',test:'测试验证',docs:'文档整理'}
const nativeWindows=!!window.bandi.tools&&!window.bandi.nativeWindowControls
const logo=nativeWindows?bandiLogo:oncueLogo
const brand=nativeWindows?'班底':'OnCue'
const managerLabel=nativeWindows?'班底总管':'OnCue 总管'
const allowedPermissions=nativeWindows?{read:'只读',ask:'开发 · 逐次确认'}:permissions

/** 在编辑本机项目偏好 policy 前限定可见选项，返回独立表单值。只有本人点击保存才会更新原项目。 */
function editablePolicy(policy:AgentPolicy):AgentPolicy {
  if(!nativeWindows)return policy
  // 仅隐藏开关会把旧值透传给服务。Windows 关闭无人值守能力和自动返修，旧自主写入一律先落在只读选项。
  return {...policy,permission:policy.permission==='ask'?'ask':'read',fixes:0,mcp:false,interval:'off',schedule:''}
}

/** 仅按回执中的 tokens 与缺报标记展示模型用量。明确报告的零和未报告分开，缺报时不推算完整总量。 */
function usageLabel(value:{tokens?:number;tokensIncomplete?:boolean}) {
  if(value.tokens===undefined)return '用量未知'
  const label=value.tokensIncomplete?'仅累计已报告用量':'客户端报告用量'
  return label+' · '+value.tokens.toLocaleString()+' tokens'
}

/** 根据 w（Workspace，主会话草稿和在册项目）、picked（string，可选固定目标）、last（上次可续项目）、fallback（可选项目编号）返回本次目录和匹配项目。
 * 主会话和资料历史页共用。多项目交总管分工，目录由服务端从草稿复核。 */
export function mainProject(w:Workspace,picked='',last?:Pick<Job,'project'>,fallback='') {
  const d=w.data!,body=w.draft!.body.trim()
  const projects=d.chats.filter(c=>c.project)
  // 在 Windows 仅依据已选项目编号派发，不按 Finder 规则从草稿解析磁盘目录。
  const folder=nativeWindows||d.project?undefined:folderRequest(body)
  const path=folder&&'path' in folder?folder.path:undefined
  const mentions=projects.filter(c=>mentionsProject(body,c.title))
  const recent=projects.find(c=>c.chatId===w.recentProject)?.chatId
  const followUp=/^(继续|接着|然后|下一步|刚才|上一个)/.test(body)?last?.project:''
  const global=/^(?:总管|你好[！!。]?$|你是谁)|(?:所有|全部|各个|跨)(?:项目|任务)/.test(body)
  // Windows 的普通提问不能因为此前只关联过一个项目就被当成项目命令。点名、手选和明确的同单追问仍可执行。
  const automatic=nativeWindows?requestedProject({body,matched:mentions.map(chat=>chat.chatId),previous:last?.project,fallback}):
    mentions.length===1?mentions[0].chatId:mentions.length?'':fallback||recent||followUp||last?.project||
    (projects.length===1?projects[0].chatId:'')
  let selected=d.project?d.chatId:picked||automatic
  if(!d.project&&(picked==='manager'||global))selected=''
  if(folder)selected=projects.find(c=>c.project?.path===path)?.chatId??''
  const project=projects.find(c=>c.chatId===selected)
  const task=folder&&'task' in folder?folder.task:body
  const choice=d.project?undefined:turnChoice(task,project?.title??path?.split('/').at(-1))
  return {folder,path,mentions,selected,project,choice,newTask:!d.project&&newTaskBody(task,project?.title)!==undefined}
}

/** 渲染 tasks（AgentTask[]，按最近活动排序）、names（项目编号到名称的映射）和 current（当前任务编号）。
 * open（接收 AgentTask 的回调）切换到该任务，各过滤条件针对完整摘要列表，分页只控制渲染数量。 */
function TaskList({tasks,names,current,open}:{tasks:AgentTask[];names:Map<string,string>;current?:string;open:(task:AgentTask)=>void}) {
  const [filter,setFilter]=useState('')
  const [project,setProject]=useState('')
  const [status,setStatus]=useState('')
  const [limit,more]=useState(20)
  const rows=tasks.filter(task=>(!project||task.project===project)&&(!status||task.status===status)&&
    task.title.toLowerCase().includes(filter.trim().toLowerCase()))
  return <section className="detailCard taskList" aria-label="项目任务">
    <h3>任务 · {rows.length} / {tasks.length}</h3>
    <input className="navSearch fileSearch" type="search" aria-label="搜索任务" placeholder="搜索任务" value={filter} onChange={e=>setFilter(e.target.value)}/>
    <div className="row"><select aria-label="筛选项目" value={project} onChange={e=>setProject(e.target.value)}>
      <option value="">所有项目</option>{[...names].map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
      <select aria-label="筛选状态" value={status} onChange={e=>setStatus(e.target.value)}><option value="">所有状态</option>
        {['执行中','待确认','待验收','待处理','失败','已停止','待核实','已完成'].map(name=><option key={name}>{name}</option>)}</select></div>
    {rows.slice(0,limit).map(task=><button key={task.id} className="jobLink" aria-pressed={current===task.id} onClick={()=>open(task)}>
      <small className="spread"><b>{names.get(task.project)} · {task.rounds} 轮</b><b>{task.status}</b></small>
      <span>{task.title}</span>
      {task.status==='执行中'?<small>{task.phase}</small>:task.choice&&<small>{turnHint(task.choice)}</small>}
    </button>)}
    {rows.length>limit&&<button className="link" onClick={()=>more(limit+20)}>显示更多任务</button>}
    {!rows.length&&<p className="explain">{tasks.length?'没有匹配的任务':'在主会话发送项目需求即可创建任务。'}</p>}
  </section>
}

/** 为 approval（单次原生请求）显示具体动作，answer（选项或用户输入回调）只作用于此请求。 */
function ApprovalForm({approval,answer}:{approval:Approval;answer:(value:string)=>void}) {
  const [value,setValue]=useState('')
  return <div className="permissionBox">
    <b>{approval.title}</b><pre>{approval.detail}</pre>
    <div className="row">{approval.options.map(option=><button className="btn" key={option} onClick={()=>answer(option)}>{option}</button>)}</div>
    {approval.input&&<form className="row" onSubmit={event=>{event.preventDefault();if(value.trim())answer(value)}}>
      <input className="flex" value={value} aria-label="补充信息" onChange={event=>setValue(event.target.value)}/>
      <button className="btn primary" disabled={!value.trim()}>答复</button></form>}
  </div>
}

/** 编辑 policy（当前项目偏好），save（保存回调）仅在主动提交时写入，close（关闭回调）放弃本次修改。 */
function ProjectSettings({policy,save,close}:{policy:AgentPolicy;save:(value:AgentPolicy)=>void;close:()=>void}) {
  const [value,set]=useState(()=>editablePolicy(policy))
  const dialog=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{dialog.current?.showModal()},[])
  return <dialog ref={dialog} className="engineSettings agentOptions" onCancel={close} aria-label="项目设置">
    <div className="spread"><h2>项目设置</h2><button onClick={close} aria-label="关闭项目设置"><X/></button></div>
    <label>默认权限<select value={value.permission} onChange={e=>set({...value,permission:e.target.value as AgentPolicy['permission']})}>
      {Object.entries(allowedPermissions).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <p>{nativeWindows?'只读模式不授权写入。开发模式的操作申请需要你逐次核对，测试和审核不会自动扩大权限或触发返修。':
      'Codex 开发模式在写入或提升权限前请求确认。自主模式允许工作区写入。其他客户端使用各自的沙箱与许可机制。'}</p>
    <div className="row"><label><input type="checkbox" checked={value.test} onChange={e=>set({...value,test:e.target.checked})}/>开发后测试</label>
      <label><input type="checkbox" checked={value.review} onChange={e=>set({...value,review:e.target.checked})}/>独立审核</label></div>
    {!nativeWindows&&<label>自动返修上限<select value={value.fixes} onChange={e=>set({...value,fixes:Number(e.target.value)})}>
      <option value={0}>关闭</option><option value={1}>1 次</option><option value={2}>2 次</option></select></label>}
    <label>项目记忆<textarea value={value.memory} placeholder="偏好、架构约定、验证方式…" maxLength={6000} onChange={e=>set({...value,memory:e.target.value})}/></label>
    <label>自定义技能<textarea value={value.skill} placeholder="描述项目工作步骤，或指定需要使用的本机 Skill…" maxLength={2000} onChange={e=>set({...value,skill:e.target.value})}/></label>
    {!nativeWindows&&<><label><input type="checkbox" checked={value.mcp} onChange={e=>set({...value,mcp:e.target.checked})}/>允许开发时使用 Codex 和 Gemini 已配置的 MCP 服务</label>
    <label>定时检查<select value={value.interval} onChange={e=>set({...value,interval:e.target.value as AgentPolicy['interval']})}>
      <option value="off">关闭</option><option value="hourly">每小时</option><option value="daily">每天</option></select></label>
    {value.interval!=='off'&&<><p>工作台运行时由 Codex 自动只读检查，使用当前项目记忆，可能计费。</p>
      <textarea aria-label="定时检查内容" value={value.schedule} maxLength={2000} onChange={e=>set({...value,schedule:e.target.value})}/></>}</>}
    <div className="engineDone row"><button className="btn" onClick={close}>取消</button>
      <button className="btn primary" disabled={value.interval!=='off'&&!value.schedule.trim()} onClick={()=>save(editablePolicy(value))}>保存项目设置</button></div>
  </dialog>
}

/** 展示 job（任务详情），由 dispatch（分工编号回调）派发。file、answer、stop、resume 和 retry 分别查看文件、审批、停止、续接与重填。
 * reply 仅用于本机服务指定的一条纯问答。按钮只选中引用，不能直接发题。 */
function TaskRow({job,file,answer,stop,retry,resume,dispatch,reply,plan}:{job:Job;file:(path:string)=>void;answer:(id:string,value:string)=>void;dispatch:(id:string)=>void;
  stop:()=>void;retry:()=>void;resume:()=>void;reply?:()=>void;plan?:()=>void}) {
  const running=job.state==='running'
  // 任务面板的停止状态只指本地调度，确认回执必须来自同一引擎回合。缺证时保留首段供核对。
  const receipt=nativeWindows&&job.state==='stopped'?job.stopReceipt:undefined
  const receiptText={interrupted:'Codex 已确认中断',cancelled:'客户端已确认取消',
    completed:'客户端已返回完成，停止可能较晚',unknown:'本机已停止，客户端结果待核实'}
  return <article id={'job-'+job.id} className="agentJob">
    <div className="row userRow outgoing"><span className="userBadge">我</span><div className="flex"><div className="user">{job.question}</div></div></div>
    <div className="row agent"><img src={logo} className="avatar" alt=""/><div className="flex">
      <div className="row agentMeta"><b>{brand}</b>{!job.manager&&<span>{job.name}</span>}<span>{running?job.phase:job.role+' · '+job.engine}</span>
        {job.scheduled&&<small>定时检查</small>}{job.tree&&!nativeWindows&&<button className="link" title={job.cwd} onClick={resume}>继续此工作树</button>}
        <span className={'pill '+job.state}>{job.approvals.length?'待确认':
          running&&job.meter?.state==='waiting'?'排队中':states[job.state]}</span>
        {running&&<button className="link row" onClick={stop}><Square/>停止</button>}</div>
      {!!job.steps.length&&<details className="jobSteps"><summary>{job.steps.length} 项操作 · {job.steps.at(-1)?.title}</summary>
        {job.steps.map(step=><details key={step.id}><summary>{({active:'执行中',done:'完成',failed:'失败',pending:'待核实'})[step.state]} · {step.title}</summary>
          {step.detail&&<pre>{step.detail}</pre>}</details>)}</details>}
      {job.output&&<MessageBody text={job.output} file={job.manager||nativeWindows&&job.tree?undefined:file}/>}
      {job.assignments?.map(task=><section className="detailCard assignment" key={task.id}>
        <div className="spread"><b>{task.name}</b><button className="btn" disabled={task.started} onClick={()=>dispatch(task.id)}>
          {task.started?'已派发':'派发任务'}</button></div><p>{task.request}</p>
        {task.phase&&<small>{task.phase}{task.result?' · '+task.result:''}</small>}</section>)}
      {job.approvals.map(a=><ApprovalForm key={a.id} approval={a} answer={value=>answer(a.id,value)}/>)}
      {job.meter?.state==='unknown'&&<p role="status" className="warm">缺少本轮结束回执，保留名额。不会自动重发。</p>}
      {job.meter?.state==='notStarted'&&<p role="status" className="small">本题未投递给客户端，可重新编辑。</p>}
      {receipt&&job.meter?.state!=='notStarted'&&<p className="small" role="status" data-stop={receipt.end} data-query={receipt.query}>
        {receipt.query==='active'?'已核对当前线程 · ':''}{receiptText[receipt.end]}，费用以服务方为准。</p>}
      {job.error&&<p role="alert" className="warm">{job.error==='ACP 回合未正常结束，请检查客户端。'?
        '这次 ACP 调用未完成，旧记录未保存具体原因。':job.error}</p>}
      {job.diff&&<details className="jobSteps"><summary>查看本轮差异</summary><CodeBlock source={job.diff} lang="diff"/></details>}
      {job.git&&<details className="jobSteps"><summary>Git 状态 · {job.git.split('\n')[0]}</summary><pre>{job.cwd+'\n'+job.git}</pre></details>}
      {!running&&<div className="row jobFoot"><small>{job.model||job.engine} · {new Date(job.created).toLocaleString()} · {usageLabel(job)}</small>
        {reply&&<button className="link" onClick={reply}>接着问</button>}
        {plan&&<button className="link" onClick={plan}>用这条答复拟定分工</button>}
        {nativeWindows&&job.replyTo&&<small>已引用上一轮问答</small>}
        {!job.manager&&!job.tree&&<button className="link" onClick={resume}>{job.taskId?'继续任务':'在此项目继续'}</button>}
        {nativeWindows&&job.tree?<small>独立工作树仅可查看原记录</small>:<button className="link" onClick={retry}>重新编辑</button>}</div>}
    </div></div>
  </article>
}

/** 项目与主会话共用执行界面。workspace 为当前绑定，tools 为本机设置，questions 和可选 files 只切换同窗面板。 */
export function AgentBoard({workspace:w,tools,questions,files}:AgentProps) {
  const d=w.data!,draft=w.draft!
  const lineBreak=useDraftLineBreak(w.update)
  const hub=useHub()
  // 编辑区在每次队列回报时都会重绘，只有本人改稿或项目范围实际变化时才重新判断去向。
  const scopes=hub?.list.scopes
  const [asQuestion,chooseQuestion]=useState('')
  const suggestion=useMemo(()=>scopes?workIntent(draft.body,scopes):'chat',[draft.body,scopes])
  const canAsk=useMemo(()=>!!scopes&&suggestion==='split'&&canAskInstead(draft.body,scopes),[draft.body,scopes,suggestion])
  const questionOnly=canAsk&&asQuestion===draft.body
  const action=questionOnly?'chat':suggestion
  useEffect(()=>{if(asQuestion&&asQuestion!==draft.body)chooseQuestion('')},[draft.body,asQuestion])
  const projects=d.chats.filter(c=>c.project)
  const [picked,pick]=useState(d.project?d.chatId:'')
  const [referenceChoice,refer]=useState<ProjectReference>()
  const [view,setView]=useState<AgentView>()
  const [error,setError]=useState('')
  const [config,setConfig]=useState(false)
  const [fresh,newSession]=useState(false)
  const [worktree,toggleTree]=useState(false)
  const [tree,setTree]=useState<{tree?:string;cwd?:string}>()
  const [focus,setFocus]=useState<string>()
  const [summary,setSummary]=useState('')
  const [replyTo,setReplyTo]=useState<string>()
  const [role,setRole]=useState<AgentStart['role']>('auto')
  const [engine,setEngine]=useState<AgentStart['engine']>('')
  const [overrides,override]=useState<Partial<Pick<AgentPolicy,'permission'|'test'|'review'>>>({})
  const [preview,setPreview]=useState<{path:string;source:string}>()
  const [filter,search]=useState('')
  const [older,setOlder]=useState<Job[]>([])
  const [before,setBefore]=useState<number>()
  const [pending,queue]=useState<AgentIntent>()
  const [stale,setStale]=useState(false)
  // 事件到重绘之间也要使旧意图立即失效，同一目标切走再切回不能让旧回执重新生效。
  const visit=useRef(new AgentVisit()).current
  const [stopping,setStopping]=useState('')
  const [drawer,showDrawer]=useState(false)
  const taskRail=useTaskPosition(hub,d.chatId,drawer)
  const feed=useRef<HTMLElement>(null),follow=useRef(true),editor=useRef<HTMLTextAreaElement>(null)
  const current=useRef(w)
  current.current=w
  const overview=!d.project&&/^(?:请|帮我|现在|目前|当前|查看|汇总|列出|列一下|看看|有哪些|所有|全部|各个|一下|在执行的|正在执行的|的|\s)*(?:项目|任务)(?:列表|总览|状态|进度|在执行|在运行|执行情况|有哪些|怎么样|如何|了|呢|吗|[？?。\s])*$/i.test(draft.body)
  const jobs=[...older.filter(row=>!view?.jobs.some(job=>job.id===row.id)),...(view?.jobs??[])]
  const newest=[...jobs].reverse()
  const tasks=view?.tasks??[]
  // Windows 只从当前页判断紧邻任务，加载旧记录不能把追问带回旧项目。明确点名和手选仍交给原分流逻辑。
  const last=nativeWindows?adjacentTask({newest:[...(view?.jobs??[])].reverse(),tasks,chatId:d.chatId,recentProject:w.recentProject}):
    newest.find(job=>job.origin===d.chatId&&!job.scheduled&&!job.manager)
  const focused=tasks.find(task=>task.id===focus)
  const {folder,path,mentions,selected,project,choice,newTask}=mainProject(w,fresh?'':picked,last,fresh?picked:'')
  const creating=newTask||fresh||worktree
  const latestTask=tasks.find(task=>task.project===selected&&task.tree===tree?.tree)
  const currentTask=creating?undefined:focused?.project===selected?focused:latestTask?.closed?undefined:latestTask
  const continuing=currentTask?.closed?undefined:currentTask
  const assignment=choice&&'error' in choice?choice:choice?{...continuing?.choice,...choice}:continuing?.choice
  // 即使还在同一项目，改点其他客户端也改变了资料接收方。工具忙闲和流式进度不属于目标变更。
  const referenceTarget={scopeId:d.scopeId,chatId:d.chatId,project:selected,root:project?.project?.identity,
    task:continuing?.id,latest:continuing?.latest,creating,recipient:nativeWindows?JSON.stringify([assignment,tools.choice,tools.roles,tools.versions]):''}
  const referenceRoot=projects.find(p=>p.chatId===referenceChoice?.id)?.project?.identity
  // 先在渲染与提交路径撤下，再清空记录。快速切回旧目标也不能恢复上一题的参考。
  const reference=currentReference(referenceChoice,referenceTarget,referenceRoot)?.id??''
  useLayoutEffect(()=>{if(referenceChoice&&!reference)refer(undefined)},[referenceChoice,reference])
  /** 参考项目 id 来自已关联目录。只将 Windows 当前执行对象和原件身份绑定到这一次选择。 */
  function selectReference(id:string) {
    if(!id)return refer(undefined)
    const source=projects.find(p=>p.chatId===id)?.project?.identity
    refer(nativeWindows?{id,target:referenceTarget,source}:{id})
  }
  const manager=!d.project&&!folder&&!selected
  const policy=!selected?defaultPolicy:view?.project===selected?view.policy:undefined
  // 历史工作树不能退回主目录继续执行。若发现 Windows 不支持的授权值，先由本人重核设置。
  const chosen={...policy,...overrides}
  const unsupported=nativeWindows&&(tree?.tree||currentTask?.tree)?'本机不支持续接独立工作树，请退出原任务。':
    nativeWindows&&chosen.permission==='edit'?'请先在项目设置中选择只读或逐次确认。':''
  const unavailable=w.pathIssue||w.clientIssue||unsupported
  const active=view?.jobs.find(job=>job.project===(manager?d.chatId:selected)&&job.state==='running'&&job.tree===(folder||manager?undefined:tree?.tree))
  const working=newest.filter(job=>!job.manager&&job.state==='running')
  const waiting=working.filter(job=>job.approvals.length)
  const [epoch,reload]=useState(0)
  const locked=!!w.error||w.switching||w.sending
  const steering=!!active&&(manager||!creating&&(!continuing||continuing.id===active.taskId))&&!overview
  const stoppingHere=steering&&active.id===stopping
  const named=!d.project&&/^\s*[@＠]([a-z]*)$/i.exec(draft.body)
  const suggestions=named?cliEngines.filter(name=>name.toLowerCase().startsWith(named[1].toLowerCase())):[]
  const resolved=d.project?resolveRole(draft.body,role):undefined
  // 主会话沿用当前任务的角色与点名，只有明确选择的执行引擎覆盖模型分工。
  const assigned=assignment&&'role' in assignment?assignment:undefined
  const effectiveRole=resolved??(assigned&&assigned.role!=='auto'?assigned.role:'lead')
  const route=tools.roles[effectiveRole]
  const agentName=engine||route?.engine||d.defaultEngine
  // 换角色、选项目、换配置或引用过期时不可把追问转为普通发送，保留原稿等本人处理。
  const canQuote=nativeWindows&&manager&&!focus&&!creating&&!reference&&!overview&&!steering&&!choice&&
    !stale&&!locked&&!unavailable&&!w.switching
  const replyChanged=!!replyTo&&(!canQuote||view?.replyable!==replyTo)
  const readOnly=manager||effectiveRole==='analysis'||effectiveRole==='review'
  // 单独审核和开发后审核都显示实际材料边界，不让审核方误用开发目录的写入权限。
  const reviewEngine=assigned?.review||(chosen.review?(tools.roles.review?.engine||d.defaultEngine):undefined)
  const noticeReview=nativeWindows&&!manager&&(reviewEngine==='Antigravity'||
    effectiveRole==='review'&&(assigned?.engine||agentName)==='Antigravity')
  const permission=readOnly?'read':chosen.permission??'ask'
  /** 仅撤销内存中的自动发送意图。编辑、换目标和停止时保留工作区原稿，不触发新的保存或投递。 */
  function cancelPending() {
    visit.pending=undefined
    queue(undefined)
  }
  /** 本人改稿或离开当前操作面板时废弃旧回调，返回本次访问号。正文、执行选项及已受理工作仍由原会话保管。 */
  function leaveIntent() {
    queue(undefined)
    return visit.restart()
  }
  /** 记录目标、参数与原草稿修订。after 仅用于整轮完成后交回同一个任务，不用当前页面重新推断接收者。 */
  function intent(after?:string):AgentIntent {
    const route=agentRoute({scopeId:d.scopeId,chatId:d.chatId,botId:d.botId,permission:d.permission,skillRevision:d.skillRevision,
      picked,focus,path,root:project?.project?.identity,reference,replyTo,referenceRoot:projects.find(p=>p.chatId===reference)?.project?.identity,
      role,engine,fresh,worktree,overrides,tools,assignment:continuing?.choice})
    // 原项目可能在同一个工作区内换任务，任务编号和最新回合必须同时一致。
    return {body:draft.body,revision:d.revision,dirty:w.dirty,project:selected,tree:tree?.tree,route,
      policy:JSON.stringify(policy),task:continuing?.id,latest:continuing?.latest,active:active?.id,after}
  }
  useLayoutEffect(()=>{
    // 同一聊天重新订阅时也会进入切换状态。拒收离开前的迟到结果，包括同名项目、同任务的旧访问。
    return ()=>{visit.restart()}
  },[d.scopeId,d.chatId,w.switching,w.error,selected,focus])
  useEffect(()=>{
    if(!nativeWindows||!pending)return
    // 后台窗口不可替本人发送。重新聚焦后保留当前输入，须主动再次发送。
    window.addEventListener('blur',cancelPending)
    window.addEventListener('pagehide',cancelPending)
    return ()=>{
      window.removeEventListener('blur',cancelPending)
      window.removeEventListener('pagehide',cancelPending)
    }
  },[pending])
  useEffect(()=>{
    if(w.switching||w.error)return
    let live=true,timer:ReturnType<typeof setTimeout>
    /** 同步当前项目的可见状态；切换后丢弃迟到快照，运行期间加快刷新。 */
    async function refresh() {
      const result=await current.current.agent({kind:'list',project:selected||undefined,taskId:focus,summary:!!summary})
      if(!live||current.current.switching||current.current.error)return
      if(result.view&&!result.error&&result.view.project===(selected||undefined)&&result.view.taskId===focus) {
        setView(result.view)
        setStale(false)
      } else {
        // 失联后即使轮询恢复，原来的补充也不能自动重发。保留最后的记录供核实。
        cancelPending()
        setStale(true)
        setError(result.error||'任务状态待核实，已保留草稿。')
      }
      timer=setTimeout(refresh,result.view?.busy.length?200:2500)
    }
    void refresh()
    return ()=>{live=false;clearTimeout(timer)}
  },[epoch,selected,summary,focus,w.switching,w.error])
  useEffect(()=>{setOlder([]);setBefore(undefined)},[focus])
  useEffect(()=>{override({});setConfig(false)},[selected,path])
  useLayoutEffect(()=>{
    if(feed.current&&follow.current)feed.current.scrollTop=feed.current.scrollHeight
  },[view,summary])
  /** 刷新操作结果。command 为任务或偏好指令，返回 Promise<boolean>，失败时保留编辑状态。 */
  async function perform(command:Parameters<Workspace['agent']>[0]) {
    // 主动停止、审批或保存设置都要求重核待发稿。先撤销再等服务，避免较早的完成快照抢先续发。
    const origin=leaveIntent()
    if(command.kind==='stop')setStopping(command.job)
    const result=await w.agent(command)
    // 受理即消费本次引用，执行失败也不能默认带入下一题。受理前拒绝仍保留原稿与尚有效的选择。
    // 引用与草稿同次消费，终态失败也不能自动重发。迟到回执不能取消之后另选的答复。
    if(result.accepted&&command.kind==='start'&&command.replyTo)setReplyTo(current=>current===command.replyTo?undefined:current)
    if(result.accepted&&command.kind==='start'&&command.reference&&referenceChoice)
      refer(current=>afterSubmission(current,referenceChoice))
    if(!visit.current(origin))return false
    if(command.kind==='stop'&&!result.accepted)setStopping('')
    setError(result.error??'')
    reload(n=>n+1)
    return !!result.accepted
  }
  /** 派发或追加一份当前草稿。按钮和回车先检查目录与工具，保存中的意图只保留到同一份草稿同步成功。 */
  async function submit() {
    // 新工作区先判断本地去向。多项目原文、改派或补充绝不能绕到总管问答，尤其不能因已有运行回合而自动追加。
    if(hub&&!locked&&!visit.pending&&draft.body.trim()&&(overview||action!=='chat')){
      if(replyTo)return setError('本次引用只用于个人追问，请先移除引用，再单独拟定分工。')
      if(draft.body.length>8000)return setError('请将任务要求分成每次不超过 8000 字的内容，原稿已保留。')
      leaveIntent()
      setError('')
      if(overview)return hub.overview()
      if(action==='append'&&!hub.list.tasks.length)return setError('没有可追加的已确认任务，请先拟定分工。')
      return hub.show(action==='append'?{kind:'append',body:draft.body}:{kind:'split',body:draft.body,composer:true})
    }
    if(locked||unavailable||visit.pending||!draft.body.trim())return
    if(replyChanged)return setError('引用已失效或本次目标改变，草稿已保留，请先移除引用。')
    if(named)return setError('请在客户端名称后面写下需求。')
    if(currentTask?.closed)return setError('这项任务已完成，可重新打开或新建任务。')
    if(folder&&'error' in folder)return setError(folder.error)
    if(manager&&reference&&!overview)return setError('请指定执行项目后再引用其他项目。')
    // 停止指令本身不排队。轮询延迟或草稿正在同步时也不能把“停止”留给下一个回合。
    const stopText=project?draft.body.replace(project.title,'').replace(/\s/g,''):draft.body.trim()
    if(/^(?:请)?(?:停止|取消|中止)(?:当前|这个|本次)?的?(?:任务|执行|回答)?[。！!]*$/.test(stopText)) {
      const target=active??(manager&&working.length===1?working[0]:undefined)
      if(!target)return setError('请在要结束的任务旁点击「停止」。')
      if(await perform({kind:'stop',job:target.id})&&current.current.draft?.body===draft.body)w.update({body:''})
      return
    }
    if(stoppingHere||stale||steering&&active.approvals.length)
      return setError('请先核实当前操作。草稿已保留，不会自动发送。')
    if(nativeWindows&&!overview&&(!view||!policy||view.taskId!==focus||focus&&!focused))
      return setError('正在核对任务和权限，请确认后再发送。')
    follow.current=true
    const after=steering?active.taskId&&active.id:undefined
    if(w.busy||after||(!policy&&!overview)) {
      // 保存中的补充也绑定原回合，避免失败或中断时被降为无条件发送。
      visit.pending=intent(after)
      queue(visit.pending)
      return
    }
    if(overview) {
      setSummary(draft.body)
      w.update({body:''})
      setError('')
      return
    }
    setSummary('')
    if(steering)return perform({kind:'steer',job:active.id})
    // Windows 不从文本创建工作树，分析和审核也不沿用上一次开发的写入请求。
    const command:AgentStart={kind:'start',role,project:path?'draft':manager?'manager':selected,engine,worktree:!nativeWindows&&!manager&&worktree,
      ...(questionOnly&&manager?{questionOnly:true as const}:{}),
      // 页面对上一轮只指定编号。服务按本次总管和实际客户端重新核权，引用内的操作没有执行许可。
      ...(replyTo?{replyTo}:{}),tree:nativeWindows||path||manager?undefined:tree?.tree,taskId:manager||path?undefined:continuing?.id,fresh,reference:reference||undefined,
      permission:nativeWindows?permission:chosen.permission!,review:!!chosen.review,test:!!chosen.test}
    if(await perform(command)) {
      if(path||manager||creating&&!d.project){pick('');setTree(undefined)}
      if(creating||path||manager)setFocus(undefined)
      newSession(false)
      toggleTree(false)
    }
  }
  useEffect(()=>{
    if(!pending)return
    if(visit.pending!==pending)return queue(visit.pending)
    // 列表以最新一页为准。旧分页中的历史完成态不证明这次仍可提交，审批出现也不能在其消失后补发。
    const action=pendingAction(pending,intent(),{prior:view?.jobs.find(job=>job.id===pending.after),
      blocked:!!(locked||unavailable||replyChanged||stoppingHere||stale||active?.approvals.length||currentTask?.closed||
        nativeWindows&&!document.hasFocus()),busy:w.busy||!overview&&!policy})
    if(action==='wait')return
    // 先消费发送意图，再进入统一提交，重复刷新或迟到快照不能再次调用。
    if(!visit.take(pending))return
    queue(undefined)
    if(action==='send')void submit()
    else setError('原回合或发送条件已变化，草稿已保留，请重新核对。')
  })
  /** 在项目 id（UUID）内预览 path（相对路径）；job（可选任务）限定工作树，移除行号后交给服务复核目录。 */
  async function file(id:string,path:string,job?:Job) {
    const root=projects.find(p=>p.chatId===id)?.project
    if(!root)return
    const source=path.replace(/:\d+(?::\d+)?$|#L\d+$/,'')
    // Windows 只把项目内相对路径交给服务复核。模型生成的链接不能据此指定新根或恢复旧工作树。
    if(nativeWindows&&(job?.tree||containsWindowsPath(source)||/^[\\/]|:/.test(source)||source.split(/[\\/]/).includes('..')))
      return setError('请选择当前项目内的相对文件名。')
    const relative=(nativeWindows?source.replaceAll('\\','/'):source).replace(/^\.\//,'')
    const cwd=job?.cwd??root.path
    // 切换后旧预览即使成功，也不能出现在新目标中或供新草稿引用。
    const origin=leaveIntent()
    const result=await w.agent({kind:'file',project:id,tree:job?.tree,path:!nativeWindows&&relative.startsWith(cwd+'/')?relative.slice(cwd.length+1):relative})
    if(!visit.current(origin))return
    if(result.file!==undefined)setPreview({path:nativeWindows?relative:path,source:result.file})
    else setError(result.error??'文件不可读。')
  }
  /** 仅选择或移除当前回执 id。切换引用必须取消旧发送意图，原稿继续由主会话保存。 */
  function chooseReply(id?:string) {
    leaveIntent()
    if(id&&(!canQuote||id!==view?.replyable))return setError('原问题已变化，请重新核对。')
    setReplyTo(id)
    setError('')
    editor.current?.focus()
  }
  /** 重填 body（问题正文）。仅在现稿为空并确认原任务仍可用时恢复 job 目标，避免填入失败却把草稿转给其他项目。 */
  function fill(body:string,job?:Job) {
    if(locked)return
    // 用户已开始重新编辑；即使当前草稿阻止换题，也不继续等待自动发送。
    leaveIntent()
    const issue=job?retryIssue(draft.body,job,d.project?undefined:tasks):draft.body?'请先处理现有草稿。':''
    if(issue)return setError(issue)
    if(job)resume(job)
    w.update({body})
    editor.current?.focus()
  }
  const projectOptions=projects.map(c=><option value={c.chatId} key={c.chatId}>{projects.some(other=>other!==c&&other.title===c.title)?c.project?.path:c.title}</option>)
  const header=project?.title??path?.split('/').at(-1)??'总管'
  const directory=path??tree?.cwd??project?.project?.path
  /** 切换 task（可选 AgentTask），省略时回到主会话全部记录。切换后取消尚未提交的发送意图。 */
  function openTask(task?:AgentTask) {
    leaveIntent()
    setReplyTo(undefined)
    setFocus(task?.id)
    pick(task?.project??'')
    setTree(task?.tree?{tree:task.tree}:undefined)
    refer(undefined)
    newSession(false)
    toggleTree(false)
    setSummary('')
    setError('')
    follow.current=true
    showDrawer(false)
    editor.current?.focus()
  }
  /** 续接 job（Job）所属的原任务或旧项目会话。 */
  function resume(job:Job) {
    const task=tasks.find(row=>row.id===job.taskId)
    if(task)return openTask(task)
    openTask()
    pick(job.manager?'manager':job.project)
    setTree(job.tree?job:undefined)
  }
  const runningCount=focus?tasks.filter(task=>task.status==='执行中'||task.status==='待确认').length:working.length
  const approvalCount=focus?tasks.filter(task=>task.status==='待确认').length:waiting.length
  /** 定位 job（任务记录）并暂停自动跟随，便于直接处理跨项目的待确认操作。 */
  function locate(job:Job) {
    follow.current=false
    showDrawer(false)
    document.getElementById('job-'+job.id)?.scrollIntoView({block:'start'})
  }
  /** 加载当前筛选的上一页。任务列表可切回原筛选，故除项目及任务号外还要匹配本次访问。 */
  async function loadOlder() {
    const origin=leaveIntent()
    const result=await w.agent({kind:'list',project:selected||undefined,taskId:focus,before:before??view?.older})
    if(!visit.current(origin)||!result.view||result.view.taskId!==focus||result.view.project!==(selected||undefined))return
    // 迟到分页不覆盖当前任务；当前记录仍以实时轮询为准。
    follow.current=false
    setBefore(result.view.older)
    setOlder([...result.view.jobs,...older])
  }
  const sidebar=hub?<><div className="tabs spread"><b className="on">任务与项目</b>
    <button className="link" onClick={hub.overview}>工作总览</button></div>
    <div className="details"><PlanTools body={draft.body}/>
      <HubTasks cards={hub.cards} enter={hub.enter} busy={hub.busy}/></div></>:
    <><div className="tabs spread"><b className="on">任务与项目</b></div>
    <div className="details"><section className="detailCard">
      {!d.project&&<><h3>{managerLabel}</h3><p>{projects.length} 个项目 · {runningCount} 项执行中 · {approvalCount} 项待确认</p>
        <button className="link" onClick={()=>{openTask();setSummary('任务进度')}}>查看全部项目进度</button></>}
      {!manager&&<><h3>执行目录</h3><b className="row"><Folder/>{header}</b></>}
      <p className="explain projectPath" title={directory}><bdi dir="ltr">{directory}</bdi></p>
      <div className="stackTags row">{view?.stack?.map(name=><span key={name} className="pill">{name}</span>)}</div>
      {policy?.memory&&<details><summary>项目记忆</summary><p>{policy.memory}</p></details>}
      {!nativeWindows&&!!view?.next&&<p className="small">下次检查 · {new Date(view.next).toLocaleString()}</p>}
      {d.project&&!tree&&<><input type="search" className="navSearch fileSearch" placeholder="搜索项目文件" aria-label="搜索项目文件" value={filter} onChange={e=>search(e.target.value)}/>
        <div className="projectChoices">{w.projectPaths.filter(p=>p.toLowerCase().includes(filter.toLowerCase())).map(path=>
          <button key={path} className="row" onClick={()=>void file(selected,path)}><FileCode2/>{path}</button>)}</div></>}
    </section>
    {!!waiting.length&&<section className="detailCard"><h3>待你确认 · {waiting.length}</h3>
      {waiting.map(job=><button key={job.id} className="jobLink" onClick={()=>locate(job)}>{job.name} · {job.approvals[0].title}</button>)}</section>}
    {!d.project?<TaskList tasks={tasks} names={new Map(projects.map(c=>[c.chatId,c.title]))} current={currentTask?.id} open={openTask}/>:
    <section className="detailCard"><h3>执行记录 · {view?.total??0}</h3>
      {newest.slice(0,12).map(job=><button className="jobLink" key={job.id} onClick={()=>locate(job)}>
        <span>{job.question}</span><small>{job.name} · {job.approvals.length?'待确认':states[job.state]}</small></button>)}
      {!jobs.length&&<p className="explain">发送需求后在这里跟进执行进度。</p>}
      {view&&<small>{usageLabel(view)}</small>}
    </section>}</div></>
  return <>
    <main className="chat col agentDesk"><div className="top spread"><div className="row flex"><img src={logo} width="24" alt=""/><h2>{d.title}</h2><span className="tag">{d.project?'项目智能体':'总管'}</span></div>
      <div className="row">{!d.project&&<button className="topAction row" onClick={()=>{
        if(hub){leaveIntent();hub.show({kind:'split',body:draft.body,composer:true});return}
        openTask();pick(selected);newSession(true)
      }}>＋ 新任务</button>}
        {hub&&<button className="topAction row" onClick={()=>hub.show({kind:'queue'})}>执行队列</button>}
        {nativeWindows&&d.project&&files&&<button className="topAction row" onClick={()=>{leaveIntent();files()}}>文件与终端</button>}
        <button className="topAction row" onClick={()=>{leaveIntent();questions()}}>{d.project?'问答与资料':'资料与历史'}</button>
        {selected&&<button className="topAction row" onClick={()=>{cancelPending();setConfig(true)}} disabled={!policy}><Settings2/>项目设置</button>}
        <button className="topAction row mobileJobs" onClick={()=>showDrawer(true)}><ListChecks/>任务</button></div></div>
      {w.error&&<div className="warning spread">{w.error}<button className="link" onClick={()=>void w.open(d)}>重新连接</button></div>}
      <section className="feed col" ref={feed} onScroll={e=>{const node=e.currentTarget;follow.current=node.scrollHeight-node.clientHeight-node.scrollTop<64}}>
        {jobs.length||summary?<div className="history">
          {(older.length?before:view?.older)&&<button className="link" onClick={()=>void loadOlder()}>加载更早记录</button>}
          {jobs.map(job=><TaskRow key={job.id} job={job} file={path=>void file(job.project,path,job)}
            plan={hub&&job.manager&&job.state==='ended'&&job.output?.trim()?()=>{
              // 只带用户点选的这一条答复，不捎带原问题、评价或个人会话历史。
              if(job.output!.length>8000)return setError('这条答复超过 8000 字，请选取需要的部分后拟定分工。')
              hub.show({kind:'split',body:job.output!,originJob:job.id})
            }:undefined}
            dispatch={async assignment=>{
              follow.current=true
              if(await perform({kind:'dispatch',job:job.id,assignment}))setOlder(rows=>rows.map(row=>row.id===job.id?
                {...row,assignments:row.assignments?.map(task=>task.id===assignment?{...task,started:true}:task)}:row))
            }}
            answer={(approval,value)=>void perform({kind:'answer',job:job.id,approval,value})}
            reply={canQuote&&!replyTo&&view?.replyable===job.id?()=>chooseReply(job.id):undefined}
            resume={()=>resume(job)}
            stop={()=>void perform({kind:'stop',job:job.id})} retry={()=>fill(job.question,job)}/>)}
          {summary&&<section className="detailCard" aria-label="任务汇总">
            <div className="spread"><h3>{summary} · {projects.length} 个项目，{working.length} 项执行中</h3>
              <button aria-label="关闭任务汇总" onClick={()=>setSummary('')}><X/></button></div>
            {view?.summary?.map(row=><button className="jobLink" key={row.project} onClick={()=>{
              openTask();pick(row.project)
            }}><b>{row.name} · {row.count} 项任务</b>　{row.phase??'暂无任务'}
              <span>{row.question}</span><small>{row.result}</small></button>)}
            {!projects.length&&<p>{nativeWindows?'从左侧添加项目，再指定项目名和需求。':'粘贴文件夹路径和需求即可开始第一项任务。'}</p>}</section>}
        </div>:<div className="agentWelcome col"><img src={logo} width="48" alt=""/>
          <h1>{d.project?'在 '+d.title+' 中开始工作':'今天想推进什么？'}</h1>
          <p>{d.project?'输入需求，智能体会在当前目录中按本次权限工作。':nativeWindows?
            '直接和总管聊天，或从左侧添加项目后交代需求。':'直接和 OnCue 聊天，或粘贴文件夹路径，让总管安排工作。'}</p>
          {(d.project?['这个项目是做什么的？','检查当前 Git 变更，找出需要修复的问题']:['查看全部任务进度','帮我梳理今天的开发计划']).map(text=><button key={text} className="spread" onClick={()=>fill(text)}>{text}<ChevronRight/></button>)}
        </div>}
      </section>
      {/* 即使用户改动后又恢复原值，旧的回车也只针对改动前那次选择。 */}
      <div className="bottom" onChangeCapture={leaveIntent}>
        {!hub&&!d.project&&<div className="agentHint taskContext" aria-label="当前任务">
          {focused&&<button className="link" onClick={()=>openTask()}>全部记录</button>}
          {currentTask?<><strong title={currentTask.title}>{currentTask.title}</strong><span>{currentTask.status}</span>
            {!active&&<button className="link" onClick={async()=>{
              if(await perform({kind:'finish',project:currentTask.project,taskId:currentTask.id,latest:currentTask.latest,closed:!currentTask.closed})) {
                if(currentTask.closed)openTask(currentTask)
                else openTask()
              }
            }}>{currentTask.closed?'重新打开':'标记完成'}</button>}</>:!manager&&<strong>新任务 · {header}</strong>}
          {fresh&&<button className="link" onClick={()=>newSession(false)}>取消新建</button>}
        </div>}
        {!hub&&<details className="agentTools" open={!!d.project}>
          <summary>{d.project?'执行选项':'项目上下文'}</summary>
          <div className="row">
          {!d.project&&<><select aria-label="执行项目" value={folder?'':picked} disabled={!!folder} onChange={e=>{openTask();pick(e.target.value)}}>
            <option value="">自动 · {header}</option><option value="manager">{managerLabel}</option>{projectOptions}</select>
            {!!projects.length&&<select aria-label="参考项目" value={reference} disabled={nativeWindows&&(!project||!policy||locked||stale)}
              onChange={e=>selectReference(e.target.value)}><option value="">＋ 参考项目</option>{projectOptions}</select>}</>}
          {d.project&&!nativeWindows&&<label><input type="checkbox" checked={fresh} onChange={e=>newSession(e.target.checked)}/>新会话</label>}
          {!manager&&<>{!nativeWindows&&(tree&&!folder?<button className="link" onClick={()=>setTree(undefined)}>工作树 {tree.tree?.slice(0,8)} ×</button>:
            <label title="基于 HEAD 在项目旁创建 oncue 分支和独立目录"><input type="checkbox" checked={worktree} onChange={e=>toggleTree(e.target.checked)}/>独立工作树</label>)}
          {d.project&&<><label><input type="checkbox" checked={!!chosen.test} onChange={e=>override({...overrides,test:e.target.checked})}/>测试</label>
          <label><input type="checkbox" checked={!!chosen.review} onChange={e=>override({...overrides,review:e.target.checked})}/>审核</label></>}</>}
          </div>
        </details>}
        {folder?<p className="agentHint projectPath">{'error' in folder?folder.error:(project?'执行目录 · ':'发送后关联并在此目录执行 · ')+path}</p>:
          manager&&mentions.length>1&&<p className="agentHint">涉及多个项目，总管将先提出分工。</p>}
        {!nativeWindows&&worktree&&!manager&&<p className="agentHint">将在项目旁从 HEAD 创建独立工作树与 oncue 分支。</p>}
        {reference&&<p className="agentHint">参考项目的说明及相关代码片段将随本次需求提供给模型。</p>}
        {suggestions.length>0?<div className="agentHint row" aria-label="本次点名">
          {suggestions.map(name=><button className="btn" key={name} disabled={locked||!tools.versions[name]}
            onClick={()=>{w.update({body:'@'+name+' '});editor.current?.focus()}}>{name}{!tools.versions[name]&&' · 未检测到'}</button>)}
        </div>:assignment&&<p className="agentHint" role="status">任务分工　{turnHint(assignment)}</p>}
        {replyTo&&<div className={'agentHint spread'+(replyChanged?' warm':'')} role="status">
          {replyChanged?'引用已失效，草稿保留':'本次引用上一问和回答 · '+agentName}
          <button className="link" onClick={()=>chooseReply()}>移除引用</button></div>}
        {noticeReview&&!steering&&<p className="agentHint">Antigravity 将在独立空目录复核本次要求、回报和项目文件及差异，仅接收文字。</p>}
        {pending?.after&&<div className="agentHint spread" role="status">本轮结束后发送补充要求<button className="link" onClick={cancelPending}>取消排队</button></div>}
        {/* 总管与项目共用输入框。窄窗也要看得到本次权限和待批准状态，不依赖右侧抽屉。 */}
        {hub&&hub.converted&&hub.converted===draft.body&&!replyTo?<div className="agentHint spread" role="status">
          已生成草案，原稿已保留
          <button className="link" disabled={locked||!!pending} onClick={()=>{w.update({body:''});editor.current?.focus()}}>清空已处理原稿</button>
        </div>:hub&&(overview||action!=='chat')?<div className="agentHint spread" role="status">{overview?'打开本机工作总览':
          action==='append'?'先选择要追加的原任务':'先核对项目和分工，确认前不发送'}
          {/* 专有名词可能同时是项目名。纠正意图只改变这份草稿的下一步，由本人核对客户端后再发送。 */}
          {canAsk&&!overview&&manager&&!active&&!pending&&<button className="link" disabled={locked}
            onClick={()=>{chooseQuestion(draft.body);editor.current?.focus()}}>仅向总管提问</button>}</div>:
        nativeWindows&&<div className={'agentHint'+(unavailable?' warm':'')} role="status">{unavailable||
          (steering?'当前任务 · '+active.engine+' · '+(active.approvals.length?'有操作待本人确认':active.phase):
          !policy?'正在核对项目权限…':(assigned?.engine||agentName)+' · '+
          (permission==='read'?'只读':'操作申请需本人逐次确认')+' · 调用客户端可能计费')}</div>}
        {error&&<div className="agentHint warm spread" role="alert">{error}<button onClick={()=>setError('')}><X/></button></div>}
        <div className="compose">
          <textarea ref={editor} aria-label="草稿" maxLength={64000} value={draft.body} readOnly={locked}
            placeholder={d.project?(nativeWindows?'描述要完成的工作，本次使用临时会话…':'描述要完成的工作，或输入 /compact 压缩 Codex 上下文…'):continuing?'补充当前任务，或点击「＋ 新任务」开始另一项工作…':
              nativeWindows?'输入需求或项目名，输入 @ 指定任务客户端…':'输入需求、项目名或文件夹路径，输入 @ 指定任务客户端…'}
            onChange={e=>w.update({body:e.target.value})} onKeyDown={event=>{
              if(event.key!=='Enter'||event.nativeEvent.isComposing||event.keyCode===229||event.shiftKey||event.metaKey||event.ctrlKey)return
              event.preventDefault()
              if(locked||event.repeat)return
              // 直接改原生值会漏记撤销换行，随后切引擎时误恢复旧稿。与资料页共用受控更新。
              if(event.altKey)lineBreak(event.currentTarget)
              else void submit()
            }}/>
          <div className="spread composeFooter"><div className="row">
            {resolved?<><select aria-label="执行角色" value={role} onChange={e=>setRole(e.target.value as AgentStart['role'])}>
              {Object.entries(options).map(([id,name])=><option key={id} value={id}>{id==='auto'&&draft.body?'自动 · '+options[resolved]:name}</option>)}</select>
            <select aria-label="执行引擎" value={engine} onChange={e=>setEngine(e.target.value as AgentStart['engine'])}>
              <option value="">默认 · {agentName}</option>{cliEngines.map(name=><option key={name} disabled={!tools.versions[name]}>{name}</option>)}</select>
            <select aria-label="本次权限" disabled={resolved==='analysis'||resolved==='review'}
              value={resolved==='analysis'||resolved==='review'?'read':chosen.permission??'ask'} onChange={e=>override({...overrides,permission:e.target.value as AgentPolicy['permission']})}>
              {Object.entries(allowedPermissions).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></>:
              <span className="small">{w.dirty?'尚未保存':'草稿已同步'}</span>}
          </div><div className="row">{steering&&<button className="btn" onClick={()=>void perform({kind:'stop',job:active.id})}><Square/>停止</button>}
            <button className="send" disabled={locked||!!unavailable||!draft.body.trim()||!!pending||stoppingHere||stale||!!(steering&&active.approvals.length)}
              aria-label={hub&&(overview||action!=='chat')?'核对去向':steering?'追加要求':'发送'} onClick={()=>void submit()}><ArrowUp/></button>
          </div></div>
        </div>
        <div className="center hint">{hub&&(overview||action!=='chat')?'Enter 本机核对　Alt + Enter 换行':
          unavailable?'当前只保存草稿':stoppingHere?'正在停止，结束后可发送下一条':steering?active.taskId?'执行中 · 补充要求会在本轮结束后发送':'执行中 · Codex 回合可追加要求':
          <> <GitBranch/>{header}　·　Enter 发送　{nativeWindows?'Alt':'Option'} + Enter 换行</>}</div>
      </div>
    </main>
    <aside ref={taskRail} className={'right agentAside'+(drawer?' open':'')}>{drawer&&<button className="link" onClick={()=>showDrawer(false)}>关闭任务</button>}{sidebar}</aside>
    {config&&policy&&<ProjectSettings policy={policy} close={()=>setConfig(false)} save={async value=>{
      if(await perform({kind:'save',project:selected,policy:value})){override({});setConfig(false)}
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

/** 从项目返回主会话时，以原任务及其相对位置恢复侧栏。仅保留编号，异步列表到齐后恢复一次，
 * 避免按固定滚动高度跳到另一个任务，也避免每次收到执行回报都打断用户滚动。 */
function useTaskPosition(hub:ReturnType<typeof useHub>,chat:string,drawer:boolean) {
  const container=useRef<HTMLElement>(null)
  const memory=hub?.taskPosition
  useLayoutEffect(()=>{
    const node=container.current
    if(!memory||!node)return
    return ()=>{
      if(!node.clientHeight)return
      const top=node.getBoundingClientRect().top
      const cards=node.querySelectorAll<HTMLElement>('.taskList [data-task-id]')
      const first=Array.from(cards).find(card=>card.getBoundingClientRect().bottom>top)
      // 顶部是分工工具栏。仍在顶部或没有卡片时沿用初始位置，不让其他页的记录影响新任务。
      memory.current=first?.dataset.taskId&&node.scrollTop>0?
        {chat,task:first.dataset.taskId,offset:first.getBoundingClientRect().top-top}:undefined
    }
  },[memory,chat])
  useLayoutEffect(()=>{
    const node=container.current,stored=memory?.current
    if(!node?.clientHeight||!stored||!memory||stored.chat!==chat||!hub?.cards.length||!hub.list.scopes.length)return
    const task=Array.from(node.querySelectorAll<HTMLElement>('.taskList [data-task-id]')).find(card=>card.dataset.taskId===stored.task)
    if(task)node.scrollTop+=task.getBoundingClientRect().top-node.getBoundingClientRect().top-stored.offset
    memory.current=undefined
  },[memory,chat,hub?.cards,hub?.list,drawer])
  return container
}

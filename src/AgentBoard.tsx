import {applyAuthorization,parseDeliveryRequest} from '../shared/authorization'
import {policyPending} from '../shared/policy'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowUp,History,CheckCircle2,ChevronDown,ChevronRight,FileCode2,Folder,GitBranch,ListChecks,PanelRightOpen,Search,Settings2,Square,X} from 'lucide-react'
import {roleSpecs} from '../shared/roles'
import {agentRoles,approvalNotices,defaultPolicy,folderRequest,resolveRole,permissions,cliEngines,turnChoice,turnHint,newTaskBody,type AgentCommand,type AgentTask,type AgentPolicy,type AgentStart,type AgentView,type Approval,type Job} from '../shared/agent'
import type {ToolSettings} from '../shared/local'
import type {Workspace} from './DecisionPanel'
import {CodeBlock,MessageBody} from './MessageBody'
import {CommandPalette,projectChoices,projectLabel} from './CommandPalette'
import {useMentionPicker} from './MentionPicker'
import {BotHistory,type HistoryTarget} from './BotHistory'
import {BoardTools,TaskBoard,type BoardView} from './TaskBoard'
import {formatElapsed,stageOwner} from './boardTasks'
import {RoleAvatar} from './RoleAvatar'
import {RoleRoutes} from './EngineSettings'
import {Proposal} from './Proposal'
import {TaskReport,deliveryStopped,DeliveryFacts} from './TaskReport'
import {PersonalDesk,PersonalReceipt,type PersonalResult} from './PersonalDesk'
import {deskActions,deskIntent,type DeskAction} from '../shared/personalDesk'
import {MemoryDialog,TaskMemory} from './ProjectMemory'
import {agentPolicy,mentionsProject} from '../shared/agent'
import type {ThemeMode} from './themeMode'
import {Inspector,type TerminalAccess} from './Inspector'
import type {RenderNav} from './WorkspaceNav'
import logo from './logo.svg'
import './agent.css'

const mergeKey='oncue.notify.merge'
const inspectorKey='oncue.inspector.collapsed'
/** 读取本机宽窗检查栏折叠偏好（boolean），首次进入或存储不可用时展开。 */
function readInspectorCollapsed() {
  try {return localStorage.getItem(inspectorKey)==='true'}catch {return false}
}
/** 读取本机提示合并开关 boolean，存储不可用时默认开启。 */
function readMerge() {
  try {return localStorage.getItem(mergeKey)!=='false'}catch {return true}
}

type Appearance={theme?:ThemeMode;toggleTheme?:()=>void}
type AgentProps=Appearance&{nav:RenderNav;terminal:TerminalAccess;workspace:Workspace;tools:ToolSettings;questions:()=>void;onTeam?:(role?:keyof typeof agentRoles)=>void}
const states={queued:'排队中',paused:'已暂停',cancelled:'已取消',running:'执行中',ended:'回合结束',failed:'执行异常',attention:'待处理',stopped:'已停止',interrupted:'待核实'}
type Control=Extract<AgentCommand,{kind:'control'}>['action']
const {lead,owner,...selectableRoles}=agentRoles
const options={auto:'自动分工',...selectableRoles}


/** 根据 w（Workspace，草稿及在册项目）、picked（string，先前选择）、last（可选 Job）、fallback（新任务默认项目编号）
 * 和 pinned（boolean，是否为当前草稿重新指定目标）返回本轮目录及候选。 */
export function mainProject(w:Workspace,picked='',last?:Job,fallback='',pinned=false) {
  const d=w.data!,body=w.draft!.body.trim()
  const projects=d.chats.filter(c=>c.project)
  const folder=d.project?undefined:folderRequest(body)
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
  const task=folder&&'task' in folder?folder.task:body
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
      <small className="spread"><b>{name} · {task.rounds} 轮</b><b>{task.priority?'加急 · ':''}{task.status}</b></small>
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

/** 为 job（string 回合编号）的 approval（Approval 当前请求）渲染表单。answer 将用户选择交回宿主核验。 */
function ApprovalForm({job,approval,answer}:{job:string;approval:Approval;answer:(value:string)=>void}) {
  const [value,setValue]=useState('')
  return <div id={'approval-'+job+'-'+approval.id} className="permissionBox">
    <b>{approval.title}</b><pre>{approval.detail}</pre>
    <div className="row">{approval.options.map(option=><button className="btn" key={option} onClick={()=>answer(option)}>{option}</button>)}
      {approval.fileScope&&<small>始终允许仅限本{approval.fileScope==='task'?'任务':'回合'}当前目录内的普通文件新增和修改，可随时撤销。</small>}
    </div>
    {approval.input&&<form className="row" onSubmit={event=>{event.preventDefault();if(value.trim())answer(value)}}>
      <input className="flex" value={value} aria-label="补充信息" onChange={event=>setValue(event.target.value)}/>
      <button className="btn primary" disabled={!value.trim()}>答复</button></form>}
  </div>
}

/** 编辑 policy（当前项目偏好），save（保存回调）仅在主动提交时写入，close（关闭回调），theme（可选 ThemeMode）与 toggleTheme（可选切换回调）共享主窗主题，放弃本次修改。 */
function ProjectSettings({policy,tools,save,close,theme,toggleTheme,merge,setMerge}:Appearance&{tools:ToolSettings;merge:boolean;setMerge:(value:boolean)=>void;policy:AgentPolicy;save:(value:AgentPolicy)=>void;close:()=>void}) {
  const [value,set]=useState(policy)
  const valid=agentPolicy.safeParse(value).success
  const dialog=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{dialog.current?.showModal()},[])
  return <dialog ref={dialog} className="engineSettings agentOptions" onCancel={close} aria-label="项目设置">
    <div className="spread"><h2>项目设置</h2><button onClick={close} aria-label="关闭项目设置"><X/></button></div>
    <label>默认权限<select value={value.permission} onChange={e=>set({...value,permission:e.target.value as AgentPolicy['permission']})}>
      {Object.entries(permissions).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <p>Codex 开发模式在写入或提升权限前请求确认。自主模式允许工作区写入。其他客户端使用各自的沙箱与许可机制。</p>
    <div className="row"><label><input type="checkbox" checked={value.test} onChange={e=>set({...value,test:e.target.checked})}/>开发后测试</label>
      <label><input type="checkbox" checked={value.review} onChange={e=>set({...value,review:e.target.checked})}/>独立审核</label></div>
    <label><input type="checkbox" checked={!!value.parallel} onChange={e=>set({...value,parallel:e.target.checked})}/>同目录忙时从 HEAD 创建独立工作树和分支并行开发</label>
    <label><input type="checkbox" aria-describedby="handoffScope" checked={!!value.handoff} onChange={e=>set({...value,handoff:e.target.checked})}/>将收尾信息补入任务上下文</label>
    <p id="handoffScope">任务回合成功结束且未引用其他项目时，补入可用的 Git 摘要、差异规模和工作树标识。关闭后仍按任务保存目标、决定和验证证据。</p>
    <label>自动返修上限<select value={value.fixes} onChange={e=>set({...value,fixes:Number(e.target.value)})}>
      <option value={0}>关闭</option><option value={1}>1 次</option><option value={2}>2 次</option></select></label>
    <details><summary>项目模型分工</summary>
      <RoleRoutes value={value.roles??{}} tools={tools} project change={roles=>set({...value,roles})}/>
    </details>
    {!valid&&<p role="alert" className="warm">请核对模型 ID 和项目设置。</p>}
    <h3>上下文</h3>
    <label><input type="checkbox" checked={value.compact??true} onChange={e=>set({...value,compact:e.target.checked})}/>上下文过长时自动压缩或重建会话</label>
    <label>项目记忆<textarea value={value.memory} placeholder="偏好、架构约定、验证方式…" maxLength={6000} onChange={e=>set({...value,memory:e.target.value})}/></label>
    <label>自定义技能<textarea value={value.skill} placeholder="描述项目工作步骤，或指定需要使用的本机 Skill…" maxLength={2000} onChange={e=>set({...value,skill:e.target.value})}/></label>
    <label><input type="checkbox" checked={value.mcp} onChange={e=>set({...value,mcp:e.target.checked})}/>允许开发时使用 Codex 和 Gemini 已配置的 MCP 服务</label>
    <label>定时检查<select value={value.interval} onChange={e=>set({...value,interval:e.target.value as AgentPolicy['interval']})}>
      <option value="off">关闭</option><option value="hourly">每小时</option><option value="daily">每天</option></select></label>
    {value.interval!=='off'&&<><p>工作台运行时由 Codex 自动只读检查，使用当前项目记忆，可能计费。</p>
      <textarea aria-label="定时检查内容" value={value.schedule} maxLength={2000} onChange={e=>set({...value,schedule:e.target.value})}/></>}
    {theme&&toggleTheme&&<><h3>外观</h3><div className="row">
      {(['light','dark'] as const).map(mode=><label key={mode}><input type="radio" name="appearance" checked={theme===mode}
        onChange={()=>{if(theme!==mode)toggleTheme()}}/>{mode==='light'?'浅色':'深色'}</label>)}
    </div><label><input type="checkbox" checked={merge} onChange={event=>setMerge(event.target.checked)}/>合并重复提醒</label></>}
    <div className="engineDone row"><button className="btn" onClick={close}>取消</button>
      <button className="btn primary" disabled={!valid||value.interval!=='off'&&!value.schedule.trim()} onClick={()=>save(value)}>保存项目设置</button></div>
  </dialog>
}

/** 显示 job（运行中的 Job）当前阶段的实际回调与静默时长，返回进度行。等待审批时由审批表单接管。 */
function RunActivity({job}:{job:Job}) {
  const [now,tick]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  const activity=job.activity
  const elapsed=(job.elapsedMs??0)+Math.max(0,now-(job.runningSince??job.created))
  const idle=Math.max(0,now-(activity?.updated??activity?.since??job.runningSince??job.created))
  const stage=activity?.stage??job.phase
  const waiting=idle>=10000
  const action=activity?.action
  const label=waiting?'等待'+stage+'返回':activity?.writing?stage+' · 正在输出回复':action?stage+' · 最新操作':stage
  return <div className="runActivity" aria-label="实时进展">
    <div className="row"><b>{label}</b>{!!activity?.operations&&<span>本阶段 {activity.operations} 项操作</span>}
      <span>已运行 {formatElapsed(elapsed)}</span>
      {waiting&&<span>{activity?.updated?'上次更新于 '+formatElapsed(idle)+'前':'本阶段已等待 '+formatElapsed(idle)}</span>}
    </div>
    {action&&<div className="runAction" title={action}>{action}</div>}
  </div>
}

/** 展示 job（Job），names 为本机项目映射。由 dispatch（分工编号回调）派发。file、answer、stop、resume 和 retry 分别查看文件、审批、停止、续接与重填。
 * control（Control 操作回调）管理已持久化的回合。返回 React 元素。 */
function TaskRow({job,latest,fileGrant,names,file,answer,stop,retry,resume,dispatch,control,history,perform,manage,openSource}:{job:Job;latest:boolean;fileGrant?:string;names:ReturnType<typeof projectChoices>;file:(path:string)=>void;answer:(id:string,value:string)=>void;dispatch:(id:string)=>void;control:(action:Control)=>void;history:()=>void;
  perform:(command:AgentCommand)=>Promise<boolean>;manage:(project:string,job?:string)=>void;openSource:(project:string,task:string)=>void;
  stop:()=>void;retry:()=>void;resume:()=>void}) {
  const project=names.get(job.project)
  const label=project?.duplicate?projectLabel(project):undefined
  const running=job.state==='running'||job.approvals.length>0
  const oldDelivery=job.state==='failed'&&!job.deliveryRequest&&!job.confirmedPlan?.delivery&&!!parseDeliveryRequest(job.question)
  return <article id={'job-'+job.id} className="agentJob" aria-label={label}>
    <div className="row userRow outgoing"><span className="userBadge">{job.source==='assignment'?'总管':job.scheduled?'定时':job.source==='user'?'我':'历史'}</span><div className="flex"><div className="user">{job.confirmedPlan?(job.retryOf?'重试':job.confirmedPlan.delivery?'确认交付':'确认执行方案')+' v'+job.confirmedPlan.version:job.question}</div></div></div>
    <div className="row agent"><RoleAvatar role={stageOwner(job).role} size={running?42:34} working={running&&!job.approvals.length}/><div className="flex">
      <div className="row agentMeta"><b>OnCue</b>{!job.manager&&<span>{label??job.name}</span>}<span>{running?job.phase:job.role+' · '+job.engine}</span>
        {job.scheduled&&<small>定时检查</small>}{job.tree&&<button className="link" title={job.cwd} onClick={resume}>继续此工作树</button>}
        <span className={'pill '+job.state}>{job.approvals.length||job.proposal?.status==='pending'?'待确认':job.phase===policyPending?policyPending:states[job.state]}</span>
        <button className="link center" aria-label="查看调用详情与对话记录" title="查看调用详情与对话记录" onClick={history}><History size={15}/></button>
        {fileGrant&&<button className="link" title="已允许当前目录内的普通文件新增和修改"
          onClick={()=>void perform({kind:'revokeFileGrant',task:job.taskId??job.id,approval:fileGrant})}>恢复逐次确认</button>}
        {running&&<button className="link row" onClick={stop}><Square/>停止</button>}
        {job.replayable&&(!job.proposal||job.proposal.status==='drafting')&&<>
          {(running||job.state==='queued')&&<button className="link" onClick={()=>control('pause')}>暂停</button>}
          {job.state==='paused'&&<button className="link" onClick={()=>control('resume')}>恢复执行</button>}
          {job.state==='queued'&&<button className="link" onClick={()=>control(job.priority?'normal':'raise')}>{job.priority?'取消加急':'加急'}</button>}
          {['paused','queued'].includes(job.state)&&<button className="link" onClick={()=>control('cancel')}>取消执行</button>}
          {!running&&!oldDelivery&&!deliveryStopped(job)&&(!job.confirmedPlan?.delivery||latest&&!job.deliveryRequest)&&['attention','failed','interrupted','stopped','cancelled'].includes(job.state)&&<button className="link" onClick={()=>control('retry')}>重试</button>}
        </>}</div>
      {job.coordination&&<details className="jobSteps jobPlan">
        <summary>{job.coordination.source==='owner'?'项目负责人':'规则分工'} · {job.coordination.role==='owner'?'直接处理':agentRoles[job.coordination.role]}</summary>
        <p>{job.coordination.reason}</p>
        {job.hasTrace&&<button className="link" onClick={history}>查看实际调用</button>}
      </details>}
      {!!job.steps.length&&<details className="jobSteps"><summary>{job.steps.length>=150?'最近 ':''}{job.steps.length} 项操作{!running&&' · '+job.steps.at(-1)?.title}</summary>
        {job.steps.map(step=><details key={step.id}><summary>{({active:'执行中',done:'完成',failed:'失败',pending:'待核实'})[step.state]} · {step.title}</summary>
          {step.detail&&<pre>{step.detail}</pre>}</details>)}</details>}
      {job.proposal&&<Proposal job={job} perform={perform} revise={resume}/>}
      {job.advice&&<small>{job.advice.reason}</small>}
      {job.flow&&job.confirmedPlan&&<section className="detailCard" aria-label="执行分工">
        {job.flow.map(step=><details key={step.id} className="jobSteps">
          <summary>{step.label} · {({pending:'待执行',running:'执行中',done:'已完成',failed:'未通过',paused:'暂停',blocked:'等待上游'})[step.status]}</summary>
          {step.after.length>0&&<p>依赖　{step.after.map(n=>job.flow![n-1].label).join('、')}</p>}
          <p>{step.failure||step.output||agentRoles[step.role]}</p>
        </details>)}
      </section>}
      {job.audit&&<DeliveryFacts job={job}/>}
      {(job.confirmedPlan||job.repair)&&job.finished?<TaskReport job={job} file={file} resume={resume}
        retry={latest&&job.replayable?()=>perform({kind:'control',job:job.id,action:'retry'}):undefined}/>:
        job.output&&!job.proposal?.body&&<MessageBody text={job.output} file={job.manager?undefined:file}/>}
      {running&&!job.approvals.length&&<RunActivity job={job}/>}
      {!job.manager&&!job.proposal&&<TaskMemory job={job} manage={manage} openTask={openSource}/>}
      {job.assignments?.map(task=>{
        const target=names.get(task.project)
        const action=task.started?'已派发':'派发任务'
        const suffix=target&&task.name.startsWith(target.title+' · ')?task.name.slice(target.title.length):''
        const name=target?.duplicate?projectLabel(target)+suffix:task.name
        return <section className="detailCard assignment" key={task.id} aria-label={target?.duplicate?name:undefined}>
          <div className="spread"><b>{name}</b><button className="btn" disabled={task.started}
            aria-label={target?.duplicate?action+' · '+name:undefined} onClick={()=>dispatch(task.id)}>{action}</button></div>
          <p>{task.request}</p>
          <small>{task.delivery&&task.delivery!=='不会自动交付'?'确认派发时授权：'+task.delivery:'不会自动交付'}</small>
          {task.phase&&<small>{task.phase}{task.result?' · '+task.result:''}</small>}
        </section>
      })}
      {job.approvals.map(a=><ApprovalForm key={a.id} job={job.id} approval={a} answer={value=>answer(a.id,value)}/>)}
      {job.error&&!((job.confirmedPlan||job.repair)&&job.finished)&&<p role="alert" className="warm">{job.error==='ACP 回合未正常结束，请检查客户端。'?
        '这次 ACP 调用未完成，旧记录未保存具体原因。':job.error}</p>}
      {job.diff&&<details className="jobSteps"><summary>查看本轮差异</summary><CodeBlock source={job.diff} lang="diff"/></details>}
      {job.git&&<details className="jobSteps"><summary>Git 状态 · {job.git.split('\n')[0]}</summary><pre>{job.cwd+'\n'+job.git}</pre></details>}
      {!running&&<div className="row jobFoot"><small>{new Date(job.created).toLocaleString()}{job.tokens>0?' · 本轮合计 '+job.tokens.toLocaleString()+' tokens':''}{job.finished?' · 耗时 '+formatElapsed(job.elapsedMs??job.finished-job.created):''}</small>
        {!job.manager&&!job.tree&&<button className="link" onClick={resume}>{job.consultation?'继续咨询':job.taskId?'继续任务':'在此项目继续'}</button>}
        {!job.proposal&&<button className="link" onClick={retry}>{oldDelivery?'重新填写交付要求':'重新编辑'}</button>}</div>}
    </div></div>
  </article>
}

/** 返回项目与主会话执行界面。nav（RenderNav）提供项目导航，terminal（TerminalAccess）提供受权终端入口。workspace 为当前绑定，tools 为本机设置，questions 切回原资料问答。 */
export function AgentBoard({workspace:w,tools,questions,nav,terminal,theme,toggleTheme,onTeam}:AgentProps) {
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
  const [view,setView]=useState<AgentView>()
  const [error,setError]=useState('')
  const [config,setConfig]=useState(false)
  const [merge,changeMerge]=useState(readMerge)
  const [collapsed,setCollapsed]=useState(readInspectorCollapsed)
  /** 用 value（boolean）设置宽窗折叠状态，焦点跟随开关移动，窄窗抽屉独立控制。 */
  function collapseInspector(value:boolean) {
    setCollapsed(value)
    try {localStorage.setItem(inspectorKey,String(value))}catch { /* 只读环境仅在当前工作台生效。 */ }
    requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(value?'.restoreInspector':'.collapseInspector')?.focus())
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
  const [worktree,toggleTree]=useState(false)
  const [pickedTree,setTree]=useState<{tree?:string;cwd?:string}>()
  const [pickedTask,setFocus]=useState<string>()
  const [summary,setSummary]=useState('')
  const [role,setRole]=useState<AgentStart['role']>('auto')
  const [engine,setEngine]=useState<AgentStart['engine']>('')
  const [overrides,override]=useState<Partial<Pick<AgentPolicy,'test'|'review'>>>({})
  const [turnPermission,setTurnPermission]=useState<{target:string;task?:string;value:AgentPolicy['permission']}>()
  const [preview,setPreview]=useState<{path:string;source:string}>()
  const [filter,search]=useState('')
  const [older,setOlder]=useState<Job[]>([])
  const [before,setBefore]=useState<number>()
  const [pending,queue]=useState<{body:string;target:string;task?:string;reference?:typeof reference}>()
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
  const jobs=[...older.filter(row=>!view?.jobs.some(job=>job.id===row.id)),...(view?.jobs??[])]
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
  const focused=tasks.find(task=>task.id===focus)??conversations.find(task=>task.id===focus&&task.project===selected)
  const creating=newTask||fresh||worktree
  const latestTask=tasks.find(task=>task.project===selected&&(!folder||!task.tree)&&(!tree||task.tree===tree.tree))
  const currentTask=creating?undefined:focused?.project===selected?focused:latestTask?.closed?undefined:latestTask
  const currentTitle=currentTask?.displayTitle??currentTask?.title??''
  const continuing=currentTask
  const delivery=!d.project&&!folder?parseDeliveryRequest(draft.body):undefined
  const autoDelivery=!creating&&!focus&&!!delivery
  // 发送时带上看到的任务版本。跨页或多个目标仍由宿主核对，页面不替用户指定交付权限。
  const subject=delivery?.subject
  const intended=subject?tasks.filter(task=>task.project===selected&&(!tree||tree.tree===task.tree)&&task.title.includes(subject)):[]
  const deliveryTask=autoDelivery&&subject?(intended.length===1?intended[0]:undefined):continuing??latestTask
  const deliveryFor=delivery&&!creating&&!reference&&!deliveryTask?.active&&!deliveryTask?.pending&&!deliveryTask?.proposal&&
    (!subject||deliveryTask?.title.includes(subject))?deliveryTask?.latest:undefined
  const stoppedDelivery=jobs.some(job=>currentTask?.latest===job.id&&deliveryStopped(job)&&!currentTask.closed)
  const assignment=choice&&'error' in choice?choice:choice?{...continuing?.choice,...choice}:continuing?.choice
  const manager=!d.project&&!folder&&!selected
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
  const active=view?.jobs.find(job=>job.project===(manager?d.chatId:selected)&&(job.state==='running'||job.state==='attention'&&job.approvals.length>0)&&job.tree===targetTree)
  const working=newest.filter(job=>!job.manager&&(job.state==='running'||job.approvals.length))
  const notices=approvalNotices(working,merge)
  const [epoch,reload]=useState(0)
  const locked=!!w.error||w.switching||w.sending
  const steering=!!active&&(manager||!creating&&(!continuing||continuing.id===active.taskId))&&!overview
  const stoppingHere=steering&&active.id===stopping
  const resolved=d.project?resolveRole(draft.body,role):undefined
  const readRole=!!resolved&&roleSpecs[resolved].mode==='read'
  const trustHint='只读仅回答分析；写入与命令在按需确认档需要你批准'
  const permission=manager||readRole?'read':chosen.permission??'ask'
  const effective=policy?.permission==='read'||permission==='read'?'read':policy?.permission==='ask'?'ask':permission
  const route=policy?.roles?.[resolved??'lead']??tools.roles[resolved??'lead']
  const agentName=engine||route?.engine||d.defaultEngine
  const inspectedProject=board==='chat'?selected:boardProject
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
    let live=true,timer:ReturnType<typeof setTimeout>
    /** 同步当前项目的可见状态；切换后丢弃迟到快照，运行期间加快刷新。 */
    async function refresh() {
      const result=await current.current.agent({kind:'list',project:inspectedProject||undefined,taskId:focus,summary:!!summary})
      if(!live)return
      if(result.view)setView(result.view)
      if(result.error&&!current.current.switching)setError(result.error)
      timer=setTimeout(refresh,result.view?.busy.length?200:2500)
    }
    void refresh()
    return ()=>{live=false;clearTimeout(timer)}
  },[epoch,inspectedProject,summary,focus,d.chats])
  useEffect(()=>{setOlder([]);setBefore(undefined)},[focus])
  // 仅在进入任务或目标版本变化后核实一次。轮询状态刷新不重复扫描 Git。
  useEffect(()=>{
    if(!focused?.latest||focused.active||focused.pending||focused.proposal||focused.consultation)return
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
  // 在已有草稿上主动改选执行项目时，优先采用本次选择，直至发送或清空。
  useLayoutEffect(()=>{if(!draft.body.trim())pinDraft(false)},[draft.body])
  useLayoutEffect(()=>{
    if(feed.current&&follow.current)feed.current.scrollTop=feed.current.scrollHeight
  },[view,summary,receipt])
  /** 刷新操作结果。command 为任务或偏好指令，返回 Promise<boolean>，失败时保留编辑状态。 */
  async function perform(command:Parameters<Workspace['agent']>[0]) {
    if(command.kind==='stop')setStopping(command.job)
    const result=await w.agent(command)
    if(command.kind==='stop'&&!result.accepted)setStopping('')
    if(command.kind==='control'&&command.action==='retry'&&result.accepted)follow.current=true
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
    const actionType=!d.project&&deskIntent(draft.body)
    if(actionType&&['none','grant'].includes(applyAuthorization(draft.body,true).event.kind)){
      if(!window.bandi.personalDesk)return setError('请在本机工作台打开个人任务。')
      setPersonal({action:actionType,body:draft.body})
      return
    }
    if(!d.project&&/^\s*[@＠][^\s]*\s*$/.test(draft.body))return setError('请在点名后写下需求。')

    if(folder&&'error' in folder)return setError(folder.error)
    if(manager&&reference&&!overview)return setError('请指定执行项目后再引用其他项目。')
    if(w.busy||stoppingHere||(!policy&&!overview)){queue({body:draft.body,target,task:continuing?.id,reference});return}
    follow.current=true
    if(overview) {
      setSummary(draft.body)
      w.update({body:''})
      setError('')
      return
    }
    setSummary('')
    const action=project?draft.body.replace(project.title,'').replace(/\s/g,''):draft.body.trim()
    if(/^(?:请)?暂停(?:当前|这个|本次)?的?(?:任务|执行|回答)?[。！!]*$/.test(action)) {
      if(!active?.replayable)return setError('请在要暂停的任务旁点击「暂停」。')
      if(await perform({kind:'control',job:active.id,action:'pause'})&&current.current.draft?.body===draft.body)w.update({body:''})
      return
    }
    if(!/^(?:请)?取消[。！!]*$/.test(action)&&/^(?:请)?(?:停止|取消|中止)(?:当前|这个|本次)?的?(?:任务|执行|回答)?[。！!]*$/.test(action)) {
      const target=active??(manager&&working.length===1?working[0]:undefined)
      if(!target)return setError('请在要结束的任务旁点击「停止」。')
      if(await perform({kind:'stop',job:target.id})&&current.current.draft?.body===draft.body)w.update({body:''})
      return
    }
    // 主会话补充与草稿消费一同写库，切换任务或退出窗口后仍能按原任务继续。
    // 全部记录中即便只有一个运行回合，其他任务也可能保留授权。候选资格由宿主查完整队列。
    const unfocused=!d.project&&!focus&&!creating&&!manager&&!folder&&applyAuthorization(draft.body,true).event.kind!=='none'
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
    const command:AgentStart={kind:'start',role,project:path?'draft':manager?'manager':selected,engine,worktree:!manager&&worktree,
      unfocused:unfocused||undefined,plan:!d.project||undefined,manual:!d.project&&pinned||undefined,
      tree:autoDelivery?tree?.tree:targetTree,taskId:manager||path||autoDelivery?undefined:continuing?.id,
      expected:focus&&!creating&&!manager&&!folder?focused?.latest:undefined,
      deliveryFor:manager?undefined:deliveryFor,reopen:continuing?.closed?continuing.latest:undefined,fresh,reference:reference?.project,
      infer:!d.project&&!creating&&!focus&&!manager&&!folder&&!choice&&
        (checkOthers||!steering||working.filter(job=>job.project===selected).length>1),
      permission:chosen.permission!,review:!!chosen.review,test:!!chosen.test}
    if(await perform(command)) {
      if(path||manager||switchingProject||creating&&!d.project){pick('');setTree(undefined)}
      if(creating||path||manager||switchingProject)setFocus(undefined)
      // 只有受理成功才消费本次提交的权限和参考项目，失败时保留供重试。
      refer(value=>value===reference?undefined:value)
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
    if(pending.body!==draft.body||pending.target!==target||pending.reference!==reference||
      pending.task&&pending.task!==continuing?.id)return queue(undefined)
    if(w.busy||stoppingHere||(!overview&&!policy&&!error))return
    queue(undefined)
    if(policy||overview)void submit()
  },[pending,w.busy,stoppingHere,draft.body,target,continuing?.id,reference,policy,overview,error,view])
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
  /** 将 body（问题正文）放入当前输入框，用户再次发送前不执行。 */
  function fill(body:string) {
    if(draft.body.trim())return setError('请先处理现有草稿。')
    w.update({body})
    editor.current?.focus()
  }
  const choices=projectChoices(projects)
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
    openTask()
    pick(selected)
    newSession(true)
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
    projects:choices,tasks,tools,routes:view?.project===inspectedProject?view?.policy?.roles:undefined,
    fallback:d.defaultEngine,update:body=>w.update({body}),target:mentionTarget,add:addMentionProject,error:setError})
  useEffect(()=>window.bandi.onMenuCommand?.(command=>{
    if(document.querySelector('dialog[open]:not(.commandPalette)'))return
    if(command==='command-palette')showPalette(value=>!value)
    else {showPalette(false);createTask()}
  }),[selected])
  /** 从左侧导航或命令面板打开当前工作空间的对话记录，保留主会话选择。 */
  function openHistory(){showSources(false);showHistory({})}
  const navProject=board==='chat'?(d.project?d.chatId:focused?.project??''):boardProject
  const commands=personal?<PersonalDesk action={personal.action} close={()=>setPersonal(undefined)} done={result=>{
    if(personal.body&&current.current.draft?.body===personal.body)w.update({body:''})
    openTask()
    setReceipt(result)
    setPersonal(undefined)
  }}/>:memory?<MemoryDialog key={memory.project+memory.job} workspace={w} project={memory.project} job={memory.job}
    close={()=>{setMemory(undefined);reload(n=>n+1)}} openTask={openSource}/>:history?<BotHistory workspace={w} target={history} close={()=>showHistory(undefined)}/>:palette&&<CommandPalette projects={choices} tasks={tasks} close={()=>showPalette(false)} openProject={jumpProject} openTask={openTask}
    actions={[{label:'新建任务',run:createTask},{label:'任务中心',run:()=>{
      if(d.project)void w.open(d,d.chats[0].chatId)
      setBoard('chat')
      w.setTaskCenter(true)
    }},{label:'Bot 对话记录',run:openHistory},{label:'项目看板',run:()=>switchBoard('board')},
    {label:'成员队列',run:()=>switchBoard('members')},{label:'待我确认',run:()=>switchBoard('pending')},
    ...(!d.project&&window.bandi.personalDesk?(Object.keys(deskActions) as DeskAction[]).map(action=>({label:deskActions[action],run:()=>setPersonal({action})})):[]),
    ...(onTeam?[{label:'班底管理',run:()=>onTeam()}]:[]),...(toggleTheme?[{label:'切换浅色/深色',run:toggleTheme}]:[]),
    ...(selected&&policy?[{label:'项目设置',run:()=>{setBoard('chat');w.setTaskCenter(false);setConfig(true)}},
      {label:'管理灵魂与记忆',run:()=>manage(selected)}]:[])]}/>
  const navigation=<div className={'sourceList col'+(sources?' open':'')} onKeyDown={e=>{if(e.key==='Escape')showSources(false)}}>
    <button className="closePane" onClick={()=>showSources(false)}>关闭侧栏</button>
    {nav(undefined,{tasks,current:board==='chat'&&!w.taskCenter?focused?.id:undefined,history:openHistory,open:openTask,jobs,tools,view:board,
      pendingMemory:view?.pendingMemory,projectRoles:view?.project===navProject?view?.policy?.roles:undefined,
      historyOpen:!!history&&!history.job,onAdded:id=>{if(!d.project&&!draft.body.trim())switchBoard('chat',id)},
      onCenter:()=>{showSources(false);showHistory(undefined);setBoard('chat')},
      project:navProject,onView:switchBoard,onMemory:manage,onTeam,advice:(project,action)=>w.agent({kind:'advice',project,action})})}
    {collapsed&&board==='chat'&&(!w.taskCenter||d.project)&&<button className="restoreInspector row topAction" aria-controls="task-inspector"
      aria-expanded={false} onClick={()=>collapseInspector(false)}><PanelRightOpen/>展开任务检查栏</button>}
  </div>
  if(w.taskCenter&&!d.project)return <>{commands}{navigation}<main className="chat col agentCenter">
    <div className="top spread"><button className="closePane" onClick={()=>showSources(true)}>侧栏</button><h2>任务中心</h2><div className="row">
      <button className="link" onClick={()=>switchBoard('chat')}>返回主会话</button>
      <button className="btn primary" onClick={createTask}>＋ 新任务</button></div></div>
    {error&&<div role="alert" className="warning">{error}</div>}
    {view?.notificationFailed&&<div role="status" className="warning">系统通知发送失败。请在 Mac「系统设置 → 通知」中检查 OnCue 或 Electron 的通知权限。后台进度同时显示在 Dock 角标。</div>}
    <TaskList expanded tasks={tasks} names={choices} open={openTask}/>
  </main></>
  const running=view?.running??view?.busy.length
  if(board!=='chat'&&!d.project)return <>{commands}{navigation}
    <TaskBoard key={board} view={board} tasks={tasks} jobs={jobs} names={choices} running={running}
      theme={theme} toggleTheme={toggleTheme} project={boardProject} onProject={setBoardProject}
      open={openTask} locate={(job,approval)=>{resume(job);setDestination({job,approval})}}
      onChat={()=>switchBoard('chat',boardProject)} showNav={()=>showSources(true)}
      create={()=>{switchBoard('chat',boardProject);newSession(true)}}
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
        {picker.button}{picker.popup}
        <button className="send" aria-label="发送看板需求" disabled={locked||!draft.body.trim()||!!pending} type="submit"><ArrowUp/></button>
      </form>
    </TaskBoard></>
  const sidebar=<><div className="tabs spread"><b className="on">任务与项目</b></div>
    <div className="details"><section className="detailCard">
      {!d.project&&<><h3>OnCue 总管</h3><p>{projects.length} 个项目 · {runningCount} 项执行中 · {approvalCount} 项待确认</p>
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
  return <>
    {commands}{navigation}
    <main className="chat col agentDesk"><div className="top spread">
      <button className="topAction mobileJobs" aria-expanded={sources} onClick={()=>{showDrawer(false);showSources(!sources)}}>侧栏</button>
      <div className="row flex"><img src={logo} width="24" alt=""/><h2>{localName(d.chatId,d.title)}</h2>
        {hasOptions?<button className="tag turnTarget" aria-label="本轮选项" title={header+' · 本轮选项'} popoverTarget="turn-options">
          <span>{header}</span>{changedPermission&&<small>{permissions[effective]}</small>}<ChevronDown size={12}/>
        </button>:<span className="tag">{d.project?'项目智能体':'总管'}</span>}
      </div>
      <div className="row"><BoardTools running={running} theme={theme} toggleTheme={toggleTheme}/>{!d.project&&<button className="topAction row" onClick={createTask}>＋ 新任务</button>}
        <button className="boardIcon" aria-label="命令面板" title="搜索项目、任务或命令 (⌘K)" onClick={()=>showPalette(true)}><Search size={16}/></button>
        <button className="topAction row" onClick={questions}>{d.project?'问答与资料':'资料与历史'}</button>
        {selected&&<button className="topAction row" onClick={()=>setConfig(true)} disabled={!policy}><Settings2/>项目设置</button>}
        <button className="topAction row mobileJobs" aria-expanded={drawer} onClick={()=>{showSources(false);showDrawer(!drawer)}}><ListChecks/>任务</button></div></div>
      {hasOptions&&<div className="agentTools turnOptions" id="turn-options" popover="auto" role="group" aria-label="本轮选项">
        <label>执行项目<select aria-label="执行项目" value={folder||switchingProject?'':picked} disabled={!!folder} onChange={e=>{
          openTask()
          pick(e.target.value)
          pinDraft(!!draft.body.trim())
        }}>
          <option value="">自动 · {header}</option><option value="manager">OnCue 总管</option>{projectOptions}</select></label>
        <label>参考项目<select aria-label="参考项目" value={reference?.project??''}
          onChange={e=>refer(e.target.value?{project:e.target.value}:undefined)}><option value="">无</option>{projectOptions}</select></label>
        {!manager&&<>
          <div className="spread">本轮权限{permissionButton}</div>
          {policy&&permission!==effective&&<small>项目限制为{permissions[effective]}</small>}
          {treeOption}
        </>}
      </div>}
      {!!notices.length&&<button className="triageBar" onClick={()=>locate(notices[0].job,notices[0].approval)}>待你确认 {notices.length} 项</button>}
      {w.error&&<div className="warning spread">{w.error}<button className="link" onClick={()=>void w.open(d)}>重新连接</button></div>}
      <section className="feed col" ref={feed} onScroll={e=>{const node=e.currentTarget;follow.current=node.scrollHeight-node.clientHeight-node.scrollTop<64}}>
        {jobs.length||summary||receipt&&!focus?<div className="history">
          {(older.length?before:view?.older)&&<button className="link" onClick={async()=>{
            const result=await w.agent({kind:'list',project:selected||undefined,taskId:focus,before:before??view?.older})
            if(result.view){follow.current=false;setBefore(result.view.older);setOlder([...result.view.jobs,...older])}
          }}>加载更早记录</button>}
          {jobs.map(job=><TaskRow key={job.id} names={choices} job={job}
            latest={tasks.some(task=>task.latest===job.id&&!task.closed&&!task.active&&!task.pending)} file={path=>void file(job.project,path,job)}
            perform={perform} manage={manage} openSource={openSource} fileGrant={view?.fileGrants?.[job.id]}
            history={()=>showHistory({project:job.project,taskId:job.taskId&&tasks.find(task=>task.relatedTaskId===job.taskId)?.id||job.taskId,job})}
            control={action=>void perform({kind:'control',job:job.id,action})}
            dispatch={async assignment=>{
              follow.current=true
              await perform({kind:'dispatch',job:job.id,assignment})
            }}
            answer={(approval,value)=>void perform({kind:'answer',job:job.id,approval,value})}
            resume={()=>resume(job)}
            stop={()=>void perform({kind:'stop',job:job.id})} retry={()=>{
              resume(job);fill(job.question)
            }}/>)}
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
          {(d.project?['这个项目是做什么的？','检查当前 Git 变更，找出需要修复的问题']:['查看全部任务进度','帮我梳理今天的开发计划']).map(text=><button key={text} className="spread" onClick={()=>fill(text)}>{text}<ChevronRight/></button>)}
        </div>}
      </section>
      <div className="bottom">
        {!d.project&&<div className="agentHint taskContext" aria-label="当前任务">
          {focused&&<button className="link" onClick={()=>openTask()}>全部记录</button>}
          {currentTask?<><strong title={currentTask.title}>{currentTitle.length>24?currentTitle.slice(0,24)+'…':currentTitle}</strong><span>{currentTask.consultation?'咨询':currentTask.status}</span>
            {!active&&!currentTask.pending&&!currentTask.proposal&&!draft.body&&!stoppedDelivery&&!!(currentTask.added||currentTask.removed)&&
              <button className="link" title="填入提交指令，发送后自动预检" onClick={()=>{openTask(currentTask);fill('提交刚才修改的代码')}}>提交代码</button>}
            {!currentTask.consultation&&!active&&!currentTask.pending&&!currentTask.proposal&&<button className="link" onClick={async()=>{
              if(await perform({kind:'finish',project:currentTask.project,taskId:currentTask.id,latest:currentTask.latest,closed:!currentTask.closed})) {
                if(currentTask.closed)openTask(currentTask)
                else openTask()
              }
            }}>{currentTask.closed?'重新打开':'标记完成'}</button>}</>:!manager&&<strong>新任务 · {header}</strong>}
          {fresh&&<button className="link" onClick={()=>newSession(false)}>取消新建</button>}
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
          manager&&mentions.length>1&&<p className="agentHint">涉及多个项目，总管将先提出分工。</p>}
        {worktree&&!manager&&<p className="agentHint">将在项目旁从 HEAD 创建独立工作树与 oncue 分支。</p>}
        {reference&&<p className="agentHint">参考项目的说明及相关代码片段将随本次需求提供给模型。</p>}
        {choice&&assignment&&<p className="agentHint" role="status">任务分工　{turnHint(assignment)}</p>}
        {delivery&&!manager&&!w.sending&&<div className="agentHint" role="status">{deliveryFor?'发送后自动预检 · ':'交付确认 · '}{delivery.commit?'提交':''}{delivery.push?delivery.commit?'并推送':'推送':''} · {delivery.branch??'当前分支'}</div>}
        {autoDelivery&&error&&/选择|点选/.test(error)&&<div className="agentHint row">
          <select aria-label="选择交付任务" value="" onChange={event=>{
            const task=tasks.find(row=>row.project===selected&&row.id===event.target.value)
            if(task)openTask(task)
          }}><option value="">选择交付任务…</option>
            {tasks.filter(row=>row.project===selected).map(task=><option value={task.id} key={task.id}>{task.displayTitle??task.title} · {task.tree?'工作树 '+task.tree.slice(0,8):'项目目录'}</option>)}
          </select></div>}
        {w.sending&&<div className="agentHint" role="status">正在确认任务归属和执行环境…</div>}
        {creating&&active&&policy?.parallel&&!worktree&&!d.project&&<div className="agentHint">当前目录忙，Git 项目将从 HEAD 创建独立分支和工作树。</div>}
        {error&&<div className="agentHint warm spread" role="alert">{error}<button onClick={()=>setError('')}><X/></button></div>}
        {w.dirty&&!w.error&&w.reason==='草稿尚未保存'&&<p className="agentHint warm" role="alert">{w.reason}</p>}
        {d.project&&<div className="trustRow row">{permissionButton}</div>}
        <div className={d.project?'compose':'compose mainCompose'}>
          {!d.project&&<RoleAvatar role={focused?.role??'总管'} size={29}/>}
          <textarea ref={editor} aria-label="草稿" maxLength={64000} readOnly={locked}
            {...(d.project?{value:draft.body,onChange:(e:React.ChangeEvent<HTMLTextAreaElement>)=>w.update({body:e.target.value})}:picker.field)}
            placeholder={d.project?'描述要完成的工作，或输入 /compact 压缩 Codex 上下文…':continuing?.closed?'发送后重新打开并继续这项任务…':continuing?'补充这项任务的要求…':'告诉总管你想做什么…'}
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
            {resolved&&<div className="row"><select aria-label="执行角色" value={role} onChange={e=>setRole(e.target.value as AgentStart['role'])}>
              {Object.entries(options).map(([id,name])=><option key={id} value={id}>{id==='auto'&&draft.body?'自动 · '+options[resolved]:name}</option>)}</select>
            <select aria-label="执行引擎" value={engine} onChange={e=>setEngine(e.target.value as AgentStart['engine'])}>
              <option value="">默认 · {agentName}</option>{cliEngines.map(name=><option key={name} disabled={!tools.versions[name]}>{name}</option>)}</select>
            <select aria-label="本次权限" disabled={readRole}
              value={readRole?'read':chosen.permission??'ask'} onChange={e=>choosePermission(e.target.value as AgentPolicy['permission'])}>
              {Object.entries(permissions).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></div>}
          <div className="row">{steering&&<button className="btn" onClick={()=>void perform({kind:'stop',job:active.id})}><Square/>停止</button>}
            <button className="send" disabled={locked||!draft.body.trim()||!!pending} aria-label={steering?'追加要求':'发送'} onClick={()=>void submit()}><ArrowUp/></button>
          </div></div>
        </div>
        <div className="center hint">{stoppingHere?'正在停止，结束后可发送下一条':steering?active.taskId&&!d.project?'执行中 · 补充要求会在本轮结束后发送':'执行中 · Codex 回合可追加要求':
          <>{!manager&&<><GitBranch/>{header}　·　</>}Enter 发送　Option + Enter 换行</>}</div>
      </div>
    </main>
    <Inspector key={focus??selected} job={newest.find(job=>job.question!=='/compact'&&(focus?job.taskId===focus:!selected||job.project===selected))}
      terminal={terminal} details={sidebar} collapse={()=>collapseInspector(true)} close={drawer?()=>showDrawer(false):undefined}/>
    {config&&policy&&<ProjectSettings tools={tools} merge={merge} setMerge={value=>{
      changeMerge(value)
      try {localStorage.setItem(mergeKey,String(value))}catch { /* 只读环境仅在当前工作台生效。 */ }
    }} theme={theme} toggleTheme={toggleTheme} policy={policy} close={()=>setConfig(false)} save={async value=>{
      if(await perform({kind:'save',project:selected,policy:value})){override({});setTurnPermission(undefined);setConfig(false)}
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

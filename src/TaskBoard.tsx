import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {ArrowLeft,Check,CheckCheck,ChevronRight,CircleCheck,CircleDashed,Clock3,Columns3,Inbox,List,Menu,Moon,Pause,Play,Plus,Search,Sun} from 'lucide-react'
import {concurrencyLimit,type ConcurrencyView,type AgentCommand,type AgentTask,type Approval,type Job} from '../shared/agent'
import {cliEngines,type ToolSettings} from '../shared/local'
import {projectLabel,type projectChoices} from './CommandPalette'
import {boardTasks,projectTone,taskElapsed,type BoardTask,type BoardView,type Column,type RequestRow} from './boardTasks'
import {deliveryStopped} from './TaskReport'
import {ProposalCriteria} from './Proposal'
import {summarizeApproval} from './TaskRow'
import {RoleAvatar} from './RoleAvatar'
import type {ThemeMode} from './themeMode'
import './taskBoard.css'

export type {BoardView} from './boardTasks'
type Tools={running?:number;held?:number;concurrency?:ConcurrencyView;perform?:(command:AgentCommand)=>Promise<boolean>
  theme?:ThemeMode;toggleTheme?:()=>void;tools?:ToolSettings;onEngines?:()=>void}
type Props=Tools&{
  view:Exclude<BoardView,'chat'>;tasks:AgentTask[];jobs:Job[];names:ReturnType<typeof projectChoices>
  project?:string;onProject:(project:string)=>void;open:(task:AgentTask)=>void;locate:(job:Job,approval:Approval)=>void
  onChat:()=>void;create:()=>void;showNav:()=>void;notice?:ReactNode;children?:ReactNode
}
const views={board:'项目看板',members:'成员队列',pending:'待我确认'}
const columns={待执行:CircleDashed,执行中:Clock3,待确认:Inbox,已完成:CircleCheck}
const motionKey='oncue.motion.reduced'

/** 读取本机精简动效偏好，返回 boolean。系统的减少动态效果设置始终由 CSS 优先执行。 */
function readReduced() {
  try {return localStorage.getItem(motionKey)==='true'}catch {return false}
}

/** 顶栏分别展示全局运行中和待核实保留的名额。 */
export function BoardTools({running,held=0,concurrency,perform,theme,toggleTheme,tools,onEngines}:Tools) {
  const active=running??0
  const [saving,setSaving]=useState(false)
  const occupied=active+held
  const [reduced,setReduced]=useState(readReduced)
  const motionLabel=reduced?'启用动效':'精简动效'
  const themeLabel=theme==='light'?'切换深色':'切换浅色'
  const readyEngines=tools?cliEngines.filter(name=>!!tools.versions[name]):[]
  const activeReady=!!tools?.choice&&tools.choice!=='relay'&&!!tools.versions[tools.choice]
  const healthLabel=tools?(tools.choice==='relay'?'中转模式':activeReady?`${tools.choice} 就绪`:`${tools.choice} 未就绪`):''
  const healthTitle=tools?(readyEngines.length
    ?`已就绪客户端：${readyEngines.map(n=>`${n} v${tools.versions[n]}`).join(' · ')}（点击管理或重检）`
    :'未检测到可用本机 CLI 客户端，点击打开引擎设置'):''
  /** 切换窗口动效并保存本机偏好。存储只读时仍立即生效。 */
  function toggleMotion() {
    setReduced(!reduced)
    try {localStorage.setItem(motionKey,String(!reduced))}catch { /* 当前页内生效 */ }
  }
  return <div className="boardTools row" data-reduced={reduced}>
    {tools&&<button type="button" className={'engineHealth row'+(activeReady?' ok':' warn')} aria-label={'引擎状态：'+healthLabel}
      title={healthTitle} onClick={onEngines}>
      <i className="healthDot" aria-hidden="true"/><span>{healthLabel}</span>
    </button>}
    <button type="button" className="boardCapacity row" popoverTarget="workbench-capacity" disabled={!concurrency}
      title={perform?'查看全局占用与调度原因，设置并发上限':'查看全局占用与调度原因'}>
      <span className="boardMeter" aria-hidden="true">{Array.from({length:Math.min(8,Math.max(occupied,concurrency?.target??0))},(_,i)=>
        <i key={i} data-active={i<active} data-held={i>=active&&i<occupied}/>)}</span>
      占用 {running===undefined?'–':occupied} / 目标 {concurrency?.target??'–'}{held>0&&' · '+held+' 待核实'}
    </button>
    {concurrency&&<form id="workbench-capacity" popover="auto" className="capacitySettings" key={concurrency.limit}
      onSubmit={async event=>{
        event.preventDefault()
        const form=event.currentTarget
        const limit=Number(new FormData(form).get('limit'))
        if(!perform||saving||!concurrencyLimit.safeParse(limit).success)return
        setSaving(true)
        try {
          if(await perform({kind:'concurrency',expected:concurrency.limit,limit})&&form.matches(':popover-open'))form.hidePopover()
        }finally {setSaving(false)}
      }}>
      <strong>全部项目 · 自适应并发</strong>
      <p>运行中 {active} · 待核实 {held} · 当前目标 {concurrency.target}</p>
      <p>{[...new Set([concurrency.engine,concurrency.reason,concurrency.quota])].join(' · ')}</p>
      {perform?<><label>全局并发上限 <input name="limit" type="number" required min={concurrencyLimit.minValue!} max={concurrencyLimit.maxValue!}
        defaultValue={concurrency.limit}/></label>
      <p>调低后等待在途回合结束再补位。</p>
      <button className="btn primary" disabled={saving}>保存上限</button></>:
        <p>全局上限 {concurrency.limit} · 请在主会话设置</p>}
    </form>}
    <button className="boardIcon" aria-label={motionLabel} title={motionLabel} onClick={toggleMotion}>{reduced?<Play/>:<Pause/>}</button>
    {toggleTheme&&<button className="boardIcon" aria-label={themeLabel} title={themeLabel} onClick={toggleTheme}>
      {theme==='light'?<Moon/>:<Sun/>}</button>}
  </div>
}

/** 只为 task（AgentTask，正在执行或已归档）刷新有计量的用时。返回时长元素或 null，切换任务及卸载时停止计时。 */
function TaskTime({task}:{task:AgentTask}) {
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    if(task.closed||!task.runningSince)return
    const timer=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[task.closed,task.runningSince])
  const elapsed=taskElapsed(task,now)
  return elapsed?<div id={'elapsed-'+task.id} className="boardElapsed row"><Clock3/>{elapsed}</div>:null
}

/** 用 entry（BoardTask，任务与真实执行阶段）、label（string，已消歧项目名）、open（任务回调）渲染可键盘打开的卡片。 */
function TaskCard({entry,label,open}:{entry:BoardTask;label:string;open:Props['open']}) {
  const {task,column,member,engine,working,phase,status}=entry
  const archived=column==='已完成'
  const context=archived?[status,phase]:[
    task.proposal?phase||'待确认方案':status,task.proposal?'':phase,task.priority?'加急':'',task.pending?'待执行 '+task.pending+' 条':''
  ]
  const description=[task.deliveryStage,...context].filter(Boolean).join(' · ')
  const title=task.displayTitle??task.title
  const timed=(working||archived)&&(task.elapsedMs!==undefined||!!task.runningSince)
  return <button className="jobLink boardCard" data-task={task.id} data-column={column} data-status={status} data-working={working}
    aria-label={[label,title,description,member].filter(Boolean).join(' · ')} aria-describedby={timed?'elapsed-'+task.id:undefined} onClick={()=>open(task)}>
    <div className="boardMeta row">
      <i className="repoDot" style={{background:projectTone(task.project)}}/><span title={label}>{label}</span><small>{task.rounds} 轮</small>
      <div className="boardDiff row">
        {task.added!==undefined&&<b>+{task.added}</b>}{task.removed!==undefined&&<em>−{task.removed}</em>}
      </div>
    </div>
    <strong title={task.title}>{title}</strong>
    <div className="boardFacts"><div className="boardPhase">{description}</div>
      {timed&&<TaskTime key={task.runningSince} task={task}/>}
    </div>
    <div className="boardOwner row" title={[member,engine].filter(Boolean).join(' · ')}>
      <RoleAvatar role={member} size={working?32:26} working={working}/><span>{member}</span><small>{engine}</small>
    </div>
  </button>
}

/** 依据 rows（BoardTask[]）中宿主状态的真实变化播放短动效。返回滚动区 ref，首次加载和切换筛选时不庆祝。 */
function useStageChanges(rows:BoardTask[]) {
  const area=useRef<HTMLDivElement>(null)
  const previous=useRef(new Map<string,string>())
  useLayoutEffect(()=>{
    const before=previous.current
    previous.current=new Map(rows.map(({task})=>[task.id,task.status]))
    if(!area.current?.parentElement?.querySelector('.boardTools[data-reduced=false]')||matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const changed=rows.filter(({task})=>before.has(task.id)&&before.get(task.id)!==task.status)
    if(!changed.length)return
    for(const {task} of changed) {
      const card=area.current?.querySelector<HTMLElement>('[data-task="'+CSS.escape(task.id)+'"]')
      card?.classList.add('changedStage')
    }
  },[rows])
  return area
}

type QueueRow=BoardTask|RequestRow

/** 在「待我确认」列表内为 entry（待审批请求或待决策任务）提供就地一键处理，无需反复跳回主会话。 */
function PendingRow({entry,job,name,open,locate,perform}:{entry:QueueRow;job?:Job;name:(id:string)=>string;open:Props['open'];locate:Props['locate'];perform?:Props['perform']}) {
  const [busy,setBusy]=useState(false)
  const [reply,setReply]=useState('')
  const request='approval' in entry
  const record=request?entry.job:entry.task
  const column=request?'待确认':entry.column
  const Icon=columns[column]
  const status=request?(entry.approval.input?'待答复':'待审批'):entry.status
  /** 串行提交 command（AgentCommand），防止重复点击触发多次授权或状态变更。 */
  async function run(command:AgentCommand) {
    if(!perform||busy)return
    setBusy(true)
    try {await perform(command)}finally {setBusy(false)}
  }
  const proposal=job?.proposal?.status==='pending'&&job.state==='attention'?job.proposal:undefined
  const delivery=proposal?.delivery
  const deliveryActions=delivery?[delivery.commit&&job?.authorization?.commit&&'提交',delivery.push&&job?.authorization?.push&&'推送']
    .filter(Boolean).join('并'):''
  const stopped=!!job&&deliveryStopped(job)&&!!job.replayable&&job.deliveryIssue?.kind!=='revoked'&&!job.deliveryUnclear&&
    !!(job.confirmedPlan?.delivery?.commit&&job.authorization?.commit||job.confirmedPlan?.delivery?.push&&job.authorization?.push)
  const canFinish=!request&&entry.task.status==='待验收'&&!entry.task.closed&&!entry.task.active&&!entry.task.pending&&!entry.task.consultation
  return <div className="pendingCard" data-column={column}>
    <button className="queueLine row" onClick={()=>request?locate(entry.job,entry.approval):open(entry.task)}>
      <span className="row"><Icon/>{status}</span><small>{name(record.project)}</small>
      <b>{request?entry.approval.title:entry.task.displayTitle??entry.task.title}</b>
      <small>{request?entry.job.question:[entry.phase,entry.engine].filter(Boolean).join(' · ')}</small>
      <ChevronRight/>
    </button>
    {perform&&request&&(()=>{
      const parsed=summarizeApproval(entry.approval,entry.job.cwd)
      const hasAlways=entry.approval.options.some(option=>option.includes('始终'))
      return <div className="pendingBody">
        {parsed.summary&&<p className="pendingDetail">{parsed.summary}</p>}
        {parsed.files&&<ul className="permissionFiles" aria-label="涉及修改的文件">
          {parsed.files.slice(0,5).map(file=><li key={file} title={file}>{file}</li>)}
          {parsed.files.length>5&&<li className="moreFiles">等共 {parsed.files.length} 个文件</li>}
        </ul>}
        {parsed.extra&&<details className="permissionDiff">
          <summary>{parsed.files?'查看具体代码改动':'查看详细说明'}</summary>
          <pre>{parsed.extra}</pre>
        </details>}
        <div className="row pendingActions">
          {entry.approval.options.map(option=>{
            const primary=hasAlways?option.includes('始终'):(option.includes('允许')||option==='继续')
            return <button key={option} className={'btn'+(primary?' primary':'')} disabled={busy}
              onClick={()=>void run({kind:'answer',job:entry.job.id,approval:entry.approval.id,value:option})}>{option}</button>
          })}
        </div>
        {entry.approval.input&&<form className="row pendingInput" onSubmit={event=>{
          event.preventDefault()
          if(reply.trim())void run({kind:'answer',job:entry.job.id,approval:entry.approval.id,value:reply})
        }}>
          <input className="flex" value={reply} aria-label="快捷答复" placeholder="输入答复内容后回车…" onChange={e=>setReply(e.target.value)}/>
          <button className="btn primary" disabled={busy||!reply.trim()}>答复</button>
        </form>}
      </div>
    })()}
    {perform&&!request&&proposal&&job?.taskId&&<div className="pendingBody">
      <p className="pendingDetail">{delivery
        ?`分支 ${delivery.branch??'当前分支'} · ${deliveryActions||'授权已撤销'} · ${proposal.body?.scope??job.name}`
        :`目标：${proposal.body?.goal??''}${proposal.body?.scope?' · 范围：'+proposal.body.scope:''}`}</p>
      {!delivery&&<div className="pendingDetail"><ProposalCriteria proposal={proposal}/></div>}
      <div className="row pendingActions">
        <button className="btn primary" disabled={busy||(!!delivery&&!deliveryActions)}
          onClick={()=>void run({kind:'proposal',action:'confirm',project:job.project,taskId:job.taskId!,job:job.id,version:proposal.version})}>
          {delivery?'确认交付':'确认执行'}</button>
        <button className="btn" disabled={busy} onClick={()=>open(entry.task)}>查看详情 / 修订</button>
        <button className="link" disabled={busy}
          onClick={()=>void run({kind:'proposal',action:'cancel',project:job.project,taskId:job.taskId!,job:job.id,version:proposal.version})}>
          {delivery?'取消交付':'取消方案'}</button>
      </div>
    </div>}
    {perform&&!request&&!proposal&&stopped&&job&&<div className="pendingBody">
      {job.deliveryIssue?.reason&&<p className="pendingDetail">{job.deliveryIssue.reason}</p>}
      <div className="row pendingActions">
        <button className="btn primary" disabled={busy} onClick={()=>void run({kind:'control',job:job.id,action:'retry'})}>重新检查并继续提交</button>
        <button className="btn" disabled={busy} onClick={()=>open(entry.task)}>打开原任务</button>
      </div>
    </div>}
    {perform&&canFinish&&<div className="pendingBody">
      <div className="row pendingActions">
        {!entry.task.edition&&<button className="btn primary" disabled={busy} onClick={()=>void run({kind:'finish',project:entry.task.project,taskId:entry.task.id,latest:entry.task.latest,closed:true})}>
          <Check size={14}/>标记完成</button>}
        <button className="btn" disabled={busy} onClick={()=>open(entry.task)}>查看验收详情</button>
      </div>
    </div>}
  </div>
}

/** 接收 entries（任务与待答复行）、name（按编号显示项目名）、open（打开任务）和 locate（定位回合与表单）回调。返回成员分组队列。 */
function MemberQueue({entries,jobs,inline,name,open,locate,perform}:{entries:QueueRow[];jobs:Job[];inline:boolean;name:(id:string)=>string;open:Props['open'];locate:Props['locate'];perform?:Props['perform']}) {
  const byId=new Map(jobs.map(job=>[job.id,job]))
  const groups=new Map<string,QueueRow[]>()
  for(const entry of entries) {
    const group=groups.get(entry.member)??[]
    group.push(entry)
    groups.set(entry.member,group)
  }
  return <div className="memberQueue">{[...groups].map(([member,group])=><section key={member}>
    <h3 className="row"><RoleAvatar role={member} working={group.some(row=>'working' in row&&row.working)}/>{member}<small>{group.length}</small></h3>
    {group.map(entry=>{
      const request='approval' in entry
      const key=request?entry.job.id+':'+entry.approval.id:entry.task.id
      if(inline)return <PendingRow key={key} entry={entry} job={request?entry.job:byId.get(entry.task.active??entry.task.latest)}
        name={name} open={open} locate={locate} perform={perform}/>
      const record=request?entry.job:entry.task
      const column=request?'待确认':entry.column
      const Icon=columns[column]
      const status=request?(entry.approval.input?'待答复':'待审批'):entry.status
      return <button className="queueLine row" key={key} data-column={column}
        onClick={()=>request?locate(entry.job,entry.approval):open(entry.task)}>
        <span className="row"><Icon/>{status}</span><small>{name(record.project)}</small>
        <b>{request?entry.approval.title:entry.task.displayTitle??entry.task.title}</b>
        <small>{request?entry.job.question:[entry.phase,entry.engine].filter(Boolean).join(' · ')}</small>
        <ChevronRight/>
      </button>
    })}
  </section>)}</div>
}

/** 渲染 props（Props）中的任务、可见回合与目录索引。筛选项目由主会话控制，搜索和状态只改变本视图。
 * 顶部 notice 和底部 children（可选 ReactNode）供父级展示错误和主会话输入。返回工作台主区域。 */
export function TaskBoard(props:Props) {
  const {view,tasks,jobs,names,project='',onProject,open,onChat,locate,create,showNav}=props
  const [search,setSearch]=useState('')
  const [status,setStatus]=useState('')
  const [pendingTab,setPendingTab]=useState<'all'|'action'|'review'>('all')
  const [batching,setBatching]=useState(false)
  const [list,setList]=useState(false)
  const searchInput=useRef<HTMLInputElement>(null)
  useEffect(()=>{
    /** 在看板/队列/待确认页按 / 快速聚焦搜索框，避免打断表单或弹窗输入。 */
    function onKey(event:KeyboardEvent) {
      if(event.key!=='/'||event.metaKey||event.ctrlKey||event.altKey||event.isComposing)return
      const tag=(document.activeElement as HTMLElement|null)?.tagName
      if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT'||document.querySelector('dialog[open]'))return
      event.preventDefault()
      searchInput.current?.focus()
    }
    window.addEventListener('keydown',onKey)
    return ()=>window.removeEventListener('keydown',onKey)
  },[])
  const {rows,requests,decisions}=boardTasks(tasks,jobs)
  const keyword=search.trim().toLowerCase()
  /** 根据 id（string，宿主项目编号）返回本机项目名，同名时附目录。 */
  function name(id:string) {
    const choice=names.get(id)
    return choice?projectLabel(choice):'未关联项目'
  }
  const allStatuses=[...new Set(tasks.map(task=>task.status))]
  const selected=view!=='pending'&&allStatuses.includes(status)?status:''
  const visible=(view==='pending'?decisions:rows).filter(({task,member,engine,status,phase})=>
    (!project||project===task.project)&&(!selected||task.status===selected)&&
    (!keyword||[name(task.project),task.id,task.title,task.displayTitle,task.deliveryStage,status,phase,member,engine].join(' ').toLowerCase().includes(keyword)))
  const waiting=requests.filter(({job,member,approval})=>(!project||job.project===project)&&
    (!keyword||[name(job.project),job.question,member,approval.title].join(' ').toLowerCase().includes(keyword)))
  const reviewable=view==='pending'?visible.filter(entry=>entry.task.status==='待验收'&&!entry.task.closed&&!entry.task.active&&!entry.task.pending&&!entry.task.consultation):[]
  const actionDecisions=view==='pending'?visible.filter(entry=>!reviewable.includes(entry)):visible
  const actionCount=waiting.length+actionDecisions.length
  const reviewCount=reviewable.length
  const archivable=reviewable.filter(entry=>!entry.task.edition)
  const entries=view==='pending'
    ?(pendingTab==='action'?[...waiting,...actionDecisions]:pendingTab==='review'?reviewable:[...waiting,...visible])
    :visible
  const area=useStageChanges(visible)
  const empty=keyword||selected?'没有匹配的任务':view==='pending'?(pendingTab==='action'?'暂无审批或方案待确认':pendingTab==='review'?'暂无待验收任务':'暂无待确认事项'):'暂无任务'
  /** 批量归档当前筛选下的全部可验收任务。 */
  async function finishAllReviewable() {
    if(!props.perform||batching||!archivable.length)return
    setBatching(true)
    try {
      for(const entry of archivable) {
        await props.perform({kind:'finish',project:entry.task.project,taskId:entry.task.id,latest:entry.task.latest,closed:true})
      }
    } finally {setBatching(false)}
  }
  return <main className="chat col agentCenter boardDesk">
    <header className="boardTop row">
      <button className="boardIcon navOpener" aria-label="侧栏" onClick={showNav}><Menu/></button>
      <button className="boardIcon" title="返回主会话" aria-label="返回主会话" onClick={onChat}><ArrowLeft/></button>
      <h2>{views[view]}</h2>
      <label className="boardSearch row"><Search/><input ref={searchInput} aria-label="搜索任务" placeholder="搜索任务或成员（按 / 聚焦）" type="search" value={search}
        onChange={event=>setSearch(event.target.value)}/></label>
      <BoardTools concurrency={props.concurrency} perform={props.perform} running={props.running} held={props.held} theme={props.theme} toggleTheme={props.toggleTheme} tools={props.tools} onEngines={props.onEngines}/>
      <button className="btn primary boardCreate" aria-label="新建任务" onClick={create}><Plus/><span>新建任务</span></button>
    </header>
    {props.notice}
    <div className="boardFilters row">
      <select aria-label="筛选项目" value={project} onChange={event=>onProject(event.target.value)}>
        <option value="">所有项目</option>{[...names].map(([id,choice])=><option value={id} key={id}
          aria-label={choice.duplicate?projectLabel(choice):undefined}>{projectLabel(choice)}</option>)}
      </select>
      {view!=='pending'&&<select aria-label="筛选状态" value={selected} onChange={event=>setStatus(event.target.value)}>
        <option value="">所有状态</option>{allStatuses.map(item=><option key={item}>{item}</option>)}
      </select>}
      {view==='pending'&&<div className="pendingFilterTabs row" role="group" aria-label="待办分类">
        <button type="button" className="pendingTab" aria-pressed={pendingTab==='all'} onClick={()=>setPendingTab('all')}>全部 {actionCount+reviewCount}</button>
        <button type="button" className="pendingTab" aria-pressed={pendingTab==='action'} onClick={()=>setPendingTab('action')}>审批与方案 {actionCount}</button>
        <button type="button" className="pendingTab" aria-pressed={pendingTab==='review'} onClick={()=>setPendingTab('review')}>待验收 {reviewCount}</button>
      </div>}
      <small aria-live="polite">{entries.length} 项</small>
      {view==='pending'&&props.perform&&archivable.length>=2&&pendingTab!=='action'&&<button type="button" className="btn batchFinishBtn row" disabled={batching}
        onClick={()=>void finishAllReviewable()}><CheckCheck size={14}/>{batching?'正在处理…':`全部标记完成 (${archivable.length})`}</button>}
      {view==='board'&&<div className="row boardMode">
        <button aria-label="看板" title="看板" aria-pressed={!list} className="boardIcon" onClick={()=>setList(false)}><Columns3/></button>
        <button aria-label="列表" title="列表" aria-pressed={list} className="boardIcon" onClick={()=>setList(true)}><List/></button>
      </div>}
    </div>
    <div ref={area} className="taskExplorer" role="region" aria-label="项目任务" tabIndex={0}
      onAnimationEnd={event=>{if(event.target instanceof HTMLElement)event.target.classList.remove('changedStage')}}>
      {view!=='board'?<MemberQueue entries={entries} jobs={jobs} inline={view==='pending'} name={name} open={open} locate={locate} perform={props.perform}/>:
        list?<div className="boardList">{visible.map(entry=><TaskCard entry={entry} key={entry.task.id} label={name(entry.task.project)} open={open}/>)}</div>:
        <div className="boardColumns">{(Object.keys(columns) as Column[]).map(column=>{
          const cards=visible.filter(entry=>entry.column===column)
          const Icon=columns[column]
          return <section data-column={column} key={column} aria-label={column}>
            <h3 className="row"><Icon/>{column}<small>{cards.length}</small>
              {column==='待执行'&&<button className="boardIcon" title="创建任务" aria-label="创建任务" onClick={create}><Plus/></button>}
            </h3>
            {cards.map(entry=><TaskCard key={entry.task.id} entry={entry} label={name(entry.task.project)} open={open}/>)}
            {!cards.length&&<p className="boardEmpty">{empty}</p>}
          </section>
        })}</div>}
      {!entries.length&&(view!=='board'||list)&&<p className="boardEmpty">{empty}</p>}
    </div>
    {props.children}
  </main>
}

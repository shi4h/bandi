import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {ArrowDownUp,Check,Copy,ExternalLink,History,Menu,RefreshCw,Search,X} from 'lucide-react'
import {RoleAvatar} from './RoleAvatar'
import {actorLabel,agentRoles,historyText,type CallTrace,verificationStepPrefix,type Job,type AgentTask} from '../shared/agent'
import type {Workspace} from './DecisionPanel'
import {projectChoices,projectLabel} from './CommandPalette'
import {MessageBody} from './MessageBody'
import './botHistory.css'

export type HistoryTarget={project?:string;taskId?:string;job?:Job}
type Props={workspace:Workspace;target:HistoryTarget;close:()=>void;openTask?:(task:AgentTask)=>void;showNav?:()=>void}
type StatusFilter='all'|'failed'|'running'|'ended'
type Reply={botId?:string;role?:string;author:string;model:string;body:string;created?:number;legacy?:boolean}
type Round={job:Job;replies:Reply[]}
type Group={key:string;name:string;title:string;task?:AgentTask;status:string;rounds:Round[]}
const states={queued:'排队中',paused:'已暂停',cancelled:'已取消',running:'执行中',ended:'已结束',
  failed:'失败',attention:'待处理',stopped:'已停止',interrupted:'待核实'}

/** 复制 text（string）到剪贴板，提供短暂状态提示。 */
function CopyButton({text,label='复制'}:{text:string;label?:string}) {
  const [copied,setCopied]=useState(false)
  if(!text.trim())return null
  return <button type="button" className="historyCopy row" aria-label={label} title={label} onClick={()=>{
    void navigator.clipboard?.writeText(text).then(()=>{
      setCopied(true)
      setTimeout(()=>setCopied(false),1500)
    }).catch(()=>{})
  }}>{copied?<><Check size={13}/>已复制</>:<><Copy size={13}/>{label}</>}</button>
}

/** 将超长 prompt 拆分为主指令与附带上下文，避免上万字系统背景淹没交接核心。 */
function splitPrompt(raw:string):{core:string;context:string} {
  const text=historyText(raw)
  if(text.length<=900)return {core:text,context:''}
  const marker=text.search(/\n(?:项目灵魂|项目记忆|任务上下文|历史记录|参考项目)[：:\n]/)
  if(marker>80&&marker<text.length-120)return {core:text.slice(0,marker).trim(),context:text.slice(marker).trim()}
  return {core:text.slice(0,600).trim()+'…',context:text}
}

/** 从 job（已获准查看的回合）返回按执行顺序排列的回复。旧版正文标题只作阅读提示，不能当作宿主验证结论。 */
export function repliesOf(job:Job):Reply[] {
  const sections=job.replies
  if(sections?.length&&sections.every(({start,end},index)=>Number.isInteger(start)&&Number.isInteger(end)&&
    start>=(sections[index-1]?.end??0)&&end>=start&&end<=job.output.length)) {
    return sections.map(({actor,role,engine,model,created,start,end})=>({role,botId:actor?.botId,author:actor?actorLabel(actor)+' · '+role:role,model:[engine,model].filter(Boolean).join(' · '),
      created,body:job.output.slice(start,end)}))
  }
  const base={role:job.role,botId:job.actor?.botId,author:job.actor?actorLabel(job.actor)+' · '+job.role:job.role,model:[job.engine,job.model].filter(Boolean).join(' · '),body:job.output}
  if(sections?.length)return [base]
  const chunks=job.output.split(/\n\n---\n\n(?=\*\*)/)
  const replies:Reply[]=[{...base,body:chunks[0]}]
  for(const chunk of chunks.slice(1)) {
    const match=/^\*\*([^\n]+?) · ([^\n]+?)\*\*\n\n/.exec(chunk)
    if(match&&Object.values<string>(agentRoles).includes(match[1])) {
      replies.push({author:match[1],model:match[2],body:chunk.slice(match[0].length),legacy:true})
    }else replies[replies.length-1].body+='\n\n---\n\n'+chunk
  }
  return replies
}

/** 将 jobs（按时间升序的本机回合）按项目和任务分组，tasks 提供稳定标题，names 用于区分同名项目。 */
function groupHistory(jobs:Job[],tasks:AgentTask[],names:ReturnType<typeof projectChoices>) {
  const groups=new Map<string,Group>()
  const titles=new Map(tasks.map(task=>[task.id,task]))
  for(const task of tasks)if(task.relatedTaskId)titles.set(task.relatedTaskId,task)
  for(const job of jobs) {
    const task=job.taskId?titles.get(job.taskId):undefined
    const key=JSON.stringify([job.project,task?.id??job.taskId,job.taskId?null:job.id])
    const project=names.get(job.project)
    const name=job.manager?'主会话':project?projectLabel(project):job.name
    const title=task?.project===job.project?task.displayTitle??task.title:job.question.split('\n')[0].slice(0,120)||'独立回合'
    const status=task?.status??states[job.state]
    const group=groups.get(key)??{key,name:historyText(name),title:historyText(title),task:task?.project===job.project?task:undefined,status,rounds:[] as Round[]}
    // 偏移以宿主保存的原文为准，先切分再遮盖，避免前一条回复缩短导致后续成员错位。
    const replies=repliesOf(job).map(reply=>({...reply,body:historyText(reply.body),model:historyText(reply.model)}))
    const safe={...job,question:historyText(job.question),output:historyText(job.output),error:job.error&&historyText(job.error),
      steps:job.steps.map(step=>({...step,title:historyText(step.title),detail:step.detail&&historyText(step.detail)}))}
    group.rounds.push({job:safe,replies})
    group.status=task?.status??states[job.state]
    groups.set(key,group)
  }
  return Array.from(groups.values()).sort((a,b)=>b.rounds.at(-1)!.job.created-a.rounds.at(-1)!.job.created)
}

/** 按需读取 workspace（当前工作台）内 job（可见回合）的调用档案，author（成员编号或旧署名）为空时显示全部，返回只读详情。 */
function CallDetails({workspace,job,author}:{workspace:Workspace;job:Job;author:string}) {
  const [traces,show]=useState<CallTrace[]>()
  const [error,notify]=useState('')
  const [loading,setLoading]=useState(false)
  /** 只读获取当前回合的宿主记录，返回 Promise<void>。刷新可补齐执行中的回执。 */
  async function read() {
    setLoading(true)
    try {
      const result=await workspace.agent({kind:'trace',job:job.id})
      show(result.traces)
      notify(result.error??'')
    } catch {notify('无法读取调用记录，请刷新。')}
    finally {setLoading(false)}
  }
  if(!job.hasTrace)return job.proposal?.delivery?null:<small className="historyMuted">此回合没有单独保存调用提示词。</small>
  return <details className="historyDetails" onToggle={event=>{if(event.currentTarget.open&&!traces&&!loading)void read()}}>
    <summary>调用流程与交接提示词</summary>
    {loading&&<small>读取中…</small>}{error&&<p className="warm">{error}</p>}
    {traces?.map((trace,i)=>{
      if(author&&(trace.actor?.botId??trace.role)!==author)return null
      const previous=traces[i-1]
      const steps=job.steps.filter(step=>step.id.startsWith(trace.id))
      const prompt=splitPrompt(trace.prompt)
      const reply=historyText(trace.reply||'暂无回复')
      return <details key={trace.id} className="historyStep">
        <summary>{previous&&previous.role!==trace.role?previous.role+' → ':''}{trace.actor&&actorLabel(trace.actor)+' · '}{trace.stage} · {trace.engine} {trace.model} · {trace.stopped?'已核停':trace.failed?'异常':trace.finished?'结束':'未收到回执'}</summary>
        <small>{new Date(trace.created).toLocaleString()} · {trace.permission}{trace.tokens?' · '+trace.tokens.toLocaleString()+' tokens':''}{trace.truncated?' · 内容已截断':''}</small>
        {!!trace.dependencies?.length&&<p>依赖完成通知　{trace.dependencies.map(source=>
          <span key={source.from} title={source.version+' · 开发尝试 '+source.attempt}>{source.label} · {source.version.slice(0,12)}　</span>)}</p>}
        <div className="spread historySubHead"><p>OnCue 发送的提示词</p><CopyButton text={historyText(trace.prompt)} label="复制提示词"/></div>
        <pre>{prompt.core}</pre>
        {prompt.context&&<details><summary>展开完整附带上下文</summary><pre>{prompt.context}</pre></details>}
        {!!steps.length&&<details><summary>本阶段操作 · {steps.length}</summary>{steps.map(step=><div key={step.id}>
          <p>{step.title}</p>{step.detail&&<pre>{step.detail}</pre>}</div>)}</details>}
        <div className="spread historySubHead"><p>客户端公开回复</p><CopyButton text={reply} label="复制回复"/></div>
        <pre>{reply}</pre>
      </details>
    })}
    {!loading&&<button className="link" onClick={()=>void read()}>刷新调用记录</button>}
  </details>
}

/** 在 workspace（当前工作台）呈现 round（回合和成员回复）在 author（成员编号或旧署名，空串为全部）下的只读对话及原始记录。 */
function HistoryRound({round,index,author,workspace}:{round:Round;index:number;author:string;workspace:Workspace}) {
  const {job,replies}=round
  const visible=replies.filter(reply=>!author||(reply.botId??reply.author)===author)
  if(!visible.length)return null
  const source=job.source==='assignment'?'总管派发':job.scheduled?'定时任务':job.source==='user'?'我':'回合输入'
  return <article id={'history-round-'+job.id} className="historyRoundCard">
    <div className="spread historyRoundTop">
      <div className="row"><span className="roundTag">第 {index+1} 轮</span><b>{source}</b></div>
      <small>{new Date(job.created).toLocaleString()} · <span className={'pill '+job.state}>{states[job.state]}</span>
        {job.tokens>0?' · '+job.tokens.toLocaleString()+' tokens':''}</small>
    </div>
    <p className="historyQuestion">{job.question}</p>
    <div className="historyTimeline">
      {visible.map((reply,idx)=><section key={idx} className="timelineNode">
        <div className="spread replyAuthor">
          <div className="row"><RoleAvatar role={reply.role??reply.author} size={26}/><b>{reply.author}</b><small>{reply.model}</small>
            {reply.created&&<small>{new Date(reply.created).toLocaleTimeString()}</small>}</div>
          <CopyButton text={reply.body} label="复制"/>
        </div>
        {reply.legacy&&<small className="historyMuted">旧版正文分段 · 该阶段输入未单独保存</small>}
        {reply.body?<MessageBody text={reply.body}/>:<p className="mute">本阶段暂无回复正文。</p>}
      </section>)}
    </div>
    {job.error&&<p className="warm">{job.error}</p>}
    <div className="historyMetaFold">
      <CallDetails job={job} author={author} workspace={workspace}/>
      {!!job.steps.length&&<details className="historyDetails"><summary>本轮操作与验证 · {job.steps.length}</summary>
        {job.steps.map(step=><div className="historyStep" key={step.id}><small>{step.id.startsWith(verificationStepPrefix)?'验证记录':
          step.source==='approval'?'操作审批':step.source==='answer'?'业务答复':step.source==='tool'?'工具调用':'操作记录'}</small>
          <p>{step.title}</p>{step.detail&&<pre>{step.detail}</pre>}</div>)}
      </details>}
      {job.output&&<details className="historyDetails"><summary>完整回合输出</summary><pre>{job.output}</pre></details>}
    </div>
  </article>
}

/** 在 workspace（当前视图）内查看 target（全部、任务或独立回合），close 为关闭回调。独立分页，关闭时丢弃在途结果。 */
export function BotHistory({workspace,target,close,openTask,showNav}:Props) {
  const dialog=useRef<HTMLDialogElement>(null)
  const roundsRef=useRef<HTMLDivElement>(null)
  const current=useRef(workspace)
  current.current=workspace
  const [jobs,setJobs]=useState<Job[]>([])
  const [tasks,setTasks]=useState<AgentTask[]>([])
  const [older,setOlder]=useState<number>()
  const [request,load]=useState<{before?:number}>({})
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [query,search]=useState('')
  const [debouncedQuery,setDebouncedQuery]=useState('')
  const [statusFilter,setStatusFilter]=useState<StatusFilter>('all')
  const [newestFirst,setNewestFirst]=useState(false)
  const [chosen,choose]=useState('')
  const [member,filter]=useState('')
  const data=workspace.data!
  const embedded=!target.job
  const [project,setProject]=useState(target.project??'')
  const names=useMemo(()=>projectChoices(data.chats.filter(chat=>chat.project)),[data.chats])
  const groups=useMemo(()=>groupHistory(jobs,tasks,projectChoices(data.chats)),[jobs,tasks,data.chats])
  const term=query.trim().toLowerCase()
  const matches=groups.filter(group=>{
    if(project&&group.rounds[0].job.project!==project)return false
    if(statusFilter==='failed'&&!group.rounds.some(({job})=>['failed','attention','interrupted','stopped','cancelled'].includes(job.state)))return false
    if(statusFilter==='running'&&!group.rounds.some(({job})=>job.state==='running'||job.state==='queued'||job.state==='paused'||job.approvals.length>0))return false
    if(statusFilter==='ended'&&!group.rounds.some(({job})=>job.state==='ended'))return false
    if(!term)return true
    return [group.title,group.name].some(text=>text.toLowerCase().includes(term))||
      group.rounds.some(({job,replies})=>[job.question,job.output,job.error,job.actor?.botId,...replies.flatMap(reply=>[reply.author,reply.botId,reply.model])]
        .some(value=>value?.toLowerCase().includes(term)))
  })
  const active=matches.find(group=>group.key===chosen)??matches[0]
  const members=new Map(active?.rounds.flatMap(round=>round.replies.map(reply=>[reply.botId??reply.author,reply.author] as const)))
  const author=members.has(member)?member:''
  const orderedRounds=useMemo(()=>{
    if(!active)return []
    const indexed=active.rounds.map((round,index)=>({round,index}))
    return newestFirst?indexed.reverse():indexed
  },[active,newestFirst])

  useEffect(()=>{
    const timer=setTimeout(()=>setDebouncedQuery(query.trim()),220)
    return ()=>clearTimeout(timer)
  },[query])

  useLayoutEffect(()=>{
    const node=dialog.current!
    if(embedded)node.show()
    else node.showModal()
    return ()=>node.close()
  },[embedded])
  useEffect(()=>{
    if(!embedded)return
    /** 处理 event（键盘事件），非模态记录页允许侧栏导航，优先关闭其他弹窗和菜单。 */
    function escape(event:KeyboardEvent) {
      if(event.key==='Escape'&&!event.isComposing&&!event.defaultPrevented&&!document.querySelector('dialog:modal,:popover-open,.sourceList.open'))close()
    }
    window.addEventListener('keydown',escape)
    return ()=>window.removeEventListener('keydown',escape)
  },[embedded,close])
  useEffect(()=>{
    let live=true
    setLoading(true)
    setError('')
    const {before}=request
    // 独立回合可能位于已翻过的旧页，只允许回看当前视图已经取得的这条记录。
    const single=target.taskId?undefined:target.job
    void current.current.agent({
      kind:'list',
      history:true,
      project:single?.manager?undefined:(project||target.project)||undefined,
      taskId:target.taskId,
      before,
      query:embedded&&debouncedQuery?debouncedQuery:undefined,
      status:embedded&&statusFilter!=='all'?statusFilter:undefined
    }).then(({view,error})=>{
      if(!live)return
      setLoading(false)
      if(!view){setError(error||'无法读取对话记录。');return}
      const related=view.tasks?.find(row=>row.id===target.taskId)?.relatedTaskId
      const page=view.jobs.filter(job=>(!data.project||job.project===data.chatId)&&
        (!target.project||target.project===job.project)&&(!target.taskId||target.taskId===job.taskId||!!related&&job.taskId===related)&&(!single||single.id===job.id))
      if(!before)setTasks(view.tasks??[])
      if(single&&!page.length&&single.project===target.project&&(!data.project||single.project===data.chatId))page.push(single)
      setJobs(previous=>{
        const unique=new Map<string,Job>()
        for(const job of before?[...page,...previous]:page)unique.set(job.id,job)
        return Array.from(unique.values()).sort((a,b)=>a.created-b.created)
      })
      setOlder(single?undefined:view.older)
    })
    return ()=>{live=false}
  },[request,target,project,debouncedQuery,statusFilter,embedded,data.chatId,!!data.project])
  return <dialog className={'botHistory'+(embedded?' embedded':'')} ref={dialog} aria-label="Bot 对话记录" onCancel={close}
    onKeyDown={event=>{
      // Chromium 的搜索框会先消费 Esc 清空关键词，工作台统一用它关闭当前弹窗。
      if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.preventDefault();close()}
    }}>
    <header className="row">
      {embedded&&showNav&&<button className="boardIcon navOpener" aria-label="侧栏" onClick={showNav}><Menu size={17}/></button>}
      <History size={19}/><h2>Bot 对话记录</h2>
      <small className="flex">{target.taskId?'当前任务':target.job?'独立回合':data.project?'当前项目':'全部项目'} · 本机只读</small>
      <button className="row" disabled={loading} onClick={()=>load({})}><RefreshCw size={14}/>刷新</button>
      <button className="center" aria-label="关闭对话记录" onClick={close}><X size={18}/></button></header>
    <div className="historyBody">
      <section className="historyIndex col">
        {embedded&&!data.project&&<div className="historyFilterRow row">
          <select aria-label="记录所属项目" className="flex" value={project} onChange={e=>{setProject(e.target.value);load({});filter('')}}>
            <option value="">全部项目</option>{Array.from(names,([id,name])=><option key={id} value={id}>{projectLabel(name)}</option>)}
          </select>
          <select aria-label="记录状态" value={statusFilter} onChange={e=>{setStatusFilter(e.target.value as StatusFilter);load({});filter('')}}>
            <option value="all">全部状态</option>
            <option value="failed">异常 / 待处理</option>
            <option value="ended">已结束</option>
            <option value="running">执行中</option>
          </select>
        </div>}
        <label className="row"><Search size={15}/><input type="search" aria-label="搜索对话记录" placeholder="搜索任务、成员、模型或内容"
          value={query} onChange={event=>{search(event.target.value);filter('')}}/></label>
        <div className="historyChoices">{matches.map(group=><button key={group.key} aria-pressed={active===group}
          onClick={()=>{choose(group.key);filter('')}}>
          <div className="row choiceMeta"><span className="statusDot" data-status={group.status} aria-hidden="true"/><small title={group.name}>{group.name}</small></div>
          <b>{group.title}</b>
          <small>{group.rounds.length} 个回合 · {group.status} · {new Date(group.rounds.at(-1)!.job.created).toLocaleDateString()}</small></button>)}</div>
        {older!==undefined&&<button className="link" disabled={loading} onClick={()=>load({before:older})}>加载更早对话</button>}
        {loading&&<p role="status">读取中…</p>}{error&&<p role="alert" className="warm">{error}</p>}
      </section>
      {active?<section className="historyDetail col">
        <div className="historyHeading">
          <div className="spread historyTitleRow">
            <div className="flex"><h3>{active.title}</h3><small>{active.name} · {active.rounds.length} 个回合 · {active.status}</small></div>
            <div className="row historyHeadingActions">
              {active.rounds.length>1&&<button type="button" className="btn row" onClick={()=>setNewestFirst(v=>!v)}>
                <ArrowDownUp size={13}/>{newestFirst?'最新在前':'按时间正序'}</button>}
              {openTask&&active.task&&<button type="button" className="btn primary row" onClick={()=>{close();openTask(active.task!)}}>
                <ExternalLink size={13}/>在主会话打开</button>}
            </div>
          </div>
          <div className="row memberTabs" role="group" aria-label="按成员查看">
            {['',...members.keys()].map(name=><button key={name} aria-pressed={author===name} onClick={()=>filter(name)}>{members.get(name)||'全部对话'}</button>)}
            {active.rounds.length>2&&<div className="roundJump row" aria-label="跳转轮次">
              {active.rounds.map((r,idx)=><button key={r.job.id} type="button" onClick={()=>{
                roundsRef.current?.querySelector('#history-round-'+CSS.escape(r.job.id))?.scrollIntoView({behavior:'smooth',block:'start'})
              }}>#{idx+1}</button>)}
            </div>}
          </div>
        </div>
        <div className="historyRounds" ref={roundsRef} key={JSON.stringify([active.key,author,newestFirst])}>
          {orderedRounds.map(({round,index})=><HistoryRound workspace={workspace} key={round.job.id} round={round} index={index} author={author}/>)}</div>
      </section>:<p className="historyEmpty">{loading?'正在读取工作台记录…':error?'读取失败，请刷新重试。':term?'没有匹配的记录，试试换个关键词或清除筛选。':'暂无对话记录。'}</p>}
    </div>
  </dialog>
}

import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {History,RefreshCw,Search,X} from 'lucide-react'
import {RoleAvatar} from './RoleAvatar'
import {agentRoles,historyText,type CallTrace,verificationStepPrefix,type Job,type AgentTask} from '../shared/agent'
import type {Workspace} from './DecisionPanel'
import {projectChoices,projectLabel} from './CommandPalette'
import {MessageBody} from './MessageBody'
import './botHistory.css'

export type HistoryTarget={project?:string;taskId?:string;job?:Job}
type Props={workspace:Workspace;target:HistoryTarget;close:()=>void}
type Reply={author:string;model:string;body:string;created?:number;legacy?:boolean}
type Round={job:Job;replies:Reply[]}
type Group={key:string;name:string;title:string;rounds:Round[]}
const states={queued:'排队中',paused:'已暂停',cancelled:'已取消',running:'执行中',ended:'已结束',
  failed:'失败',attention:'待处理',stopped:'已停止',interrupted:'待核实'}



/** 从 job（已获准查看的回合）返回按执行顺序排列的回复。旧版正文标题只作阅读提示，不能当作宿主验证结论。 */
function repliesOf(job:Job):Reply[] {
  const sections=job.replies
  if(sections?.length&&sections.every(({start,end},index)=>Number.isInteger(start)&&Number.isInteger(end)&&
    start>=(sections[index-1]?.end??0)&&end>=start&&end<=job.output.length)) {
    return sections.map(({role,engine,model,created,start,end})=>({author:role,model:[engine,model].filter(Boolean).join(' · '),
      created,body:job.output.slice(start,end)}))
  }
  const base={author:job.role,model:[job.engine,job.model].filter(Boolean).join(' · '),body:job.output}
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
    const group=groups.get(key)??{key,name:historyText(name),title:historyText(title),rounds:[] as Round[]}
    // 偏移以宿主保存的原文为准，先切分再遮盖，避免前一条回复缩短导致后续成员错位。
    const replies=repliesOf(job).map(reply=>({...reply,body:historyText(reply.body),model:historyText(reply.model)}))
    const safe={...job,question:historyText(job.question),output:historyText(job.output),error:job.error&&historyText(job.error),
      steps:job.steps.map(step=>({...step,title:historyText(step.title),detail:step.detail&&historyText(step.detail)}))}
    group.rounds.push({job:safe,replies})
    groups.set(key,group)
  }
  return Array.from(groups.values()).sort((a,b)=>b.rounds.at(-1)!.job.created-a.rounds.at(-1)!.job.created)
}

/** 按需读取 workspace（当前工作台）内 job（可见回合）的调用档案，author（成员名）为空时显示全部，返回只读详情。 */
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
  if(!job.hasTrace)return job.proposal?.delivery?null:<small>此回合没有单独保存调用提示词。</small>
  return <details onToggle={event=>{if(event.currentTarget.open&&!traces&&!loading)void read()}}>
    <summary>调用流程与交接提示词</summary>
    {loading&&<small>读取中…</small>}{error&&<p className="warm">{error}</p>}
    {traces?.map((trace,i)=>{
      if(author&&trace.role!==author)return null
      const previous=traces[i-1]
      const steps=job.steps.filter(step=>step.id.startsWith(trace.id))
      return <details key={trace.id} className="historyStep">
        <summary>{previous&&previous.role!==trace.role?previous.role+' → ':''}{trace.stage} · {trace.engine} {trace.model} · {trace.failed?'异常':trace.finished?'结束':'未收到回执'}</summary>
        <small>{new Date(trace.created).toLocaleString()} · {trace.permission}{trace.tokens?' · '+trace.tokens.toLocaleString()+' tokens':''}{trace.truncated?' · 内容已截断':''}</small>
        <p>OnCue 发送的提示词</p><pre>{historyText(trace.prompt)}</pre>
        {!!steps.length&&<details><summary>本阶段操作 · {steps.length}</summary>{steps.map(step=><div key={step.id}>
          <p>{step.title}</p>{step.detail&&<pre>{step.detail}</pre>}</div>)}</details>}
        <p>客户端公开回复</p><pre>{historyText(trace.reply||'暂无回复')}</pre>
      </details>
    })}
    {!loading&&<button className="link" onClick={()=>void read()}>刷新调用记录</button>}
  </details>
}

/** 在 workspace（当前工作台）呈现 round（回合和成员回复）在 author（成员名，空串为全部）下的只读对话及原始记录。 */
function HistoryRound({round,author,workspace}:{round:Round;author:string;workspace:Workspace}) {
  const {job,replies}=round
  const visible=replies.filter(reply=>!author||reply.author===author)
  if(!visible.length)return null
  const source=job.source==='assignment'?'总管派发':job.scheduled?'定时任务':job.source==='user'?'我':'回合输入'
  return <article>
    <div className="spread"><b>{source}</b><small>{new Date(job.created).toLocaleString()} · {states[job.state]}</small></div>
    <p className="historyQuestion">{job.question}</p>
    {visible.map((reply,index)=><section key={index}>
      <div className="row replyAuthor"><RoleAvatar role={reply.author} size={26}/><b>{reply.author}</b><small>{reply.model}</small>
        {reply.created&&<small>{new Date(reply.created).toLocaleTimeString()}</small>}</div>
      {reply.legacy&&<small>旧版正文分段 · 该阶段输入未单独保存</small>}
      {reply.body?<MessageBody text={reply.body}/>:<p className="mute">本阶段暂无回复正文。</p>}
    </section>)}
    <CallDetails job={job} author={author} workspace={workspace}/>
    {job.error&&<p className="warm">{job.error}</p>}
    {!!job.steps.length&&<details><summary>本轮操作与验证 · {job.steps.length}</summary>
      {job.steps.map(step=><div className="historyStep" key={step.id}><small>{step.id.startsWith(verificationStepPrefix)?'验证记录':
        step.source==='approval'?'操作审批':step.source==='answer'?'业务答复':step.source==='tool'?'工具调用':'操作记录'}</small>
        <p>{step.title}</p>{step.detail&&<pre>{step.detail}</pre>}</div>)}
    </details>}
    {job.output&&<details><summary>完整回合输出</summary><pre>{job.output}</pre></details>}
  </article>
}

/** 在 workspace（当前视图）内查看 target（全部、任务或独立回合），close 为关闭回调。独立分页，关闭时丢弃在途结果。 */
export function BotHistory({workspace,target,close}:Props) {
  const dialog=useRef<HTMLDialogElement>(null)
  const current=useRef(workspace)
  current.current=workspace
  const [jobs,setJobs]=useState<Job[]>([])
  const [tasks,setTasks]=useState<AgentTask[]>([])
  const [older,setOlder]=useState<number>()
  const [request,load]=useState<{before?:number}>({})
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [query,search]=useState('')
  const [chosen,choose]=useState('')
  const [member,filter]=useState('')
  const data=workspace.data!
  const embedded=!target.job
  const [project,setProject]=useState('')
  const names=useMemo(()=>projectChoices(data.chats.filter(chat=>chat.project)),[data.chats])
  const groups=useMemo(()=>groupHistory(jobs,tasks,projectChoices(data.chats)),[jobs,tasks,data.chats])
  const term=query.trim().toLowerCase()
  const matches=groups.filter(group=>(!project||group.rounds[0].job.project===project)&&(!term||
    [group.title,group.name].some(text=>text.toLowerCase().includes(term))||
    group.rounds.some(({job,replies})=>[job.question,job.output,job.error,...replies.flatMap(reply=>[reply.author,reply.model])]
      .some(value=>value?.toLowerCase().includes(term)))))
  const active=matches.find(group=>group.key===chosen)??matches[0]
  const members=Array.from(new Set(active?.rounds.flatMap(round=>round.replies.map(reply=>reply.author))))
  const author=members.includes(member)?member:''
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
    void current.current.agent({kind:'list',taskId:target.taskId,before}).then(({view,error})=>{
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
  },[request,target,data.chatId,!!data.project])
  return <dialog className={'botHistory'+(embedded?' embedded':'')} ref={dialog} aria-label="Bot 对话记录" onCancel={close}
    onKeyDown={event=>{
      // Chromium 的搜索框会先消费 Esc 清空关键词，工作台统一用它关闭当前弹窗。
      if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.preventDefault();close()}
    }}>
    <header className="row"><History size={19}/><h2>Bot 对话记录</h2>
      <small className="flex">{target.taskId?'当前任务':target.job?'独立回合':data.project?'当前项目':'全部项目'} · 本机只读</small>
      <button className="row" disabled={loading} onClick={()=>load({})}><RefreshCw size={14}/>刷新</button>
      <button className="center" aria-label="关闭对话记录" onClick={close}><X size={18}/></button></header>
    <div className="historyBody">
      <section className="historyIndex col">
        {embedded&&!data.project&&<select aria-label="记录所属项目" value={project} onChange={e=>{setProject(e.target.value);filter('')}}>
          <option value="">全部项目</option>{Array.from(names,([id,name])=><option key={id} value={id}>{projectLabel(name)}</option>)}
        </select>}
        <label className="row"><Search size={15}/><input type="search" aria-label="搜索对话记录" placeholder="搜索已加载的任务、成员或对话"
          value={query} onChange={event=>{search(event.target.value);filter('')}}/></label>
        <div className="historyChoices">{matches.map(group=><button key={group.key} aria-pressed={active===group}
          onClick={()=>{choose(group.key);filter('')}}>
          <small title={group.name}>{group.name}</small><b>{group.title}</b>
          <small>{group.rounds.length} 个回合 · {new Date(group.rounds.at(-1)!.job.created).toLocaleDateString()}</small></button>)}</div>
        {older!==undefined&&<button className="link" disabled={loading} onClick={()=>load({before:older})}>加载更早对话</button>}
        {loading&&<p role="status">读取中…</p>}{error&&<p role="alert" className="warm">{error}</p>}
      </section>
      {active?<section className="historyDetail col">
        <div className="historyHeading"><h3>{active.title}</h3><small>{active.name}</small>
          <div className="row memberTabs" role="group" aria-label="按成员查看">
            {['',...members].map(name=><button key={name} aria-pressed={author===name} onClick={()=>filter(name)}>{name||'全部对话'}</button>)}
          </div></div>
        <div className="historyRounds" key={JSON.stringify([active.key,author])}>
          {active.rounds.map(round=><HistoryRound workspace={workspace} key={round.job.id} round={round} author={author}/>)}</div>
      </section>:<p className="historyEmpty">{loading?'正在读取工作台记录…':error?'读取失败，请刷新重试。':term?'已加载的记录中没有匹配项。':'暂无对话记录。'}</p>}
    </div>
  </dialog>
}

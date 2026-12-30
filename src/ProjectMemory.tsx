import {useLayoutEffect,useRef,useState} from 'react'
import {BookOpen,Check,CheckCheck,Plus,Search,Sparkles,X} from 'lucide-react'
import {agentRoles,type Job} from '../shared/agent'
import {taskBudget} from '../shared/context'
import {contextBudget} from '../shared/memory'
import {canExtract,memoryCapacity,memoryModes,recallBudget,recallLimit,soulLabels,storedSize,topicKey,
  type MemoryCommand,type MemoryDraft,type MemoryNote,type MemoryView,type Soul} from '../shared/projectMemory'
import {projectChoices,projectLabel} from './CommandPalette'
import type {Workspace} from './DecisionPanel'
import {useExitDrafts} from './useExitDrafts'
import './projectMemory.css'

type OpenTask=(project:string,task:string)=>void
type Props={workspace:Workspace;project:string;job?:string;close:()=>void;openTask:OpenTask}
const fields=Object.keys(soulLabels) as (keyof Soul)[]
const modes=Object.keys(memoryModes) as MemoryView['mode'][]
const help={auto:'任务完成后自动收录有验证证据的新结论。冲突和超限的条目交给你核对。',
  review:'完成任务后提取可复用的结论，由你核对后写入。',manual:'仅在任务里点击「提取到项目记忆」时提取。'}

/** 展示 soul（Soul 项目定位、对象和原则）的只读内容，空字段可在编辑页补充。 */
function SoulDetails({soul}:{soul:Soul}) {
  return <dl>{fields.map(key=><div key={key}><dt>{soulLabels[key]}</dt><dd>{soul[key]||'待补充'}</dd></div>)}</dl>
}

/** 显示 note（MemoryNote）来源。open（任务编号回调）仅用于宿主绑定的来源任务。 */
function Source({note,open}:{note:MemoryNote;open:(task:string)=>void}) {
  const {source}=note
  const label=source?.job?'来源 · '+source.job.slice(0,8):source?'目录分析':'手动记录'
  return <small className="memoSource">
    {source?.task?<button type="button" className="link" onClick={()=>open(source.task!)}>{label}</button>:label}
    {note.manual&&source?' · 手动核对':''}{source?.tree?' · 仅工作树 '+source.tree.slice(0,8):''}
  </small>
}

/** 为 job（Job）展示最后交接的引用正文与各阶段来源、预算。manage 按项目与可选回合打开管理或提取，openTask 跳到绑定的来源任务。 */
export function TaskMemory({job,manage,openTask}:{job:Job;manage:(project:string,job?:string)=>void;openTask:OpenTask}) {
  const use=job.memoryUse
  if(!use&&!canExtract(job))return null
  return <div className="memoContext">
    <details><summary>任务上下文 · 引用 {use?.notes.length??0} 条记忆</summary>
      {use&&<small>{agentRoles[use.role]} · {use.chars} / {recallBudget} 字符</small>}
      {use?.soul&&<><b>项目灵魂</b><SoulDetails soul={use.soul}/></>}
      {use?.notes.map(note=><section key={note.id}><strong>{note.title}</strong><p>{note.body}</p>
        <Source note={note} open={id=>openTask(job.project,id)}/></section>)}
      {!!use?.history?.length&&<details>
        <summary>交接记录 · {use.history.length} 次</summary>
        {use.history.map((entry,index)=><section key={index}>
          <strong>{agentRoles[entry.role]} · {new Date(entry.at).toLocaleTimeString()}</strong>
          <p>合计 {entry.totalChars} / {contextBudget} 字符 · 任务 {entry.taskChars} / {taskBudget} · 记忆 {entry.chars} / {recallBudget}</p>
          <small>项目库 v{entry.version}{entry.soul?' · 项目灵魂':''}{entry.legacy?' · 手填记忆':''}{entry.skill?' · 技能说明':''}</small>
          {!!entry.stale&&<p>已跳过 {entry.stale} 条来源或文件版本待核实的记录。</p>}
          {entry.sources.map(source=><p key={source.id}>{source.title} · v{source.version}
            {source.manual?' · 手动核对':''}{source.tree?' · 工作树 '+source.tree.slice(0,8):''}
            {source.task?<button className="link" onClick={()=>openTask(job.project,source.task!)}>来源 · {source.job?.slice(0,8)}</button>:
              source.job?' · 来源回合 '+source.job.slice(0,8):!source.manual?' · 目录分析':''}
          </p>)}
        </section>)}
      </details>}
      <button className="link" onClick={()=>manage(job.project)}>管理项目记忆</button>
    </details>
    {canExtract(job)&&<button className="link" onClick={()=>manage(job.project,job.id)}>提取到项目记忆</button>}
    {use?.decision&&<small>{use.decision}</small>}
  </div>
}

/** 用 workspace（Workspace 在册项目及宿主通道）独立管理 project（string 项目编号）。
 * job（可选 string 回合编号）触发手动提取，close 关闭弹窗，openTask 打开来源任务。 */
export function MemoryDialog({workspace,project,job,close,openTask}:Props) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [selected,select]=useState(project)
  const [view,setView]=useState<MemoryView>()
  const [soul,setSoul]=useState<Soul>()
  const [draft,edit]=useState<MemoryDraft>()
  const [query,setQuery]=useState('')
  const [error,fail]=useState('')
  const [busy,wait]=useState(true)
  const requests=useRef(0)
  const editing=!!(soul||draft)
  const choices=projectChoices(workspace.data?.chats??[])
  const current=choices.get(selected)
  useExitDrafts('decision',()=>Number(editing))

  /** 按 action（MemoryCommand 操作）和 target（string 项目编号）读取最新快照，迟到的旧视图回执直接放弃。 */
  async function request(action:MemoryCommand['action'],target=selected) {
    const generation=++requests.current
    wait(true)
    fail('')
    if(target!==selected){select(target);setView(undefined);setQuery('')}
    const result=await workspace.agent({kind:'memory',project:target,action})
    if(generation!==requests.current)return
    wait(false)
    if(result.error||result.memory?.project!==target) {
      fail(result.error||'项目已变化，请重新加载。')
      return
    }
    setView(result.memory)
    edit(result.memory.draft)
    setSoul(undefined)
    dialog.current?.scrollTo(0,0)
    return result.memory
  }
  /** 逐条采纳所有无冲突的待确认记忆，使用宿主最新版本号串行提交，遇异常或容量上限立即停止。 */
  async function adoptAll() {
    if(!view||busy)return
    let currentView:MemoryView=view
    const queue=currentView.notes.filter(note=>note.state==='pending')
    for(const note of queue) {
      const activeNotes=currentView.notes.filter(item=>item.state==='active')
      const existing=activeNotes.find(other=>other.source?.tree===note.source?.tree&&topicKey(other.title)===topicKey(note.title))
      if(existing)continue
      const next=await request({type:'write',version:currentView.version,id:note.id,title:note.title,body:note.body},selected)
      if(!next)break
      currentView=next
    }
  }
  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    void request({type:'read',job})
    return ()=>{requests.current++;node.close()}
  },[])
  useLayoutEffect(()=>{
    if(editing) {
      dialog.current?.scrollTo(0,0)
      dialog.current?.querySelector<HTMLElement>('form input,form textarea')?.focus()
    }
  },[editing])

  /** 放弃当前编辑，返回同一个项目库，保留外部草稿与发送目标。 */
  function back() {
    edit(undefined)
    setSoul(undefined)
    fail('')
  }

  /** 按 note（MemoryNote 状态、来源和正文）展示条目，候选和归档经过编辑核对后才能生效。 */
  function item(note:MemoryNote) {
    const active=note.state==='active'
    const pending=note.state==='pending'
    const existing=pending&&saved.find(other=>other.source?.tree===note.source?.tree&&topicKey(other.title)===topicKey(note.title))
    return <article key={note.id} className={pending?'memoItem proposal':'memoItem'}>
      <div className="row"><b>{note.title}</b><small>v{note.version} · {new Date(note.updated).toLocaleString()}</small></div>
      {existing&&<div className="memoOld"><p>现有记录 · {existing.body}</p>
        <Source note={existing} open={task=>{close();openTask(selected,task)}}/></div>}
      <p>{note.body}</p>
      {note.source&&<small>依据 · {note.source.evidence}</small>}
      <div className="row memoActions">
        <Source note={note} open={task=>{close();openTask(selected,task)}}/>
        {(active||pending)&&<button className="btn" onClick={()=>request({type:'archive',version,id:note.id})}>{pending?'忽略':'归档'}</button>}
        {pending&&<button className="btn primary" onClick={()=>request({type:'write',version,id:note.id,title:note.title,body:note.body,replace:existing?existing.id:undefined})}>
          <Check size={14}/>{existing?'采纳并替换':'直接采纳'}</button>}
        <button className="btn" onClick={()=>edit({title:note.title,body:note.body,id:note.id,source:note.source})}>
          {pending?'编辑后写入':active?'编辑':'恢复'}</button>
      </div>
    </article>
  }
  const version=view?.version??0
  const notes=view?.notes??[]
  const term=query.trim().toLowerCase()
  const matches=(note:MemoryNote)=>!term||[note.title,note.body,note.source?.evidence].some(v=>v?.toLowerCase().includes(term))
  const saved=notes.filter(note=>note.state==='active')
  const visibleSaved=saved.filter(matches)
  const pending=notes.filter(note=>note.state==='pending')
  const adoptablePending=pending.filter(note=>!saved.some(other=>other.source?.tree===note.source?.tree&&topicKey(other.title)===topicKey(note.title)))
  const archived=notes.filter(note=>note.state==='archived').filter(matches)
  const conflict=draft&&saved.find(note=>note.id!==draft.id&&note.source?.tree===draft.source?.tree&&topicKey(note.title)===topicKey(draft.title))
  const duplicate=!!conflict&&saved.some(note=>note.id===draft?.id)
  return <dialog ref={dialog} className="projectMemory" aria-label="灵魂与记忆" onCancel={event=>{
    event.preventDefault()
    if(!busy){if(editing)back();else close()}
  }}>
    <header className="row"><BookOpen size={20}/><h2>灵魂与记忆</h2>
      <select aria-label="选择记忆所属项目" disabled={busy||editing||!!workspace.data?.project} value={selected} title={current?.path}
        onChange={e=>request({type:'read'},e.target.value)}>
        {[...choices].map(([id,choice])=><option key={id} value={id}>{projectLabel(choice)}</option>)}
      </select>
      <button aria-label="关闭项目记忆" onClick={close}><X size={18}/></button>
    </header>
    <fieldset disabled={busy||!current}>
      {!current&&<p role="alert">项目已移除，请关闭后重新选择。</p>}
      {busy&&<p role="status">正在读取项目记忆…</p>}
      {error&&<div role="alert">{error} <button className="link" onClick={()=>request({type:'read',job:draft?.job})}>重新加载</button></div>}
      {view&&current&&(soul?<form onSubmit={e=>{e.preventDefault();void request({type:'soul',version,soul})}}>
        <h3>编辑项目灵魂</h3>
        {fields.map(key=><label key={key}>{soulLabels[key]}<textarea maxLength={120} rows={2} value={soul[key]}
          onChange={e=>setSoul({...soul,[key]:e.target.value})}/></label>)}
        <div className="row memoActions"><button className="btn" type="button" onClick={back}>取消</button>
          <button className="btn primary">确认更新灵魂</button></div>
      </form>:draft?<form onSubmit={e=>{
        e.preventDefault()
        void request({type:'write',version,id:draft.id,job:draft.job,title:draft.title,body:draft.body,replace:conflict?.id})
      }}>
        <h3>{draft.job||job&&draft.source?.job===job?'提取到项目记忆':draft.id?'编辑项目记忆':'添加项目记忆'}</h3>
        {draft.source&&<p>依据 · {draft.source.evidence}{draft.source.tree?' · 仅当前工作树':''}</p>}
        {duplicate?<p role="alert">已有同名记忆，请修改主题。</p>:conflict&&<p className="memoOld">确认后将归档同名记录 · {conflict.body}</p>}
        <label>主题<input required maxLength={48} value={draft.title} onChange={e=>edit({...draft,title:e.target.value})}/></label>
        <label>记忆内容<textarea required maxLength={320} rows={5} value={draft.body} onChange={e=>edit({...draft,body:e.target.value})}/></label>
        <div className="row memoActions"><button className="btn" type="button" onClick={back}>取消</button>
          <button className="btn primary" disabled={duplicate||!draft.title.trim()||!draft.body.trim()}>{conflict&&!duplicate?'确认替换':'确认写入'}</button></div>
      </form>:<>
        {view.message&&!error&&<p role="status">{view.message}</p>}
        <section className="memoSoul">
          <div className="row"><Sparkles size={18}/><h3>项目灵魂</h3><small>仅手动修改</small>
            <button className="btn" onClick={()=>setSoul(view.soul)}>编辑灵魂</button></div>
          <SoulDetails soul={view.soul}/>
          {!!view.history.length&&<details><summary>历史版本 · {view.history.length}</summary>
            {view.history.map(row=><article key={row.version}><SoulDetails soul={row.soul}/>
              <button className="link" onClick={()=>setSoul(row.soul)}>恢复版本 {row.version}</button></article>)}
          </details>}
        </section>
        <div className="row"><h3>任务完成后</h3>{modes.map(mode=><button className="btn" key={mode} aria-pressed={view.mode===mode}
          onClick={()=>request({type:'mode',version,mode})}>{memoryModes[mode]}</button>)}</div>
        <p>{help[view.mode]}</p>
        {!!pending.length&&<>
          <div className="row memoTools"><h3>待确认 · {pending.length}</h3>
            {adoptablePending.length>1&&<button className="btn primary" onClick={()=>void adoptAll()}><CheckCheck size={14}/>全部采纳（{adoptablePending.length}）</button>}
          </div>
          {pending.map(item)}
        </>}
        <div className="row memoTools"><h3>项目记忆 · {saved.length}</h3>
          {saved.length>3&&<input type="search" className="memoSearch" aria-label="搜索项目记忆" placeholder="筛选记忆…" value={query} onChange={e=>setQuery(e.target.value)}/>}
          <button className="btn" onClick={()=>request({type:'analyse',version})}><Search size={14}/>分析项目</button>
          <button className="btn primary" onClick={()=>edit({title:'',body:''})}><Plus size={14}/>添加记忆</button></div>
        <p>已存 {storedSize(saved)} / {memoryCapacity} 字符。每次交接最多 {recallLimit} 条，共 {recallBudget} 字符。</p>
        {visibleSaved.map(item)}
        {term&&!visibleSaved.length&&<p role="status">没有匹配“{query}”的有效记忆。</p>}
        {view.legacy&&<details><summary>项目设置中的手动记忆</summary><p>{view.legacy}</p><small>可在项目设置中编辑。</small></details>}
        {!!archived.length&&<details><summary>已归档 · {archived.length}</summary>{archived.map(item)}</details>}
      </>)}
    </fieldset>
  </dialog>
}

import {useLayoutEffect,useRef,useState} from 'react'
import {X} from 'lucide-react'
import {permissions,type AgentTask} from '../shared/agent'
import {boardPermissions,contextKinds,type BoardAction,type BoardEntry,type BoardGrant,type BoardScope,type ContextBoardView} from '../shared/contextBoard'
import type {Workspace} from './DecisionPanel'
import {projectChoices,projectLabel} from './CommandPalette'
import {useExitDrafts} from './useExitDrafts'
import './projectMemory.css'

type Props={workspace:Workspace;tasks:AgentTask[];project:string}

/** 入口只接受看板明确选中的单个项目，任务或项目改版时卸载旧范围的编辑器。 */
export function ContextBoardButton({workspace,tasks,project}:Props) {
  const [open,show]=useState(false)
  const chat=workspace.data?.chats.find(item=>item.chatId===project&&item.project)
  const choice=chat&&projectChoices(workspace.data?.chats??[]).get(project)
  return <>
    <button className="btn" disabled={!chat} title={chat?'查看本项目的发现与阻塞':'请先筛选一个项目'}
      onClick={()=>show(true)}>共享上下文</button>
    {open&&chat&&choice&&<BoardDialog key={project+chat.revision} project={project} revision={chat.revision}
      name={projectLabel(choice)} tasks={tasks.filter(task=>task.project===project&&!task.closed)}
      workspace={workspace} close={()=>show(false)}/>}
  </>
}

function BoardDialog({project,revision,workspace,name,tasks,close}:Props&{revision:number;name:string;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [selected,select]=useState('')
  const task=tasks.find(item=>item.id===selected)
  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])
  return <dialog ref={dialog} aria-label="共享上下文" className="projectMemory" onCancel={close}>
    <header className="row"><h2>共享上下文</h2><span>{name}</span>
      <button aria-label="关闭共享上下文" onClick={close}><X size={18}/></button>
    </header>
    <fieldset>
      <p>按当前任务和回合授权。仅本项目获准的任务可读，记录保存在本机。</p>
      <label>授权任务<select value={task?.id??''} onChange={event=>select(event.target.value)}>
        <option value="">{tasks.length?'选择任务和成员':'暂无开放任务'}</option>
        {tasks.map(item=><option key={item.id} value={item.id}>{item.displayTitle??item.title}{item.role&&' · '+item.role} · {item.id.slice(0,8)}</option>)}
      </select></label>
      {task&&<BoardPanel key={task.id+task.latest} workspace={workspace} tasks={tasks}
        target={{project,revision,taskId:task.id,latest:task.latest}}/>}
    </fieldset>
  </dialog>
}

function Entry({item,tasks}:{item:BoardEntry;tasks:AgentTask[]}) {
  const {source}=item
  const task=tasks.find(row=>row.id===source.taskId)
  return <>
    <div className="row"><b>{contextKinds[item.kind]} · v{item.version}</b><small>{new Date(item.updated).toLocaleString()}</small></div>
    <p>{item.body}</p>
    <small>来源 · {task?.displayTitle??task?.title??source.taskId} · {source.role} · 本人记录
      {source.plan&&' · 方案 v'+source.plan} · 看板读写 v{source.grant} · {permissions[source.permission]}</small>
    <details><summary>来源编号</summary><small>项目 {source.project} · 修订 {source.revision}<br/>任务 {source.taskId}<br/>回合 {source.job}<br/>尝试 {source.attempt}
      {source.tree&&<><br/>工作树 {source.tree}</>}</small></details>
  </>
}

function BoardPanel({workspace,tasks,target}:{workspace:Workspace;tasks:AgentTask[];target:BoardScope}) {
  const [grant,showGrant]=useState<BoardGrant>()
  const stamp=useRef<string|undefined>(undefined)
  const [board,setBoard]=useState<ContextBoardView>()
  const [history,setHistory]=useState<BoardEntry[]>()
  const [editing,edit]=useState<BoardEntry>()
  const [body,setBody]=useState('')
  const [kind,setKind]=useState<BoardEntry['kind']>('finding')
  const [busy,wait]=useState(false)
  const [error,fail]=useState('')
  const sequence=useRef(0)
  const change=useRef(0)
  const latest=useRef(workspace)
  latest.current=workspace
  useExitDrafts('decision',()=>Number(!!body.trim()))

  function setGrant(access?:BoardGrant) {
    // 通知可能先于下一次渲染到达，监听器需立即看到本次核权结果。
    stamp.current=access?.stamp
    showGrant(access)
  }
  function reset(item?:BoardEntry) {
    edit(item)
    setBody(item?.body??'')
    setKind(item?.kind??'finding')
    setHistory(undefined)
  }
  async function request(action:BoardAction) {
    const ticket=++sequence.current
    let observed=change.current
    const send=(action:BoardAction)=>latest.current.agent({kind:'contextBoard',...target,action})
    wait(true)
    fail('')
    if(action.op==='grant'||action.op==='inspect') {
      setBoard(undefined)
      setGrant(undefined)
      reset()
    }
    let result=await send(action)
    if(sequence.current!==ticket)return
    const access=result.boardAccess
    if((action.op==='grant'||action.op==='inspect')&&access&&access.mode!=='none') {
      result=await send({op:'read',stamp:access.stamp})
      if(sequence.current!==ticket)return
    }
    // 复核答复也可能晚于撤权通知。只重查许可，不重放写入或授权。
    const hasContent=result.contextBoard||result.boardHistory
    if(hasContent||observed!==change.current) {
      let current
      do {
        observed=change.current
        current=await send({op:'inspect'})
        if(sequence.current!==ticket)return
      } while(observed!==change.current)
      if(!current.boardAccess||(hasContent&&current.boardAccess.mode==='none')||current.boardAccess.stamp!==result.boardAccess?.stamp) {
        result={boardAccess:current.boardAccess,error:current.error||'授权已变化，请重新核对。'}
      }
    }
    wait(false)
    if(result.error||!result.boardAccess||result.contextBoard&&result.contextBoard.project!==target.project) {
      setGrant(result.boardAccess?.mode==='none'?result.boardAccess:undefined)
      setBoard(undefined)
      reset()
      fail(result.error||'权限已变化，请重新核对。')
      return
    }
    setGrant(result.boardAccess)
    if(action.op==='history')setHistory(result.boardHistory)
    else {
      reset()
      setBoard(result.contextBoard)
    }
  }
  // 重载清空许可时仍接收通知。外部更新不能替正在编辑的草稿换成新版本号。
  useLayoutEffect(()=>{
    async function verify() {
      const revision=++change.current
      if(!stamp.current)return
      const ticket=sequence.current
      const result=await latest.current.agent({kind:'contextBoard',...target,action:{op:'inspect'}})
      if(ticket!==sequence.current||revision!==change.current||result.boardAccess?.stamp===stamp.current)return
      sequence.current++
      reset()
      setBoard(undefined)
      setGrant(result.boardAccess)
      fail(result.error||'授权已变化，请重新核对。')
      wait(false)
    }
    const off=window.bandi.onAgentChange?.(verify)
    window.addEventListener('focus',verify)
    void request({op:'inspect'})
    return ()=>{sequence.current++;off?.();window.removeEventListener('focus',verify)}
  },[])
  return <>
    {error&&<p role="alert">{error}</p>}
    <div className="row">
      {grant&&<><b>{grant.source.role} · {boardPermissions[grant.mode]}</b>
        {grant.mode!=='read'&&<button className="btn" disabled={busy} onClick={()=>request({op:'grant',mode:'read',stamp:grant.stamp})}>允许只读</button>}
        {grant.canWrite&&grant.mode!=='write'&&<button className="btn" disabled={busy} onClick={()=>request({op:'grant',mode:'write',stamp:grant.stamp})}>允许读写</button>}
        {grant.mode!=='none'&&<button className="btn" disabled={busy} onClick={()=>request({op:'grant',mode:'none',stamp:grant.stamp})}>撤销授权</button>}
      </>}
      <button className="link" disabled={busy} onClick={()=>request({op:'inspect'})}>重新加载</button>
    </div>
    {grant&&board&&<>
      {grant.mode==='write'&&<form onSubmit={event=>{
        event.preventDefault()
        if(!busy&&body.trim())void request({op:'write',stamp:grant.stamp,version:board.version,kind,body,id:editing?.id})
      }}>
        <label>记录内容<textarea rows={3} disabled={busy} required maxLength={1200} value={body} onChange={event=>setBody(event.target.value)}/></label>
        <div className="row"><select aria-label="记录类型" disabled={busy} value={kind} onChange={event=>setKind(event.target.value as BoardEntry['kind'])}>
          <option value="finding">发现</option><option value="blocker">阻塞</option>
        </select>
        {editing&&<button className="link" type="button" onClick={()=>reset()}>取消修订</button>}
        <button className="btn primary" disabled={busy||!body.trim()}>{editing?'保存修订':'发布记录'}</button></div>
      </form>}
      <h3>项目记录 · v{board.version}</h3>
      {!board.entries.length&&<p>暂无发现或阻塞。</p>}
      {board.entries.map(item=><section className={'memoItem'+(item.kind==='blocker'?' proposal':'')} key={item.id}>
        <Entry item={item} tasks={tasks}/>
        <div className="row">
          {grant.mode==='write'&&item.source.taskId===target.taskId&&<button className="link" disabled={busy} onClick={()=>reset(item)}>修订</button>}
          {history?.[0]?.id===item.id?<button className="link" onClick={()=>setHistory(undefined)}>收起历史</button>:
            <button className="link" disabled={busy} onClick={()=>request({op:'history',stamp:grant.stamp,id:item.id})}>查看历史</button>}
        </div>
        {history?.[0]?.id===item.id&&(history.length===1?<p>暂无旧版。</p>:history.slice(1).map(old=>
          <div className="memoOld" key={old.version}><Entry item={old} tasks={tasks}/></div>))}
      </section>)}
    </>}
  </>
}

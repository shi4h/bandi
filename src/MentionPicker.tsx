import {Fragment,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react'
import {MessageSquare,Plus,Terminal} from 'lucide-react'
import {actorLabel,type Member,agentRoles,cliEngines,dispatchRoles,type AgentPolicy,type AgentTask} from '../shared/agent'
import type {ToolSettings} from '../shared/local'
import {projectLabel,type projectChoices} from './CommandPalette'
import {projectTone} from './boardTasks'
import {RoleAvatar} from './RoleAvatar'

type Editor=HTMLTextAreaElement|HTMLInputElement
type Candidate=Member&{project?:string}
type Props={
  members?:Candidate[];nominate?:(member:Candidate,role:typeof dispatchRoles[number])=>void
  body:string;locked:boolean;busy:boolean;projects:ReturnType<typeof projectChoices>;tasks:AgentTask[]
  tools:ToolSettings;routes?:AgentPolicy['roles'];fallback:string
  update:(body:string)=>void;target:(id:string,task?:AgentTask)=>void;add:(body:string)=>void;error:(message:string)=>void
}
type Option={member?:Candidate;role?:typeof dispatchRoles[number];group:string;label:string;icon:ReactNode;hint?:string;project?:string;task?:AgentTask}
type Mention={input:Editor;body:string;start:number;end:number;query:string;index:number;prefix?:string}

/** 用 props（本轮项目、任务和成员路由快照）匹配 query（光标前的提及词），按原型分组返回 Option[]。 */
export function suggestions(props:Props,query:string) {
  const {projects,tasks,tools,routes,fallback}=props
  const term=query.toLowerCase(),rows:Option[]=[]
  const counts=new Map<string,number>()
  for(const task of tasks)counts.set(task.project,(counts.get(task.project)??0)+1)
  for(const [project,entry] of projects) {
    const label=projectLabel(entry)
    if(label.toLowerCase().includes(term))rows.push({group:'项目',project,label,hint:(counts.get(project)??0)+' 项任务',
      icon:<i className="repoDot" style={{background:projectTone(project)}}/>})
  }
  // 客户端仅在主动搜索时提供，默认列表展示每位成员实际配置的路由。
  if(term) {
    for(const label of cliEngines) {
      if(tools.versions[label]&&label.toLowerCase().startsWith(term))rows.push({group:'客户端',label,icon:<Terminal size={15}/>})
    }
  }
  for(const member of props.members??[])for(const role of dispatchRoles) {
    if(!member.roles.includes(role))continue
    const project=member.project&&projects.get(member.project)
    const label=actorLabel(member),hint=project?projectLabel(project)+' · '+agentRoles[role]:agentRoles[role]
    if((label+hint).toLowerCase().includes(term))rows.push({group:'项目成员',label,hint,member,role,icon:<RoleAvatar role={role} size={25}/>})
  }
  for(const key of ['lead',...dispatchRoles] as const) {
    const label=agentRoles[key],route=routes?.[key]??tools.roles[key]
    const hint=[route?.engine||fallback||'自动',route?.model].filter(Boolean).join(' / ')
    if((label+' '+hint).toLowerCase().includes(term))rows.push({group:'班底成员',label,hint,
      project:key==='lead'?'manager':undefined,icon:<RoleAvatar role={label} size={25}/>})
  }
  let recent=0
  for(const task of tasks) {
    const entry=projects.get(task.project)
    if(!entry||task.closed)continue
    const hint=projectLabel(entry)+' · '+task.id.slice(0,6)
    if(![hint,task.id,task.title,task.displayTitle].join(' ').toLowerCase().includes(term))continue
    rows.push({group:term?'任务':'最近任务',label:task.displayTitle??task.title,hint,project:task.project,task,icon:<MessageSquare size={15}/>})
    recent++
    if(!term&&recent===4)break
  }
  return rows
}

/** 从 input（主会话或看板编辑器）光标处读取提及范围，忽略邮箱和选区。返回 Mention 或 undefined。 */
function atCursor(input:Editor):Mention|undefined {
  const body=input.value,end=input.selectionEnd!
  if(end!==input.selectionStart)return
  const match=/(?:^|[^a-z0-9_.+-])[@＠]([^@＠\s，。！？、,!?]*)$/i.exec(body.slice(0,end))
  if(match)return {input,body,start:end-match[1].length-1,end,query:match[1],index:0}
}

/** 为 props（当前草稿、候选快照及操作回调）提供两个输入区共用的事件、提及按钮与原生浮层。 */
export function useMentionPicker(props:Props) {
  const [state,setState]=useState<Mention>()
  const menu=useRef<HTMLDivElement>(null)
  const active=state?.body===props.body&&!props.locked?state:undefined
  const rows=active?suggestions(props,active.query):[]
  const index=Math.min(active?.index??0,rows.length-1)
  const input=active?.input
  // 点击按钮生成的 @ 只用于预览。键入搜索词后才随草稿保存，直接关闭不会污染原文。
  const value=active?.prefix?props.body.slice(0,active.start)+active.prefix+props.body.slice(active.end):props.body
  useLayoutEffect(()=>{
    const panel=menu.current
    if(!input||!panel){if(state)setState(undefined);return}
    panel.showPopover()
    /** 用户将焦点或指针移到弹层与编辑器之外时取消提及。event 为 DOM 事件。 */
    function dismiss(event:Event) {
      const target=event.target as Element
      if(target!==input&&!panel?.contains(target)&&!target.closest('.mentionButton'))setState(undefined)
    }
    document.addEventListener('pointerdown',dismiss)
    document.addEventListener('focusin',dismiss)
    return ()=>{
      document.removeEventListener('pointerdown',dismiss)
      document.removeEventListener('focusin',dismiss)
      if(panel.matches(':popover-open'))panel.hidePopover()
    }
  },[input])
  useLayoutEffect(()=>{
    if(active?.prefix)input?.setSelectionRange(active.start+active.prefix.length,active.start+active.prefix.length)
    menu.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})
  },[input,index,active?.query,active?.prefix])
  /** 将 start、end（原草稿选区下标 number）恢复至 editor（当前编辑器），等 React 更新受控值后定位。 */
  function restore(editor:Editor,start:number,end=start) {
    editor.focus()
    requestAnimationFrame(()=>{if(document.activeElement===editor)editor.setSelectionRange(start,end)})
  }
  /** 关闭选择器，恢复临时 @ 替换前的选区。手动键入的提及保留原文。 */
  function close() {
    if(active)restore(active.input,active.prefix?active.start:active.end,active.end)
    setState(undefined)
  }
  /** 用 editor（输入框）的当前选区打开建议，已有 @ 时复用该片段，超长时保留原文。 */
  function toggle(editor:Editor) {
    if(active)return close()
    const start=editor.selectionStart!,end=editor.selectionEnd!
    const prefix=/[a-z0-9_.+-]$/i.test(props.body.slice(0,start))?' @':'@'
    const existing=atCursor(editor)
    if(!existing&&props.body.length+prefix.length-(end-start)>editor.maxLength)return props.error('草稿过长，请缩短后再插入。')
    editor.focus()
    setState(existing??{input:editor,body:props.body,start,end,query:'',index:0,prefix})
  }
  /** 选择 row（Option），省略时添加项目。项目和任务只绑定宿主编号，标题不能成为用户指令。 */
  function choose(row?:Option) {
    if(!active)return
    const {body,input,start,end,prefix}=active
    const text=row&&!row.project&&!row.member?(prefix??'@')+row.label+' ':''
    const next=body.slice(0,start)+text+body.slice(end)
    if(next.length>input.maxLength){close();return props.error('草稿过长，请缩短后再插入。')}
    setState(undefined)
    if(!row)return props.add(next)
    props.update(next)
    if(row.member&&row.role)props.nominate?.(row.member,row.role)
    if(row.project)props.target(row.project,row.task)
    restore(input,start+text.length)
  }
  /** 处理 event（编辑器键盘事件），返回 boolean 表示已消费；输入法确认和换行沿用原编辑器。 */
  function handleKey(event:KeyboardEvent<Editor>) {
    if(!active||event.nativeEvent.isComposing||event.keyCode===229||event.altKey||event.shiftKey||event.metaKey||event.ctrlKey)return false
    if(!['Escape','Enter','ArrowUp','ArrowDown'].includes(event.key))return false
    event.preventDefault()
    if(event.key==='Escape')close()
    else if(event.key==='Enter') {
      if(!event.repeat&&rows[index])choose(rows[index])
    }else if(rows.length)setState({...active,index:(index+(event.key==='ArrowUp'?-1:1)+rows.length)%rows.length})
    return true
  }
  const field={value,'aria-controls':active?'mention-options':undefined,'aria-expanded':!!active,'aria-autocomplete':'list' as const,
    'aria-activedescendant':rows[index]?'mention-'+index:undefined,
    onChange:({currentTarget}:React.ChangeEvent<Editor>)=>{props.update(currentTarget.value);setState(atCursor(currentTarget))},
    onClick:({currentTarget}:React.MouseEvent<Editor>)=>setState(atCursor(currentTarget)),
    onKeyUp:(event:KeyboardEvent<Editor>)=>{
      if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key))setState(atCursor(event.currentTarget))
    }}
  const button=<button type="button" className="mentionButton" aria-label="提及项目、成员或任务" title="提及项目、成员或任务"
    aria-controls={active?'mention-options':undefined} aria-expanded={!!active} disabled={props.locked} onMouseDown={e=>e.preventDefault()}
    onClick={e=>{
      const editor=e.currentTarget.parentElement?.querySelector<Editor>('textarea,input')
      if(editor)toggle(editor)
    }}>@</button>
  const popup=active&&<div ref={menu} className="mentionPicker" popover="manual" onKeyDown={e=>{if(e.key==='Escape')close()}}>
    <div id="mention-options" role="listbox" aria-label="提及建议">
      {rows.map((row,i)=><Fragment key={row.group+':'+(row.member?row.member.postId+row.role:row.task?.id??row.project??row.label)}>
        {rows[i-1]?.group!==row.group&&<h3>{row.group}</h3>}
        <div role="option" id={'mention-'+i} aria-selected={i===index} title={[row.label,row.hint].filter(Boolean).join(' · ')}
          onMouseDown={e=>e.preventDefault()} onPointerMove={()=>{if(i!==index)setState({...active,index:i})}} onClick={()=>choose(row)}>
          <span>{row.icon}</span><span>{row.label}</span><small>{row.hint}</small>
        </div>
      </Fragment>)}
      {!rows.length&&<p>没有匹配项，换个关键词试试</p>}
    </div>
    <div className="mentionFooter"><button type="button" disabled={props.busy} onClick={()=>choose()}><Plus size={15}/>添加项目</button>
      <span>↑ ↓ 选择　↵ 插入　Esc 关闭</span></div>
  </div>
  return {field,handleKey,button,popup}
}

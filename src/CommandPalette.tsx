import {Fragment,useLayoutEffect,useRef,useState} from 'react'
import {Search} from 'lucide-react'
import type {AgentTask} from '../shared/agent'

type Project={title:string;path:string;duplicate:boolean}
type Entry={label:string;original?:string;group:string;project?:Project;run:()=>void}
type Props={projects:Map<string,Project>;tasks:AgentTask[];openProject:(id:string)=>void;openTask:(task:AgentTask)=>void;
  actions:{label:string;run:()=>void}[];close:()=>void}

/** 根据 choice（在册项目标题、路径和重名标记）返回本机显示名称。路径仅用于展示，操作仍绑定项目编号。 */
export function projectLabel(choice:Project) {
  return choice.duplicate?choice.title+' · '+choice.path:choice.title
}

/** 按 chats（含聊天编号、标题、可选项目路径的数组）生成供下拉框和命令面板共用的项目映射。
 * 同名时展示完整路径，选择仍按宿主登记的聊天编号绑定。 */
export function projectChoices(chats:{chatId:string;title:string;project?:{path:string}}[]) {
  const projects=new Map<string,Project>()
  const titles=new Map<string,Project>()
  for(const {chatId,title,project} of chats) {
    if(!project)continue
    const other=titles.get(title)
    if(other)other.duplicate=true
    const choice={title,path:project.path,duplicate:!!other}
    titles.set(title,choice)
    projects.set(chatId,choice)
  }
  return projects
}

/** 用 projects（项目编号到名称和路径的映射）、tasks（任务快照）、actions（本地操作数组）构造命令面板。
 * openProject、openTask 分别接收项目编号和任务对象，close 关闭弹窗，返回 React 元素。 */
export function CommandPalette({projects,tasks,openProject,openTask,actions,close}:Props) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [query,search]=useState('')
  const [index,select]=useState(0)
  const entries:Entry[]=[...actions.map(action=>({...action,group:'操作'})),
    ...Array.from(projects,([id,project])=>({label:project.title,project,group:'项目',run:()=>openProject(id)})),
    ...tasks.map(task=>{
      const project=projects.get(task.project)
      return {label:task.displayTitle??task.title,original:task.title,project,group:project?'任务 · '+project.title:'任务',run:()=>openTask(task)}
    })]
  const keyword=query.trim().toLowerCase()
  const rows=entries.filter(row=>[row.label,row.original,row.group].join(' ').toLowerCase().includes(keyword)||row.project?.path.toLowerCase().includes(keyword))
  const current=Math.min(index,rows.length-1)
  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])
  useLayoutEffect(()=>{dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})},[current,query])
  /** 关闭面板后调用 entry（Entry 选中项）的既有导航回调。 */
  function activate(entry:Entry) {
    dialog.current?.close()
    close()
    entry.run()
  }
  return <dialog ref={dialog} className="commandPalette" aria-label="命令面板" onCancel={close}
    onClick={event=>{if(event.target===event.currentTarget)close()}}>
    <div><label className="row"><Search/><input aria-label="搜索命令、项目或任务" placeholder="搜索命令、项目或任务" value={query}
      role="combobox" aria-expanded="true" aria-controls="paletteRows" aria-activedescendant={current>=0?'command-'+current:undefined}
      onChange={event=>{search(event.target.value);select(0)}} onKeyDown={event=>{
        if(event.nativeEvent.isComposing||!rows.length)return
        if(event.key==='Enter'){event.preventDefault();activate(rows[current])}
        if(event.key==='ArrowDown'||event.key==='ArrowUp') {
          event.preventDefault()
          select((current+(event.key==='ArrowDown'?1:-1)+rows.length)%rows.length)
        }
      }}/><small>Esc</small></label>
      <div id="paletteRows" role="listbox" aria-label="匹配结果">
        {rows.map((row,i)=>{
          const heading=row.group.startsWith('任务')?'任务':row.group
          const prev=rows[i-1]?(rows[i-1].group.startsWith('任务')?'任务':rows[i-1].group):''
          return <Fragment key={i}>
            {heading!==prev&&<div className="paletteGroup" role="presentation">{heading}</div>}
            <button id={'command-'+i} role="option"
              aria-label={row.project?.duplicate?row.label+' · '+row.group+' · '+row.project.path:undefined} aria-selected={i===current} className="spread"
              onClick={()=>activate(row)}><span>{row.label}</span><small>{row.group}</small>
              {row.project&&(row.project.duplicate||keyword&&row.project.path.toLowerCase().includes(keyword))&&
                <small className="palettePath" dir="ltr">{row.project.path}</small>}
            </button>
          </Fragment>
        })}
        {!rows.length&&<p className="mute">没有匹配结果</p>}
      </div>
    </div>
  </dialog>
}

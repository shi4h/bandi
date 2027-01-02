import {useLayoutEffect,useRef,useState} from 'react'
import {BookOpen,X} from 'lucide-react'
import {agentPolicy,permissions,type AgentPolicy} from '../shared/agent'
import type {ToolSettings} from '../shared/local'
import {RoleRoutes} from './EngineSettings'
import type {ThemeMode} from './themeMode'

type Tab='general'|'models'|'context'
type Props={
  tools:ToolSettings;theme?:ThemeMode;toggleTheme?:()=>void;merge:boolean;setMerge:(value:boolean)=>void
  stamp?:string;policy:AgentPolicy;save:(value:AgentPolicy,stamp?:string)=>void;close:()=>void;openMemory?:()=>void
}

/** 统一项目设置面板：分「执行偏好」「模型分工」「上下文与定时」三个清晰页签，并支持直达「灵魂与记忆」。 */
export function ProjectSettingsDialog({policy,stamp,tools,save,close,theme,toggleTheme,merge,setMerge,openMemory}:Props) {
  const [value,set]=useState(policy)
  const initial=useRef(stamp)
  const [tab,setTab]=useState<Tab>('general')
  const valid=agentPolicy.safeParse(value).success
  const dialog=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{dialog.current?.showModal()},[])
  return <dialog ref={dialog} className="engineSettings agentOptions" onCancel={close} aria-label="项目设置">
    <div className="spread"><h2>项目设置</h2>
      <div className="row">
        {openMemory&&<button type="button" className="btn row" onClick={()=>{close();openMemory()}}><BookOpen size={14}/>灵魂与记忆</button>}
        <button onClick={close} aria-label="关闭项目设置"><X/></button>
      </div>
    </div>
    <div className="engineTabs row" role="tablist" aria-label="项目设置分组">
      <button type="button" role="tab" aria-selected={tab==='general'} aria-pressed={tab==='general'} onClick={()=>setTab('general')}>执行偏好</button>
      <button type="button" role="tab" aria-selected={tab==='models'} aria-pressed={tab==='models'} onClick={()=>setTab('models')}>项目模型分工</button>
      <button type="button" role="tab" aria-selected={tab==='context'} aria-pressed={tab==='context'} onClick={()=>setTab('context')}>上下文与定时</button>
    </div>
    {tab==='general'&&<>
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
      <label><input type="checkbox" checked={value.mcp} onChange={e=>set({...value,mcp:e.target.checked})}/>允许开发时使用 Codex 和 Gemini 已配置的 MCP 服务</label>
      {theme&&toggleTheme&&<><h3>外观与提醒</h3><div className="row">
        {(['light','dark'] as const).map(mode=><label key={mode}><input type="radio" name="appearance" checked={theme===mode}
          onChange={()=>{if(theme!==mode)toggleTheme()}}/>{mode==='light'?'浅色':'深色'}</label>)}
      </div><label><input type="checkbox" checked={merge} onChange={event=>setMerge(event.target.checked)}/>合并重复提醒</label></>}
    </>}
    {tab==='models'&&<>
      <p>按岗位覆盖本项目的客户端与模型。留空时优先使用成员默认模型，再沿用全局岗位配置。</p>
      <RoleRoutes value={value.roles??{}} tools={tools} project change={roles=>set({...value,roles})}/>
    </>}
    {tab==='context'&&<>
      <label><input type="checkbox" checked={value.compact??true} onChange={e=>set({...value,compact:e.target.checked})}/>上下文过长时自动压缩或重建会话</label>
      <label>自定义技能<textarea value={value.skill} placeholder="描述项目工作步骤，或指定需要使用的本机 Skill…" maxLength={2000} onChange={e=>set({...value,skill:e.target.value})}/></label>
      <label>定时检查<select value={value.interval} onChange={e=>set({...value,interval:e.target.value as AgentPolicy['interval']})}>
        <option value="off">关闭</option><option value="hourly">每小时</option><option value="daily">每天</option></select></label>
      {value.interval!=='off'&&<><p>工作台运行时由 Codex 自动只读检查，使用当前项目记忆，可能计费。</p>
        <textarea aria-label="定时检查内容" value={value.schedule} maxLength={2000} onChange={e=>set({...value,schedule:e.target.value})}/></>}
      <details><summary>兼容旧版手填项目记忆</summary>
        <p>推荐使用「灵魂与记忆」进行结构化管理，此处仅用于查看或清理早期手动填写的内容。</p>
        <label>项目记忆<textarea value={value.memory} placeholder="偏好、架构约定、验证方式…" maxLength={6000} onChange={e=>set({...value,memory:e.target.value})}/></label>
      </details>
    </>}
    {!valid&&<p role="alert" className="warm">请核对模型 ID 和项目设置。</p>}
    <div className="engineDone row"><button className="btn" onClick={close}>取消</button>
      <button className="btn primary" disabled={!valid||value.interval!=='off'&&!value.schedule.trim()} onClick={()=>save(value,initial.current)}>保存项目设置</button></div>
  </dialog>
}

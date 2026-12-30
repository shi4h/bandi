import {useEffect,useRef,useState} from 'react'
import {CheckCircle2,RefreshCw,Settings2,Terminal,X} from 'lucide-react'
import {cliEngines,roleSettings,type RoleSettings,type ToolSettings,type ToolOperation} from '../shared/local'
import {agentRoles} from '../shared/agent'
import {roleSpecs,type AgentRole} from '../shared/roles'
import {RoleAvatar} from './RoleAvatar'
import type {AgentPolicy} from '../shared/agent'
import type {useWorkspace} from './useWorkspace'

type Workspace=ReturnType<typeof useWorkspace>
const commands={Codex:'codex',Antigravity:'agy',Gemini:'gemini'}

type Routes=NonNullable<AgentPolicy['roles']>
/** 渲染角色分工。value 为按职责存储的路由，tools 为已检测客户端，change 回写编辑副本，disabled 锁定编辑，project 指明项目范围。 */
export function RoleRoutes({value,tools,change,disabled,project=false}:{value:Routes;tools:ToolSettings;change:(value:Routes)=>void;disabled?:boolean;project?:boolean}) {
  return <>{(Object.keys(agentRoles) as AgentRole[]).map(role=>{
    const route=value[role]??{engine:'',model:''},label=agentRoles[role]
    const inherited=project?tools.roles[role]:undefined
    const fallback=[inherited?.engine||tools.choice,inherited?.model].filter(Boolean).join(' · ')
    return <section className="modelRoute" key={role}>
      <b className="row"><RoleAvatar role={label} size={25}/>{label}</b>
      <small>{roleSpecs[role].detail}</small>
      <div className="routeFields">
        <label>客户端<select aria-label={label+'客户端'} value={route.engine} disabled={disabled}
          onChange={event=>{
            const engine=event.target.value as typeof route.engine
            const next={...value,[role]:{engine,model:''}}
            if(!engine&&project)delete next[role]
            change(next)
          }}>
          <option value="">{project?'跟随班底':'跟随默认'}{fallback?' · '+fallback:''}</option>
          {cliEngines.map(name=><option key={name} value={name} disabled={!tools.versions[name]}>{name}{!tools.versions[name]?' · 未检测到':''}</option>)}
        </select></label>
        <label>模型 ID<input aria-label={label+'模型 ID'} disabled={disabled||!route.engine} value={route.model}
          maxLength={100} spellCheck={false} placeholder={route.engine?'使用客户端默认模型':'跟随默认模型'}
          onChange={event=>change({...value,[role]:{...route,model:event.target.value}})}/></label>
      </div>
    </section>
  })}</>
}

/** 管理工作台 w（Workspace）的引擎状态。返回工具摘要、打开按钮和设置弹窗；仅在主动选择时保存默认值。 */
export function useEngineSettings(w:Workspace) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [tools,setTools]=useState<ToolSettings>()
  const [roles,setRoles]=useState<RoleSettings>()
  const [routing,setRouting]=useState(false)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const api=window.bandi.tools
  useEffect(()=>{
    if(!api||w.error)return
    let active=true
    api('list').then(value=>{if(active)setTools(value)}).catch(()=>{if(active)setError('读取失败，请重新检测。')})
    return ()=>{active=false}
  },[api,w.error])
  const disabled=loading||w.busy||w.running||!!w.error
  /** 保存 op（ToolOperation，默认引擎、分工或重新检测），返回 Promise<void>。先保存草稿，成功后重读目标。 */
  async function change(op:ToolOperation) {
    if(!api||disabled)return
    setLoading(true)
    setError('')
    try {
      await w.run()
      const next=await api(op)
      setTools(next)
      if(next.busy)return setError('请等待当前问答或验证结束。')
      // run 已保存当前编辑。按原会话号重读最新修订，避免 open 再保存闭包里的旧稿。
      await w.open(undefined,w.data?.chatId)
      if(typeof op==='object') {
        setRoles(undefined)
        dialog.current?.close()
      } else if(op!=='scan'&&w.draft?.engine)w.update({engine:''})
    } catch {setError('未能切换，请检查客户端安装后重新检测。')}
    finally {setLoading(false)}
  }
  const current=roles??tools?.roles
  const valid=roleSettings.safeParse(current)
  /** 从全局设置或侧栏进入分工，routing（boolean）指定首个页签。 */
  function open(routing:boolean) {
    setRoles(undefined)
    setRouting(routing)
    setError('')
    dialog.current?.showModal()
  }
  const button=api&&<button className="row themeBtn" aria-label="设置" onClick={()=>{
    open(false)
  }}>
    <Settings2/>设置</button>
  const panel=api&&<dialog className="engineSettings" ref={dialog} aria-label="AI 引擎设置" onCancel={event=>{if(loading)event.preventDefault()}}>
    <div className="spread"><h2 className="row"><Settings2/>{routing?'班底管理':'AI 引擎设置'}</h2>
      <button className="center" aria-label="关闭设置" disabled={loading} onClick={()=>dialog.current?.close()}><X/></button></div>
    <div className="engineTabs row">
      <button aria-pressed={!routing} disabled={loading} onClick={()=>setRouting(false)}>本机客户端</button>
      <button aria-pressed={routing} disabled={loading||!tools} onClick={()=>setRouting(true)}>模型分工</button>
    </div>
    {routing&&current&&tools?<>
      <p>主会话默认自动分工。输入“Antigravity 开发，Gemini 审核”可指定当前任务的分工，后续补充会沿用这组客户端。</p>
      {tools.choice==='relay'&&<p className="warm">切换到本机客户端后可使用模型分工。</p>}
      <RoleRoutes value={current} tools={tools} disabled={disabled} change={routes=>setRoles({...current,...routes})}/>
      {!valid.success&&<p className="warm" role="alert">请填写客户端支持的模型 ID，例如 gpt-5.4，或留空。</p>}
      <p>项目中的测试和独立复核可在「项目设置」启用。分工仅在本机模式生效。</p>
    </>:<>
    <div className="spread engineHead"><b>已检测的客户端</b>
      <button className="link row" disabled={disabled} onClick={()=>void change('scan')}><RefreshCw/>{loading?'正在更新…':'重新检测'}</button></div>
    <p>项目智能体和个人问答共用默认引擎。可在「模型分工」中为不同角色指定客户端和模型。</p>
    <div className="engineList">{cliEngines.map(name=>{
      const version=tools?.versions[name],active=tools?.choice===name
      return <div key={name} className={'engineRow row'+(active?' chosen':'')}>
        <span className="engineIcon center"><Terminal/></span>
        <div className="flex"><b>{name}</b><div className="small">{commands[name]} · {version?'v'+version:tools?'未检测到':'检测中…'}</div></div>
        {active?<b className="row engineDefault"><CheckCircle2/>默认引擎</b>:
          <button className="btn" disabled={disabled||!version} aria-label={'设为默认 '+name} onClick={()=>void change(name)}>设为默认</button>}
      </div>
    })}</div>
    <p>检测只查询版本。首次使用前，请在终端登录相应客户端。按 Enter 或点击发送时，客户端会按自身配置访问模型，可能计费。</p>
    <div className="spread engineHead"><b>第三方 Codex 中转</b>
      {tools?.choice==='relay'?<b className="engineDefault">已选择</b>:
        <button className="link" disabled={disabled} onClick={()=>void change('relay')}>切换到中转</button>}</div>
    <p>此模式需手动验证四道题。切换模式只保存选项。</p>
    </>}
    {error&&<p role="alert" className="warm">{error}</p>}
    <div className="engineDone row">
      {(routing||roles)&&<button className="btn" disabled={loading} onClick={()=>dialog.current?.close()}>取消</button>}
      {routing||roles?<button className="btn primary" disabled={disabled||!valid.success}
        onClick={()=>{if(valid.success)void change(valid.data)}}>保存分工</button>:
        <button className="btn primary" disabled={loading} onClick={()=>dialog.current?.close()}>完成</button>}
    </div>
  </dialog>
  return {tools,button,panel,manage:()=>open(true)}
}

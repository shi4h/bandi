import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {CheckCircle2,RefreshCw,RotateCcw,Settings2,Sparkles,Terminal,X,Zap} from 'lucide-react'
import {cliEngines,roleSettings,type RoleSettings,type ToolSettings,type ToolOperation} from '../shared/local'
import {ownerRoute} from '../shared/policy'
import {agentRoles} from '../shared/agent'
import {rolePromptLimit,rolePromptText,roleSpecs,type AgentRole} from '../shared/roles'
import {roleMethods} from '../shared/memory'
import {RoleAvatar} from './RoleAvatar'
import {useExitDrafts} from './useExitDrafts'
import './rolePrompt.css'
import type {AgentPolicy} from '../shared/agent'
import type {useWorkspace} from './useWorkspace'

type Workspace=ReturnType<typeof useWorkspace>
const commands={Codex:'codex',Antigravity:'agy',Gemini:'gemini'}
const coreRoles:AgentRole[]=['lead','owner','development','test','review']
const extraRoles:AgentRole[]=['analysis','architect','docs','release']
const modelSuggestions:Record<string,string[]>={
  Codex:['gpt-5.4','gpt-5.3-codex','gpt-5.2','o3'],
  Gemini:['gemini-2.5-pro','gemini-2.5-flash','gemini-3-pro'],
  Antigravity:['gemini-2.5-pro','claude-sonnet-4']
}

type Routes=NonNullable<AgentPolicy['roles']>
type RoutingProps={value:Routes;tools:ToolSettings;change:(value:Routes)=>void;disabled?:boolean;project?:boolean;editPrompt?:(role:AgentRole)=>void}

/** 按本机已检测客户端生成快捷分工预设。fast 为省钱提速档，strong 为全强攻坚档，reset 为全部跟随默认。 */
function buildRolePreset(tools:ToolSettings,mode:'fast'|'strong'|'reset'):Routes {
  const empty={engine:'' as const,model:''}
  if(mode==='reset')return {development:empty,review:empty}
  const has=(name:typeof cliEngines[number])=>!!tools.versions[name]
  const strongEngine:''|typeof cliEngines[number]=has('Codex')?'Codex':has('Gemini')?'Gemini':has('Antigravity')?'Antigravity':''
  const fastEngine:''|typeof cliEngines[number]=has('Gemini')?'Gemini':has('Antigravity')?'Antigravity':has('Codex')?'Codex':''
  const strongModel=strongEngine==='Codex'?'gpt-5.4':strongEngine==='Gemini'?'gemini-2.5-pro':''
  const fastModel=fastEngine==='Gemini'?'gemini-2.5-flash':fastEngine==='Codex'?'gpt-5.2':''
  const strongRoute=strongEngine?{engine:strongEngine,model:strongModel}:empty
  const fastRoute=fastEngine?{engine:fastEngine,model:fastModel}:empty
  if(mode==='fast')return {
    lead:fastRoute,owner:fastRoute,analysis:fastRoute,docs:fastRoute,test:fastRoute,
    development:strongRoute,review:strongRoute,architect:strongRoute,release:fastRoute
  }
  return {
    lead:strongRoute,owner:strongRoute,analysis:strongRoute,docs:strongRoute,test:strongRoute,
    development:strongRoute,review:strongRoute,architect:strongRoute,release:strongRoute
  }
}

/** 渲染角色分工。value（Routes）为分工，tools（ToolSettings）为客户端，change 回写编辑副本，
 * disabled 和 project（可选 boolean）控制锁定和项目范围，editPrompt（可选回调）打开本机成员设置。 */
export function RoleRoutes({value,tools,change,disabled,project=false,editPrompt}:RoutingProps) {
  const hasExtra=extraRoles.some(role=>!!value[role]?.engine||!!value[role]?.model)
  const [showExtra,setShowExtra]=useState(hasExtra)
  const anyLocal=cliEngines.some(name=>!!tools.versions[name])
  const renderRole=(role:AgentRole)=>{
    const route=value[role]??{engine:'',model:''},label=agentRoles[role]
    const inherited=project?(role==='owner'?ownerRoute({lead:value.lead},tools.roles):tools.roles[role]):undefined
    const fallback=[inherited?.engine||tools.choice,inherited?.model].filter(Boolean).join(' · ')
    const setModel=(model:string)=>change({...value,[role]:{...route,model}})
    return <section className="modelRoute" key={role}>
      <div className="spread"><b className="row"><RoleAvatar role={label} size={25}/>{label}</b>
        {editPrompt&&<button className="link" aria-label={'编辑'+label+'提示词'} aria-haspopup="dialog"
          onClick={()=>editPrompt(role)}>提示词</button>}
      </div>
      <small>{roleSpecs[role].detail}</small>
      <div className="routeFields">
        <label>客户端<select aria-label={label+'客户端'} value={route.engine} disabled={disabled}
          onChange={event=>{
            const engine=event.target.value as typeof route.engine
            const next={...value,[role]:{engine,model:''}}
            if(!engine&&project)delete next[role]
            change(next)
          }}>
          <option value="">{project&&role!=='owner'?'跟随班底':'跟随默认'}{fallback?' · '+fallback:''}</option>
          {cliEngines.map(name=><option key={name} value={name} disabled={!tools.versions[name]}>{name}{!tools.versions[name]?' · 未检测到':''}</option>)}
        </select></label>
        <label>模型 ID<input aria-label={label+'模型 ID'} disabled={disabled||!route.engine} value={route.model}
          maxLength={100} spellCheck={false} placeholder={route.engine?'客户端默认':'先选客户端'}
          onChange={event=>setModel(event.target.value)}/></label>
        <select aria-label={label+'模型候选'} disabled={disabled||!route.engine} value=""
          onChange={event=>setModel(event.target.value)}>
          <option value="" disabled>候选</option>
          {modelSuggestions[route.engine]?.map(model=><option key={model} value={model}>{model}</option>)}
        </select>
      </div>
    </section>
  }
  return <>
    {!project&&<div className="rolePresets row" role="group" aria-label="快捷分工预设">
      <small>快捷预设</small>
      <button type="button" className="btn" disabled={disabled||!anyLocal} onClick={()=>change(buildRolePreset(tools,'fast'))}>
        <Zap size={13}/>省钱提速档</button>
      <button type="button" className="btn" disabled={disabled||!anyLocal} onClick={()=>change(buildRolePreset(tools,'strong'))}>
        <Sparkles size={13}/>全强攻坚档</button>
      <button type="button" className="link" disabled={disabled} onClick={()=>change(buildRolePreset(tools,'reset'))}>
        <RotateCcw size={13}/>全部跟随默认</button>
    </div>}
    {coreRoles.map(renderRole)}
    <button type="button" className="link" onClick={()=>setShowExtra(v=>!v)}>
      {showExtra?'收起更多专业角色（需求分析、架构、文档、发布）':'展开更多专业角色（需求分析、架构、文档、发布）'}
    </button>
    {showExtra&&extraRoles.map(renderRole)}
  </>
}

type PromptProps={role:AgentRole;initial:string;disabled:boolean;close:()=>void;save:(prompt:string)=>Promise<boolean>}

/** 为 role（AgentRole）显示实际内置职责，initial（string）是已保存的补充说明。
 * disabled（boolean）限制忙时保存，save 按单个角色提交，close 关闭本次编辑。返回独立模态窗。 */
function RolePromptEditor({role,initial,disabled,close,save}:PromptProps) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [text,setText]=useState(initial)
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const label=agentRoles[role]
  const parsed=rolePromptText.safeParse(text)
  useExitDrafts('decision',()=>Number(text!==initial))
  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])

  /** 只在宿主确认写入后关闭编辑器；服务忙或保存失败时保留输入。 */
  async function submit() {
    if(saving||disabled||!parsed.success)return
    setSaving(true)
    setError('')
    try {
      if(await save(parsed.data))close()
      else setError('请等待当前任务结束后再保存。')
    } catch {setError('未能保存提示词，请重试。')}
    finally {setSaving(false)}
  }
  return <dialog ref={dialog} className="engineSettings rolePromptEditor" aria-labelledby="promptHeading"
    onCancel={event=>{event.preventDefault();if(!saving)close()}}>
    <div className="spread"><h2 id="promptHeading" className="row"><RoleAvatar role={role} size={38}/>{label} · 提示词</h2>
      <button aria-label="关闭提示词设置" className="center" disabled={saving} onClick={close}><X/></button></div>
    <section><h3>内置职责</h3><p>{roleSpecs[role].instructions}</p><p>{roleMethods[role]}</p></section>
    <label className="spread" htmlFor="rolePrompt"><b>补充提示词</b><small>{text.length} / {rolePromptLimit}</small></label>
    <textarea id="rolePrompt" aria-label={label+'补充提示词'} aria-describedby="promptScope" autoFocus disabled={saving}
      maxLength={rolePromptLimit} value={text} rows={6} placeholder="可补充工作方法、检查重点或回复格式。"
      onChange={event=>{setText(event.target.value);setError('')}}/>
    <p id="promptScope">保存后用于本机所有项目的{label}阶段。执行范围和权限由工作台按本轮要求核对。</p>
    {!parsed.success?<p role="alert" className="warm">请移除凭据、控制字符或工作台协议标记。</p>:
      error?<p role="alert" className="warm">{error}</p>:initial&&!parsed.data&&<p role="status">保存后恢复内置提示词。</p>}
    <div className="engineDone row">
      <button className="link row" disabled={saving||!text} onClick={()=>{setText('');setError('')}}><RotateCcw size={14}/>恢复默认</button>
      <button className="btn" disabled={saving} onClick={close}>取消</button>
      <button className="btn primary" disabled={saving||disabled||!parsed.success||parsed.data===initial}
        onClick={()=>void submit()}>{saving?'正在保存…':'保存提示词'}</button>
    </div>
  </dialog>
}

/** 管理工作台 w（Workspace）的引擎状态。返回工具摘要、打开按钮和设置弹窗；仅在主动选择时保存默认值。 */
export function useEngineSettings(w:Workspace) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [tools,setTools]=useState<ToolSettings>()
  const [roles,setRoles]=useState<RoleSettings>()
  const [member,editPrompt]=useState<AgentRole>()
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
  const {prompts,...routes}=current??{}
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
  /** role（可选 AgentRole）来自成员设置按钮。未指定时打开完整班底列表。 */
  function manage(role?:AgentRole) {
    if(role)editPrompt(role)
    else open(true)
  }
  const panel=api&&<><dialog className="engineSettings" ref={dialog} aria-label="AI 引擎设置" onCancel={event=>{if(loading)event.preventDefault()}}>
    <div className="spread"><h2 className="row"><Settings2/>{routing?'班底管理':'AI 引擎设置'}</h2>
      <button className="center" aria-label="关闭设置" disabled={loading} onClick={()=>dialog.current?.close()}><X/></button></div>
    <div className="engineTabs row">
      <button aria-pressed={!routing} disabled={loading} onClick={()=>setRouting(false)}>本机客户端</button>
      <button aria-pressed={routing} disabled={loading||!tools?.choice} onClick={()=>setRouting(true)}>模型分工</button>
    </div>
    {routing&&current&&tools?<>
      <p>主会话默认自动分工。输入“Antigravity 开发，Gemini 审核”可指定当前任务的分工，后续补充会沿用这组客户端。</p>
      {tools.choice==='relay'&&<p className="warm">切换到本机客户端后可使用模型分工。</p>}
      <RoleRoutes value={routes} tools={tools} disabled={disabled} editPrompt={editPrompt}
        change={next=>setRoles({development:current.development,review:current.review,...next,prompts})}/>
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
    {tools?.relayAvailable&&<>
      <div className="spread engineHead"><b>第三方 Codex 中转</b>
        {tools.choice==='relay'?<b className="engineDefault">已选择</b>:
          <button className="link" disabled={disabled} onClick={()=>void change('relay')}>切换到中转</button>}</div>
      <p>此模式需手动验证四道题。切换模式只保存选项。</p>
    </>}
    </>}
    {error&&<p role="alert" className="warm">{error}</p>}
    <div className="engineDone row">
      {(routing||roles)&&<button className="btn" disabled={loading} onClick={()=>dialog.current?.close()}>取消</button>}
      {routing||roles?<button className="btn primary" disabled={disabled||!valid.success}
        onClick={()=>{if(valid.success)void change(valid.data)}}>保存分工</button>:
        <button className="btn primary" disabled={loading} onClick={()=>dialog.current?.close()}>完成</button>}
    </div>
  </dialog>
  {member&&tools&&<RolePromptEditor key={member} role={member} initial={prompts?.[member]??''} disabled={disabled}
    close={()=>editPrompt(undefined)} save={async prompt=>{
      // 只提交目标成员；保留模型分工页尚未保存的路由及主会话草稿。
      const next=await api({kind:'rolePrompt',role:member,prompt})
      if(next.busy)return false
      setTools(next)
      setRoles(previous=>previous&&{...previous,prompts:next.roles.prompts})
      return true
    }}/>}
  </>
  return {tools,button,panel,manage,openSettings:()=>open(false)}
}

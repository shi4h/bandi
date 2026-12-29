import {useEffect,useRef,useState} from 'react'
import {CheckCircle2,RefreshCw,Settings2,Terminal,X} from 'lucide-react'
import {cliEngines,roleSettings,type RoleSettings,type ToolOperation} from '../shared/local'
import {agentRoles} from '../shared/agent'
import type {useWorkspace} from './useWorkspace'

type Workspace=ReturnType<typeof useWorkspace>
const commands={Codex:'codex',Antigravity:'agy',Gemini:'gemini'}

/** 管理工作台 w 的本机引擎状态。返回工具摘要、打开按钮和设置弹窗，检测与本人明确选择分开。 */
export function useEngineSettings(w:Workspace) {
  const dialog=useRef<HTMLDialogElement>(null)
  const {tools,setTools}=w
  const [roles,setRoles]=useState<RoleSettings>()
  const [routing,setRouting]=useState(false)
  const [loading,setLoading]=useState(false)
  const [detecting,setDetecting]=useState(!!window.bandi.tools)
  const [error,setError]=useState('')
  const api=window.bandi.tools
  useEffect(()=>{
    if(!api)return
    // 断线期间不能沿用之前的默认客户端。等待新清单时也不接受另一次选择，以防迟到的结果覆盖新设置。
    setTools(undefined)
    if(w.error)return
    let active=true
    setDetecting(true)
    api('list').then(value=>{if(active)setTools(value)})
      .catch(()=>{if(active)setError('读取失败，请重新检测。')})
      .finally(()=>{if(active)setDetecting(false)})
    return ()=>{active=false}
  },[api,w.error,setTools])
  const disabled=detecting||loading||w.busy||w.sending||w.running||!!w.error
  /** 保存 op（ToolOperation，默认引擎、分工或重新检测），返回 Promise<void>。先保存草稿，成功后重读目标。 */
  async function change(op:ToolOperation) {
    if(!api||disabled)return
    setLoading(true)
    setError('')
    try {
      await w.run()
      const next=await api(op)
      setTools(next)
      if(next.busy)return setError('请等待当前任务或问答结束。')
      // run 已保存当前编辑。按原会话号重读最新修订，避免 open 再保存闭包里的旧稿。
      await w.open(undefined,w.data?.chatId)
      if(typeof op==='object') {
        setRoles(undefined)
        dialog.current?.close()
      } else if(op!=='scan'&&w.draft?.engine)w.update({engine:''})
    } catch {
      // 设置写入后可能丢失回执。先关闭发送能力，避免旧默认值与服务实际选择不一致。
      setTools(undefined)
      setError('未能核实设置，请检查客户端安装后重新检测。')
    }
    finally {setLoading(false)}
  }
  const current=roles??tools?.roles
  const valid=roleSettings.safeParse(current)
  const button=api&&<button className="row themeBtn" aria-label="设置" onClick={()=>{
    setRoles(undefined);setRouting(false);setError('');dialog.current?.showModal()
  }}>
    <Settings2/>设置</button>
  const panel=api&&<dialog className="engineSettings" ref={dialog} aria-label="AI 引擎设置" onCancel={event=>{if(loading)event.preventDefault()}}>
    <div className="spread"><h2 className="row"><Settings2/>AI 引擎设置</h2>
      <button className="center" aria-label="关闭设置" disabled={loading} onClick={()=>dialog.current?.close()}><X/></button></div>
    <div className="engineTabs row">
      <button aria-pressed={!routing} disabled={loading} onClick={()=>setRouting(false)}>本机客户端</button>
      <button aria-pressed={routing} disabled={loading||!tools} onClick={()=>setRouting(true)}>模型分工</button>
    </div>
    {routing&&current&&tools?<>
      <p>主会话默认自动分工。输入“Antigravity 开发，Gemini 审核”可指定当前任务的分工，后续补充会沿用这组客户端。</p>
      {!tools.choice&&<p className="warm">请先在“本机客户端”中选择默认客户端，分工设置不会代你选择。</p>}
      {(Object.keys(agentRoles) as (keyof RoleSettings)[]).map(role=>{
        const route=current[role]??{engine:'',model:''},label=agentRoles[role]
        return <section className="modelRoute" key={role}>
          <b>{label}</b>
          <div className="routeFields">
            <label>客户端<select aria-label={label+'客户端'} value={route.engine} disabled={disabled}
              onChange={event=>setRoles({...current,[role]:{engine:event.target.value,model:''}})}>
              <option value="">跟随默认</option>
              {cliEngines.map(name=><option key={name} value={name} disabled={!tools.versions[name]}>{name}</option>)}
            </select></label>
            <label>模型 ID<input aria-label={label+'模型 ID'} disabled={disabled||!route.engine} value={route.model}
              maxLength={100} spellCheck={false} placeholder={route.engine?'留空使用客户端默认模型':'跟随默认模型'}
              onChange={event=>setRoles({...current,[role]:{...route,model:event.target.value}})}/></label>
          </div>
        </section>
      })}
      {!valid.success&&<p className="warm" role="alert">请填写客户端支持的模型 ID，例如 gpt-5.4，或留空。</p>}
      <p>项目中的测试和独立复核可在“项目设置”启用。</p>
    </>:<>
    <div className="spread engineHead"><b>已检测的客户端</b>
      <button className="link row" disabled={disabled} onClick={()=>void change('scan')}><RefreshCw/>{loading?'正在更新…':'重新检测'}</button></div>
    <p>{detecting?'正在检测本机客户端…':w.clientIssue||'项目智能体和个人问答共用默认引擎。可在“模型分工”中为不同角色指定客户端和模型。'}</p>
    <div className="engineList">{cliEngines.map(name=>{
      const version=tools?.versions[name],active=tools?.choice===name
      return <div key={name} className={'engineRow row'+(active?' chosen':'')}>
        <span className="engineIcon center"><Terminal/></span>
        <div className="flex"><b>{name}</b><div className="small">{commands[name]} · {version?'v'+version:detecting?'检测中…':tools?'未检测到':'待检测'}</div></div>
        {active?<b className="row engineDefault"><CheckCircle2/>默认引擎</b>:
          <button className="btn" disabled={disabled||!version} aria-label={'设为默认 '+name} onClick={()=>void change(name)}>设为默认</button>}
      </div>
    })}</div>
    <p>检测只查询版本。首次使用或登录失效时，请在相应客户端完成登录。发送时会使用客户端自己的配置访问模型，可能计费。</p>
    </>}
    {error&&<p role="alert" className="warm">{error}</p>}
    <div className="engineDone row">
      {(routing||roles)&&<button className="btn" disabled={loading} onClick={()=>dialog.current?.close()}>取消</button>}
      {routing||roles?<button className="btn primary" disabled={disabled||!valid.success}
        onClick={()=>{if(valid.success)void change(valid.data)}}>保存分工</button>:
        <button className="btn primary" disabled={loading} onClick={()=>dialog.current?.close()}>完成</button>}
    </div>
  </dialog>
  return {tools,button,panel,detecting}
}

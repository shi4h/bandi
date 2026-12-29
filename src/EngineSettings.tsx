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
  const generation=useRef(0)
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
    const request=++generation.current
    setTools(undefined)
    setLoading(false)
    if(w.error){setDetecting(false);return}
    // 窗口可能在等待期间重连或卸载。只有本次服务对应的清单可以恢复发送能力。
    setDetecting(true)
    api('list').then(value=>{if(generation.current===request)setTools(value)})
      .catch(()=>{if(generation.current===request)setError('读取失败，请重新检测。')})
      .finally(()=>{if(generation.current===request)setDetecting(false)})
    return ()=>{generation.current++}
  },[api,w.error,setTools])
  const disabled=detecting||loading||w.busy||w.sending||w.running||!!w.error
  // Windows 版本检查独立于资料和项目。仅保存用户决定时锁定弹窗，检查过程中仍可返回原会话继续编辑。
  const locked=loading&&!(window.bandi.nativeRun&&detecting)
  /** 保存默认引擎或分工前先同步草稿。Windows 重扫不更换目标，不能在迟到的回执中重新打开旧会话。 */
  async function change(op:ToolOperation) {
    if(!api||disabled)return
    const request=++generation.current
    const scan=op==='scan'&&!!window.bandi.nativeRun
    setLoading(true)
    setError('')
    try {
      await w.run()
      if(request!==generation.current)return
      // 不用上次版本冒充新结果。用户关闭设置后仍可录入，但必须等当前服务给出有效清单才能发送。
      if(scan){setDetecting(true);setTools(undefined)}
      const next=await api(op)
      if(request!==generation.current)return
      setTools(next)
      if(next.busy)return setError('请等待当前任务或问答结束。')
      if(scan)return
      // run 已保存当前编辑。按原会话号重读最新修订，避免 open 再保存闭包里的旧稿。
      await w.open(undefined,w.data?.chatId)
      if(request!==generation.current)return
      if(typeof op==='object') {
        setRoles(undefined)
        dialog.current?.close()
      } else if(op!=='scan'&&w.draft?.engine)w.update({engine:''})
    } catch {
      // 设置写入后可能丢失回执。先关闭发送能力，避免旧默认值与服务实际选择不一致。
      if(request!==generation.current)return
      setTools(undefined)
      setError('未能核实设置，请检查客户端安装后重新检测。')
    }
    finally {
      if(request===generation.current){setLoading(false);if(scan)setDetecting(false)}
    }
  }
  const current=roles??tools?.roles
  const valid=roleSettings.safeParse(current)
  const button=api&&<button className="row themeBtn" aria-label="设置" onClick={()=>{
    setRoles(undefined);setRouting(false);setError('');dialog.current?.showModal()
  }}>
    <Settings2/>设置</button>
  const panel=api&&<dialog className="engineSettings" ref={dialog} aria-label="AI 引擎设置" onCancel={event=>{if(locked)event.preventDefault()}}>
    <div className="spread"><h2 className="row"><Settings2/>AI 引擎设置</h2>
      <button className="center" aria-label="关闭设置" disabled={locked} onClick={()=>dialog.current?.close()}><X/></button></div>
    <div className="engineTabs row">
      <button aria-pressed={!routing} disabled={loading} onClick={()=>setRouting(false)}>本机客户端</button>
      <button aria-pressed={routing} disabled={loading||!tools} onClick={()=>setRouting(true)}>模型分工</button>
    </div>
    {routing&&current&&tools?<>
      {/* 旧提示沿用了 Mac 的开发权限，Windows 按它点名会被项目队列拒绝。只提示本机能够核对的组合。 */}
      <p>{window.bandi.nativeRun?'在主会话写明项目名和要求，如“展台项目，Codex 开发，Antigravity 复核”。原件开发与独立复核需不同任职，分别勾选同一工作目录。':
        '主会话默认自动分工。输入“Antigravity 开发，Gemini 审核”可指定当前任务的分工，后续补充会沿用这组客户端。'}</p>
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
      <p>{window.bandi.nativeRun?'任务按已确认分工指定的引擎运行。仅同一引擎采用上面的角色模型。请在分工中指定开发、测试与独立复核。':
        '项目中的测试和独立复核可在“项目设置”启用。'}</p>
    </>:<>
    <div className="spread engineHead"><b>已检测的客户端</b>
      <button className="link row" disabled={disabled} onClick={()=>void change('scan')}><RefreshCw/>{loading?'正在更新…':'重新检测'}</button></div>
    <p>{detecting?'正在检测本机客户端…':w.clientIssue||(window.bandi.nativeRun?'个人问答使用默认引擎，项目按任职与分工核对。':
      '项目智能体和个人问答共用默认引擎。可在“模型分工”中为不同角色指定客户端和模型。')}</p>
    <div className="engineList">{cliEngines.map(name=>{
      const version=tools?.versions[name],active=tools?.choice===name
      return <div key={name} className={'engineRow row'+(active?' chosen':'')}>
        <span className="engineIcon center"><Terminal/></span>
        <div className="flex"><b>{name}</b><div className="small">{commands[name]} · {version?'v'+version:detecting?'检测中…':tools?'未检测到':'待检测'}</div></div>
        {active?<b className="row engineDefault"><CheckCircle2/>默认引擎</b>:
          <button className="btn" disabled={disabled||!version} aria-label={'设为默认 '+name} onClick={()=>void change(name)}>设为默认</button>}
      </div>
    })}</div>
    {window.bandi.nativeRun&&<p>项目队列支持 Codex 和 Antigravity。检测到 Gemini 不代表项目步骤可使用它。</p>}
    <p>检测只查询版本。首次使用或登录失效时，请在相应客户端完成登录。发送时会使用客户端自己的配置访问模型，可能计费。</p>
    {window.bandi.nativeRun&&<details className="source"><summary>查询、停止与续接能力</summary>
      <p>Codex 使用本机 app-server。总管和任务回合可请求中断，并在停止时查询当前临时线程。Antigravity 使用独立 ACP，会话只发取消通知并等待终态。</p>
      <p>资料问答和独立复核关闭后只能停止本机接收。无法确认的回合保留待核实，不自动续发。班底不读取私人客户端历史，“接着问”只引用本机已选的上一问和回答。</p>
    </details>}
    </>}
    {error&&<p role="alert" className="warm">{error}</p>}
    <div className="engineDone row">
      {(routing||roles)&&<button className="btn" disabled={loading} onClick={()=>dialog.current?.close()}>取消</button>}
      {routing||roles?<button className="btn primary" disabled={disabled||!valid.success}
        onClick={()=>{if(valid.success)void change(valid.data)}}>保存分工</button>:
        <button className="btn primary" disabled={locked} onClick={()=>dialog.current?.close()}>完成</button>}
    </div>
  </dialog>
  return {tools,button,panel,detecting}
}

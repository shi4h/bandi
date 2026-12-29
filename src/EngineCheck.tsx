import {useLayoutEffect,useState} from 'react'
import {RefreshCw,ShieldCheck} from 'lucide-react'
import type {OrgAnswer,OrgView} from '../shared/org'
import {DecisionPanel} from './DecisionPanel'

type Report=NonNullable<OrgAnswer['engineCheck']>
type Result={report?:Report,error?:string}
const offline='本地服务失联，暂时无法检查引擎。请在连接恢复后重新检测。'
const expired='项目或任职已变化，请返回项目刷新后重新检查。'

/** 仅接受本次请求和当前项目修订对应的检查时间及结果。缺少一款记录也不能按另一款推断可用性。 */
function verify(reply:OrgAnswer,requestId:string,scope:OrgView['scope']):Result {
  if (reply.requestId!==requestId) return {error:'检测回执已过期，请重新检测。'}
  if (reply.error==='OFFLINE') return {error:offline}
  if (reply.error==='SCOPE_DENIED'||reply.error==='REVISION_CONFLICT') return {error:expired}
  const report=reply.engineCheck
  // 失联、出错或部分回执时不保留上一次的步骤和身份。此入口也不处理服务可能附带的工作区快照。
  if (reply.error||!report) return {error:'未取得完整的项目检查结果，请重新检测。'}
  if (report.scopeId!==scope.id||report.revision!==scope.revision) return {error:expired}
  const clients=new Set(report.clients.map(client=>client.engine))
  if (report.clients.length!==2||!clients.has('Codex')||!clients.has('Antigravity')||
    !Number.isFinite(new Date(report.checked).valueOf())) return {error:'检测记录不完整，请重新检测。'}
  return {report}
}

/** 每个步骤只展示确认时指定的引擎。不能从空清单推断可用，也不能把客户端限制当作暂停的唯一原因。 */
function Steps({steps}:{steps:Report['steps']}) {
  return <section className="source engineSteps" aria-label="真实执行受影响的步骤">
    <div className="spread"><b>真实执行受影响的步骤</b><small>本项目 · {steps.length} 项</small></div>
    {!steps.length?<p className="mute">当前项目没有需要引擎执行的已确认步骤。</p>:
      <p className="small">引擎按确认分工时的选择列出。暂停或待核实的步骤仍需另行处理。</p>}
    {steps.map(step=><div key={JSON.stringify([step.taskId,step.version,step.stepId])} className="spread reference"
      data-engine-task={step.taskId} data-engine-step={step.stepId} data-step-engine={step.engine}>
      {/* 初次分工默认用任务名作步骤名。相同时只显示一次，用署名和工作状态区分同名步骤。 */}
      <div className="flex">{step.name}<p className="small">{step.executor} · {step.status} ·{' '}
        {step.name!==step.title&&step.title+' · '}已确认分工 v{step.version}</p></div>
      <span className="pill">{step.engine}</span>
    </div>)}
  </section>
}

/** 分别列出两款客户端的安装版本和限制。只有宿主报告了原生客户端状态才展示本机选择，避免套用旧演练结论。 */
function Findings({report,view}:{report:Report,view:OrgView}) {
  const {scope,posts}=view
  const lead=posts.find(post=>post.id===scope.leadId)
  const time=new Date(report.checked)
  return <div className="choices">
    <div className="engineLead"><b>{scope.name}</b> · 项目负责人　{lead?.name??'待指定'}</div>
    <p className="small">本机检测　<time dateTime={time.toISOString()}>{time.toLocaleString('zh-CN',{hour12:false})}</time> ·
      {report.local?' 查看设置中已登记的客户端':' 仅检查本机命令入口'}</p>
    {report.local?<p className="explain">本机默认 · {report.local.choice||'尚未选择'}。实际执行以各步骤确认的引擎为准。
      安装版本不能证明已登录或已授权。</p>:
      <p className="explain">两款引擎都暂时无法执行这个项目的任务。{window.queueTrial&&'下方工作状态来自本机演练。'}</p>}
    {report.clients.map(client=><section key={client.engine} className="source" data-engine={client.engine}>
      <div className="spread"><b>{client.engine} {client.version}</b><span className={client.status==='已检测'?'pill':'pill a'}>{client.status}</span></div>
      <details open={report.local&&client.status==='未检测到'}><summary>查看 {client.engine} {report.local?'使用限制':'未通过项'}</summary>
        {!report.local&&<p>{client.status==='未检测到'?'请检查工具是否已安装，或命令入口是否可见。':'已发现命令入口，登录状态和权限尚未核实。'}</p>}
        {client.reasons.map((text,index)=><p className="explain" key={index}>{text}</p>)}
      </details>
    </section>)}
    <Steps steps={report.steps}/>
    <div className="scopeNote engineLocal"><ShieldCheck/><div>
      <b>仍可在本机继续</b>
      <p>查看任务与已有记录、保存草稿、调整分工草案。原负责人和已确认分工保持不变。</p>
      <p>{report.local?'这里只复查已登记的程序。安装新客户端后，请先在设置中重新检测。':'模拟结果不能证明真实引擎可用。'}
        检查不发起问答、不发送项目资料，也不会自动切换账号或模型。</p>
    </div></div>
  </div>
}

/** 只读检测与组织操作分开。队列进度可能不改变项目修订号，接到通知立即撤下旧结论，等用户重新检测。 */
function CheckDialog({view,close}:{view:OrgView,close:()=>void}) {
  const {scope}=view
  const [query,recheck]=useState(0)
  const [result,show]=useState<Result>()
  useLayoutEffect(()=>{
    let active=true
    const requestId=crypto.randomUUID()
    show(undefined)
    // 即使旧服务在失联后交回了结果，也不能恢复先前的项目内容。重查只能由用户另发新的只读请求。
    const release=window.bandi.listen(()=>{active=false;show({error:offline})})
    const releaseQueue=window.onQueueChange?.(()=>{
      if (!active) return
      active=false
      show({error:'任务进度可能已变化，请重新检测受影响的步骤。'})
    })
    /** 先等待设置页同一批检测，防止把尚未返回的版本误报为未安装。只读清单不触发额外扫描或切换。 */
    async function check() {
      if(window.bandi.nativeRun&&window.bandi.tools)await window.bandi.tools('list')
      if(!active)return
      // 仍按原项目和修订请求，检测期间若关窗、离开或队列已变化，旧回执不再可用。
      const reply=await window.organization!({op:'engineCheck',requestId,scopeId:scope.id,revision:scope.revision})
      if(active)show(verify(reply,requestId,scope))
    }
    void check().catch(()=>{if(active)show({error:offline})})
    // 每次离开、切换或重新检测先使在途结果失效，弹窗关闭不阻塞联系人和草稿的原有交互。
    return ()=>{active=false;release();releaseQueue?.()}
  },[scope.id,scope.revision,query])
  return <DecisionPanel title="项目引擎检查" busy={false} close={close} error={result?.error}>
    {!result&&<p className="mute" role="status">{window.bandi.nativeRun?'正在核对本机客户端和项目分工，可随时返回项目。':'正在检查本机命令入口和项目分工…'}</p>}
    {result?.report&&<Findings report={result.report} view={view}/>}
    <div className="footer spread">
      <button type="button" className="btn" onClick={close}>返回项目</button>
      <button type="button" className="btn primary" disabled={!result} onClick={()=>recheck(count=>count+1)}>
        <RefreshCw/>重新检测</button>
    </div>
  </DecisionPanel>
}

/** 项目主栏常驻入口。只在本人打开时读取，不复用个人会话的预检或从任职默认值推测实际分工。 */
export function EngineCheck({view,busy}:{view:OrgView,busy:boolean}) {
  const [open,setOpen]=useState(false)
  return <>
    <button type="button" className="btn" disabled={busy} onClick={()=>setOpen(true)}><ShieldCheck/>检查引擎</button>
    {open&&<CheckDialog view={view} close={()=>setOpen(false)}/>}
  </>
}

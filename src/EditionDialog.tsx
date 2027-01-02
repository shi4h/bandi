import {useLayoutEffect,useRef,useState} from 'react'
import {X} from 'lucide-react'
import {allowsGoal,type AgentCommand,type AgentReply,type AgentTask} from '../shared/agent'
import {editionPath,editionStatus,type EditionDecision,type EditionView,type WorkbenchEdition} from '../shared/workbenchDelivery'

function Evidence({edition}:{edition:WorkbenchEdition}) {
  const {plan,criteria,author,files,command,test,review}=edition
  return <section className="deliverSummary">
    <b>方案 v{plan.version} · {plan.body.goal}</b>
    <p>{plan.body.scope}　{plan.body.logic}</p>
    {criteria.map(row=><p key={row.id}>{row.id}　{row.text}</p>)}
    <small>执行 {author} · 尝试 {edition.attempt}</small>
    {edition.modules?.map(module=><details key={module.id}>
      <summary>{module.label} · {module.report.engine}</summary>
      <small>开发尝试 {module.attempt}<br/>产物 {module.version}</small><p>{module.report.text}</p>
    </details>)}
    {!edition.modules&&edition.execution&&<details><summary>开发回报</summary><p>{edition.execution.text}</p></details>}
    {files.map(file=><details key={file.repository+'/'+file.path}>
      <summary>{file.repository} · {file.branch} · {file.path}</summary>
      <small>基线 {file.head}<br/>原件 {file.before||'新增'}<br/>本版 {file.after||'删除'}</small>
    </details>)}
    {command&&<p>测试命令通过　<code>{command}</code><br/>{edition.output}</p>}
    {test&&<p>测试 · {test.engine} {test.model} · {new Date(test.at).toLocaleString()}<br/>{test.text}</p>}
    {review&&<p>审核 · {review.engine} {review.model} · {new Date(review.at).toLocaleString()}<br/>{review.text}</p>}
    {edition.reason&&<strong className="warm">{edition.reason}</strong>}
    {edition.issues.map(issue=><div key={issue.id}>
      <b>#{issue.number} · v{issue.from}　{issue.body}</b>
      <p>开发　{issue.reply||'缺少回应'}<br/>测试　{issue.test||'缺少依据'}<br/>审核　{issue.review||'缺少依据'}</p>
      {issue.resolution?<p>已核销 · {issue.resolution.criterion}　{issue.resolution.note}<br/>
        {issue.resolution.files&&<small>核销版 v{issue.resolution.version} · {issue.resolution.files.join('、')}<br/></small>}<small>{new Date(issue.resolution.at).toLocaleString()}</small></p>:<small>未核销</small>}
    </div>)}
    {edition.returned?.map(issue=><p key={issue.id}>退回 #{issue.number}　{issue.body}</p>)}
    {edition.submittedAt&&<small>提交验收 · {new Date(edition.submittedAt).toLocaleString()}</small>}
    {edition.decidedAt&&<small>{editionStatus[edition.stage]} · {new Date(edition.decidedAt).toLocaleString()}</small>}
  </section>
}

/** 一次只操作刚刚核对的版本。退回只准备原卡草稿，仍由用户确认新方案。 */
export function EditionDialog({task,agent,close,repair,repairMode,started}:{task:AgentTask;repairMode?:boolean;started?:()=>void;agent:(cmd:AgentCommand)=>Promise<AgentReply>;close:()=>void;repair:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [view,setView]=useState<EditionView>()
  const [busy,setBusy]=useState(true)
  const [error,setError]=useState('')
  const [reasons,setReasons]=useState('')
  const change=useRef(0)
  const submitting=useRef(false)
  const edited=useRef(false)
  const [planning,setPlanning]=useState(!!repairMode)
  const current=view?.editions.at(-1)
  const editable=current?.job===task.latest&&!!view&&allowsGoal(view,'return')&&!task.closed&&current.stage!=='accepted'&&current.stage!=='returned'
  const unresolved=current?.issues.filter(issue=>!issue.resolution)??[]
  async function run(decision?:EditionDecision) {
    if(decision&&submitting.current)return
    if(decision)submitting.current=true
    const revision=++change.current
    setBusy(true)
    setError('')
    try {
      const result=await agent({kind:'edition',project:task.project,taskId:task.id,latest:task.latest,
        action:decision&&view&&current?{...decision,edition:current.id,stamp:view.stamp}:{op:'read'}})
      if(decision?.op==='review'&&result.accepted)return close()
      if(!result.edition)throw Error(result.error||'无法核对交付版本。')
      if(planning&&!decision&&!edited.current)setReasons(result.edition.repair?.reasons.join('\n')??'')
      setView(revision===change.current?result.edition:{...result.edition,peer:undefined})
    } catch(err) {
      setError(err instanceof Error?err.message:'无法核对交付版本。')
      setView(undefined)
    } finally {
      if(decision)submitting.current=false
      setBusy(false)
    }
  }
  async function propose() {
    if(!view?.repair||!allowsGoal(view,'repairPlan')||submitting.current)return
    submitting.current=true
    setBusy(true)
    try {
      const result=await agent({kind:'repairPlan',project:task.project,taskId:task.id,latest:task.latest,stamp:view.repair.stamp})
      if(!result.accepted)throw Error(result.error||'无法拟定返修方案。')
      close()
      started?.()
    } catch(err) {
      setView(undefined)
      setError(err instanceof Error?err.message:'请重新核对任务。')
    } finally {
      submitting.current=false
      setBusy(false)
    }
  }
  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    void run()
    return ()=>node.close()
  },[])
  // 变更事件只触发原票据的意见复验。迟到的读回执不能替换当前决定、表单或新版票据。
  useLayoutEffect(()=>window.bandi.onAgentChange?.(async()=>{
    const revision=++change.current
    if(!view?.peer||busy)return
    const result=await agent({kind:'edition',project:task.project,taskId:task.id,latest:task.latest,action:{op:'read'}})
    if(revision!==change.current)return
    if(result.edition?.stamp!==view.stamp||result.edition.peer?.trace!==view.peer.trace)
      setView({...view,peer:undefined})
  }),[busy,view,task,agent])
  const lines=reasons.split('\n').map(line=>line.trim()).filter(Boolean)
  const invalidReasons=!lines.length||lines.length>12||lines.some(line=>line.length>500||!/[\p{L}\p{N}]/u.test(line))
  const title=planning?'继续修复并复验':'核对交付版本'
  const context=view?.repair
  const exhausted=view?.decision?.remainingCalls===0
  return <dialog ref={dialog} className="engineSettings deliverDialog editionDialog" aria-label={title}
    onCancel={event=>{event.preventDefault();if(!busy)close()}}>
    <div className="spread"><h2>{title}</h2><button disabled={busy} aria-label="关闭" onClick={close}><X/></button></div>
    <p>{task.displayTitle??task.title}</p>
    {error&&<p role="alert">{error} <button className="link" disabled={busy} onClick={()=>void run()}>重新核对</button></p>}
    {busy&&<p role="status">正在核对…</p>}
    {view?.decision?.blocker&&view.decision.blocker!==current?.reason&&view.decision.blocker!==view.reviewBlock&&
      <p className="warm">{view.decision.blocker}</p>}
    {planning&&view&&!context&&<p role="alert">当前回合缺少有效返修依据，请核对最新任务与交付版本。</p>}
    {planning&&context&&<>
      <p>{current?'交付版本 v'+current.version+' · '+editionStatus[current.stage]:'本轮没有封存版本'} · 任务未完成</p>
      {context.incomplete&&<strong className="warm">差异采集不完整。请先核对原工作树与文件归属，保留可追溯的基线。复验会重新采集，缺少原件或归属不明的改动仍会阻止签收。</strong>}
      {context.reports.map((report,index)=><details key={index}>
        <summary>{context.reasons[index]}</summary><p>{report}</p>
      </details>)}
      {!!context.criteria.length&&<details><summary>原方案验收项 · {context.criteria.length} 项</summary>
        {context.criteria.map(item=><p key={item.id}>{item.id}　{item.text}</p>)}
      </details>}
      {editable&&<label>退回意见（每行一条）
        <textarea aria-label="退回意见" value={reasons} onChange={event=>{edited.current=true;setReasons(event.target.value)}}/>
      </label>}
      {current?.returned?.map(issue=><p key={issue.id}>退回 #{issue.number}　{issue.body}</p>)}
      <p>退回后不会自动继续。授权拟案将额外调用只读需求分析，带上本轮失败意见和原验收项。确认新方案后才会执行、测试和独立审核，交付仍需本人签收。</p>
      {exhausted&&<p className="warm">调用预算已用尽，请在原任务核对并追加预算。</p>}
      <div className="engineDone row">
        {editable?<button className="btn primary" disabled={busy||invalidReasons}
          onClick={()=>void run({op:'return',reasons:lines})}>确认退回原卡</button>:
          <button className="btn primary" disabled={busy||exhausted||!view||!allowsGoal(view,'repairPlan')} onClick={()=>void propose()}>授权拟定返修方案</button>}
      </div>
    </>}
    {!planning&&<>
    {view&&!current&&<p>已有改动缺少确认方案或封存证据，请在原卡核对范围并重新验证。</p>}
    {current&&<>
      <b>v{current.version} · {current.job===task.latest?editionStatus[current.stage]:'已有后续回合，仅供回看'}</b>
      <Evidence edition={current}/>
      {editable&&view?.peer?.edition===current.id&&<section className="deliverSummary">
        <b>交叉复核 · v{current.version} · {view.peer.engine} {view.peer.model}</b>
        <p>{view.peer.text}</p>
        <small>测试成员的意见仅供参考，仍需独立审核和本人签收。</small>
      </section>}
      {editable&&current.stage==='blocked'&&view?.canReview&&allowsGoal(view,'review')&&<div className="deliverSummary">
        <p>沿用本版文件、开发回执和测试结果，仅发起一次只读审核。通过后仍需提交验收和本人签收。</p>
        <button className="btn primary" disabled={busy||!!lines.length} onClick={()=>void run({op:'review'})}>仅重新独立审核</button>
      </div>}
      {editable&&view?.reviewBlock&&view.reviewBlock!==current.reason&&<p>{view.reviewBlock}</p>}
      {editable&&current.stage==='ready'&&allowsGoal(view,'resolve')&&unresolved.map(issue=>issue.reply&&issue.test&&issue.review?
        <form className="deliverSummary" key={issue.id} onSubmit={event=>{
          event.preventDefault()
          const data=new FormData(event.currentTarget)
          const files=data.getAll('file').map(String)
          void run({op:'resolve',issue:issue.id,criterion:String(data.get('criterion')),note:String(data.get('note')),
            files:files.length?files:undefined})
        }}>
          <label>#{issue.number}　{issue.body}
            <select name="criterion" required defaultValue=""><option disabled value="">选择对应验收条件</option>
              {current.criteria.map(row=><option key={row.id} value={row.id}>{row.id}　{row.text}</option>)}
            </select>
          </label>
          <fieldset><legend>本条涉及的全部文件（不选则下版重新核验）</legend>
            {current.files.map(editionPath).map(path=><label key={path}>
              <input type="checkbox" name="file" value={path}/>{path}
            </label>)}
          </fieldset>
          <textarea name="note" required maxLength={500} aria-label="核销依据" placeholder="写下实际核对结果"/>
          <button className="btn" disabled={busy}>核销 #{issue.number}</button>
        </form>:<p key={issue.id}>#{issue.number} 缺少逐项依据，请退回补充。</p>)}
      {editable&&<>
        <textarea aria-label="退回意见" value={reasons} onChange={event=>setReasons(event.target.value)} placeholder="退回意见，每行一条，最多 12 条，每条 500 字"/>
        <div className="engineDone row">
          <button className="btn" disabled={busy||invalidReasons}
            onClick={()=>void run({op:'return',reasons:lines})}>退回原卡</button>
          {current.stage==='ready'&&allowsGoal(view,'submit')&&<button className="btn primary" disabled={busy||!!unresolved.length||!!lines.length} onClick={()=>void run({op:'submit'})}>提交验收</button>}
          {current.stage==='pending'&&allowsGoal(view,'accept')&&<button className="btn primary" disabled={busy||!!lines.length} onClick={()=>void run({op:'accept'})}>本人签收</button>}
        </div>
      </>}
      {view?.editions.slice(0,-1).reverse().map(edition=><details key={edition.id}>
        <summary>v{edition.version} · {editionStatus[edition.stage]} · 历史记录</summary><Evidence edition={edition}/>
      </details>)}
    </>}
    {view&&allowsGoal(view,'repairPlan')&&!task.closed&&(current?.stage==='returned'||current?.job!==task.latest)&&!task.proposal&&
      <button disabled={busy} className="btn primary" onClick={()=>{if(context)setPlanning(true);else {close();repair()}}}>在原卡拟定返修方案</button>}
    </>}
  </dialog>
}

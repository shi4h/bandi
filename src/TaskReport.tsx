import {useState} from 'react'
import {confirmedLocalCommit} from '../shared/deliveryEvidence'
import {editionStatus} from '../shared/workbenchDelivery'
import {type GoalDecision,verificationStepPrefix,type AgentTask,type Job} from '../shared/agent'
import {MessageBody} from './MessageBody'

const verdicts={off:'未运行',pending:'未完成',pass:'通过',fail:'未通过',unknown:'无法判定'}
const risk={low:'低',medium:'中',high:'高'}

/** 从 job（执行回合 Job）的实际阶段边界提取报告。delivery 为真时仅取交付阶段，偏移无效时返回空串。 */
function reply(job:Job,delivery=false) {
  const boundary=job.deliveryRequest?.offset??job.output.length
  const section=job.replies?.slice().reverse().find(row=>row.role===job.role&&
    (delivery?row.start>=boundary:row.end<=boundary)&&row.end>row.start)
  if(!section||!Number.isInteger(section.start)||!Number.isInteger(section.end)||section.start<0||section.end>job.output.length)return ''
  return job.output.slice(section.start,section.end).trim()
}

/** 判断 job（Job）是否停在交付预检。旧版没有结构化原因，仅根据宿主阶段和调度记录判定。 */
export function deliveryStopped(job:Job) {
  return job.audit?.state!=='verified'&&!!job.confirmedPlan?.delivery&&job.state==='attention'&&!job.deliveryRequest&&
    (!!job.deliveryIssue||!job.verification?.assessment)
}

/** 从 report（string 旧版回执）截取阻塞摘要。仅用于阅读，不据此推断用户授权、目标或可执行操作。 */
function legacyReason(report:string) {
  const detail=report.split(/交付阻塞项[：:＊*\s]*/).at(-1)??''
  const body=detail.replace(/交付预检未通过，请核对目标分支及改动范围。\s*$/,'').trim()
  return (detail===report?body.split('[BLOCKED]').at(-1)?.trim().slice(-300):body.slice(0,300))||'上次预检未通过，请重新核对分支和文件范围。'
}

/** 展示 job（Job）的本机 Git 核验事实。证据优先于历史回执，保留核验时间与独立推送边界。 */
export function DeliveryFacts({job}:{job:Job}) {
  const audit=job.audit
  if(!audit)return null
  const heading={verified:'本地提交已核实',partial:'部分仓库已提交',pending:'尚未核实全部提交',unknown:'缺少可核验的提交证据'}[audit.state]
  return <section className="detailCard" aria-label="本地交付核验">
    <div className="spread"><b>{heading}</b><small>{new Date(audit.checkedAt).toLocaleString()}</small></div>
    {audit.repositories.map(repo=><p key={repo.repository}>{repo.repository==='.'?job.name:repo.repository} · {repo.branch}　
      {repo.commit?<code>{repo.commit}</code>:repo.reason||'待核实'}{repo.dirty?' · 仍有工作区改动':''}</p>)}
    {audit.reason&&<p>{audit.reason}</p>}
    {job.confirmedPlan?.delivery?.branch&&audit.repositories.some(repo=>repo.branch!==job.confirmedPlan?.delivery?.branch)&&
      <p className="warm">目标分支为 {job.confirmedPlan.delivery.branch}，与核验记录不同，请核实。</p>}
    <small>推送状态未核实 · 本次只核对本地 Git</small>
  </section>
}

export function FailureNotice({decision,repair,compact=false}:{decision:GoalDecision;repair?:()=>void;compact?:boolean}) {
  const {failure,actions,blocker}=decision
  if(!failure||decision.stage==='history')return null
  const {remaining,incomplete,reasons}=failure
  const summary=reasons.map(reason=><p key={reason}>{reason}</p>)
  return <div className={'failureNotice'+(compact?' compact':'')}>
    <b className="warm">本轮已停止 · 验收未通过 · 任务未完成</b>
    {compact?<details><summary>{reasons.map(reason=>reason.split(' · ')[0]).join('、')}</summary>{summary}</details>:summary}
    <small>自动返修剩余 {remaining} 次{remaining===0?'（已用尽）':''} · 不会自动继续 · 未交付{incomplete?' · 差异采集不完整，请核对工作树':''}</small>
    {blocker&&(!failure.canRepair||decision.remainingCalls===0)&&<small>{blocker}</small>}
    {repair&&failure.canRepair&&(actions.includes('return')||actions.includes('repairPlan'))&&<button className="btn primary" onClick={repair}>继续修复并复验</button>}
  </div>
}

/** 将 job（方案执行或直接修复回合）汇总到主会话。file（相对路径回调）复用当前工作树预览。
 * retry（可选异步回调）仅在最新未结束任务中重新预检，resume（无参回调）聚焦原任务。返回回报卡。 */
export function TaskReport({job,file,repair,retry,resume,inspectDiff,commit,finish,writeDenied,edition,inspectEdition}:{
  repair?:()=>void;edition?:AgentTask['edition'];inspectEdition?:()=>void;job:Job;file:(path:string)=>void;retry?:()=>Promise<boolean>;
  resume:()=>void;inspectDiff?:()=>void;commit?:()=>void;finish?:()=>Promise<void>|void;writeDenied?:boolean
}) {
  const [busy,setBusy]=useState(false)
  const body=job.confirmedPlan?.body
  const check=job.verification
  const report=reply(job).replace(/^\[READY\]\s*/,'')
  const reviewFailed=job.error?.startsWith('代码审核 · ')||job.error?.startsWith('资料补审 · ')
  const blocked=job.steps.filter(step=>step.id.startsWith(verificationStepPrefix)&&(step.state==='failed'||step.state==='pending')).at(-1)
  const delivery=job.deliveryRequest
  if(confirmedLocalCommit(job.audit,job.confirmedPlan?.delivery))
    return <details className="jobSteps"><summary>原交付记录</summary>{job.error&&<p>{job.error}</p>}<MessageBody text={job.output} file={file}/></details>
  if(deliveryStopped(job)) {
    const target=job.confirmedPlan!.delivery!
    const actions=[target.commit&&job.authorization?.commit&&'提交',target.push&&job.authorization?.push&&'推送'].filter(Boolean).join('并')
    const revoked=!actions||job.deliveryUnclear||job.deliveryIssue?.kind==='revoked'
    const rawReason=job.deliveryIssue?.reason??legacyReason(report||job.output)
    const missingSnapshot=rawReason.includes('缺少完整的原任务文本补丁')
    const needsConflictChoice=rawReason.includes('冲突需要确定业务逻辑')
    const reason=missingSnapshot
      ?'未找到上一轮完整的改动快照（通常是因为上次开发曾中断，或中途手动改动过文件）。建议先继续完成本任务收尾，或点击右上角在编辑器中手动提交。'
      :needsConflictChoice
        ?'任务记录里的改动有重叠，自动合并已暂停。'+(commit?'可以选择文件，按工作区当前内容整份提交。':rawReason)
        :rawReason
    return <section className="detailCard taskReport" aria-label="交付待处理">
      <div className="spread"><b>{revoked?'交付已暂停':commit?'上次自动提交已暂停':'暂时无法自动提交'}</b><small>{target.branch??'当前分支'} · {revoked?'需重新授权':actions}</small></div>
      <p>{revoked?'授权已收紧，请在原任务重新说明交付要求。':reason}</p>
      {(retry||commit)&&<div className="row">
        {commit&&!revoked&&<button className="btn primary" onClick={commit}>选择文件提交</button>}
        {retry&&!commit&&!revoked&&!missingSnapshot&&<button className="btn primary" disabled={busy} onClick={async()=>{
          if(busy)return
          setBusy(true)
          try {await retry()}finally {setBusy(false)}
        }}>{busy?'正在重新检查…':job.deliveryIssue?'重新检查并继续'+actions:'自动处理并继续'+actions}</button>}
        <button className={missingSnapshot?'btn primary':'link'} onClick={resume}>{missingSnapshot?'继续收尾当前任务':needsConflictChoice?'回复保留逻辑':'补充处理要求'}</button>
      </div>}
      <details><summary>完整预检记录</summary><MessageBody text={job.output} file={file}/></details>
    </section>
  }
  const failure=job.decision?.failure
  if(job.decision&&failure&&check)return <section className="detailCard taskReport" aria-label="任务回报">
    <h3>{body?.goal??job.question}</h3>
    {job.decision.stage==='history'?<b>历史回合 · 当时验收未通过 · 已有后续回合</b>:<FailureNotice decision={job.decision} repair={repair}/>}
    {job.error&&<p className="warm">{job.error}</p>}
    <div className="row reportActions">
      {inspectEdition&&<button className="btn" onClick={inspectEdition}>核对交付版本</button>}
      {inspectDiff&&<button className="btn" onClick={inspectDiff}>查看改动差异</button>}
    </div>
    <details><summary>查看报告</summary>
      <p>测试{verdicts[check.checks.test]} · 审核{verdicts[check.checks.review]} · 已自动返修 {check.attempt} 次</p>
      {body&&<p>原验收项　{body.acceptance}</p>}
      <MessageBody text={job.output} file={file}/>
    </details>
  </section>
  const passed=job.decision?job.decision.outcome==='验证通过':!writeDenied&&check?.verified&&check.checks.test==='pass'&&check.checks.review==='pass'
  const unknown=job.decision?job.decision.outcome==='需核实':check?.checks.test==='unknown'||check?.checks.review==='unknown'
  const status=edition==='history'?editionStatus.history:unknown?'验证结果需核实 · 任务未完成':edition?(passed&&edition==='ready'?'验证通过 · 待核对':editionStatus[edition]):job.state==='ended'?passed?'验证通过 · 待验收':'执行结束 · 待核验':'执行未完成 · 需要核实'
  return <section className="detailCard taskReport" aria-label="任务回报">
    <div className="spread"><b>{status}</b>{check?.assessment&&<small>风险{risk[check.risk]} · 返修 {check.attempt} 次</small>}</div>
    {job.error&&(!job.decision||job.decision.stage==='history')&&<div role="alert" className="warm">
      <b>{reviewFailed?'审核中断'+(check?.checks.test==='pass'?' · 测试已通过':''):'执行中断'}{!delivery?' · 未发起交付':''}</b>
      <p>{job.error}</p>
      {reviewFailed&&<p>{edition==='blocked'&&inspectEdition?'请打开「核对交付版本」，查看独审条件或退回原卡。':'请在项目设置核对「代码审核」客户端和原回合记录。'}</p>}
    </div>}
    <h3>{body?.goal??job.question}</h3>
    <b>{job.confirmedPlan?.delivery?'交付预检':job.role+'反馈'}</b>
    {report?<MessageBody text={report.slice(0,1200)+(report.length>1200?'…':'')} file={file}/>:<p>未取得独立的执行报告，请查看回合记录。</p>}
    {!!check?.files.length&&<p>涉及文件　{check.files.slice(0,5).join('、')}{check.files.length>5?' 等':''}</p>}
    {job.added!==undefined&&job.removed!==undefined&&<p>本轮差异　+{job.added}　−{job.removed}</p>}
    {check?.incompleteDiff&&<p>差异采集不完整，请核对工作树。</p>}
    <p><b>验证　</b>{check?.assessment?'测试'+verdicts[check.checks.test]+' · 审核'+verdicts[check.checks.review]:'尚无验证结论'}</p>
    {!passed&&blocked&&<p className="warm">{blocked.title}　{blocked.detail?.slice(0,300)}</p>}
    {check?.exemption&&<p>{check.exemption}</p>}
    {check?.reasons.length?<p>风险依据　{check.reasons.join('、')}</p>:null}
    {body&&(body.acceptance.length>160?<details><summary>如何自测 · 原方案验收方法</summary><p>{body.acceptance}</p></details>:
      <p><b>如何自测　</b>{body.acceptance}</p>)}
    {!body&&job.repair&&<p><b>如何自测　</b>按原问题的步骤重试，再核对正常输入与异常输入的结果。</p>}
    {check?.files.some(path=>/migrat|[.]sql$/i.test(path))&&<p>数据库迁移　涉及迁移文件，目标环境执行情况待核实。</p>}
    {retry&&job.audit?.state==='partial'&&!!job.audit.remaining.length&&job.confirmedPlan?.delivery?.commit&&!job.confirmedPlan.delivery.push&&
      <button className="btn primary" disabled={busy} onClick={async()=>{
        setBusy(true)
        try {await retry()}finally {setBusy(false)}
      }}>仅继续提交剩余 {job.audit.remaining.length} 个仓库</button>}
    <p><b>交付　</b>{delivery?'已请求客户端执行「'+delivery.actions+'」，请核对回执。':'本轮未调度自动交付。'}</p>
    {delivery&&<p>客户端回执　{reply(job,true).slice(0,500)||'暂未取得，请核实实际状态。'}</p>}
    {job.confirmedPlan?.delivery&&!delivery&&!check?.assessment&&<p className="warm">请核对预检中的分支、文件范围和阻塞项。</p>}
    {(inspectDiff||commit||finish||inspectEdition)&&<div className="row reportActions">
      {commit&&<button className="btn primary" disabled={busy} onClick={commit}>提交代码</button>}
      {inspectDiff&&<button className="btn" disabled={busy} onClick={inspectDiff}>查看改动差异</button>}
      {inspectEdition&&<button className="btn primary" onClick={inspectEdition}>核对交付版本</button>}
      {!edition&&finish&&<button className="btn" disabled={busy} onClick={async()=>{
        if(busy)return
        setBusy(true)
        try {await finish()}finally {setBusy(false)}
      }}>标记完成</button>}
    </div>}
    {job.output&&<details><summary>完整执行与验证记录</summary><MessageBody text={job.output} file={file}/></details>}
  </section>
}

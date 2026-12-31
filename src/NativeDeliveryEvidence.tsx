import type {DeliveryEdition,DeliveryPart,DeliveryStage,DeliveryTest} from '../shared/nativeDelivery'
import {ReviewTime} from './ReviewPanelEvidence'

export const deliveryStages:Record<DeliveryStage,string>={
  writing:'等待写入回执',testing:'等待测试',reviewing:'等待独立复核',ready:'待核对提交',pending:'待本人验收',
  returned:'已退回',accepted:'已验收',stale:'依据已变化',rejected:'操作未通过',unknown:'结果待核实',undone:'已撤销写入'
}
const checks:Record<DeliveryTest['status'],string>={
  waiting:'尚未决定',allowed:'已许可，等待回执',refused:'未许可',passed:'检查通过',failed:'检查未通过',
  unknown:'结果待核实',expired:'许可已失效'
}
type Details={row:DeliveryEdition;resolve?:(issue:string)=>void;busy?:boolean}

/** 四个时点来自不同的宿主记录。未上报时保留缺口，尤其不能把未知用量当成零消耗。 */
function Times({part}:{part:DeliveryPart}) {
  const moments=[['投递',part.submittedAt],['启动',part.startedAt],['首响',part.firstAt],['结束',part.endedAt]]
  return <div className="deliveryPair">{moments.map(([label,at])=><div key={label}>
    {label}　{at?<ReviewTime at={at}/>:'未取得回执'}
  </div>)}</div>
}

/** 回报与输入按实际工作编号和尝试展示。上游的启动回执与消耗不能记给跟随它的审核人。 */
function Results({parts}:{parts:DeliveryPart[]}) {
  return <section className="deliverySection deliveryFile" aria-label="各步骤实际回报">
    <b>各步骤实际回报 · {parts.length} 项</b>
    {parts.map(part=><details key={part.attemptId}>
      <summary>{part.title} · {part.executor} · {part.engine} · {part.tokens===undefined?'用量未知':part.tokens+' token'}</summary>
      <p className="small">{part.model||'客户端默认模型'} · 尝试 {part.attemptId}</p>
      <Times part={part}/>
      <details><summary>核对本步输入</summary><pre>{part.input}</pre></details>
      <pre>{part.answer}</pre>
    </details>)}
  </section>
}

/** 测试回执显示命令、标准输入和实测结果。只检查了语法等有限内容时明确展示原范围，避免被当作完整项目通过。 */
function Test({check}:{check:DeliveryTest}) {
  return <section className="deliverySection deliveryChecks deliveryFile" aria-label="本版测试">
    <b>本版测试 · {checks[check.status]}</b>
    <p>{check.description}</p>
    {check.output&&<pre>{check.output}</pre>}
    <details>
      <summary>命令、标准输入与决定时间</summary>
      <p>申请　<ReviewTime at={check.requestedAt}/></p>
      {check.decidedAt&&<p>决定　<ReviewTime at={check.decidedAt}/></p>}
      {check.finishedAt&&<p>结束　<ReviewTime at={check.finishedAt}/> · 退出码 {check.exitCode??'未知'}</p>}
      <pre>{check.command}</pre>
      <p>标准输入</p><pre>{check.input}</pre>
    </details>
  </section>
}

/** 保留开发、受限测试、交接和原始复核结论。撤销只针对本次文件写入，过去发生的命令和外发仍须可追溯。 */
function Changes({row}:{row:DeliveryEdition}) {
  const {review,undo}=row
  return <>
    <section className="deliverySection deliveryFile" aria-label="本次修改">
      <b>{row.writer} · {row.rootName} · {row.writtenAt?'已实际写入':row.approvedAt?'已许可，写入待核实':'未获写入许可'}</b>
      {row.explanation&&<p>{row.explanation}</p>}
      <details open><summary>核对文件差异</summary><pre>{row.patch}</pre></details>
      <details><summary>批准时间、基线及原件摘要</summary>
        {row.approvedAt&&<p>许可　<ReviewTime at={row.approvedAt}/></p>}
        {row.writtenAt&&<p>读回核实　<ReviewTime at={row.writtenAt}/></p>}
        <pre>{'基线 '+row.head+'\n原件 SHA-256 '+row.before+'\n批准目标 SHA-256 '+row.after}</pre>
      </details>
      {undo&&<p>撤销 · {undo.status==='succeeded'?'已核实恢复':'结果待核实'} · <ReviewTime at={undo.approvedAt}/></p>}
    </section>
    {row.checks?<Test check={row.checks}/>:<p className="warm">没有本版测试回执。</p>}
    <section className="deliverySection deliveryFile" aria-label="独立复核">
      <b>独立复核{review?' · '+review.reviewer:''}</b>
      {/* 同版补复核不产生新开发版。失败和拒绝仍留在原件下，避免用户把两次授权当成一次。 */}
      {row.previousReviews?.map(prior=><details key={prior.attemptId} className="priorReview">
        <summary>此前复核 · {prior.reviewer} · <ReviewTime at={prior.at}/></summary>
        <p>{prior.failure} 交接记录见原步骤的执行记录。</p>
        {prior.finishedAt&&<p>原回合结束　<ReviewTime at={prior.finishedAt}/></p>}
      </details>)}
      {review?<>
        <p>{review.decision==='approved'?'已许可交接':review.decision==='expired'?'交接许可失效':'拒绝交接'} · <ReviewTime at={review.at}/></p>
        {review.materials&&<details><summary>交接材料全文</summary><pre>{review.materials}</pre></details>}
        {review.text?<pre>{review.text}</pre>:!review.failure&&<p className="warm">没有本次复核结论。</p>}
      </>:<p className="warm">{row.reviewRequired?'尚未完成本次独立复核。':'本版分工未安排独立复核。'}</p>}
    </section>
  </>
}

/** 历史意见保持原版状态。每条核实仅对应当前交付版已查验的成果，历史区不传决定回调。 */
export function NativeDeliveryEvidence({row,resolve,busy}:Details) {
  return <>
    <p>交付人　{row.owner} · 整理于 <ReviewTime at={row.createdAt}/></p>
    {row.submittedAt&&<p>已提交　<ReviewTime at={row.submittedAt}/></p>}
    {row.decidedAt&&<p>{deliveryStages[row.stage]}　<ReviewTime at={row.decidedAt}/></p>}
    {row.reason&&<p className="warm">{row.reason}</p>}
    {!!row.returned?.length&&<section className="deliverySection opinions">
      <b>本版退回意见</b>
      {row.returned.map(issue=><p key={issue.id}>#{issue.number}　{issue.body}</p>)}
      <p className="small">在原任务重新确认分工。若修改了文件，请先更新原目录档案。</p>
    </section>}
    {row.patch&&<Changes row={row}/>}
    {!!row.parts?.length&&<Results parts={row.parts}/>}
    {!!row.issues.length&&<section className="deliverySection opinions" aria-label="前版退回意见">
      <b>前版退回意见 · {row.issues.filter(issue=>!issue.resolvedAt).length} 项待核对</b>
      {row.issues.map(issue=><div key={issue.id} className="spread">
        <p>#{issue.number}　{issue.body}</p>
        {issue.resolvedAt?<small>已核实　<ReviewTime at={issue.resolvedAt}/></small>:
          resolve&&<button type="button" className="btn" disabled={busy}
            onClick={()=>resolve(issue.id)}>已核实第 {issue.number} 项</button>}
      </div>)}
    </section>}
  </>
}

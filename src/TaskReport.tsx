import type {Job} from '../shared/agent'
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

/** 将 job（方案执行回合）汇总到主会话。file（相对路径回调）复用当前工作树预览，客户端报告与宿主结论分别标注。 */
export function TaskReport({job,file}:{job:Job;file:(path:string)=>void}) {
  const body=job.confirmedPlan!.body
  const check=job.verification
  const report=reply(job)
  const delivery=job.deliveryRequest
  const passed=check?.verified&&check.checks.test==='pass'&&check.checks.review==='pass'
  const status=job.state==='ended'?passed?'验证通过 · 待验收':'执行结束 · 待核验':'执行未完成 · 需要核实'
  return <section className="detailCard taskReport" aria-label="任务回报">
    <div className="spread"><b>{status}</b>{check?.assessment&&<small>风险{risk[check.risk]} · 返修 {check.attempt} 次</small>}</div>
    <h3>{body.goal}</h3>
    <b>{job.role}反馈</b>
    {report?<MessageBody text={report.slice(0,1200)+(report.length>1200?'…':'')} file={file}/>:<p>未取得独立的执行报告，请查看回合记录。</p>}
    {!!check?.files.length&&<p>涉及文件　{check.files.slice(0,5).join('、')}{check.files.length>5?' 等':''}</p>}
    {job.added!==undefined&&job.removed!==undefined&&<p>本轮差异　+{job.added}　−{job.removed}</p>}
    {check?.incompleteDiff&&<p>差异采集不完整，请核对工作树。</p>}
    <p><b>验证　</b>{check?.assessment?'测试'+verdicts[check.checks.test]+' · 审核'+verdicts[check.checks.review]:'尚无验证结论'}</p>
    {check?.exemption&&<p>{check.exemption}</p>}
    {check?.reasons.length?<p>风险依据　{check.reasons.join('、')}</p>:null}
    <p><b>如何自测　</b>{body.acceptance}</p>
    <p><b>交付　</b>{delivery?'已请求客户端执行「'+delivery.actions+'」，请核对回执。':'本轮未调度自动交付。'}</p>
    {delivery&&<p>客户端回执　{reply(job,true).slice(0,500)||'暂未取得，请核实实际状态。'}</p>}
    {job.output&&<details><summary>完整执行与验证记录</summary><MessageBody text={job.output} file={file}/></details>}
  </section>
}

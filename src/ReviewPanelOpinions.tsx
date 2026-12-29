import type {ReviewEdition,ReviewIssue} from '../shared/review'
import {ReviewTime} from './ReviewPanelEvidence'

type Props={edition:ReviewEdition,resolve?:(item:ReviewIssue['item'])=>void,disabled?:boolean}

/** 仅本版未测试时的首项可凭两仓列对照办理。其他情况仍由本版测试和独立复核共同证明。 */
function canCheck(edition:ReviewEdition,issue:ReviewIssue) {
  return issue.verified||issue.item==='01'&&edition.stage==='testing'&&!!edition.columnCheck&&!edition.test
}

/** 将核对当时的列对照与后续整版测试、独立回执并列，避免把回复或已核对误解成整版已具备提交资格。 */
function basis(edition:ReviewEdition,issue:ReviewIssue) {
  if(edition.stage==='stale')return '旧依据已失效，仅保留此前记录'
  if (!edition.test) return '缺少本版测试回执'
  if (!edition.session?.passed) return '尚无通过的本版独立复核'
  if (!issue.verified) return '本版证据尚未核实此项'
  return '测试 '+edition.test.attemptId.slice(0,8)+' · 复核回执 '+edition.session.receiptId.slice(0,8)
}

/** 用稳定意见编号关联退回和回应，默认展开未解决项。历史、失效或未取得可用依据的版本只展示事实。 */
export function Issues({edition,resolve,disabled}:Props) {
  if (!edition.issues.length) return null
  return <section className="opinions" aria-label="退回意见">
    <div className="spread"><b>退回意见</b>
      {resolve&&<small>{edition.issues.filter(issue=>!issue.resolvedAt).length} 项待核对</small>}</div>
    {edition.issues.map(issue=><details key={issue.item} open={!issue.resolvedAt}>
      <summary>意见 {issue.item}　{issue.title} · {edition.stage==='stale'?'已失效':issue.resolvedAt?'已核对':'待核对'}</summary>
      <p>本版回应　{issue.reply||'尚未回应'}</p>
      {issue.item==='01'&&edition.columnCheck&&<p>本版列对照　前端首行 {edition.columnCheck.front} · 服务约定 {edition.columnCheck.agreement}</p>}
      <p className="mute">对应依据　{basis(edition,issue)}</p>
      {issue.resolvedAt?<p className="small">核对时间　<ReviewTime at={issue.resolvedAt}/></p>:
        resolve&&canCheck(edition,issue)&&<div className="row decisions">
          <button className="btn" type="button" disabled={disabled}
            onClick={()=>resolve(issue.item)}>核对意见 {issue.item}</button>
        </div>}
    </details>)}
  </section>
}

/** 专用导出首版只支持两项固定补测意见。其他演练继续保留原文输入，避免可编辑却不提交的假象。 */
export function ReturnDraft({login,reason,edit,disabled,fixed}:{
  login:boolean,reason:string,edit:(value:string)=>void,disabled:boolean,fixed?:boolean
}) {
  return <section className="deliveryReturn">
    <b>退回给原任务的交付负责人</b>
    {!login&&<><p>01　核对电话与房间列顺序。</p><p>02　补充房间号为空的测试。</p></>}
    {!fixed&&<label>{login?'退回原因':'补充说明（选填）'}
      <textarea value={reason} maxLength={300} disabled={disabled} rows={3}
        onChange={event=>edit(event.target.value)}/></label>}
    <p className="small">本版记录保留，下一版需要重新核对证据并单独验收。</p>
  </section>
}

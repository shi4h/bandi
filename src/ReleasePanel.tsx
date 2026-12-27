import type {Acceptance} from './useAcceptance'
import type {PreviewProps} from './useRevision'

type RecordProps={work:PreviewProps['work'];acceptance:Acceptance}
type DecisionProps=RecordProps&{author:string;busy:boolean}
type Preview=NonNullable<Acceptance['preview']>
const results={
  succeeded:'导出成功',failed:'导出失败，请重新选择目标',changed:'目标已变化，请重新选择',
  cancelled:'已取消导出，未写入文件',unknown:'导出结果待核实，请重新打开文档查看记录'
}

/** 验收记录不受导出状态影响。仅显示已登记的文件名，完整路径只在写入前由当前窗口核对。 */
export function ReleaseRecord({work,acceptance:a,busy}:RecordProps&{busy:boolean}) {
  const {review,lastExport:last}=work
  // 没有确认回执时不能用上次成功来证明这一笔也成功，系统选框取消也不代表发生过写入。
  // 已查到待核实预留时显示该笔文件名。回执尚未查到时，不能把上一份成功文件误标为本次目标。
  const recorded=last?.state==='unknown'
  const result=recorded?'导出结果待核实，请核对原位置的文件。':
    a.unknown?results.unknown:a.notice||(!a.error&&last&&results[last.state])
  return <section aria-label="验收记录" className="releaseRecord">
    <p><b>任务已完成</b> · 交付负责人 {a.owner}
      {review?.acceptedAt&&<> · {new Date(review.acceptedAt).toLocaleString()}</>}
      {review?.reviewId&&<> · 验收编号 {review.reviewId.slice(0,8)}</>}</p>
    {result&&<p role="status" className={a.unknown||(!a.notice&&last&&['failed','changed'].includes(last.state))?'warm':''}>
      {result}
      {(!a.unknown||recorded)&&!a.notice&&last&&<> · v{last.version} · <bdi>{last.name}</bdi>
        {recorded&&<> · 导出编号 {last.exportId.slice(0,8)}</>}
        {last.size!==undefined&&<> · {last.size} 字节</>}</>}
      {a.canReveal&&<button className="link" disabled={busy} onClick={a.reveal}>打开位置</button>}
    </p>}
    {a.unknown&&last?.recovery&&<p className="warm excerpt">
      若原文件不在原位，请到同一目录下的 <bdi>{last.recovery}</bdi> 文件夹核对“原件.md”。请勿重复覆盖。
    </p>}
    {a.revealError&&<p role="alert" className="warm">{a.revealError}</p>}
  </section>
}

/** 保留未决条目的原意见，防止用户把允许保留的事项误认为已经解决。验收本身不会写文件。 */
function AcceptanceDetails({work,author,acceptance:a}:Omit<DecisionProps,'busy'>) {
  const items=work.history?.items??[]
  const pending=items.filter(item=>item.decision==='pending')
  return <div className="flex">
    <b>验收核对 · 文档 v{work.document?.version} · 作者 {author} · 交付负责人 {a.owner}</b>
    <p>已解决 {items.length-pending.length} 条 · 保留待确认 {pending.length} 条</p>
    {!!pending.length&&<div className="choices warm">
      {pending.map(item=><p className="excerpt" key={item.id}>意见 {item.id} · {item.text}</p>)}
    </div>}
    <p className="small">验收后正文与核对决定只读。导出文件需另行确认。</p>
  </div>
}

/** 路径只从本次系统选择回执读取。完整展示目标、旧文件大小和将写入的字节数，覆盖须另行明确同意。 */
function ExportDetails({preview:p}:{preview:Preview}) {
  return <div className="flex">
    <b>导出预览 · 文档 v{p.version} · Markdown · UTF-8 · {p.bytes} 字节</b>
    <div className="choices excerpt"><bdi>{p.path}</bdi></div>
    {p.exists?<p className="warm">覆盖已有文件 · 原文件 {p.size} 字节，覆盖后无法撤销。</p>:
      <p className="mute">新建文件 · 确认后写入本版正文。</p>}
  </div>
}

/** 两次决定各有独立的取消和确认入口。在原文档旁完成核对，避免看不到作者、原件与本版反馈。 */
export function ReleaseDecision({work,author,acceptance:a,busy}:DecisionProps) {
  const {preview}=a
  const confirm=preview?(preview.exists?'确认覆盖':'确认导出'):'确认验收'
  const enabled=preview?a.canExport:a.canAccept
  return <section className="footer spread releaseDecision" aria-label={preview?'导出预览':'验收核对'}>
    {preview?<ExportDetails preview={preview}/>:<AcceptanceDetails work={work} author={author} acceptance={a}/>}
    <div className="row">
      <button className="btn" disabled={busy} onClick={a.cancel}>{preview?'取消导出':'取消验收'}</button>
      <button className={preview?.exists?'btn overwrite':'btn primary'} disabled={busy||!enabled}
        onClick={a.confirm}>{confirm}</button>
    </div>
  </section>
}

import {useRef,useState} from 'react'
import {FileText} from 'lucide-react'
import {DocumentVerification} from './CodexVerification'
import type {TaskStatus} from '../shared/local'
import {DecisionPanel,useDecision,type Workspace} from './DecisionPanel'
import {Comparison,DocumentEditor,Opinions} from './DocumentReview'
import {useRevision,type PreviewProps} from './useRevision'
import {useAcceptance,type Acceptance} from './useAcceptance'
import {ReleaseDecision,ReleaseRecord} from './ReleasePanel'

type Work=NonNullable<TaskStatus['work']>
type Props={workspace:Workspace;work:Work;close:()=>void;update:(next:TaskStatus)=>void}
const labels={ready:'待执行',unknown:'待核实',failed:'执行失败',submitted:'初稿未保存'}
const notices={
  ready:'任务已受理，尚未生成初稿。',
  unknown:'未取得可靠的执行回执，未重新启动。',
  failed:'执行失败，保留原任务与执行记录。',
  submitted:'首版保存失败。重新保存只使用已有结果，不会再次执行任务。'
}

/** 只显示 work 原任务记录的接收方及模型。重载后即使改了默认客户端，也不以新设置覆盖原投递记录。 */
function routeName(work:Work) {
  if(work.native)return '本机 Codex · '+work.model
  if(work.live)return 'Codex · 第三方 HTTP 文档生成'
  return work.trial?'Codex · 第三方 HTTP 验证':'本机模拟'
}

/** 受理后只查看这项任务。仅完整落库的版本可以打开预览，候选正文和中断片段都不能代替首版。 */
export function WorkPanel({workspace:w,work,close,update}:Props) {
  const {request,error}=useDecision(w)
  const {document,confirmationId,state}=work
  // 内容无法核实时，反复保存同一份候选也不能补足依据。
  // 试验预留后可能恰好过期，明确未启动也不允许重新入队。避免“待执行”暗示系统会自动重发。
  const unstarted=(work.trial||work.live)&&state==='ready'
  const canSave=state==='submitted'&&!work.reason&&!document
  /** 使用原确认回执重试本地保存，失败继续保留当前任务，不回到再次派发入口。 */
  async function publish() {
    if (w.busy || !canSave) return
    const result=await request({op:'task.publish',confirmationId})
    if (result?.status?.work?.confirmationId===confirmationId) update(result.status)
  }
  // 退回后重做可能失败或失联，原来已保存的版本仍然可以阅读。
  if (document) return <DocumentPanel workspace={w} work={work} document={document} close={close} update={update}/>
  return <DecisionPanel title="任务状态" close={close} busy={w.busy} error={error}>
    <div className="choices">
      <div className="spread"><span>{w.data?.scope} · {routeName(work)}</span><span className="pill a">{unstarted?'未启动':labels[state]}</span></div>
      <div className="reviewBox">
        <h3 className="excerpt">{work.goal}</h3>
        <div className="pair"><span className="field">验收条件</span><span className="excerpt">{work.criteria}</span></div>
      </div>
      <p className={work.reason?'warm':'explain'}>{unstarted?work.native?'未启动本机 Codex，保留原任务，不会自动重发。':
        '未启动模型。本次验证保留原记录，不会自动重发。':work.reason||notices[state]}</p>
    </div>
    {canSave&&<div className="footer row"><span className="flex"/>
      <button className="btn primary" disabled={w.busy} onClick={publish}>重新保存初稿</button></div>}
  </DecisionPanel>
}

type Reading={index:number;text?:string;canceled?:boolean}
type Revision=ReturnType<typeof useRevision>

/** 版本入口只读。查看旧版时仍保留原版作者、摘要和来源，不显示可误操作的确认按钮。 */
function DocumentPanel(props:PreviewProps) {
  const {workspace:w,work,document:doc}=props
  const {history}=work
  const r=useRevision(props)
  const a=useAcceptance(props,r)
  const deciding=a.checking||!!a.preview
  const title=doc.version===1?'首版文档':'文档预览'
  const author=doc.author==='user'?'人工修订':doc.author===w.data?.botId?w.data.bot:doc.author
  // 重做时保留上次交付版本，不能用未保存结果冒充下一版。
  const label=history&&!r.current?'历史版本':a.accepted?'已验收':history?.returned?'已退回':'待验收'
  // 核对决定时锁住所见版。Esc 先放弃当前决定，不关闭带有未保存内容的面板。
  return <DecisionPanel title={title} close={a.cancel} busy={w.busy} error={r.error||a.error}>
    <div className="spread versionBar">
      <span>{w.data?.scope} · {author} · {routeName(work)}</span>
      {history&&<div className="row">
        <select aria-label="文档版本" value={doc.version} disabled={w.busy||!!r.change||deciding}
          onChange={e=>r.view(Number(e.target.value))}>
          {Array.from({length:history.latest},(_,i)=><option value={i+1} key={i}>v{i+1}</option>)}
        </select>
        {doc.parentVersion!==null&&!r.change&&<button className="link" disabled={w.busy||deciding}
          onClick={()=>r.comparing?r.setComparing(false):r.view(doc.version,true)}>
          {r.comparing?'返回正文':'与父版比较'}</button>}
        <button className="link" disabled={w.busy||deciding} onClick={()=>r.view()}>查看最新版</button>
      </div>}
      <span className={a.accepted?'pill accepted':'pill a'}>文档 v{doc.version} · {label}</span>
    </div>
    {r.current&&(work.reason||work.state!=='submitted')&&
      <p className="warm" role="status">{work.reason||notices[work.state]}</p>}
    {r.current&&history?.retrySave&&<p className="warm" role="status">新版未保存，重试只会保存已有结果。</p>}
    {/* 退回内容只有标明区域角色才可供键盘与辅助技术定位，避免核对范围和正文混在一起。 */}
    {work.live&&r.current&&history?.returned&&history.canRedo&&<section className="reviewBox" aria-label="重新交付范围">
      {work.native?<NativeRedo work={work} reason={r.redoReason}/>:
        <p className="warm">重选原件并重新交付会向原第三方中转发送一次。HTTP 明文可能暴露密钥和内容，可能计费。</p>}
      <p>{work.goal} · {work.criteria}</p>
      <details><summary>核对选中回答、原件、退回版本和修改意见</summary>
        <p className="excerpt">{work.message}</p>
        {doc.sources.map((ref,i)=><p key={i}>[{i+1}] {ref.name} · {ref.location} · {ref.version.slice(0,10)}</p>)}
        <p className="excerpt">v{doc.version} · {doc.body}</p>
        {history.items.map(item=><p key={item.id}>{item.required?'必须修改':'建议'} · {item.text}</p>)}
      </details>
      {!work.native&&window.bandi.documentCheck&&<DocumentVerification request={window.bandi.documentCheck} disabled={w.busy}/>}
    </section>}
    {r.notice&&<p className="warm" role="status">{r.notice}</p>}
    {r.change?<DocumentEditor doc={doc} change={r.change} busy={w.busy} update={r.setChange}/>:
      <DocumentPreview key={doc.version} {...props} revision={r}/>}
    {deciding?<ReleaseDecision work={work} author={author} acceptance={a} busy={w.busy}/>:
      <DocumentFooter {...props} revision={r} acceptance={a}/>}
  </DecisionPanel>
}

/** 展示 work 本版独立的重交范围。reason 表示当前票不能继续操作，保留旧文和意见供检查，不在打开时自动取件。 */
function NativeRedo({work,reason}:{work:Work;reason:string}) {
  if(work.history?.retrySave)return <p className="small">仅重新保存已有结果，不再调用客户端。</p>
  if(reason)return <p className="warm" role="status">{reason}</p>
  return <>
    <p className="warm">仅限虚构资料。重选原件并重新交付会调用本机 Codex 一次，可能计费并保留记录。取消选框不会发送。</p>
    <p className="small">{work.history?.remaining&&work.expiresAt?
      <>本次重交核对有效至 {new Date(work.expiresAt).toLocaleTimeString('zh-CN')}，重选原件不延长。</>:
      '追加额度不会发送。重交前须另行核对原件。'}</p>
    <p className="small">只读整理原目标、验收条件、选中回答与引用原文、退回版正文和意见，不带入其他对话。</p>
  </>
}

/** 在同一任务内区分退回、额度和再次交付。未取得可重做状态时只展示已核实的信息。 */
function DocumentFooter({workspace:w,work,document:doc,revision:r,acceptance:a,close}:PreviewProps&{
  revision:Revision;acceptance:Acceptance
}) {
  const h=work.history
  const busy=w.busy
  if (r.change) return <EditFooter revision={r} busy={busy} doc={doc} close={close}/>
  return <div className="footer spread docActions">
    <div className="small" title={'任务 '+doc.taskId}>任务 {doc.taskId.slice(0,8)} · 正文摘要 {doc.digest.slice(0,12)}
      {doc.author!=='user'&&<> · 生成尝试 {doc.attemptId.slice(0,8)}</>}
      {work.native&&doc.author==='user'&&<> · 本版人工修改，未调用模型</>}
      {work.native&&doc.author!=='user'&&<span aria-label="本版用量"> · {work.documentUsage?.tokens==null?
        '生成用量未知':work.documentUsage.tokens.toLocaleString('zh-CN')+' Token'}</span>}
      {doc.parentVersion!==null&&<> · 父版 v{doc.parentVersion}</>}
      {work.trial&&<p>虚构资料验证 · 此版仅供核对来源和内容</p>}
      {r.editable&&work.review?.reason&&<p className="warm">{work.review.reason}</p>}
      {a.accepted&&<ReleaseRecord work={work} acceptance={a} busy={busy}/>}
    </div>
    {r.editable&&<div className="row">
      <button className="btn" disabled={busy} onClick={()=>r.begin('return')}>退回修改</button>
      <button className="btn" disabled={busy} onClick={()=>r.begin('edit')}>编辑文档</button>
      {work.review&&<button className="btn primary" disabled={busy||!a.canAccept} onClick={a.begin}>验收此版本</button>}
    </div>}
    {a.accepted&&<button className="btn primary" disabled={busy||!a.canExport} onClick={a.choose}>导出 Markdown</button>}
    {h?.returned&&r.current&&!r.stale&&!a.accepted&&<div className="row">
      <span className="small">{w.data?.bot} · 剩余 {h.remaining} 次</span>
      {h.retrySave?<button className="btn primary" disabled={busy} onClick={()=>r.redo(true)}>重新保存新版</button>:
        h.canRedo&&(h.remaining>0?
          !r.redoReason&&<button className="btn primary" disabled={busy} onClick={()=>r.redo(false)}>重选原件并重新交付</button>:
          <button className="btn" disabled={busy} onClick={r.allow}>追加一次额度</button>)}
    </div>}
  </div>
}

/** 草稿、所见版本和可执行动作始终对应。并发产生的新版需要独立确认基准，不能直接覆盖。 */
function EditFooter({revision:r,busy,doc,close}:Pick<PreviewProps,'close'>&{
  revision:Revision;busy:boolean;doc:PreviewProps['document']
}) {
  const change=r.change!
  if (r.leaving) return <div className="footer spread">
    <span className="warm">关闭会丢失尚未提交的修改。</span><div className="row">
      <button className="link" onClick={close}>放弃并关闭</button>
      <button className="btn" onClick={()=>r.setLeaving(false)}>继续编辑</button>
    </div>
  </div>
  const edit=change.kind==='edit'
  const empty=edit?!change.body.trim()||change.body.trim()===doc.body:change.items.some(item=>!item.text.trim())
  return <div className="footer spread docActions">
    <span className="warm">{r.diverged?'已保留本地输入，请先对照新版。':edit?'未保存的人工修改':'意见尚未提交'}</span>
    <div className="row">
      <button className="link" disabled={busy} onClick={r.discard}>{edit?'放弃草稿':'取消退回'}</button>
      {r.diverged?<button className="btn" disabled={busy||!r.editable}
        onClick={()=>r.setChange({...change,base:doc})}>基于新版继续编辑</button>:
        <button className="btn primary" disabled={busy||empty||!r.editable}
          onClick={r.save}>{edit?'另存新版':'确认退回'}</button>}
    </div>
  </div>
}

/** 正文和出处均来自已经保存的同一版本。回查只显示本次所选的单个原件片段，不替换已交付正文。 */
function DocumentPreview({workspace:w,work,document:doc,revision:r}:PreviewProps&{revision:Revision}) {
  const {request,error}=useDecision(w)
  // 版本仍保留原始编号表。只展示本版正文实际使用的出处，避免移除后误打开原件或触发越权错误。
  const used=new Set(doc.paragraphs.flatMap(part=>part.source?[part.source-1]:[]))
  const sources=useRef<HTMLElement>(null)
  const [reading,setReading]=useState<Reading>()
  const [unavailable,setUnavailable]=useState<number[]>([])

  /** 页面显示的编号从 1 开始，提交原始零基下标。重新选择时立即撤下旧片段，取消不改变原件状态。 */
  async function inspect(index:number) {
    if (w.busy || !used.has(index)) return
    setReading(undefined)
    const result=await request({op:'task.source',confirmationId:work.confirmationId,version:doc.version,index})
    if (!result) return
    // 由服务负责核对原件版本、定位与片段摘要。同名替换也只标不可用，不展示替换后的文字。
    const {source}=result
    if (!source) setReading({index,canceled:true})
    else if (source.available && source.text) {
      setUnavailable(previous=>previous.filter(item=>item!==index))
      setReading({index,text:source.text})
    } else {
      setUnavailable(previous=>previous.includes(index)?previous:[...previous,index])
      setReading({index})
    }
    // 从正文角标回查长清单时，将对应出处带入视口，不移动到另一个版本或改变正文。
    requestAnimationFrame(()=>sources.current?.querySelector('[data-source="'+index+'"]')?.scrollIntoView({block:'nearest'}))
  }

  return <>
    {error&&<p className="warm" role="alert">{error}</p>}
    <div className="docColumns">
      <div className="choices docPaper">
        <h3 className="excerpt">{work.goal}</h3>
        {r.comparing&&<Comparison doc={doc} diff={work.history?.comparison}/>}
        <section aria-label="文档正文">
          {doc.paragraphs.map(({text,source,manual},i)=><p className={source===null&&!manual?'warm':''} key={i}>
            {manual&&<span className="pill manual">人工</span>}
            <span className="excerpt">{text}</span>
            {source!==null&&<button className="link docNote" aria-label={'核实正文引用 '+source}
              disabled={w.busy} onClick={()=>inspect(source-1)}>[{source}]</button>}
          </p>)}
        </section>
        <Opinions doc={doc} items={work.history?.items??[]} readOnly={!r.editable}
          busy={w.busy} decide={r.decide}/>
        <div className="source"><b>验收条件</b><p className="explain excerpt">{work.criteria}</p></div>
      </div>
      <section ref={sources} aria-label="文档出处" className="choices docRefs">
        <h3>文档出处</h3>
        {!used.size&&<p className="mute">本版没有可回查的原件。</p>}
        {doc.sources.map((source,index)=>used.has(index)&&<div className="docSource" key={index} data-source={index}>
          <button className="citation link row" disabled={w.busy} aria-label={'回查出处 '+(index+1)}
            onClick={()=>inspect(index)}><FileText/>[{index+1}] {source.name}</button>
          <div className="small">{source.location} · {source.version.slice(0,10)}</div>
          {unavailable.includes(index)&&<p className="warm">原件不可用</p>}
          {reading?.index===index&&reading.canceled&&<p className="small">已取消回查</p>}
          {reading?.index===index&&reading.text&&<section className="excerpt" aria-label="原文片段">{reading.text}</section>}
        </div>)}
        {!!used.size&&<p className="explain">点击出处，重新选择原件核对本版片段。</p>}
      </section>
    </div>
  </>
}

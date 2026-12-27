import type {DocumentVersion} from '../desktop/document'
import type {TaskStatus} from '../shared/local'

type History=NonNullable<NonNullable<TaskStatus['work']>['history']>
type Feedback=History['items'][number]
type Decision=NonNullable<Feedback['decision']>
type Opinion=Pick<Feedback,'text'|'required'>
export type Change={base:DocumentVersion}&({kind:'edit';body:string}|{kind:'return';items:Opinion[]})

/** 比较所见版本与其父版。正文和出处分别来自服务端差异，不按当前文件内容推测过去的变化。 */
export function Comparison({doc,diff}:{doc:DocumentVersion;diff:History['comparison']}) {
  if (!diff) return null
  return <section className="parentDiff" aria-label="父版比较">
    <h3>与父版 v{doc.parentVersion} 比较</h3>
    {diff.reordered&&<p className="explain">保留段落的顺序已调整。</p>}
    <div className="changes">
      <div><b>移除段落</b><Differences lines={diff.removed}/></div>
      <div><b>新增段落</b><Differences lines={diff.added}/></div>
    </div>
    <div className="pair"><span className="field">移除出处</span>{numbers(diff.removedSources)}</div>
    <div className="pair"><span className="field">新增出处</span>{numbers(diff.addedSources)}</div>
  </section>
}

/** 仅展示版本记录中的原编号。空清单表示这类变化未发生，不等同于原文没有来源。 */
function numbers(values:number[]) {
  return values.map(number=>'['+number+']').join('、')||'无'
}

/** 每个差异段落按原文换行，避免把被删除的事实当作新版结论。 */
function Differences({lines}:{lines:string[]}) {
  return lines.length?lines.map((text,i)=><div className="excerpt" key={i}>{text}</div>):<div className="mute">无</div>
}

type OpinionsProps={doc:DocumentVersion;items:Feedback[];readOnly:boolean;busy:boolean;decide:(id:number,value:Decision)=>void}

/** 按稳定意见号展示原文与当前版本的一基证据。回复不能代替用户核对，未作决定的意见默认展开。 */
export function Opinions({doc,items,readOnly,busy,decide}:OpinionsProps) {
  if (!items.length) return null
  return <section className="opinions" aria-label="修改意见">
    <div className="spread"><b>修改意见</b><small>{items.filter(item=>!item.decision).length} 条待核对</small></div>
    {items.map(item=>{
      const evidence=item.paragraph?doc.paragraphs[item.paragraph-1]:undefined
      const label=item.decision==='resolved'?'已解决':item.decision==='pending'?'已保留待确认':'待核对'
      // 决定只针对新版，旧页及退回本身不能直接核销意见。
      const canDecide=!readOnly&&!item.decision&&item.raised<doc.version
      return <details key={[doc.version,item.id,item.decision].join('/')} open={!item.decision}>
        <summary>意见 {String(item.id).padStart(2,'0')} · {label}{item.required?' · 必须解决':''}</summary>
        <div className="pair"><span className="field">v{item.raised} 原意见</span><span className="excerpt">{item.text}</span></div>
        <div className="pair"><span className="field">{item.replyVersion?'v'+item.replyVersion+' 回应':'本版回应'}</span>
          <span className="excerpt">{item.reply||'尚未回应'}</span></div>
        <div className="pair"><span className="field">{evidence?'依据 · 第 '+item.paragraph+' 段':'本版依据'}</span>
          <span className="excerpt">{evidence?.text??'暂无对应段落'}{evidence?.source?' ['+evidence.source+']':''}</span></div>
        {item.decisionVersion&&<small>核对决定来自 v{item.decisionVersion}</small>}
        {canDecide&&<div className="row decisions">
          <button className="btn" disabled={busy||!evidence||!item.reply} onClick={()=>decide(item.id,'resolved')}>确认已解决</button>
          {!item.required&&<button className="link" disabled={busy} onClick={()=>decide(item.id,'pending')}>保留待确认</button>}
        </div>}
      </details>
    })}
  </section>
}

type EditorProps={change:Change;doc:DocumentVersion;busy:boolean;update:(next:Change)=>void}

/** 本地文字和最初的基准版保存在窗口内。收到新版后两份原文均可对照，不以新版自动替换草稿。 */
export function DocumentEditor({change,doc,busy,update}:EditorProps) {
  const {base}=change
  return <div className="docColumns editor">
    <div className="choices docPaper">
      {change.kind==='edit'?<>
        <label>文档草稿 · 基于 v{base.version}
          <textarea aria-label="文档草稿" disabled={busy} value={change.body}
            onChange={event=>update({...change,body:event.target.value})}/></label>
        <p className="explain">请保留事实原文和段末的出处编号。新写的无编号段落将标为人工表述。</p>
      </>:<ReturnForm items={change.items} busy={busy} update={items=>update({...change,items})}/>}
    </div>
    <div className="choices originals">
      {base.version!==doc.version&&<><h3>最新版 v{doc.version}</h3><div className="excerpt">{doc.body}</div></>}
      <h3>原版 v{base.version}</h3><div className="excerpt">{base.body}</div>
    </div>
  </div>
}

/** 退回仅收集意见和必需标记，稳定编号由服务保存时分配。至少保留一项，不静默忽略空白行。 */
function ReturnForm({items,busy,update}:{items:Opinion[];busy:boolean;update:(items:Opinion[])=>void}) {
  /** 精确替换被编辑的意见，勾选必需不能修改其他项的决定。 */
  function change(index:number,fields:Partial<Opinion>) {
    update(items.map((item,i)=>i===index?{...item,...fields}:item))
  }
  return <fieldset disabled={busy}>
    {items.map((item,i)=><div className="returnItem" key={i}>
      <label>修改意见 {i+1}
        <textarea aria-label={'修改意见 '+(i+1)} maxLength={2000} value={item.text}
          onChange={event=>change(i,{text:event.target.value})}/></label>
      <div className="spread">
        <label><input type="checkbox" aria-label={'必须解决 '+(i+1)} checked={item.required}
          onChange={event=>change(i,{required:event.target.checked})}/>必须解决</label>
        {items.length>1&&<button className="link" aria-label={'删除意见 '+(i+1)}
          onClick={()=>update(items.filter((_,index)=>index!==i))}>删除</button>}
      </div>
    </div>)}
    <button className="link" onClick={()=>update([...items,{text:'',required:false}])}>添加意见</button>
    <p className="explain">退回给原任务的交付负责人，保留原文和出处。必须解决的意见不能保留待确认。</p>
  </fieldset>
}

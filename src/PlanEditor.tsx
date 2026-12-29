import {useLayoutEffect,useRef,useState} from 'react'
import {useExitDrafts} from './useExitDrafts'
import type {PlanEdit,PlanModel} from '../shared/plan'
import type {PlanForm} from '../shared/planRules'
import {DecisionPanel} from './DecisionPanel'
import {PlanFields,PlanSteps,planProblem} from './PlanSteps'
import {PlanLocalText} from './planLocalText'
import {Summary,Snapshot,Supplement} from './PlanSummary'
import {rulesForPreview,type RuleSource} from './PlanRuleReview'
import './planEditor.css'

type Props={model:PlanModel,send:(command:PlanEdit)=>Promise<boolean>,close:()=>void,busy:boolean,
  revoked?:boolean,countedReply?:()=>boolean,onSupplement?:(text:string)=>void,ruleSource?:RuleSource}
type Version=PlanModel['history']['versions'][number]

/** 说明当前草案是否已有独立签收。重开时原固定文案会与操作记录冲突，只采用本任务同一补充原版的签收说明，保留模拟标记。 */
function receiptNotice(model:PlanModel,approved:boolean){
  if(!model.recorded||approved)return '只在本机登记，不启动引擎。'
  // 重新比较会更换分工基线，签收仍属于最初登记的版本。不能从停止、其他草案的签收或旧执行结果推定已收。
  const original=model.history.events.filter(event=>event.draftId===model.draftId)
  const registered=original.find(event=>event.label==='已记录，等待接收')
  const receipt=original.find(event=>event.version===registered?.version&&event.label==='已接收')
  return receipt?'补充已在本机登记。'+receipt.detail:'补充已在本机登记，暂无执行者接收回执。'
}

/** 浏览已确认的版本时保留本地草稿。选项是只读版号，历史回执始终不能触发确认。 */
function Versions({versions,value,set}:{versions:Version[],value:Version,set:(version:number)=>void}){
  return <div className="planVersions">
    <label>已确认版本<select aria-label="已确认版本" value={value.version} onChange={e=>set(Number(e.target.value))}>
      {versions.slice().reverse().map(item=><option key={item.version} value={item.version}>第 {item.version} 版</option>)}
    </select></label>
    <small title={value.requestId}>{new Date(value.confirmedAt).toLocaleString('zh-CN')} · 只读</small>
  </div>
}

/** 连按 Esc 时原生对话框可能跳过第二次取消保护。只接管本卡的退出键，交由同一关闭判断保护未保存内容。 */
function useEditorEscape(dismiss:()=>void){
  const footer=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const dialog=footer.current?.closest('dialog')
    /** 提示替换了有焦点的按钮时，事件目标可能回落到正文。其他弹窗和输入法候选仍由自身处理。 */
    function escape(event:KeyboardEvent){
      if(event.key!=='Escape'||event.isComposing||event.defaultPrevented||!dialog?.open)return
      if(event.target!==document.body&&!(event.target instanceof Node&&dialog.contains(event.target)))return
      event.preventDefault()
      event.stopPropagation()
      if(!event.repeat)dismiss()
    }
    window.addEventListener('keydown',escape,true)
    return ()=>window.removeEventListener('keydown',escape,true)
  },[dismiss])
  return footer
}

/** 同一会话共用分工决定框。规则只供本次预览，提交仍按原表单办理，成功后才用服务返回的草案替换编辑。 */
export function PlanEditor({model,send,close,busy,onSupplement,revoked,countedReply,ruleSource}:Props){
  const [edits,setEdits]=useState<PlanForm>()
  const [typed]=useState(()=>new PlanLocalText())
  const [body,setBody]=useState<string>()
  const [affected,setAffected]=useState<string[]>([])
  const [reason,setReason]=useState('')
  const [cancel,setCancel]=useState(false)
  const [abandon,setAbandon]=useState(false)
  // 只有新核对成功才能恢复确认操作，浏览历史不能把此前的核对号变成新的确认依据。
  const [preview,setPreview]=useState(!!model.reviewId)
  const [history,setHistory]=useState(false)
  const [version,setVersion]=useState<number>()
  const [saved,setSaved]=useState(false)
  const [rebased,setRebased]=useState(false)
  const sending=useRef(false)
  const {context,readOnly,baseVersion,warning,taskId}=model
  const {versions}=model.history
  const latest=versions.at(-1)
  // 回看旧版再返回时不可沿用旧选择。只有浏览历史时读取所选版，提出变更始终基于当前版。
  const current=history?versions.find(row=>row.version===version)??latest:latest
  const form=edits??model.form
  const supplement=!!taskId&&!!model.body&&!model.recorded&&!readOnly
  // 首次进入时暂存的正文也属于用户内容。留存后则只提示相对服务最后一次保存的改动。
  const dirty=!!edits&&JSON.stringify(edits)!==JSON.stringify(model.form)
  const remaining=revoked?typed.remaining(form,body!==model.body?body:undefined,reason):''
  const pending=revoked?!!remaining:dirty||rebased||!!affected.length||body!==undefined&&body!==model.body||!!reason.trim()||
    (!readOnly&&!model.revision&&!!(supplement||!taskId&&form.goal))
  // 原入口已按同一份待发回复计数，打开影响核对不能重复报一份分工编辑。独立变更和联系草稿不共用该键。
  useExitDrafts('plan',()=>Number(pending&&!(supplement&&countedReply?.())))
  // 无本人文字时无需用户确认放弃，立即退出只读详情和已撤销的决定，不能等刷新后才隐藏。
  useLayoutEffect(()=>{if(revoked&&!remaining)close()},[revoked,remaining,close])
  // 发生冲突时隐藏过期核对，不自动用最新版本的步骤覆盖本地选择。
  const approved=readOnly||history
  const review=approved?current?.review:preview&&!warning?model.review:undefined
  const base=versions.find(row=>row.version===(approved&&current?current.version-1:baseVersion))
  const problem=planProblem(form,context)

  /** 仅在本人输入时登记变化。对照当前服务原稿剔除已还原字段，重比前后由原步骤键保留本人文字。 */
  function change(next:PlanForm){
    typed.change(model.form,form,next)
    setEdits(next)
  }

  /** 同一按钮在父层忙碌状态生效前也只能提交一次。重新比较若遇到半填表单，保留输入并重选提议人。 */
  async function act(command:PlanEdit){
    if(sending.current||busy)return
    sending.current=true
    try{
      if(!await send(command))return
      // 补充成功时以服务分配给所选步骤的输入为准，不能将文字广播到独立分支。
      setEdits(command.kind==='rebase'&&dirty&&!command.form?
        {...form,proposer:{role:'user',postId:'',leadRevision:0}}:undefined)
      // 记录前若另一窗口更新了版本，重比要清除旧步骤勾选，但不能连用户改写的补充正文一起丢弃。
      if(command.kind!=='rebase'){
        typed.clear()
        setBody(undefined)
      }
      setRebased(command.kind==='rebase'&&!readOnly&&!supplement)
      setAffected([])
      setPreview(command.kind==='review')
      setSaved(command.kind==='save')
    }finally{sending.current=false}
  }

  /** 关闭、键盘退出共用保护。已有持久化版本仅关闭本窗口，不代替取消草案。 */
  function dismiss(){
    if(busy||sending.current)return
    if(pending)setAbandon(true)
    else close()
  }
  const footer=useEditorEscape(dismiss)

  /** 按明确的交互阶段限制可用操作。错误、过期回执或只读版本均不提供直接确认入口。 */
  function actions(){
    if(abandon)return <>
      <p className="warm flex" role="alert">放弃未保存内容？已登记的补充和已保存的草案都会保留。</p>
      <button className="btn" autoFocus onClick={()=>setAbandon(false)}>继续编辑</button>
      <button className="btn primary" onClick={close}>放弃编辑并关闭</button>
    </>
    if(cancel)return <>
      <button className="btn" onClick={()=>{setCancel(false);setReason('')}}>返回草案</button>
      <button className="btn primary" disabled={busy||!reason.trim()} onClick={()=>act({kind:'cancel',reason})}>确认取消</button>
    </>
    // 历史页面从不授予确认或变更权，返回后再判断原工作现场是否仍有效。
    if(history)return <button className="btn" onClick={()=>setHistory(false)}>{readOnly?'返回当前版本':'返回草案'}</button>
    if(readOnly)return <button className="btn primary" disabled={busy} onClick={()=>act({kind:'rebase'})}>提出变更</button>
    if(warning)return <button className="btn primary" disabled={busy}
      onClick={()=>act({kind:'rebase',form:dirty&&!problem?form:undefined})}>重新比较</button>
    // 记录补充和确认分工是两个独立决定。未选择原步骤时不提交，不能凭预览让任一分支冻结。
    if(supplement)return <button className="btn primary" disabled={busy||!base||!affected.length||!(body??model.body).trim()}
      onClick={()=>act({kind:'record',body:body??model.body,affected})}>记录补充</button>
    if(review&&model.reviewId)return <>
      <button className="btn" disabled={busy} onClick={()=>setPreview(false)}>调整方案</button>
      <button className="btn primary" disabled={busy} onClick={()=>act({kind:'confirm',reviewId:model.reviewId!})}>
        {taskId?'确认变更':'确认分工'}</button>
    </>
    // 保存和核对使用同一份完整表单，未通过必填检查时提示第一个可修正的位置。
    return <>
      <span className={'flex small'+(problem?' warm':'')} role="status">{problem||(saved&&!dirty?'草案已保存':'核对时会保存本份草案。')}</span>
      <button className="btn" disabled={busy||!!problem} onClick={()=>act({kind:'save',form})}>保存草案</button>
      <button className="btn primary" disabled={busy||!!problem} onClick={()=>act({kind:'review',form})}>核对分工</button>
    </>
  }

  /** 按阶段展示当前草案或历史。原预览仅显示步骤，易漏核任职约定，故只在本人可确认的当次预览补上本地对照。 */
  function content(){
    if(cancel)return <>
      <h3>取消草案 · {form.goal}</h3>
      <p className="explain">取消后未保存的编辑将丢弃。已确认的版本不会改变，冻结的工作与失效的许可也不会恢复。</p>
      <label>取消原因<textarea aria-label="取消原因" rows={3} maxLength={8000} value={reason}
        onChange={e=>setReason(e.target.value)}/></label>
    </>
    if(review)return <>
      {history&&current&&<Versions versions={versions} value={current} set={setVersion}/>}
      <Snapshot review={review} context={model.context} base={base} rules={!approved&&!busy&&!revoked&&!dirty&&!abandon&&!supplement?
        rulesForPreview(model,ruleSource):undefined}/>
    </>
    // 记录始终绑定原版步骤，版本冲突后必须重核并再次勾选，不能沿用过期的序号。
    if(supplement&&!base)return <p className="warm">无法核实原版步骤，请关闭并重新打开任务。</p>
    if(supplement&&base)return <Supplement review={base.review} body={body??model.body}
      setBody={text=>{setBody(text);onSupplement?.(text)}} affected={affected} setAffected={setAffected}/>
    const controls={context,form,change}
    return <><PlanFields {...controls}/><PlanSteps {...controls}/></>
  }

  // 失权现场不渲染历史、表单、原错误或任何提交按钮。仅供复制尚未保存的本人改写，不转交给新任。
  if(revoked)return remaining?<DecisionPanel title="本窗文字" close={dismiss} busy={false}>
    <div className="choices">
      <p className="warm" role="alert">项目权限或资料已变化，原分工已关闭。请先复制需要保留的文字，再重新打开任务核对。</p>
      <textarea aria-label="本窗未保存文字" readOnly rows={6} value={remaining}/>
    </div>
    <div className="footer row planActions" ref={footer}>
      {abandon?<><button className="btn" onClick={()=>setAbandon(false)}>返回文字</button>
        <button className="btn primary" onClick={close}>放弃编辑并关闭</button></>:
        <button className="btn" onClick={dismiss}>关闭</button>}
    </div>
  </DecisionPanel>:null

  const phase=cancel?'取消草案':approved?'已确认 · 第 '+current?.version+' 版':supplement?'追加要求':
    review?'等待你确认':taskId?'变更草案 · 基于第 '+baseVersion+' 版':'首次分工'
  return <DecisionPanel title="任务分工" close={dismiss} busy={busy} error={model.error===warning?undefined:model.error}>
    <div className="spread">
      <div className="row"><span className="pill">{phase}</span>
        <span className="small">{receiptNotice(model,approved)}</span>
      </div>
      {!history&&!cancel&&latest&&<button className="link" disabled={busy||abandon}
        onClick={()=>{setVersion(latest.version);setHistory(true)}}>查看历史</button>}
    </div>
    {warning&&!history&&<p className="warm" role="alert">{warning}</p>}
    <div className="planEditor" key={phase} inert={abandon||busy} data-inbox-plan={model.draftId}
      data-inbox-scope={context.scope.id} data-inbox-revision={model.revision}>
      <div className="choices">{content()}</div>
      <Summary model={model} review={review} history={history||readOnly}
        impact={supplement&&base?{review:base.review,affected}:undefined}/>
    </div>
    <div className="footer row planActions" ref={footer}>
      {!history&&!abandon&&!readOnly&&!cancel&&model.revision>0&&!warning&&
        <button className="link" disabled={busy} onClick={()=>setCancel(true)}>取消草案</button>}
      {actions()}
    </div>
  </DecisionPanel>
}

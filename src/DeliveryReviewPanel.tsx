import {useState} from 'react'
import {useExitDrafts} from './useExitDrafts'
import {History} from 'lucide-react'
import {projectReturn,type ReviewDesk,type ReviewEdition,type ReviewTarget} from '../shared/review'
import {DecisionPanel} from './DecisionPanel'
import {Evidence,ReviewTime,stages} from './ReviewPanelEvidence'
import {Issues,ReturnDraft} from './ReviewPanelOpinions'
import {useReviewPanel,type Decision} from './useReviewPanel'
import './reviewPanel.css'

type Props={target:ReviewTarget,onClose:()=>void}
type Controls={desk:ReviewDesk,disabled:boolean,act:(decision:Decision)=>void}
type Draft={stamp:string,version:number,reason:string}
type Direct=Exclude<Decision['op'],'resolve'|'return'>
const labels:Record<Direct,string>={
  prepare:'准备首版',test:'运行本版测试',handoff:'模拟独立复核',submit:'提交本版验收',accept:'验收此版本',rebase:'重新取证'
}
const hints:Record<Direct,string>={
  prepare:'从原任务取得已批准的测试记录，核对后再交给复核人。',
  test:'只运行本机内存样例，不启动外部程序。',
  handoff:'只将下列输入交给本机模拟的独立复核会话，不发送原对话。',
  submit:'提交后仍需你单独验收本版。',
  accept:'验收只适用于所示版本和已核实的范围。',
  rebase:'旧证据仅适用于旧版。请重新取证并复测。'
}

/** 只取服务明确开放的整版动作。逐项核对与退回另有独立入口，不能通过整版按钮跳过。 */
function direct(desk:ReviewDesk) {
  return desk.available.find((op):op is Direct=>op!=='resolve'&&op!=='return')
}

/** 按服务核实的专用包来源区分实际复核与普通演练。外发提示在固定头部，避免与滚动区重复。 */
function actionText(desk:ReviewDesk,op:Direct) {
  if(desk.manualUntil&&op==='prepare'&&desk.versions.length)return {
    label:'提供虚构用例并准备新版',hint:'仅在本轮前端目录新建“空房间号用例.csv”，已有同名文件时停止。样例为小禾、空房间号、示例号码。同时只读比对本版前端首行和服务字段。补测须另行启动。'}
  if(desk.manualUntil&&op==='handoff')return {label:'允许两次验证和一次复核',hint:''}
  if (desk.project&&op==='handoff') return {label:'交给 Antigravity 复核',hint:''}
  // 退回后的准备操作沿用原工作卡，不为新提交重复申请开发或外发。
  if (op==='prepare'&&desk.versions.length) return {label:'准备新版',hint:'保留当前退回记录，准备同一任务的新版。'}
  return {label:labels[op],hint:hints[op]}
}

/** 按当前服务的手动范围形成单次操作。补样只附带本版列对照，只有交接时才允许两次验证和一次复核。 */
function decision(desk:ReviewDesk,op:Direct):Decision {
  if(desk.manualUntil&&op==='prepare'&&desk.versions.length)return {op,provideExample:true,compareColumns:true}
  if(desk.manualUntil&&op==='handoff')return {op,manualReview:true}
  return {op}
}

/** 未验证范围始终随原版保留，尤其不能把模拟短信的检查结论用于真实发送。 */
function Limits({edition}:{edition:ReviewEdition}) {
  if (!edition.unverified.length) return null
  // 回执本身已经说明未运行或未验证的范围。再拼相同前缀会让登录的新旧对照出现两次“未验证”。
  return <p className="warm">{edition.unverified.join(' ')}</p>
}

/** 历史只展示本次取证时留下的事实。即使版号相同也按取证记录分列，所有操作都留在当前版。 */
function HistoryList({desk}:{desk:ReviewDesk}) {
  return <section className="deliveryHistory">
    <p className="small">旧记录只供比较，不作为当前版的验收依据。</p>
    {desk.versions.slice(0,-1).reverse().map(row=><details key={row.id}>
      <summary>v{row.version} · {stages[row.stage]} · <ReviewTime at={row.createdAt}/> · 取证 {row.id.slice(0,8)}</summary>
      <p>{row.summary}</p>
      <Limits edition={row}/>
      <Issues edition={row}/>
      <Evidence edition={row}/>
    </details>)}
  </section>
}

/** 只比较登录样例明确标记的旧时长。取证后先按服务列出的依据核对各项，再单独提交验收。 */
function Current({desk,disabled,act}:Controls) {
  const row=desk.versions.at(-1),next=direct(desk)
  if (!row) return next?<p>{hints[next]}</p>:null
  const prior=desk.kind==='login'&&row.minutes===5?desk.versions.find(old=>old.minutes===10):undefined
  // 只开放本版确已核实的具体意见。服务未给出动作时，复核通过也不能在前端直接确认。
  const columns=row.stage==='testing'&&row.columnCheck&&!row.test
  const resolve=desk.available.includes('resolve')&&(row.session?.passed||columns)?
    (item:'01'|'02')=>act({op:'resolve',item}):undefined
  return <>
    <p>{row.summary}</p>
    <Limits edition={row}/>
    {next&&actionText(desk,next).hint&&<p className="deliveryHint">{actionText(desk,next).hint}</p>}
    <Issues edition={row} resolve={resolve} disabled={disabled}/>
    <Evidence edition={row} prior={prior}/>
  </>
}

/** 固定展示原任务与当前交付版。旧版比较区不悬挂最新结论或可误认作旧版依据的状态。 */
function Header({desk,history,compare,disabled,changed}:{
  desk:ReviewDesk,history:boolean,compare?:(history:boolean)=>void,disabled:boolean,changed?:boolean
}) {
  const edition=desk.versions.at(-1)
  return <header>
    <div className="spread"><small>{desk.project?'虚构项目联调':'本机演练'} · 分工 v{desk.target.version} · 交付人 {desk.owner} · 复核人 {desk.reviewer}</small>
      {compare&&desk.versions.length>1&&<button type="button" className="link center" disabled={disabled}
        onClick={()=>compare(!history)}><History/>{history?'返回当前版':'查看旧版'}</button>}</div>
    <div className="spread"><h3>{desk.taskTitle}</h3>
      {!history&&edition&&<span className="pill">交付 v{edition.version} · {stages[edition.stage]}</span>}</div>
    {!history&&desk.notice&&<p role="status" className="deliveryNotice">{desk.notice}</p>}
    {!history&&desk.manualUntil&&!edition?.session&&<p className="deliveryNotice">
      请在 <ReviewTime at={new Date(desk.manualUntil).toISOString()}/> 前发起交接。
      {desk.available.includes('handoff')&&'将先发送两道无项目资料的配置验证题，再发送本版所列虚构材料一次。失联不重发。'}
    </p>}
    {changed&&<p role="alert" className="warm">交付记录已更新。请重新核对后再决定。</p>}
  </header>
}

/** 依据核对页当前状态只展示对应按钮。退回前必须再次确认，登录样例另需用户明确写出原因。 */
function Actions({desk,disabled,act,draft,edit}:Controls&{draft?:Draft,edit:(draft?:Draft)=>void}) {
  const next=direct(desk),row=desk.versions.at(-1)
  const canReturn=!!row&&desk.available.includes('return')
  if (draft) return <>
    <button type="button" className="btn" disabled={disabled} onClick={()=>edit()}>取消退回</button>
    {/* 过期草稿只能本人对照，不得将原意见自动提交到另一版。 */}
    {canReturn&&draft.stamp===desk.stamp&&<button type="button" className="btn primary"
      disabled={disabled||desk.kind==='login'&&!draft.reason.trim()}
      onClick={()=>act({op:'return',reason:desk.project&&row.version===1?projectReturn:draft.reason.trim()})}>确认退回</button>}
  </>
  return <>
    {canReturn&&<button type="button" className="btn" disabled={disabled}
      onClick={()=>edit({stamp:desk.stamp,version:row.version,reason:''})}>退回修改</button>}
    {next&&<button type="button" className="btn primary" disabled={disabled}
      onClick={()=>act(decision(desk,next))}>{actionText(desk,next).label}</button>}
  </>
}

/** 弹窗绑定一个原任务与分工版本。任务对象更新时沿用当前阅读位置，跨窗新决定不能沿用旧草稿。 */
function Panel({target,onClose}:Props) {
  const {screen,read,act}=useReviewPanel(target)
  const [history,compare]=useState(false),[draft,edit]=useState<Draft>()
  // 复核退回意见有独立版本，未取得保存回执时仍需提醒本人保留原文。
  useExitDrafts('decision',()=>Number(!!draft?.reason))
  const {desk,changed,reading,saving,error}=screen
  const edition=desk?.versions.at(-1)
  const disabled=!!(reading||saving||changed)
  /** 仅清理已经保存的退回文字。提交结果不明时先核对服务记录，避免重新发送。 */
  async function submit(decision:Decision) {
    if (!desk||disabled||history) return
    if (await act(desk,decision)&&decision.op==='return') edit(undefined)
  }
  return <DecisionPanel title="复核与验收" busy={!!saving} close={onClose} error={error}>
    <div className="deliveryReview col" onClickCapture={event=>{
      // 连续步骤的主按钮位于同一处，双击不能顺带提交下一版或代替用户完成验收。
      if (event.target instanceof Element&&event.target.closest('button')&&(!event.isTrusted||event.detail>1)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }} onKeyDownCapture={event=>{
      // 原对话回车与长按不能穿透到决定按钮。键盘用户可明确聚焦后按空格，文本框仍能换行。
      if (event.target instanceof HTMLButtonElement&&(event.key==='Enter'||event.repeat)) event.preventDefault()
      if (event.key==='Enter') event.stopPropagation()
    }}>
      {!desk&&reading&&<p role="status">正在核对交付记录…</p>}
      {desk&&<>
        <Header desk={desk} history={history} compare={draft?undefined:compare} disabled={!!saving} changed={changed}/>
        <div className="choices deliveryBody" key={history?'history':draft?'return':edition?.id}>
          {history?<HistoryList desk={desk}/>:draft?<>
            {draft.stamp!==desk.stamp&&<p className="warm">这是 v{draft.version} 的未提交草稿，仅供对照。</p>}
            <ReturnDraft login={desk.kind==='login'} fixed={desk.project&&draft.version===1}
              reason={draft.reason} disabled={!!saving||draft.stamp!==desk.stamp}
              edit={reason=>edit({...draft,reason})}/>
          </>:<Current desk={desk} disabled={disabled} act={submit}/>}
        </div>
      </>}
      <footer className="row">
        {saving&&<span role="status" className="small">正在保存本次操作…</span>}
        <button type="button" className="btn" disabled={!!saving} onClick={onClose}>返回任务</button>
        {/* 窗口外改动文件未必触发操作通知，用户可在作决定前单独重读，不能借此执行测试或重新取证。 */}
        {(changed||error||desk&&!history&&!draft)&&<button type="button" className="btn"
          disabled={!!(reading||saving)} onClick={()=>void read()}>重新核对</button>}
        {!changed&&desk&&!history&&<Actions desk={desk} disabled={disabled} act={submit} draft={draft} edit={edit}/>}
      </footer>
    </div>
  </DecisionPanel>
}

/** 只有原项目的独立演练入口有读取能力，离开原任务或更换分工版即同步撤下旧核对页。 */
export function ReviewPanel(props:Props) {
  if (!window.reviewDelivery) return null
  const {scopeId,taskId,version}=props.target
  return <Panel key={JSON.stringify([scopeId,taskId,version])} {...props}/>
}

import {useState} from 'react'
import {useExitDrafts} from './useExitDrafts'
import {Copy,History,ShieldCheck} from 'lucide-react'
import type {ActionEntry,ActionKind,ActionState,AuthDesk,AuthTarget} from '../shared/auth'
import {DecisionPanel} from './DecisionPanel'
import {useActionPanel,useExpiry} from './useActionPanel'
import './actionPanel.css'

type Props={target:AuthTarget,label:string,busy:boolean}
type Store=ReturnType<typeof useActionPanel>
type Controls={desk:AuthDesk,store:Store,busy:boolean,close:()=>void}
const kinds:Record<ActionKind,string>={write:'写入文件',command:'运行测试命令',undo:'撤销本次写入'}
const states:Record<ActionState,string>={
  pending:'待授权',approved:'已授权，等待结果',running:'执行中，等待回执',denied:'已拒绝',
  expired:'已失效',succeeded:'已成功',failed:'执行失败',unknown:'结果待核实'
}

// 决定、许可消费和回执可能集中于同一秒，保留毫秒便于核对先后，时区沿用本人设备。
const localTime=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hour12:false})

/** 显示本机时间并保留原始时刻供核对。未知时间不猜测，尤其不能由本地倒计时延长授权。 */
function Moment({at}:{at:string}) {
  const time=new Date(at)
  if (!Number.isFinite(time.getTime())) return <>时间待核实</>
  return <time dateTime={at} title={at}>{localTime.format(time)}</time>
}

/** 完整路径只用于本人辨认。将绝对前缀单独标记供实窗证据遮盖，目录末两段与文件名仍可区分同名目标。 */
function Location({path}:{path:string}) {
  const end=path.match(/[^\\/]+[\\/][^\\/]+$/)?.[0]??path
  return <bdi><span className="actionLocation">{path.slice(0,path.length-end.length)}</span><b>{end}</b></bdi>
}

/** 参数按实际边界逐项呈现。仅在用户点击后复制核对用数组，不拼 shell 字符串，也不调用用户终端。 */
function Command({entry}:{entry:ActionEntry}) {
  const [notice,tell]=useState('')
  /** 只复制当前记录的程序和参数。系统不允许剪贴板写入时仍能手动选择完整原文。 */
  async function copy() {
    try {
      await navigator.clipboard.writeText(JSON.stringify([entry.program,...entry.args]))
      tell('已复制程序和参数数组。')
    } catch {tell('无法写入剪贴板，请选中原文后按 Ctrl+C。')}
  }
  return <>
    <p className="actionField"><span>程序</span><Location path={entry.program}/></p>
    <details className="actionArgs"><summary>展开完整命令</summary>
      <p className="small">以 Node 模式启动，按顺序传入以下参数。标准输入仅含已核实的文件首行，不运行项目脚本。</p>
      <ol>{entry.args.map((arg,index)=><li key={index}><code>{JSON.stringify(arg)}</code></li>)}</ol>
      <div className="row"><button type="button" className="link center" onClick={event=>{
        if (event.isTrusted) void copy()
      }}><Copy/>复制程序和参数</button><small role="status">{notice}</small></div>
    </details>
  </>
}

/** 完整保留服务核定的增删行与换行。反向申请使用单独返回的补丁，界面不能交换符号来推断可撤销性。 */
function Patch({entry}:{entry:ActionEntry}) {
  return <div className="actionPatch">
    <b>{entry.kind!=='undo'?'完整补丁':entry.state==='pending'?'反向差异 · 需单独批准':'反向差异'}</b>
    <pre>{entry.patch.split(/(?<=\n)/u).map((line,i)=>
      <span className={line.startsWith('+')?'added':line.startsWith('-')?'removed':'mute'} key={i}>{line}</span>)}</pre>
  </div>
}

/** 分开列申请时的预计变化和实际回执。哈希仅核对整个文件，不能把用户原有的其他行算作本次写入。 */
function Versions({entry}:{entry:ActionEntry}) {
  return <details className="actionVersions"><summary>原件版本 {entry.version.slice(0,10)} · 查看完整指纹</summary>
    <dl>
      <dt>原件版本</dt><dd>{entry.version}</dd>
      <dt>操作前 SHA-256</dt><dd>{entry.before}</dd>
      {entry.kind!=='command'&&<><dt>预计写入后 SHA-256</dt><dd>{entry.after}</dd></>}
      {entry.resultVersion&&<><dt>回执版本</dt><dd>{entry.resultVersion}</dd></>}
    </dl>
  </details>
}

/** 结果严格取自原操作。许可、启动、完成分开显示，未知结果既不算成功，也不能授权自动重复执行。 */
function Receipt({entry}:{entry:ActionEntry}) {
  const {state,kind,reason,decidedAt,consumedAt,startedAt,finishedAt,receiptId,output,started,exitCode}=entry
  if (state==='pending') return null
  const denied=kind==='command'?'命令已拒绝，测试未运行。':kind==='write'?'写入已拒绝，文件未修改。':'已拒绝撤销，保留原写入。'
  // 失联后只知道没有核实到启动时，不能把它解释为确定未启动，更不能据此重提。
  const launch=started?'程序已启动':started===false?'程序未启动':''
  // 服务失联时没有可靠启动凭证。把通用待核实提醒和结果说明分开，不能同时显示数条同义结论。
  const missing=kind==='command'?'未收到命令回执，无法确认启动情况和退出码。':'未收到写入回执，请核对文件实际内容。'
  return <div className="actionReceipt">
    {state==='denied'&&<b>{denied}</b>}
    {state==='unknown'&&!receiptId&&<b>{missing}</b>}
    {/* 历史回执可能在验收后回看。只说明命令验证的事实，不能要求用户再次复核已接受的版本。 */}
    {state==='succeeded'&&<b>{kind==='command'?'本次列顺序检查已通过，独立复核和验收另行记录。':
      kind==='undo'?'已按反向差异撤销本次写入。':'已写入所示差异，原有其他内容保留。'}</b>}
    {reason&&(state!=='unknown'||receiptId)&&<p className="excerpt">{state==='denied'?'拒绝原因　':''}{reason}</p>}
    {kind==='command'&&launch&&<p>{launch}
      {exitCode!==undefined&&' · 退出码 '+exitCode}</p>}
    {output&&output!==reason&&kind==='command'&&<pre>{output}</pre>}
    {/* 拒绝或失效也会记结束时间。只有服务返回独立回执号时才能称为实际回执。 */}
    {receiptId&&<p className="actionReceiptId">实际回执 {receiptId.slice(0,8)}</p>}
    <div className="row small">
      {decidedAt&&<span>决定 <Moment at={decidedAt}/></span>}
      {consumedAt&&<span>使用许可 <Moment at={consumedAt}/></span>}
      {startedAt&&<span>实际启动 <Moment at={startedAt}/></span>}
      {finishedAt&&<span>{receiptId?'收到回执':'状态记录'} <Moment at={finishedAt}/></span>}
    </div>
  </div>
}

/** 当前申请与历史复用只读视图。旧记录没有决定按钮，路径、影响、版本和时间都使用各自申请时的记录。 */
function Evidence({entry,elapsed=false}:{entry:ActionEntry,elapsed?:boolean}) {
  const {approvalId,kind,state,originalId,originalReceiptId,cwd,path,impact,createdAt,expiresAt}=entry
  return <section className="actionEvidence" data-action-state={state} data-action-kind={kind}>
    <div className="spread"><h4>{kinds[kind]} <small>· 申请 {approvalId.slice(0,8)}</small></h4>
      <span className={'pill '+(state==='succeeded'?'actionDone':'a')}>{elapsed?'有效期已过':states[state]}</span>
    </div>
    <div className="row small actionTimes"><span>申请 <Moment at={createdAt}/>（本机时间）</span>
      <span>有效至 <Moment at={expiresAt}/></span>
      {originalId&&<span>关联原操作 {originalId.slice(0,8)}</span>}
      {originalReceiptId&&<span>关联正向写入回执 {originalReceiptId.slice(0,8)}</span>}</div>
    <p className="actionField"><span>工作目录</span><Location path={cwd}/></p>
    <p className="actionField"><span>{kind==='command'?'输入文件':'目标文件'}</span><bdi>{path}</bdi></p>
    <Versions entry={entry}/>
    {kind==='command'?<Command entry={entry}/>:<Patch entry={entry}/>}
    <p className="actionImpact">{impact}</p>
    <Receipt entry={entry}/>
  </section>
}

/** 既有写入与后续命令是两次独立决定。拒绝命令后仍标出已生效的范围，不将拒绝视作回滚。 */
function PriorWrite({desk,entry}:{desk:AuthDesk,entry:ActionEntry}) {
  if (entry.kind!=='command') return null
  const applied=desk.entries.slice(0,-1).reverse().find(row=>row.kind!=='command'&&row.state==='succeeded')
  if (applied?.kind!=='write') return null
  return <details className="actionPrior" open={entry.state==='denied'}>
    <summary>已写入 · {applied.path} · 申请 {applied.approvalId.slice(0,8)}</summary>
    <Patch entry={applied}/>
    <p className="small">仅此差异归属原写入。文件有后续编辑时不能自动撤销。</p>
  </details>
}

/** 单独发起下一项申请，仍须在新请求上决定。服务没有提供的补救动作不能由界面根据结果猜测。 */
function Proposals({desk,store,busy}:Controls) {
  const command=desk.entries.some(entry=>entry.kind==='command')?'重提命令':'准备测试命令'
  const labels={write:'申请本次写入',command,undo:'预览反向差异'}
  return <>{desk.available.map(kind=><button key={kind} type="button" className={kind==='undo'?'btn':'btn primary'}
    disabled={busy||store.screen.checking} onClick={()=>void store.act(desk,{op:'propose',kind})}>{labels[kind]}</button>)}</>
}

/** 选择拒测后是否另看预览。默认只拒绝本次命令，控件没有执行或批准下一步的能力。 */
function RefusalChoice({value,choose,locked}:{value:''|'command'|'undo';choose:(value:''|'command'|'undo')=>void;locked:boolean}) {
  return <label className="row small">拒绝测试后
    <select aria-label="拒绝测试后" value={value} disabled={locked} onChange={event=>{
      const next=event.currentTarget.value
      if(next===''||next==='command'||next==='undo')choose(next)
    }}>
      <option value="">保留已写入的修改并停止</option>
      <option value="undo">预览反向差异，另行批准</option>
      <option value="command">重提测试命令，另行批准</option>
    </select>
  </label>
}

/** 当前申请的拒绝理由与后续选择同属一次决定。换申请或返回原核对时清空选择，不继承批准。 */
function Decision({desk,store,busy,entry}:Controls&{entry:ActionEntry}) {
  const [reason,edit]=useState<string>()
  const [followUp,choose]=useState<''|'command'|'undo'>('')
  const canChoose=desk.allowFollowUp&&entry.kind==='command'
  // 输入理由不代表已经拒绝。没有提交的文字只影响本窗离开提醒。
  useExitDrafts('decision',()=>Number(!!reason))
  // 后台重读期间保留拒绝原因输入框的焦点。只锁定实际提交，核对印记若变化，整份编辑会随原请求撤下。
  const locked=busy||store.screen.checking===true
  /** 允许时不附带未提交的拒绝草稿。选择了补救动作也只生成新的待批号，不能复用本次按钮。 */
  function decide(allow:boolean) {
    if(locked)return
    const next=!allow&&canChoose&&followUp?{followUp}:{}
    void store.act(desk,{op:'decide',approvalId:entry.approvalId,allow,reason:allow?'':reason?.trim()??'',...next})
  }
  if (reason!==undefined) return <>
    <label className="actionReason">拒绝原因<textarea value={reason} maxLength={300} disabled={busy}
      placeholder="选填，说明哪些影响或条件需要重新核对" onChange={event=>edit(event.target.value)}/></label>
    {canChoose&&<RefusalChoice value={followUp} choose={choose} locked={locked}/>}
    <button type="button" className="btn" disabled={busy} onClick={()=>{choose('');edit(undefined)}}>返回核对</button>
    <button type="button" className="btn actionDeny" disabled={locked} onClick={()=>decide(false)}>确认拒绝</button>
  </>
  return <>
    <button type="button" className="btn actionDeny" disabled={busy} onClick={()=>edit('')}>拒绝</button>
    <button type="button" className="btn primary" disabled={locked} onClick={()=>decide(true)}>
      {entry.kind==='undo'?'仅批准本次撤销':'仅允许本次'}</button>
  </>
}

/** 只读历史与当前操作互斥。过期或已被替换的请求先重新核对，不能复用原按钮批准下一份申请。 */
function Content(props:Controls) {
  const {desk,busy,store,close}=props
  const [history,showHistory]=useState(false)
  const entry=desk.entries.at(-1),elapsed=useExpiry(entry)
  const outdated=elapsed||store.screen.changed
  // 未核实的动作即使没有待批按钮，也不能开放再次测试或反向写入。
  const pending=entry?.state==='pending'
  const waiting=entry&&['approved','running','unknown'].includes(entry.state)
  return <>
    <header className="actionHeader">
      <div className="spread"><small>本机演练 · {desk.scopeName} · 任务 {desk.target.taskId.slice(0,8)} · 分工 v{desk.target.version}</small>
        {desk.entries.length>1&&<button className="link center" type="button" onClick={()=>showHistory(!history)}>
          <History/>{history?'返回当前操作':'查看操作历史'}</button>}</div>
      <h3>{desk.taskTitle}</h3>
      <p>{desk.stepTitle} · 申请人 {desk.botName} · 尝试 {desk.attemptId.slice(0,8)}</p>
    </header>
    <div className="choices actionBody" key={history?'history':'current'}>
      {history?<><p className="small">历史申请仅供核对，不能重复授权。</p>
        {desk.entries.slice(0,-1).reverse().map(row=><details key={row.approvalId} className="actionHistory">
          <summary>{kinds[row.kind]} · {states[row.state]} · <Moment at={row.createdAt}/></summary>
          <Evidence entry={row}/>
        </details>)}</>:<>
        {/* 刚拒测又另起申请时，原拒绝始终可查。本次还没批准，不能让新预览看起来已经替用户执行。 */}
        {desk.entries.at(-2)?.kind==='command'&&desk.entries.at(-2)?.state==='denied'&&pending&&
          <p className="actionNotice">上一项测试已拒绝，未运行。当前是新申请，原决定不会沿用。</p>}
        {entry&&<PriorWrite desk={desk} entry={entry}/>}
        {entry&&<Evidence entry={entry} elapsed={elapsed}/>}
        {desk.notice&&<p role="status" className="actionNotice">{desk.notice}</p>}
        {/* 缺回执时用户可能误把“重新核对”当成再执行。明确查证入口和证据边界，不提供重复动作。 */}
        {entry?.state==='unknown'&&<div className="source">
          <b>如何核实这次操作</b>
          <p>“重新核对”只查本机记录。{entry.kind==='command'?
            '请比对本次命令的运行记录和退出结果。原文件未变也不能证明命令没有执行。':
            '请到文件与终端查看原文件，对照本次差异。文件内容相同也不能代替写入回执。'}</p>
          <p className="small">缺少证据时继续保留待核实。再次提交可能重复执行同一操作。</p>
        </div>}
        {!outdated&&pending&&<p className="small">仅允许工作台执行上面这一项，后续操作需另行授权。</p>}
        {!outdated&&!pending&&!waiting&&desk.available.length>0&&<p className="small">下一步只生成待批申请，确认后才会执行。</p>}
        {outdated&&<p role="alert" className="warm">{elapsed?'本次申请已过期。':'申请已更新。'}请重新核对，旧决定不能沿用。</p>}
      </>}
    </div>
    <footer className="row actionButtons" onClickCapture={event=>{
      // 双击时按钮位置可能已换成下一动作。阻止第二击和脚本派发，所有新请求都需独立操作。
      if (!event.isTrusted||event.detail>1) {event.preventDefault();event.stopPropagation()}
    }} onKeyDownCapture={event=>{
      // 原会话回车或长按不能代为批准；保留拒绝原因换行及键盘用户显式聚焦后的空格操作。
      if (event.target instanceof HTMLButtonElement&&(event.key==='Enter'||event.repeat)) event.preventDefault()
    }}>
      {/* 离开核对页不撤销决定，也不结束进程。使用明确的返回入口避免被理解为取消执行。 */}
      <button type="button" className="btn" onClick={close}>返回任务</button>
      {!history&&(outdated||waiting?<button type="button" className="btn" disabled={busy} onClick={()=>void store.read()}>重新核对</button>:
        pending?<Decision key={entry.approvalId} {...props} entry={entry}/>:<Proposals {...props}/>)}
    </footer>
  </>
}

/** 打开时由原生对话框聚焦关闭入口，后续通知不夺取焦点。无有效回执时仅保留取消与读取操作。 */
function Editor({target,busy,close}:{target:AuthTarget,busy:boolean,close:()=>void}) {
  const store=useActionPanel(target)
  const {desk,error,waiting}=store.screen
  return <DecisionPanel title="操作核对" close={close} busy={store.submitting} error={error}>
    <div className="actionPanel col" onKeyDown={event=>{if (event.key==='Enter') event.stopPropagation()}}>
      {waiting&&<p role="status" className="mute">{waiting}</p>}
      {/* 仅在实际核对印记变化时重置编辑和历史，同状态刷新保留展开项和输入。 */}
      {desk&&<Content key={desk.stamp} desk={desk} busy={busy} store={store} close={close}/>}
      {error&&<div className="row actionButtons">
        <button type="button" className="btn" onClick={close}>返回任务</button>
        <button type="button" className="btn" disabled={busy} onClick={()=>void store.read()}>重新核对</button>
      </div>}
    </div>
  </DecisionPanel>
}

/** 原步骤按完整归属挂载。演练包才提供专用桥，用户点开摘要后仅按原目标核对操作。 */
export function ActionPanel({target,label,busy}:Props) {
  const [open,show]=useState(false)
  if (!window.actionApproval||!label) return null
  return <div className="actionEntry row">
    {/* 原步骤曾把服务给的标签和按钮各渲染一次。只保留一个有名称的入口，缺少标签时不显示。 */}
    <button type="button" className="link center" disabled={busy} onClick={()=>show(true)}><ShieldCheck/>{label}</button>
    {open&&<Editor target={target} busy={busy} close={()=>show(false)}/>}
  </div>
}

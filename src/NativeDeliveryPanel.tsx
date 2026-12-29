import {useEffect,useRef,useState} from 'react'
import {History} from 'lucide-react'
import type {DeliveryTarget,DeliveryView,NativeDeliveryCommand} from '../shared/nativeDelivery'
import {DecisionPanel} from './DecisionPanel'
import {NativeDeliveryEvidence,deliveryStages} from './NativeDeliveryEvidence'
import {ReviewTime} from './ReviewPanelEvidence'
import {usePermitDeadline} from './usePermitDeadline'
import {useExitDrafts} from './useExitDrafts'
import './reviewPanel.css'

type Action={op:'read'|'collect'|'submit'|'accept'|'prepareUndo'|'undo'}|{op:'return';reasons:string[]}|{op:'resolve';issue:string}
type Draft={stamp:string;value:string}
type Control={view:DeliveryView;busy:boolean;act:(action:Action)=>void;edit:(draft?:Draft)=>void;draft?:Draft}
const labels={collect:'整理本版成果',submit:'提交本版验收',accept:'验收此版本'}

/** 只从本项目当前版生成按钮对应的决定。旧版和跨范围响应都不能成为下一次提交或撤销的凭证。 */
function request(target:DeliveryTarget,action:Action,view?:DeliveryView):NativeDeliveryCommand|undefined {
  const base={...target,requestId:crypto.randomUUID()}
  if(action.op==='read')return {...base,op:'read'}
  if(!view)return
  const {stamp}=view
  if(action.op==='collect')return {...base,stamp,op:'collect'}
  const row=view.editions.at(-1)
  if(!row||row.version!==target.version)return
  const proof={...base,stamp,edition:row.id}
  if(action.op==='undo')return view.undo?{...proof,op:'undo',ticket:view.undo.ticket}:undefined
  if(action.op==='return'||action.op==='resolve')return {...proof,...action}
  return {...proof,op:action.op}
}

/** 离开撤销确认页时只释放眼前的单次票，不影响其他窗口后来取得的许可。失联时服务仍按原期限撤权。 */
function discard(view?:DeliveryView) {
  if(!view?.undo)return
  const {scopeId,taskId,version}=view
  const command=request({scopeId,taskId,version},{op:'undo'},view)
  if(command?.op==='undo')void window.bandi.nativeDelivery?.({...command,op:'discardUndo'}).catch(()=>{})
}

/** 只在进入这张交付卡时读一次。原任务通知使旧决定失效，未提交的退回正文保留供本人对照。 */
function useDelivery(target:DeliveryTarget) {
  const [view,show]=useState<DeliveryView>(),[busy,setBusy]=useState(false)
  const [error,fail]=useState(''),[notice,report]=useState('')
  const [draft,edit]=useState<Draft>()
  const pending=useRef(''),active=useRef<DeliveryView|undefined>(undefined)
  useExitDrafts('decision',()=>Number(!!draft?.value.trim()))
  // 先锁对应窗口请求号，防止状态渲染前重复点击。任何失败都要求重读，绝不代用户自动重发写操作。
  async function act(action:Action) {
    if(pending.current||error&&action.op!=='read')return
    const command=request(target,action,active.current)
    if(!command)return
    pending.current=command.requestId
    setBusy(true)
    fail('')
    report('')
    try {
      if(action.op==='read')discard(active.current)
      const answer=await window.bandi.nativeDelivery!(command)
      const page=answer.view
      if(pending.current!==command.requestId){discard(page);return}
      // 原项目和分工版必须逐一符合；离开范围时及时清除已经显示的敏感材料，保留本地草稿。
      if(answer.requestId!==command.requestId||!page||page.scopeId!==target.scopeId||
        page.taskId!==target.taskId||page.version!==target.version) {
        discard(active.current)
        show(active.current=undefined)
        fail(answer.error||'未取得本次决定的回执，请先重新核对。')
        return
      }
      show(active.current=page)
      report(answer.notice??'')
      if(action.op==='return')edit(undefined)
    } catch {if(pending.current===command.requestId)fail('操作结果尚未核实，请先重新读取本版。')}
    finally {
      if(pending.current===command.requestId) {
        pending.current=''
        setBusy(false)
      }
    }
  }
  useEffect(()=>{
    void act({op:'read'})
    const stop=window.onOrgChange?.(scope=>{
      if(scope!==target.scopeId||pending.current)return
      discard(active.current)
      show(active.current=undefined)
      fail('原任务有变化，请重新核对后再决定。')
    })
    // 版本变更使用外层独立键卸载本卡。迟到响应不能穿透到新任务或悄悄留下撤销能力。
    return ()=>{stop?.();pending.current='';discard(active.current)}
  },[])
  return {view,error,notice,busy,draft,edit,act}
}

/** 每行一条独立意见。只在原版核对号仍匹配时允许确认，重复、空行和超长项不能混入实际决定。 */
function reasons(draft:Draft) {
  const items=draft.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean)
  const valid=items.length>0&&items.length<=12&&items.every(value=>value.length<=500)&&new Set(items).size===items.length
  return {valid,items}
}

/** 主动作、退回和逐项核实互不兼任。用户提交后需要再次明确点击验收，撤销也有独立的全文核对页。 */
function Actions({view,act,edit,busy,draft}:Control) {
  const fresh=usePermitDeadline(view.undo?.expiresAt,()=>act({op:'read'}))
  if(view.undo)return <>
    <button type="button" className="btn" disabled={busy} onClick={()=>act({op:'read'})}>取消撤销</button>
    <button type="button" className="btn primary" disabled={busy} onClick={()=>act({op:fresh()?'undo':'read'})}>仅允许本次撤销</button>
  </>
  if(draft) {
    const {valid,items}=reasons(draft)
    return <>
      <button type="button" className="btn" disabled={busy} onClick={()=>edit()}>取消退回</button>
      <button type="button" className="btn primary" disabled={busy||!valid||draft.stamp!==view.stamp}
        onClick={()=>act({op:'return',reasons:items})}>确认退回</button>
    </>
  }
  const direct=view.available.find(op=>op==='collect'||op==='submit'||op==='accept')
  return <>
    {view.available.includes('prepareUndo')&&<button type="button" className="btn" disabled={busy}
      onClick={()=>act({op:'prepareUndo'})}>预览撤销</button>}
    {view.available.includes('return')&&<button type="button" className="btn" disabled={busy}
      onClick={()=>edit({stamp:view.stamp,value:''})}>退回修改</button>}
    {direct&&<button type="button" className="btn primary" key={direct} disabled={busy}
      onClick={()=>act({op:direct})}>{labels[direct]}</button>}
  </>
}

/** 展示本次撤销的完整目标，或只读历史及本版证据。历史里没有任何可提交的按钮。 */
function Body({view,draft,edit,act,busy,history}:Control&{history:boolean}) {
  const {editions,undo,version}=view
  if(history)return <section className="deliveryHistory">
    <p className="small">以前的记录仅供核对，不作为本版验收依据。</p>
    {editions.filter(row=>row.version!==version).reverse().map(row=><details key={row.id}>
      <summary>交付 v{row.number} · 分工 v{row.version} · {deliveryStages[row.stage]} · <ReviewTime at={row.createdAt}/></summary>
      <NativeDeliveryEvidence row={row}/>
    </details>)}
  </section>
  if(undo)return <section className="deliveryFile">
    <b>恢复本次写入前的文件</b>
    <p className="warm">只还原下面这一份文件。已执行的命令和交接无法撤回。本次核对截至 <ReviewTime at={new Date(undo.expiresAt).toISOString()}/>。</p>
    <p>{undo.path}</p><pre>{undo.patch}</pre>
  </section>
  if(draft)return <section className="deliveryReturn">
    <label>退回意见
      <textarea rows={5} value={draft.value} disabled={busy} placeholder="每行写一条需要修改的内容"
        onChange={event=>edit({...draft,value:event.target.value})}/>
    </label>
    <p className="small">最多 12 条，每条不超过 500 字，请合并重复意见。退回后，在原任务重新确认分工。</p>
    {draft.stamp!==view.stamp&&<p className="warm">材料已变化，旧草稿只能复制对照。</p>}
  </section>
  const latest=editions.at(-1)
  // 对尚未生成本版的任务只给出原任务下一步，不把旧版误标为当前。
  return <>
    {latest?.version===version&&<NativeDeliveryEvidence row={latest} busy={busy}
      resolve={view.available.includes('resolve')?issue=>act({op:'resolve',issue}):undefined}/>}
    {view.reason&&latest?.reason!==view.reason&&<p className="warm">{view.reason}</p>}
    {view.available.includes('collect')&&<p>已收到各步骤回报。整理后可核对本版材料，再决定是否提交。</p>}
    {view.available.includes('submit')&&<p className="deliveryHint">提交后仍需你单独验收本版。</p>}
    {view.available.includes('accept')&&<p className="deliveryHint">验收仅适用于所示成果及已核实的范围。请确认本版要求都已满足。</p>}
  </>
}

/** 复用原交付页的布局、键盘隔离和焦点归还。多击不能在同一位置顺带触发下一步决定。 */
function DeliveryDialog({target,close}:{target:DeliveryTarget;close:()=>void}) {
  const {view,error,notice,busy,act,draft,edit}=useDelivery(target)
  const [history,compare]=useState(false)
  const row=view?.editions.at(-1)
  return <DecisionPanel title="交付与验收" busy={busy} close={close} error={error}>
    <div className="deliveryReview col" onClickCapture={event=>{
      if(event.target instanceof Element&&event.target.closest('button')&&(!event.isTrusted||event.detail>1)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }} onKeyDownCapture={event=>{
      if(event.target instanceof HTMLButtonElement&&(event.key==='Enter'||event.repeat))event.preventDefault()
      if(event.key==='Enter')event.stopPropagation()
    }}>
      {view&&<>
        <header>
          <div className="spread"><small>分工 v{view.version}</small>
            {!draft&&!view.undo&&view.editions.some(item=>item.version!==view.version)&&
              <button type="button" className="link center" disabled={busy} onClick={()=>compare(!history)}>
                <History/>{history?'返回当前版':'查看旧版'}</button>}</div>
          <div className="spread"><h3>{view.title}</h3>
            {!history&&row?.version===view.version&&<span className="pill">交付 v{row.number} · {deliveryStages[row.stage]}</span>}</div>
          {!history&&notice&&<p role="status" className="deliveryNotice">{notice}</p>}
        </header>
        <div className="choices deliveryBody" key={history?'history':draft?'return':view.undo?'undo':row?.id}>
          <Body {...{view,busy,act,draft,edit,history}}/>
        </div>
      </>}
      {!view&&draft&&<section className="deliveryReturn"><label>未提交意见<textarea readOnly value={draft.value}/></label></section>}
      <footer className="row">
        {busy&&<span role="status" className="small">正在核对本版记录…</span>}
        <button type="button" className="btn" disabled={busy} onClick={close}>返回任务</button>
        {(error||!history&&!draft&&!view?.undo)&&<button type="button" className="btn" disabled={busy}
          onClick={()=>act({op:'read'})}>重新核对</button>}
        {!error&&view&&!history&&<Actions {...{view,busy,act,draft,edit}}/>}
      </footer>
    </div>
  </DecisionPanel>
}

/** 入口仅存在于有原生交付能力的实际任务工作卡。分工版本一旦变化，原窗口持有的核对信息不再有效。 */
export function NativeDeliveryPanel({scopeId,taskId,version,busy}:DeliveryTarget&{busy?:boolean}) {
  const [opened,open]=useState('')
  if(!window.bandi.nativeDelivery)return null
  const key=JSON.stringify([scopeId,taskId,version])
  return <>
    <button type="button" className="btn" disabled={busy} onClick={()=>open(key)}>查看交付</button>
    {opened===key&&<DeliveryDialog key={key} target={{scopeId,taskId,version}} close={()=>open('')}/>}
  </>
}

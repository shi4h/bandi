import {useEffect,useEffectEvent,useRef,useState} from 'react'
import {useExitDrafts} from './useExitDrafts'
import type {PlanAnswer,PlanBatchPart,PlanCommand,PlanPart,PlanScope} from '../shared/plan'
import {DecisionPanel} from './DecisionPanel'
import './planSplit.css'

type Props={
  initial:string
  originJob?:string
  busy:boolean
  error?:string
  request:(command:PlanCommand)=>Promise<PlanAnswer|undefined>
  followUp?:(text:string)=>void
  converted?:(message:string)=>void
  close:()=>void
}
type Choice=Pick<PlanPart,'index'|'text'|'reason'|'followUp'>&{options:PlanScope[],selected:boolean,target:string}

/** 只采用本机服务提供的分句和范围。重名或未指定时留空，不让下拉框默认选中列表首项。 */
function choices(parts:PlanPart[],scopes:PlanScope[]):Choice[]{
  return parts.map(({index,text,reason,scopeId,choices,followUp})=>{
    const options=scopes.filter(scope=>choices.includes(scope.id))
    const target=options.find(scope=>scope.id===scopeId)?.id??''
    return {index,text,reason,followUp,options,selected:options.length>0,target}
  })
}

/** 普通问答、指代不明或多个范围共用一段时没有可选目标，原文和处理建议仍留在用户面前。 */
function Part({row,change}:{row:Choice,change:(row:Choice)=>void}){
  const {index,selected,text,target,options,reason}=row
  const label='第'+(index+1)+'项'
  const unresolved=selected&&!target
  return <section className="source splitRow">
    <label className="row">
      <input aria-label={'选入'+label} type="checkbox" checked={selected} disabled={!options.length}
        onChange={event=>change({...row,selected:event.target.checked})}/>
      <span className="flex"><small>{label}</small><span className="excerpt">{text}</span></span>
    </label>
    <div className="splitTarget">
      {options.length?<select aria-label={label+'范围'} value={target} disabled={!selected}
        onChange={event=>change({...row,target:event.target.value})}>
        <option value="" disabled>请选择范围</option>
        {options.map(scope=><option key={scope.id} value={scope.id}>{scope.name} · 编号 {scope.number}</option>)}
      </select>:<span className="pill">不生成草案</span>}
      {(!options.length||unresolved)&&reason&&<small className={unresolved?'warm':''}>{reason}</small>}
      {!!options.length&&!selected&&<small>本次已排除</small>}
    </div>
  </section>
}

/** 在主会话本机预览分句，用户逐条选择后才提交对应位置。生成草案不确认分工，也不带入附件。 */
export function PlanSplit({initial,originJob,busy,error,request,close,followUp,converted}:Props){
  const [message,setMessage]=useState(initial)
  const [rows,setRows]=useState<Choice[]>()
  const [abandon,setAbandon]=useState(false)
  const [changed,setChanged]=useState(false)
  const [previous,remember]=useState<PlanBatchPart[]>([])
  const sending=useRef(false)
  const panel=useRef<HTMLDivElement>(null)
  const dirty=initial!==message
  const included=rows?.filter(row=>row.selected)??[]
  const missing=included.filter(row=>!row.options.some(scope=>scope.id===row.target)).length
  const valid=!!message.trim()&&message.length<=8000
  const ready=valid&&!missing&&included.length>0
  // 仅比较同一原文、同一分句和实际选择的范围。用户可另建新单，但不能把新请求误认成回查旧单。
  const repeated=included.filter(row=>previous.some(part=>part.scopeId===row.target&&part.index===row.index))
  const single=rows?.length===1&&rows[0].followUp&&!dirty&&followUp

  // 编辑仅留在本窗口，退出桌面应用时交由宿主保护未保存的消息，不能自动创建任务。
  useExitDrafts('plan',()=>Number(dirty))

  /** 分句位置随正文变化，即使用户改回原文也须重新核对，不能沿用上次的分句编号。 */
  function edit(value:string){
    if(sending.current)return
    if(rows)setChanged(true)
    setRows(undefined)
    remember([])
    setMessage(value)
  }

  /** 防止同一轮双击生成两批草案。预览与生成均通过原服务重验，失败时保留原文和本次选择。 */
  async function submit(kind:'split'|'batch'){
    if(sending.current||busy||abandon||!valid||kind==='batch'&&!ready)return
    sending.current=true
    try{
      if(kind==='batch'){
        // 原文只提交给主会话本机服务。每个子项仅由范围和分句位置确定，不传附件或其他权限。
        const items=included.map(({index,target})=>({index,scopeId:target}))
        // 改写内容按本人输入保存。只有未改动的答复才交给本地服务重验来源，原问题永远不进项目。
        const result=await request({kind,message,items,...(!dirty&&originJob?{originJob}:{})})
        // 只有原文全部落成草案，才提示本人清空对应输入。排除部分要求、弹窗改写或回执丢失时原稿要保留。
        if(result?.draftIds?.length===items.length&&!dirty&&items.length===rows?.length)converted?.(message)
        return
      }
      const answer=await request({kind,message})
      if(!answer?.parts||!answer.list)return
      setRows(choices(answer.parts,answer.list.scopes))
      remember(answer.previous??[])
      setChanged(false)
    }finally{sending.current=false}
  }

  /** 关闭和 Esc 采用同一放弃流程，避免把尚未生成的本地编辑当作主会话已保存的草稿。 */
  function dismiss(){
    if(busy||sending.current)return
    if(dirty)setAbandon(true)
    else close()
  }

  /** 连续按 Esc 时 Chromium 的第二次取消可能无法阻止，导致原生弹窗隐藏且编辑仍未释放。
   * 仅在本弹窗按键时走关闭保护，中文输入法的取消键保留给输入法。 */
  const escape=useEffectEvent((event:KeyboardEvent)=>{
    if(event.key!=='Escape'||event.isComposing||event.defaultPrevented)return
    // 禁用编辑区或焦点按钮时按键可能落到 body，只有本窗独占模态层时才接管该按键。
    const dialog=panel.current?.closest('dialog')
    if(!dialog?.open||document.querySelectorAll('dialog:modal').length!==1)return
    event.preventDefault()
    dismiss()
  })
  useEffect(()=>{
    window.addEventListener('keydown',escape)
    return ()=>window.removeEventListener('keydown',escape)
  },[])

  /** 每次只更新原分句，不用勾选后的列表下标替换服务端编号。 */
  function replace(choice:Choice){
    setRows(previous=>previous?.map(row=>row.index===choice.index?choice:row))
  }

  return <DecisionPanel title="拆分任务" busy={busy} error={error} close={dismiss}>
    <div className="choices planSplit" ref={panel} inert={abandon||busy}>
      {originJob&&<p className="small">{dirty?'已编辑，按新消息建单，不再关联原答复。':'确认后可从主会话任务回看原问答。项目只收到所选文字。'}</p>}
      <label>拆单消息<textarea aria-label="拆单消息" rows={3} maxLength={8000} value={message}
        placeholder="每项写明项目名和目标，用逗号或换行分隔。" onChange={event=>edit(event.target.value)}/></label>
      <div className="spread splitHint">
        <small>只在本机拆分。每份草案只含所选片段，不带附件，分工需另行确认。</small>
        <button className="btn" disabled={!valid||busy||!!rows} onClick={()=>submit('split')}>预览拆分</button>
      </div>
      {message.length>8000&&<p className="warm" role="alert">请将本次消息缩短到 8000 字以内。</p>}
      {changed&&<p role="status" className="warm">消息已修改，请重新预览拆分。</p>}
      {rows&&<><h3>逐项核对范围</h3>{rows.map(row=><Part key={row.index} row={row} change={replace}/>)}</>}
      {/* 只转交用户当前单条追问，不复制混合正文或放弃本窗新编辑。选择任务和记录仍在不同步骤。 */}
      {single&&<button className="btn" disabled={busy} onClick={()=>single(message)}>选择原任务追加</button>}
      {!!repeated.length&&<p className="warm" role="status">
        {repeated.map(row=>'第'+(row.index+1)+'项').join('、')}已在相同范围拆过。继续会另建草案，原草案和任务保持不变。
      </p>}
    </div>
    <div className="footer row splitActions">
      {abandon?<><p className="warm flex">放弃对拆单消息的修改？</p>
        <button className="btn" onClick={()=>setAbandon(false)}>继续编辑</button>
        <button className="btn primary" onClick={close}>放弃编辑并关闭</button></>:<>
        <span className="flex small" role="status">{!rows?'预览后可逐项排除。':missing?
          '还有 '+missing+' 项需要选择范围或取消勾选。':'已选 '+included.length+' 项，共 '+rows.length+' 项'}</span>
        <button className="btn" disabled={busy} onClick={dismiss}>取消</button>
        <button className="btn primary" disabled={busy||!ready} onClick={()=>submit('batch')}>
          {repeated.length?'另建独立草案':'生成独立草案'}</button>
      </>}
    </div>
  </DecisionPanel>
}

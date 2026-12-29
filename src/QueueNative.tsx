import {useEffect,useRef,useState} from 'react'
import type {NativeQueueReview,QueueGroup,QueueRow} from '../shared/queue'
import type {Controls} from './QueueCards'
import {usePermitDeadline} from './usePermitDeadline'
import {readExecution} from './useQueue'

type Props=Controls&{group:QueueGroup,row:QueueRow}
type State={review?:NativeQueueReview,error?:string,submitted?:true}

/** 首次设置和后续追加分开。只允许正整数，窗口不取整或擅自把空白次数改为默认授权。 */
function validCount(value:string){
  return Number.isSafeInteger(Number(value))&&Number(value)>0
}

/** 复用名额输入外观。通过 label 同时说明作用范围，设置本机名额与给一个任务授权调用不可混淆。 */
function Count({label,value,change,disabled}:{label:string,value:string,change:(text:string)=>void,disabled:boolean}){
  return <label className="spread queueQuantity queueAllowance">
    <span>{label}</span>
    <input type="number" min={1} step={1} value={value} disabled={disabled} onChange={event=>change(event.target.value)}/>
  </label>
}

/** 只展示服务本次重新生成的收件人、目录和正文。选择本步只读预览，用户确认前不消耗名额或调用次数。 */
export function QueueNative({row,group,scopeId,submit,disabled}:Props){
  const {itemId,token}=row
  const [state,display]=useState<State>({})
  const [capacity,setCapacity]=useState('1')
  const [allowance,setAllowance]=useState('1')
  const [request,reload]=useState(0)
  const current=useRef(0)
  const {review,submitted,error}=state
  // 休眠或静置超过服务时限后撤下正文和确认按钮，禁止在旧票上重复取得投递资格。
  const fresh=usePermitDeadline(review?.expiresAt,at=>{
    if(at===review?.expiresAt)display({error:'核对已过期。请重新核对本次输入和权限。'})
  })
  useEffect(()=>{
    const generation=++current.current
    display({})
    // 只读核对也可能晚于窗口切换。用局部代次隔离重读及失权通知，不给旧应答恢复确认按钮的机会。
    void readExecution({kind:'nativePreview',itemId,token,scopeId}).then(result=>{
      if(current.current===generation)display(result)
    }).catch(()=>{
      if(current.current===generation)display({error:'未能核对本次发送，请查看原分工和客户端设置。'})
    })
    const release=window.onOrgChange?.(id=>{
      if(id!==group.scopeId)return
      // 当前范围的任职、目录或规则已更新。旧页不在后台重新取得输入，须由用户再次主动核对。
      current.current++
      display({error:'本范围已变化，请重新核对。'})
    })
    return ()=>{current.current++;release?.()}
  },[itemId,token,scopeId,group.scopeId,request])

  if(submitted)return <p role="status">已交回本次决定。请查看队列回执，缺少回执时按原编号核实。</p>
  if(error)return <><p role="alert" className="warm">{error}</p>
    <button className="btn" disabled={disabled} onClick={()=>reload(value=>value+1)}>重新核对</button></>
  if(!review)return <p role="status">正在核对本步输入和授权…</p>

  const {model,recipient,permission,paths,input,notice,initialCapacity,initialBudget,expiresAt,ticket}=review
  const valid=(!initialCapacity||validCount(capacity))&&(!initialBudget||validCount(allowance))
  /** 只交回同一行的核对号与首次设置。正文、路径和客户端都不由当前页面反向提交。 */
  function confirm(){
    if(disabled||!valid)return
    if(!fresh())return display({error:'核对已过期。请重新核对本次输入和权限。'})
    // 发送决定只消费一次。重查由外层按原编号处理，不自动生成第二个请求。
    display({submitted:true})
    submit({kind:'nativeConfirm',itemId,token,scopeId,ticket,
      ...(initialCapacity?{capacity:Number(capacity)}:{}),...(initialBudget?{allowance:Number(allowance)}:{})})
  }
  return <>
    <div className="queueTarget">
      <b>{row.title}</b>
      <p>执行者　{row.executor} · {row.engine}</p>
      <p className="excerpt">发送至　{recipient}</p>
      <p className="excerpt">模型　{model||'客户端默认'}</p>
      <p>{permission==='ask'?'可申请写入或运行测试，每项另行授权。':'本次只读，不能写入或执行命令。'}</p>
      {notice&&<p className="explain">{notice}</p>}
    </div>
    <h4>所选目录</h4>
    {paths.length?paths.map(path=><p key={path} className="excerpt">{path}</p>):<p>未选择目录</p>}
    <h4>交给模型的全文</h4>
    <textarea readOnly rows={9} aria-label="交给模型的全文" value={input}/>
    {initialCapacity&&<Count label="本机并发名额" value={capacity} change={setCapacity} disabled={disabled}/>}
    {initialBudget?<Count label="本任务调用额度" value={allowance} change={setAllowance} disabled={disabled}/>:
      <p>本任务剩余 {group.budget.limit-group.budget.used-group.budget.held} 次。</p>}
    <p className="warm">启动后计入一次本机调用。外部服务可能保留输入并计费，实际费用以服务方为准。</p>
    <p className="small">核对有效至 {new Date(expiresAt).toLocaleTimeString('zh-CN')}。确认后在有效期内按顺序执行。</p>
    <button className="btn primary" disabled={disabled||!valid} onClick={confirm}>确认并加入队列</button>
  </>
}

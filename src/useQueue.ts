import {useEffect,useRef,useState} from 'react'
import type {OrgAnswer} from '../shared/org'
import type {NativeQueueCommand,QueueAnswer,QueueCommand,QueueView} from '../shared/queue'

export type Mutation=Exclude<QueueCommand,{kind:'list'|'nativePreview'}>
type Ticket={requestId:string,command:QueueCommand,lane?:string}
type Options={scopeId?:string,initial?:QueueView,onChanged:()=>void,receive:(answer:QueueAnswer,ticket:Ticket)=>void}
// 每个窗口按入口保留未核实的原请求，关闭面板后仍可同号核对，不把正文写到共享存储。
const waiting=new Map<string,Ticket>()
/** 撤回回执可能在关窗调查后才带回正文。按所有面板的原请求计数，退出时先提示在途请求，不能重发撤回。 */
export function unconfirmedQueue(){
  return waiting.size
}

const refusal:Record<string,string>={
  INVALID_REQUEST:'请核对所选操作、输入内容和次数。',
  SCOPE_DENIED:'请核对原任务、任职及文字指向的范围。未发内容仍在本窗口。',
  REVISION_CONFLICT:'队列或方案已变化，请刷新后重新核对。',
  REQUEST_CONFLICT:'请求与原记录不符，请查阅事件记录。',
  SOURCE_CHANGED:'客户端、输入或目录已变化，请核对设置、授权和项目索引。',
  SOURCE_LIMIT:'目录过大，请缩小范围后核对索引。'
}

/** 把原编号和命令交给当前队列桥，返回待核验的应答。lane 只定位本窗口草稿，不参与服务的执行目标选择。 */
async function ask({requestId,command}:Ticket){
  let timer:ReturnType<typeof setTimeout>|undefined
  const timeout=new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(Error('OUTCOME_UNKNOWN')),30000)
  })
  // 超时仅结束本次等待，不能据此认定未执行。迟到答复不触发新请求。
  try{
    if(!window.organization)throw Error('SCOPE_DENIED')
    return await Promise.race([window.organization({op:'queue',requestId,command}),timeout])
  }finally{clearTimeout(timer)}
}

/** 按 ticket 的原请求号核验应答。受理返回队列快照与回执，明确拒绝返回空值，其余抛出结果未知。 */
function verified(result:OrgAnswer,ticket:Ticket){
  if(result.requestId!==ticket.requestId)throw Error('OUTCOME_UNKNOWN')
  if(result.error&&!result.queue&&refusal[result.error])return
  if(!result.queue?.view||result.error)throw Error('OUTCOME_UNKNOWN')
  // 撤回和取回原文是两项事实。原任职失效时服务可拒绝返还正文，不能据此堵住队列或覆盖已有稿。
  const {command}=ticket
  if(command.kind==='act'&&command.action==='withdraw'&&!result.queue.restored&&!result.queue.restoreBlocked)
    throw Error('OUTCOME_UNKNOWN')
  return result.queue
}

/** 原生核对只取当前一条的可发送正文。只读超时不留下写入票，不接受另一条目或另一修订的预览。 */
export async function readExecution(command:Extract<NativeQueueCommand,{kind:'nativePreview'}>){
  const ticket={requestId:crypto.randomUUID(),command}
  const result=await ask(ticket)
  const answer=verified(result,ticket)
  if(!answer)return {error:refusal[result.error!]}
  // 服务只允许可公开的提示到达此处，渲染层不直接展示本机程序异常。
  if(answer.executionIssue)return {error:answer.executionIssue}
  const review=answer.execution
  if(!answer.view.native||review?.itemId!==command.itemId||review.token!==command.token||!review.ticket)
    throw Error('OUTCOME_UNKNOWN')
  return {review}
}

/** 任职、来源或队列变化后先收起上一份短文。失权或刷新失败时不能让缓存正文继续留在列表。 */
function withoutPreview(view?:QueueView){
  if(!view)return
  return {...view,groups:view.groups.map(group=>({...group,
    rows:group.rows.map(row=>({...row,inputPreview:undefined}))}))}
}

/** 返回当前入口的快照、请求状态和操作入口。receive 处理本窗口受理结果，onChanged 通知父页重读工作卡。 */
export function useQueue({scopeId,initial,onChanged,receive}:Options){
  const entry=scopeId??'hub'
  const [view,display]=useState<QueueView|undefined>(initial)
  const [busy,lock]=useState(false)
  const [error,fail]=useState('')
  const [notice,report]=useState('')
  const [pending,hold]=useState(waiting.get(entry))
  const active=useRef('')
  const refreshLater=useRef(false)

  /** 每次处理一份 ticket。后台读取不锁住输入框，切换入口后丢弃旧应答，未核实的写入保留原编号。 */
  async function run(ticket:Ticket,background=false){
    const {command,requestId}=ticket
    const reading=command.kind==='list'
    if(active.current)return
    active.current=requestId
    if(!background){lock(true);fail('');report('')}
    // 调用桥前先登记写入，防止按钮尚未禁用时的第二次点击重复提交。
    if(!reading)waiting.set(entry,ticket)
    try{
      const result=await ask(ticket)
      if(active.current!==requestId)return
      const answer=verified(result,ticket)
      // 只有受理或明确拒绝才释放原编号，不能把请求超时解释成用户可以另发一份。
      if(!reading){waiting.delete(entry);hold(undefined)}
      if(!answer){
        fail(refusal[result.error!])
        // 整个入口失权就撤下视图。单项请求被拒绝时收起旧短文，保留用户在原输入处纠正文字的机会。
        if(reading&&result.error==='SCOPE_DENIED')display(undefined)
        else display(withoutPreview)
        if(!reading&&['SCOPE_DENIED','REVISION_CONFLICT','SOURCE_CHANGED'].includes(result.error!))refreshLater.current=true
        return
      }
      // 请求期间若又收到变动通知，当前应答可能已过期，短文必须等下一份授权快照。
      display(refreshLater.current?withoutPreview(answer.view):answer.view)
      if(!reading){
        // 派发前的预算和名额设置也有回执。只有服务报告工作变化时才要求父页刷新工作卡。
        report(answer.notice??'本机已记录。')
        receive(answer,ticket)
        if(answer.changed?.length)onChanged()
      }
    }catch{
      // 已被新请求取代的失败不能覆盖当前提示。读取失败可刷新，写入结果不明则只能按原编号核对。
      if(active.current!==requestId)return
      display(withoutPreview)
      if(!reading)hold(ticket)
      fail(reading?'未能读取本机队列，请刷新。':'回执尚未核实，请按原编号核对，勿重新提交。')
    }finally{
      // 旧读取可能晚于新决定结束，只允许当前持有请求号的一方解除忙碌状态。
      if(active.current===requestId){
        active.current=''
        lock(false)
        // 写入期间到达的多次通知只合并为一次只读刷新。
        if(refreshLater.current){refreshLater.current=false;refresh(true)}
      }
    }
  }

  /** 用户主动刷新和订阅读取都不改变任何队列状态，不覆盖正在编辑的草稿。 */
  function refresh(background=false){
    // 服务已核停时，旧“仍在占用”的提示会与最新状态相冲突。后台刷新只清提示，保留输入和焦点。
    if(background)report('')
    display(withoutPreview)
    if(active.current){refreshLater.current=true;return}
    void run({requestId:crypto.randomUUID(),command:{kind:'list',scopeId}},background)
  }
  useEffect(()=>{
    // 通知入口携带已经按原版本重查的队列。首帧不能再用一次无条件列表覆盖刚核实的回合。
    if(!initial)refresh()
    // 任务占用会跨范围变化，队列通知需要重读。组织事件只关心本范围的任职、目录和方案。
    const releaseQueue=window.onQueueChange?.(()=>refresh(true))
    const releaseOrg=window.onOrgChange?.(id=>{if(!scopeId||scopeId===id)refresh(true)})
    // 解除两路订阅并使旧应答失效，避免卸载后把未核实的写入误当作已经处理完毕。
    return ()=>{active.current='';releaseQueue?.();releaseOrg?.()}
  },[scopeId])

  /** 为新决定分配一次请求号，lane 只供受理后比对草稿。允许用户操作取代后台读取，不允许越过待核实写入。 */
  function submit(command:Mutation,lane?:string){
    if(waiting.has(entry)||busy)return
    if(active.current)active.current=''
    void run({requestId:crypto.randomUUID(),command,lane})
  }
  // 用户主动核对时复用原命令和原编号，不能从已更新的页面重新组装命令或隐式重试。
  return {view,busy,pending,error,notice,refresh,submit,
    verify:()=>{if(pending&&!busy)void run(pending)}}
}

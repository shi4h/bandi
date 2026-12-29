import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import type {ActionEntry,ActionKind,AuthCommand,AuthDesk,AuthTarget} from '../shared/auth'

type Intent={op:'propose',kind:ActionKind}|{op:'decide',approvalId:string,allow:boolean,reason:string,followUp?:'command'|'undo'}
type Screen={desk?:AuthDesk,error?:string,waiting?:string,changed?:boolean,checking?:boolean}
const warnings:Record<string,string>={
  SCOPE_DENIED:'当前步骤或目录已无权访问，请回原项目核对。',
  SOURCE_CHANGED:'原件、目录或程序已变化，旧申请不能继续使用。',
  REVISION_CONFLICT:'任务或申请已更新，请重新核对当前步骤。',
  OUTCOME_UNKNOWN:'尚未核实本次操作结果。请查看原记录，不要重复执行。',
  OFFLINE:'与本机服务的连接已断开，请恢复连接后核对记录。'
}

/** 只按原项目、任务、步骤与分工版本认领回执。任务标题相同或换版后都不能复用已展开的请求。 */
function matches(a:AuthTarget,b:AuthTarget) {
  return a.scopeId===b.scopeId&&a.taskId===b.taskId&&a.stepId===b.stepId&&a.version===b.version
}

/** 按当前项目读取，不把错误原文、程序参数或本机异常带入提示。提交后失联按结果未明处理。 */
async function request(command:Exclude<AuthCommand,{op:'leave'}>):Promise<Screen> {
  const unknown=command.op==='read'?warnings.OFFLINE:warnings.OUTCOME_UNKNOWN
  try {
    const reply=await window.actionApproval?.(command)
    if (!reply||reply.requestId!==command.requestId) return {error:unknown}
    // 失败回执可能同时附带其他数据。未完成身份检查前不显示内容，也不允许再次提交旧决定。
    if (reply.error) return {error:warnings[reply.error]??unknown}
    if (!reply.desk||!matches(command.target,reply.desk.target)) return {error:unknown}
    return {desk:reply.desk}
  } catch {return {error:unknown}}
}

/** 有效期由服务签发，本地只负责到时撤下决定入口。计时器延迟或窗口休眠时，实际点击还须再比一次。 */
function expired(entry:ActionEntry) {
  return entry.state==='pending'&&!(Date.parse(entry.expiresAt)>Date.now())
}

/** 仅使屏幕上的旧许可失效。到期不替用户申请新动作，也不把本地时间推断写进实际回执。 */
export function useExpiry(entry?:ActionEntry) {
  const [,refresh]=useState(0)
  useEffect(()=>{
    if (!entry||entry.state!=='pending') return
    // 初次渲染与绑定计时器之间也可能刚好过期，此时立即更新，避免按钮可见但点击无效。
    const timer=setTimeout(()=>refresh(value=>value+1),Math.max(0,Date.parse(entry.expiresAt)-Date.now()+1))
    return ()=>clearTimeout(timer)
  },[entry])
  return !!entry&&expired(entry)
}

/** 一次打开只绑定原目标。通知只触发读取，旧回执、用户多点和双窗先后提交均不能替下一份请求作决定。 */
export function useActionPanel(initial:AuthTarget) {
  const [target]=useState(initial)
  const [screen,show]=useState<Screen>({})
  const sequence=useRef(0),submitting=useRef(false),signalled=useRef(false)
  const visible=useRef<AuthDesk|undefined>(undefined)
  const reviewed=useRef('')

  /** 主动重新核对才接纳新的待批印记。后台读取可以更新结果，但不能让原按钮直接批准别处发起的新申请。 */
  const read=useCallback(async(automatic=false)=>{
    if (submitting.current) {signalled.current=true;return}
    const ticket=++sequence.current
    visible.current=undefined
    // 同项目其他步骤也会触发通知。直接卸载会丢失本次拒绝草稿，自动重读时仅锁定提交，失权或印记变化才撤下。
    show(previous=>automatic&&previous.desk?{...previous,checking:true}:{waiting:'正在核对原步骤…'})
    // 只承认最近一次响应，窗口返回先后不能覆盖新的决定。待批请求变化时须再点一次重新核对。
    const result=await request({op:'read',target,requestId:crypto.randomUUID()})
    if (ticket!==sequence.current) return
    const desk=result.desk
    if (!automatic) reviewed.current=desk?.stamp??''
    // 只允许本人刚核对的待批申请。服务已给出结果时可直接阅读，不能将其再次批准。
    const changed=!!desk&&desk.stamp!==reviewed.current&&desk.entries.at(-1)?.state==='pending'
    if (!changed) visible.current=desk
    show({...result,changed})
  },[target])

  useLayoutEffect(()=>{
    const release=window.onActionChange?.(scopeId=>{if (scopeId===target.scopeId) void read(true)})
    void read()
    // 切换页面即作废所有在途读取，不重放决定，不向下一个弹窗传递上一份结果。
    return ()=>{sequence.current++;release?.()}
  },[read,target])

  /** 只提交当前页 desk 核实的操作。拒测后的预览必须另行选择，不能把原意图或旧窗口权限交给下一份申请。 */
  async function act(desk:AuthDesk,intent:Intent) {
    if (submitting.current||visible.current!==desk) return
    const entry=desk.entries.at(-1)
    if (intent.op==='decide') {
      if (entry?.state!=='pending'||entry.approvalId!==intent.approvalId||expired(entry)) return
      if(intent.followUp&&(!desk.allowFollowUp||entry.kind!=='command'||intent.allow))return
    } else if (!desk.available.includes(intent.kind)) return
    // 在第一次异步调用前锁住按钮，防止连点绕过渲染时差。即使允许也必须等独立回执才能说明是否执行。
    submitting.current=true
    const ticket=++sequence.current
    visible.current=undefined
    show({waiting:intent.op==='propose'?'正在核对申请…':'正在提交本次决定，等待回执…'})
    // 核对号来自原页，通信号只关联本次点击。面板在等待期间被撤下时不再交付该答复。
    const result=await request({...intent,target,stamp:desk.stamp,requestId:crypto.randomUUID()})
    if (ticket!==sequence.current) return
    // 提交阶段收到的变更信号合并为一次读取。失败保留明确提示，必须由本人重新查看，不重发原操作。
    submitting.current=false
    const refresh=signalled.current
    signalled.current=false
    reviewed.current=result.desk?.stamp??''
    // 成功和后台信号同时到达时以最新结果为准，失败则先让用户看到原错误。
    if (refresh&&result.desk) return read(true)
    visible.current=result.desk
    show(result)
  }
  return {screen,submitting:submitting.current,act,read}
}

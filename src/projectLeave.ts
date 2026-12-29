import type {AuthAnswer,AuthCommand} from '../shared/auth'

type Send=(command:Extract<AuthCommand,{op:'leave'}>)=>Promise<AuthAnswer>

/** 为一次已进入的项目生成退出函数。只撤销本窗的核对资格，不操作在途任务或已落账的回执。
 * scopeId 取自原项目视图，send 是本机审批通道。主动重选和组件清理共享同一次发送及结果。
 */
export function projectLeave(scopeId:string,send:Send){
  let pending:Promise<void>|undefined

  /** 核对退出回执与原请求。旧范围已不可用时仍可重新选项目，任何新页面都必须重新取权。 */
  async function notify(){
    const requestId=crypto.randomUUID()
    const reply=await send({op:'leave',scopeId,requestId})
    // 拒绝冒名、错序和带业务内容的回执。旧入口已失权只说明无可撤销的核对资格，不授予后续权限。
    if(reply.requestId!==requestId||reply.desk!==undefined||reply.error!==undefined&&reply.error!=='SCOPE_DENIED')
      throw Error('OUTCOME_UNKNOWN')
  }

  // 旧页面曾在同项目重选后才发出清理，误撤刚签发的资格。保留首个结果直到该页消失，失联也不重发。
  return ()=>pending??=notify()
}

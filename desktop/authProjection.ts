import type {DatabaseSync} from 'node:sqlite'
import type {ActionKind,ActionState,AuthTarget} from '../shared/auth'
import type {AuthContext} from './authContext'
import {verifyAuthSummary} from './authContext'
import {isApprovalStore} from './records'
import {fingerprint,type Item} from './queueRecords'

type Row={
  id:string,context:string,kind:ActionKind,state:ActionState,createdAt:string,expiresAt:string,
  decidedAt:string|null,attemptId:string,proved:number
}
const labels={write:'写入',command:'命令',undo:'撤销'}
const latest=`SELECT a.id,a.context,json_extract(a.spec,'$.kind') AS kind,a.state,a.createdAt,a.expiresAt,
  a.decidedAt,a.attemptId,a.proved
  FROM auth_evidence a WHERE a.scope=? AND a.taskId=? AND a.version=? AND a.step=? ORDER BY a.seq DESC LIMIT 1`

/** 只用已知状态和固定动作名称构造摘要。拒绝理由、程序、补丁、目录和原始回显只能在原项目重新核权后查看。 */
function describe(kind:ActionKind,state:ActionState){
  const action=labels[kind]
  switch(state){
    case 'pending':return {approval:'待授权',status:'待授权',reason:action+'需要单独授权，尚未执行。'}
    case 'approved':return {approval:'已授权',status:'等待结果',reason:action+'已授权，尚未收到执行结果。'}
    case 'running':return {approval:'已授权',status:'等待结果',reason:action+'已领取，等待本次操作回执。'}
    case 'denied':return {approval:'已拒绝'+action,status:'受阻',reason:action+'被拒绝，步骤受阻。任务尚未验收。'}
    case 'expired':return {approval:'已失效',status:'受阻',reason:action+'申请已失效，请重新核对。'}
    case 'failed':return {approval:action+'失败',status:'受阻',reason:action+'失败，任务尚未验收。'}
    case 'unknown':return {approval:'结果待核实',status:'待核实',reason:action+'结果待核实，不自动重试。'}
    case 'succeeded':{
      // 首版命令会留在后续版本的原步骤。回执只说明当时核对的范围，不能在用户验收后继续断言尚未验收。
      const reason=kind==='command'?'本次命令只验证了当时的列顺序。':kind==='undo'?
        '已单独撤销本次差异，保留原写入回执。任务尚未验收。':'写入成功，任务尚未验收。'
      return {approval:action+'成功',status:'执行中',reason}
    }
  }
}

/** 只读快照可能取在核对服务扫过时限之后。未消费的请求必须仍获有效标记，已消费则只凭独立回执判断。 */
function visibleState(row:Row,mark:string|null):ActionState{
  if(row.state==='pending'||row.state==='approved'){
    const now=Date.now()
    const valid=mark===row.id&&Date.parse(row.decidedAt??row.createdAt)<=now&&now<Date.parse(row.expiresAt)
    return valid?row.state:'expired'
  }
  // 仅有终态标签却缺原回执时，不宣称执行成功或失败，也不能引导用户重复操作。
  if(!row.proved&&['succeeded','failed'].includes(row.state))return 'unknown'
  return row.state
}

/** 每份卡片快照只准备一次查询。普通库和旧演练库没有专用表，保留其原始只读申请语义。 */
export function actionProjector(db:DatabaseSync){
  if(!isApprovalStore(db))return
  const statement=db.prepare(latest)
  /** 只取当前实际步骤的最近动作。变更后保留原回执的查阅机会，失去任职或目录权限则不返回任何操作信息。 */
  return (key:AuthTarget,mark:string|null)=>{
    const row=statement.get(key.scopeId,key.taskId,key.version,key.stepId) as Row|undefined
    if(!row)return
    const context=JSON.parse(row.context) as AuthContext
    if(context.scopeId!==key.scopeId||context.taskId!==key.taskId||context.version!==key.version||
      context.stepId!==key.stepId||context.attemptId!==row.attemptId)return
    // 业务服务在取列表前核对原件和时限。这里仍独立验证账本归属，不能凭步骤上的临时申请号显示许可。
    const open=row.state==='pending'||row.state==='approved'
    try{verifyAuthSummary(db,context,open)}
    catch(cause){
      // 失权时隐藏原申请，不用缓存摘要兜底。未知的存储错误交给上层识别，不能误报空数据。
      if(!(cause instanceof Error&&['REVISION_CONFLICT','SCOPE_DENIED','SOURCE_CHANGED'].includes(cause.message)))throw cause
      return
    }
    return describe(row.kind,visibleState(row,mark))
  }
}

/** 原卡已核对权限及动作状态，这里只按同一只读快照找相应回合。供总览识别重提的新决定，不向窗口发送申请号。 */
export function actionEvent(db:DatabaseSync,item:Item,version:number,pending:boolean){
  if(!isApprovalStore(db)||!item.step||!item.taskId||!item.attemptId)return
  const row=db.prepare(`SELECT id,attemptId,state,createdAt,decidedAt,finishedAt FROM auth_actions
    WHERE scope=? AND taskId=? AND version=? AND step=? ORDER BY seq DESC LIMIT 1`)
    .get(item.scope,item.taskId,version,item.step)
  // 同会话后续回合不继承先前的审批和结果，旧批准号也不能定位刚重提的新申请。
  if(!row||row.attemptId!==item.attemptId||pending&&(row.state!=='pending'||row.id!==item.approvalId))return
  const decision='operation:'+fingerprint([item.attemptId,row.id,row.state])
  return {decision,at:String(row.finishedAt??row.decidedAt??row.createdAt)}
}

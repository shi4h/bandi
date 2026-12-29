import type {Socket} from 'node:net'
import type {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'
import {deskDecisionSeconds,type ProjectSelection,type ProjectStatus} from '../shared/local'
import type {AuthAnswer} from '../shared/auth'
import type {AuthKey} from './authContext'
import {history} from './authRecords'
import {ProjectTracking} from './providers/projectTracking'

/** 工作区仅首次建库持有的连接状态。未握手时不暴露旧工作台默认的空闲发送按钮，断开不能再次启用。 */
export class DeskTracking extends ProjectTracking {
  private phase:'waiting'|'active'|'closed'='waiting'

  /** 仅由已核实管道登记完双仓选择与开始回调后调用。缺任一选择依据，当前服务不提供发送入口。 */
  ready() {
    if(this.phase!=='waiting'||super.handle('status').selection!=='available')throw Error('SCOPE_DENIED')
    this.phase='active'
  }

  /** 只给工作区返回持久化提示。等待期间任何意图均无副作用，已结束时仍可查本次真实结算。 */
  override handle(action:'status'|'begin'|'stop'|ProjectSelection):ProjectStatus {
    if(this.phase==='waiting')return {state:'unavailable',bytes:0,desk:'waiting'}
    const current=super.handle(action)
    return this.phase==='active'?{...current,desk:'active'}:current
  }

  /** 仅为当前提议的待批回执补充等待说明。保留原印记、权限和更重要的业务提示，不能让历史回执看起来仍可处理。 */
  explainDeadline(answer:AuthAnswer):AuthAnswer {
    const desk=answer.desk
    if(!desk||desk.notice||this.phase!=='active'||!this.pendingFor(desk.attemptId))return answer
    // 失联试验中单项十分钟会被误当成剩余操作时间。两次决定各自授权，但同一通道仅从首次提议计时。
    if(desk.entries.at(-1)?.state!=='pending')return answer
    const notice=`收到提议后，写入和测试共用 ${deskDecisionSeconds} 秒。单项申请的有效期不会延长等待，超时后请回原任务核实。`
    return {...answer,desk:{...desk,notice}}
  }

  /** 连接失效只收回项目能力。沿用原提议对已开始尝试的待核实标记，不影响同一服务中的个人问答。 */
  override close() {
    this.phase='closed'
    super.close()
  }
}

/** 只看原步骤是否已能交给结算。普通工作区曾把第二项固定为命令，预览撤销后下一次轮询即误报失联。 */
function decided(db:DatabaseSync,key:AuthKey) {
  const rows=history(db,key),write=rows[0],current=rows.at(-1)
  if(!write||!current||write.spec.kind!=='write')throw Error('OUTCOME_UNKNOWN')
  const waiting=['pending','approved','running'].includes(current.state)
  // 第一份写入成功只代表可以另提命令或撤销。没有下一份申请时须留出时间看原差异。
  if(current===write){
    if(waiting||write.state==='succeeded'&&write.receiptId)return false
    if(write.state==='denied')return true
    throw Error('OUTCOME_UNKNOWN')
  }
  // 中间只可能是未执行的拒测。旧号、异常状态或不同原操作不得解释为主动重提。
  if(write.state!=='succeeded'||!write.receiptId||current.originalId!==write.id||
    !['command','undo'].includes(current.spec.kind)||rows.slice(1,-1).some(row=>row.spec.kind!=='command'||
      row.state!=='denied'||row.originalId!==write.id||row.consumedAt||row.receiptId))throw Error('OUTCOME_UNKNOWN')
  if(waiting)return false
  if(current.state==='denied')return true
  // 转交核验不代表执行通过。只有明确的命令失败才可结束为失败，撤销绝不能提供测试证据。
  if(current.receiptId&&current.state==='succeeded'&&(current.spec.kind==='undo'||current.result?.exitCode===0))return true
  if(current.spec.kind==='command'&&current.context.originalOrder&&current.state==='failed'&&
    current.receiptId&&current.result?.exitCode===1)return true
  throw Error('OUTCOME_UNKNOWN')
}

/** 无调试工作区在原服务的短只读查询之间等待本人。不给外层报告许可或代点能力，超时、断开或越序帧交原尝试登记未知。 */
export async function awaitDeskDecision(db:DatabaseSync,key:AuthKey,socket:Socket) {
  const expires=performance.now()+deskDecisionSeconds*1000
  while(db.isOpen&&!socket.destroyed&&!socket.readableEnded&&socket.readableLength===0&&performance.now()<expires) {
    if(decided(db,key))return
    await delay(250)
  }
  throw Error('OUTCOME_UNKNOWN')
}

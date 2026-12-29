import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {nativeDeliveryCommand,type DeliveryTarget,type NativeDeliveryAnswer,type NativeDeliveryCommand} from '../shared/nativeDelivery'
import {deliveryAttempt,deliveryPreview,type DeliveryIntent,type DeliveryRun} from './nativeDeliveryIntent'
import {commitDecision,deliverySnapshot,requireDecision} from './nativeDeliveryDecision'
import {reviewDelivery} from './nativeDeliveryReview'
import {DeliveryUndo} from './nativeDeliveryUndo'
import {NativeDeliveryWriter} from './nativeDeliveryWrite'
import {fingerprint} from './queueRecords'
import {isNativeWorkStore} from './records'

export {initializeNativeDelivery} from './nativeDeliveryRecords'
export type {DeliveryIntent,DeliveryRun} from './nativeDeliveryIntent'
export {nativeDeliveryFeedback,nativeDeliveryStatus} from './nativeDeliverySource'

const notices={
  collect:'已整理本版各步骤的实际回报。',return:'已退回，请在原任务按意见重新确认分工。',
  resolve:'已记录本人对该项的核实。',submit:'已提交本版，等待本人验收。',accept:'已记录本人对本版的验收。'
}
const errors:Record<string,string>={
  SOURCE_CHANGED:'原件、权限或核对时间已变化，请重新读取本版。',
  SCOPE_DENIED:'当前窗口或任务任职已变化，请从原项目重新进入。',
  DUPLICATE_ISSUE:'退回意见重复，请合并后再退回。',
  REVIEW_PRIVATE:'退回意见可能含敏感信息或本机路径。请去掉敏感内容，改用项目内相对文件名。',
  REVISION_CONFLICT:'本版材料或决定已变化，请重新核对。',
  OUTCOME_UNKNOWN:'本版依据待核实，不能再次执行。'
}

/** 原生队列唯一的交付入口。执行来源只取宿主已领取的实际工作，页面仅能按当前任务和封存号表达一次决定。 */
export class NativeDelivery {
  private readonly undo:DeliveryUndo
  private session=randomUUID()

  /** 由本机工作库创建。notify 只传重新读取的范围，不广播原件、成员输入或用户退回正文。 */
  constructor(private db:DatabaseSync,private notify:(scope:string)=>void) {
    if(!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
    this.undo=new DeliveryUndo(db)
  }

  /** 准备本轮实际送出的文字。旧任务、已签收或有原件变化的请求在进入模型前就停止。 */
  preview(input:DeliveryIntent) {return deliveryPreview(this.db,input)}

  /** 执行器持有实际的单次许可。工具写入与独立复核使用各自的审批和证据，不能从页面命令直接进入此方法。 */
  async run(input:DeliveryRun) {
    deliveryAttempt(this.db,input)
    try {
      if(input.kind==='develop')await new NativeDeliveryWriter(this.db,input).execute()
      else if(input.kind==='review')await reviewDelivery(this.db,input)
      else throw Error('SCOPE_DENIED')
    } finally {this.notify(input.source.scope)}
  }

  /** 窗口或客户端身份变动后，原决定页和未使用的撤销票一起失效。已写入的证据仍可从原任务重读。 */
  clear() {
    this.session=randomUUID()
    this.undo.clear()
  }

  /** 请求号只用于处理原答复丢失后的重复点击，不因重复读取再次写盘，也不允许同号换成另一种决定。 */
  private repeated(command:NativeDeliveryCommand) {
    const row=this.db.prepare('SELECT digest FROM native_delivery_events WHERE requestId=?').get(command.requestId)
    if(row&&row.digest!==fingerprint(command))throw Error('REVISION_CONFLICT')
    return !!row
  }

  /** 仅返回当前任务的展示材料。origin 由宿主窗口负责复查，撤销在发布原件之前还会再验证同一窗口身份。 */
  handle(raw:NativeDeliveryCommand,origin:()=>boolean=()=>true):NativeDeliveryAnswer {
    const requestId=raw?.requestId
    const parsed=nativeDeliveryCommand.safeParse(raw)
    if(!parsed.success)return {requestId,error:'请核对分工版本及意见，每条限 500 字，一次最多 12 条。'}
    const command=parsed.data,{scopeId,taskId,version}=command
    const target:DeliveryTarget={scopeId,taskId,version}
    try {
      if(!origin())throw Error('SCOPE_DENIED')
      if(command.op==='discardUndo') {
        this.undo.clear(command.ticket)
        return {requestId}
      }
      const snapshot=deliverySnapshot(this.db,target,this.session)
      if(snapshot.changed)this.notify(scopeId)
      if(command.op==='read')return {requestId,view:snapshot.view}
      // 已完成的原请求只回放当前状态。服务重开后原件可能已变，不能返回旧的可操作材料或再次撤销。
      if(this.repeated(command))return {requestId,view:snapshot.view,notice:'此前已处理这次决定。'}
      requireDecision(command,snapshot)
      if(command.op==='prepareUndo') {
        const undo=this.undo.prepare(snapshot.saved!,origin)
        return {requestId,view:{...snapshot.view,undo}}
      }
      let notice:string|undefined
      if(command.op==='undo')notice=this.undo.commit(command,snapshot.saved!,origin)
      else {
        commitDecision(this.db,command,this.session,origin)
        notice=notices[command.op]
      }
      // 签收成功后按新状态投影，不能继续沿用操作前的按钮和票据。客户端或数据库错误均不透传原始路径。
      this.notify(scopeId)
      if(!origin())throw Error('SCOPE_DENIED')
      return {requestId,view:deliverySnapshot(this.db,target,this.session).view,notice}
    } catch(error) {
      const message=error instanceof Error?errors[error.message]:undefined
      return {requestId,error:message??'无法核实这份交付，请回原任务重新读取。'}
    }
  }
}

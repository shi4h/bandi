import {randomUUID} from 'node:crypto'
import type {Action} from '../shared/local'
import type {Records} from './records'
import {readDocument} from './document'
import {localDecision} from './dispatch'
import {inspectTarget,savedLocation,writeMarkdown,type ExportTarget} from './exportFile'
import {exportResult,finishExport,replayed,reserveExport,type ExportChoice} from './exportLedger'

type Prepare=Extract<Action,{op:'task.exportPrepare'}>
export type Reveal=Extract<Action,{op:'task.exportReveal'}>
type Request=Prepare|ExportChoice|Reveal
export type ExportPreview={
  exportId:string;path:string;exists:boolean;size:number;version:number;digest:string;bytes:number;expiresAt:number
}
type Ticket={exportId:string;binding:string;target:ExportTarget;expires:number;expiresAt:number}

// 预览允许用户短暂核对，过期后只能重新选择。授权只存在于本次服务及视图内。
const validity=5*60*1000

/** 目标核对绑定到当前视图和本次已验收正文。聊天修订或任务确认号改变也会使预览失效。 */
function binding(action:Request,reviewId:string) {
  const {viewId,scopeId,chatId,revision,confirmationId,deliveryId,version,digest}=action
  return JSON.stringify([viewId,scopeId,chatId,revision,confirmationId,deliveryId,version,digest,reviewId])
}

/** 在短事务内复查任职、聊天修订、实际正文及既有验收决定。页面不能用猜到的版号传入文件内容。 */
function accepted(records:Records,action:Request) {
  const {confirmationId,version,deliveryId,digest}=action
  if (records.locate(action).revision!==action.revision) throw Error('REVISION_CONFLICT')
  const doc=readDocument(records,action,confirmationId)
  if (!doc || doc.version!==version || doc.deliveryId!==deliveryId || doc.digest!==digest) throw Error('REVISION_CONFLICT')
  // 版本存在、意见已解决都不等于用户已经接受，此处只认独立的决定记录。
  const row=records.db.prepare(`SELECT reviewId FROM document_acceptances
    WHERE taskId=? AND deliveryId=? AND version=? AND digest=?`).get(doc.taskId,deliveryId,version,digest)
  if (!row) throw Error('REVISION_CONFLICT')
  return {reviewId:String(row.reviewId),body:doc.body}
}

/** 出现未核实副作用时不再给该版发放导出核对号，重开只回查记录。 */
function available(records:Records,action:Prepare) {
  return localDecision(records,false,()=>{
    const source=accepted(records,action)
    if (exportResult(records,source.reviewId)?.state==='unknown') throw Error('OUTCOME_UNKNOWN')
    return source
  })
}

/** 每个任务窗口只保留一份预览。文件检查和写入均在库事务之外，原始目录及快照不会成为长期许可。 */
export class DocumentExport {
  private ticket?:Ticket
  private recent?:{exportId:string;binding:string;proof:ReturnType<typeof writeMarkdown>}
  /** 复用当前授权窗口的连接，其他服务或重新启动后不能恢复任何目标快照。 */
  constructor(private records:Records) {}

  /** 放弃正在核对的目的地，换视图、重开卡片或再次选择时都不继承上一份写入权。 */
  reset() {
    this.ticket=undefined
    this.recent=undefined
  }

  /** 窗口只得到是否还能定位的标志。过期、旧版本、未写成或历史查询均不能从文件名重建路径。 */
  canReveal(exportId:string) {
    return this.recent?.exportId===exportId
  }

  /** 仅定位本视图最后一次成功保存的文件，向宿主交付临时路径，不执行文件或打开正文。 */
  reveal(action:Reveal) {
    const recent=this.recent
    if (!recent || recent.exportId!==action.exportId) throw Error('SOURCE_CHANGED')
    const verify=()=>localDecision(this.records,false,()=>{
      const {reviewId}=accepted(this.records,action)
      const latest=exportResult(this.records,reviewId)
      if (recent.binding!==binding(action,reviewId) || latest?.exportId!==action.exportId ||
          latest.state!=='succeeded') throw Error('SOURCE_CHANGED')
    })
    // 读目标前和交给宿主前均要核权。校验失败只撤销定位，不修改先前的导出证据。
    verify()
    const path=savedLocation(recent.proof)
    verify()
    return path
  }

  /** 按本次验收版本和系统选框的唯一目标签发限时预览，返回截止时刻供原窗撤下提示。
   * 无路径仅做前置核权；核对本身不创建文件，页面不能改变路径或续期。 */
  prepare(action:Prepare,paths:string[]):ExportPreview|undefined {
    this.reset()
    const {reviewId,body}=available(this.records,action)
    if (!paths.length) return
    if (paths.length!==1) throw Error('INVALID_REQUEST')
    const target=inspectTarget(paths[0])
    // 目标检查可能耗时，失去任职后不可向页面披露刚才选中的目录。
    if (available(this.records,action).reviewId!==reviewId) throw Error('REVISION_CONFLICT')
    const exportId=randomUUID()
    // 原窗静置五分钟后仍显示可确认，原因是页面拿不到截止点。只将绝对时刻随原号交给页面。
    const expiresAt=Date.now()+validity
    this.ticket={exportId,binding:binding(action,reviewId),target,expires:performance.now()+validity,expiresAt}
    return {exportId,expiresAt,path:target.path,exists:target.exists,size:target.size,
      version:action.version,digest:action.digest,bytes:Buffer.byteLength(body,'utf8')}
  }

  /** 在写事务内按原决定和目标消费一次许可，只返回允许写入的正文与凭据。先查原回执，迟到重送不破坏新预览。 */
  private consume(action:ExportChoice) {
    const {reviewId,body}=accepted(this.records,action)
    if (replayed(this.records,action,reviewId)) return
    const ticket=this.ticket
    if (!ticket || ticket.exportId!==action.exportId) throw Error('REVISION_CONFLICT')
    // 本次核对号一经答复即失效，冲突、过期和取消也不能反复试写。
    this.reset()
    // 任一时钟到点即失效，系统休眠后按绝对时刻拦截，时钟回拨也不能延长原有五分钟。
    if (ticket.binding!==binding(action,reviewId) || performance.now()>=ticket.expires ||
        Date.now()>=ticket.expiresAt) throw Error('REVISION_CONFLICT')
    reserveExport(this.records,action,reviewId,ticket.target)
    if (action.op==='task.exportCancel') return
    return {ticket,body,reviewId}
  }

  /** 文件落盘前最后复查当前授权及这次尚未结清的预留，拒绝在用户切换聊天修订后继续写入。 */
  private verify(action:ExportChoice,reviewId:string) {
    localDecision(this.records,false,()=>{
      const latest=accepted(this.records,action)
      if (latest.reviewId!==reviewId || exportResult(this.records,reviewId,action.exportId)?.state!=='unknown')
        throw Error('REVISION_CONFLICT')
    })
  }

  /** 只写已接受的 UTF-8 正文，保存后的字节和摘要必须匹配。无法判断副作用时保留预留记录待核实。 */
  decide(action:ExportChoice) {
    const grant=localDecision(this.records,true,()=>this.consume(action))
    if (!grant) return
    const {ticket,body,reviewId}=grant
    let proof
    try {
      proof=writeMarkdown(ticket.target,body,()=>this.verify(action,reviewId),action.exportId)
    } catch (error) {
      // 只有已知未提交的故障可安全重选。提交后异常、进程中断或未知错误一律禁止重发。
      const code=error instanceof Error?error.message:''
      if (code==='SOURCE_CHANGED') finishExport(this.records,action,{state:'changed'})
      else if (code==='EXPORT_FAILED') finishExport(this.records,action,{state:'failed'})
      return
    }
    // 写入后数据库故障不能改标成“文件未写”。留存原预留，重载时由该行明确阻止二次覆盖。
    if (proof.digest!==action.digest || proof.size!==Buffer.byteLength(body,'utf8')) return
    finishExport(this.records,action,{state:'succeeded',...proof})
    this.recent={proof,exportId:action.exportId,binding:ticket.binding}
  }
}

import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import type {NativeDeliveryCommand} from '../shared/nativeDelivery'
import {digest} from './checkoutGitScope'
import {readCheckoutTextSync} from './checkoutFiles'
import {restoreApprovedText} from './exportFile'
import {inspect,recheck,type ExportTarget} from './exportTarget'
import {deliveryRoot} from './nativeDeliveryIntent'
import {assertVisibleDelivery} from './nativeDeliveryAccess'
import {deliveryCurrent,deliveryGit} from './nativeDeliverySource'
import {latestDelivery,saveDelivery,type Edition,type SealedEdition} from './nativeDeliveryRecords'
import {atomic} from './queueRecords'

type Undo=Extract<NativeDeliveryCommand,{op:'undo'}>
type Ticket={ticket:string;seal:string;id:string;issuedAt:number;expiresAt:number;deadline:number;file:ExportTarget;current:()=>boolean}
const now=()=>new Date().toISOString()

/** 反向核对必须展示整个文件的实际前后差异，包括最终换行。不能只反转可能缺少上下文的变更行。 */
function reverse(edition:Edition) {
  const rows=(value:string,marker:string)=>{
    const lines=value.split(/\r?\n/)
    if(value.endsWith('\n'))lines.pop()
    // 旧版预览在最后一行固定省略换行，使正常文件的行尾状态不可分辨。仅在真实原件缺换行时标出标准标记。
    const text=lines.map(line=>marker+line+'\n').join('')+(value.endsWith('\n')?'':'\\ No newline at end of file\n')
    return {count:lines.length,text}
  }
  const from=rows(edition.nextText,'-'),to=rows(edition.priorText,'+')
  return '--- a/'+edition.path+'\n+++ b/'+edition.path+'\n@@ -1,'+from.count+' +1,'+to.count+' @@\n'+from.text+to.text
}

/** 有任一未结束调用时不撤销该目录中的工作。与原队列一样把失联保留的占用算作在途。 */
export function canUndo(db:DatabaseSync,edition:Edition) {
  const {view,target}=edition
  if(!view.writtenAt||view.undo||!['ready','pending','rejected','reviewing'].includes(view.stage))return false
  const root=deliveryRoot(db,edition)
  const key=root.path.replaceAll('/','\\').replace(/[\\]+$/,'').toLowerCase()+'\\'
  // 同一物理根可能也被其他项目选中，不能只按任务号检查。路径只在库内作字面前缀比较。
  return !db.prepare(`SELECT 1 FROM queue_calls q WHERE q.state IN ('held','started') AND
    ((q.scope=? AND q.taskId=?) OR EXISTS(SELECT 1 FROM json_each(q.paths) p
      WHERE instr(lower(p.value),?)=1 OR instr(?,lower(p.value))=1)) LIMIT 1`)
    .get(target.scopeId,target.taskId,key,key)
}

/** 反向写入只持有本服务最近核准的单个原件。重开、换项目、关闭核对页或过期都不能保留第二次操作的权力。 */
export class DeliveryUndo {
  private permit?:Ticket
  constructor(private db:DatabaseSync) {}

  /** 生成独立的反向许可，origin 是上次展示窗口的身份检查器。只把明确路径和完整差异交给本项目页。 */
  prepare({edition,seal}:SealedEdition,origin:()=>boolean) {
    this.permit=undefined
    const root=deliveryRoot(this.db,edition)
    if(!canUndo(this.db,edition)||!origin()||!deliveryCurrent(root,edition))throw Error('SOURCE_CHANGED')
    const file=inspect(join(root.path,edition.path))
    if(!file.exists||file.digest!==edition.view.after)throw Error('SOURCE_CHANGED')
    // 保留原文件号和毫秒、单调两个截止时点，预览不续签旧许可，也不产生任何磁盘修改。
    const issuedAt=Date.now(),expiresAt=issuedAt+300000,ticket=randomUUID()
    this.permit={ticket,seal,id:edition.view.id,issuedAt,expiresAt,deadline:performance.now()+300000,file,current:origin}
    return {ticket,expiresAt,path:file.path,patch:reverse(edition)}
  }

  /** 离开核对页或权限失效时只撤掉本机尚未消费的票，不推测以前操作的结果。 */
  clear(ticket?:string) {
    if(!ticket||ticket===this.permit?.ticket)this.permit=undefined
  }

  /** 核对票号与原版后先原子消费，再在短事务之外写盘。应用崩溃时只留下待核实状态，不自动重做。 */
  commit(command:Undo,saved:SealedEdition,origin:()=>boolean) {
    const {edition,seal}=saved,{view}=edition
    const permit=this.permit
    if(!permit||permit.ticket!==command.ticket||permit.id!==view.id||permit.seal!==seal)throw Error('REVISION_CONFLICT')
    this.clear()
    const root=deliveryRoot(this.db,edition)
    const verify=()=>{
      // 只查到期时间会让回拨后的旧许可暂时有效。检查两次原件交接边界，同时重查可能失权的旧意见。
      if(!permit.current()||!origin()||Date.now()<permit.issuedAt||Date.now()>=permit.expiresAt||performance.now()>=permit.deadline||
        deliveryRoot(this.db,edition).identity!==root.identity||deliveryGit(root).git!==edition.git)throw Error('SOURCE_CHANGED')
      if(view.issues.length)assertVisibleDelivery(this.db,edition)
    }
    verify()
    recheck(permit.file,true)
    if(!canUndo(this.db,edition)||!deliveryCurrent(root,edition))throw Error('SOURCE_CHANGED')
    // 记录允许一次的独立操作号，用户关闭程序或双击都不能靠原写入的回执再次覆盖。
    const prior=view.stage
    view.undo={id:command.requestId,status:'started',approvedAt:now()}
    view.stage='unknown'
    const consumed=atomic(this.db,()=>{
      if(!canStart(this.db,saved))throw Error('REVISION_CONFLICT')
      const next=saveDelivery(this.db,edition,seal)
      this.db.prepare('INSERT INTO native_delivery_events VALUES(?,?,?,?,?,?,?)')
        .run(command.requestId,view.id,'undo',digest(JSON.stringify(command)),now(),seal,next)
      return next
    })
    try {
      // 无覆盖提交会临时移开原件。期间只能复核原权限、Git 基线与窗口身份，不能以原文件暂缺误判为授权失效。
      const proof=restoreApprovedText(permit.file,edition.priorText,verify,command.requestId)
      const actual=readCheckoutTextSync(root.path,edition.path)
      if(proof.digest!==view.before||actual.text!==edition.priorText)throw Error('OUTCOME_UNKNOWN')
      view.undo={...view.undo,status:'succeeded',after:proof.digest,finishedAt:now()}
      view.stage='undone'
      view.reason='已按独立授权恢复本次写入前的文件。原测试与复核仅针对撤销前的版本。'
    } catch(error) {
      // 只有确定未发布才允许用户重新取得预览。已移动原件但未能证明恢复的异常由原件保护器报告为待核实。
      const unknown=!(error instanceof Error)||!['SOURCE_CHANGED','EXPORT_FAILED'].includes(error.message)
      view.undo=unknown?{...view.undo,status:'unknown',finishedAt:now()}:undefined
      view.stage=unknown?'unknown':prior
      view.reason=unknown?'撤销结果待核实，请检查原文件及同目录 .bandi-'+command.requestId+' 中的原件.md。':'原件或权限已变化，未完成撤销。'
    }
    saveDelivery(this.db,edition,consumed)
    return view.reason
  }
}

/** 在消费事务内重验最新版本与目录占用，不能通过修改内存中的目标对象跳过数据库的原状态。 */
function canStart(db:DatabaseSync,saved:SealedEdition) {
  const {scopeId,taskId}=saved.edition.target
  const original=latestDelivery(db,scopeId,taskId)
  return original?.seal===saved.seal&&canUndo(db,original.edition)
}

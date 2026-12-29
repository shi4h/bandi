import type {DatabaseSync} from 'node:sqlite'
import type {NativeQueuePreview,NativeQueueStage} from '../shared/queue'
import {NativeQueueIssue,nativeQueuePorts,type NativeConfirm,type NativePreview} from './nativeQueueBridge'
import {currentPermit,inspectNative,preflightNative,recordNative,retainedPermit,verifyNative,
  type NativePermit,type QueueBinding} from './nativeQueueGate'
import {nativeChangeReceived,nativeChangeStopped} from './nativeQueueChanges'
import {checkNativeReceipt,recordNativeClaim,recoverNativeQueue} from './nativeQueueRecovery'
import {finish} from './queueFacts'
import {atomic,itemOf,logEvent,move,type Item} from './queueRecords'
import {applyStart,claim,original,type Ticket} from './queueSchedule'
import {barrier,frozen,syncStep} from './queueState'
import {isNativeWorkStore} from './records'

export {NativeQueueIssue}
export {initializeNativeQueue,nativeQueueChanges} from './nativeQueueChanges'
export type NativeQueueResult='done'|'failed'|'stopped'|'unknown'|'notStarted'
export type NativeQueueRun={
  item:Item,ticket:Ticket,signal:AbortSignal,preview:NativeQueuePreview,valid:()=>boolean,
  started:()=>void,progress:(stage:NativeQueueStage)=>void,received:(receipt:string)=>void
}
type Host=QueueBinding&{notify:(scope:string)=>void,run:(ctx:NativeQueueRun)=>Promise<NativeQueueResult>}
type Active={
  permit:NativePermit,ticket:Ticket,controller:AbortController,scope:string,stage?:NativeQueueStage,
  started?:true,pending?:Promise<void>,timeout?:NodeJS.Timeout
}
const messages={running:'正在等待本机客户端回报。',approval:'请核对本步的操作和权限。',question:'请回答本步提出的问题。'}

/** 原生执行继续使用组织队列、名额和尝试记录。内存只保留本进程尚未消费的发送凭据、在途管道和停止控制。 */
class NativeQueue {
  private readonly previews=new Map<string,NativePermit>()
  private readonly permits=new Map<string,NativePermit>()
  private readonly active=new Map<string,Active>()
  // 停止超时后先进入待核实，原客户端的清理回调可能仍在运行。实际返回前不能按磁盘上的部分记录补结。
  private readonly pending=new Set<string>()
  private expiry?:NodeJS.Timeout
  private closing=false

  /** 只接收新工作区的服务连接和可信执行器。创建或重开不读取待执行正文、不触发领取。 */
  constructor(private db:DatabaseSync,private host:Host) {}

  /** 只对用户选择的本次条目形成临时核对号。重看同一行时撤销旧页，避免多张票共同启动一次工作。 */
  preview(command:NativePreview) {
    if(this.closing)throw Error('SCOPE_DENIED')
    this.previews.delete(command.itemId)
    const {permit,review}=inspectNative(this.db,this.host,command)
    this.previews.set(command.itemId,permit)
    this.timer()
    return review
  }

  /** 对同一行、同一版本的实际核对结果授权。权限重查失败会撤销预览，不能靠切回旧配置使旧票复活。 */
  authorize(command:NativeConfirm) {
    const permit=this.previews.get(command.itemId)
    if(this.closing||!permit||permit.ticket!==command.ticket)throw Error('REVISION_CONFLICT')
    this.previews.delete(command.itemId)
    try {preflightNative(this.db,this.host,command,permit)}
    catch(error){
      // 本机端点在核对后消失时，明确告诉窗口决定未提交。只读重查不会重选客户端或替换内容。
      if(error instanceof NativeQueueIssue)throw Error('SOURCE_CHANGED')
      throw error
    }
    return {
      record:()=>recordNative(this.db,command,permit),
      // 本地决定与回执一并成功才激活临时凭据。失联重开后队列不会只靠 armed 标记发起调用。
      activate:()=>{
        this.permits.set(command.itemId,permit)
        this.dispatch()
        this.timer()
      }
    }
  }

  /** 只对同一回合展示当前等待方。已冻结、错号、已停止的操作不能在待办中复活。 */
  stage(item:Item) {
    if(!['claimed','running'].includes(item.state)||frozen(item)||!item.attemptId)return
    const run=this.active.get(item.attemptId)
    if(run?.ticket.itemId===item.id&&!run.controller.signal.aborted)return run.stage
  }

  /** 主动核回原回合。客户端和运行器仍在途时只说明当前事实；不访问引擎、不触发调度或授予新操作。 */
  reconcile(item:Item) {
    const id=item.attemptId
    if(this.closing||!id||item.state!=='unknown'||!this.db.isTransaction)throw Error('REVISION_CONFLICT')
    return checkNativeReceipt(this.db,item,this.pending.has(id)||this.active.has(id))
  }

  /** 只向窗口提示受影响范围。通知失败不应触发退款、改写已确认的结果或再次调用客户端。 */
  private notify(scope:string) {
    if(!this.closing)try {this.host.notify(scope)}catch { /* 窗口重开会从持久化队列重新读取。 */ }
  }

  /** 单个计时器只跟踪最近的核对截止点。到期只撤销资格，不能充当后台派发或自动重试的入口。 */
  private timer() {
    clearTimeout(this.expiry)
    if(this.closing)return
    // 启动前的独立复核授权也占预留。停留到期时撤销本次资格，不能凭几小时前的旧确认发出新请求。
    const pending=[...this.active.values()].filter(run=>!run.started&&!run.controller.signal.aborted)
    const all=[...this.previews.values(),...this.permits.values(),...pending.map(run=>run.permit)]
    if(!all.length)return
    const delay=all.reduce((ms,p)=>Math.min(ms,p.expiresAt-Date.now(),p.limit-performance.now()),Infinity)
    this.expiry=setTimeout(()=>{
      for(const [id,permit] of this.previews)if(!currentPermit(permit))this.previews.delete(id)
      for(const permit of this.permits.values())if(!currentPermit(permit))this.disarm(permit)
      if(pending.some(run=>!run.started&&!currentPermit(run.permit)))this.check()
      this.timer()
    },Math.max(1,Math.ceil(delay)))
    this.expiry.unref()
  }

  /** 只收回本次尚未领取的资格。发生撤回、暂停或换版时保留原决定，不用过期提示覆盖用户的操作。 */
  private disarm(permit:NativePermit) {
    if(this.permits.get(permit.itemId)!==permit)return
    this.permits.delete(permit.itemId)
    const {db}=this
    const scope=atomic(db,()=>{
      if(!db.prepare("SELECT 1 FROM queue_live WHERE id=? AND state='queued' AND armed>0").get(permit.itemId))return
      const item=itemOf(db,permit.itemId)
      db.prepare('UPDATE queue_items SET armed=0 WHERE id=?').run(item.id)
      // 原工作冻结后原因归组织和变更决定所有，不能解除冻结或为新执行者保留旧权限。
      if(frozen(item)||item.workState==='withdrawn')return item.scope
      const next=move(db,item,'queued','发送核对已过期，或客户端、权限、输入已变，请重新核对。')
      logEvent(db,next,'需重新核对','未新增尝试。')
      return item.scope
    })
    if(scope)this.notify(scope)
  }

  /** 以原队列受理序号领取，跳过名额、同目录、同会话及依赖尚未满足的项。其他项目不受单项异常影响。 */
  private dispatch() {
    if(this.closing||!this.permits.size)return
    const rows=this.db.prepare("SELECT id FROM queue_live WHERE state='queued' AND armed>0 ORDER BY ordinal").all()
    for(const {id} of rows){
      const permit=this.permits.get(String(id))
      if(!permit)continue
      try {this.pick(permit)}
      catch {this.disarm(permit)}
    }
  }

  /** 借用既有 claim 的短事务和额度竞争检查，只有本次真正领到的票才能创建执行器，不能从查询快照重开。 */
  private pick(permit:NativePermit) {
    const item=itemOf(this.db,permit.itemId)
    const block=barrier(this.db,item)
    // 有效次数已被其他步骤用完时，追加额度也不能自动启用原票。重新核对后再按最新限额领取。
    if(!currentPermit(permit)||block==='ready'||block==='budget'||block==='held')return this.disarm(permit)
    if(block)return
    const changed=new Set<string>()
    let preview:NativeQueuePreview|undefined
    const ticket=claim(this.db,item,changed,current=>{
      preview=verifyNative(this.db,this.host,current,permit)
      if(!preview)throw Error('SCOPE_DENIED')
    })
    if(!ticket||!preview){
      if(changed.size)this.permits.delete(item.id)
      for(const scope of changed)this.notify(scope)
      return
    }
    this.permits.delete(item.id)
    const run:Active={ticket,permit,controller:new AbortController(),scope:item.scope}
    this.active.set(ticket.id,run)
    // 先向页面回传已预留，再在事务外进入真实客户端。服务关闭或前一条回执失联都不复投。
    this.pending.add(ticket.id)
    run.pending=Promise.resolve().then(()=>this.execute(run,preview!)).finally(()=>this.pending.delete(ticket.id))
    this.notify(run.scope)
  }

  /** 每次投递、操作与收件都核对本次尝试。启动前检查原文和截止点；启动后只维持当前客户端与资源身份。 */
  private valid(run:Active) {
    if(this.closing||run.controller.signal.aborted||this.active.get(run.ticket.id)!==run)return false
    try {
      const {item,attempt}=original(this.db,run.ticket)
      if(!['claimed','running'].includes(item.state)||item.workState!=='running'||item.state!==attempt.state)return false
      verifyNative(this.db,this.host,item,run.permit,!!attempt.startedAt)
      return true
    }catch {return false}
  }

  /** 客户端已确认调用才记启动。停止意图先到时照实核销费用，但保持原停止状态，不恢复操作。 */
  private started(run:Active) {
    if(this.active.get(run.ticket.id)!==run||run.started)return
    atomic(this.db,()=>applyStart(this.db,run.ticket,'started','native'))
    run.started=true
    run.stage='running'
    this.notify(run.scope)
  }

  /** 待授权和待回答分别标识，只有等待方变化才通知；文字片段由原生回报页展示，避免每段刷新全部工作卡。 */
  private progress(run:Active,stage:NativeQueueStage) {
    if(run.stage===stage||!this.valid(run))return
    // 复核者答复后可能还没启动。先撤下已处理的授权提示，不能继续把它算作一份待办或提前宣称启动。
    const preflight=!run.started&&run.stage==='approval'&&stage==='running'
    if(!run.started&&stage!=='approval'&&!preflight)return
    atomic(this.db,()=>{
      const {item}=original(this.db,run.ticket)
      // 复核材料可能须先授权再启动客户端。仅登记正在等待的对象，不挪动预留状态或提前扣款。
      const next=move(this.db,item,item.state,preflight?'材料核对已结束，等待确认是否启动。':messages[stage])
      logEvent(this.db,next,preflight?'等待启动回执':stage==='approval'?'等待授权':stage==='question'?'等待用户':'继续执行')
      syncStep(this.db,next)
    })
    run.stage=stage
    this.notify(run.scope)
  }

  /** 只有执行者明确回传本次补充的签收依据才登记。启动、收到任意文本或请求停止不构成接收。 */
  private received(run:Active,input:string,receipt:string) {
    if(!run.started||!receipt.trim()||!this.valid(run))return
    const changed=atomic(this.db,()=>nativeChangeReceived(this.db,run.ticket,{input,receipt}))
    if(changed)this.notify(run.scope)
  }

  /** 运行器只拿到本次真实任务和阶段回调。异常缺失可靠回执时保留原占用，明确尚未启动才会退回预留。 */
  private async execute(run:Active,preview:NativeQueuePreview) {
    let result:NativeQueueResult='unknown'
    try {
      if(!this.valid(run))result='notStarted'
      else {
        const item=itemOf(this.db,run.ticket.itemId)
        // 只保留原只读请求的核对摘要。意外重开时不能靠新配置或同名文字猜测这次实际派给了谁。
        recordNativeClaim(this.db,item,run.ticket,preview)
        result=await this.host.run({
          item,ticket:{...run.ticket},signal:run.controller.signal,preview,
          valid:()=>this.valid(run),started:()=>this.started(run),progress:stage=>this.progress(run,stage),
          received:receipt=>this.received(run,preview.input,receipt)
        })
      }
    } catch { /* 外部错误可能发生在投递之后，不按进程退出推定失败、成功或免费。 */ }
    this.settle(run,result)
  }

  /** 按原票一次结算。回报失联、重复终态、换版撤权均不能把旧结果当成新验收证据。 */
  private settle(run:Active,result:NativeQueueResult) {
    if(this.active.get(run.ticket.id)!==run)return
    const valid=result==='done'&&this.valid(run)
    this.active.delete(run.ticket.id)
    clearTimeout(run.timeout)
    const {db}=this
    try {
      atomic(db,()=>{
        const {item,attempt}=original(db,run.ticket)
        // 无启动凭据时不能仅凭一段文字释放名额。已启动又报未启动视为相互矛盾，保留待核实。
        if(!attempt.startedAt)applyStart(db,run.ticket,result==='notStarted'?'notStarted':'unknown','native')
        else {
          const fact=result==='notStarted'?'unknown':result==='done'&&!valid?'failed':result
          finish(db,run.ticket,fact,'native')
        }
        // 涉及多位执行者的追加要等所有受影响尝试独立结算。明确结束只核对停止，接收和验证另记。
        if(frozen(item))nativeChangeStopped(db,item)
      })
    } catch {
      // 封存已成功、结算事务却失败时，原进程已经结束。不能让列表永久显示执行中或开放无效的停止按钮。
      this.unresolved(run)
      this.notify(run.scope)
      return
    }
    this.notify(run.scope)
    this.dispatch()
    this.timer()
  }

  /** 只将同一次尚未结算的调用标为待核实，不回退已用次数。连状态写入也失败时由重开流程按原号兜底。 */
  private unresolved(run:Active) {
    const {db}=this
    try{
      atomic(db,()=>{
        const {item,attempt}=original(db,run.ticket)
        if(!['claimed','running','stopping'].includes(item.state)||attempt.endedAt)return
        if(attempt.startedAt)finish(db,run.ticket,'unknown','native')
        else applyStart(db,run.ticket,'unknown','native')
      })
    }catch{ /* 数据库仍不可写，保留原预留，禁止退款、重试或以进程状态代替回执。 */ }
  }

  /** 仅撤销已经失去原资格的未发步骤或停止对应在途回合。轮询列表和窗口重建不会调用此处发起新任务。 */
  check() {
    if(this.closing)return
    for(const [id,permit] of this.previews)
      if(!retainedPermit(this.db,this.host,permit,false))this.previews.delete(id)
    for(const permit of this.permits.values())
      if(!retainedPermit(this.db,this.host,permit,true))this.disarm(permit)
    // 各自核对活动回合。其他范围的授权变更不应中断正在执行的独立工作。
    for(const run of this.active.values()){
      if(run.controller.signal.aborted||this.valid(run))continue
      run.controller.abort()
      // 客户端没有确认停止时不能无限显示停止中。只转待核实，不释放占用，也不影响其他任务。
      run.timeout=setTimeout(()=>this.settle(run,'unknown'),5000)
      run.timeout.unref()
    }
    this.timer()
  }

  /** 仅在本人增加并发名额后检查已有的单次授权，不会为无票步骤申请新许可或续用已耗尽的次数。 */
  capacityChanged(){this.dispatch();this.timer()}

  /** 切换页面只撤下尚未决定的预览。已确认的排队、在途回合和真实审批均仍在原任务上。 */
  detach() {this.previews.clear();this.timer()}

  /** 退出时定向停止原进程。短暂等待明确回执后仍未核实的项继续占用，不能让迟到回调访问已关闭的库。 */
  async close() {
    this.closing=true
    this.previews.clear()
    this.permits.clear()
    clearTimeout(this.expiry)
    const pending=[...this.active.values()]
    for(const run of pending)run.controller.abort()
    // 控制退出等待上限。即使客户端未退出，未决项也不会从当前或下一次启动自动派发。
    let timeout:NodeJS.Timeout|undefined
    await Promise.race([Promise.allSettled(pending.map(run=>run.pending)),
      new Promise<void>(resolve=>{timeout=setTimeout(resolve,2500)})])
    clearTimeout(timeout)
    for(const run of pending)this.settle(run,'unknown')
    // 迟到的旧关闭回调不能移除同一连接后续新建的运行器，否则新回合将无法核销。
    if(nativeQueuePorts.get(this.db)===this)nativeQueuePorts.delete(this.db)
  }
}

/** 只在已按专用标识核验的新工作区登记原生任务端。演练库、个人库和重复注入都不能接管现有尝试。 */
export function enableNativeQueue(db:DatabaseSync,host:Host) {
  if(!isNativeWorkStore(db)||nativeQueuePorts.has(db))throw Error('SCOPE_DENIED')
  const queue=new NativeQueue(db,host)
  nativeQueuePorts.set(db,queue)
  // 旧服务可能已封存回报但尚未提交队列结算。只核销旧号，绝不由启动或读取触发新投递。
  try{recoverNativeQueue(db)}
  catch(error){nativeQueuePorts.delete(db);throw error}
  return queue
}

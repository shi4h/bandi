import {isDeepStrictEqual} from 'node:util'
import {readAuthContext,type AuthKey} from './authContext'
import {checkLocal,prepareLocal} from './authLocal'
import {local,type Trial} from './authPolicy'
import {basis,history,type Operation} from './authRecords'
import type {AuthService} from './authService'
import {loginProposalInput} from './projectChange'
import {pauseLogin} from './projectContinuation'
import {deliverySource} from './projectDelivery'
import {trialEngines} from './providers/policy'
import {verifyLinks,type ProjectProof} from './projectProof'
import {finish} from './queueFacts'
import {atomic,itemOf,items,logEvent} from './queueRecords'
import {allocate,applyStart,original,type Ticket} from './queueSchedule'
import {checkSource} from './queueSource'
import {arm,barrier,isolateProject} from './queueState'
import {authorizeReview} from './reviewAccess'
import {exportHeader} from './reviewChecks'
import {bindReview} from './reviewRecords'

// 仅适用于全新虚构样本。表头约定由本人确认，开发任职没有服务仓读取权，备注始终留在本机。
export const proposalInput='只用虚构旧表头和已确认的姓名、房间、电话顺序提议首行改动。保留用户备注，操作分别核对。'
export {loginProposalInput}
type Request=Trial&{auth:AuthService,key:AuthKey,caseId:string}
type Bound={proof:ProjectProof,context:string,spec:string}

/** 手工确认的两种前置分别校验依赖边和任职。登录后的本地测试与导出后的独立复核不能互相借用。 */
function selection({db,key}:Request) {
  const group=items(db,key.scopeId).filter(item=>item.taskId===key.taskId)
  const work=group.find(item=>item.step===key.stepId),other=group.find(item=>item!==work)
  if (group.length!==2||group.some(row=>row.attemptId)||!work||!other||work.source.version!==key.version||
    work.source.engine!==trialEngines.proposal||work.source.paths.length!==1) throw Error('SCOPE_DENIED')
  // 无论标题是否相同，只有实际依赖本次原工作的下游才是已确认的分工。
  const edge=db.prepare('SELECT 1 FROM org_work_edges WHERE scope=? AND child=? AND parent=?').get(key.scopeId,other.step,work.step)
  const same=other.source.postId===work.source.postId
  const login=work.source.input===loginProposalInput&&work.source.title==='开发登录表单'&&same&&
    other.source.engine===trialEngines.supplement&&other.source.title==='核对测试结果'
  const template=work.source.input===proposalInput&&work.source.title==='调整导出模板'&&!same&&other.source.engine===trialEngines.review
  if (!edge||!login&&!template) throw Error('SCOPE_DENIED')
  return work
}

/** 仅允许已确认的首版开发步骤领取一次预算。双仓专用包同步绑定原分工，不为复核者领取或代替用户交接。 */
export function reserveProject(request:Request) {
  const {db,key,caseId}=request
  if (!/^W17-[a-f0-9]{16}$/.test(caseId)||key.version!==1) throw Error('INVALID_REQUEST')
  const work=selection(request)
  const source=deliverySource(db,key)
  if (!source) isolateProject(db)
  // 预算本身不会发起调度。只在本次明确的控制器请求中选中开发步骤，避免普通批量派发顺带启动模拟端。
  checkSource(db,work.source,true)
  const ticket=atomic(db,()=>{
    const current=itemOf(db,work.id,key.scopeId)
    if (current.revision!==work.revision||current.state!=='queued'||current.attemptId) throw Error('REVISION_CONFLICT')
    // 授权标记与预留同进退。依赖、并发、版本或权限变化时回滚，不留下可被后续调度领取的标记。
    checkSource(db,current.source,false)
    arm(db,current)
    const ready=itemOf(db,current.id)
    if (barrier(db,ready)) throw Error('REVISION_CONFLICT')
    // 先绑定会触发复核专用等待，阻止开发首次领取。先领取再原子绑定，登记失败则预留和占用一起回滚。
    const ticket=allocate(db,ready)
    if (source) {
      authorizeReview(db,source)
      bindReview(db,source)
    }
    return ticket
  })
  return new Proposal(request,ticket)
}

/** 逐笔复核申请、决定和原尝试关系，不能只看最后一条回执或状态名就推定申请已获本人答复。 */
function decided(request:Request,row:Operation,binding:Bound) {
  const decision=request.db.prepare("SELECT choice,at FROM auth_decisions WHERE action=? AND choice IN ('allow','deny')").get(row.id)
  if (row.context.attemptId!==binding.proof.attemptId||row.context.stamp!==binding.context||row.basis!==basis(row)||
    !decision||decision.at!==row.decidedAt||!row.decidedAt) throw Error('REVISION_CONFLICT')
  // 决定记录与领取事实必须一致。超时、失联及被撤销的待办不能归为用户明确拒绝。
  if (row.state==='denied'&&decision.choice==='deny'&&!row.consumedAt&&!row.result) return
  if (row.state!=='succeeded'||decision.choice!=='allow'||!row.consumedAt||!row.result?.started||!row.receiptId)
    throw Error('OUTCOME_UNKNOWN')
}

/** 结算前先核对完整原件。测试后即使仅用户备注变化，也要保留两条旧回执并拒绝按新版完成。 */
function verifiedDecision(request:Request,binding:Bound) {
  const {db,home,key}=request
  const context=readAuthContext(db,home,key,true)
  if (context.stamp!==binding.context) throw Error('SOURCE_CHANGED')
  const rows=history(db,key)
  const [write,command]=rows
  if (!write||rows.length>2||write.spec.kind!=='write'||write.spec.stamp!==binding.spec)
    throw Error('REVISION_CONFLICT')
  // 此前只看步骤摘要，目录没换时会错把测试后的外部编辑也当成通过。改为逐笔比对现场及完整版本。
  for (const row of rows) decided(request,row,binding)
  checkLocal(local(home,context),(command??write).spec)
  if (write.state==='denied'&&!command) return {rows,signal:'stopped' as const}
  if (!write.result||command?.spec.kind!=='command'||command.originalId!==write.id||
    command.spec.before!==write.spec.after||command.spec.version!==write.result.version) throw Error('OUTCOME_UNKNOWN')
  // 拒绝测试保留本次写入。只有零退出且指向原写入后态的独立命令回执才能完成开发步骤。
  if (command.state==='denied') return {rows,signal:'stopped' as const}
  if (command.originalReceipt!==write.receiptId||command.result?.exitCode!==0||command.result.version!==write.result.version)
    throw Error('OUTCOME_UNKNOWN')
  return {rows,signal:'done' as const}
}

/** 只在隔离宿主存活期间持有本次关联。任何重开都沿用待核实规则，不从历史记录恢复发送或审批能力。 */
class Proposal {
  private binding?:Bound
  private state:'reserved'|'started'|'offered'|'closed'='reserved'
  /** 凭证和业务归属均由刚完成领取的宿主绑定，窗口不能指定其他项目、工作或通道。 */
  constructor(private request:Request,private ticket:Ticket) {}

  /** 只向本次控制器交付宿主尝试号，不提供工作路径、任职或原生标识。 */
  get attemptId() {return this.ticket.id}

  /** 原生启动回执和实际投递已由本机控制器匹配。再核对三种独立摘要与本次领取，外发前锁定原件版本。 */
  start(raw:unknown) {
    const {db,home,key,caseId}=this.request
    if (this.state!=='reserved') throw Error('REVISION_CONFLICT')
    const proof=verifyLinks(raw,this.ticket.id,caseId)
    // 先登记已发生的原生启动，再检查当前资格。若等待时撤权，不退款、不发送，也不能用旧凭证再领。
    atomic(db,()=>applyStart(db,this.ticket,'started','proposal'))
    this.state='started'
    const context=readAuthContext(db,home,key,true)
    const spec=prepareLocal(local(home,context),'write')
    // 原件由原审批逻辑读取。本端仅比对精确补丁，不把文件正文或用户备注传给控制器。
    if (context.attemptId!==proof.attemptId||context.engine!==trialEngines.proposal||
      spec.patch!=='@@ -1 +1 @@\n-姓名,电话,房间\n+'+exportHeader) throw Error('SOURCE_CHANGED')
    this.binding={proof,context:context.stamp,spec:spec.stamp}
  }

  /** 只接受同一原生回合与同一题的完整候选，重读原文件和任职后最多登记一份待核对申请。 */
  publish(raw:unknown) {
    const {key,caseId,auth}=this.request
    const answer={case:caseId,columns:exportHeader.split(','),test:'columns'}
    if (this.state!=='started'||!this.binding||!isDeepStrictEqual(raw,{...this.binding.proof,answer}))
      throw Error('REVISION_CONFLICT')
    // 本地执行器只接收自行准备的固定申请。模型没有传入命令、参数、文件名或批准选项的入口。
    auth.seed(key,this.binding)
    this.state='offered'
  }

  /** 只在原生提议已完成且工作尚未结束时处理原卡追加。冻结和安全停下均经核实后才交给独立接收会话。 */
  supplement(caseId:string) {
    if (this.state!=='offered'||!this.binding) throw Error('REVISION_CONFLICT')
    const session=pauseLogin(this.request,this.ticket,this.binding.proof,caseId)
    this.state='closed'
    return session
  }

  /** 由宿主核实操作后结算原步骤。仅登记实际回执和测试结果，不调度独立复核或自动验收。 */
  finish() {
    const {db,home,key}=this.request
    if (this.state!=='offered'||!this.binding) throw Error('REVISION_CONFLICT')
    const binding=this.binding
    const {signal,rows}=verifiedDecision(this.request,binding)
    // 磁盘核对在事务外，落账时再按原尝试、当前权限和持久化决定核对，不信任自动化传来的按钮结论。
    const result=atomic(db,()=>{
      if (readAuthContext(db,home,key,false).stamp!==binding.context||!isDeepStrictEqual(history(db,key),rows))
        throw Error('REVISION_CONFLICT')
      for (const row of rows) decided(this.request,row,binding)
      finish(db,this.ticket,signal,'proposal')
      return signal
    })
    this.state='closed'
    return result
  }

  /** 通道失联即撤销本次提议资格。仅在原连接仍可用时登记待核实，不补发、退款、改派或创建新申请。 */
  lost() {
    if (this.state==='closed') return
    const {db}=this.request
    // 重开可能先于断管。旧连接已关时开启事务会抛错并留下可用的旧对象，先撤销资格，恢复交给新连接。
    this.state='closed'
    if (!db.isOpen) return
    atomic(db,()=>{
      const {item,attempt}=original(db,this.ticket)
      if (item.state==='unknown') return
      // 失联时可能尚未收到本机启动证明。分别走原预留和已启动两条恢复路径。
      if (attempt.startedAt) finish(db,this.ticket,'unknown','proposal')
      else applyStart(db,this.ticket,'unknown','proposal')
      logEvent(db,item,'提议通道失联','仅保留原尝试，禁止自动重发。')
    })
  }
}

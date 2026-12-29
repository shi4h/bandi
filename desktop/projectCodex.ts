import {isDeepStrictEqual} from 'node:util'
import {readAuthContext,type AuthKey} from './authContext'
import {checkLocal,checkReversed,prepareLocal} from './authLocal'
import {misplaced,sampleOutcome} from './authLocalCommand'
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

/** 仅额外样例的原许可可以承认列错位。拒绝、进程异常、普通命令退出 1 或缺少时间依据均不能给出明确失败。 */
function sampleFailure(row:Operation) {
  const {result,consumedAt}=row
  if(!row.context.originalOrder||row.spec.kind!=='command'||row.state!=='failed'||!result||!consumedAt)return false
  return result.status==='failed'&&result.exitCode===1&&result.output===misplaced&&
    Date.parse(consumedAt)<=Date.parse(result.startedAt)&&Date.parse(result.startedAt)<=Date.parse(result.finishedAt)
}

/** 逐笔复核申请、决定和原尝试关系。明确的额外样例失败也必须有本人批准、唯一领取和实际命令启动。 */
function decided(request:Request,row:Operation,binding:Bound) {
  const decision=request.db.prepare("SELECT choice,at FROM auth_decisions WHERE action=? AND choice IN ('allow','deny')").get(row.id)
  if (row.context.attemptId!==binding.proof.attemptId||row.context.stamp!==binding.context||row.basis!==basis(row)||
    !decision||decision.at!==row.decidedAt||!row.decidedAt) throw Error('REVISION_CONFLICT')
  // 决定记录与领取事实必须一致。超时、失联及被撤销的待办不能归为用户明确拒绝。
  if (row.state==='denied'&&decision.choice==='deny'&&!row.consumedAt&&!row.result) return
  if ((row.state!=='succeeded'&&!sampleFailure(row))||decision.choice!=='allow'||!row.consumedAt||!row.result?.started||!row.receiptId)
    throw Error('OUTCOME_UNKNOWN')
}

/** 从原写入和最终动作之间逐项复核拒测。只有用户明确选中的下一张待批可以接续，旧许可不随新号转移。 */
function verifiedPath(auth:AuthService,rows:Operation[]) {
  const [write]=rows
  // 原专用入口只容许写入与单一命令，超过两项直接阻断。第二项的现场须按既有顺序先核原件再判命令类型。
  if(!auth.deskActions&&rows.length>2)throw Error('REVISION_CONFLICT')
  for(let i=1;i<rows.length;i++){
    const row=rows[i]
    if(!write.result||row.originalId!==write.id||row.spec.before!==write.spec.after||
      row.spec.version!==write.result.version)throw Error('OUTCOME_UNKNOWN')
    // 真实例外只接受前一条明确拒绝的命令、同一事务的独立新号。未知、过期或撤销后决不能再次执行。
    if(i+1<rows.length&&!auth.follows(row,rows[i+1]))throw Error('REVISION_CONFLICT')
  }
  return rows.length>1?rows[rows.length-1]:undefined
}

/** 反向许可单独验证。成功则核对恢复后的完整版本，拒绝则仍须是本次写后原件，两者都不启动复核。 */
function verifyUndo(request:Request,write:Operation,undo:Operation) {
  const target=local(request.home,write.context)
  if(!write.receiptId||!write.result||undo.spec.original!==write.spec.stamp||
    undo.spec.after!==write.spec.before)throw Error('OUTCOME_UNKNOWN')
  if(undo.state==='denied'){
    // 拒绝没有反向回执，须按原写入重算合法的反向差异，不能把第三方编辑误记为本人撤销。
    const expected=prepareLocal(target,'undo',{spec:write.spec,result:write.result})
    if(!isDeepStrictEqual(expected,undo.spec))throw Error('SOURCE_CHANGED')
    return
  }
  if(undo.state!=='succeeded'||!undo.result||!undo.receiptId||undo.receiptId===write.receiptId||
    undo.originalReceipt!==write.receiptId)throw Error('OUTCOME_UNKNOWN')
  checkReversed(target,{spec:write.spec,result:write.result},{spec:undo.spec,result:undo.result})
}

/** 结算前按 binding 复核每次明确决定与完整原件。反向分支只结束原尝试，未执行命令绝不能交给复核。 */
function verifiedDecision(request:Request,binding:Bound) {
  const {db,home,key}=request
  const context=readAuthContext(db,home,key,true)
  if (context.stamp!==binding.context) throw Error('SOURCE_CHANGED')
  const rows=history(db,key)
  const [write]=rows
  if (!write||write.spec.kind!=='write'||write.spec.stamp!==binding.spec)
    throw Error('REVISION_CONFLICT')
  // 此前只看步骤摘要，目录没换时会错把测试后的外部编辑也当成通过。改为逐笔比对现场及完整版本。
  for (const row of rows) {
    if(!isDeepStrictEqual(row.context,context))throw Error('SCOPE_DENIED')
    decided(request,row,binding)
  }
  const command=verifiedPath(request.auth,rows)
  // 普通工作区若把恢复的目标与撤销前版本比较，必然误报失联。独立验证新后态和两个真实操作号。
  // 原专用入口不接受撤销结算，仍先按待操作版本查现场。提前按种类拒绝曾把原件变化误报为版本号冲突。
  if(request.auth.deskActions&&command?.spec.kind==='undo'){
    verifyUndo(request,write,command)
    return {rows,signal:'stopped' as const}
  }
  checkLocal(local(home,context),(command??write).spec)
  if (write.state==='denied'&&!command) return {rows,signal:'stopped' as const}
  if (!write.result||command?.spec.kind!=='command') throw Error('OUTCOME_UNKNOWN')
  // 拒绝测试保留本次写入。只有零退出且指向原写入后态的独立命令回执才能完成开发步骤。
  if (command.state==='denied') return {rows,signal:'stopped' as const}
  if (!command.result||command.originalReceipt!==write.receiptId||command.result.version!==write.result.version)
    throw Error('OUTCOME_UNKNOWN')
  if (context.originalOrder) {
    // 以当前完整后态重建原写入印记，排除错件、旧版、串回执。只比对印记，不创建撤销申请或执行撤销。
    prepareLocal(local(home,context),'undo',{spec:write.spec,result:write.result})
    // 使用同一尝试的真实差异复算，不能把勾选附加条件本身当作不通过的依据。
    return {rows,signal:sampleOutcome(write.spec.patch,command.result)}
  }
  if(command.result.exitCode!==0)throw Error('OUTCOME_UNKNOWN')
  return {rows,signal:'done' as const}
}

/** 只在隔离宿主存活期间持有本次关联。任何重开都沿用待核实规则，不从历史记录恢复发送或审批能力。 */
class Proposal {
  private binding?:Bound
  private undone=false

  /** 只向同一控制器说明本次正常停止是否因已核实的反向写入产生，不能用预览或单击批准作结论。 */
  get reversed() {return this.undone}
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
    // 普通工作区须区分明确拒绝和已经撤销，管道仍只交还原有的停止信号。
    this.undone=result==='stopped'&&rows.at(-1)?.spec.kind==='undo'&&rows.at(-1)?.state==='succeeded'
    return result
  }

  /** 通道失联即撤销本次提议资格。仅在原连接仍可用时登记待核实，不补发、退款、改派或创建新申请。 */
  lost() {
    if (this.state==='closed') return
    const {db,auth,key}=this.request
    const offered=this.state==='offered'
    // 重开可能先于断管。旧连接已关时开启事务会抛错并留下可用的旧对象，先撤销资格，恢复交给新连接。
    this.state='closed'
    if (!db.isOpen) return
    const refresh=atomic(db,()=>{
      const {item,attempt}=original(db,this.ticket)
      if (item.state==='unknown') return false
      // 失联时可能尚未收到本机启动证明。分别走原预留和已启动两条恢复路径。
      if (attempt.startedAt) finish(db,this.ticket,'unknown','proposal')
      else applyStart(db,this.ticket,'unknown','proposal')
      logEvent(db,item,'提议通道失联','仅保留原尝试，禁止自动重发。')
      return offered&&!!item.approvalId
    })
    // W20 实测中，失联冻结触发 auth_drop 作废原许可，但静置的核对页仍显示可批准。
    // 确认原申请曾挂在该步骤且冻结提交后，只通知这个项目重读。未提议、未挂申请或已结束的尝试不产生提醒。
    if(refresh)auth.changed(key.scopeId)
  }
}

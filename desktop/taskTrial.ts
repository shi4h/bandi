import {z} from 'zod'
import type {Records,Address} from './records'
import type {TaskDraft} from './task'
import type {Simulator} from './step'

// 问答、任务环回和其他协议的证据不能转换为本次实测。模型字段只接受绑定批次的公开别名。
const evidence=z.strictObject({
  runId:z.string().regex(/^[a-f0-9]{32}$/),model:z.string(),verifiedAt:z.int().positive(),
  checks:z.strictObject({E01:z.literal(true),E02:z.literal(true),E03:z.literal(true),E04:z.literal(true)}),
  profile:z.literal('CDX-task-http-01'),policy:z.literal('P1-CDX-TASK-01'),version:z.literal('0.180.0')
})
export type TaskTrialEvidence=z.infer<typeof evidence>
export type TaskTrialHarness={readonly trial:true;readonly simulate:Simulator;quick?:never;revise?:never}
export type TrialTarget=Readonly<{
  purpose:'task-trial';scopeId:string;engine:'Codex';runId:string;model:string;profileRef:string
  policyRevision:string;clientVersion:string;verifiedAt:number;permission:number;skillRevision:number
}>
type Packet=Parameters<Simulator>[0]
type Batch={proof:TaskTrialEvidence;deadline:number;target?:TrialTarget;permit?:Packet;spent:boolean}
type Lease={records:Records;batch:Batch;harness:TaskTrialHarness;confirmationId?:string}
const batches=new WeakMap<TaskTrialHarness,Batch>()
const leases=new WeakMap<TrialTarget,Lease>()
const lifetime=120_000
// 同一进程内即使再次构造宿主，也不能拿同一批证据去授权另一库。登记只保留短期公开目标，不持有数据库。
const active=new Map<string,{key:string;deadline:number}>()

/** 独立服务仅接收宿主同批核实的任务证据。执行回调只认预留后发放的同一对象，不公开裸执行器。 */
export function createTaskTrial(input:TaskTrialEvidence,execute:Simulator):TaskTrialHarness {
  const parsed=evidence.safeParse(input)
  if (!parsed.success || typeof execute!=='function') throw Error('CAPABILITY_UNVERIFIED')
  const proof=parsed.data
  const now=Date.now()
  if (proof.model!=='本批验证目标 '+proof.runId.slice(0,8) || proof.verifiedAt>now) throw Error('CAPABILITY_UNVERIFIED')
  // 只读恢复允许加载已过期的描述。墙钟回拨不延长有效期，操作前仍须分别核权。
  const batch:Batch={proof,deadline:performance.now()+lifetime-(now-proof.verifiedAt),spent:false}
  const simulate:Simulator=async packet=>{
    if (!packet || batch.permit!==packet) throw Error('CAPABILITY_UNVERIFIED')
    batch.permit=undefined
    return execute(packet)
  }
  // 复制对象或串用模拟入口都无法复用本批入口及其一次性许可。
  const harness=Object.freeze({trial:true as const,simulate})
  batches.set(harness,batch)
  return harness
}

/** 首次注入时绑定当前个人任职和唯一连接。重开同库仅恢复描述，原有任务阻止再次受理。 */
export function bindTaskTrial(records:Records,harness:TaskTrialHarness):TrialTarget {
  const batch=batches.get(harness)
  if (!batch) throw Error('CAPABILITY_UNVERIFIED')
  const {scopeId,permission,skillRevision}=records.identity()
  const {proof,target}=batch
  // 同一宿主即使给另一库传入相同证据，也不能扩大当前已经绑定的范围。
  if (target && target.scopeId!==scopeId) throw Error('SCOPE_DENIED')
  const bound=Object.freeze({purpose:'task-trial' as const,scopeId,engine:'Codex' as const,
    runId:proof.runId,model:proof.model,profileRef:proof.profile,policyRevision:proof.policy,
    clientVersion:proof.version,verifiedAt:proof.verifiedAt,permission,skillRevision})
  // 只读重连不能使任职调整后的新权限自动获准。
  if (target && (target.permission!==permission || target.skillRevision!==skillRevision)) throw Error('SCOPE_DENIED')
  const now=performance.now()
  for (const [id,entry] of active) if (now>=entry.deadline) active.delete(id)
  const key=JSON.stringify(bound)
  const prior=active.get(proof.runId)
  // 重新注入时沿用原截止时间，不能通过回拨时钟或更换角色扩展任务授权。
  if (prior && prior.key!==key) throw Error('SCOPE_DENIED')
  if (prior) batch.deadline=Math.min(batch.deadline,prior.deadline)
  else if (now<batch.deadline) active.set(proof.runId,{key,deadline:batch.deadline})
  batch.target=bound
  leases.set(bound,{records,batch,harness})
  return bound
}

/** 只读回执无需仍在启动期限内，但序列化的公开字段、其他连接和失效任职都不是运行能力。 */
export function trialKey(records:Records,address:Address,target:TrialTarget) {
  const lease=leases.get(target)
  if (!lease || lease.records!==records) throw Error('CAPABILITY_UNVERIFIED')
  const owner=records.locate(address)
  if (owner.scopeId!==target.scopeId || owner.permission!==target.permission ||
      owner.skillRevision!==target.skillRevision || owner.skill!=='organize') throw Error('SCOPE_DENIED')
  return JSON.stringify(target)
}

/** 只对本次试验的三处完整引用允许投递。原件与业务正文由调度器和隔离接收端另外逐一核对。 */
export function trialSource(records:Records,address:Address,draft:TaskDraft) {
  if (draft.engine!=='Codex' || draft.sources.length!==3 || draft.indices.length!==3 ||
      !draft.indices.every((value,i)=>value===i)) return false
  const row=records.db.prepare(`SELECT sources FROM visible_history WHERE attemptId=? AND scope=? AND chat=?
    AND engine='Codex' AND profileRef='模拟配置' AND clientVersion='模拟版本' AND policyRevision='1' AND model='模拟模型'`)
    .get(draft.attemptId,address.scopeId,address.chatId)
  return !!row && JSON.parse(String(row.sources)).length===3
}

/** 只判断时限。两个时钟均须有效，预留前和提交预留后的过期分别由调用方处理。 */
function withinDeadline(batch:Batch) {
  const now=Date.now()
  const {verifiedAt}=batch.proof
  return now>=verifiedAt && now-verifiedAt<lifetime && performance.now()<batch.deadline
}

/** 核实原连接、任职、受理及执行资格。已消费的许可即使随后过期，也不能作为未启动的证明。 */
function unusedLease(records:Records,address:Address,target:TrialTarget,confirmationId?:string) {
  const key=trialKey(records,address,target)
  const lease=leases.get(target)!
  if (lease.batch.spent) throw Error('CAPABILITY_UNVERIFIED')
  // 已受理时必须对应原确认与独立方案。没有回执时不能凭内存中的配置领取其他任务。
  if (confirmationId) {
    if (lease.confirmationId!==confirmationId) throw Error('CAPABILITY_UNVERIFIED')
    const row=records.db.prepare(`SELECT 1 FROM task_receipts r JOIN local_tasks t ON t.id=r.task
      WHERE r.requestId=? AND r.reviewId IS NOT NULL AND t.target=? AND t.scope=? AND t.chat=? AND t.allowance=1`)
      .get(confirmationId,key,address.scopeId,address.chatId)
    if (!row) throw Error('CAPABILITY_UNVERIFIED')
  } else if (records.db.prepare('SELECT 1 FROM local_tasks LIMIT 1').get()) throw Error('CAPABILITY_UNVERIFIED')
  return lease
}

/** 受理或预留前过期直接拒绝。不传确认号时只对尚无任务的隔离库开放。 */
export function checkTrial(records:Records,address:Address,target:TrialTarget,confirmationId?:string) {
  const lease=unusedLease(records,address,target,confirmationId)
  if (!withinDeadline(lease.batch)) throw Error('CAPABILITY_UNVERIFIED')
}

/** 只有首次受理事务可以取得登记函数，提交成功后才绑定原连接。换连接查到回执不会重新获准领取。 */
export function trialAdmission(records:Records,address:Address,target:TrialTarget,confirmationId:string) {
  if (!records.db.isTransaction) throw Error('CAPABILITY_UNVERIFIED')
  checkTrial(records,address,target)
  const lease=leases.get(target)!
  return ()=>{lease.confirmationId=confirmationId}
}

/** 事务外最后核对预留的三个本地标识。调用前消费本批资格，失联、错误或未取得回执均不自动重试。 */
export function executeTrial(records:Records,address:Address,claim:{target:TrialTarget;confirmationId:string;claimId:string},
  packet:Packet,simulate:Simulator) {
  const {target,confirmationId,claimId}=claim
  const {batch,harness}=unusedLease(records,address,target,confirmationId)
  if (records.db.isTransaction || simulate!==harness.simulate) throw Error('CAPABILITY_UNVERIFIED')
  // 已经提交的唯一预留须与本次领取重合，不能通过复制一份虚构数据包启动模型。
  const owner=records.db.prepare(`SELECT 1 FROM task_runs u JOIN task_queue q ON q.id=u.queue
    JOIN task_steps s ON s.id=q.step JOIN task_plans p ON p.id=s.plan JOIN task_receipts r ON r.task=p.task
    WHERE r.requestId=? AND u.claimId=? AND u.id=? AND u.sessionId=? AND u.turnId=?
      AND u.state='unknown' AND q.state='unknown'`).get(confirmationId,claimId,packet.attemptId,packet.sessionId,packet.turnId)
  if (!owner) throw Error('CAPABILITY_UNVERIFIED')
  // 预留提交后可能恰好过期。旧实现直接抛错造成零调用仍占待核实名额，故先封住换号重试，再据实释放。
  batch.spent=true
  if (!withinDeadline(batch)) {
    const {attemptId,sessionId,turnId}=packet
    return Promise.resolve({attemptId,sessionId,turnId,state:'not_started' as const})
  }
  // 从交付许可开始，回调的同步或异步异常都无法证明未执行，须由调度器保留未知，不能按错误名释放。
  batch.permit=packet
  return simulate(packet)
}

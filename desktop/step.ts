import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import type {Address,Records} from './records'
import {inspectTask,localDecision,taskTargetKey,taskRecord,type Simulation,type TaskTarget} from './dispatch'
import {checkTrial,executeTrial,trialSource,type TrialTarget} from './taskTrial'
import {checkDocumentSource,executeDocument,type DocumentTarget} from './providers/documentChannel'
import type {Amendment} from './documentInput'
import {bindDocumentSources} from './document'
import {confirmedInput} from './task'
import {verifyOriginals} from './taskSources'

// 重做由本机服务注入事务内的归属检查和回应登记。首次派发不接受页面指定的回调或执行状态。
type Repeat={reserve:(attemptId:string)=>void;submitted:(attemptId:string)=>void}
type Claim={confirmationId:string;claimId:string;target:TaskTarget;paths:string[];repeat?:Repeat}
type Revision={change:Amendment;receive:(responses:Awaited<ReturnType<typeof executeDocument>>['responses'])=>void}
type Packet={
  sessionId:string;turnId:string;attemptId:string;goal:string;criteria:string;message:string
  excerpts:ReturnType<typeof verifyOriginals>
}
// 仅由宿主注入的接收方回报本次结果。无结构回执、抛错或进程失联都不能证明未启动。
const identity={attemptId:z.uuid(),sessionId:z.uuid(),turnId:z.uuid()}
const outcome=z.discriminatedUnion('state',[
  z.strictObject({...identity,state:z.literal('not_started')}),z.strictObject({...identity,state:z.literal('failed')}),
  z.strictObject({...identity,state:z.literal('submitted'),result:z.string().trim().min(1)})
])
export type Simulator=(input:Packet)=>Promise<z.infer<typeof outcome>>

/** 在读取原件前及预留时核验同一目标、方案和额度。旧尝试重送只查询，不再领取。 */
function eligible(records:Records,address:Address,claim:Claim) {
  const {confirmationId,claimId,target}=claim
  const row=taskRecord(records,address,confirmationId)
  if (taskTargetKey(records,address,target)!==row.target) throw Error('CAPABILITY_UNVERIFIED')
  const prior=records.db.prepare('SELECT queue FROM task_runs WHERE claimId=?').get(claimId)
  if (prior && prior.queue!==row.queueId) throw Error('REQUEST_CONFLICT')
  // 已启动、待核实或已提交的步骤不因新编号、新预算或重启而获得第二次启动机会。
  if (prior || row.state!==(claim.repeat?'submitted':'ready')) return
  if (row.started+row.pending>=row.allowance) throw Error('BUDGET_EXHAUSTED')
  const draft=confirmedInput(records,address,row)
  // 当前任职、能力、定稿答复和所选出处都必须仍与确认时一致。
  if (draft.engine!==target.engine || draft.skillRevision!==row.skillRevision ||
      JSON.stringify(draft.sources)!==row.sources) throw Error('SOURCE_CHANGED')
  // 每个真实尝试都核对同一条可见定稿，换资料、换账号及撤权不能凭旧计划重做。
  if(target.purpose==='task-document')checkDocumentSource(records,address,target,draft)
  // 试验只能领取一次，连明确未启动的尝试也不能凭换号再次领取；核对和预留都要在本批期限内。
  if (target.purpose==='task-trial') {
    if (claim.repeat || !trialSource(records,address,draft) ||
        records.db.prepare('SELECT 1 FROM task_runs WHERE queue=?').get(row.queueId)) throw Error('CAPABILITY_UNVERIFIED')
    checkTrial(records,address,target,confirmationId)
  }
  return {queueId:row.queueId,draft}
}

/** 写事务只冻结领取、独立会话和预留。启动后进程可能立即失联，先按未知预留以避免恢复时自动重发。 */
function reserve(records:Records,address:Address,claim:Claim,before:NonNullable<ReturnType<typeof eligible>>,excerpts:Packet['excerpts']) {
  const after=eligible(records,address,claim)
  if (!after) return
  if (!isDeepStrictEqual(before,after)) throw Error('SOURCE_CHANGED')
  const {queueId}=after
  // 领取请求可能与来源尝试同号。执行尝试一律由服务生成，不能把调用方编号写作实际尝试。
  const sessionId=randomUUID(),turnId=randomUUID(),attemptId=randomUUID()
  // 领取与计量在同一事务生效。不能复用来源问答的外部线程或在尝试创建失败时遗留已领取状态。
  const changed=records.db.prepare("UPDATE task_queue SET state='unknown' WHERE id=? AND state=?")
    .run(queueId,claim.repeat?'submitted':'ready')
  if (!changed.changes) return
  records.db.prepare("INSERT INTO task_runs VALUES(?,?,?,?,?,'unknown',NULL,?)")
    .run(attemptId,claim.claimId,queueId,sessionId,turnId,Date.now())
  // 只冻结获准片段的摘要，防止首版把同一个编号贴到另一段事实后面。
  bindDocumentSources(records,attemptId,excerpts)
  // 重做必须与已退回的具体父版本一并登记，回执或版本竞争失败时整个预留回滚。
  claim.repeat?.reserve(attemptId)
  return {sessionId,turnId,attemptId}
}

/** 只允许原领取者回填同一尝试。即使期间撤权，也需保留已发生的调用记录，展示时另验权限。 */
function settle(records:Records,queue:string,attemptId:string,receipt:z.infer<typeof outcome>,repeat?:Repeat) {
  const result=receipt.state==='submitted'?receipt.result:null
  const changed=records.db.prepare(`UPDATE task_runs SET state=?,result=?
    WHERE id=? AND queue=? AND state='unknown'`).run(receipt.state,result,attemptId,queue)
  if (!changed.changes) throw Error('REVISION_CONFLICT')
  // 只有明确未启动才能重新排队。已启动失败仍保留任务和消耗，候选文本不能触发自动验收。
  // 重做未启动时恢复已有交付，不能回到首版的首次派发入口。
  const state=receipt.state==='not_started'?(repeat?'submitted':'ready'):receipt.state
  if (receipt.state==='submitted') repeat?.submitted(attemptId)
  const updated=records.db.prepare("UPDATE task_queue SET state=? WHERE id=? AND state='unknown'").run(state,queue)
  if (!updated.changes) throw Error('REVISION_CONFLICT')
}

/** 既有模拟入口严格限定模拟配置，不能接收试验授权。 */
export async function simulateStep(records:Records,address:Address,request:Claim&{target:Simulation},simulate:Simulator) {
  if (request?.target?.purpose!=='task-simulation') throw Error('CAPABILITY_UNVERIFIED')
  return runStep(records,address,request,simulate)
}

/** 试验只允许一次首版领取。不能以模拟配置、重做或追加许可替代批次授权。 */
export async function trialStep(records:Records,address:Address,request:Claim&{target:TrialTarget},simulate:Simulator) {
  if (request?.target?.purpose!=='task-trial' || request.repeat) throw Error('CAPABILITY_UNVERIFIED')
  return runStep(records,address,request,simulate)
}

/** 真实文档只接收当前注册实例。没有调用方提供的执行回调，退回意见必须与独立重做预留配对。 */
export async function documentStep(records:Records,address:Address,request:Claim&{target:DocumentTarget},revision?:Revision) {
  if(request.target?.purpose!=='task-document'||!!request.repeat!==!!revision)throw Error('CAPABILITY_UNVERIFIED')
  return runStep(records,address,request,async packet=>{
    const {responses,...receipt}=await executeDocument(records,address,request,packet,revision?.change)
    revision?.receive(responses)
    return receipt
  })
}

/** 原件只在事务外读取，接收方只得到批准的业务文本和本地关联标识。试验回调还须消费本次独立授权。 */
async function runStep(records:Records,address:Address,request:Claim,simulate:Simulator) {
  if (!z.uuid().safeParse(request?.claimId).success || typeof simulate!=='function') throw Error('INVALID_REQUEST')
  const claim={...request}
  const {confirmationId}=claim
  const before=localDecision(records,false,()=>eligible(records,address,claim))
  if (!before) return inspectTask(records,address,confirmationId)
  // 读取的片段只在本次领取存活。即使其他窗口先领取，也不二次调用。
  const {goal,criteria,message,sources}=before.draft
  const excerpts=verifyOriginals(sources,claim.paths)
  const owner=localDecision(records,true,()=>reserve(records,address,claim,before,excerpts))
  if (!owner) return inspectTask(records,address,confirmationId)
  let response:unknown
  try {
    // 等待期间不占用数据库事务，原聊天可继续保存，任务另用独立回合。
    const packet={...owner,goal,criteria,message,excerpts}
    response=claim.target.purpose==='task-trial'
      ?await executeTrial(records,address,{...claim,target:claim.target},packet,simulate)
      :await simulate(packet)
  } catch {
    // 未取得可靠回执时沿用已落库的未知状态，禁止把异常正文或路径当成结果。
    return inspectTask(records,address,confirmationId)
  }
  const receipt=outcome.safeParse(response)
  // 模拟器串回执时，别的尝试的“未启动”不能释放本次名额。三个服务端标识必须全部匹配。
  if (receipt.success && receipt.data.attemptId===owner.attemptId && receipt.data.sessionId===owner.sessionId &&
      receipt.data.turnId===owner.turnId)
    localDecision(records,true,()=>settle(records,before.queueId,owner.attemptId,receipt.data,claim.repeat))
  return inspectTask(records,address,confirmationId)
}

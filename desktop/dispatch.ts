import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import type {Records,Address} from './records'
import {checkTask,confirmedInput,type TaskDraft} from './task'
import {checkDocumentSource,documentKey,type DocumentTarget} from './providers/documentChannel'
import {verifyOriginals} from './taskSources'
import {checkTrial,trialAdmission,trialKey,trialSource,type TrialTarget} from './taskTrial'

// 显式模拟目标只适用于本地演练。问答报告、正式引擎配置和页面参数均不能替代独立任务准入。
const simulation=z.strictObject({
  purpose:z.literal('task-simulation'),scopeId:z.uuid(),engine:z.enum(['Codex','Antigravity']),
  profileRef:z.string().trim().min(1),model:z.string().trim().min(1),policyRevision:z.string().trim().min(1)
})
export type Simulation=z.infer<typeof simulation>
export type TaskTarget=Simulation|TrialTarget|DocumentTarget
const challenge=z.strictObject({reviewId:z.uuid(),chatRevision:z.int().nonnegative()})
const confirmation=z.strictObject({requestId:z.uuid(),attemptId:z.uuid(),revision:z.int().positive(),
  allowance:z.int().nonnegative(),challenge:challenge.optional()})
type Confirmation=z.infer<typeof confirmation>
const increase=z.strictObject({requestId:z.uuid(),revision:z.int().positive(),extra:z.int().positive()})
type PlanRow={
  taskId:string;planId:string;stepId:string;queueId:string;target:string;payload:string;digest:string
  sources:string;skillRevision:number;allowance:number;budgetRevision:number;state:'ready'|'unknown'|'failed'|'submitted'
}

/** 用同步短事务保护一次读取或决定。写入者先取得写锁，避免双连接同时通过旧版检查。 */
export function localDecision<T>(records:Records,write:boolean,operation:()=>T):T {
  const {db}=records
  if (db.isTransaction) throw Error('INVALID_REQUEST')
  db.exec(write?'BEGIN IMMEDIATE':'BEGIN')
  try {
    const result=operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    // 方案、回执、步骤和待办必须同生效，任一失败保留原草案。
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

/** 仅接受宿主提供的模拟配置。按固定字段顺序保存非敏感配置，重检时逐项相等才可领取。 */
export function simulationKey(address:Address,target:Simulation) {
  if (!address?.scopeId || !address.chatId) throw Error('SCOPE_DENIED')
  const checked=simulation.safeParse(target)
  if (!checked.success || checked.data.scopeId!==address.scopeId ||
      checked.data.profileRef.toLowerCase()==='shared-memory-on') throw Error('CAPABILITY_UNVERIFIED')
  return JSON.stringify(checked.data)
}

/** 模拟器与试验授予的能力彼此独立。后者必须持有原宿主注册的连接级授权，不能只靠公开字段通过。 */
export function taskTargetKey(records:Records,address:Address,target:TaskTarget) {
  if(target?.purpose==='task-document')return documentKey(records,address,target)
  return target?.purpose==='task-trial'?trialKey(records,address,target):simulationKey(address,target)
}

/** 原请求号只能在来源聊天和原权限下使用。其他窗口的回执不得泄露目标或执行结果。 */
export function taskRecord(records:Records,address:Address,requestId:string) {
  if (!address?.scopeId || !address.chatId) throw Error('SCOPE_DENIED')
  if (!z.uuid().safeParse(requestId).success) throw Error('INVALID_REQUEST')
  const {scopeId,chatId,permission}=records.locate(address)
  const row=records.db.prepare(`SELECT t.id taskId,p.id planId,s.id stepId,q.id queueId,t.target,
    p.payload,p.digest,p.sources,p.skillRevision,t.allowance,t.budgetRevision,q.state
    FROM task_receipts r JOIN local_tasks t ON t.id=r.task JOIN task_plans p ON p.task=t.id
    JOIN task_steps s ON s.plan=p.id JOIN task_queue q ON q.step=s.id
    WHERE r.requestId=? AND t.scope=? AND t.chat=? AND t.permission=?`)
    .get(requestId,scopeId,chatId,permission) as PlanRow|undefined
  if (!row) throw Error('SCOPE_DENIED')
  return {...row,...usage(records,row.queueId)}
}

/** 只读查询单任务的计量记录。排队不扣次数，确定未启动的尝试保留证据但释放预留。 */
function usage(records:Records,queueId:string) {
  const row=records.db.prepare(`SELECT count(*) FILTER(WHERE state IN ('failed','submitted')) started,
    count(*) FILTER(WHERE state='unknown') pending FROM task_runs WHERE queue=?`).get(queueId)!
  return {started:Number(row.started),pending:Number(row.pending)}
}

/** 按确认回执查看任务。只有与最新成果一致的验收决定可完成任务，导出成败不改变任务终态。 */
export function inspectTask(records:Records,address:Address,requestId:string) {
  return localDecision(records,false,()=>{
    const row=taskRecord(records,address,requestId)
    const {taskId,planId,stepId,queueId,state,allowance,budgetRevision}=row
    const attempts=records.db.prepare(`SELECT id,sessionId,turnId,state,created,result FROM task_runs
      WHERE queue=? ORDER BY rowid`).all(queueId)
    // 回执查询不读取文件，也不会启动或继续未知尝试。
    const plan={...JSON.parse(row.payload),sources:JSON.parse(row.sources),skillRevision:row.skillRevision}
    // 单有执行终态时仍可能保存失败，必须能回查关联版本才能交给用户验收。
    const saved=state==='submitted'&&records.db.prepare(`SELECT f.version returned,a.reviewId FROM documents d
      LEFT JOIN feedback_returns f ON f.taskId=d.taskId AND f.version=d.version
      LEFT JOIN document_acceptances a ON a.taskId=d.taskId AND a.version=d.version
        AND a.deliveryId=d.deliveryId AND a.digest=d.digest
      WHERE d.taskId=? ORDER BY d.version DESC LIMIT 1`).get(taskId)
    // 退回后保留原交付和执行消耗，只有下一份版本原子发布后才再次进入待验收。
    const published=saved?(saved.reviewId?'completed':saved.returned?'revision':'review'):'waiting'
    const taskState=state==='ready'?'in_progress':published
    const target=JSON.parse(row.target)
    const failure=target.purpose!=='task-simulation'?'任务执行失败，已保留记录':'模拟执行失败，已保留记录'
    const reason=state==='unknown'?'结果待核实，禁止重发':state==='failed'?failure:undefined
    return {requestId,taskId,planId,stepId,queueId,state,taskState,reason,plan,target,
      allowance,budgetRevision,started:row.started,pending:row.pending,attempts,candidate:attempts.at(-1)?.result??null}
  })
}

/** 同一决定可从不同视图查看，原件路径和视图标识不构成业务意图。核对号另按每份回执绑定。 */
function taskIntent(address:Address,input:Confirmation,key:string) {
  return JSON.stringify([address.scopeId,address.chatId,input.attemptId,input.revision,input.allowance,key])
}

/** 按全局请求号核对原决定。只能回查已确认的同一份输入，不能用旧票重发、读文件或恢复模拟执行。 */
function repeated(records:Records,address:Address,input:Confirmation) {
  const prior=records.db.prepare(`SELECT r.intent,r.reviewId,r.chatRevision FROM accepted_requests a
    LEFT JOIN task_receipts r ON r.requestId=a.id WHERE a.id=?`).get(input.requestId)
  if (!prior) return false
  if (!prior.intent) throw Error('REQUEST_CONFLICT')
  // 先核对当前任职与原归属，再判断同号意图，不能借回执探查另一聊天的任务。
  const row=taskRecord(records,address,input.requestId)
  if (prior.intent!==taskIntent(address,input,row.target) || prior.reviewId!==(input.challenge?.reviewId??null) ||
      prior.chatRevision!==(input.challenge?.chatRevision??null)) throw Error('REQUEST_CONFLICT')
  // 只从定稿和已冻结方案重建输入，重新核对能力、正文摘要和出处，不以当前编辑中的草稿代替原版本。
  const draft=confirmedInput(records,address,row)
  if (draft.attemptId!==input.attemptId || draft.revision!==input.revision || draft.skillRevision!==row.skillRevision ||
      !isDeepStrictEqual(draft.sources,JSON.parse(row.sources))) throw Error('SOURCE_CHANGED')
  return row.target
}

/** 窗口回执先于一次性核对票查询。聊天继续编辑后仍可重送当时的原请求，不能篡改当时的聊天修订。 */
export function replayConfirmation(records:Records,address:Address,input:Confirmation,target:()=>TaskTarget) {
  const original=localDecision(records,false,()=>repeated(records,address,input))
  if (!original) return false
  // 首次确认必须在消费核对号后再校验目标。否则失效配置会提前抛错，恢复配置后旧票仍可使用。
  if (taskTargetKey(records,address,target())!==original) throw Error('REQUEST_CONFLICT')
  return true
}

/** 与任务受理在同一事务保存，重开后只靠原请求编号及核对依据即可辨认该次受理。 */
function saveReceipt(records:Records,input:Confirmation,task:string,intent:string) {
  records.db.prepare('INSERT INTO task_receipts(requestId,task,intent,reviewId,chatRevision) VALUES(?,?,?,?,?)')
    .run(input.requestId,task,intent,input.challenge?.reviewId??null,input.challenge?.chatRevision??null)
}

/** 同一草案版本允许不同窗口各持回执。只要目标、额度或来源不同，不能用旧编号代表新决定。 */
function existing(records:Records,address:Address,input:Confirmation,intent:string) {
  const original=repeated(records,address,input)
  if (original) {
    if (taskIntent(address,input,original)!==intent) throw Error('REQUEST_CONFLICT')
    return true
  }
  const {scopeId,chatId,permission,revision:current}=records.locate(address)
  const {attemptId,revision,challenge}=input
  // 首次确认及文件读取后的写事务各复核一次，已使用的票不能以新请求号再确认。
  if (challenge && (challenge.chatRevision!==current ||
      records.db.prepare('SELECT 1 FROM task_receipts WHERE reviewId=?').get(challenge.reviewId)))
    throw Error('REVISION_CONFLICT')
  // 确认决定与后续额度修订独立，重送原决定不能把额度回退到首次值。
  const row=records.db.prepare(`SELECT t.id,t.permission,t.target,r.intent FROM local_tasks t JOIN task_receipts r ON r.task=t.id
    WHERE t.scope=? AND t.chat=? AND t.sourceAttempt=? AND t.revision=? LIMIT 1`).get(scopeId,chatId,attemptId,revision)
  if (!row) return false
  if (row.permission!==permission) throw Error('SCOPE_DENIED')
  if (row.intent!==intent) throw Error('REQUEST_CONFLICT')
  // 试验只有原确认号可查收，不能把另一窗口的申请也变成有效领取凭据。
  if (JSON.parse(String(row.target)).purpose!=='task-simulation') throw Error('REVISION_CONFLICT')
  saveReceipt(records,input,String(row.id),intent)
  return true
}

/** 已复核草案在同一短事务内转成独立方案。任务保存编辑字段和摘要，原件路径及片段正文不落库。 */
function accept(records:Records,address:Address,decision:{input:Confirmation;target:string;intent:string},draft:TaskDraft) {
  const {db}=records
  const {input,target,intent}=decision
  const {scopeId,chatId}=address
  const {attemptId,revision,allowance}=input
  // 消费该版本并保留递增修订号，迟到的编辑不能影响已受理方案。
  const saved=db.prepare(`SELECT payload,digest FROM task_drafts WHERE scope=? AND chat=? AND attemptId=?`)
    .get(scopeId,chatId,attemptId)!
  db.prepare(`UPDATE task_drafts SET revision=revision+1,payload=NULL,digest=NULL
    WHERE scope=? AND chat=? AND attemptId=? AND revision=?`).run(scopeId,chatId,attemptId,revision)
  // 每个实体有独立标识，避免误用来源聊天的会话、回合或尝试编号。
  const task=randomUUID(),plan=randomUUID(),step=randomUUID()
  db.prepare(`INSERT INTO local_tasks(id,scope,chat,sourceAttempt,revision,permission,target,allowance)
    VALUES(?,?,?,?,?,?,?,?)`).run(task,scopeId,chatId,attemptId,revision,draft.permission,target,allowance)
  saveReceipt(records,input,task,intent)
  // 待办是唯一调度入口，不通过问答恢复或订阅启动。
  db.prepare('INSERT INTO task_plans VALUES(?,?,?,?,?,?)')
    .run(plan,task,saved.payload,saved.digest,JSON.stringify(draft.sources),draft.skillRevision)
  db.prepare('INSERT INTO task_steps VALUES(?,?)').run(step,plan)
  db.prepare("INSERT INTO task_queue VALUES(?,?,'ready')").run(randomUUID(),step)
}

/** 隔离任务确认。重送只查原结果，首次确认在库外核对材料，再在写事务内复验版本和本次准入。 */
export function confirmTask(records:Records,address:Address,request:Confirmation,target:TaskTarget,paths:string[]) {
  const parsed=confirmation.safeParse(request)
  if (!parsed.success) throw Error('INVALID_REQUEST')
  const input=parsed.data
  const {requestId,attemptId,revision}=input
  const key=taskTargetKey(records,address,target)
  // 不把宿主重选路径当成业务决定。版本与出处绑定在不可变的草案修订内。
  const intent=taskIntent(address,input,key)
  const version={attemptId,revision}
  const draft=localDecision(records,true,()=>{
    if (existing(records,address,input,intent)) return
    const current=checkTask(records,address,version)
    // 真实生成必须本人核对一次，不能借模拟器的无票确认或自选调用额度。
    if(target.purpose==='task-document'){
      if(!input.challenge||input.allowance!==1)throw Error('CAPABILITY_UNVERIFIED')
      documentKey(records,address,target)
      checkDocumentSource(records,address,target,current)
    }
    // 试验只允许由界面明确核对的三份样本进入首次尝试，不能用模拟器的可调额度或无票入口。
    if (target.purpose==='task-trial') {
      if (!input.challenge || input.allowance!==1 || !trialSource(records,address,current))
        throw Error('CAPABILITY_UNVERIFIED')
      checkTrial(records,address,target)
    }
    return current
  })
  if (draft) {
    if (draft.engine!==target.engine) throw Error('CAPABILITY_UNVERIFIED')
    verifyOriginals(draft.sources,paths)
    // 读取原件期间另一窗口可能先确认或编辑。只接受相同决定，不允许覆盖新草案。
    const admitted=localDecision(records,true,()=>{
      if (existing(records,address,input,intent)) return
      if (!isDeepStrictEqual(checkTask(records,address,version),draft)) throw Error('REVISION_CONFLICT')
      // 重选期间换客户端或权限会使同一草案失去发送资格。新核对前仍然保存本地草案。
      if(target.purpose==='task-document'){
        documentKey(records,address,target)
        checkDocumentSource(records,address,target,draft)
      }
      // 文件核对期间可能过期或已由另一个视图受理。事务内只允许一个首次试验任务落库。
      if (target.purpose==='task-trial' && !trialSource(records,address,draft)) throw Error('CAPABILITY_UNVERIFIED')
      const register=target.purpose==='task-trial'?trialAdmission(records,address,target,requestId):undefined
      accept(records,address,{input,target:key,intent},draft)
      return register
    })
    // 回执重查和事务回滚都不产生新的领取凭据。
    admitted?.()
  }
  return inspectTask(records,address,requestId)
}

/** 按限额修订追加次数。同一请求重送仅返回当前计量，追加本身不推进队列或授予任何操作权。 */
export function increaseAllowance(records:Records,address:Address,confirmationId:string,request:z.infer<typeof increase>,document?:{version:number;verify:()=>void}) {
  const parsed=increase.safeParse(request)
  if (!parsed.success) throw Error('INVALID_REQUEST')
  const {requestId,revision,extra}=parsed.data
  localDecision(records,true,()=>{
    const {db}=records
    const {taskId,allowance,budgetRevision,target}=taskRecord(records,address,confirmationId)
    // 本次准入仅覆盖一次首版。追加预算不能绕开独立任务确认或使批次再次生效。
    const purpose=JSON.parse(target).purpose
    if (purpose==='task-trial'||purpose==='task-document'&&(!document||extra!==1))throw Error('CAPABILITY_UNVERIFIED')
    const prior=db.prepare('SELECT * FROM task_increases WHERE requestId=?').get(requestId)
    if (prior) {
      // 相同编号不允许改成另一任务的追加决定。
      if (prior.task!==taskId || prior.revision!==revision || prior.extra!==extra ||
          prior.documentVersion!==(document?.version??null)) throw Error('REQUEST_CONFLICT')
      return
    }
    // 来自文档的追加决定必须仍对应本次退回，不能给新版本沿用旧页的决定。
    document?.verify()
    if (revision!==budgetRevision) throw Error('REVISION_CONFLICT')
    if (!Number.isSafeInteger(allowance+extra)) throw Error('INVALID_REQUEST')
    db.prepare('INSERT INTO task_increases VALUES(?,?,?,?,?)').run(requestId,taskId,revision,extra,document?.version??null)
    db.prepare('UPDATE local_tasks SET allowance=allowance+?,budgetRevision=budgetRevision+1 WHERE id=?').run(extra,taskId)
  })
  return inspectTask(records,address,confirmationId)
}

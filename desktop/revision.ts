import {createHash} from 'node:crypto'
import {z} from 'zod'
import type {Action} from '../shared/local'
import type {Address,Records} from './records'
import {localDecision,increaseAllowance,taskRecord,type Simulation} from './dispatch'
import {reviewStatus} from './review'
import {exportResult} from './exportLedger'
import {appendDocument,compareDocuments,readDocument} from './document'
import {decideFeedback,feedbackStatus,respondToFeedback,returnDocument} from './feedback'
import {documentStep,simulateStep,type Simulator} from './step'
import type {DocumentTarget} from './providers/documentChannel'

export type RevisionAction=Extract<Action,{op:'task.version'|'task.edit'|'task.return'|'task.decide'|'task.allow'|'task.store'}>
type Redo=Extract<Action,{op:'task.redo'}>
type Mutation=Exclude<RevisionAction,{op:'task.version'|'task.allow'}>|Redo
type Packet=Parameters<Simulator>[0]
type Receipt=Awaited<ReturnType<Simulator>>
const replies=z.array(z.strictObject({id:z.int().positive(),reply:z.string().trim().min(1),paragraph:z.int().positive().nullable()}))
export type Reviser=(packet:Packet&{
  version:number;body:string;items:{id:number;text:string;required:boolean}[]
})=>Promise<Receipt&{responses?:z.infer<typeof replies>}>

// 同一操作只留一个受理摘要。生成尝试与退回版本分开记录，保存失败时沿用该尝试和回应，不再调用。
export const revisionSchema=`
  CREATE TABLE revision_actions(
    requestId TEXT PRIMARY KEY,taskId TEXT NOT NULL REFERENCES local_tasks,intent TEXT NOT NULL);
  CREATE TRIGGER record_revision BEFORE INSERT ON revision_actions BEGIN
    SELECT RAISE(ABORT,'REQUEST_CONFLICT') WHERE EXISTS(SELECT 1 FROM accepted_requests WHERE id=NEW.requestId);
    INSERT INTO accepted_requests VALUES(NEW.requestId);
  END;
  CREATE TABLE revision_runs(
    attemptId TEXT PRIMARY KEY REFERENCES task_runs,taskId TEXT NOT NULL REFERENCES local_tasks,
    parentVersion INTEGER NOT NULL,responses TEXT,FOREIGN KEY(taskId,parentVersion) REFERENCES documents(taskId,version));
  CREATE UNIQUE INDEX one_retry_result ON revision_runs(taskId,parentVersion) WHERE responses IS NOT NULL;
`

/** 由确认号核对当前范围和任职，旧版只读。版本再相近也不能沿用另一份文档的修改意见。 */
function current(records:Records,address:Address,confirmationId:string,version:number) {
  const doc=readDocument(records,address,confirmationId)
  if (!doc || doc.version!==version) throw Error('REVISION_CONFLICT')
  return doc
}

/** 仅已提交的重做回执可重试保存，未知或未启动的尝试不展示候选，也不伪装成可再执行。 */
function pendingSave(records:Records,taskId:string,version:number) {
  return records.db.prepare(`SELECT r.attemptId,r.responses,a.result FROM revision_runs r
    JOIN task_runs a ON a.id=r.attemptId WHERE r.taskId=? AND r.parentVersion=?
    AND a.state='submitted' AND r.responses IS NOT NULL`).get(taskId,version)
}

/** 在同一快照读取所选版、意见、计量和验收状态。指定导出号只回看该版原回执，不恢复写入权。 */
export function edition(records:Records,address:Address,confirmationId:string,version?:number,exportId?:string) {
  return localDecision(records,false,()=>{
    const latest=readDocument(records,address,confirmationId)
    if (!latest) return {}
    const doc=version===undefined?latest:readDocument(records,address,confirmationId,version)
    if (!doc) throw Error('REVISION_CONFLICT')
    const parent=doc.parentVersion?readDocument(records,address,confirmationId,doc.parentVersion):undefined
    // 回显决定时始终按所见版本取证。旧版不获得追加、重做或重试保存入口。
    const feedback=feedbackStatus(records,address,confirmationId,doc.version)
    const row=taskRecord(records,address,confirmationId)
    const waiting=doc.version===latest.version && feedback.returned && row.state==='submitted'
    const retrySave=waiting && !!pendingSave(records,doc.taskId,doc.version)
    const history={latest:latest.version,...feedback,budgetRevision:row.budgetRevision,retrySave,
      remaining:row.allowance-row.started-row.pending,canRedo:waiting&&!retrySave,
      comparison:parent?compareDocuments(parent,doc):undefined}
    // 旧版不显示其他版本的导出结果，晚到的请求只关联原核对号。
    const review=reviewStatus(records,address,confirmationId,doc.version)
    const lastExport=review.reviewId?exportResult(records,review.reviewId,exportId):undefined
    return {document:doc,history,review,lastExport}
  })
}

/** 只以意图本身去重，不让重连产生的视图号或聊天输入修订影响原文档决定。 */
function recorded(records:Records,action:Mutation,save=false) {
  const {requestId,viewId,revision,scopeId,chatId,...input}=action
  const {taskId}=taskRecord(records,action,action.confirmationId)
  const intent=createHash('sha256').update(JSON.stringify(input)).digest('hex')
  const prior=records.db.prepare('SELECT taskId,intent FROM revision_actions WHERE requestId=?').get(requestId)
  if (prior && (prior.taskId!==taskId || prior.intent!==intent)) throw Error('REQUEST_CONFLICT')
  // 业务动作写入失败时，受理标识随事务撤销，原决定可安全重试。
  if (!prior && save) records.db.prepare('INSERT INTO revision_actions VALUES(?,?,?)').run(requestId,taskId,intent)
  return !!prior
}

/** 重做只基于当前已退回版本。原步骤必须仍可用，不得在旧回执等待存储时再次领取。 */
function returned(records:Records,action:Redo|Extract<RevisionAction,{op:'task.allow'}>) {
  const {confirmationId,version}=action
  const doc=current(records,action,confirmationId,version)
  const feedback=feedbackStatus(records,action,confirmationId,version)
  if (!feedback.returned || pendingSave(records,doc.taskId,version)) throw Error('REVISION_CONFLICT')
  return {doc,feedback}
}

/** 回执与对应意见必须一起入库。第三条出处失败时，下一次只从原任务尝试恢复，不用页面传回正文。 */
function store(records:Records,action:Redo|Extract<RevisionAction,{op:'task.store'}>) {
  const {confirmationId,version}=action
  const parent=current(records,action,confirmationId,version)
  const pending=pendingSave(records,parent.taskId,version)
  if (!pending || !feedbackStatus(records,action,confirmationId,version).returned) throw Error('REVISION_CONFLICT')
  const doc=appendDocument(records,action,confirmationId,{
    parentVersion:version,body:String(pending.result),attemptId:String(pending.attemptId)
  })
  // 只读取已核验的模拟回执。模型回应与逐条核对决定始终是两份独立记录。
  respondToFeedback(records,action,confirmationId,doc.version,JSON.parse(String(pending.responses)))
}

/** 对用户所见版本执行一种本地决定。人工修订不启动模型，不增加调用次数，也不重用变更前的核对结论。 */
export function revise(records:Records,action:RevisionAction) {
  if (action.op==='task.version') return
  const {confirmationId,version}=action
  if (action.op==='task.allow') {
    // 每次只追加当前明确决定的一次。版本和预算检查共用同一写事务，追加不触发重做。
    increaseAllowance(records,action,confirmationId,
      {revision:action.budgetRevision,extra:1,requestId:action.requestId},{version,verify:()=>{
        const plan=taskRecord(records,action,confirmationId)
        if (plan.state!=='submitted'||plan.allowance>plan.started+plan.pending) throw Error('REVISION_CONFLICT')
        returned(records,action)
      }})
    return
  }
  localDecision(records,true,()=>{
    if (recorded(records,action,true)) return
    current(records,action,confirmationId,version)
    if (action.op==='task.store') return store(records,action)
    // 退回后旧文档仅可查看，不能用人工修改抢占原负责人下一版或覆盖已提交反馈。
    const state=taskRecord(records,action,confirmationId).state
    if (state!=='submitted'||feedbackStatus(records,action,confirmationId,version).returned)
      throw Error('REVISION_CONFLICT')
    if (action.op==='task.return') return returnDocument(records,action,confirmationId,version,action.items)
    if (action.op==='task.decide') return decideFeedback(records,action,confirmationId,version,{
      id:action.id,decision:action.decision
    })
    // 人工版本只使用已有出处，无法借编辑添加资源授权。意见处理与正文保存同时回滚。
    const doc=appendDocument(records,action,confirmationId,{parentVersion:version,body:action.body})
    respondToFeedback(records,action,confirmationId,doc.version,[])
  })
}

/** 原步骤上重做一次。真实目标只读退回版本和逐项意见，模拟器不得覆盖原目标或注入真实回应。 */
export async function redo(records:Records,action:Redo,paths:string[],target:Simulation|DocumentTarget,simulate?:Reviser) {
  if((target.purpose==='task-document')===!!simulate)throw Error('CAPABILITY_UNVERIFIED')
  const {confirmationId,version,requestId}=action
  const initial=localDecision(records,false,()=>{
    if (recorded(records,action)) return
    const plan=taskRecord(records,action,confirmationId)
    if (plan.state!=='submitted') throw Error('OUTCOME_UNKNOWN')
    return returned(records,action)
  })
  if (!initial || !paths.length) return
  const {doc,feedback}=initial
  // 只提交原任务正文和已退回要求，不带入其他窗口尚未保存的草稿、文件路径或用户决定权限。
  const items=feedback.items.map(({id,text,required})=>({id,text,required}))
  let responses:z.infer<typeof replies>=[]
  let claimed:string|undefined
  const repeat={
    /** 领取落库前再次核对父版。竞争失败时连同尝试和计量一起回滚。 */
    reserve(attemptId:string) {
      returned(records,action)
      if (recorded(records,action,true)) throw Error('REQUEST_CONFLICT')
      claimed=attemptId
      records.db.prepare('INSERT INTO revision_runs VALUES(?,?,?,NULL)').run(attemptId,doc.taskId,version)
    },
    /** 仅三标识匹配的成功回执可冻结回应，未启动或失联不能成为发布依据。 */
    submitted(attemptId:string) {
      records.db.prepare('UPDATE revision_runs SET responses=? WHERE attemptId=?').run(JSON.stringify(responses),attemptId)
    }
  }
  const change={body:doc.body,version,items}
  const claim={confirmationId,claimId:requestId,paths,repeat}
  // 回执协议不明时不重放，保留待核实状态。意见授权由提交时再按版本逐一核对。
  const receive=(answers:unknown)=>{responses=replies.parse(answers??[])}
  const view=target.purpose==='task-document'
    ?await documentStep(records,action,{...claim,target},{change,receive})
    :await simulateStep(records,action,{...claim,target},async packet=>{
      const {responses:answers,...receipt}=await simulate!({...packet,...change})
      receive(answers)
      return receipt
    })
  // 多次退回可能已有多条提交记录，只允许本次实际领取的成功尝试触发新版保存。
  if (claimed && view.state==='submitted' && view.attempts.some(row=>row.state==='submitted'&&row.id===claimed))
    publishRevision(records,action,claimed)
}

/** 磁盘故障只重试保存。错配原文、越界回应或重复意见是无效候选，不能引导用户无限次重试同一份回执。 */
function publishRevision(records:Records,action:Redo,attemptId:string) {
  try {localDecision(records,true,()=>store(records,action))}
  catch (error) {
    if (!(error instanceof Error) || !['INVALID_REQUEST','SOURCE_CHANGED'].includes(error.message)) return
    localDecision(records,true,()=>{
      const {confirmationId,version}=action
      const parent=current(records,action,confirmationId,version)
      if (pendingSave(records,parent.taskId,version)?.attemptId!==attemptId) throw Error('REVISION_CONFLICT')
      // 发布失败保留原版和尝试计量。仅对原队列、原尝试撤销“可提交候选”状态。
      const {queueId}=taskRecord(records,action,confirmationId)
      records.db.prepare("UPDATE task_runs SET state='failed' WHERE id=? AND queue=? AND state='submitted'").run(attemptId,queueId)
      records.db.prepare("UPDATE task_queue SET state='failed' WHERE id=? AND state='submitted'").run(queueId)
    })
  }
}

import {isDeepStrictEqual} from 'node:util'
import type {InboxKind,InboxPersonalDetail,InboxTarget} from '../shared/inbox'
import {taskRecord} from './dispatch'
import {readDocument,type DocumentVersion} from './document'
import {exportResult} from './exportLedger'
import {feedbackStatus,type FeedbackItem} from './feedback'
import {titleOf} from './inboxPlan'
import type {Address,Records} from './records'
import {reviewStatus} from './review'
import {confirmedInput,type TaskDraft} from './task'

type Target=Extract<InboxTarget,{page:'personal'}>
type View=ReturnType<typeof taskRecord>
type Task={records:Records,address:Address,target:Target,plan:View,draft:TaskDraft,title:string,selection?:Target}
type Document=Task&{doc:DocumentVersion}
type Details=Pick<InboxPersonalDetail,'body'|'evidence'>
export type PersonalFact={
  key:(string|number)[],kind:InboxKind,target:Target|Extract<InboxTarget,{page:'chat'}>,
  title:string,reason:string,at?:string,progress?:string,stamp?:string,detail?:Details,outcome?:string
}

/** 只显示记录实际保存的决定或回执时间。数据库没有文档发布时间，不能以打开时间替代。 */
function recorded(time?:number) {
  return time&&Number.isFinite(new Date(time).getTime())?new Date(time).toISOString():''
}

/** 只回显本版正文中实际引用的位置。来源编号不转为文件路径，人工说明不冒充原件证据。 */
function original(doc:DocumentVersion,notes:string[]):Details {
  const cited=new Set(doc.paragraphs.map(p=>p.source))
  const evidence=doc.sources.flatMap(({name,location},i)=>cited.has(i+1)?['['+(i+1)+'] '+name+' · '+location]:[])
  return {body:doc.body,evidence:[...notes,...evidence]}
}

/** 核验当前受理和最近尝试。仅在看到确切终态时解释旧待核实项，未发布的候选正文绝不下发。 */
function execution(task:Task):PersonalFact[] {
  const {records,plan,target,draft,selection}=task
  const attempt=records.db.prepare('SELECT id,state FROM task_runs WHERE queue=? ORDER BY rowid DESC LIMIT 1')
    .get(plan.queueId)
  const key=['run',plan.taskId,String(attempt?.id??plan.queueId)]
  const base:PersonalFact={key,kind:'unknown',target,title:task.title,reason:'原任务结果待核实，未重新派发。',
    detail:selection?{body:draft.goal,evidence:['验收条件　'+draft.criteria,draft.engine]}:undefined}
  if (plan.state==='unknown'||plan.pending) return [base]
  // ready 仅代表已经受理。明确未启动的记录单列，不能当作正在执行的回合。
  const result:PersonalFact[]=[]
  if (plan.state==='ready'&&attempt?.state==='not_started') result.push({...base,kind:'failure',reason:'已核实本次未启动。'})
  else if (plan.state==='ready') result.push({...base,kind:'running',reason:'已派发，等待执行。'})
  else if (plan.state==='failed') result.push({...base,kind:'failure',reason:'原任务执行失败，已保留记录。'})
  // 当前队列的状态可能属于其他尝试，只凭原尝试已核实的结果回答旧入口。
  if (selection&&attempt&&['submitted','failed','not_started'].includes(String(attempt.state))) {
    const outcome=attempt.state==='submitted'?'原尝试已有提交回执。':
      attempt.state==='failed'?'原尝试已确认失败。':'原尝试已确认未启动。'
    result.push({...base,outcome})
  }
  return result
}

/** 验收和导出是独立决定。仅尚未核实或最近失败的导出进入待办，取消及成功仅用于解释原记录。 */
function exportsFor(task:Document,reviewId:string):PersonalFact[] {
  const {records,selection,target,title,doc}=task
  const saved=exportResult(records,reviewId,selection?.exportId)
  if (!saved||saved.version!==doc.version) return []
  // 观察到写入意图还不能断定文件已经落盘，旧验收也不会因此作废。
  const {state,exportId,at}=saved
  const base:PersonalFact={target:{...target,exportId},key:['export',reviewId,exportId],kind:'unknown',
    title,reason:'导出结果待核实，请勿重复写入。',at:recorded(at),
    detail:selection?original(doc,['该版本已验收。导出需单独核对。']):undefined}
  if (state==='unknown') return [base]
  const failed=state==='failed'||state==='changed'
  const reason=state==='changed'?'导出目标已变化，未写入。':failed?'本次导出失败。':
    state==='succeeded'?'本次导出已完成。':'本次导出已取消。'
  // 原回执可回查，不能让早先的失败恢复成新的操作入口。
  const rows:PersonalFact[]=selection?[{...base,outcome:reason}]:[]
  if (failed) {
    const replaced=selection&&exportResult(records,reviewId)?.exportId!==exportId
    rows.push({...base,kind:'failure',reason,stamp:state,outcome:replaced?reason:undefined})
  }
  return rows
}

/** 每条意见必须有本版回应及段落才能标为可解决。非必需项允许用户明确保留，不能替用户决定。 */
function opinion(task:Document,item:FeedbackItem):PersonalFact {
  const {target,title,selection,doc}=task
  const paragraph=item.evidenceVersion===doc.version&&item.paragraph&&doc.paragraphs[item.paragraph-1]
  const supported=!!(item.reply?.trim()&&paragraph)
  const reason=supported?'请核对本版回应和证据。':item.required?'必需意见缺少本版依据，不能标为已解决。':
    '可选意见缺少本版依据，需决定是否保留。'
  // 意见编号仅在同一成果内稳定，旧版本的回应和当前版本不能互相借用。
  const id=String(item.id)
  const fact:PersonalFact={key:['feedback',doc.deliveryId,doc.version,id],target:{...target,feedbackId:id},
    title,kind:supported||!item.required?'answer':'unknown',reason,progress:'意见 '+id,
    stamp:doc.digest,at:recorded(item.repliedAt)}
  // 只回传所点的一条原始要求和实际回应。其他意见的结论不补给这一条。
  if (selection) {
    const notes=['意见 '+id+'　'+item.text,item.reply?'回应　'+item.reply:'本版暂无回应']
    if (supported) notes.push('本版第 '+item.paragraph+' 段')
    fact.detail=original(doc,notes)
  }
  if (item.decision==='resolved'&&supported) fact.outcome='该意见已核对解决。'
  if (item.decision==='pending'&&!item.required) fact.outcome='该意见已由用户明确保留。'
  return fact
}

/** 退回本身已是一份决定。重做是否缺额、已有回执但保存失败，均由该版本对应的真实记录决定。 */
function returned(task:Document):PersonalFact {
  const {records,target,plan,title,doc,selection}=task
  const saved=records.db.prepare(`SELECT r.attemptId FROM revision_runs r JOIN task_runs a ON a.id=r.attemptId
    WHERE r.taskId=? AND r.parentVersion=? AND a.queue=? AND a.state='submitted' AND r.responses IS NOT NULL`)
    .get(doc.taskId,doc.version,plan.queueId)
  // 已启动和结果未知的调用分别按原任务计量，显示剩余次数不发出新动作。
  const left=plan.allowance-plan.started-plan.pending
  const fact:PersonalFact={key:['redo',doc.deliveryId,doc.version],kind:'running',target,title,
    reason:'本版已退回，等待重做。',progress:'剩余 '+left+' 次',detail:selection?original(doc,['本版已退回。']):undefined}
  // 已交回的候选不能因额度归零再次要求重做，只能回原任务核实保存情况。
  if (saved) return {...fact,kind:'failure',stamp:String(saved.attemptId),reason:'重做已有回执，新版尚未保存。'}
  if (left<=0) return {...fact,kind:'budget',stamp:String(plan.budgetRevision),reason:'本版已退回，重做额度不足。'}
  return fact
}

/** 沿用原版验收与反馈检查。同一文档至多有一个待验收决定，逐项回应未处理时不另计整版。 */
function deliveries(task:Document,trial:boolean):PersonalFact[] {
  const {records,address,target,doc,draft,selection}=task
  const {version,deliveryId,digest}=doc
  const review=reviewStatus(records,address,target.confirmationId!,version)
  const feedback=feedbackStatus(records,address,target.confirmationId!,version)
  // 同一版的验收与退回互斥，二者共用用户看到的正文摘要。
  const base:PersonalFact={key:['review',deliveryId,version],target,kind:'accept',title:task.title,
    reason:'本版已保存，等待验收。',stamp:digest,detail:selection?original(doc,['验收条件　'+draft.criteria]):undefined}
  // 特定客户端验证仅允许读首版。即使结构完整也没有普通文档的验收或修改资格。
  if (trial) return [{...base,kind:'recent',reason:'独立验证版，仅供只读核对。'}]
  const rows:PersonalFact[]=[]
  for (const item of feedback.items) {
    if (item.raised>=version||!item.needsReview||review.accepted||feedback.returned) continue
    const fact=opinion(task,item)
    rows.push(fact)
  }
  // 已验收的成果和待核实的文件操作可以同时存在，但验收只按文档决定计一次。
  if (review.accepted&&review.reviewId) {
    if (selection) rows.push({...base,outcome:'文档 v'+version+' 已验收。'})
    rows.push({...base,kind:'recent',reason:'本版已验收。',at:recorded(review.acceptedAt),stamp:review.reviewId})
    return [...rows,...exportsFor(task,review.reviewId)]
  }
  // 退回后不能继续核对该版。重做、追加额度和保存新版均由原任务独立处理。
  if (feedback.returned) return [returned(task)]
  // 缺少完整结果或依据时不开放验收，未解决项已经逐项列出时不再重复提醒。
  if (review.canAccept) rows.push(base)
  else if (!rows.length) rows.push({...base,kind:'unknown',reason:review.reason??'交付依据尚未核实。'})
  return rows
}

/** 用最初受理号核对任职、确认版来源和交付目标。只读投影，不领任务、不恢复外部能力或读取文件。 */
export function personalTasks(records:Records,address:Address,confirmationId:string,attemptId:string,
  selection?:Extract<InboxTarget,{page:'personal'|'chat'}>):PersonalFact[] {
  if (selection?.page==='chat'||selection?.confirmationId&&selection.confirmationId!==confirmationId) return []
  const plan=taskRecord(records,address,confirmationId)
  const draft=confirmedInput(records,address,plan)
  const assigned=JSON.parse(plan.target)
  // 资料历史、能力版本和交付配置都要对应原始确认。目标不能借同名 Bot 切换范围。
  if (draft.attemptId!==attemptId||draft.skillRevision!==plan.skillRevision||assigned?.scopeId!==address.scopeId||
      assigned.engine!==draft.engine||!isDeepStrictEqual(draft.sources,JSON.parse(plan.sources))) return []
  if (!['task-simulation','task-trial','task-document'].includes(assigned.purpose)) return []
  // 确认号可以多对一，决定始终关联到原始草案的实际修订。
  const target:Target={page:'personal',chatId:address.chatId,attemptId,confirmationId}
  if (selection&&!selection.confirmationId) return [{kind:'dispatch',key:['draft',draft.revision],
    target:{page:'personal',chatId:address.chatId,attemptId,version:draft.revision},title:draft.goal,
    reason:'',outcome:'该草案已确认派发。'}]
  // 复制自原问答的目标不能进入跨范围列表。仅在受权后按所点的原件展示。
  const title=titleOf(draft.goal,'个人任务',[{input:draft.message}])
  const task={records,address,target,draft,title,plan,selection}
  const rows=execution(task)
  if (selection?.version) rows.push(...archived(task,selection.version))
  if (plan.state!=='submitted'||plan.pending) return rows
  // 最新版由原任务确定。提交回执不等于已保存首版，不允许直接展示候选或把它算作可验收。
  const doc=readDocument(records,address,confirmationId)
  if (!doc) return [...rows,{key:['missing',plan.taskId],kind:'failure',target,title,
    reason:'已有提交回执，尚无保存完好的首版。',detail:selection?{body:draft.goal,evidence:[draft.criteria]}:undefined}]
  if (!isDeepStrictEqual(doc.sources,draft.sources)) return rows
  // 旧版只在有明确原决定时回答，不能借一次旧通知跳到新交付或以新依据补旧缺口。
  if (selection?.version&&selection.version!==doc.version) return rows
  const current={...task,doc,target:{...target,version:doc.version}}
  return [...rows,...deliveries(current,assigned.purpose==='task-trial')]
}

/** 只回查原退回记录和原反馈决定。未处理就被新版替换的旧意见不能补作解决或补作验收。 */
function archived(task:Task,version:number):PersonalFact[] {
  const {records,address,target,draft}=task
  const doc=readDocument(records,address,target.confirmationId!,version)
  if (!doc||!isDeepStrictEqual(doc.sources,draft.sources)) return []
  const feedback=feedbackStatus(records,address,target.confirmationId!,version)
  const old={...task,doc,target:{...target,version}}
  // 即使同一任务后来有新尝试，原版已经落库的决定仍只按当时的文档和意见核对。
  const rows=feedback.items.filter(item=>item.decision).map(item=>opinion(old,item)).filter(row=>row.outcome)
  if (!feedback.returned) return rows
  rows.push({kind:'accept',key:['review',doc.deliveryId,version],stamp:doc.digest,
    title:draft.goal,target:old.target,reason:'',outcome:'文档 v'+version+' 已退回。'})
  // 追加回执绑定原文档版本和当时的额度修订，其他版本上的余额变化不能冒充本次用户决定。
  const increases=records.db.prepare('SELECT revision FROM task_increases WHERE task=? AND documentVersion=?')
    .all(doc.taskId,version)
  for (const entry of increases) rows.push({kind:'budget',key:['redo',doc.deliveryId,version],stamp:String(entry.revision),
    title:draft.goal,target:old.target,reason:'',outcome:'文档 v'+version+' 的重做额度已追加。'})
  return rows
}

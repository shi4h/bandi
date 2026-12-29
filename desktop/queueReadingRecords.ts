import type {DatabaseSync} from 'node:sqlite'
import type {QueueRow,ReadingCommand} from '../shared/queue'
import {finish} from './queueFacts'
import {checkDestination} from './planDesk'
import {atomic,fingerprint,itemOf,type Item} from './queueRecords'
import {allocate,applyStart,original,type Ticket} from './queueSchedule'
import {assignedStep,checkSource,confirmedPlan} from './queueSource'
import {arm,barrier,before,frozen} from './queueState'
import {checkedRow} from './queueView'
import {settleCall} from './queueMeter'
import {activeReceipt,finishReceipt,previewReceipt,receiptSchema,reserveReceipt,type ReceiptTicket} from './queueReadingReceipt'

type ReadingAttempt=Ticket|ReceiptTicket

/** 仅新建的受控工作台登记单步答复。旧库缺表时停用此能力，重开不会给旧记录建表或恢复核验号。 */
export function hasReadingStore(db:DatabaseSync,created:boolean) {
  if (created) db.exec(`CREATE TABLE queue_read_answers(
    attemptId TEXT PRIMARY KEY REFERENCES queue_attempts(id), stamp TEXT NOT NULL, text TEXT NOT NULL);`+receiptSchema)
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='queue_read_answers'").get()
}

/** 普通问题没有确认版。只认本机独立受理的原问题和个人默认总管，不能用同名模拟条目借用受理号。 */
function ordinary(db:DatabaseSync,item:Item) {
  const {scope,source:s,body}=item
  if (!s.questionReceipt||item.workState!==null) throw Error('SCOPE_DENIED')
  checkDestination(db,scope,body)
  // 摘要核对申请原文。另查最初绑定的条目，按同一请求号重查或复制文字都不会取得新的投递资格。
  const row=db.prepare(`SELECT p.botId,r.digest FROM org_scopes o
    JOIN org_posts p ON p.scope=o.id AND p.id=o.leadId AND p.active=1 AND p.id=?
    JOIN queue_receipts r ON r.requestId=?
    WHERE o.id=? AND o.kind='personal' AND NOT EXISTS (
      SELECT 1 FROM queue_items WHERE scope=o.id AND taskId IS NULL AND ordinal<?
        AND json_extract(source,'$.questionReceipt')=r.requestId)`).get(s.postId,s.questionReceipt,scope,item.ordinal)
  if (!row||row.digest!==fingerprint({kind:'question',body})) throw Error('SCOPE_DENIED')
  const stamp=fingerprint([s.stamp,row.botId,s.questionReceipt,item.id])
  return {stamp,scopeId:scope,botId:String(row.botId),permission:s.permission,
    skill:JSON.stringify([s.postId,'普通问答',stamp]),skillRevision:s.permission}
}

/** 由最新确认版或本人独立受理定位执行者。无权将追发、成员私聊、资料或复核交给文字管道。 */
function source(db:DatabaseSync,item:Item) {
  const {source:s,scope,taskId,step}=item
  if (s.taskId!==taskId||s.step!==step||scope!==s.scope||s.engine!=='Codex'||
    s.paths.length||item.body!==s.input||!s.input.trim()||item.approvalId||frozen(item)) throw Error('SCOPE_DENIED')
  checkSource(db,s,false)
  if (step===null&&taskId===null) return ordinary(db,item)
  if (!step||!taskId||s.questionReceipt) throw Error('SCOPE_DENIED')
  // 队列保留无关分支改版前的工作编号；新一次核对按现行确认版取签名，拒绝投递到另一版。
  const row=db.prepare(`SELECT v.review,v.mapping,v.version,p.botId FROM plan_versions v
    JOIN org_scopes o ON o.id=v.scope
    JOIN org_posts p ON p.scope=v.scope AND p.id=? AND p.active=1
    WHERE v.scope=? AND v.taskId=? AND (o.kind='project' OR (o.kind='personal' AND p.id=o.leadId))
    ORDER BY v.version DESC LIMIT 1`).get(s.postId,scope,taskId)
  if (!row) throw Error('SCOPE_DENIED')
  const plan=confirmedPlan({review:row.review,mapping:row.mapping})
  const key=plan.review.order.find(name=>plan.ids.get(name)===step)
  if (!key) throw Error('REVISION_CONFLICT')
  // 一次文字回报不能替代独立代码复核或专用交付流程。普通队列的追发即便正文相同也不接受。
  const actual=assignedStep(plan,key).step
  if (actual.resourceIds.length||actual.skill==='代码复核'||actual.independent||
    db.prepare('SELECT 1 FROM queue_items WHERE scope=? AND step=? AND ordinal<?').get(scope,step,item.ordinal))
    throw Error('SCOPE_DENIED')
  const stamp=fingerprint([s.stamp,row.botId,step,item.id])
  return {stamp,scopeId:scope,botId:String(row.botId),permission:s.permission,
    skill:JSON.stringify([s.postId,actual.skill,stamp]),skillRevision:Number(row.version)}
}

/** 前题撤回会暂停本会话后题。只有原受理、权限和所有前序都已核实，且从未领取，才能手动回到待核对。 */
export function canResumeQuestion(db:DatabaseSync,item:Item) {
  if (item.step||item.taskId||item.state!=='paused'||item.armed||item.attemptId||before(db,item)) return false
  // 不能只凭当前条目的空引用推断没有启动过。任何一次预留记录都会阻止把旧回合改成新的待发问题。
  if (db.prepare('SELECT 1 FROM queue_attempts WHERE itemId=?').get(item.id)) return false
  try {source(db,item);return true}
  catch {return false}
}

/** 仅公开可核对或可回看的按钮。状态、总览和事件均不带步骤正文、答复或长期身份凭证。 */
export function visibleReading(db:DatabaseSync,item:Item):QueueRow['reading'] {
  if (item.state!=='queued'&&item.state!=='done') return
  try {
    // 冻结的旧输入从不交给原步骤派发。只有独立签收能在变更期间核对本次补充文字。
    if(frozen(item)) {
      previewReceipt(db,item)
      return 'receipt'
    }
    const {stamp}=source(db,item)
    if (item.state==='done') return stored(db,item,stamp)?'result':undefined
    // 只要名额或额度不足就不能开启新的验证；补足后仍须本人逐项决定。
    if (!item.attemptId&&['ready',''].includes(barrier(db,item))) return 'preview'
  } catch {return}
}

/** 仅本次文字核对的真实尝试可读答复。原身份、结算记录和工作项都一致才返回，禁止用相同题目匹配。 */
function stored(db:DatabaseSync,item:Item,stamp:string) {
  const hit=db.prepare(`SELECT r.text FROM queue_read_answers r
    JOIN queue_attempts a ON a.id=r.attemptId AND a.state='done' AND a.endedAt IS NOT NULL
    WHERE r.attemptId=? AND a.itemId=? AND r.stamp=?`).get(item.attemptId,item.id,stamp)
  return hit?String(hit.text):undefined
}

/** 预览和决定均要求本次可见修订。队列由其他操作改变时丢弃旧按钮，绝不把待核实条目变成新核验。 */
export function readStep(db:DatabaseSync,command:ReadingCommand) {
  const item=itemOf(db,command.itemId,command.scopeId)
  const row=checkedRow(db,item,command.token)
  if (!row.reading) throw Error('SCOPE_DENIED')
  if(row.reading==='receipt')return previewReceipt(db,item)
  const actor=source(db,item)
  const text=row.reading==='result'?stored(db,item,actor.stamp):undefined
  if (row.reading==='result'&&!text) throw Error('SCOPE_DENIED')
  return {actor,question:item.body,text}
}

/** 在事务内再核本人看过的条目与额度。只为本步设定上限，不调度任何关联工作，也不代为确认操作。 */
export function reserveStep(db:DatabaseSync,command:ReadingCommand,validate:()=>void) {
  return atomic(db,()=>{
    validate()
    const item=itemOf(db,command.itemId,command.scopeId)
    const mode=checkedRow(db,item,command.token).reading
    // 签收单独使用原会话的名额，不能给已冻结的原工作授权、启动或完成。
    if(mode==='receipt')return reserveReceipt(db,item)
    if(mode!=='preview')throw Error('SCOPE_DENIED')
    arm(db,item)
    const ready=itemOf(db,item.id)
    if (barrier(db,ready)) throw Error('REVISION_CONFLICT')
    return allocate(db,ready)
  })
}

/** 单次尝试领取后以原凭证和实时来源核权，不再用领取前的排队修订。打断、补充、换任都不能继续出站。 */
export function runningActor(db:DatabaseSync,ticket:ReadingAttempt) {
  if('receipt' in ticket)return activeReceipt(db,ticket).actor
  const {item}=original(db,ticket)
  // 纯问答没有工作卡，不能要求其存在任务状态；只有真实任务需要同步占用原步骤。
  if (!['claimed','running'].includes(item.state)||item.workState!==(item.taskId?'running':null)) throw Error('SCOPE_DENIED')
  return source(db,item)
}

/** 收到本题的原生出站守卫后才登记本机启动。未拿到守卫时仍是预留，不以点击时刻推测外部费用。 */
export function startedStep(db:DatabaseSync,ticket:ReadingAttempt,validate:()=>void) {
  atomic(db,()=>{
    validate()
    // 签收是另一项真实调用，不能借原执行尝试的状态记两次启动。
    if('receipt' in ticket)return settleCall(db,ticket.id,'started')
    applyStart(db,ticket,'started','readStep')
  })
}

/** 核销与答案同一事务。断管、撤权或停止本机接收时缺失原回执，尚未确证的预留与占用均不退还。 */
export function settleStep(db:DatabaseSync,ticket:ReadingAttempt,result?:{text:string,stamp:string,validate:()=>void}) {
  if('receipt' in ticket)return finishReceipt(db,ticket,result)
  atomic(db,()=>{
    if (result) {
      result.validate()
      db.prepare('INSERT INTO queue_read_answers VALUES(?,?,?)').run(ticket.id,result.stamp,result.text)
      return finish(db,ticket,'done','readStep')
    }
    const {attempt,item}=original(db,ticket)
    if (item.state==='unknown') return
    if (attempt.startedAt) finish(db,ticket,'unknown','readStep')
    else applyStart(db,ticket,'unknown','readStep')
  })
}

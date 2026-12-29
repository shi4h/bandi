import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {checkDestination} from './planDesk'
import {record} from './planWork'
import {meterBlock,reserveCall,settleCall} from './queueMeter'
import {atomic,fingerprint,itemOf,logEvent,meterTarget,move,type Item} from './queueRecords'
import {assignedStep,checkSource,confirmedPlan} from './queueSource'
import {isReviewStore} from './records'
import {before,frozen,isIsolatedProject,needsParent} from './queueState'

// 只给新建且已启用真实只读服务的库建表。每份补充最多一次独立尝试，不改变原步骤的未启动事实。
export const receiptSchema=`CREATE TABLE queue_read_receipts(
  draftId TEXT PRIMARY KEY, original TEXT NOT NULL UNIQUE REFERENCES plan_events(requestId),
  call TEXT NOT NULL UNIQUE REFERENCES queue_calls(attemptId),itemId TEXT NOT NULL REFERENCES queue_items(id),
  stamp TEXT NOT NULL,answer TEXT)`
export type ReceiptTicket={receipt:true,id:string,itemId:string}
type Change={draftId:string,original:string,proof:string,review:string,mapping:string,botId:string}
type Binding={original:string,call:string,stamp:string,itemId:string}

/** 老库缺表时不尝试登记或重建。单凭看到一条变更记录不应取得新的投递资格。 */
export function hasReceipts(db:DatabaseSync) {
  return isIsolatedProject(db)&&!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='queue_read_receipts'").get()
}

/** 把原步骤与本次公开补充绑定到一次性签收短码。外发仅有补充原文和短码，内部身份和原聊天绝不出站。 */
export function receiptText(stamp:string,body:string) {
  const answer='已接收 '+stamp.slice(0,16)+'\n'+body
  const question='你是本步的执行者。只签收下面的虚构补充，不执行任何操作。请仅逐字回复以下内容，保留换行，不加引号或解释：\n'+answer
  return {question,answer}
}

/** 只认同一未决补充、同一确认版和仍在任的原执行者。两份同时待定时拒绝猜测，不能误把最新一份当成唯一目标。 */
function unresolved(db:DatabaseSync,item:Item) {
  const {source:s,scope,taskId}=item
  const changes=db.prepare(`SELECT r.draftId,r.requestId AS original,r.proof,v.review,v.mapping,p.botId
    FROM plan_events r JOIN plan_versions v ON v.scope=r.scope AND v.taskId=r.taskId AND v.version=r.version
    JOIN org_scopes o ON o.id=r.scope AND o.kind='project'
    JOIN org_posts p ON p.scope=r.scope AND p.id=? AND p.active=1
    WHERE r.scope=? AND r.taskId=? AND r.kind='recorded'
      AND NOT EXISTS (SELECT 1 FROM plan_events x WHERE x.scope=r.scope AND x.taskId=r.taskId AND x.draftId=r.draftId
        AND x.kind IN ('included','rejected'))
      AND NOT EXISTS (SELECT 1 FROM plan_versions x WHERE x.scope=v.scope AND x.taskId=v.taskId AND x.version>v.version)
      AND r.version=? LIMIT 2`).all(s.postId,scope,taskId,s.version) as Change[]
  // 别的未决补充不能共享此签收。已纳入、已拒绝或已有签收证明都不能再开一轮。
  if(changes.length!==1||db.prepare(`SELECT 1 FROM plan_events WHERE scope=? AND taskId=? AND draftId=?
    AND kind IN ('received','stopped')`).get(scope,taskId,changes[0].draftId))throw Error('REVISION_CONFLICT')
  return changes[0]
}

/** 独立签收只处理明确标明逐行交付的单步文本。暂停本身不授权签收，原任职、权限、输入和变更范围均须吻合。 */
function identify(db:DatabaseSync,item:Item) {
  const {source:s,step,scope,taskId}=item
  if(!taskId||!step||s.taskId!==taskId||s.scope!==scope||s.step!==step||s.engine!=='Codex'||s.questionReceipt||
    item.body!==s.input||s.paths.length||item.state!=='queued'||item.armed||item.attemptId||item.approvalId||
    !frozen(item)||item.workState!=='paused'||before(db,item)||needsParent(db,item)||!isReviewStore(db)||!hasReceipts(db))
    throw Error('SCOPE_DENIED')
  // 只要曾有尝试、追发或专用复核，就不再适用未启动路径。旧许可和已执行中的分支由原业务核实。
  if(db.prepare(`SELECT 1 FROM queue_items i LEFT JOIN queue_attempts a ON a.itemId=i.id
    WHERE i.scope=? AND i.step=? AND (i.id<>? OR a.id IS NOT NULL)`).get(scope,step,item.id)||
    db.prepare('SELECT 1 FROM review_tasks WHERE scope=? AND taskId=?').get(scope,taskId))throw Error('SCOPE_DENIED')
  checkSource(db,s,false)
  const row=unresolved(db,item)
  const {body,started,affected,selected}=JSON.parse(row.proof)
  const plan=confirmedPlan(row)
  const [key]=plan.review.order
  const actual=assignedStep(plan,key).step
  // 必须由本人在首版声明仅交付文字，不能将普通研发、独立复核或目录任务的暂停转成文字签收。
  if(plan.review.order.length!==1||plan.ids.get(key)!==step||actual.resourceIds.length||actual.independent||
    actual.skill==='代码复核'||!plan.review.snapshot.form.acceptance.startsWith('逐行原文\n')||
    started.length||affected.length!==1||affected[0]!==key||selected.length!==1||selected[0]!==key||!body.trim())
    throw Error('SCOPE_DENIED')
  checkDestination(db,scope,body)
  const stamp=receiptStamp(row,item)
  const actor={stamp,scopeId:scope,botId:row.botId,permission:s.permission,
    skill:JSON.stringify([s.postId,actual.skill,'只读签收',stamp]),skillRevision:s.version}
  return {actor,...receiptText(stamp,body),taskId,draftId:row.draftId,original:row.original}
}

/** 版本替换后仍按原档案核实本次签收，不从当前任职名称、版本顺序或答复文本推断关联。 */
export function receiptStamp(row:Change,item:Pick<Item,'id'|'source'|'lane'>) {
  return fingerprint([row.original,row.draftId,row.proof,row.review,row.mapping,row.botId,item.source,item.id,item.lane])
}

/** 仅在名额、额度、会话均可用时允许本人开始核验。已预留或失联后不再发起新题。 */
export function previewReceipt(db:DatabaseSync,item:Item) {
  const found=identify(db,item)
  if(db.prepare('SELECT 1 FROM queue_read_receipts WHERE draftId=?').get(found.draftId)||meterBlock(db,meterTarget(item)))
    throw Error('REVISION_CONFLICT')
  return {actor:found.actor,question:found.question,text:undefined}
}

/** 在原调用事务内绑定独立签收号，沿用任务额度和原会话名额。旧步骤只更新展示修订，绝不领取或伪造停止。 */
export function reserveReceipt(db:DatabaseSync,item:Item):ReceiptTicket {
  const {draftId,original,actor}=identify(db,item)
  const id=randomUUID()
  if(!reserveCall(db,meterTarget(item),id))throw Error('REVISION_CONFLICT')
  db.prepare('INSERT INTO queue_read_receipts(draftId,original,call,itemId,stamp) VALUES(?,?,?,?,?)')
    .run(draftId,original,id,item.id,actor.stamp)
  move(db,item,item.state,item.reason)
  logEvent(db,item,'已预留只读签收','未执行原步骤。未收到明确答复前，请勿重复发送。')
  return {receipt:true,id,itemId:item.id}
}

/** 持有内存票据期间仍逐次复查原件。迟到回执、改派和异地计量均不能变成本次签收。 */
export function activeReceipt(db:DatabaseSync,ticket:ReceiptTicket) {
  const item=itemOf(db,ticket.itemId)
  const change=identify(db,item)
  const link=db.prepare(`SELECT c.state FROM queue_read_receipts r JOIN queue_calls c ON c.attemptId=r.call
    WHERE r.call=? AND r.itemId=? AND r.draftId=? AND r.original=? AND r.stamp=? AND r.answer IS NULL
    AND c.scope=? AND c.taskId=? AND c.paths='[]' AND c.sessionId=? AND c.state IN ('held','started')`)
    .get(ticket.id,item.id,change.draftId,change.original,change.actor.stamp,item.scope,item.taskId,item.lane)
  if(!link)throw Error('SCOPE_DENIED')
  return {...change,item,state:link.state}
}

/** 回执不齐则保留名额待核实。已明确收到但文字不符时只结算一次，不写接收事实，不开放重投。 */
export function finishReceipt(db:DatabaseSync,ticket:ReceiptTicket,result?:{text:string,stamp:string,validate:()=>void}) {
  atomic(db,()=>{
    if(!result){
      db.prepare(`INSERT INTO queue_events(itemId,label,detail) VALUES(?,'只读签收待核实','保留本次占用，不自动补发。')`)
        .run(ticket.itemId)
      return
    }
    result.validate()
    const {item,actor,original,draftId,taskId,answer,state}=activeReceipt(db,ticket)
    if(state!=='started'||actor.stamp!==result.stamp)throw Error('REVISION_CONFLICT')
    settleCall(db,ticket.id,'ended')
    // 仅保留有效签收文字。其他答复不带入新方案，也不成为验收凭证。
    const matched=answer===result.text
    move(db,item,item.state,item.reason)
    if(!matched)return logEvent(db,item,'未能确认接收','已收答复与本次签收不符，未改变方案。')
    db.prepare('UPDATE queue_read_receipts SET answer=? WHERE call=?').run(answer,ticket.id)
    const binding:Binding={original,call:ticket.id,itemId:item.id,stamp:actor.stamp}
    record(db,item.scope,{taskId,draftId,baseVersion:item.source.version,requestId:randomUUID()},
      {kind:'received',detail:'原任职已只读签收本次补充，未执行原步骤。',proof:{origin:'readonly',...binding}})
    logEvent(db,item,'只读签收已确认','仍需本人核对并确认新版。')
  })
}

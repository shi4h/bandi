import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {latestDelivery} from './nativeDeliveryRecords'
import {record,requiredStarts} from './planWork'
import {fingerprint,logEvent,type Item} from './queueRecords'
import {original,type Ticket} from './queueSchedule'
import {isNativeWorkStore} from './records'

type Change={version:number,draftId:string,requestId:string,proof:string}
type Target={scopeId:string,taskId:string,version:number}
type Included={draftId:string,original:string,body:string,steps:string[]}

/** 仅在原生新库事务中建立逐步签收和只读回合核对索引。保留摘要与原尝试，不重复保存正文或权限。 */
export function initializeNativeQueue(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  db.exec(`CREATE TABLE native_change_receipts(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,draftId TEXT NOT NULL,
    step TEXT NOT NULL,attemptId TEXT NOT NULL UNIQUE REFERENCES queue_attempts(id),
    receipt TEXT NOT NULL UNIQUE,receivedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    FOREIGN KEY(scope,taskId,version) REFERENCES plan_versions(scope,taskId,version),
    FOREIGN KEY(scope,step) REFERENCES org_work(scope,id),
    PRIMARY KEY(scope,taskId,version,draftId,step));
    CREATE TABLE native_queue_claims(
      attemptId TEXT PRIMARY KEY REFERENCES queue_attempts(id),claim TEXT NOT NULL,
      endReason TEXT,result TEXT,finishedAt TEXT);
    -- 任务卡按子步骤回查前序；只有父步骤索引会让同一项目逐项反复扫描整张依赖表。
    CREATE INDEX native_queue_dependencies ON org_work_edges(scope,child,parent);
    CREATE INDEX native_queue_events ON queue_events(itemId,seq)`)
}

/** 停止核实只认被冻结的实际尝试、同一会话和已核销的调用。失联、只发停止意图和缺席回执都继续占用。 */
function stopped(db:DatabaseSync,scope:string,taskId:string,change:Change) {
  const starts=requiredStarts(db,scope,taskId,change.proof)
  const lookup=db.prepare(`SELECT a.id FROM queue_items q JOIN queue_attempts a ON a.itemId=q.id AND a.id=q.attemptId
    JOIN queue_calls c ON c.attemptId=a.id AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane
    WHERE q.scope=? AND q.taskId=? AND q.step=? AND a.id=? AND json_extract(q.source,'$.version')=?
      AND a.state IN ('done','failed','stopped') AND a.startedAt IS NOT NULL AND a.endedAt IS NOT NULL
      AND q.state=a.state AND c.state='ended'`)
  // 回调次序可能与计划次序不同。全部独立结算后一次性记账，不能用后一个回执填补前一个。
  for(const {step,attemptId,attemptVersion} of starts)
    if(!lookup.get(scope,taskId,step,attemptId,attemptVersion))return
  return starts.map(row=>row.attemptId!)
}

/** 在原尝试终结事务内核对所有与之关联的补充。只有明确启动且已结束的那一组才留下停止记录。 */
export function nativeChangeStopped(db:DatabaseSync,item:Item) {
  if(!db.isTransaction||!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const {scope,taskId,attemptId}=item
  if(!taskId||!attemptId)return
  // 同一个回合可能先后收到多份补充，各自以原申请为准，已作决定的草案不能复活。
  const pending=db.prepare(`SELECT version,draftId,requestId,proof FROM plan_events e
    WHERE scope=? AND taskId=? AND kind='recorded'
      AND EXISTS(SELECT 1 FROM json_each(e.proof,'$.started') WHERE json_extract(value,'$.attemptId')=?)
      AND NOT EXISTS(SELECT 1 FROM plan_events r WHERE e.scope=r.scope AND e.taskId=r.taskId AND e.draftId=r.draftId
        AND r.kind IN ('rejected','included','stopped'))`).all(scope,taskId,attemptId) as Change[]
  for(const change of pending){
    const attempts=stopped(db,scope,taskId,change)
    if(!attempts?.length)continue
    // 核停不向客户端投递任何文字。本人确认改版后，新执行者才有机会接收新的要求。
    const proof={origin:'native',original:change.requestId,attempts}
    record(db,scope,{taskId,draftId:change.draftId,baseVersion:change.version,requestId:randomUUID()},
      {kind:'stopped',detail:'受影响的原回合均已结束，等待本人核对新版。',proof})
    logEvent(db,item,'已核实补充涉及的停止','尚未纳入新版。')
  }
}

/** 纳入前复核同批原回执。原工作从未启动时不要求虚构签收，已有启动时也不能只凭计划卡的文字解除冻结。 */
export function requireNativeStop(db:DatabaseSync,scope:string,taskId:string,change:Change) {
  const attempts=stopped(db,scope,taskId,change)
  if(!attempts)throw Error('OUTCOME_UNKNOWN')
  if(!attempts.length)return
  // 签收和停止是不同事实。按原申请、版本与已结束的实际尝试集合核实，不能借其他任务或模拟停止。
  const row=db.prepare(`SELECT proof FROM plan_events WHERE scope=? AND taskId=? AND version=? AND draftId=?
    AND kind='stopped' AND json_extract(proof,'$.origin')='native' AND json_extract(proof,'$.original')=?`)
    .get(scope,taskId,change.version,change.draftId,change.requestId)
  if(!row||JSON.stringify(JSON.parse(String(row.proof)).attempts)!==JSON.stringify(attempts))
    throw Error('OUTCOME_UNKNOWN')
}

/** 从正式纳入记录反查原补充。冻结范围包含依赖下游，外发范围只包含本人直接选中的、仍在本版的工作号。 */
function included(db:DatabaseSync,{scopeId,taskId,version}:Target):Included|undefined {
  const row=db.prepare(`SELECT e.draftId,r.requestId,r.proof,v.mapping FROM plan_versions v
    JOIN plan_events e ON e.scope=v.scope AND e.taskId=v.taskId AND e.version=v.version AND e.draftId=v.draftId
    JOIN plan_events r ON r.scope=e.scope AND r.taskId=e.taskId AND r.draftId=e.draftId
      AND r.requestId=json_extract(e.proof,'$.original') AND r.kind='recorded' AND r.version<e.version
    WHERE v.scope=? AND v.taskId=? AND v.version=? AND e.kind='included'`).get(scopeId,taskId,version)
  if(!row)return
  // 用户删除的步骤没有接收方。标题相同、执行者相同或只是依赖这一步都不能据此拿到原文。
  const proof:{body:string,selected:string[]}=JSON.parse(String(row.proof))
  const mapping=new Map<string,string>(JSON.parse(String(row.mapping)))
  const steps=[...new Set(proof.selected.flatMap(key=>mapping.has(key)?[mapping.get(key)!]:[]))]
  return {draftId:String(row.draftId),original:String(row.requestId),body:proof.body,steps}
}

/** 只供宿主构造原工作正文。后续只读追问、其他项目及非目标分支不附带之前的补充。 */
export function nativeQueueChanges(db:DatabaseSync,item:Item):string[] {
  const {scope:scopeId,taskId,step,source}=item
  if(!isNativeWorkStore(db)||!taskId||!step||source.scope!==scopeId||source.taskId!==taskId||
    source.step!==step||source.follow||source.input!==item.body)return []
  const change=included(db,{scopeId,taskId,version:source.version})
  return change?.steps.includes(step)?[change.body]:[]
}

/** 逐步核对签收对应的原回合，避免重复回执、另一步骤回执或旧版标识代替未接收的参与者。 */
function acceptedSteps(db:DatabaseSync,target:Target,change:Included) {
  const {scopeId,taskId,version}=target
  const rows=db.prepare(`SELECT r.step,r.attemptId FROM native_change_receipts r JOIN queue_attempts a ON a.id=r.attemptId
    JOIN queue_items q ON q.id=a.itemId AND q.scope=r.scope AND q.taskId=r.taskId AND q.step=r.step
    WHERE r.scope=? AND r.taskId=? AND r.version=? AND r.draftId=? AND a.startedAt IS NOT NULL
      AND json_extract(q.source,'$.version')=r.version`).all(scopeId,taskId,version,change.draftId)
  if(!change.steps.length||rows.length!==change.steps.length||!change.steps.every(id=>rows.some(row=>row.step===id)))return
  return rows.map(row=>String(row.attemptId))
}

/** 仅在真实执行器核验本轮明示签收后调用。还须核对发送正文中确有该补充，启动或任意回答都不产生回执。 */
export function nativeChangeReceived(db:DatabaseSync,ticket:Ticket,answer:{input:string,receipt:string}) {
  if(!db.isTransaction||!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const {item,attempt}=original(db,ticket)
  const {scope:scopeId,taskId,step,source:{version}}=item
  if(!taskId||!step||!attempt.startedAt||item.state!=='running'||item.workState!=='running'||!answer.receipt.trim())return false
  // 先锁定本版的具体收件工作。即使同一执行者处理两步，也必须分别匹配两次发送和两次回执。
  const target={scopeId,taskId,version},change=included(db,target)
  if(!change?.steps.includes(step)||item.source.follow||item.body!==item.source.input||!answer.input.includes(change.body))return false
  const {draftId,original:origin}=change
  // 只保留回执摘要。原回执重复到达或用户重试时复用已登记的本步签收，不重复生成整版事件。
  const saved=db.prepare(`INSERT INTO native_change_receipts(scope,taskId,version,draftId,step,attemptId,receipt)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(scopeId,taskId,version,draftId,step,ticket.id,fingerprint(answer.receipt))
  if(!saved.changes)return false
  logEvent(db,item,'本步已明确接收补充','本次签收只说明收到文字，尚未验证成果。')
  // 一条补充可同时交给多位执行者。只有全部原步骤分别签收后，整项进度才显示接收完成。
  const attempts=acceptedSteps(db,target,change)
  if(attempts)record(db,scopeId,{taskId,draftId,baseVersion:version,requestId:randomUUID()},
    {kind:'received',detail:'新版所选步骤已分别确认接收补充。',proof:{origin:'native',original:origin,attempts}})
  return true
}

/** 本人验收事务核对刚封存的本版成果。签收与成果验收相互独立，不凭验证事实补写执行者收到的回执。 */
export function nativeChangeVerified(db:DatabaseSync,target:Target&{receipt:string}) {
  if(!db.isTransaction||!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const change=included(db,target)
  if(!change)return
  const {scopeId,taskId,version,receipt}=target
  // 未提交、已退回、历史验收或来源封存损坏都不得推动本版验证。
  const edition=latestDelivery(db,scopeId,taskId)?.edition
  if(!edition||edition.target.version!==version||edition.view.id!==receipt||edition.view.stage!=='accepted')
    throw Error('REVISION_CONFLICT')
  record(db,scopeId,{taskId,draftId:change.draftId,baseVersion:version,requestId:randomUUID()},
    {kind:'verified',detail:'本人已验收纳入此次补充的交付版本。',proof:{origin:'native',original:change.original,receipt}})
}

/** 工作卡只回传可由原件重新核实的签收与验收状态。过期、丢失或其他版本的凭据不代填本版进度。 */
export function nativeChangeProgress(db:DatabaseSync,target:Target,draftId:string) {
  if(!isNativeWorkStore(db))return
  const change=included(db,target)
  if(!change||change.draftId!==draftId)return
  const {scopeId,taskId,version}=target
  // 交付原件损坏时仍可显示已确认的原始签收，不能沿用一条完成文字显示已验证。
  const received=!!acceptedSteps(db,target,change)
  try {
    const edition=latestDelivery(db,scopeId,taskId)?.edition
    const verified=edition?.view.stage==='accepted'&&edition.target.version===version&&!!db.prepare(`
      SELECT 1 FROM plan_events WHERE scope=? AND taskId=? AND version=? AND draftId=? AND kind='verified'
      AND json_extract(proof,'$.origin')='native' AND json_extract(proof,'$.original')=?
      AND json_extract(proof,'$.receipt')=?`).get(scopeId,taskId,version,draftId,change.original,edition.view.id)
    return {received,verified}
  }catch {return {received,verified:false}}
}

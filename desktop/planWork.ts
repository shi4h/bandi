import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {PlanReview,PlanStep} from '../shared/planRules'
import type {PlanHistory} from '../shared/planWork'
import {registerLeadTask} from './leadTasks'
import {registerWork} from './orgWork'
import {consumeProjectDraft} from './projectPublication'
import {registerQueue} from './queueRecords'
import {isIsolatedProject} from './queueState'
import {isNativeWorkStore} from './records'
import {requireNativeStop} from './nativeQueueChanges'
import {nativeDeliveryStatus} from './nativeDeliverySource'

// 版本保存完整核对依据。逻辑步骤键只在任务内复用，实际等待项用独立标识，历史映射不可改写。
export const planWorkSchema=`
  CREATE TABLE plan_versions(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,draftId TEXT NOT NULL,
    requestId TEXT NOT NULL UNIQUE,review TEXT NOT NULL,workGroup TEXT NOT NULL,mapping TEXT NOT NULL,
    confirmedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY(scope,taskId,version),UNIQUE(scope,draftId),
    FOREIGN KEY(scope,taskId,version) REFERENCES lead_tasks(scope,taskId,version));
  CREATE TABLE plan_events(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,draftId TEXT NOT NULL,
    requestId TEXT NOT NULL UNIQUE,kind TEXT NOT NULL,detail TEXT NOT NULL,proof TEXT NOT NULL,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE(scope,taskId,draftId,kind),
    FOREIGN KEY(scope,taskId,version) REFERENCES plan_versions(scope,taskId,version));
  -- 虚构执行端只供测试建立证据。收到补充、已安全停止和验证通过是三个独立事实。
  CREATE TABLE plan_sample_attempts(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,step TEXT NOT NULL,
    attemptId TEXT PRIMARY KEY,threadId TEXT NOT NULL,turnId TEXT NOT NULL,
    FOREIGN KEY(scope,taskId,version) REFERENCES plan_versions(scope,taskId,version),
    FOREIGN KEY(scope,step) REFERENCES org_work(scope,id));
  CREATE TABLE plan_sample_artifacts(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,artifactId TEXT NOT NULL,
    artifactVersion INTEGER NOT NULL,changeRef TEXT NOT NULL,
    PRIMARY KEY(scope,taskId,version,artifactId,artifactVersion),
    FOREIGN KEY(scope,taskId,version) REFERENCES plan_versions(scope,taskId,version));
`

type Decision={taskId:string,baseVersion:number,draftId:string,requestId:string}
type Publish=Decision & {review:PlanReview}
type Change=Decision & {entry:'hub'|'project'|'detail',body:string,affected:string[]}
type Current={version:number,review:PlanReview,workGroup:string,ids:Map<string,string>}
type Recorded={draftId:string,requestId:string,version:number,proof:string}
type Started={step:string,attemptId:string|null,attemptVersion:number|null}
type Proof={entry:Change['entry'],body:string,affected:string[],started:Started[],steps:string}
const actions={recorded:'已记录，等待接收',received:'已接收',stopped:'已核实停止',initial:'已确认',
  included:'已纳入计划',verified:'已验证',rejected:'已拒绝'}
const entries={hub:'主会话',project:'项目会话',detail:'任务详情'}

/** 同一项目和任务内回查最新基线。外层确认事务覆盖核对、冻结、方案、署名和回执，失败一起回滚。 */
function baseline(db:DatabaseSync,scope:string,{taskId,baseVersion}:Decision):Current|undefined {
  if (!db.isTransaction || !scope || !taskId) throw Error('INVALID_REQUEST')
  const row=db.prepare(`SELECT version,workGroup,review,mapping FROM plan_versions
    WHERE scope=? AND taskId=? ORDER BY version DESC LIMIT 1`).get(scope,taskId)
  if ((row?.version??0)!==baseVersion) throw Error('REVISION_CONFLICT')
  // 每版映射单独存储，旧键永远不能仅凭同名定位到新版的等待项。
  if (!row) return
  // 本人验收已锁定这份交付。不能用同一任务号改版或追加来悄悄换掉已验收成果。
  if(isNativeWorkStore(db)&&nativeDeliveryStatus(db,scope,taskId,baseVersion)==='accepted')
    throw Error('REVISION_CONFLICT')
  return {version:baseVersion,workGroup:String(row.workGroup),review:JSON.parse(String(row.review)),
    ids:new Map(JSON.parse(String(row.mapping)))}
}

/** 将一份操作事实和其原始依据一起登记，不把时间、请求受理或方案保存当成接收或验证证据。 */
export function record(db:DatabaseSync,scope:string,d:Decision,event:{kind:keyof typeof actions,detail:string,proof:object}) {
  // 只供原任务的本地事务登记，签收和本版逐行核对不能脱离各自的调用、原件核验单独提交。
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  const {taskId,baseVersion,draftId,requestId}=d
  db.prepare(`INSERT INTO plan_events(scope,taskId,version,draftId,requestId,kind,detail,proof)
    VALUES(?,?,?,?,?,?,?,?)`).run(scope,taskId,baseVersion,draftId,requestId,event.kind,event.detail,JSON.stringify(event.proof))
}

/** 已记录而尚未纳入或拒绝的补充跨版本保留，另一窗口的决定不能擅自清除这些影响。 */
function outstanding(db:DatabaseSync,scope:string,taskId:string) {
  return db.prepare(`SELECT draftId,requestId,version,proof FROM plan_events r
    WHERE scope=? AND taskId=? AND kind='recorded' AND NOT EXISTS(
      SELECT 1 FROM plan_events x WHERE x.scope=r.scope AND x.taskId=r.taskId
      AND x.draftId=r.draftId AND x.kind IN ('included','rejected'))`).all(scope,taskId) as Recorded[]
}

/** 按本版拓扑序传播影响。旧版本中消失的步骤不凭名称补位，新依赖也必须纳入复查。 */
function closure(review:PlanReview,keys:Iterable<string>) {
  const byKey=new Map(review.snapshot.form.steps.map(step=>[step.key,step]))
  const affected=new Set(keys)
  for (const key of review.order) {
    const step=byKey.get(key)
    if (!step) throw Error('INVALID_REQUEST')
    if (step.dependsOn.some(parent=>affected.has(parent))) affected.add(key)
  }
  return [...byKey.keys()].filter(key=>affected.has(key))
}

/** 冻结等待项并立即使其旧审批失效。已开始只记待核实，已完成或已撤回保持历史事实。 */
function freeze(db:DatabaseSync,scope:string,current:Current,keys:string[]) {
  // 追加时可能已有手动暂停或失联。接管冻结原因，禁止从队列恢复旧输入，也不把未核实占用改成空闲。
  const update=db.prepare(`UPDATE org_work SET state=CASE WHEN state IN ('running','unknown') THEN 'unknown' ELSE 'paused' END,
    queueHold=0,expired=CASE WHEN approvalId IS NULL THEN expired ELSE 1 END,
    reason=CASE WHEN state IN ('running','unknown') THEN '方案有变，请核实已启动操作。' ELSE '补充要求待核对，原许可不再有效。' END
    WHERE scope=? AND plan=? AND id=? AND active=1 AND (state IN ('waiting','running') OR queueHold=1)`)
  for (const key of keys) update.run(scope,current.workGroup,current.ids.get(key)!)
}

/** 用户明确记录补充后才冻结指定项及下游。来源入口和原文仅进入目标任务的本地记录。 */
export function recordChange(db:DatabaseSync,scope:string,d:Change):void {
  const current=baseline(db,scope,d)
  if (!current || !d.body.trim() || !d.affected.length || d.affected.some(key=>!current.ids.has(key))) throw Error('INVALID_REQUEST')
  const affected=closure(current.review,d.affected)
  freeze(db,scope,current,affected)
  // 仅按本版查找会漏掉沿用前版的执行项。按当前实际工作号固定最后一次尝试及其原版，不能沿用被替换项。
  // 正式工作取最后一笔尚未结算的实际尝试，后续排队的只读问题无权覆盖原回合。独立演练仍核对其测试凭据。
  const unknown=db.prepare(isNativeWorkStore(db)?`SELECT w.id AS step,q.attemptId,
    json_extract(q.source,'$.version') AS attemptVersion FROM org_work w
    LEFT JOIN queue_items q ON q.scope=w.scope AND q.taskId=? AND q.step=w.id
      AND q.state IN ('claimed','running','stopping','unknown')
    WHERE w.scope=? AND w.plan=? AND w.id=? AND w.active=1 AND w.state='unknown'`:
    `SELECT w.id AS step,a.attemptId,a.version AS attemptVersion FROM org_work w
    LEFT JOIN plan_sample_attempts a ON a.rowid=(SELECT rowid FROM plan_sample_attempts
      WHERE scope=w.scope AND taskId=? AND step=w.id ORDER BY rowid DESC LIMIT 1)
    WHERE w.scope=? AND w.plan=? AND w.id=? AND w.active=1 AND w.state='unknown'`)
  // 缺少尝试记录仍保留待核实项，禁止把没有证据的操作当作未启动。
  const started=affected.flatMap(key=>unknown.all(d.taskId,scope,current.workGroup,current.ids.get(key)!)) as Started[]
  const steps=current.review.snapshot.form.steps.map((step,index)=>affected.includes(step.key)?
    '第 '+(index+1)+' 步 '+step.title:'').filter(Boolean).join('、')
  // 详情保留原版显示名称和用户正文，标识只作核对依据，不把步骤编号当成用户可读的名称。
  const proof:Proof={entry:d.entry,body:d.body,affected,started,steps}
  const detail=entries[d.entry]+' · '+d.body+' · 影响 '+steps
  record(db,scope,d,{kind:'recorded',detail,proof:{...proof,selected:d.affected}})
}

/** 拒绝记录保留原原因和暂停事实。另一方案已先确认时，仍允许关闭这份旧补充，不能复活旧许可。 */
export function rejectChange(db:DatabaseSync,scope:string,d:Decision & {reason:string}):void {
  if (!db.isTransaction || !d.reason.trim()) throw Error('INVALID_REQUEST')
  const change=outstanding(db,scope,d.taskId).find(row=>row.draftId===d.draftId)
  if (!change) throw Error('REVISION_CONFLICT')
  record(db,scope,{...d,baseVersion:change.version},{kind:'rejected',detail:d.reason,proof:{original:change.requestId}})
}

/** 归档被替代的旧项，保留已发生操作、拒绝和失效依据。未核实的占用不得因改派而释放或重做。 */
function retire(db:DatabaseSync,scope:string,previous:Current,keys:string[]) {
  const update=db.prepare(`UPDATE org_work SET active=0 WHERE scope=? AND plan=? AND id=? AND active=1
    AND state NOT IN ('unknown','running')`)
  for (const key of keys) {
    if (!update.run(scope,previous.workGroup,previous.ids.get(key)!).changes) throw Error('OUTCOME_UNKNOWN')
  }
}

/** 新版只登记新增或受影响的工作。无关步骤沿用原编号和状态，重建项绝不携带旧申请或许可。 */
function install(db:DatabaseSync,scope:string,current:Current,retained:Map<string,string>) {
  const {snapshot,order}=current.review
  const steps=new Map(snapshot.form.steps.map(step=>[step.key,step]))
  if (steps.size!==order.length || new Set(order).size!==order.length) throw Error('INVALID_REQUEST')
  for (const key of order) {
    // 即使来自内部核对结果，也要确认步骤与前序属于本范围已核对的拓扑序。
    const step=steps.get(key)
    if (!step || step.dependsOn.some(parent=>!current.ids.has(parent))) throw Error('INVALID_REQUEST')
    const id=retained.get(key)??randomUUID()
    if (!retained.has(key)) addStep(db,scope,current,step,id)
    current.ids.set(key,id)
  }
}

/** 把逻辑依赖解析为当前等待项，只有明示依赖交付人的步骤才绑定这项任职。 */
function addStep(db:DatabaseSync,scope:string,current:Current,step:PlanStep,id:string) {
  registerWork(db,scope,{id,title:step.title,planId:current.workGroup,postId:step.postId,
    requiresDeliveryPostId:step.requiresDelivery?current.review.snapshot.form.deliveryId:undefined,
    resourceIds:step.resourceIds,dependsOn:step.dependsOn.map(key=>current.ids.get(key)!),preserveBlock:true})
}

/** 合并本次确认与原补充的影响。先沿旧图核查被移除的依赖，再沿新图定位必须重建的后续项。 */
function retainWork(db:DatabaseSync,scope:string,previous:Current,review:PlanReview,change?:Recorded) {
  const keys=new Set<string>(review.affected)
  if (change) for (const key of JSON.parse(change.proof).affected) keys.add(key)
  const affected=closure(previous.review,keys)
  for (const key of affected) keys.add(key)
  // 下游依赖变化时必须换用新前序，旧许可只在原版保留作失效依据。
  for (const key of closure(review,keys)) keys.add(key)
  const removed=closure(previous.review,keys)
  freeze(db,scope,previous,removed)
  retire(db,scope,previous,removed)
  // 无关等待项保留原编号和进度，但旧版待批动作不能转交新版决定，已生效的操作单独保留。
  db.prepare(`UPDATE org_work SET expired=1 WHERE scope=? AND plan=? AND state='waiting'
    AND active=1 AND approvalId IS NOT NULL`).run(scope,previous.workGroup)
  return new Map([...previous.ids].filter(([key])=>!keys.has(key)))
}

/** 只有用户确认后的新版本才登记唯一交付人。保存后卡片、原方案和确认请求能相互追溯。 */
function saveVersion(db:DatabaseSync,scope:string,d:Publish,current:Current,change?:Recorded) {
  const {version,workGroup,ids,review}=current
  const {taskId,draftId,requestId}=d
  const {goal,deliveryId,proposer}=review.snapshot.form
  registerLeadTask(db,scope,{taskId,version,workGroup,workOrder:[...ids.values()],title:goal,planId:randomUUID(),deliveryId,
    proposerId:proposer.role==='user'?null:proposer.postId})
  // 本机摘要取已确认快照，旧版不从当前成员配置重算引擎、意见或执行人。
  db.prepare(`INSERT INTO plan_versions(scope,taskId,version,draftId,requestId,review,workGroup,mapping)
    VALUES(?,?,?,?,?,?,?,?)`).run(scope,taskId,version,draftId,requestId,JSON.stringify(review),workGroup,JSON.stringify([...ids]))
  // 纳入保留原请求、原基线和影响清单。重设到新基线后，原要求的出处仍可回查。
  const original:Proof|undefined=change&&JSON.parse(change.proof)
  const supplement=original?' · 原补充 v'+change!.version+' '+original.body+' · 影响 '+original.steps:''
  record(db,scope,{...d,baseVersion:version},{kind:version===1?'initial':'included',
    detail:'用户确认方案 v'+version+' · 交付人 '+review.snapshot.delivery+supplement,
    proof:{baseVersion:d.baseVersion,original:change?.requestId,supplement:original}})
}

/** 冻结时可能尚无启动回执。只有原尝试得到明确未启动证明才免去接收与停止核对，缺记录仍须等待。 */
export function requiredStarts(db:DatabaseSync,scope:string,taskId:string,proof:string) {
  const {started}:Proof=JSON.parse(proof)
  const idle=db.prepare(`SELECT 1 FROM queue_attempts a JOIN queue_items i ON i.id=a.itemId
    WHERE i.scope=? AND i.taskId=? AND i.step=? AND a.id=? AND a.state='notStarted'
      AND a.startedAt IS NULL AND a.endedAt IS NOT NULL`)
  return started.filter(row=>!idle.get(scope,taskId,row.step,row.attemptId))
}

/** 先核实同一批旧尝试是否均已结束。正式工作只在用户纳入后才将补充交给新版执行者，签收单独记账。 */
function requireReceipts(db:DatabaseSync,scope:string,d:Publish,change:Recorded) {
  if(isNativeWorkStore(db))return requireNativeStop(db,scope,d.taskId,change)
  // 未启动的文字任务曾可在独立签收失联时直接换版，导致同一补充重复外发。仅限已主动预留的签收，
  // 保留原占用和冻结等待核实，不改变无此功能的旧库、没有发起签收的草案及已有项目停止证明。
  if(isIsolatedProject(db)&&db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='queue_read_receipts'").get()&&
    db.prepare(`SELECT 1 FROM queue_read_receipts r LEFT JOIN queue_calls c ON c.attemptId=r.call
      WHERE r.draftId=? AND (c.state IS NOT 'ended' OR c.scope IS NOT ? OR c.taskId IS NOT ?)`)
      .get(change.draftId,scope,d.taskId))throw Error('OUTCOME_UNKNOWN')
  const started=requiredStarts(db,scope,d.taskId,change.proof)
  const checks=db.prepare(`SELECT kind,json_extract(proof,'$.origin') AS origin FROM plan_events WHERE scope=? AND taskId=? AND draftId=?
    AND version=? AND kind IN ('received','stopped')`).all(scope,d.taskId,d.draftId,change.version)
  // 以前只看两条事件，断管后其他窗口仍可能配合旧草案提交。受控补充必须在原宿主实时核对期间消费同一许可。
  const project=checks.some(row=>row.origin==='project')||isIsolatedProject(db)&&started.length>0
  if (!started.length&&!project) return
  if (checks.length!==2) throw Error('OUTCOME_UNKNOWN')
  if (project) consumeProjectDraft(db,{scope,taskId:d.taskId,baseVersion:d.baseVersion,draftId:d.draftId,original:change.requestId})
}

/** 发布前由服务验证本次草案、核对号、权限和差异。此处只生成本地等待工作，不启动任何客户端。 */
export function publishPlan(db:DatabaseSync,scope:string,d:Publish):void {
  const previous=baseline(db,scope,d)
  const pending=outstanding(db,scope,d.taskId)
  const change=pending.find(row=>row.draftId===d.draftId)
  if (change) requireReceipts(db,scope,d,change)
  const retained=previous?retainWork(db,scope,previous,d.review,change):new Map<string,string>()
  // 首版分配工作组，后续沿用；只有当前已确认的步骤集合可用于领取和撤回。
  const current={version:d.baseVersion+1,workGroup:previous?.workGroup??randomUUID(),ids:new Map<string,string>(),review:d.review}
  install(db,scope,current,retained)
  for (const other of pending) {
    // 其他待确认补充在新版仍有对应步骤时保持冻结，不能因基线变化而绕过用户决定。
    if (other!==change) freeze(db,scope,current,closure(d.review,JSON.parse(other.proof).affected))
  }
  // 未传原记录时，追加和重新核对后的纳入回执会丢失原文与影响步骤。只有普通新建或编辑没有这份依据。
  saveVersion(db,scope,d,current,change)
  // 仅把新工作放入各自的会话；确认事务不触发领取、引擎或自动重试。
  registerQueue(db,scope,d.taskId)
}

/** 按范围与任务回查版本和事件，保留真实发生顺序。窗口不接收旧许可、尝试或模拟执行端的内部标识。 */
export function readPlanHistory(db:DatabaseSync,scope:string,taskId:string):PlanHistory {
  if (!scope || !taskId) throw Error('SCOPE_DENIED')
  const rows=db.prepare(`SELECT version,draftId,review,confirmedAt,requestId FROM plan_versions
    WHERE scope=? AND taskId=? ORDER BY version`).all(scope,taskId)
  const versions=rows.map(row=>({...row,review:JSON.parse(String(row.review))})) as PlanHistory['versions']
  // 同一毫秒内的操作按数据库插入次序展示，不按入口、时钟或任务标题重新排序。
  const records=db.prepare(`SELECT version,draftId,at,kind,detail,requestId FROM plan_events
    WHERE scope=? AND taskId=? ORDER BY rowid`).all(scope,taskId)
  const events=records.map(({kind,...row})=>({...row,label:actions[kind as keyof typeof actions]})) as PlanHistory['events']
  return {versions,events}
}

type Receipt={attemptId:string,threadId:string,turnId:string,receiptId:string}
type ProjectSignal=Decision & {
  kind:'stopped'|'received',original:string,attemptId:string,writeReceipt:string,source:string,call:string
}

/** 由受控追加登记和新版发布共同核对原尝试，只有原队列与原工作均保持安全暂停时才返回原会话归属。 */
export function stoppedProjectLane(db:DatabaseSync,scope:string,taskId:string,step:string,attemptId:string) {
  const original=db.prepare(`SELECT q.lane FROM queue_live q JOIN queue_attempts a ON a.id=q.attemptId AND a.itemId=q.id
    WHERE q.scope=? AND q.taskId=? AND q.step=? AND a.id=? AND q.state='stopped' AND q.workState='paused'
    AND a.state='stopped' AND a.startedAt IS NOT NULL AND a.endedAt>=a.startedAt`).get(scope,taskId,step,attemptId)
  if (!original) throw Error('OUTCOME_UNKNOWN')
  return String(original.lane)
}

/** 仅供项目宿主把原卡的安全暂停和新线程接收分别落账。两次调用各有独立凭证，不沿用模拟执行者的回执。 */
export function observeProjectSignal(db:DatabaseSync,scope:string,d:ProjectSignal) {
  const current=baseline(db,scope,d)
  const change=outstanding(db,scope,d.taskId).find(row=>row.requestId===d.original&&row.draftId===d.draftId)
  if (!current||!change||change.version!==current.version||!/^[a-f0-9]{64}$/.test(d.source)) throw Error('REVISION_CONFLICT')
  // 被追加冻结的实际步骤和结束的首笔尝试必须是同一个，旧任务的已停止事实不能跨版借用。
  const started=requiredStarts(db,scope,d.taskId,change.proof)
  const step=current.ids.get('login')
  if (!step||started.length!==1||started[0].step!==step||started[0].attemptId!==d.attemptId||
      started[0].attemptVersion!==current.version) throw Error('REVISION_CONFLICT')
  // 两项事实均须有已结束调用和首笔真实写入。接收只用无目录的第二次调用，不冒充第一回合在线插入。
  const lane=stoppedProjectLane(db,scope,d.taskId,step,d.attemptId)
  const call=db.prepare(`SELECT paths FROM queue_calls WHERE scope=? AND taskId=? AND attemptId=? AND sessionId=? AND state='ended'`)
    .get(scope,d.taskId,d.call,lane)
  const written=db.prepare(`SELECT 1 FROM auth_evidence WHERE scope=? AND taskId=? AND step=? AND attemptId=?
    AND state='succeeded' AND proved=1 AND receiptId=? AND json_extract(spec,'$.kind')='write'`)
    .get(scope,d.taskId,step,d.attemptId,d.writeReceipt)
  if (!call||!written) throw Error('OUTCOME_UNKNOWN')
  // 先证明工作已安全停下，再核对同一补充的独立接收；两种事实都不等于用户确认新版。
  const receiving=d.kind==='received'
  const paused=db.prepare("SELECT 1 FROM plan_events WHERE scope=? AND taskId=? AND draftId=? AND kind='stopped'")
    .get(scope,d.taskId,d.draftId)
  if (receiving!==!!paused||receiving!==(d.call!==d.attemptId)||receiving&&call.paths!=='[]') throw Error('REVISION_CONFLICT')
  const detail=receiving?'原任职已在新的只读回合确认接收补充，等待确认新版。':'原提议已结束，已核对写入回执，待批测试失效，工作安全暂停。'
  const proof={origin:'project',original:d.original,attemptId:d.attemptId,writeReceipt:d.writeReceipt,source:d.source,call:d.call}
  record(db,scope,d,{kind:d.kind,detail,proof})
}
type SampleSignal=Decision & {original:string,kind:'received'|'stopped',receipts:Receipt[]}

/** 同一尝试可能被多份补充共同冻结。只结算第一次停止，后续各份必须核对原尝试已有的停止事实。 */
function confirmStopped(db:DatabaseSync,scope:string,d:SampleSignal,started:Started[]) {
  const stop=db.prepare(`UPDATE org_work SET state='paused',reason='已核实停止，等待确认新版。'
    WHERE scope=? AND id=? AND active=1 AND state='unknown'`)
  // 第二次强制从待核实变为暂停会回滚整批终态。仅凭“已暂停”也不够，必须有同一尝试的独立停止依据。
  const stopped=db.prepare(`SELECT 1 FROM org_work w JOIN plan_events e ON e.scope=w.scope,
      json_each(e.proof,'$.receipts') r
    WHERE w.scope=? AND w.id=? AND w.active=1 AND w.state='paused' AND e.taskId=? AND e.kind='stopped'
      AND e.draftId<>? AND json_extract(r.value,'$.attemptId')=?`)
  // 多执行者先后回报时，先结束的工作已逐项落成暂停。只认该任务原回合的终态，不能凭暂停推断停止。
  const ended=db.prepare(`SELECT 1 FROM queue_attempts a JOIN queue_live i ON i.id=a.itemId AND i.attemptId=a.id
    WHERE i.scope=? AND i.step=? AND i.taskId=? AND a.id=? AND i.workState='paused'
      AND a.startedAt IS NOT NULL AND a.endedAt IS NOT NULL AND a.state IN ('done','failed','stopped')`)
  for (const {step,attemptId} of started) {
    // 别的任务、其他尝试、普通暂停或已经归档的步骤均不可代替本次安全确认。
    if (!stop.run(scope,step).changes&&!stopped.get(scope,step,d.taskId,d.draftId,attemptId)&&
        !ended.get(scope,step,d.taskId,attemptId))
      throw Error('REVISION_CONFLICT')
  }
}

/** 只供隔离模拟端核对事实。窗口不能指定或替换尝试、线程、回合和原始回执编号。 */
export function observeSampleSignal(db:DatabaseSync,scope:string,d:SampleSignal) {
  // 不能用旧测试端的线程号或模拟回执补齐正式工作中的停止、接收事实。
  if(isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const current=baseline(db,scope,d)
  const change=outstanding(db,scope,d.taskId).find(row=>row.requestId===d.original && row.draftId===d.draftId)
  if (!current || !change || change.version>current.version) throw Error('REVISION_CONFLICT')
  // 无关分支改版后，若只认原方案号会丢失沿用项的真实回执。必须仍是当前版本保留的同一组工作号。
  const started=requiredStarts(db,scope,d.taskId,change.proof)
  const live=new Set(current.ids.values())
  if (started.some(row=>!live.has(row.step))) throw Error('REVISION_CONFLICT')
  const repeated=db.prepare('SELECT 1 FROM plan_events WHERE scope=? AND taskId=? AND draftId=? AND kind=?')
  if (repeated.get(scope,d.taskId,d.draftId,d.kind)) throw Error('REVISION_CONFLICT')
  // 服务端请求号、空列表和重复回执都不构成执行者确认。样本的原尝试由独立测试端登记。
  const remaining=new Map(started.map(row=>[row.step,row]))
  const ids=new Set(d.receipts.map(row=>row.receiptId))
  if (!remaining.size || ids.size!==remaining.size || d.receipts.length!==remaining.size || ids.has(''))
    throw Error('INVALID_REQUEST')
  // 传输号和先前的接收事件都不能冒充安全停止证据，同一回执只能证明它对应的一个事实。
  const used=db.prepare(`SELECT 1 FROM plan_events e,json_each(e.proof,'$.receipts') r
    WHERE e.scope=? AND e.taskId=? AND json_extract(r.value,'$.receiptId')=?`)
  for (const id of ids) if (id===d.original || id===d.requestId || used.get(scope,d.taskId,id)) throw Error('INVALID_REQUEST')
  // 补充基线与执行尝试的起始版可以不同。原方案必须确实包含当前沿用的工作号，避免同名步骤跨版串用。
  const lookup=db.prepare(`SELECT a.step,a.version FROM plan_sample_attempts a
    JOIN plan_versions v ON v.scope=a.scope AND v.taskId=a.taskId AND v.version=a.version
    JOIN org_work w ON w.scope=a.scope AND w.id=a.step AND w.plan=v.workGroup AND w.active=1
    -- 撤任后仍须核实原回合结束。若继续强制在任，已结算的工作卡会永远停在待核实。
    JOIN org_posts p ON p.scope=w.scope AND p.id=w.postId AND (p.active=1 OR ?='stopped')
    WHERE a.scope=? AND a.taskId=? AND a.attemptId=? AND a.threadId=? AND a.turnId=?
    AND EXISTS(SELECT 1 FROM json_each(v.mapping) pair WHERE json_extract(pair.value,'$[1]')=a.step)
    -- 原尝试被替换后，旧回合只能留下历史证据，不能推进当前变更。
    AND NOT EXISTS(SELECT 1 FROM plan_sample_attempts newer WHERE newer.scope=a.scope AND newer.taskId=a.taskId
      AND newer.step=a.step AND newer.rowid>a.rowid)`)
  for (const row of d.receipts) {
    // 同一步骤可以跨多版执行，必须仍为记录补充时冻结的同一次尝试、同一原始版本。
    const hit=lookup.get(d.kind,scope,d.taskId,row.attemptId,row.threadId,row.turnId)
    const expected=hit&&remaining.get(String(hit.step))
    if (!expected || expected.attemptId!==row.attemptId || expected.attemptVersion!==hit?.version)
      throw Error('REVISION_CONFLICT')
    remaining.delete(expected.step)
  }
  if (d.kind==='stopped') confirmStopped(db,scope,d,started)
  const detail=d.kind==='received'?'模拟执行者已确认收到补充，尚未改变方案。':'模拟执行者已安全停止，未重试。'
  // 回执仍属于原补充登记版，重比后发布才创建新方案。不得把收到或停止提前算成已纳入。
  record(db,scope,{...d,baseVersion:change.version},{kind:d.kind,detail,proof:{original:d.original,receipts:d.receipts}})
}

type SampleCheck=Decision & {
  acceptance:string,artifactId:string,artifactVersion:number,changeRef:string,
  results:{key:string,passed:boolean,evidence:string}[]
}

/** 只核对已登记的模拟成果。验收文字、实际变更、成果版本和逐项证据全部吻合才标记模拟验证。 */
export function verifySampleChange(db:DatabaseSync,scope:string,d:SampleCheck) {
  // 正式资料只能由本人验收已核实的本版交付，不能凭演练成果表标为通过。
  if(isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const current=baseline(db,scope,d)
  if (!current || current.review.snapshot.form.acceptance!==d.acceptance) throw Error('REVISION_CONFLICT')
  const target=db.prepare(`SELECT e.proof FROM plan_events e JOIN plan_sample_artifacts a
    ON e.scope=a.scope AND e.taskId=a.taskId AND e.version=a.version
    WHERE e.scope=? AND e.taskId=? AND e.version=? AND e.draftId=? AND e.kind='included'
      AND a.artifactId=? AND a.artifactVersion=? AND a.changeRef=?`)
    .get(scope,d.taskId,d.baseVersion,d.draftId,d.artifactId,d.artifactVersion,d.changeRef)
  // 原补充指定的范围和用户最终确认的差异都要核对，不能拿部分成功或旧版证据填补。
  if (!target) throw Error('REVISION_CONFLICT')
  const supplement:Proof|undefined=JSON.parse(String(target.proof)).supplement
  const required=new Set([...current.review.affected,...supplement?.affected??[]])
  if (!required.size) throw Error('INVALID_REQUEST')
  for (const row of d.results) {
    if (!row.passed || !row.evidence.trim() || !required.delete(row.key)) throw Error('INVALID_REQUEST')
  }
  // 样本回执不能代替第三方实发、真实测试或用户验收。
  if (required.size) throw Error('INVALID_REQUEST')
  const detail='仅本机模拟 · 成果 v'+d.artifactVersion+' · 核对 '+d.results.length+' 项，未实发、未验收。'
  record(db,scope,d,{kind:'verified',detail,proof:d})
}

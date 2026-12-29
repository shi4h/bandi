import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {MeterTarget} from './queueMeter'
import {queueMeterSchema} from './queueMeterSchema'
import {stepSources,type QueueSource} from './queueSource'
import {isNativeWorkStore} from './records'

// 会话与执行尝试分开。序号只决定本会话先后，其他会话可跳过被阻塞的队首。
export const queueSchema=queueMeterSchema+`
  CREATE TABLE queue_items(
    ordinal INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,scope TEXT NOT NULL REFERENCES org_scopes,
    taskId TEXT,step TEXT,lane TEXT NOT NULL,source TEXT NOT NULL,body TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','paused','claimed','running','stopping','unknown',
      'failed','stopped','done','withdrawn')),reason TEXT NOT NULL DEFAULT '',attemptId TEXT,
    armed INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK((step IS NULL)=(taskId IS NULL)),FOREIGN KEY(scope,step) REFERENCES org_work(scope,id));
  CREATE INDEX queue_lane ON queue_items(lane,ordinal);
  CREATE INDEX queue_task ON queue_items(scope,taskId,step);
  CREATE TABLE queue_attempts(
    id TEXT PRIMARY KEY,itemId TEXT NOT NULL REFERENCES queue_items(id),threadId TEXT NOT NULL,
    turnId TEXT NOT NULL UNIQUE,state TEXT NOT NULL,startedAt TEXT,endedAt TEXT,
    UNIQUE(threadId,turnId));
  CREATE INDEX queue_history ON queue_attempts(itemId);
  CREATE TABLE queue_events(
    seq INTEGER PRIMARY KEY AUTOINCREMENT,itemId TEXT NOT NULL REFERENCES queue_items(id),
    attemptId TEXT REFERENCES queue_attempts(id),label TEXT NOT NULL,detail TEXT NOT NULL,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE TABLE queue_receipts(
    requestId TEXT PRIMARY KEY,digest TEXT NOT NULL,notice TEXT NOT NULL,restored TEXT REFERENCES queue_items(id));
  -- 避免把被新版替换的排队项误当成一个新工作。保留旧事实供按原标识查证。
  CREATE VIEW queue_live AS SELECT q.*,w.state AS workState,w.queueHold,w.approvalId,w.expired,
    w.reason AS workReason FROM queue_items q LEFT JOIN org_work w ON w.scope=q.scope AND w.id=q.step
    WHERE q.step IS NULL OR w.active=1;
`

export type QueueState='queued'|'paused'|'claimed'|'running'|'stopping'|'unknown'|'failed'|'stopped'|'done'|'withdrawn'
export type Item={
  ordinal:number,id:string,scope:string,taskId:string|null,step:string|null,lane:string,source:QueueSource,body:string,
  state:QueueState,reason:string,attemptId:string|null,armed:number,revision:number,at:string,workState:string|null,
  queueHold:number|null,approvalId:string|null,expired:number|null,workReason:string|null
}
type Stored=Omit<Item,'source'>&{source:string}
export type Attempt={
  id:string,itemId:string,threadId:string,turnId:string,state:QueueState|'notStarted',startedAt:string|null,endedAt:string|null
}

/** 用稳定的本机决定摘要拒绝同号异义或过期页面。摘要本身不授予权限。 */
export function fingerprint(value:unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** 仅包装本地状态变化。磁盘核验、模拟开始和等待人工决定都必须在外部完成。 */
export function atomic<T>(db:DatabaseSync,operation:()=>T):T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value=operation()
    db.exec('COMMIT')
    return value
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** 输入按受理时的工作编号绑定，不在读取时用新分工重写旧配置。仅供服务内核验。 */
function decode(row:Stored):Item {
  return {...row,source:JSON.parse(row.source)}
}

/** 主会话可汇总个人与项目。限定入口在查询时就过滤，不能向项目窗口回传其他范围正文。 */
export function items(db:DatabaseSync,scope?:string):Item[] {
  // 指定项目时显式走范围索引，避免每进入一个项目都从头扫描全库的任务与私有追问。
  const rows=(scope===undefined?db.prepare('SELECT * FROM queue_live ORDER BY ordinal').all():
    db.prepare('SELECT * FROM queue_live WHERE scope=? ORDER BY ordinal').all(scope)) as Stored[]
  return rows.map(decode)
}

/** 每次决定重新取活动项，归档项不能用旧按钮重新开始。 */
export function itemOf(db:DatabaseSync,id:string,scope?:string):Item {
  const row=db.prepare('SELECT * FROM queue_live WHERE id=? AND (? IS NULL OR scope=?)')
    .get(id,scope??null,scope??null) as Stored|undefined
  if (!row) throw Error('SCOPE_DENIED')
  return decode(row)
}

/** 按实际尝试定位原线程与回合，后续重试的回执不能作用于旧项。 */
export function attemptOf(db:DatabaseSync,item:Item):Attempt {
  const row=db.prepare('SELECT * FROM queue_attempts WHERE itemId=? AND id=?').get(item.id,item.attemptId)
  if (!row) throw Error('REVISION_CONFLICT')
  return row as Attempt
}

/** 只记录必要的业务事实和时间。原输入、路径、审批与线程标识不进入界面事件正文。 */
export function logEvent(db:DatabaseSync,item:Item,label:string,detail='') {
  db.prepare('INSERT INTO queue_events(itemId,attemptId,label,detail) VALUES(?,?,?,?)')
    .run(item.id,item.attemptId,label,detail)
}

/** 仅按原条目修订转换一次状态，返回新快照。旧窗口、双击和迟到结果不能把已经启动的工作改回排队。 */
export function move(db:DatabaseSync,item:Item,state:QueueState,reason:string,attemptId=item.attemptId) {
  // 待核实也可能只是同一服务内的打断尚未确认。这里清除原调度标记会阻断核停后的正常接续，
  // 由服务重开入口单独处理旧尝试，普通状态流转只更新本回合事实。
  const changed=db.prepare(`UPDATE queue_items SET state=?,reason=?,attemptId=?,revision=revision+1,
    at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND revision=? AND state=?`)
    .run(state,reason,attemptId,item.id,item.revision,item.state)
  if (!changed.changes) throw Error('REVISION_CONFLICT')
  return itemOf(db,item.id)
}

/** 同一步骤的后续交谈共用会话，普通提问独立于所有任务，均不得借用来源聊天线程。 */
export function enqueue(db:DatabaseSync,source:QueueSource,body:string,lane:string) {
  if (!db.isTransaction) throw Error('INVALID_REQUEST')
  const {scope,taskId,step}=source
  const id=randomUUID()
  db.prepare(`INSERT INTO queue_items(id,scope,taskId,step,lane,source,body,state) VALUES(?,?,?,?,?,?,?,'queued')`)
    .run(id,scope,taskId,step,lane,JSON.stringify(source),body)
  // 把本地受理与后续的原子预留、已启动证据分开，不能用等待时间推断执行结果。
  const item=itemOf(db,id)
  // 原入列事件是等待起点。正式窗口须明确尚未同意发送，避免把分工受理误解为已交给客户端。
  const message=isNativeWorkStore(db)?'本步已登记，发送前仍需单独核对和确认。':'等待本步骤的执行条件'
  logEvent(db,item,'已排队',taskId?message:'普通问题，不创建任务')
  return item
}

/** 只由已确认方案的保存事务调用。跨版沿用的工作保留原会话、排队位置和已有尝试。 */
export function registerQueue(db:DatabaseSync,scope:string,taskId:string) {
  const exists=db.prepare('SELECT 1 FROM queue_items WHERE scope=? AND taskId=? AND step=?')
  for (const source of stepSources(db,scope,taskId)) {
    if (exists.get(scope,taskId,source.step)) continue
    enqueue(db,source,source.input,randomUUID())
  }
}

/** 仅以原会话核算目录和名额。对话没有任务额度，但仍须遵守会话顺序和全局并发。 */
export function meterTarget(item:Item):MeterTarget {
  return {scope:item.scope,taskId:item.taskId,sessionId:item.lane,paths:item.source.paths}
}

import {win32} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'

export type MeterTarget={scope:string,taskId:string|null,sessionId:string,paths:string[]}
type Reason=''|'session'|'directory'|'capacity'|'budget'
type Meter={capacity:number,occupied:number,limit:number,used:number,held:number,revision:number}
type Fact='started'|'notStarted'|'ended'

// 默认未开放并发和任务额度。保留每次追加及预留时采用的修订，重启不据进程是否存在推算执行结果。
export const queueMeterSchema=`
  CREATE TABLE queue_capacity(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), capacity INTEGER NOT NULL CHECK(capacity>=0));
  INSERT INTO queue_capacity VALUES(1,0);
  CREATE TABLE queue_budgets(
    scope TEXT NOT NULL, taskId TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
    amount INTEGER NOT NULL CHECK(amount>0), ceiling INTEGER NOT NULL CHECK(ceiling>=amount),
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), PRIMARY KEY(scope,taskId,revision));
  -- 一次实际尝试只有一条记录。未核实启动时保留名额和额度，已启动只计一次，终态不删除计数依据。
  CREATE TABLE queue_calls(
    attemptId TEXT PRIMARY KEY NOT NULL, scope TEXT NOT NULL, taskId TEXT, revision INTEGER NOT NULL,
    sessionId TEXT NOT NULL, paths TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('held','started','notStarted','ended')),
    reservedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    FOREIGN KEY(scope,taskId,revision) REFERENCES queue_budgets(scope,taskId,revision));
  CREATE UNIQUE INDEX queue_active_session ON queue_calls(sessionId) WHERE state IN ('held','started');
  CREATE INDEX queue_task_calls ON queue_calls(scope,taskId,state);
`

/** 写入必须与队列决定和回执共用调用方事务；不在此处开启、重试或跨外部操作持有事务。 */
function requireWrite(db:DatabaseSync) {
  if (!db.isTransaction) throw Error('INVALID_REQUEST')
}

/** 未签发标识不得匹配其他尝试。只有普通问题显式传入的空任务引用可免计任务额度。 */
function identifier(value:string) {
  if (typeof value!=='string'||!value.trim()||value.includes('\0')) throw Error('INVALID_REQUEST')
}

/** 只有初次设置的旧值和初始修订可为零，禁止小数或超出可精确比较范围的额度绕过上限。 */
function count(value:number,allowZero=false) {
  if (!Number.isSafeInteger(value)||value<(allowZero?0:1)) throw Error('INVALID_REQUEST')
}

/** 一次快照同时读取全局名额和本任务全部参与者的用量。普通问题仍占名额，但不汇总其他普通问题次数。 */
export function meterView(db:DatabaseSync,scope:string,taskId:string|null):Meter {
  identifier(scope)
  if (taskId!==null) identifier(taskId)
  const row=db.prepare(`WITH latest AS (
      SELECT revision,ceiling FROM queue_budgets WHERE scope=? AND taskId=? ORDER BY revision DESC LIMIT 1
    ), totals AS (
      SELECT count(*) FILTER (WHERE state IN ('started','ended')) AS used,
        count(*) FILTER (WHERE state='held') AS held FROM queue_calls WHERE scope=? AND taskId=?
    )
    SELECT capacity,(SELECT count(*) FROM queue_calls WHERE state IN ('held','started')) AS occupied,
      coalesce(ceiling,0) AS "limit",used,held,coalesce(revision,0) AS revision
      FROM queue_capacity CROSS JOIN totals LEFT JOIN latest ON 1`).get(scope,taskId,scope,taskId) as Meter
  return {...row}
}

/** 设置整个本机的执行名额，核对用户看到的旧数值。缩限不驱逐已占用项，只阻止新增调用。 */
export function setCapacity(db:DatabaseSync,capacity:number,expected:number):void {
  requireWrite(db)
  count(capacity)
  count(expected,true)
  const changed=db.prepare('UPDATE queue_capacity SET capacity=? WHERE singleton=1 AND capacity=?').run(capacity,expected)
  if (changed.changes!==1) throw Error('REVISION_CONFLICT')
}

/** 只为指定任务追加调用次数。原修订只能成功一次，追加不启动工作，也不向任何操作授予权限。 */
export function addBudget(db:DatabaseSync,scope:string,taskId:string,amount:number,revision:number):void {
  requireWrite(db)
  identifier(taskId)
  count(amount)
  count(revision,true)
  // 所有成员、不同方案及重试共用任务号。版本变化或剩余额度为零都不能重置已消耗次数。
  const current=meterView(db,scope,taskId)
  if (revision!==current.revision) throw Error('REVISION_CONFLICT')
  const ceiling=current.limit+amount
  count(ceiling)
  db.prepare('INSERT INTO queue_budgets(scope,taskId,revision,amount,ceiling) VALUES(?,?,?,?,?)')
    .run(scope,taskId,revision+1,amount,ceiling)
}

/** 输入仅来自服务核准的规范目录。统一 Windows 路径边界供占位比较，这里不访问磁盘或推断目录权限。 */
export function directoryKey(path:string) {
  identifier(path)
  if (!win32.isAbsolute(path)) throw Error('INVALID_REQUEST')
  // 末尾保留恰好一个分隔符，前端和前端备份是兄弟目录，前端与前端下的子目录才冲突。
  return win32.normalize(path).toLowerCase().replace(/\\+$/,'')+'\\'
}

/** 同一尝试绑定原会话、范围和目录集合。目录去重、排序后比较，选择顺序不影响预留身份。 */
function normalized(target:MeterTarget):MeterTarget {
  identifier(target.scope)
  identifier(target.sessionId)
  if (target.taskId!==null) identifier(target.taskId)
  if (!Array.isArray(target.paths)) throw Error('INVALID_REQUEST')
  return {...target,paths:[...new Set(target.paths.map(directoryKey))].sort()}
}

/** 先核对串行会话及跨项目共用的物理目录，再核对并发名额与任务额度。不披露其他项目路径。 */
function reason(db:DatabaseSync,target:MeterTarget,view:Meter):Reason {
  if (view.occupied) {
    // 按项目读等待状态时，原查询会把全局占用者的会话和路径带出数据库。仅取当前会话冲突与否。
    const busy=db.prepare("SELECT 1 FROM queue_calls WHERE sessionId=? AND state IN ('held','started')").get(target.sessionId)
    if (busy) return 'session'
    // 目录互斥仍须覆盖跨项目共用目录。只在库内按规范化分隔符比较前缀，避免把 % 与 _ 当成通配符。
    if (target.paths.length&&db.prepare(`SELECT 1 FROM queue_calls q, json_each(q.paths) held, json_each(?) next
      WHERE q.state IN ('held','started') AND (instr(next.value,held.value)=1 OR instr(held.value,next.value)=1)
      LIMIT 1`).get(JSON.stringify(target.paths))) return 'directory'
  }
  if (view.occupied>=view.capacity) return 'capacity'
  if (target.taskId!==null&&view.used+view.held>=view.limit) return 'budget'
  return ''
}

/** 只查询当前阻碍，供页面解释等待原因。结果不等于取得名额，写事务内必须再次核对。 */
export function meterBlock(db:DatabaseSync,target:MeterTarget):Reason {
  return reason(db,normalized(target),meterView(db,target.scope,target.taskId))
}

/** 外层先取得写事务，再同时预留会话、目录、全局名额与任务额度。仅新预留返回真，重查不授权再次派发。 */
export function reserveCall(db:DatabaseSync,target:MeterTarget,attemptId:string):boolean {
  requireWrite(db)
  identifier(attemptId)
  const item=normalized(target)
  const {scope,taskId,sessionId}=item
  const paths=JSON.stringify(item.paths)
  // 同号异意图必须拒绝。已启动或已结束的尝试不可回到预留态，确定未启动的重试也必须另取尝试号。
  const prior=db.prepare('SELECT scope,taskId,sessionId,paths,state FROM queue_calls WHERE attemptId=?').get(attemptId)
  if (prior) {
    if (prior.scope!==scope||prior.taskId!==taskId||prior.sessionId!==sessionId||prior.paths!==paths)
      throw Error('REQUEST_CONFLICT')
    if (prior.state!=='held') throw Error('REVISION_CONFLICT')
    return false
  }
  // SQLite 写事务序列化最后一次竞争，后进入者重新读取已提交占用，不能凭预览通过派发。
  const view=meterView(db,scope,taskId)
  if (reason(db,item,view)) throw Error('REVISION_CONFLICT')
  db.prepare(`INSERT INTO queue_calls(attemptId,scope,taskId,revision,sessionId,paths,state)
    VALUES(?,?,?,?,?,?,'held')`).run(attemptId,scope,taskId,view.revision,sessionId,paths)
  return true
}

/** 只结算同一尝试的已核实事实。终态可先于启动通知，确定未启动才退额度，未知或请求停止均不调用本方法。 */
export function settleCall(db:DatabaseSync,attemptId:string,fact:Fact):void {
  requireWrite(db)
  identifier(attemptId)
  if (!['started','notStarted','ended'].includes(fact)) throw Error('INVALID_REQUEST')
  const state=db.prepare('SELECT state FROM queue_calls WHERE attemptId=?').get(attemptId)?.state
  // 重放与迟到的启动通知不重计、不重新占位。相互矛盾的事实交给上层核实，禁止静默改写。
  if (state===fact||state==='ended'&&fact==='started') return
  if (state!=='held'&&!(state==='started'&&fact==='ended')) throw Error('REVISION_CONFLICT')
  db.prepare('UPDATE queue_calls SET state=? WHERE attemptId=?').run(fact,attemptId)
}

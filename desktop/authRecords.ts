import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {ActionState,AuthCommand,AuthTarget} from '../shared/auth'
import type {AuthContext} from './authContext'
import type {LocalSpec,LocalResult} from './authLocal'
import {initializeOrg} from './orgRecords'
import {fingerprint} from './queueRecords'

export type Decision=Extract<AuthCommand,{op:'propose'|'decide'}>
export type Operation={
  id:string,context:AuthContext,spec:LocalSpec,basis:string,originalId?:string,createdAt:string,expiresAt:string,
  state:ActionState,decidedAt?:string,consumedAt?:string,finishedAt?:string,reason:string,
  receiptId?:string,originalReceipt?:string,result?:LocalResult
}
type Stored=Omit<Operation,'context'|'spec'|'result'>&{context:string,spec:string,result?:string,proved:number}

// 动作和其真实回执一一对应。结果未知时占住原步骤，两个窗口不能通过另提动作绕过未核实的效果。
const schema=`
  CREATE TABLE auth_actions(
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, scope TEXT NOT NULL, taskId TEXT NOT NULL,
    version INTEGER NOT NULL, step TEXT NOT NULL, attemptId TEXT NOT NULL REFERENCES queue_attempts,
    context TEXT NOT NULL, spec TEXT NOT NULL, basis TEXT NOT NULL, originalId TEXT REFERENCES auth_actions(id),
    createdAt TEXT NOT NULL, expiresAt TEXT NOT NULL, decidedAt TEXT, consumedAt TEXT, finishedAt TEXT,
    state TEXT NOT NULL CHECK(state IN ('pending','approved','running','denied','expired','succeeded','failed','unknown')),
    reason TEXT NOT NULL DEFAULT '', FOREIGN KEY(scope,step) REFERENCES org_work(scope,id),
    FOREIGN KEY(scope,taskId,version) REFERENCES lead_tasks(scope,taskId,version));
  CREATE INDEX auth_history ON auth_actions(scope,taskId,version,step,seq);
  CREATE UNIQUE INDEX auth_current ON auth_actions(scope,step)
    WHERE state IN ('pending','approved','running','unknown');
  CREATE TABLE auth_decisions(
    requestId TEXT PRIMARY KEY, digest TEXT NOT NULL, action TEXT NOT NULL REFERENCES auth_actions(id),
    choice TEXT NOT NULL CHECK(choice IN ('propose','allow','deny')), reason TEXT NOT NULL, at TEXT NOT NULL);
  CREATE UNIQUE INDEX auth_one_answer ON auth_decisions(action) WHERE choice IN ('allow','deny');
  CREATE TABLE auth_results(
    id TEXT PRIMARY KEY, action TEXT NOT NULL UNIQUE REFERENCES auth_actions(id),
    originalReceipt TEXT REFERENCES auth_results(id), result TEXT NOT NULL, at TEXT NOT NULL);
  -- 同一查询依据供原卡和操作详情共用。若只剩终态标签或回执串号，两处均按未知效果处理，不展示错误回显。
  CREATE VIEW auth_evidence AS
    SELECT a.*,r.originalReceipt,r.id AS receiptId,r.result,
      CASE WHEN r.id IS NULL OR NOT json_valid(r.result) THEN 0 ELSE coalesce(
        json_extract(r.result,'$.stamp')=json_extract(a.spec,'$.stamp')
        AND json_extract(r.result,'$.status')=a.state
        AND json_extract(r.result,'$.before')=json_extract(a.spec,'$.before')
        AND json_extract(r.result,'$.finishedAt')=a.finishedAt AND r.at=a.finishedAt
        AND (a.state NOT IN ('succeeded','failed') OR (json_extract(r.result,'$.started')=1
          AND json_extract(r.result,'$.after')=json_extract(a.spec,'$.after')
          AND length(json_extract(r.result,'$.version'))=64))
        AND (a.originalId IS NULL AND r.originalReceipt IS NULL OR
          a.originalId IS NOT NULL AND r.originalReceipt=(SELECT id FROM auth_results WHERE action=a.originalId)),0)
        END AS proved
    FROM auth_actions a LEFT JOIN auth_results r ON r.action=a.id;
  -- 原任务换版、步骤停用或失权时，原请求与冻结在同一事务中作废。已消费的操作仍需原执行回执。
  CREATE TRIGGER auth_drop AFTER UPDATE OF active,state,expired,approvalId ON org_work
    WHEN OLD.approvalId IS NOT NULL AND (NEW.active=0 OR NEW.expired=1 OR NEW.state<>'running'
      OR NEW.approvalId IS NOT OLD.approvalId)
    BEGIN
      UPDATE auth_actions SET state='expired',reason='步骤或授权已变化，请重新核对。',finishedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE scope=OLD.scope AND step=OLD.id AND id=OLD.approvalId AND state IN ('pending','approved');
    END;
`

/** 仅由专用试验包构造全新的审批库。原版组织表和审批表共享事务，绝不对已有个人、组织或文件演练库补表。 */
export function initializeAuth(db:DatabaseSync,personal:string) {
  initializeOrg(db,personal)
  db.exec(schema)
}

/** 从活动项目与确认版读取本步骤记录。回执只按操作编号相连，已授权但尚无回执绝不补出成功结果。 */
export function history(db:DatabaseSync,key:AuthTarget):Operation[] {
  const rows=db.prepare(`SELECT a.id,a.context,a.spec,a.basis,a.originalId,a.createdAt,a.expiresAt,a.state,
    a.decidedAt,a.consumedAt,a.finishedAt,a.reason,a.originalReceipt,a.receiptId,a.result,a.proved
    FROM auth_evidence a WHERE a.scope=? AND a.taskId=? AND a.version=? AND a.step=? ORDER BY a.seq`)
    .all(key.scopeId,key.taskId,key.version,key.stepId) as Stored[]
  // SQLite 的空值会直接传到页面，拒绝记录曾被当作有回执号的结果。缺少的可选字段统一转回未提供。
  return rows.map(({proved,result,...row})=>{
    const broken=!proved&&(row.receiptId||row.state==='succeeded'||row.state==='failed')
    // 详情曾只读操作状态。若关联结果缺失或无效，不能把有歧义的输出作为本次证据，亦不能据此撤销或重跑。
    return {...row,context:JSON.parse(row.context),spec:JSON.parse(row.spec),state:broken?'unknown':row.state,
      originalId:row.originalId??undefined,receiptId:proved?row.receiptId:undefined,
      originalReceipt:proved?row.originalReceipt??undefined:undefined,decidedAt:row.decidedAt??undefined,
      consumedAt:row.consumedAt??undefined,finishedAt:row.finishedAt??undefined,
      result:proved&&result?JSON.parse(result):undefined}
  })
}

/** 申请号、原写入、核验依据和时限必须同时匹配。传输请求号只用于重放检查，不能代替动作标识。 */
export function basis(row:Pick<Operation,'id'|'context'|'spec'|'originalId'|'createdAt'|'expiresAt'>) {
  return fingerprint([row.id,row.context,row.spec,row.originalId??null,row.createdAt,row.expiresAt])
}

/** 用户对同一意图的重试只能重读，不能创建新申请、重发决定或再次启动。不同意图共用通信号直接拒绝。 */
export function replay(db:DatabaseSync,command:Decision) {
  const prior=db.prepare('SELECT digest FROM auth_decisions WHERE requestId=?').get(command.requestId)
  if (!prior) return false
  if (prior.digest!==fingerprint(command)) throw Error('REQUEST_CONFLICT')
  return true
}

/** 与业务状态在同一短事务记录实际答复，拒绝保留用户原因，空原因使用中性说明，不能替用户臆测原因。 */
function record(db:DatabaseSync,cmd:Decision,id:string,at:string,reason='') {
  const choice=cmd.op==='propose'?'propose':cmd.allow?'allow':'deny'
  db.prepare('INSERT INTO auth_decisions VALUES(?,?,?,?,?,?)').run(cmd.requestId,fingerprint(cmd),id,choice,reason,at)
}

/** 只给当前运行步骤挂一份待批编号。原状态或操作发生变化时整个事务回滚，不覆盖另一个窗口的决定。 */
export function createRequest(db:DatabaseSync,row:Operation,command?:Extract<Decision,{op:'propose'}>) {
  const {context:c,id,createdAt,expiresAt,spec,originalId}=row
  db.prepare(`INSERT INTO auth_actions(id,scope,taskId,version,step,attemptId,context,spec,basis,originalId,
    createdAt,expiresAt,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'pending')`).run(id,c.scopeId,c.taskId,c.version,c.stepId,
      c.attemptId,JSON.stringify(c),JSON.stringify(spec),row.basis,originalId??null,createdAt,expiresAt)
  // 步骤仍持有原模拟回合。登记只是等待操作的标记，不另外领取名额或执行已排队的依赖项。
  const result=db.prepare(`UPDATE org_work SET approvalId=? WHERE scope=? AND id=? AND active=1
    AND state='running' AND expired=0 AND approvalId IS NULL`).run(id,c.scopeId,c.stepId)
  if (!result.changes) throw Error('REVISION_CONFLICT')
  if (command) record(db,command,id,createdAt)
}

/** 决定、失效或执行结束只解除原操作标记，不恢复被撤销或另行暂停的步骤，也不改写新申请。 */
function release(db:DatabaseSync,id:string) {
  db.prepare('UPDATE org_work SET approvalId=NULL WHERE approvalId=? AND scope=(SELECT scope FROM auth_actions WHERE id=?)').run(id,id)
}

/** 只在原申请尚有效时答复。批准仅记录意图，执行者必须随后重新核权并完成唯一领取。 */
export function answer(db:DatabaseSync,cmd:Extract<Decision,{op:'decide'}>,at:string) {
  const state=cmd.allow?'approved':'denied'
  const reason=cmd.allow?'':cmd.reason||'本人拒绝本次操作。'
  // 时间和待批条件与状态更新合在一条语句，另一窗口不能在校验之后抢答同一份请求。
  const reply=db.prepare(`UPDATE auth_actions SET state=?,reason=?,decidedAt=?,finishedAt=?
    WHERE id=? AND state='pending' AND createdAt<=? AND expiresAt>?`)
    .run(state,reason,at,cmd.allow?null:at,cmd.approvalId,at,at)
  if (!reply.changes) throw Error('REVISION_CONFLICT')
  // 拒绝已终结本次申请。批准则保留原步骤标记，直到唯一领取或失效才能撤下。
  record(db,cmd,cmd.approvalId,at,reason)
  if (!cmd.allow) release(db,cmd.approvalId)
}

/** 只有已授权且尚未消费的请求可领取。写事务在启动进程或打开写句柄之前结束，外部执行绝不在锁内等待。 */
export function consume(db:DatabaseSync,id:string,at:string) {
  const changed=db.prepare(`UPDATE auth_actions SET state='running',consumedAt=?
    WHERE id=? AND state='approved' AND consumedAt IS NULL AND decidedAt<=? AND expiresAt>?`).run(at,id,at,at)
  if (!changed.changes) throw Error('REVISION_CONFLICT')
  release(db,id)
}

/** 只有未执行的申请可以标记过期，无法核实实际结果的在途动作另行记为待核实。 */
export function expire(db:DatabaseSync,id:string,reason:string,at:string) {
  const changed=db.prepare(`UPDATE auth_actions SET state='expired',reason=?,finishedAt=?
    WHERE id=? AND state IN ('pending','approved')`).run(reason,at,id)
  if (changed.changes) release(db,id)
  return !!changed.changes
}

/** 只为当前领取登记一次结果。撤销回执直接指向正向写入回执，测试和撤销均不能覆盖原写入的结果。 */
export function finish(db:DatabaseSync,row:Operation,result:LocalResult) {
  const {id,originalId}=row
  const original=originalId?db.prepare('SELECT id FROM auth_results WHERE action=?').get(originalId):undefined
  if (originalId&&!original||result.stamp!==row.spec.stamp) throw Error('OUTCOME_UNKNOWN')
  // 另存效果和退出码，未核实的写入不得因新版方案或迟到的成功显示已验收。
  const changed=db.prepare(`UPDATE auth_actions SET state=?,finishedAt=?,reason=? WHERE id=? AND state='running'`)
    .run(result.status,result.finishedAt,result.status==='succeeded'?'':result.output,id)
  if (!changed.changes) throw Error('REVISION_CONFLICT')
  db.prepare('INSERT INTO auth_results VALUES(?,?,?,?,?)')
    .run(randomUUID(),id,original?.id??null,JSON.stringify(result),result.finishedAt)
}

/** 服务中断时不能推测命令是否已经运行。保留唯一领取事实，未知状态阻止另一轮自动申请。 */
export function uncertain(db:DatabaseSync,id:string,at:string) {
  db.prepare(`UPDATE auth_actions SET state='unknown',reason='执行结果待核实，禁止重复操作。',finishedAt=?
    WHERE id=? AND state='running'`).run(at,id)
}

/** 重启只处理本批专用库。未消费的旧许可作废，已领取但没有回执的动作待核实，不调用任何执行器。 */
export function recoverAuth(db:DatabaseSync) {
  const at=new Date().toISOString()
  const open=db.prepare("SELECT id,state FROM auth_actions WHERE state IN ('pending','approved','running')").all()
  for (const row of open) {
    if (row.state==='running') uncertain(db,String(row.id),at)
    else expire(db,String(row.id),'服务已重开，请重新核对操作。',at)
  }
}

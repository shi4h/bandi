import type {DatabaseSync} from 'node:sqlite'
import type {ReviewCommand,ReviewStage,ReviewTarget} from '../shared/review'
import {initializeAuth} from './authRecords'
import {fingerprint} from './queueRecords'
import type {ReviewTest} from './reviewChecks'
import type {ReviewReceipt} from './reviewSession'
import type {ReviewSnapshot} from './reviewSnapshot'

export type ReviewBinding={
  // 仅限本轮新建双仓任务的来源标识。不能从持久标记推断重开后的发送资格。
  origin?:'project',
  target:ReviewTarget,kind:'export'|'login',developer:string,reviewer:string,
  developerPost:string,reviewerPost:string,source:string,taskTitle:string,owner:string,reviewerName:string,
  legacy?:{test:ReviewTest,version:number,attemptId:string}
}
export type Evidence={
  id:string,version:number,stage:ReviewStage,createdAt:string,stamp:string,snapshot?:ReviewSnapshot,
  test?:ReviewTest,testStamp?:string,approval?:{write:string,command:string},session?:ReviewReceipt,
  attemptId?:string,testAttempt?:string,submittedAt?:string,decidedAt?:string,reason?:string,
  // 仅封存专用首版的本人退回请求，供二版反查原决定。窗口不接收旧核对号，不能用它恢复处理资格。
  returnProof?:{requestId:string,stamp:string},
  // 仅手动选择二版列对照时保存。补测和第一项核对分别保留原请求，不能从任一项推断另一项已获准。
  columns?:{front:string,agreement:string,frontVersion:string,serviceVersion:string,stamp:string,
    prepared:Seen,confirmed?:Seen,tested?:Seen},
  resolved:Partial<Record<'01'|'02',string>>,change?:string
}
type Seen={requestId:string,stamp:string}
export type ReviewDecision=Exclude<ReviewCommand,{op:'read'}>

// 仅保存受控差异、独立测试与本人决定。每次重新取证另建记录，同一任务历史不被新版本覆盖。
const schema=`
  CREATE TABLE review_tasks(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,planVersion INTEGER NOT NULL,
    developer TEXT NOT NULL,reviewer TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('export','login')),
    binding TEXT NOT NULL,stamp TEXT NOT NULL,PRIMARY KEY(scope,taskId,planVersion),CHECK(developer<>reviewer),
    FOREIGN KEY(scope,taskId,planVersion) REFERENCES lead_tasks(scope,taskId,version),
    FOREIGN KEY(scope,developer) REFERENCES org_work(scope,id),FOREIGN KEY(scope,reviewer) REFERENCES org_work(scope,id));
  CREATE TABLE review_versions(
    seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,scope TEXT NOT NULL,taskId TEXT NOT NULL,planVersion INTEGER NOT NULL,
    version INTEGER NOT NULL,stage TEXT NOT NULL,at TEXT NOT NULL,record TEXT NOT NULL,seal TEXT NOT NULL,
    testId TEXT UNIQUE,receiptId TEXT UNIQUE,attemptId TEXT UNIQUE REFERENCES queue_attempts(id),
    FOREIGN KEY(scope,taskId,planVersion) REFERENCES review_tasks(scope,taskId,planVersion));
  CREATE INDEX review_history ON review_versions(scope,taskId,planVersion,seq);
  CREATE UNIQUE INDEX review_open ON review_versions(scope,taskId,planVersion)
    WHERE stage NOT IN ('returned','stale');
  CREATE TABLE review_events(
    requestId TEXT PRIMARY KEY,digest TEXT NOT NULL,edition TEXT NOT NULL REFERENCES review_versions(id),
    op TEXT NOT NULL,item TEXT,at TEXT NOT NULL,prior TEXT NOT NULL,result TEXT NOT NULL);
  CREATE UNIQUE INDEX review_once ON review_events(edition,coalesce(item,''),op);
  CREATE UNIQUE INDEX review_decided ON review_events(edition) WHERE op IN ('accept','return');
`

/** 仅由本轮全新试验包初始化。沿用原授权、队列与组织表，旧包没有双仓关系，禁止补推或迁移。 */
export function initializeReview(db:DatabaseSync,personal:string) {
  initializeAuth(db,personal)
  db.exec(schema)
}

/** 执行方案只由独立包装载时登记，窗口不能把任意任务临时变成有交付权限的复核任务。 */
export function bindReview(db:DatabaseSync,source:ReviewBinding) {
  const {scopeId,taskId,version}=source.target
  db.prepare('INSERT INTO review_tasks VALUES(?,?,?,?,?,?,?,?)').run(scopeId,taskId,version,
    source.developer,source.reviewer,source.kind,JSON.stringify(source),fingerprint(source))
}

/** 只解封一条本机记录。绑定用自身印记，成果须连同原绑定核验。解析失败时不附带原始内容。 */
function readSealed<T extends ReviewBinding|Evidence>(raw:unknown,seal:unknown,source?:ReviewBinding):T {
  // 截断或空值曾在总览逐项核对时中断其他任务。绑定失效须撤下，已核权的成果缺证只标为待核实。
  const code=source?'OUTCOME_UNKNOWN':'SCOPE_DENIED'
  if (typeof raw!=='string') throw Error(code)
  try {
    const value:unknown=JSON.parse(raw)
    // 先排除可解析的空值、数组和标量，核对封存后仍由调用方检查任务、步骤和回执索引。
    if (value&&typeof value==='object'&&!Array.isArray(value)&&fingerprint(source?[source,value]:value)===seal)
      return value as T
  } catch (error) {
    // 仅归并格式错误和异常嵌套导致的序列化越界。数据库查询和其他内部错误不在这里降级。
    if (!(error instanceof SyntaxError||error instanceof RangeError)) throw error
  }
  throw Error(code)
}

/** 再次核对持久化的方案和实际步骤标识。拒绝串版和部分记录，不能仅凭相同标题恢复角色。 */
export function binding(db:DatabaseSync,key:ReviewTarget):ReviewBinding {
  const row=db.prepare('SELECT * FROM review_tasks WHERE scope=? AND taskId=? AND planVersion=?')
    .get(key.scopeId,key.taskId,key.version)
  if (!row) throw Error('SCOPE_DENIED')
  const source=readSealed<ReviewBinding>(row.binding,row.stamp)
  // 请求对象可能由不同调用端反序列化，按实际字段比较，不能把 JSON 键的次序误认为换版。
  const target=source.target
  if (!target||source.kind!==row.kind||source.developer!==row.developer||source.reviewer!==row.reviewer||
      target.scopeId!==key.scopeId||target.taskId!==key.taskId||target.version!==key.version) throw Error('SCOPE_DENIED')
  return source
}

/** 只取本版任务的独立记录。缺回执或记录与索引不符按未知处理，不允许窗口从残存状态得出通过。 */
export function editions(db:DatabaseSync,source:ReviewBinding):Evidence[] {
  const {scopeId,taskId,version}=source.target
  const rows=db.prepare('SELECT * FROM review_versions WHERE scope=? AND taskId=? AND planVersion=? ORDER BY seq')
    .all(scopeId,taskId,version)
  return rows.map(row=>{
    const data=readSealed<Evidence>(row.record,row.seal,source)
    // 授权回执、测试、独立会话、提交与验收决定共同绑定本任务，不能移用另一任务的封存记录。
    if (data.id!==row.id||data.version!==row.version||data.stage!==row.stage||
      (data.test?.attemptId??null)!==row.testId||(data.session?.receiptId??null)!==row.receiptId||
      (data.attemptId??null)!==row.attemptId) throw Error('OUTCOME_UNKNOWN')
    return data
  })
}

/** 送达回执丢失时同一请求仅重读。不同按钮、意见、窗口或结果依据不得共用请求号。 */
export function replayReview(db:DatabaseSync,cmd:ReviewDecision) {
  const row=db.prepare('SELECT digest FROM review_events WHERE requestId=?').get(cmd.requestId)
  if (row&&row.digest!==fingerprint(cmd)) throw Error('REQUEST_CONFLICT')
  return !!row
}

/** 先核对旧版摘要再更新，已退回、过期、验收的历史不再改写。新取证须先关闭旧记录，保证只有一版可答。 */
export function saveEdition(db:DatabaseSync,source:ReviewBinding,next:Evidence,prior?:Evidence) {
  const {scopeId,taskId,version}=source.target
  const record=JSON.stringify(next),seal=fingerprint([source,next])
  const fields=[next.stage,new Date().toISOString(),record,seal,next.test?.attemptId??null,
    next.session?.receiptId??null,next.attemptId??null]
  // 不以同名差异更新行。旧会话的操作只有匹配同一次取证和旧状态才会生效。
  if (prior) {
    const changed=db.prepare(`UPDATE review_versions SET stage=?,at=?,record=?,seal=?,testId=?,receiptId=?,attemptId=?
      WHERE id=? AND scope=? AND taskId=? AND planVersion=? AND version=? AND seal=?
      AND stage NOT IN ('accepted','returned','stale')`).run(...fields,next.id,scopeId,taskId,version,next.version,
        fingerprint([source,prior]))
    if (!changed.changes) throw Error('REVISION_CONFLICT')
    return
  }
  db.prepare(`INSERT INTO review_versions(id,scope,taskId,planVersion,version,stage,at,record,seal,testId,receiptId,attemptId)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(next.id,scopeId,taskId,version,next.version,...fields)
}

/** 本机执行尝试、当前成果与这一次明确操作在同一短事务中记录，核对单项不产生整版验收决定。 */
export function saveDecision(db:DatabaseSync,cmd:ReviewDecision,next:Evidence,prior?:Evidence) {
  db.prepare('INSERT INTO review_events VALUES(?,?,?,?,?,?,?,?)')
    .run(cmd.requestId,fingerprint(cmd),next.id,cmd.op,cmd.op==='resolve'?cmd.item:null,
      new Date().toISOString(),prior?fingerprint(prior):'',fingerprint(next))
}

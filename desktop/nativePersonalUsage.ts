import type {DatabaseSync} from 'node:sqlite'
import type {Job} from './delivery'
import type {textInput} from './readonly'
import type {HistoryItem} from './history'
import {nativePolicy} from './nativeMode'
import type {DocumentVersion} from './document'

export type UsageCallbacks={
  submitted:()=>void;started:()=>void;ended:(state:string)=>void;reportTokens:(count:number)=>void
}
export type PersonalUsage={
  acceptedAt:string;packetBytes:number;submittedMs:number|null;startedMs:number|null
  firstMs:number|null;endedMs:number|null;tokens:number|null;firstFromFinal:boolean
}
type UsageTable='native_personal_usage'|'native_document_usage'
type DocumentOrigin={scopeId:string;chatId:string;attemptId:string;confirmationId:string;claimId:string;sessionId:string;turnId:string}

/** 仅在新工作区初次建库事务中建立本地观测表。每条受理最多一项计量，不记录提示原文、记忆正文或客户密钥。 */
export function initializeNativeHistory(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  // 文档的主外键是任务尝试而非来源问答。分开建约束，避免重做、人工编辑或同文其他任务借用问答用量。
  const tables={native_personal_usage:'chat_history(attemptId)',native_document_usage:'task_runs(id)'}
  for(const [name,reference] of Object.entries(tables))db.exec(`CREATE TABLE ${name}(
    attempt_id TEXT PRIMARY KEY REFERENCES ${reference},accepted_at TEXT NOT NULL,
    packet_bytes INTEGER NOT NULL CHECK(packet_bytes>0),submitted_ms INTEGER,started_ms INTEGER,
    first_ms INTEGER,first_from_final INTEGER NOT NULL DEFAULT 0,ended_ms INTEGER,tokens INTEGER,
    CHECK(tokens IS NULL OR tokens>=0),CHECK(first_from_final IN (0,1)))`)
}

/** 从本轮受理开始计时，以单调时钟记录相对毫秒，避免系统时间调整污染响应时长。投递失败不补启动和结束时点。 */
export function trackPersonalUsage(db:DatabaseSync,job:Job,packet:ReturnType<typeof textInput>) {
  const began=performance.now(),acceptedAt=new Date().toISOString()
  try {
    // 字节仅指班底实际交给适配器的结构化问答包，不包含底层协议与客户端自行加载的提示，不参与 Token 估算。
    const result=db.prepare(`INSERT INTO native_personal_usage(attempt_id,accepted_at,packet_bytes)
      SELECT h.attemptId,?,? FROM visible_history h JOIN attempts a ON a.id=h.attemptId
      WHERE h.scope=? AND h.chat=? AND h.requestId=? AND h.attemptId=? AND a.state='running' AND a.calls=1
        AND h.profileRef='cli-'||h.engine AND h.policyRevision=?`)
      .run(acceptedAt,Buffer.byteLength(JSON.stringify(packet)),job.scopeId,job.chatId,job.requestId,job.attemptId,nativePolicy)
    if(!result.changes)return
  } catch {return}
  return watch(db,'native_personal_usage',job.attemptId,began)
}

/** 原生成文单独计量。只允许本人已经确认并由当前执行器领取的本轮文档，人工编辑、查看和重试保存都没有本轮凭据。 */
export function trackDocumentUsage(db:DatabaseSync,origin:DocumentOrigin,packet:unknown) {
  const began=performance.now()
  const {scopeId,chatId,confirmationId,claimId,attemptId,sessionId,turnId}=origin
  try {
    const row=db.prepare(`INSERT INTO native_document_usage(attempt_id,accepted_at,packet_bytes)
      SELECT r.id,?,? FROM task_runs r JOIN task_queue q ON q.id=r.queue JOIN task_steps s ON s.id=q.step
      JOIN task_plans p ON p.id=s.plan JOIN local_tasks t ON t.id=p.task JOIN task_receipts c ON c.task=t.id
      WHERE c.requestId=? AND t.scope=? AND t.chat=? AND r.id=? AND r.claimId=? AND r.sessionId=? AND r.turnId=?
        AND r.state='unknown' AND json_extract(t.target,'$.native')=1 AND json_extract(t.target,'$.purpose')='task-document'
        AND json_extract(t.target,'$.profileRef')='cli-Codex' AND json_extract(t.target,'$.policyRevision')=?`)
      .run(new Date().toISOString(),Buffer.byteLength(JSON.stringify(packet)),confirmationId,scopeId,chatId,
        attemptId,claimId,sessionId,turnId,nativePolicy)
    if(!row.changes)return
  } catch {return}
  return watch(db,'native_document_usage',attemptId,began)
}

/** 仅允许上面两个已重验的本机尝试入口创建观察器。table 为内部常量，所有页面字段仍须参数绑定。 */
function watch(db:DatabaseSync,table:UsageTable,attemptId:string,began:number) {
  let closed=false,invalid=false,tokens:number|undefined
  const marks=new Set<string>()
  /** 只采用同一轮第一次明确事件。观测异常不影响原问题和领取状态，重开时缺项保留未知。 */
  function mark(column:'submitted_ms'|'started_ms'|'first_ms'|'ended_ms',final=false) {
    if(closed||marks.has(column))return
    marks.add(column)
    // 原生客户端有时只回终稿。首段来自终稿的情况单独标识，不能宣称观测到了流式首字。
    const elapsed=Math.max(0,Math.round(performance.now()-began))
    const extra=final?', first_from_final=1':''
    try {db.prepare('UPDATE '+table+' SET '+column+'=?'+extra+' WHERE attempt_id=? AND '+column+' IS NULL')
      .run(elapsed,attemptId)}
    catch { /* 缺失观测不根据其他时刻补值，继续由原执行器核实结果。 */ }
  }
  /** Codex 临时线程回传累计总量，ACP 使用本轮终态总量。重复报告不相加，倒退或非法计量视为无法核实。 */
  function reportTokens(count:number) {
    if(closed||invalid||!marks.has('submitted_ms'))return
    if(!Number.isSafeInteger(count)||count<0||tokens!==undefined&&count<tokens)invalid=true
    if(!invalid)tokens=count
  }
  /** ACP 可能先回终态再报用量。等本次原传输完全收尾再写最后的总量，避免失联留下的阶段值被当成最终值。 */
  function close() {
    if(closed)return
    closed=true
    if(invalid||tokens===undefined||!marks.has('ended_ms'))return
    try {db.prepare('UPDATE '+table+' SET tokens=? WHERE attempt_id=? AND ended_ms IS NOT NULL')
      .run(tokens,attemptId)}
    catch { /* 写入失败保持未知，不补录、不重试原问题。 */ }
  }
  const callbacks:UsageCallbacks={submitted:()=>mark('submitted_ms'),started:()=>mark('started_ms'),
    ended:()=>mark('ended_ms'),reportTokens}
  return {callbacks,first:(final=false)=>mark('first_ms',final),close}
}

/** 真实零和未知分开显示。缺少终态不能把阶段性增量当作最后用量，计量不用于推算费用。 */
function summary(row:Record<string,unknown>,complete:boolean):PersonalUsage {
  const number=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null
  return {acceptedAt:String(row.accepted_at),packetBytes:Number(row.packet_bytes),
    submittedMs:number(row.submitted_ms),startedMs:number(row.started_ms),firstMs:number(row.first_ms),
    firstFromFinal:row.first_from_final===1,endedMs:number(row.ended_ms),
    tokens:complete&&row.ended_ms!==null?number(row.tokens):null}
}

/** 只回显调用方刚核权的成文版本。人工修改沿用父版的证据号，若只按 attemptId 查会重复显示父版消耗。 */
export function documentUsage(db:DatabaseSync,document:DocumentVersion) {
  if(document.author==='user'||!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='native_document_usage'").get())return
  const row=db.prepare(`SELECT u.* FROM native_document_usage u JOIN documents d ON d.attemptId=u.attempt_id
    WHERE d.deliveryId=? AND d.taskId=? AND d.version=? AND d.author<>'user' AND d.attemptId=? AND d.digest=?`)
    .get(document.deliveryId,document.taskId,document.version,document.attemptId,document.digest)
  if(row)return summary(row,true)
}

/** 只读本页已获权的实际尝试。不查其他会话、不回扫全部历史，也不把尚未结算的阶段性统计写成本题最终用量。 */
export function personalUsagePage(db:DatabaseSync,items:HistoryItem[]) {
  if(!items.length||!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='native_personal_usage'").get())return
  const byId=new Map(items.map(item=>[item.attemptId,item]))
  const rows=db.prepare(`SELECT attempt_id,accepted_at,packet_bytes,submitted_ms,started_ms,
      first_ms,first_from_final,ended_ms,tokens FROM native_personal_usage
      WHERE attempt_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...byId.keys()]))
  for(const row of rows) {
    const item=byId.get(String(row.attempt_id))
    if(!item)continue
    item.usage=summary(row,item.state!=='running')
  }
}

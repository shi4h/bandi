import {createHash} from 'node:crypto'
import {basename} from 'node:path'
import type {Action} from '../shared/local'
import type {Records} from './records'
import type {ExportTarget} from './exportFile'
import {recoveryFolder} from './exportReplace'
import {localDecision} from './dispatch'

export type ExportChoice=Extract<Action,{op:'task.exportConfirm'|'task.exportCancel'}>
export type ExportResult={
  exportId:string;version:number;name:string;at:number;size?:number;canReveal?:boolean
  recovery?:string;state:'unknown'|'succeeded'|'failed'|'changed'|'cancelled'
}
type Outcome={state:'failed'|'changed'}|{state:'succeeded';digest:string;size:number}

// 一次核对最多一次决定。确认与写入结果分开登记，重启时没有结果也不能推断为未写入。
export const exportSchema=`
  CREATE TABLE document_exports(
    exportId TEXT PRIMARY KEY,requestId TEXT UNIQUE NOT NULL,reviewId TEXT NOT NULL REFERENCES document_acceptances(reviewId),
    action TEXT NOT NULL CHECK(action IN ('task.exportConfirm','task.exportCancel')),
    name TEXT NOT NULL,targetRef TEXT NOT NULL,beforeDigest TEXT,beforeSize INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('unknown','succeeded','failed','changed','cancelled')),
    created INTEGER NOT NULL,finished INTEGER,afterDigest TEXT,afterSize INTEGER,
    CHECK((state='unknown')=(finished IS NULL)),
    CHECK((action='task.exportCancel')=(state='cancelled')),
    CHECK((state='succeeded')=(afterDigest IS NOT NULL AND afterSize IS NOT NULL)));
  CREATE INDEX export_history ON document_exports(reviewId);
  CREATE UNIQUE INDEX pending_export ON document_exports(reviewId) WHERE state='unknown';
  CREATE UNIQUE INDEX pending_target ON document_exports(targetRef) WHERE state='unknown';
  CREATE TRIGGER record_export_request BEFORE INSERT ON document_exports BEGIN
    SELECT RAISE(ABORT,'REQUEST_CONFLICT') WHERE EXISTS(SELECT 1 FROM accepted_requests WHERE id=NEW.requestId);
    INSERT INTO accepted_requests VALUES(NEW.requestId);
  END;
`

/** 在已核权的版本快照中，按验收号回看最近一次或指定一次结果。历史不携带目录，不能变成写入权。 */
export function exportResult(records:Records,reviewId:string,exportId?:string):ExportResult|undefined {
  const row=records.db.prepare(`SELECT e.exportId,a.version,e.name,e.state,e.afterSize,e.beforeDigest,coalesce(e.finished,e.created) at
    FROM document_exports e JOIN document_acceptances a ON a.reviewId=e.reviewId
    WHERE e.reviewId=? AND (? IS NULL OR e.exportId=?) ORDER BY e.rowid DESC LIMIT 1`)
    .get(reviewId,exportId??null,exportId??null)
  if (!row) return
  // 中断时可能在同目录留有受保护的原件。只返回核对号派生的相对位置，不能恢复写入权限。
  const recovery=row.state==='unknown'&&row.beforeDigest?recoveryFolder(String(row.exportId)):undefined
  // 只有核验成功的最终字节是已写大小。失败时不能把预期字节数当作实际结果。
  return {recovery,exportId:String(row.exportId),version:Number(row.version),name:String(row.name),at:Number(row.at),
    state:row.state as ExportResult['state'],size:row.afterSize===null?undefined:Number(row.afterSize)}
}

/** 同请求重送只回看原意图。新编号、改作取消或换用其他验收号都不能再次消费原核对号。 */
export function replayed(records:Records,choice:ExportChoice,reviewId:string) {
  const row=records.db.prepare(`SELECT e.exportId,e.reviewId,e.action FROM accepted_requests r
    LEFT JOIN document_exports e ON e.requestId=r.id WHERE r.id=?`).get(choice.requestId)
  if (!row) return false
  if (row.exportId!==choice.exportId || row.reviewId!==reviewId || row.action!==choice.op) throw Error('REQUEST_CONFLICT')
  return true
}

/** 目录仅在预览期间可见。按本机路径摘要识别另一任务指向的待核实目标，不存可复用的完整路径。 */
function targetReference(target:ExportTarget) {
  const path=process.platform==='win32'?target.path.toLowerCase():target.path
  return createHash('sha256').update(path,'utf8').digest('hex')
}

/** 核对号与当前决定同事务消耗。遇到上一笔未核实写入时禁止重放，也不能让取消掩盖该状态。 */
export function reserveExport(records:Records,choice:ExportChoice,reviewId:string,target:ExportTarget) {
  if (!records.db.isTransaction) throw Error('INVALID_REQUEST')
  const {db}=records
  const reference=targetReference(target)
  if (db.prepare(`SELECT 1 FROM document_exports WHERE state='unknown' AND (reviewId=? OR targetRef=?)`)
      .get(reviewId,reference)) throw Error('OUTCOME_UNKNOWN')
  // 原文件信息来自核对时被冻结的宿主快照。取消只保存用户决定，不读取或改变文件。
  const now=Date.now(),cancel=choice.op==='task.exportCancel'
  db.prepare(`INSERT INTO document_exports(exportId,requestId,reviewId,action,name,targetRef,beforeDigest,beforeSize,
    state,created,finished) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(choice.exportId,choice.requestId,reviewId,choice.op,basename(target.path),reference,target.digest??null,
      target.size,cancel?'cancelled':'unknown',now,cancel?now:null)
}

/** 文件操作完成后，单独结清本次预留。落库失败保留原待核实行，不能通过重新覆盖来补回执。 */
export function finishExport(records:Records,choice:ExportChoice,outcome:Outcome) {
  localDecision(records,true,()=>{
    const proof=outcome.state==='succeeded'?outcome:undefined
    const row=records.db.prepare(`UPDATE document_exports SET state=?,finished=?,afterDigest=?,afterSize=?
      WHERE exportId=? AND requestId=? AND state='unknown'`)
      .run(outcome.state,Date.now(),proof?.digest??null,proof?.size??null,choice.exportId,choice.requestId)
    if (!row.changes) throw Error('OUTCOME_UNKNOWN')
  })
}

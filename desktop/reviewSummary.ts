import type {DatabaseSync} from 'node:sqlite'
import type {ReviewTarget} from '../shared/review'
import type {TaskCard} from '../shared/leadTasks'
import {handoffBlock} from './projectDelivery'
import {isReviewStore} from './records'
import {authorizeReview} from './reviewAccess'
import {verifyColumns} from './reviewColumns'
import {verifyEvidence,verifyTest} from './reviewEvidence'
import {reviewBlock} from './reviewQueue'
import {binding,editions,type ReviewBinding} from './reviewRecords'

/** 仅在核权后核实决定所需的两类回执。缺证改列待核实，不能让待验收或近期已验收通知持续指向无效记录。 */
function state(db:DatabaseSync,source:ReviewBinding) {
  try {
    const current=editions(db,source).at(-1)
    if (!current) return 'unknown'
    // 缺少开发收尾记录时，界面和实际操作必须一起阻止交接。撤回或暂停另给出恢复前的解释。
    if (current.stage==='testing') verifyColumns(db,source,current)
    if (current.stage==='ready') verifyTest(db,source,current)
    if (['reviewed','submitted','accepted'].includes(current.stage)) verifyEvidence(db,source,current)
    // 专用通道关闭不会改变原测试状态。与交付弹窗共用实时查询，不再把无发送资格的二版列成可办。
    return reviewBlock(db,source,current)||handoffBlock(db,source,current)?'blocked':current.stage
  } catch (error) {
    if (error instanceof Error&&['OUTCOME_UNKNOWN','REVISION_CONFLICT'].includes(error.message)) return 'unknown'
    throw error
  }
}

/** 仅给原卡及总览一条受限状态。不能从项目摘要打开复核正文或根据已完成步骤推断用户验收。 */
export function reviewSummary(db:DatabaseSync,target:ReviewTarget):TaskCard['review'] {
  if (!isReviewStore(db)) return
  const row=db.prepare(`SELECT id,version,stage,at FROM review_versions
    WHERE scope=? AND taskId=? AND planVersion=? ORDER BY seq DESC LIMIT 1`)
    .get(target.scopeId,target.taskId,target.version)
  if (!row) return
  try {
    // 已解绑、撤权、改版都不将原项目的交付入口泄露给旧卡。状态仅作定位，决定时另验完整证据。
    const source=binding(db,target)
    authorizeReview(db,source)
    return {id:String(row.id),version:Number(row.version),stage:state(db,source),at:String(row.at),stepId:source.reviewer}
  } catch (error) {
    if (error instanceof Error&&['SCOPE_DENIED','SOURCE_CHANGED','REVISION_CONFLICT','OUTCOME_UNKNOWN'].includes(error.message)) return
    throw error
  }
}

/** 首版尚未产生时也要从正确的复核步骤进入。失权或历史缺证时不把原入口伪装成新任务。 */
export function initialReviewStep(db:DatabaseSync,target:ReviewTarget):string|undefined {
  const row=db.prepare(`SELECT reviewer FROM review_tasks t WHERE scope=? AND taskId=? AND planVersion=?
    AND NOT EXISTS(SELECT 1 FROM review_versions v WHERE v.scope=t.scope AND v.taskId=t.taskId)`)
    .get(target.scopeId,target.taskId,target.version)
  if (!row) return
  try {
    authorizeReview(db,binding(db,target))
    return String(row.reviewer)
  } catch {return}
}

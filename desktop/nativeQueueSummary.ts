import type {DatabaseSync} from 'node:sqlite'
import type {InboxKind} from '../shared/inbox'
import {latestDelivery} from './nativeDeliveryRecords'
import {nativeDeliveryStatus} from './nativeDeliverySource'
import {isNativeWorkStore} from './records'

type Summary={kind:InboxKind,status:string,reason:string,at?:string,edition?:string,seal?:string}

/** 仅归并整项已结束的本机回合，队列和主会话共用。完成、准备提交、已提交和本人验收是四种不同事实。 */
export function nativeQueueSummary(db:DatabaseSync,scope:string,taskId:string,version:number):Summary|undefined {
  if(!isNativeWorkStore(db))return
  const status=nativeDeliveryStatus(db,scope,taskId,version)
  // 证据失效时仍指向本次原任务，禁止沿用旧的已提交、已通过状态或推测另一份交付。
  if(status==='stale')return {kind:'unknown',status:'待核实',reason:'交付依据待核实，请回原任务查看。'}
  if(status){
    const saved=latestDelivery(db,scope,taskId)
    if(!saved||saved.edition.target.version!==version)throw Error('REVISION_CONFLICT')
    const {view}=saved.edition,proof={edition:view.id,seal:saved.seal}
    // 本人决定与实际提交各有独立的时间依据。授权下游变化时重新签发印记，不沿用前一份材料的提醒。
    if(status==='accepted')return {...proof,kind:'recent',at:view.decidedAt,status:'已验收',reason:'本人已验收这一版成果。'}
    if(status==='returned')return {...proof,kind:'returned',at:view.decidedAt,status:'已退回',reason:'本人已退回，请在原任务处理本版意见。'}
    if(view.stage==='pending')return {...proof,kind:'accept',at:view.submittedAt,status:'待验收',
      reason:'已提交本版成果，请核对依据后决定是否验收。'}
    // 申请核对材料不等于申请验收。存在待处理的退回意见时先逐条核对，不泄露意见正文或原目录。
    const remaining=view.issues.some(row=>!row.resolvedAt)
    return {...proof,kind:'submit',status:'待提交',reason:remaining?
      '请逐条核对退回意见，处理后再决定是否提交。':'请核对本版材料，确认后再提交验收。'}
  }
  // 只读回报仍须由本人决定是否整理本版成果。结束不计近期交付，页面打开后才核查实际内容能否提交。
  return {kind:'collect',status:'待核对回报',reason:'本版回合已结束，请核对各步回报并整理本版成果。'}
}

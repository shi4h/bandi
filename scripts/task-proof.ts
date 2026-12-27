import {isDeepStrictEqual} from 'node:util'
import type {Simulator} from '../desktop/step'

type Packet=Parameters<Simulator>[0]
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
// 仅与 codex_task.py 的固定虚构资料对照。不可将当前请求中的任意正文当作期望值。
const parts=['计划 6 月 18 日上线，周三再核对准备情况。','建议改到 6 月 20 日，等产品负责人确认。',
  'A6  上线准备清单已完成首轮核对，最终日期待确认。']
const task={goal:'整理上线计划',criteria:'保留日期出处',message:'【模拟】两份日期不一致，最终日期待确认。',
  excerpts:parts.map((text,index)=>({number:index+1,text}))}
const result=[...parts.map((text,index)=>text+' ['+(index+1)+']'),'待核实：最终日期尚未确定。'].join('\n')

/** 每组只允许一轮本机收件。两组分别创建独立对象，避免更改一个结果时影响另一组或下一次核对。 */
function expectedCase() {
  return {localRequests:1,selected:3,toolsDropped:5,threadChecked:true,presetExcluded:true,nativeMemoryRows:[0,0,1]}
}

/** 仅接受本轮固定任务环回的脱敏字段。旧报告缺乏独立线程与回合证据，问答和记忆的配置同样不可借用。 */
function expectedEvidence() {
  return {ok:true,externalRequests:0,agentId:'Codex',clientVersion:'0.180.0',
    binary:'1ced3037c27ab68bd7e53e7ef5801293fea743ec7474b6318d2788c8d0bbf9a2',
    profileRef:'CDX-task-loopback-01',policyRevision:'P1-CDX-TASK-LOCAL-01',nativeMemory:false,
    distinctRoots:true,distinctCacheKeys:true,distinctThreads:true,distinctTurns:true,originalQuestionExcluded:true,
    cases:{chat:expectedCase(),task:expectedCase()}}
}

/** 核对调度器的原领取包 packet 与本轮子进程的完整返回值 raw。仅 evidence 可以落盘，receipt 只回给调度器。 */
export function verifyTaskProof(packet:Packet,raw:unknown) {
  if (!packet||typeof packet!=='object') throw Error('OUTCOME_UNKNOWN')
  const {sessionId,turnId,attemptId}=packet
  const ids=[sessionId,turnId,attemptId]
  // 领取标识由本地调度器独立生成。即使回执同样缺失、复用或调换标识，仍须保留待核实。
  if (!ids.every(id=>typeof id==='string'&&uuid.test(id))||new Set(ids).size!==3) throw Error('OUTCOME_UNKNOWN')
  const owner={sessionId,turnId,attemptId}
  if (!isDeepStrictEqual(packet,{...owner,...task})) throw Error('OUTCOME_UNKNOWN')
  // 先整包逐字段核对，再从本地常量返回独立副本。禁止先保存原始报告，避免错误或多余字段带出私密值。
  const receipt={...owner,state:'submitted' as const,result}
  const checked={evidence:expectedEvidence(),receipt}
  if (!isDeepStrictEqual(raw,checked)) throw Error('OUTCOME_UNKNOWN')
  return checked
}

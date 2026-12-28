import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {reviewCommand,type ReviewTarget} from '../shared/review'
import {controlledDelivery,verifyDeliveryReturn} from './projectDelivery'
import {fingerprint} from './queueRecords'
import {stepSources} from './queueSource'
import {isIsolatedProject} from './queueState'
import {isReviewStore} from './records'
import {authorizeReview,snapshotInput,type ReviewHost} from './reviewAccess'
import {handoff,verifyTest} from './reviewEvidence'
import {reviewPage} from './reviewProjection'
import {reviewBlock,verifyReviewHold,type ReviewHold} from './reviewQueue'
import {binding,editions,type Evidence,type ReviewBinding,type ReviewDecision} from './reviewRecords'
import type {ReviewInput} from './reviewSession'
import {reviewRoute,trialEngines} from './providers/project'
import {verifySnapshot} from './reviewSnapshot'

type Seen={requestId:string,stamp:string,target:ReviewTarget}
type Packet={attemptId:string,input:ReviewInput}
type Authorization={seen:ReviewDecision,grant:ProjectReviewGrant}
type Opinion={status:'candidate',columns:boolean,empty:boolean}|{status:'authentication_required'|'denied'|'unknown'}

// 只有宿主能提供按次授权。资格回调须重查同配置、项目、任职与两款引擎的 E01–E06，不能传入问答准入或模拟计量。
// 按次决定固定实例及选择代次。进入 ACP 前还须经 project_agy 的独立输入投影。
export type ProjectReviewGrant={
  requestId:string,stamp:string,eligible:()=>boolean,
  route:NonNullable<ReturnType<typeof reviewRoute>>
}
export type ProjectReviewHost=ReviewHost&{
  owner:(scopeId:string)=>string,authorization?:(requestId:string)=>ProjectReviewGrant|undefined
}
const consumed=new WeakSet<ProjectReviewGrant>()
const opinion=z.union([
  z.strictObject({attemptId:z.uuid(),status:z.literal('candidate'),columns:z.boolean(),empty:z.boolean()}),
  z.strictObject({attemptId:z.uuid(),status:z.enum(['authentication_required','denied','unknown'])})
])

/** 固定二版只接收原检查器的两项通过观察。复用已有回执，不重跑检查或创建模拟复核会话来试探结果。 */
const observations=z.strictObject({
  attemptId:z.uuid(),startedAt:z.iso.datetime(),finishedAt:z.iso.datetime(),source:z.literal('memory'),
  checks:z.tuple([
    z.strictObject({name:z.literal('columns'),passed:z.literal(true),observed:z.literal('字段顺序正确')}),
    z.strictObject({name:z.literal('empty'),passed:z.literal(true),observed:z.literal('房间列保留空值，电话仍在第三列')})
  ])
})

/** 从单步选择和最近队列来源核实分工。独立实测只接受初次等待或本次预留，不借用模拟审者完成记录。 */
function roles(host:ReviewHost,source:ReviewBinding,testAttempt:string,hold?:ReviewHold) {
  const {scopeId,taskId}=source.target,{db}=host
  const [developer,reviewer]=stepSources(db,scopeId,taskId)
  if (developer.engine!==trialEngines.proposal||reviewer.engine!==trialEngines.review) throw Error('SCOPE_DENIED')
  // 复用原来源的完整结构校对工作号、任职、实际选择及输入，不从正文、人员姓名或联系人默认值补推。
  const latest=db.prepare('SELECT source,body,attemptId,state,workState FROM queue_live WHERE scope=? AND taskId=? AND step=? ORDER BY ordinal DESC LIMIT 1')
  for (const planned of [developer,reviewer]) {
    const item=latest.get(scopeId,taskId,planned.step)
    if (!item||item.body!==planned.input||!isDeepStrictEqual(JSON.parse(String(item.source)),planned)) throw Error('SCOPE_DENIED')
    // 真实首版由本人要求补测，复核人此前没有执行。若强制校验结束状态，只有补造一次模拟复核才能通过。
    if (planned===reviewer&&isIsolatedProject(db)) {
      if (hold) verifyReviewHold(db,source,hold)
      else if (item.state!=='queued'||item.workState!=='waiting'||item.attemptId) throw Error('SCOPE_DENIED')
    } else if (item.state!=='done'||item.workState!=='done'||planned===developer&&item.attemptId!==testAttempt)
        throw Error('SCOPE_DENIED')
  }
}

/** 按二版补测事件查验原开发尝试。传入预留时仅豁免本次占位，不豁免来源、测试或任职检查。 */
function tested(host:ReviewHost,source:ReviewBinding,row:Evidence,hold?:ReviewHold) {
  if (row.version!==2||row.snapshot?.version!==2||row.stage!=='ready'||!row.testAttempt||
      row.approval||row.session||row.attemptId) throw Error('REVISION_CONFLICT')
  // 只查终态曾放过被替换的补测事件。仅在尚未交接的 ready 阶段比对完整结果，此后正常签收会变更内容。
  const event=host.db.prepare("SELECT result FROM review_events WHERE edition=? AND op='test'").get(row.id)
  if (event?.result!==fingerprint(row)) throw Error('REVISION_CONFLICT')
  roles(host,source,row.testAttempt,hold)
  verifyTest(host.db,source,row)
  // 核实时间顺序和二版原件。首版即便通过，印记和用例也不能替代本次取证。
  const test=observations.parse(row.test)
  if (Date.parse(test.startedAt)>Date.parse(test.finishedAt)||Date.parse(test.finishedAt)>Date.now()||
      row.stamp!==fingerprint([source.target,source.source,row.id,2,row.snapshot.stamp])) throw Error('REVISION_CONFLICT')
  return row.snapshot
}

/** 从原任务重建收件和版本记录。事务外核磁盘，决定事务内重核原始登记，不在写锁内读文件或联系客户端。 */
export function reviewMaterial(host:ProjectReviewHost,seen:Seen,hold?:ReviewHold) {
  const {db}=host
  if (!isReviewStore(db)||!isIsolatedProject(db)&&(db.isTransaction||hold)) throw Error('SCOPE_DENIED')
  const owner=host.owner(seen.target.scopeId),source=binding(db,seen.target)
  if (source.kind!=='export') throw Error('SCOPE_DENIED')
  // 数据库内先核实两名不同 Bot 的在任资格、前置关系与唯一可交接版，拒绝在失权状态下读取检出。
  authorizeReview(db,source)
  const rows=editions(db,source),row=rows.at(-1)
  if (!row) throw Error('REVISION_CONFLICT')
  if (controlledDelivery(db,source)) verifyDeliveryReturn(db,source,rows)
  const snapshot=tested(host,source,row,hold)
  // 在途复核已在 roles 核实本次唯一占位。若再按新领取计算额度，它会被自己占用的最后一个名额挡住。
  const desk=reviewPage(source,rows,owner,'',hold?'':reviewBlock(db,source,row))
  if (desk.stamp!==seen.stamp||!desk.available.includes('handoff')) throw Error('REVISION_CONFLICT')
  if (!db.isTransaction) {
    authorizeReview(db,source,true)
    verifySnapshot(snapshotInput(host,source,()=>authorizeReview(db,source)),snapshot)
  }
  return {source,row,input:handoff(source,row)}
}

/** 只认宿主仍持有的同一份显式许可。失效、替换或宿主异常都不能以原有请求继续。 */
function eligible(host:ProjectReviewHost,seen:Seen,grant:ProjectReviewGrant) {
  return grant.requestId===seen.requestId&&grant.stamp===seen.stamp&&isDeepStrictEqual(grant.route.target,seen.target)&&
    host.authorization?.(seen.requestId)===grant&&grant.eligible()===true&&grant.route.belongsTo(host.db)&&grant.route.current()
}

/** 在读取目录或占用额度前核准同一份明确许可。仅接受原交接请求，不能拿其他命令或旧决定改作外发。 */
export function reviewAuthorization(host:ProjectReviewHost,raw:unknown):Authorization {
  const seen=reviewCommand.parse(raw)
  if (seen.op!=='handoff'||host.db.isTransaction) throw Error('SCOPE_DENIED')
  const grant=host.authorization?.(seen.requestId)
  if (!grant||consumed.has(grant)||!eligible(host,seen,grant)||!grant.route.ready()) throw Error('SCOPE_DENIED')
  return {seen,grant}
}

/** 仅向本机适配器交出收件副本。按同一预留和授权反复核验，回包另由候选或真实交接路径分别严格解析。 */
export async function sendReview(host:ProjectReviewHost,auth:Authorization,packet:Packet,hold?:ReviewHold):Promise<unknown> {
  const {seen,grant}=auth,{attemptId}=packet
  let live=true
  /** 供本地适配器在发送和收件时核实同一次尝试，资格一旦失效不能靠后来重新任职恢复。 */
  function current(candidate:unknown) {
    if (!live) return false
    try {
      live=isDeepStrictEqual(packet,candidate)&&eligible(host,seen,grant)&&
        isDeepStrictEqual(reviewMaterial(host,seen,hold).input,packet.input)
    } catch {live=false}
    return live
  }
  try {
    // 真正发送前再次检查预留号，隔离库不能借只读候选入口省掉真实预留或重复领取。
    if (isIsolatedProject(host.db)!==!!hold||hold&&hold.ticket.id!==attemptId||consumed.has(grant))
      return {attemptId,status:'denied'}
    const sent=structuredClone(packet)
    consumed.add(grant)
    if (!current(sent)) return {attemptId,status:'denied'}
    // 占用与撤销按原实例归属，另一账号即使返回相同尝试号也不能接替。
    const raw=await grant.route.run(()=>grant.route.port(sent,current))
    // 仅复查原对象曾漏过对端改写收件后回填原尝试号的情况。用实际交出的副本比对原件，发现串换即作废。
    return current(sent)?raw:{attemptId,status:'denied'}
  } catch {return {attemptId,status:'unknown'}}
  finally {live=false}
}

/** 只读候选入口不接收真实交付库。普通演练即使收到合法候选也绝不推进原交付状态。 */
export async function projectReview(host:ProjectReviewHost,raw:unknown):Promise<Opinion> {
  try {
    if (isIsolatedProject(host.db)) return {status:'denied'}
    const auth=reviewAuthorization(host,raw)
    const packet={attemptId:randomUUID(),input:reviewMaterial(host,auth.seen).input}
    const parsed=opinion.safeParse(await sendReview(host,auth,packet))
    if (!parsed.success||parsed.data.attemptId!==packet.attemptId) return {status:'unknown'}
    // 排除本机编号，只允许两项候选意见，任何附加的通过、批准、签收或会话信息都会使整个回包失效。
    const result=parsed.data
    if (result.status!=='candidate') return {status:result.status}
    return {status:'candidate',columns:result.columns,empty:result.empty}
  } catch {return {status:'denied'}}
}

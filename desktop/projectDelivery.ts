import type {DatabaseSync} from 'node:sqlite'
import {projectReturn,reviewCommand} from '../shared/review'
import type {AuthKey} from './authContext'
import {trialEngines} from './providers/policy'
import {fingerprint,items} from './queueRecords'
import {isIsolatedProject} from './queueState'
import {isReviewStore} from './records'
import {reviewSource} from './reviewAccess'
import {verifyTest} from './reviewEvidence'
import type {Evidence,ReviewBinding,ReviewDecision} from './reviewRecords'

// 仅持有专用控制器的当前可用性查询，不缓存可用标记，不保存通道凭据，也不把状态写进试验库。
type Probe=(target:ReviewBinding['target'])=>boolean
const probes=new WeakMap<DatabaseSync,Probe>()
type Manual={available:Probe,until:number,provide:()=>Promise<void>}
const manuals=new WeakMap<DatabaseSync,Manual>()

/** 仅本批专用双仓连接可登记手动交付。提供固定用例的能力留在外层夹具，数据库和窗口都不持有写入函数。 */
export function observeManualDelivery(db:DatabaseSync,manual:Manual) {
  if(!probes.has(db)||manuals.has(db)||!isReviewStore(db)||!isIsolatedProject(db))throw Error('SCOPE_DENIED')
  manuals.set(db,manual)
}

/** 用原窗口的当前期限提示本人。通道关闭或换任时仍保留手动用途，不能降级成普通自动补样。 */
export function manualDelivery(db:DatabaseSync,source:ReviewBinding) {
  if(source.origin==='project')return manuals.get(db)
}

/** 由本次新建的双仓服务登记唯一查询入口。重开后的同名库不继承旧连接，也不能替换已经消费的通道。 */
export function observeProjectHandoff(db:DatabaseSync,available:Probe) {
  if (!isReviewStore(db)||!isIsolatedProject(db)||probes.has(db)) throw Error('SCOPE_DENIED')
  probes.set(db,available)
}

/** 只供原页与摘要判断能否发起交接。真实领取仍独立查验原窗口、一次性许可和本版输入。 */
export function handoffBlock(db:DatabaseSync,source:ReviewBinding,row?:Evidence,secondary=false) {
  if (source.origin!=='project'||row?.version!==2||row.stage!=='ready') return ''
  // 先前仅按等待步骤和额度开放按钮，断管或重开后会反复提供必然失败的动作。保留已取得的测试与历史。
  if (probes.get(db)?.(source.target)!==true) return '本次独立复核通道已关闭。原测试记录仍可查看，继续交接需新建隔离试验。'
  return secondary?'请在原项目主窗口发起本次独立复核。':''
}

/** 只为已登记双仓包解析本次开发及独立复核归属。普通提议不绑定，不能用登录、旧演练或另一任务替换。 */
export function deliverySource(db:DatabaseSync,key:AuthKey):ReviewBinding|undefined {
  if (!isReviewStore(db)) return
  if (!isIsolatedProject(db)) throw Error('SCOPE_DENIED')
  const {scopeId,taskId,version}=key
  const source=reviewSource(db,{scopeId,taskId,version},true)
  // 两个实际工作必须与当前分工逐项相符，不能用任职默认值代替独立步骤的本次引擎选择。
  const group=items(db,scopeId).filter(item=>item.taskId===taskId)
  const developer=group.find(item=>item.step===source.developer)
  const reviewer=group.find(item=>item.step===source.reviewer)
  if (group.length!==2||source.developer!==key.stepId||developer?.source.engine!==trialEngines.proposal||
      reviewer?.source.engine!==trialEngines.review||reviewer.state!=='queued'||reviewer.attemptId||
      fingerprint([developer.source,reviewer.source])!==source.source) throw Error('SCOPE_DENIED')
  return {...source,kind:'export',origin:'project'}
}

/** 专用连接与封存来源必须成对出现。标记仅用于拒绝串包，重开后不能凭历史记录自行恢复外部执行资格。 */
export function controlledDelivery(db:DatabaseSync,source:ReviewBinding) {
  const project=source.origin==='project'
  if (project!==isIsolatedProject(db)||project&&(!isReviewStore(db)||source.kind!=='export'||
      source.target.version!==1)) throw Error('SCOPE_DENIED')
  return project
}

/** 专用演示只授权本次首版和二版。原件失效或二版再退回后不能借原演练的重测链路保留已关闭的资格。 */
export function deliveryBlock(source:ReviewBinding,row?:Evidence) {
  if (source.origin!=='project'||!row) return ''
  if (row.stage==='stale') return '原件或基线已变化。旧回执只对应原版，继续核对需新建隔离试验。'
  if (row.version>=2&&row.stage==='returned') return '本次二版已退回。原复核回合已结束，继续修改需新建隔离试验。'
  return ''
}

/** 首版必须源自原提议和两次独立操作。没有首版复核、提交或签收，准备事件须恰好绑定开发结算后的原版。 */
function prepared(db:DatabaseSync,source:ReviewBinding,first:Evidence) {
  if (first.version!==1||first.stage!=='ready'||first.snapshot?.version!==1||!first.approval||
      first.test?.source!=='approved'||first.testAttempt||first.session||first.attemptId||first.submittedAt||
      first.decidedAt||first.reason||first.returnProof||Object.keys(first.resolved).length) throw Error('OUTCOME_UNKNOWN')
  // 不信任首版展示的通过标签。逐笔核对原写入、命令、队列终态、计量与同一版准备事件。
  verifyTest(db,source,first)
  const event=db.prepare("SELECT result FROM review_events WHERE edition=? AND op='prepare' AND prior=''").get(first.id)
  if (event?.result!==fingerprint(first)) throw Error('OUTCOME_UNKNOWN')
}

/** 仅允许本人在核对过的专用首版上明确提出两条固定意见。调用者在同一事务保存决定，不生成交接或提交记录。 */
export function returnForSupplement(db:DatabaseSync,source:ReviewBinding,row:Evidence,cmd:ReviewDecision):Evidence {
  if (!controlledDelivery(db,source)||cmd.op!=='return'||cmd.reason!==projectReturn)
    throw Error('REVISION_CONFLICT')
  prepared(db,source,row)
  // 只记本机核对依据。后续能重建原决定摘要，但原核对号不再是可用的动作授权。
  const returnProof={requestId:cmd.requestId,stamp:cmd.stamp}
  return {...row,stage:'returned',reason:cmd.reason,decidedAt:new Date().toISOString(),returnProof}
}

/** 核对本人退回的原始请求与事件。只查结果时更换请求号或损坏摘要也能通过，须重建同一份严格命令再比对。 */
function verifyDecision(db:DatabaseSync,source:ReviewBinding,first:Evidence,prior:Evidence) {
  const command=reviewCommand.safeParse({...first.returnProof,op:'return',target:source.target,reason:first.reason})
  if (!command.success) throw Error('OUTCOME_UNKNOWN')
  // 首版准备和本人退回之间不应存在模拟复核或提交。其他任务或另一版的决定也不能补齐本次请求。
  const events=db.prepare("SELECT * FROM review_events WHERE edition=? AND op<>'prepare'").all(first.id)
  const [event]=events
  if (events.length!==1||event.op!=='return'||event.item!==null||event.requestId!==command.data.requestId||
      event.digest!==fingerprint(command.data)||event.prior!==fingerprint(prior)||
      event.result!==fingerprint(first)) throw Error('OUTCOME_UNKNOWN')
}

/** 从封存历史核对本人退回及首版开发。准备二版、补测、独立交接和签收都不能仅凭退回标签继续。 */
export function verifyDeliveryReturn(db:DatabaseSync,source:ReviewBinding,rows:Evidence[]) {
  if (!controlledDelivery(db,source)) throw Error('SCOPE_DENIED')
  const first=rows[0]
  if (first?.stage!=='returned'||first.reason!==projectReturn||!first.decidedAt) throw Error('OUTCOME_UNKNOWN')
  // 去掉退回意见、时间、请求依据并还原阶段后，首版必须精确对应原准备事件。
  const {reason,decidedAt,returnProof,...base}=first
  const prior:Evidence={...base,stage:'ready'}
  prepared(db,source,prior)
  verifyDecision(db,source,first,prior)
}

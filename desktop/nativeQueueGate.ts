import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {NativeQueueCommand,NativeQueuePreview,NativeQueueReview} from '../shared/queue'
import {NativeQueueIssue,type NativeConfirm,type NativePreview} from './nativeQueueBridge'
import {nativeDeliveryStatus} from './nativeDeliverySource'
import {addBudget,meterView,setCapacity} from './queueMeter'
import {fingerprint,itemOf,logEvent,move,type Item} from './queueRecords'
import {checkSource} from './queueSource'
import {arm,frozen,needsParent} from './queueState'
import {checkedRow} from './queueView'

export type QueueBinding={bind:(item:Item)=>string,preview:(item:Item)=>NativeQueuePreview}
export type NativePermit={
  itemId:string,token:string,scopeId?:string,ticket:string,expiresAt:number,limit:number,
  identity:string,binding:string,input:string,initialCapacity:boolean,initialBudget:boolean
}
const lifetime=5*60_000

/** 只允许当前作用域的真实任务步骤。排队行与输入快照的归属必须完全一致，不能按标题或相同正文串单。 */
export function assertTarget(db:DatabaseSync,item:Item) {
  const {source,scope,taskId,step}=item
  if(!taskId||!step||source.scope!==scope||source.taskId!==taskId||source.step!==step||source.questionReceipt||
    item.approvalId||frozen(item)||item.workState==='withdrawn'||needsParent(db,item))throw Error('SCOPE_DENIED')
  // 追问仅允许同一原步骤和会话。不能借同文或遗失标记把后续消息升级成可写入的初始工作。
  const first=db.prepare('SELECT id,lane FROM queue_items WHERE scope=? AND taskId=? AND step=? ORDER BY ordinal LIMIT 1')
    .get(scope,taskId,step)
  if(!first||first.lane!==item.lane||!!source.follow!==(first.id!==item.id)||!source.follow&&item.body!==source.input)
    throw Error('SCOPE_DENIED')
  // 成果已验收或已退回时，不允许从旧工作卡另起一次调用。退回后由用户重新确认新版分工。
  const current=db.prepare('SELECT max(version) AS version FROM plan_versions WHERE scope=? AND taskId=?').get(scope,taskId)
  const state=nativeDeliveryStatus(db,scope,taskId,Number(current?.version))
  if(state==='accepted'||state==='returned'||state==='stale')throw Error('REVISION_CONFLICT')
}

/** 只核对选中队列行的原修订。名额和额度来自服务本地，不把窗口传入的数字解释为已有资格。 */
function target(db:DatabaseSync,command:NativeQueueCommand) {
  const item=itemOf(db,command.itemId,command.scopeId)
  assertTarget(db,item)
  checkSource(db,item.source,false)
  if(checkedRow(db,item,command.token).native!=='preview'||item.armed||item.state!=='queued')
    throw Error('REVISION_CONFLICT')
  const {capacity,limit,used,held}=meterView(db,item.scope,item.taskId)
  // 只有首次可同时明确设置次数。已经耗尽后要求另行追加，以免把重试当成自动续费。
  if(limit>0&&used+held>=limit)throw new NativeQueueIssue('本任务额度已用完或已预留。请先核对占用，按需追加额度。')
  return {item,initialCapacity:capacity===0,initialBudget:limit===0}
}

/** 只对同一条目的有效期检查两套时钟。系统校时、休眠唤醒以及等待并发都不能延长原核对期限。 */
export function currentPermit(permit:NativePermit) {
  return Date.now()<permit.expiresAt&&performance.now()<permit.limit
}

/** 受理、领取和启动阶段会改变条目修订。跨阶段只允许调度状态变化，不得更换原输入、执行会话或任务。 */
function identity(item:Item) {
  return fingerprint([item.id,item.scope,item.taskId,item.step,item.lane,item.body,item.source])
}

/** 组织或设置变化时只读重核已排队的任职、规则和配置。原件的昂贵比对等到正式领取再做。 */
export function retainedPermit(db:DatabaseSync,host:QueueBinding,permit:NativePermit,armed:boolean) {
  try{
    const item=itemOf(db,permit.itemId,permit.scopeId)
    if(item.state!=='queued'||!!item.armed!==armed||!currentPermit(permit)||identity(item)!==permit.identity)return false
    // 等待期间取消选取、失去权限或变更模型后，旧票不得在恢复同名设置时再次生效。
    assertTarget(db,item)
    checkSource(db,item.source,false)
    return host.bind(item)===permit.binding
  }catch{return false}
}

/** 实际交给引擎的文字和权限必须与页面所见一致。若未确认对应客户端，不能代选其他角色或程序。 */
function prepare(binding:QueueBinding,item:Item) {
  const selection=binding.bind(item)
  if(!selection)throw new NativeQueueIssue('未能确认原客户端和模型，请在设置中重新检测。')
  const preview=binding.preview(item)
  // 同一步骤的下一条是只读问题。即使运行器误给开发权限，也不得经这条入口要求写入。
  if(!preview.input.trim()||!preview.recipient.trim()||!['read','ask'].includes(preview.permission)||
    item.source.follow&&preview.permission!=='read')throw Error('SCOPE_DENIED')
  return {selection,preview}
}

/** 对已排队或已领取的原项核验目前权限。运行后不再按写前内容重做预览，避免误杀本次获准写入。 */
export function verifyNative(db:DatabaseSync,binding:QueueBinding,item:Item,permit:NativePermit,running=false) {
  if(identity(item)!==permit.identity||!running&&!currentPermit(permit))throw Error('REVISION_CONFLICT')
  assertTarget(db,item)
  checkSource(db,item.source,running?'running':true)
  if(running){
    // 运行中的客户端、模型或任职变动不能借之前的许可继续调用工具或提交回报。
    if(binding.bind(item)!==permit.binding)throw Error('SCOPE_DENIED')
    return
  }
  const {selection,preview}=prepare(binding,item)
  // 读文件和客户端检查可能耗时，结束后再次检查到期点，防止即将过期的预览穿过确认窗口。
  if(selection!==permit.binding||fingerprint(preview)!==permit.input||!currentPermit(permit))throw Error('SOURCE_CHANGED')
  return preview
}

/** 生成仅限本次窗口、原步骤的核对结果。内存票只留摘要和临时编号，关闭或重开不再拥有执行权。 */
export function inspectNative(db:DatabaseSync,binding:QueueBinding,command:NativePreview) {
  const {item,initialBudget,initialCapacity}=target(db,command)
  checkSource(db,item.source,true)
  const {selection,preview}=prepare(binding,item)
  const {scopeId,token,itemId}=command
  const ticket=randomUUID(),expiresAt=Date.now()+lifetime
  const permit:NativePermit={scopeId,itemId,token,ticket,expiresAt,limit:performance.now()+lifetime,
    initialCapacity,initialBudget,identity:identity(item),binding:selection,input:fingerprint(preview)}
  // 显式选取展示字段。配置指纹和服务端权限对象都不能随预览传给渲染进程。
  const {model,input,permission,recipient,notice}=preview
  const review:NativeQueueReview={model,input,permission,recipient,notice,ticket,expiresAt,paths:[...item.source.paths],
    itemId,token,initialBudget,initialCapacity}
  return {permit,review}
}

/** 回传决定须匹配同一张票、同一范围及同一行。外部文件及程序核验必须在短写事务之前完成。 */
export function preflightNative(db:DatabaseSync,binding:QueueBinding,command:NativeConfirm,permit:NativePermit) {
  if(command.ticket!==permit.ticket||command.scopeId!==permit.scopeId||command.token!==permit.token||
    command.itemId!==permit.itemId||!currentPermit(permit))throw Error('REVISION_CONFLICT')
  const {item}=target(db,command)
  verifyNative(db,binding,item,permit)
}

/** 只在原请求事务中保存用户已看过的设置和一次执行意图。本次没有领取条件时仍保留排队记录。 */
export function recordNative(db:DatabaseSync,command:NativeConfirm,permit:NativePermit) {
  if(!db.isTransaction||!currentPermit(permit))throw Error('REVISION_CONFLICT')
  const {item,initialCapacity,initialBudget}=target(db,command)
  if(identity(item)!==permit.identity||permit.initialBudget!==initialBudget||permit.initialCapacity!==initialCapacity||
    initialCapacity!==(command.capacity!==undefined)||initialBudget!==(command.allowance!==undefined))throw Error('REVISION_CONFLICT')
  // 只有仍为空缺的首次设置可随确认写入。已有额度及并发必须从各自带修订的操作调整。
  checkSource(db,item.source,false)
  if(command.capacity!==undefined)setCapacity(db,command.capacity,0)
  if(command.allowance!==undefined)addBudget(db,item.scope,item.taskId!,command.allowance,0)
  const next=move(db,item,'queued','已核对，等待本步执行条件。')
  arm(db,next)
  logEvent(db,next,'已确认执行','本步单次授权排队，具体操作另行核对。')
  return item.scope
}

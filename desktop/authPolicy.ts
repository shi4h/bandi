import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {ActionEntry,ActionKind,AuthDesk,AuthTarget} from '../shared/auth'
import {readAuthContext,verifyAuthHistory,type AuthContext} from './authContext'
import {checkLocal,prepareLocal,type LocalSpec} from './authLocal'
import {basis,history,type Operation} from './authRecords'
import {fingerprint} from './queueRecords'

export type Trial={db:DatabaseSync,home:string,desk?:boolean}
type Offer={spec:LocalSpec,originalId?:string}
type Options={choices:Offer[],notice:string}
const validity=10*60*1000

/** 执行目录与额外验收条件都取自已核实的原分工，禁止从页面传入路径、命令或数据行。 */
export function local(home:string,{root,identity,originalOrder}:AuthContext) {
  return {home,root,identity,...originalOrder?{originalOrder}:{}}
}

/** 提议、重提和反向操作始终签发独立申请。十分钟从本次生成预览算起，不能通过重读窗口续期。 */
export function proposal(context:AuthContext,offer:Offer,now:number):Operation {
  const row={id:randomUUID(),context,...offer,createdAt:new Date(now).toISOString(),
    expiresAt:new Date(now+validity).toISOString()}
  return {...row,basis:basis(row),state:'pending',reason:''}
}

/** 比对原任职、任务、回合及实际挂起标记。锁内只核对本机账本，不重复读取磁盘。 */
export function verifyOwner({db,home}:Trial,row:Operation,files:boolean,creating=false) {
  const {context:c,id}=row
  const actual=readAuthContext(db,home,c,files)
  if (row.basis!==basis(row)||actual.stamp!==c.stamp) throw Error('REVISION_CONFLICT')
  // 新建时申请尚未挂在步骤上。已有待批、改号或撤下时，都不能把旧决定绑定到新操作上。
  const mark=db.prepare('SELECT approvalId FROM org_work WHERE scope=? AND id=?').get(c.scopeId,c.stepId)
  if (mark?.approvalId!==(creating?null:id)) throw Error('REVISION_CONFLICT')
}

/** 取出原写入及独立成功回执。拒绝、异常和只有批准记录的操作均无资格生成后续动作。 */
function written(rows:Operation[],id?:string) {
  const row=rows.find(item=>item.spec.kind==='write'&&item.state==='succeeded')
  if (!row?.receiptId||!row.result||row.basis!==basis(row)||id&&row.id!==id) throw Error('SOURCE_CHANGED')
  return {spec:row.spec,result:row.result,id:row.id}
}

/** 未消费的正向、反向和命令均绑定完整现场。命令即使只读取首行也必须仍是写入后的同一份文件。 */
export function valid(trial:Trial,row:Operation,now:number) {
  if (now<Date.parse(row.createdAt)||now>=Date.parse(row.expiresAt)||
    row.decidedAt&&now<Date.parse(row.decidedAt)) throw Error('REVISION_CONFLICT')
  verifyOwner(trial,row,true)
  const target=local(trial.home,row.context)
  checkLocal(target,row.spec)
  // 原写入的回执及当前完整版本是两类后续动作共同的前提，不能只看局部补丁是否仍可套用。
  if (row.spec.kind==='write') return
  const original=written(history(trial.db,row.context),row.originalId)
  const undo=prepareLocal(target,'undo',original)
  if (row.originalId!==original.id||undo.version!==row.spec.version||
    row.spec.kind==='undo'&&undo.stamp!==row.spec.stamp) throw Error('SOURCE_CHANGED')
}

/** 按服务用途、原步骤的动作历史和当前状态返回可预览的选项，未知效果不允许被新请求或手工撤销覆盖。 */
function choices(trial:Trial,rows:Operation[],current:Operation):Options {
  const none=(notice='')=>({choices:[],notice})
  if (rows.some(row=>row.state==='unknown')) return none('核实前请勿重跑。工作台已停用后续申请和自动撤销。')
  // 普通首启项目交还终态前有轮询空隙。不能利用该空隙抢发第三笔操作，拒测后的新申请须和拒绝意图一起核实。
  if(trial.desk&&current.state==='denied')return none('已记录本次拒绝，保留原操作结果。')
  if(trial.desk&&current.spec.kind==='command'&&current.state==='succeeded')return none('原测试已完成，不能在交接前追加操作。')
  // 命令与开发结算之间有一次轮询间隔。失败后再次提议会产生第三笔申请，破坏首次回执归属。
  if (current.context.originalOrder&&current.spec.kind==='command'&&current.state==='failed')
    return none('本次测试未通过。保留已写入差异，不自动重试。')
  if (['pending','approved','running'].includes(current.state)) return none()
  if (current.state==='succeeded'&&current.spec.kind==='undo') return none('可在操作历史中对照原写入和撤销回执。')
  // 首启双仓的旧许可失效到下次轮询之间，步骤仍在运行。通用重提会让同一题拿到另一版本的新申请。
  // 只有第一笔原写入已经签收才能另审测试或撤销；拒测补救由拒绝事务单独挂接，其他演练仍按原件重新核对。
  if(trial.desk&&(rows.length!==1||current.spec.kind!=='write'||current.state!=='succeeded'||!current.receiptId))
    return none('原提议已失效，请返回任务核实，不能沿用本次许可。')
  // 历史可查并不表示任务仍有执行资格，尤其是重开后的失联尝试和运行中追加变更的旧方案。
  const {db,home}=trial,c=current.context
  try {
    if (readAuthContext(db,home,c,false).stamp!==c.stamp) throw Error()
  } catch {
    // 完成开发并交接后也无法继续原尝试。只说明此处的只读限制，避免把正常结束的回合误报成暂停或失联。
    return none('原回合不能继续申请操作，仅可核对记录。')
  }
  // 未写入时仍需按现场版本重新预览，不能沿用旧申请中的原件和补丁。
  const target=local(home,c)
  try {
    if (!rows.some(item=>item.spec.kind==='write'&&item.state==='succeeded'))
      return {choices:[{spec:prepareLocal(target,'write')}],notice:''}
    // 正向成功后，只有完整后态仍匹配时才允许单独重提测试和预览撤销，已经成功的测试不再建议重复。
    const original=written(rows)
    const undo=prepareLocal(target,'undo',original)
    const choices:Offer[]=[{spec:undo,originalId:original.id}]
    if (rows.some(item=>item.spec.kind==='command'&&item.state==='succeeded')) return {choices,notice:''}
    // 链接启动或程序身份不可核实时只禁用测试。把两项混在同一失败分支会连带隐藏已核实的撤销入口。
    try {
      const spec=prepareLocal(target,'command')
      if (spec.version!==undo.version) return none('原文件刚刚发生变化，请保留后续编辑。')
      choices.unshift({spec,originalId:original.id})
      return {choices,notice:''}
    } catch {return {choices,notice:'测试程序暂不可用，仍可单独核对撤销差异。'}}
  } catch {return none('原件、目录或执行条件已经变化。请保留后续编辑，不能自动撤销或沿用原申请。')}
}

/** 回执按真实操作号关联。只返回核对所需的补丁和结果，不把服务线程、许可凭据或其他行传给页面。 */
function entry(row:Operation,rows:Operation[]):ActionEntry {
  const {id,state,spec,createdAt,expiresAt,decidedAt,consumedAt,finishedAt,reason,receiptId,result,originalId}=row
  const {kind,path,version,patch,cwd,program,args,impact,before,after}=spec
  return {approvalId:id,state,kind,path,version,patch,cwd,program,args,impact,before,after,originalId,receiptId,
    originalReceiptId:row.originalReceipt??rows.find(item=>item.id===originalId)?.receiptId,createdAt,expiresAt,decidedAt,consumedAt,
    finishedAt,reason,resultVersion:result?.version,startedAt:result?.startedAt,output:result?.output,
    exitCode:result?.exitCode,started:result?.started}
}

/** 从服务已建立的原步骤读取核对页。首次虚构申请只能由新包启动时建立，不能以任意项目号开启写入。 */
export function review(trial:Trial,target:AuthTarget) {
  const rows=history(trial.db,target)
  const current=rows.at(-1)
  if (!current) throw Error('SCOPE_DENIED')
  const {context}=current
  verifyAuthHistory(trial.db,trial.home,context)
  // 同一步骤的不同尝试不可混看。签名覆盖可提议的完整操作，核对后静默换文件不能签出新许可。
  if (rows.some(item=>item.context.stamp!==context.stamp||item.basis!==basis(item))) throw Error('SCOPE_DENIED')
  const {choices:offers,notice}=choices(trial,rows,current)
  const {scopeName,taskTitle,stepTitle,botName,attemptId}=context
  const page:Omit<AuthDesk,'stamp'>={target,scopeName,taskTitle,stepTitle,botName,attemptId,
    entries:rows.map(row=>entry(row,rows)),available:offers.map(item=>item.spec.kind),notice}
  // 仅当前写后待批命令显示另选预览。标志参与窗口印记，旧工作区和模拟审批不能自行启用。
  if(trial.desk&&current.state==='pending'&&current.spec.kind==='command'&&current.originalId)
    page.allowFollowUp=true
  return {current,page,offers,stable:fingerprint([page,offers,current.basis])}
}

/** 拒测与新预览属于一次明确选择。只重建同一份成功写入的后态，返回候选要素，不执行或批准任何操作。 */
export function afterRefusal(trial:Trial,current:Operation,kind:'command'|'undo'):Offer {
  if(!trial.desk||current.spec.kind!=='command'||!current.originalId||current.state!=='pending')throw Error('SCOPE_DENIED')
  const original=written(history(trial.db,current.context),current.originalId)
  const target=local(trial.home,current.context)
  // 刚核对过的命令或文件可能被替换，必须再次按完整后态计算。重提不改变程序、参数或本版验收要求。
  const spec=prepareLocal(target,kind,kind==='undo'?original:undefined)
  if(spec.version!==current.spec.version||spec.before!==current.spec.before||
    kind==='command'&&spec.stamp!==current.spec.stamp)throw Error('SOURCE_CHANGED')
  return {spec,originalId:original.id}
}

/** 只接受核对页给出的指定动作，不能从拒绝写入直接跳到测试，也不能用测试许可替代撤销。 */
export function offerFor(offers:Offer[],kind:ActionKind) {
  const offer=offers.find(item=>item.spec.kind===kind)
  if (!offer) throw Error('REVISION_CONFLICT')
  return offer
}

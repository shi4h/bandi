import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {readAuthContext,verifyAuthHistory,type AuthKey} from './authContext'
import {checkLocal,formHeader} from './authLocal'
import {offerLoginForm} from './loginForm'
import {local,type Trial} from './authPolicy'
import {basis,history} from './authRecords'
import type {AuthService} from './authService'
import {loadDraft} from './planDesk'
import {fingerprint,itemOf,items} from './queueRecords'
import {checkSource,stepSources} from './queueSource'
import {isIsolatedProject} from './queueState'
import {isApprovalStore} from './records'
import {runLoginChecks} from './reviewChecks'

type Task=Omit<AuthKey,'stepId'>
type Commands={record:()=>string,confirm:(draftId:string,verify:()=>void)=>AuthKey}
type Sample={key:AuthKey,other:Task,orders:string,commands:Commands}
type Request=Trial&{auth:AuthService,key:AuthKey,attemptId:string}
const samples=new WeakMap<DatabaseSync,Sample>()
const change='仅模拟短信，验证码 5 分钟有效'
export const loginProposalInput='开发登录表单。只用虚构旧表头和约定列顺序提议核对输入的准备工作，先调整本地用户导出模板为姓名、房间、电话，保留备注。'

/** 只在新建夹具内对 B 的确认分工、工作、队列及实际调用取本地摘要。禁止采集项目正文给 A 或第三方。 */
function ordersStamp(db:DatabaseSync,{scopeId,taskId}:Task) {
  const group=items(db,scopeId)
  if (group.length!==1||group[0].taskId!==taskId||group[0].state!=='queued'||
      group[0].source.paths.length||group[0].attemptId) throw Error('REVISION_CONFLICT')
  // 明确限定本例无目录、无预算、无尝试的 B 订单。全局执行名额会随 A 改变，不应误记成 B 发生了调用。
  const order=db.prepare('SELECT name,revision,leadId FROM org_scopes WHERE id=? AND kind=?').get(scopeId,'project')
  if (order?.name!=='B 订单'||db.prepare('SELECT 1 FROM org_resources WHERE scope=?').get(scopeId)||
      db.prepare('SELECT 1 FROM queue_budgets WHERE scope=?').get(scopeId)||
      db.prepare('SELECT 1 FROM queue_calls WHERE scope=?').get(scopeId)) throw Error('REVISION_CONFLICT')
  // 同一任务号也须逐项比对原工作及登记事实，避免只看仍为“等待”就漏掉重建或追加。
  const plans=db.prepare('SELECT * FROM plan_versions WHERE scope=? AND taskId=? ORDER BY version').all(scopeId,taskId)
  const events=db.prepare('SELECT * FROM plan_events WHERE scope=? AND taskId=? ORDER BY rowid').all(scopeId,taskId)
  const work=db.prepare('SELECT * FROM org_work WHERE scope=? ORDER BY id').all(scopeId)
  if (plans.length!==1||events.length!==1||events[0].kind!=='initial'||work.length!==1) throw Error('REVISION_CONFLICT')
  return fingerprint([order,plans,events,work,group])
}

/** 两份分工确认后、首笔领取前绑定本次演练。仅在当前库连接保留基线与原窗口操作，重开不自动恢复。 */
export function bindLoginSample(db:DatabaseSync,key:AuthKey,other:Task,commands:Commands) {
  if (!isApprovalStore(db)||db.isTransaction||samples.has(db)||key.version!==1||other.version!==1||
      key.scopeId===other.scopeId||key.taskId===other.taskId) throw Error('SCOPE_DENIED')
  // 不允许把已开始的工作拿来补做对照；A 只选前端，独立的 B 只作未执行对照。
  const group=items(db,key.scopeId),first=group.find(item=>item.step===key.stepId)
  if (group.length!==2||group.some(item=>item.taskId!==key.taskId||item.attemptId||item.state!=='queued')||
      first?.source.input!==loginProposalInput||first.source.engine!=='Codex'||first.source.paths.length!==1)
    throw Error('SCOPE_DENIED')
  samples.set(db,{key:{...key},other:{...other},orders:ordersStamp(db,other),commands})
}

/** 在原任务检查实际许可、已写结果与其后唯一的测试申请。追加前只认待批，追加后只认失效且未消费。 */
function operations(request:Request,state:'pending'|'expired') {
  const {db,key,home,attemptId}=request
  const rows=history(db,key),[write,command]=rows
  if (rows.length!==2||write.spec.kind!=='write'||command.spec.kind!=='command'||
      rows.some(row=>row.basis!==basis(row)||row.context.attemptId!==attemptId)) throw Error('REVISION_CONFLICT')
  // 既要有逐次允许决定和一次消费，也要有写后完整字节的回执，不能凭“已批准”或表头内容推断发生过写入。
  const allowed=db.prepare("SELECT at FROM auth_decisions WHERE action=? AND choice='allow'").get(write.id)
  if (!allowed||allowed.at!==write.decidedAt||!write.consumedAt||write.state!=='succeeded'||
      !write.result?.started||write.result.status!=='succeeded'||!write.receiptId) throw Error('OUTCOME_UNKNOWN')
  // 准备命令必须来自同一写入后态。已决定、已领取或产生回执的命令都不能伪装成冻结时还未执行。
  if (command.originalId!==write.id||command.state!==state||command.decidedAt||command.consumedAt||
      command.receiptId||command.result||command.spec.before!==write.result.after||command.spec.version!==write.result.version||
      !isDeepStrictEqual(command.context,write.context)) throw Error('REVISION_CONFLICT')
  verifyAuthHistory(db,home,write.context)
  // 比对完整程序、目标身份、版本和用户备注，任何后续编辑都要中止。这里仅核对，不会执行命令。
  checkLocal(local(home,write.context),command.spec)
  return {writeReceipt:write.receiptId,postId:write.context.postId,commandId:command.id,stamp:fingerprint([write,command.basis])}
}

/** 精确回查原任务的本次登记，冻结必须同时覆盖登录及其测试下游，缺少原尝试的登记不能交接。 */
function recorded(request:Request,draftId:string) {
  const {db,key,attemptId}=request
  const row=db.prepare("SELECT requestId,proof FROM plan_events WHERE scope=? AND taskId=? AND version=? AND draftId=? AND kind='recorded'")
    .get(key.scopeId,key.taskId,key.version,draftId)
  if (!row) throw Error('OUTCOME_UNKNOWN')
  // 仅保留同一原卡追加的原文、当时实际选中的工作和被影响的原尝试，不接受事后换任务或换版。
  const proof=JSON.parse(String(row.proof))
  const started=[{step:key.stepId,attemptId,attemptVersion:key.version}]
  if (proof.entry!=='project'||proof.body!==change||!isDeepStrictEqual(proof.selected,['login'])||
      !isDeepStrictEqual(proof.affected,['login','check'])||!isDeepStrictEqual(proof.started,started))
    throw Error('REVISION_CONFLICT')
  // 历史登记在撤回后仍存在，单查该事件曾允许撤回的文字继续投递。每次都比对仍开放的同一草案和修订。
  const draft=loadDraft(db,key.scopeId,draftId)
  if (draft.taskId!==key.taskId||draft.baseVersion!==key.version||!draft.recorded||
      draft.body!==change||draft.entry!=='project') throw Error('REVISION_CONFLICT')
  return {original:String(row.requestId),stamp:fingerprint([proof,draft])}
}

type Change={draftId:string,original:string,attemptId:string,writeReceipt:string}

/** 核对两份宿主事实的独立性与原补充归属。单有模拟回执、原线程结束或新线程回复均不得发布。 */
function receipts(request:Request,facts:Change) {
  const {db,key}=request
  const list=db.prepare("SELECT kind,requestId,proof FROM plan_events WHERE scope=? AND taskId=? AND version=? AND draftId=? ORDER BY rowid")
    .all(key.scopeId,key.taskId,key.version,facts.draftId)
  if (!isDeepStrictEqual(list.map(row=>row.kind),['recorded','stopped','received'])||
      new Set(list.map(row=>row.requestId)).size!==3) throw Error('OUTCOME_UNKNOWN')
  // 记录的两项独立证明指向同一次实际写入；其余原生投递、终态及接收证据还须由宿主重新核验。
  for (const row of list.slice(1)) {
    const proof=JSON.parse(String(row.proof))
    if (proof.origin!=='project'||proof.original!==facts.original||proof.attemptId!==facts.attemptId||
        proof.writeReceipt!==facts.writeReceipt) throw Error('REVISION_CONFLICT')
  }
}

/** 新版只有已纳入原补充、沿用同一任职且没有新的执行尝试时才运行本机边界用例，不会调度引擎或发送短信。 */
function testVersion(sample:Sample,db:DatabaseSync,next:AuthKey,facts:Change,postId:string) {
  if (next.version!==2||next.scopeId!==sample.key.scopeId||next.taskId!==sample.key.taskId||
      next.stepId===sample.key.stepId) throw Error('REVISION_CONFLICT')
  const included=db.prepare("SELECT proof FROM plan_events WHERE scope=? AND taskId=? AND version=? AND draftId=? AND kind='included'")
    .get(next.scopeId,next.taskId,next.version,facts.draftId)
  // 只核对新版已纳入的这次追加，不能先做测试再将结果套用给后来的任职或同名目标。
  const proof=included&&JSON.parse(String(included.proof))
  const [login]=stepSources(db,next.scopeId,next.taskId)
  if (proof?.original!==facts.original||proof.supplement?.body!==change||login.step!==next.stepId||login.postId!==postId||
      login.engine!=='Codex'||login.input!==loginProposalInput+'\n'+change) throw Error('REVISION_CONFLICT')
  checkSource(db,login,true)
  // 方案确认本身没有启动效果。第二版用例仅在本机内存核对，返回受限观察，不写入任何原生执行或验收记录。
  const pending=items(db,next.scopeId).find(row=>row.step===next.stepId)
  if (!pending||pending.attemptId||pending.approvalId||ordersStamp(db,sample.other)!==sample.orders)
    throw Error('REVISION_CONFLICT')
  return {version:next.version,checks:runLoginChecks(5).checks,ordersUnchanged:true}
}

/** 恢复本次新建连接中的原始基线；外部传入的任务号、已重开的库或其他操作演练均不能取代它。 */
function originalSample({db,key}:Request) {
  const sample=samples.get(db)
  if (!sample||!isIsolatedProject(db)||!isDeepStrictEqual(key,sample.key)||ordersStamp(db,sample.other)!==sample.orders)
    throw Error('SCOPE_DENIED')
  return sample
}

/** 从已核实首笔写入的原卡发起一次补充；返回本机核对入口，窗口和第三方均不能提交自制版本或回执。 */
export function recordProjectChange(input:Request) {
  const request={...input,key:{...input.key}}
  const {db,key,home,attemptId}=request,sample=originalSample(request)
  // 只允许原尝试在实际工作中途进入。本人尚未决定的测试必须仍挂在这一步，不能把别人的申请一并冻结。
  const context=readAuthContext(db,home,key,true)
  const before=operations(request,'pending')
  if (context.attemptId!==attemptId||context.postId!==before.postId||
      itemOf(db,context.itemId).approvalId!==before.commandId) throw Error('REVISION_CONFLICT')
  // 走现有原卡操作，让冻结与未消费许可失效在同一事务内完成。不设置任何执行者停止或接收回执。
  const draftId=sample.commands.record()
  request.auth.changed(key.scopeId)
  const record=recorded(request,draftId)
  const facts={draftId,original:record.original,attemptId,writeReceipt:before.writeReceipt}

  /** 每次交接重新核对实际写入、失效命令、当前任职及 B 的最初记录，拒绝将变化后的内容带到新线程。 */
  function check() {
    if (ordersStamp(db,sample.other)!==sample.orders||!isDeepStrictEqual(recorded(request,draftId),record)||
        !isDeepStrictEqual(operations(request,'expired'),before)) throw Error('REVISION_CONFLICT')
    return {writeVerified:true,commandExpired:true,ordersUnchanged:true}
  }

  /** 只有明确的新版确认操作才执行。宿主在发布前核验原生证据，拒绝把模拟信号或任意真值当作凭证。 */
  function confirm(verify:()=>boolean) {
    check()
    receipts(request,facts)
    // 旧版本资格在发布后失效。仅保存发布前已经核实且命令已过期的原件摘要，不能拿上一版资格申请执行。
    const originalActions=fingerprint(history(db,key))
    const next=sample.commands.confirm(draftId,()=>{
      if (verify()!==true) throw Error('SCOPE_DENIED')
      // 宿主核实期间可能撤任或改变原件，重新比对同一份证据后才提交用户决定。
      check()
      receipts(request,facts)
    })
    const preliminary=testVersion(sample,db,next,facts,before.postId)
    // 仅 W20 新建的受控审批库开放后续检查。发布本身不记验证，旧命令继续失效且永远不在此处执行。
    offerLoginForm(db,{key:next,draftId,original:facts.original,receipt:facts.writeReceipt,header(){
      receipts(request,facts)
      const original=history(db,key)
      if(fingerprint(original)!==originalActions||ordersStamp(db,sample.other)!==sample.orders)throw Error('REVISION_CONFLICT')
      // 依据二版实际任职、已授权目录和原写后状态重新核对，不能从失效命令反推出当前目录权限。
      const [,expired]=original,[current]=stepSources(db,key.scopeId,key.taskId)
      const {permission,postId,root}=expired.context
      if(current.permission!==permission||current.postId!==postId||current.step!==next.stepId||
        !isDeepStrictEqual(current.paths,[root]))throw Error('SCOPE_DENIED')
      checkSource(db,current,true)
      return formHeader(local(home,expired.context),expired.spec)
    }})
    return preliminary
  }
  check()
  return {...facts,check,confirm}
}

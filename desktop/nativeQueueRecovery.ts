import type {DatabaseSync} from 'node:sqlite'
import type {NativeQueuePreview} from '../shared/queue'
import {finish} from './queueFacts'
import {atomic,attemptOf,fingerprint,itemOf,logEvent,type Attempt,type Item} from './queueRecords'
import {applyStart,type Ticket} from './queueSchedule'
import {checkSource} from './queueSource'
import {frozen} from './queueState'
import {isNativeWorkStore} from './records'
import {assertTarget} from './nativeQueueGate'
import {nativeQueueChanges} from './nativeQueueChanges'
import {isTurnEnd} from './providers/nativeControl'

type Log={
  state:'done'|'stopped'|'failed'|'notStarted',input:string,model:string,answer:string,
  submitted_at:string|null,started_at:string|null,first_at:string|null,ended_at:string|null,
  tokens:number|null,receipt:string|null
}
type Proof={claim:string,result:string,endReason:string|null,finishedAt:string,reservedAt:string,call:string}

// v1 从按协议校验原始终态和正文的运行器开始。版本同时参与摘要，给旧摘要补前缀不能升级证据。
const sealVersion='v1'
function sealResult(claim:string,end:string|null,at:string,log:Log) {
  return sealVersion+':'+fingerprint([sealVersion,claim,end,at,log])
}

/** 只核对无目录、无工具的原文字输入。真实回合的领取号和会话号必须同时匹配，不能按工作名称猜测。 */
function claimFor(item:Item,ticket:Ticket,entry:Pick<NativeQueuePreview,'input'|'model'>) {
  return fingerprint([ticket.id,ticket.itemId,ticket.threadId,ticket.turnId,
    item.scope,item.taskId,item.step,item.lane,item.source,item.body,entry.input,entry.model])
}

/** 在首次调用宿主前只记本步只读核对摘要。涉目录、写入与开发复核均不具备自动补结资格。 */
export function recordNativeClaim(db:DatabaseSync,item:Item,ticket:Ticket,preview:NativeQueuePreview) {
  if(preview.permission!=='read'||item.source.paths.length)return
  db.prepare('INSERT INTO native_queue_claims(attemptId,claim) VALUES(?,?)')
    .run(ticket.id,claimFor(item,ticket,preview))
}

/** 只接纳终态、无工具、无申请的原日志。运行器中途保存的片段、审批及补问均不可被解释为已结束。 */
function evidence(db:DatabaseSync,id:string) {
  return db.prepare(`SELECT n.* FROM native_run_log n
    WHERE n.attempt_id=? AND n.actions='[]' AND n.steps='[]'
    AND n.state IN ('done','failed','stopped','notStarted')`).get(id) as Log&{
      item_id:string,scope_id:string,task_id:string,step:string,version:number,engine:string
    }|undefined
}

/** 和运行器最后一次落日志同事务保存原终态摘要。若封存失败一并回滚，不能据残缺的答复释放名额。 */
export function sealNativeLog(db:DatabaseSync,id:string,end?:string) {
  if(!db.isTransaction||!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const initial=db.prepare(`SELECT claim FROM native_queue_claims WHERE attemptId=?
    AND result IS NULL AND finishedAt IS NULL AND endReason IS NULL`).get(id)
  if(typeof initial?.claim!=='string')return
  const log=evidence(db,id)
  if(!log)return
  // 只保留协议定义的终态，未知或异常字符串不可用于重启核销，也不复制到其他记录。
  if(log.state==='notStarted' ? end!==undefined : !isTurnEnd(log.engine,end))return
  const at=new Date().toISOString()
  const result=sealResult(initial.claim,end??null,at,log)
  db.prepare(`UPDATE native_queue_claims SET endReason=?,result=?,finishedAt=?
    WHERE attemptId=? AND result IS NULL`).run(end??null,result,at,id)
}

/** 客户端与队列分别记时。任何缺失、无效时间、倒序或未来时点均保留占用，不推算执行时间或回执。 */
function ordered(times:(string|null)[]) {
  let last=0
  const now=Date.now()
  return times.every(text=>{
    if(!text)return false
    const at=Date.parse(text)
    if(!Number.isFinite(at)||at<last||at>now||new Date(at).toISOString()!==text)return false
    last=at
    return true
  })
}

/** 只认客户端封存的停止字段。异常回执不能让用户的核对操作本身失联，更不能把部分文字解释成停止。 */
function stopped(receipt:string|null,end:string) {
  if(!receipt)return false
  try {
    const parsed=JSON.parse(receipt)
    return parsed?.end===end&&Object.keys(parsed).every(key=>key==='end'||key==='query')&&
      (parsed.query===undefined||['active','unavailable','unknown'].includes(parsed.query))
  }catch{return false}
}

/** 逐一比对本机预留、真实启动、原生终态和本次封存。进程退出、答复中的“成功”及只有开始的回合一律不算。 */
function supported(log:Log,proof:Proof,attempt:Attempt,engine:string) {
  const {reservedAt,finishedAt,endReason:end}=proof
  if(!log.input.trim()||!log.model.trim())return false
  // 退款仅限运行器在投递之前明确封存的失败。曾有任何投递、输出、启动或调用用量时保留原占用。
  if(log.state==='notStarted')return proof.call==='held'&&attempt.startedAt===null&&end===null&&
    [log.submitted_at,log.started_at,log.ended_at,log.first_at,log.receipt,log.tokens].every(value=>value===null)&&
    log.answer===''&&ordered([reservedAt,finishedAt])
  if(proof.call!=='started'||!ordered([reservedAt,log.submitted_at,attempt.startedAt,log.started_at,
    log.ended_at,finishedAt]))return false
  if(log.first_at!==null&&!ordered([log.started_at,log.first_at,log.ended_at]))return false
  if(log.tokens!==null&&(!Number.isSafeInteger(log.tokens)||log.tokens<0))return false
  // 中断必须同时有对应引擎的明确终态与本次停止回执，普通完成和停止中的部分文字不能相互替代。
  if(log.state==='stopped')return end===(engine==='Codex'?'interrupted':'cancelled')&&stopped(log.receipt,end)
  if(log.receipt!==null||!!log.answer.trim()!==!!log.first_at)return false
  if(log.state==='done')return !!log.first_at&&end===(engine==='Codex'?'completed':'end_turn')
  return engine==='Codex'?end==='failed':['max_tokens','max_turn_requests','refusal'].includes(end??'')
}

/** 在短事务重查原分工、会话、核对摘要和占用。批准、变更或冻结中断的状态仍由对应决定核实。 */
function reconcile(db:DatabaseSync,itemId:string) {
  const item=itemOf(db,itemId)
  const {scope,taskId,step,source,attemptId}=item
  if(!attemptId||!taskId||!step||item.state!=='unknown'||item.workState!=='unknown'||frozen(item)||
    item.approvalId||source.paths.length||source.scope!==scope||source.taskId!==taskId||source.step!==step)return
  // 改版、前置依赖或交付决定已变时，仅有旧回执不足以补结。追加要求的明确签收不得由本机核对代替。
  assertTarget(db,item)
  if(nativeQueueChanges(db,item).length||
    db.prepare('SELECT 1 FROM native_change_receipts WHERE attemptId=?').get(attemptId))return
  const attempt=attemptOf(db,item)
  if(attempt.state!=='unknown'||attempt.endedAt!==null)return
  const proof=db.prepare(`SELECT p.*,c.state AS call,c.reservedAt FROM native_queue_claims p
    JOIN queue_calls c ON c.attemptId=p.attemptId AND c.scope=? AND c.taskId=? AND c.sessionId=? AND c.paths='[]'
    JOIN queue_budgets b ON b.scope=c.scope AND b.taskId=c.taskId AND b.revision=c.revision
    WHERE p.attemptId=? AND p.result IS NOT NULL`).get(scope,taskId,item.lane,attemptId) as Proof|undefined
  if(!proof)return
  const log=evidence(db,attemptId)
  // 同一原号仍须核对输入和归属。启动、回报和结算分表独立保存，缺任一原件均不能用别项数据补足。
  if(!log||log.item_id!==item.id||log.scope_id!==scope||log.task_id!==taskId||log.step!==step||
    log.version!==source.version||log.engine!==source.engine||proof.claim!==claimFor(item,attempt,log))return
  // 旧版曾强转客户端终态，无法回溯原值。旧摘要只允许未投递记录继续核验，仍须逐项证实没有投递或消耗。
  const {claim,endReason,finishedAt,result}=proof
  const legacyUnsent=log.state==='notStarted'&&result===fingerprint([claim,endReason,finishedAt,log])
  if(!legacyUnsent&&result!==sealResult(claim,endReason,finishedAt,log))return
  if(!supported(log,proof,attempt,source.engine))return
  checkSource(db,source,false)
  // 宿主预留与启动事件各有固定的原号；停止意图和普通完成冲突时只展示原记录，不自动提交成果。
  const events=db.prepare(`SELECT label FROM queue_events WHERE itemId=? AND attemptId=?`).all(item.id,attemptId)
  const count=(label:string)=>events.filter(row=>row.label===label).length
  if(count('已预留')!==1||count('本机客户端已启动')!==Number(log.state!=='notStarted')||
    count('已请求打断')!==Number(log.state==='stopped'))return
  if(log.state==='notStarted')applyStart(db,attempt,'notStarted','native')
  else finish(db,attempt,log.state,'native')
  logEvent(db,item,'按原回执核对结束','仅补结原尝试，未重新投递或恢复后续工作。')
  return log.state
}

const outcome={
  done:'已核实原回合完成，原调用计一次。成果仍需本人核对。',
  failed:'已核实原回合失败，释放名额，保留已用次数。未重试。',
  stopped:'已核实原客户端确认中断，释放名额，保留已用次数。未重发。',
  notStarted:'已核实本次未投递，已退还原预留。未重发。'
}

/** 仅由用户对原条目主动核对。与重开共用全套封存校验，失败不接收任何手填结果，也不会替用户签收。 */
export function checkNativeReceipt(db:DatabaseSync,item:Item,pending:boolean) {
  if(!db.isTransaction||!isNativeWorkStore(db)||item.state!=='unknown'||!item.attemptId||frozen(item))
    throw Error('SCOPE_DENIED')
  checkSource(db,item.source,false)
  // 等待清理也属于原工作的状态。先复查任职和规则，撤权后不向原窗口泄露仍在收尾的事实。
  if(pending)return {notice:'原客户端仍在收尾，尚未确认退出。保留占用，请稍后核对。',resolved:false}
  const result=reconcile(db,item.id)
  if(result)return {notice:outcome[result],resolved:true}
  // 不回显旧正文和申请。明确为什么仍保留名额，避免引导用户靠再次执行来验证一个未决回合。
  // 不解释残缺申请的正文。只有原始空列表能排除操作申请，损坏的 JSON 也必须留下明确的未核实回执。
  const row=db.prepare(`SELECT submitted_at,actions IS NOT '[]' AS actions,steps IS NOT '[]' AS steps
    FROM native_run_log WHERE item_id=? AND attempt_id=?`).get(item.id,item.attemptId)
  const reason=item.source.paths.length||row?.actions||row?.steps?'涉及目录、操作或用户决定，请核对原任务和实际影响。':
    nativeQueueChanges(db,item).length?'此回合涉及补充要求，请核对原版和签收记录。':
    row?.submitted_at?'已记录投递，缺少完整可信的终态。':'没有足够的本机证据确认是否已投递。'
  return {notice:reason+'仍保留占用，未重发。',resolved:false}
}

/** 只在本机队列首次登记时，核对前次已完成封存、尚未提交结算的极窄退出窗口。逐笔失败保留占用。 */
export function recoverNativeQueue(db:DatabaseSync) {
  if(!isNativeWorkStore(db)||db.isTransaction)throw Error('SCOPE_DENIED')
  const entries=db.prepare(`SELECT q.id FROM queue_live q
    JOIN native_queue_claims p ON p.attemptId=q.attemptId AND p.result IS NOT NULL
    WHERE q.state='unknown'`).all()
  // 档案残缺或旧任职无效时不阻断其他独立项目，也不进行任何网络、磁盘扫描或客户端调用。
  for(const entry of entries){
    try{atomic(db,()=>reconcile(db,String(entry.id)))}
    catch{ /* 原项仍显示待核实，禁止按异常退款或重发。 */ }
  }
}

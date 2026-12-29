import {DatabaseSync} from 'node:sqlite'
import {lstatSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {directory,parse,snapshot} from './win-accept-archive.mjs'
import {safeJson} from './win-report.mjs'
import {originals,scopeOfBatch} from './w20-receive-audit-files.mjs'
import {confirmChain} from './w20-receive-audit-proof.mjs'

/** 核对本批脚本约定的三任务和两次用量。另两单只查是否原样等候，绝不把没有尝试解释成实际继续执行。 */
function scopeOf(db){
  const amounts={plan_batches:3,lead_tasks:4,plan_versions:4,plan_events:7,queue_items:4,queue_calls:2,
    queue_read_receipts:1,queue_read_answers:1,queue_attempts:1,plan_sample_attempts:1,queue_budgets:1,
    plan_sample_artifacts:0,auth_actions:0,attempts:0,task_runs:0,review_tasks:0,org_resources:0,organization_answers:0}
  // 仅核对固定表名及数量。视图或额外记录一律不当作本批正式业务表。
  for(const [table,n] of Object.entries(amounts)){
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(table)||
      db.prepare('SELECT count(*) n FROM '+table).get().n!==n)throw Error('RECEIVE_COUNTS')
  }
  if(db.prepare("SELECT 1 FROM queue_events WHERE label LIKE '模拟%'").get())throw Error('RECEIVE_SAMPLE')
  const target=db.prepare(`SELECT v.scope,v.taskId FROM plan_versions v JOIN org_scopes s ON s.id=v.scope
    WHERE v.version=2 AND s.kind='project' AND s.name='A 商城'`).get()
  if(!target)throw Error('RECEIVE_TASK')
  // B、C 必须仍是初始版本与初始队列修订。只返回固定计数，不取两项的内容、身份或草稿。
  const controls=db.prepare(`SELECT count(DISTINCT s.name) n FROM plan_versions v JOIN org_scopes s ON s.id=v.scope
    JOIN queue_items q ON q.scope=v.scope AND q.taskId=v.taskId
    JOIN org_work w ON w.scope=q.scope AND w.id=q.step AND w.active=1 AND w.state='waiting'
    JOIN plan_events e ON e.scope=v.scope AND e.taskId=v.taskId AND e.draftId=v.draftId AND e.kind='initial'
    WHERE s.name IN ('B 订单','C 报表') AND v.version=1 AND q.state='queued' AND q.revision=1 AND q.attemptId IS NULL`).get()
  if(controls.n!==2)throw Error('RECEIVE_CONTROLS')
  return target
}

/** 按实际工作映射定位两个版本，不以最后一份同名草稿代替。每个确认动作须能追溯至对应签收、任职和分工版。 */
function plan(db,{scope,taskId}){
  const rows=db.prepare(`SELECT v.scope,v.taskId,v.version,v.draftId,v.requestId,v.review,v.mapping,
    d.entry,d.baseVersion,d.recorded,d.body AS updateBody,b.message,q.id AS itemId,q.step,q.lane,q.source,q.body,
    q.state,q.attemptId,w.active,w.hasAttempt,w.state AS workState,w.postId,p.permission,p.botId,p.engine,p.skills
    FROM plan_versions v JOIN plan_drafts d ON d.scope=v.scope AND d.draftId=v.draftId AND d.status='confirmed'
    LEFT JOIN plan_batches b ON b.requestId=d.batch
    JOIN plan_receipts r ON r.scope=v.scope AND r.requestId=v.requestId AND json_extract(r.result,'$.taskId')=v.taskId
      AND json_extract(r.result,'$.version')=v.version
    JOIN lead_tasks t ON t.scope=v.scope AND t.taskId=v.taskId AND t.version=v.version
    JOIN queue_items q ON q.scope=v.scope AND q.taskId=v.taskId AND q.step=json_extract(v.mapping,'$[0][1]')
    JOIN org_work w ON w.scope=q.scope AND w.id=q.step AND w.plan=v.workGroup AND w.approvalId IS NULL
    JOIN org_posts p ON p.scope=w.scope AND p.id=w.postId AND p.active=1 AND t.deliveryId=p.id
    WHERE v.scope=? AND v.taskId=? ORDER BY v.version`).all(scope,taskId)
  // 首版由主会话确认，追加必须来自项目会话。原步骤被新版替代且从未执行，签收本身不改变此事实。
  const [old,next]=rows
  if(rows.length!==2||old.entry!=='hub'||old.baseVersion!==0||old.message!=='A 商城校对虚构登录规则原文'||
    old.active||old.hasAttempt||old.attemptId||next.entry!=='project'||next.baseVersion!==1||next.recorded!==1||
    next.updateBody!=='仅模拟短信，验证码 5 分钟有效'||next.active!==1||next.hasAttempt!==1||
    next.state!=='done'||next.workState!=='done'||next.lane===old.lane)throw Error('RECEIVE_PLAN')
  return rows
}

/** 区分签收和正式答复。签收只能占一次调用，新版才有队列启动及结束回执，任何目录调用、计量遗失或换回合均不通过。 */
function rounds(db,{scope,taskId},versions,events){
  const calls=db.prepare(`SELECT c.attemptId,c.sessionId,c.reservedAt FROM queue_calls c
    JOIN queue_budgets b USING(scope,taskId,revision) WHERE c.scope=? AND c.taskId=? AND b.ceiling=2
    AND b.revision=1 AND b.amount=2 AND c.paths='[]' AND c.state='ended' ORDER BY c.rowid`).all(scope,taskId)
  const receipt=db.prepare('SELECT draftId,original,call,itemId,stamp,answer FROM queue_read_receipts').get()
  // 新版正式队列尝试需逐一对应分工、任务、步骤及本版回合，文本和回执摘要交给成文核验器独立复算。
  const answer=db.prepare(`SELECT r.attemptId,r.stamp,r.text,a.startedAt,a.endedAt FROM queue_read_answers r
    JOIN queue_attempts a ON a.id=r.attemptId AND a.state='done' JOIN plan_sample_attempts p
    ON p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId WHERE a.itemId=?
    AND p.scope=? AND p.taskId=? AND p.version=2 AND p.step=?`).get(versions[1].itemId,scope,taskId,versions[1].step)
  if(!answer||calls.length!==2||calls[0].attemptId!==receipt.call||calls[1].attemptId!==answer.attemptId||
    calls.some((c,i)=>c.sessionId!==versions[i].lane))throw Error('RECEIVE_CALLS')
  // 毫秒相同时仍有原事件的 rowid 次序，不能倒置接收、纳入或核验的时间。
  if(events.length!==5)throw Error('RECEIVE_ORDER')
  const times=[events[0].at,events[1].at,calls[0].reservedAt,events[2].at,events[3].at,calls[1].reservedAt,
    answer.startedAt,answer.endedAt,events[4].at].map(Date.parse)
  if(times.some((n,i)=>!Number.isFinite(n)||i>0&&n<times[i-1]))throw Error('RECEIVE_TIME')
  return {receipt,answer}
}

/** 只读原库的单次快照，连接禁扩展、临时存储只在内存。异常即停止，绝不恢复日志、升级业务表或回写结果。 */
function inspect(database){
  const db=new DatabaseSync(database,{readOnly:true,allowExtension:false})
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN')
    if(db.prepare('PRAGMA query_only').get().query_only!==1||
      db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('RECEIVE_DATABASE')
    // 只有本轮原登记的任务可读取具体事件。原始答复、任务号、目录和任职标识都不离开本进程。
    const target=scopeOf(db),versions=plan(db,target)
    const events=db.prepare(`SELECT version,kind,requestId,draftId,at,proof FROM plan_events
      WHERE scope=? AND taskId=? ORDER BY rowid`).all(target.scope,target.taskId)
    const {receipt,answer}=rounds(db,target,versions,events)
    return confirmChain({versions,events,receipt,answer})
  }finally{db.close()}
}

/** 沿原版本证据链独立复算。第五候选起额外记录末尾索引摘要，防止复验时借用同名同包的另一份报告。 */
function checked(id,edition,expected){
  const before=originals(id,edition,expected)
  const proof=inspect(before.records.database)
  if(!equal(before,originals(id,edition,expected)))throw Error('RECEIVE_CHANGED')
  // 原库和已批准样本只在本机内存核实，绝不发布库摘要、凭据、原文、业务编号或路径。
  return {...(edition>=5?{核验索引摘要:before.indexHash}:{}),原结果摘要:before.rawHash,归档结果摘要:before.digest,
    原件前后一致:true,安装登记一致:true,回执次序一致:true,
    原版:1,新版:2,任务计次:2,验证请求:8,正文请求:2,计量一致:true,对照仍等待:2,...proof}
}

/** 原单参入口保持第四候选的批次和输出口径，不再创建、更新或补齐历史记录。 */
export function receiveAudit(id){
  return checked(id,4)
}

/** 对应唯一的实装短号和限定版本。仅第八候选提供预览和一次性保存，未带操作的命令仍限第四候选原批。 */
export function auditRequest(args){
  if(args.length===1)return {...scopeOfBatch(args[0]),op:'original'}
  const [command,id]=args
  if(args.length!==2||!['--check-r4','--check-r5','--check-r6','--check-r7','--check-r8','--preview-r8','--save-r8'].includes(command))throw Error('RECEIVE_ARGS')
  return {...scopeOfBatch(id,Number(command.at(-1))),op:command.slice(2,-3)}
}

/** 对比已保存与本次全量复算结果。第四候选按原格式保留，新候选还须逐字满足归档格式。 */
export function sameAudit(bytes,record,edition){
  if(![4,5,6,7,8].includes(edition)||!equal(parse(bytes),record)||
    edition>=5&&!bytes.equals(Buffer.from(safeJson(record))))throw Error('RECEIVE_DIFFERENT')
}

/** 只有原件、用量、两版、对照组及逐行来源全部核准后才能独占落一份摘要。复查不创建文件，失败不清理现场。 */
function run(args){
  const request=auditRequest(args)
  const {batch,edition,op}=request
  if(op==='original')return receiveAudit(batch)
  // 已归档的核对不可再次签发。原保存命令只允许写入工作区，其余命令保持对独立归档的只读访问。
  if(op==='save'&&lstatSync(request.output,{throwIfNoEntry:false}))throw Error('RECEIVE_EXISTS')
  const base=op==='save'?request.workspace:request.base
  const output=op==='save'?join(base,'组合三只读核对.json'):request.output
  const parent=directory(base)
  if(op==='save'&&lstatSync(output,{throwIfNoEntry:false}))throw Error('RECEIVE_EXISTS')
  // 复查只认已保存的同一批次。先在打开数据库前排除错批，再由底层分别比对归档索引及原报告。
  const compare=op==='check'||op==='preview'&&lstatSync(output,{throwIfNoEntry:false})
  const prior=compare?snapshot(output,4096):null,expected=prior&&parse(prior)
  if(prior&&expected.批次!==batch)throw Error('RECEIVE_SAVED_BATCH')
  const result=checked(batch,edition,expected)
  const record={批次:batch,...result}
  // 不根据缺件自行创建目录或重算写回。即使其他进程此时先行保存，独占创建也不会覆盖。
  if(directory(base)!==parent)throw Error('RECEIVE_PARENT')
  if(prior)sameAudit(prior,record,edition)
  // 预览仍逐件重算，有旧记录时还需完全一致，无记录时仅返回核实结果。
  else if(op==='preview')return result
  else writeFileSync(output,safeJson(record),{flag:'wx'})
  const current=snapshot(output,4096)
  if(directory(base)!==parent||prior&&!current.equals(prior))throw Error('RECEIVE_REPLACED')
  sameAudit(current,record,edition)
  return result
}

// 仅输出内部固定短码和仓内行号。脚本无默认批次，不接受文件路径、其他库或输出目录参数。
if(import.meta.main){
  try{
    console.log(JSON.stringify(run(process.argv.slice(2))))
  }catch(error){
    const position=/w20-receive-audit(?:-proof|-files)?\.mjs:(\d+)/.exec(error.stack??'')
    const reason=/^RECEIVE_[A-Z_]+$/.test(error.message)?error.message:'RECEIVE_STOP'
    console.error(JSON.stringify({已核实:false,原因:reason,行号:Number(position?.[1]??0)}))
    process.exitCode=1
  }
}

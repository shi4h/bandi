import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {basis,history,type Operation} from './authRecords'
import {checkLocal} from './authLocal'
import {local} from './authPolicy'
import {verifyAuthHistory} from './authContext'
import {fingerprint} from './queueRecords'
import {stepSources} from './queueSource'
import {isIsolatedProject} from './queueState'
import {isReviewStore} from './records'
import type {ReviewHost} from './reviewAccess'
import type {Evidence,ReviewBinding} from './reviewRecords'
import type {ReviewSnapshot} from './reviewSnapshot'
import {runExportChecks,runLoginChecks,type ReviewTest} from './reviewChecks'
import {readyEdition,verifyColumns} from './reviewColumns'
import {verifyProjectReceipt,verifyReviewReceipt,type ReviewFile,type ReviewInput} from './reviewSession'

/** 取证号绑定具体需求、两仓快照、任务及本次装配。相同内容重取也不允许自动移植旧测试或复核。 */
export function freshEdition(source:ReviewBinding,version:number,snapshot?:ReviewSnapshot):Evidence {
  const id=randomUUID()
  const stamp=fingerprint([source.target,source.source,id,version,snapshot?.stamp??'本任务模拟登录五分钟'])
  return {id,version,stage:'testing',stamp,createdAt:new Date().toISOString(),snapshot,resolved:{}}
}

/** 效果须有逐次决定、唯一消费和实际回执。成功标签、拒绝原因或另一尝试保存的同名命令都不充当证据。 */
function issued(db:DatabaseSync,row:Operation) {
  const record=db.prepare(`SELECT at FROM auth_decisions WHERE action=? AND choice='allow'`).get(row.id)
  if (row.basis!==basis(row)||!record||!row.consumedAt||record.at!==row.decidedAt||
      row.state!=='succeeded'||!row.receiptId||!row.result?.started||row.result.status!=='succeeded')
    throw Error('REVISION_CONFLICT')
  return {id:row.receiptId,result:row.result}
}

/** 从当前原步骤的写入与测试取得最小受理证据。撤销待批、未决效果或已有反向写入时都不能结束原步骤。 */
export function approvedTest(db:DatabaseSync,source:ReviewBinding) {
  const rows=history(db,{...source.target,stepId:source.developer})
  const writes=rows.filter(row=>row.spec.kind==='write'&&row.state==='succeeded')
  const commands=rows.filter(row=>row.spec.kind==='command'&&row.state==='succeeded')
  if (writes.length!==1||commands.length!==1||rows.some(row=>['unknown','pending','approved','running'].includes(row.state)||
      row.spec.kind==='undo'&&row.state==='succeeded')) return
  const [write]=writes,[command]=commands
  const origin=issued(db,write),receipt=issued(db,command)
  const {result}=receipt
  // 回执必须正好指向本次写入后的完整文件和已核实的程序，不能用只看标题的历史输出覆盖后续编辑。
  if (command.originalId!==write.id||command.originalReceipt!==origin.id||write.context.stamp!==command.context.stamp||
      result.version!==origin.result.version||result.before!==origin.result.after||result.exitCode!==0||
      result.output!=='字段顺序正确'||command.spec.version!==origin.result.version) throw Error('OUTCOME_UNKNOWN')
  const test:ReviewTest={attemptId:receipt.id,source:'approved',startedAt:result.startedAt,finishedAt:result.finishedAt,
    checks:[{name:'columns',passed:true,observed:result.output}]}
  return {approval:{write:origin.id,command:receipt.id},test,command,write}
}

/** 交付页和实际准备都用本次读取的两份回执重验现场。源变化只允许重新比较，不把旧结果自动附给新内容。 */
export function validateApproval(host:ReviewHost,proof:ReturnType<typeof approvedTest>) {
  if (!proof) throw Error('REVISION_CONFLICT')
  const {command}=proof
  verifyAuthHistory(host.db,host.home,command.context)
  checkLocal(local(host.home,command.context),command.spec)
  return proof
}

/** 重新交接使用精确白名单清单。仓库凭据、物理路径、原会话、工作区其他行和上版处理意见都不进入模拟会话。 */
function exportInput(snapshot:ReviewSnapshot) {
  const files:ReviewFile[]=[]
  for (const repo of snapshot.repos) {
    for (const file of repo.files) {
      // 文件名在独立收件时还须通过严格的枚举与仓库关系核查，不能将未知路径变成一段自由文字。
      files.push({repo:repo.name,base:repo.head,name:file.path as ReviewFile['name'],hash:file.version})
    }
  }
  const [front,service]=snapshot.repos
  const patch=front.files[0].content,agreement=service.files[0].content
  const sample=front.files.find(file=>file.kind==='add')
  return {kind:'export' as const,files,patch,agreement,...(sample?{caseText:sample.content}:{})}
}

/** 显式运行固定的内存样本，不派发外部命令。导出测试从所见差异取首行，不能直接把预期值当作观察结果。 */
export function testCurrent(source:ReviewBinding,row:Evidence) {
  if (source.kind==='login') return runLoginChecks(5)
  if (!row.snapshot) throw Error('SOURCE_CHANGED')
  const {patch,caseText}=exportInput(row.snapshot)
  const header=patch.split('\n').find(line=>line.startsWith('+'))?.slice(1)
  if (!header) throw Error('SOURCE_CHANGED')
  return runExportChecks(header,caseText)
}

/** 构造本次收件唯一允许的字段。重新核验时从同一保存版构造，测试未运行或串换尝试都拒绝。 */
export function handoff(source:ReviewBinding,row:Evidence):ReviewInput {
  const {target,developerPost:developerId,reviewerPost:reviewerId}=source
  const {version,stamp:sourceStamp,testStamp,test,snapshot}=row
  if (!test||testStamp!==sourceStamp||!test.checks.length||test.checks.some(item=>!item.passed))
    throw Error('REVISION_CONFLICT')
  const base={scopeId:target.scopeId,taskId:target.taskId,planVersion:target.version,version,
    developerId,reviewerId,sourceStamp,testStamp,test}
  // 登录独立收件只带本版五分钟规则，旧十分钟观察只供用户对照。
  if (source.kind==='login') return {...base,kind:'login',minutes:5}
  if (!snapshot) throw Error('SOURCE_CHANGED')
  return {...base,...exportInput(snapshot)}
}

/** 按原分工、实际步骤和队列尝试查证登记、终态、起止和计量，返回本机会话以绑定独立复核回执。 */
function completed(db:DatabaseSync,source:ReviewBinding,step:string,id?:string) {
  if (!id) throw Error('OUTCOME_UNKNOWN')
  // 仅查终态和额度曾使原登记丢失或错回合的证据仍可验收。开发和复核均在领取时登记，同一尝试必须逐项吻合。
  const proof=db.prepare(`SELECT a.threadId,q.source,q.body FROM queue_attempts a JOIN queue_items q ON q.id=a.itemId
    JOIN queue_calls c ON c.attemptId=a.id AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane
    JOIN plan_sample_attempts p ON p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId
      AND p.scope=q.scope AND p.taskId=q.taskId AND p.step=q.step
    -- 退回后成果版可能高于分工版。此处比对的是领取时队列来源、原登记与已确认分工，不能用成果版替代。
    WHERE q.scope=? AND q.taskId=? AND q.step=? AND a.id=? AND q.attemptId=a.id AND q.state='done'
      AND p.version=? AND p.version=CASE WHEN json_valid(q.source) THEN json_extract(q.source,'$.version') END
      AND a.startedAt IS NOT NULL AND a.endedAt>=a.startedAt AND a.state='done' AND c.state='ended'`)
    .get(source.target.scopeId,source.target.taskId,step,id,source.target.version)
  if (!proof) throw Error('OUTCOME_UNKNOWN')
  // 只查分工版会漏过签收后替换队列引擎的情况。受控交接从首版开发到最终验收都要比对完整原始来源。
  if (isIsolatedProject(db)) {
    const planned=stepSources(db,source.target.scopeId,source.target.taskId).find(item=>item.step===step)
    if (!planned||proof.body!==planned.input||!isDeepStrictEqual(JSON.parse(String(proof.source)),planned))
      throw Error('OUTCOME_UNKNOWN')
  }
  return String(proof.threadId)
}

/** 交接前先核对本次开发测试，决定时再次核对。模拟用例与外部命令各有自己的实际调用依据。 */
export function verifyTest(db:DatabaseSync,source:ReviewBinding,row:Evidence) {
  if (!row.test||row.testStamp!==row.stamp) throw Error('REVISION_CONFLICT')
  // 兼顾交接前、在途和签收三处核验。分段处理时缺少本版 01 决定，真实复核同样没有启动资格。
  verifyColumns(db,source,row)
  if (row.approval) {
    const proof=approvedTest(db,source)
    if (!proof||!isDeepStrictEqual(proof.approval,row.approval)||!isDeepStrictEqual(proof.test,row.test))
      throw Error('OUTCOME_UNKNOWN')
    return completed(db,source,source.developer,proof.command.context.attemptId)
  }
  // 模拟回执存在而开发终态或消费凭据丢失时，也不能用已收到的复核结论替代开发证据。
  if (row.test.source!=='memory') throw Error('OUTCOME_UNKNOWN')
  completed(db,source,source.developer,row.testAttempt)
}

/** 仅对专用二版按落账先后还原本人核对与提交。顺序由本人选择，时间可相同，不能按编号排序重建旧决定。 */
function projectDecisions(row:Evidence,reviewed:Evidence,events:Record<string,unknown>[]) {
  let current=reviewed
  for (const event of events) {
    // 原先只验证交接时的记录，后续事件缺失或被替换仍可能放行验收。每一项须紧接当时实际看到的前一版。
    if (current.stage!=='reviewed'||event.prior!==fingerprint(current)) throw Error('OUTCOME_UNKNOWN')
    const item=event.item
    if (event.op==='resolve') {
      if ((item!=='01'&&item!=='02')||current.resolved[item]||!row.resolved[item]) throw Error('OUTCOME_UNKNOWN')
      current={...current,resolved:{...current.resolved,[item]:row.resolved[item]}}
    } else {
      // 提交是两条意见均已核对之后的独立决定，不能挂在某一项上或借用之后的验收时间。
      if (event.op!=='submit'||item!==null||!current.resolved['01']||!current.resolved['02']||!row.submittedAt)
        throw Error('OUTCOME_UNKNOWN')
      current={...current,stage:'submitted',submittedAt:row.submittedAt}
    }
    if (event.result!==fingerprint(current)) throw Error('OUTCOME_UNKNOWN')
  }
  // 最后一项丢失时，前面的事件仍可首尾相接。再对照封存状态，不能据此补写事件或重新发送。
  if (!isDeepStrictEqual(current.resolved,row.resolved)||current.submittedAt!==row.submittedAt||
      (row.stage==='submitted'||row.stage==='accepted')&&!current.submittedAt) throw Error('OUTCOME_UNKNOWN')
}

/** 仅 W17 原生收件按补测、交接和后续决定核对前后依据。普通复核仍沿用原回执校验，不要求补录或改写历史。 */
function projectEvents(db:DatabaseSync,row:Evidence) {
  const {session,attemptId}=row,ready=readyEdition(row)
  const reviewed:Evidence={...ready,stage:'reviewed',session,attemptId}
  // 旧链交接前无本人核对。分段链须先精确匹配已独立查验的首项，再从补测开始核对后续事件。
  const events=db.prepare(`SELECT op,item,prior,result FROM review_events
    WHERE edition=? AND op IN ('test','handoff','resolve','submit') ORDER BY rowid`).all(row.id)
  if(row.columns) {
    const first=events.shift()
    if(first?.op!=='resolve'||first.item!=='01'||first.result!==events[0]?.prior)throw Error('OUTCOME_UNKNOWN')
  }
  const [test,receipt,...decisions]=events
  if (test?.op!=='test'||test.item!==null||test.result!==fingerprint(ready)||receipt?.op!=='handoff'||
      receipt.item!==null||receipt.prior!==test.result||receipt.result!==fingerprint(reviewed))
    throw Error('OUTCOME_UNKNOWN')
  projectDecisions(row,reviewed,decisions)
}

/** 本人核对前反查测试、尝试和会话。受控双仓只能使用本次原生复核回执，普通演练依旧验证原模拟记录。 */
export function verifyEvidence(db:DatabaseSync,source:ReviewBinding,row:Evidence) {
  verifyTest(db,source,row)
  if (!row.session||!row.attemptId) throw Error('REVISION_CONFLICT')
  const input=handoff(source,row)
  if (source.origin==='project'||isIsolatedProject(db)) {
    // 真实回执不走模拟复算，独立核对尝试、线程、两项原生意见与交接事件。
    if (source.origin!=='project'||!isIsolatedProject(db)||!isReviewStore(db)) throw Error('SCOPE_DENIED')
    const thread=completed(db,source,source.reviewer,row.attemptId)
    if (!verifyProjectReceipt(input,row.session,row.attemptId,thread)) throw Error('REVISION_CONFLICT')
    return projectEvents(db,row)
  }
  if (!verifyReviewReceipt(input,row.session)) throw Error('REVISION_CONFLICT')
  completed(db,source,source.reviewer,row.attemptId)
}

import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import type {ReadingCommand} from '../shared/queue'
import {record} from './planWork'
import {atomic,fingerprint,itemOf,type Item} from './queueRecords'
import {hasReceipts,receiptStamp,receiptText} from './queueReadingReceipt'
import {checkSource,confirmedPlan,type QueueSource} from './queueSource'

type Target={scope:string,taskId:string,draftId:string}
type Saved=Target&{original:string,proof:string,review:string,mapping:string,botId:string,version:number,call:string,
  answer:string,stamp:string,itemId:string,lane:string,source:string,received:string}
type Current=Target&{version:number,review:string,mapping:string,confirmed:string}

/** 连接原任务、原稿、实际签收及已核销的无目录调用。迟到答复、跨版本事件或换过的任职均不提供依据。 */
function signed(db:DatabaseSync,target:Target) {
  const {scope,taskId,draftId}=target
  const row=db.prepare(`SELECT r.scope,r.taskId,r.draftId,r.version,r.requestId AS original,r.proof,v.review,v.mapping,
    p.botId,a.call,a.answer,a.stamp,a.itemId,i.lane,i.source,e.proof AS received
    FROM plan_events r JOIN plan_versions v ON v.scope=r.scope AND v.taskId=r.taskId AND v.version=r.version
    JOIN queue_read_receipts a ON a.draftId=r.draftId AND a.original=r.requestId AND a.answer IS NOT NULL
    JOIN queue_items i ON i.id=a.itemId AND i.scope=r.scope AND i.taskId=r.taskId AND i.attemptId IS NULL
    JOIN org_posts p ON p.scope=i.scope AND p.id=json_extract(i.source,'$.postId') AND p.active=1
      AND p.permission=json_extract(i.source,'$.permission')
    JOIN queue_calls c ON c.attemptId=a.call AND c.scope=r.scope AND c.taskId=r.taskId AND c.sessionId=i.lane
      AND c.paths='[]' AND c.state='ended'
    JOIN plan_events e ON e.scope=r.scope AND e.taskId=r.taskId AND e.draftId=r.draftId AND e.version=r.version
      AND e.kind='received' AND e.rowid>r.rowid
    WHERE r.scope=? AND r.taskId=? AND r.draftId=? AND r.kind='recorded'`).get(scope,taskId,draftId) as Saved|undefined
  if(!row)return
  const source:QueueSource=JSON.parse(row.source)
  const {original,itemId,stamp,call}=row
  // 签收文字、原方案和执行者签名都须与计量绑定，不能只查到一条 received 就算通过。
  if(receiptStamp(row,{id:itemId,lane:row.lane,source})!==stamp||
    receiptText(stamp,JSON.parse(row.proof).body).answer!==row.answer||
    !isDeepStrictEqual(JSON.parse(row.received),{origin:'readonly',original,itemId,stamp,call}))return
  return {row,source}
}

/** 只认明确约定的逐行纯文字成果，原清单和本次补充按行各有唯一出处。任意解释、缺行或增删都不算通过。 */
function compareLines(saved:Saved,current:Current,item:Item,text:string) {
  const old=confirmedPlan(saved),next=confirmedPlan(current)
  const previous=old.review.snapshot.form,form=next.review.snapshot.form
  const {body}=JSON.parse(saved.proof)
  const [key]=old.review.order
  if(old.review.order.length!==1||next.review.order.length!==1||next.review.order[0]!==key||
    next.ids.get(key)!==item.step||previous.goal!==form.goal||previous.deliveryId!==form.deliveryId)return
  // 仅允许在原规则后新增本次补充，其他步骤配置、独立复核、验收用语变化均不套用这一自动比对方式。
  const first=previous.steps[0]
  if(!isDeepStrictEqual(form.steps[0],{...first,input:first.input+'\n'+body})||!previous.acceptance.startsWith('逐行原文\n')||
    form.acceptance!==previous.acceptance+'\n'+body)return
  const lines=form.acceptance.split('\n').slice(1)
  const from=previous.acceptance.split('\n').length-1
  if(!from||!lines.every(line=>line&&line===line.trim())||new Set(lines).size!==lines.length)return
  // 行号从第一条验收原文开始，校验包含全部行且无附加文本。每项只保留关联编号与摘要，不复制业务正文。
  if(!item.body.endsWith('\n'+lines.join('\n'))||text!==lines.join('\n'))return
  return lines.map((line,index)=>({line:index+1,source:index<from?'base':'supplement',
    position:index<from?index+1:index-from+1,digest:fingerprint(line)}))
}

/** 本版正式确认须晚于原版签收，并仍是当前方案。修订后或缺失新版核对依据时不能带出旧版通过标记。 */
function included(db:DatabaseSync,saved:Saved) {
  const row=db.prepare(`SELECT v.scope,v.taskId,v.version,v.draftId,v.review,v.mapping,v.requestId AS confirmed,
    i.proof FROM plan_versions v JOIN plan_events i ON i.scope=v.scope AND i.taskId=v.taskId AND i.draftId=v.draftId
      AND i.version=v.version AND i.requestId=v.requestId AND i.kind='included'
    JOIN plan_events s ON s.scope=i.scope AND s.taskId=i.taskId AND s.draftId=i.draftId AND s.kind='received' AND s.rowid<i.rowid
    WHERE v.scope=? AND v.taskId=? AND v.draftId=? AND v.version=?
    AND NOT EXISTS(SELECT 1 FROM plan_versions n WHERE n.scope=v.scope AND n.taskId=v.taskId AND n.version>v.version)`)
    .get(saved.scope,saved.taskId,saved.draftId,saved.version+1) as Current&{proof:string}|undefined
  if(!row)return
  const proof=JSON.parse(row.proof)
  if(proof.original!==saved.original||proof.baseVersion!==saved.version||
    !isDeepStrictEqual(proof.supplement,JSON.parse(saved.proof)))return
  return row
}

/** 沿当前工作、已结算的实际只读尝试及本地原答复取证。不能仅凭界面答复、同号任务或本地重放视为成果。 */
function outcome(db:DatabaseSync,link:NonNullable<ReturnType<typeof signed>>) {
  const {row:saved,source}=link
  const current=included(db,saved)
  if(!current)return
  const plan=confirmedPlan(current)
  const step=plan.ids.get(plan.review.order[0])
  if(!step)return
  const result=db.prepare(`SELECT i.id,r.text,r.stamp FROM queue_live i
    JOIN queue_attempts a ON a.itemId=i.id AND a.id=i.attemptId AND a.state='done' AND a.startedAt IS NOT NULL AND a.endedAt IS NOT NULL
    JOIN queue_read_answers r ON r.attemptId=a.id
    JOIN queue_calls c ON c.attemptId=a.id AND c.scope=i.scope AND c.taskId=i.taskId AND c.sessionId=i.lane
      AND c.paths='[]' AND c.state='ended'
    WHERE i.scope=? AND i.taskId=? AND i.step=? AND i.state='done' AND i.workState='done'
      AND NOT EXISTS(SELECT 1 FROM queue_items p WHERE p.scope=i.scope AND p.step=i.step AND p.ordinal<i.ordinal)`)
    .get(current.scope,current.taskId,step)
  if(!result)return
  const item=itemOf(db,String(result.id),current.scope)
  const next=item.source
  checkSource(db,next,false)
  // 逐行核验不允许把另一任职或另一权限版本的成果补在原签收上。旧步骤签收与新版文字必须是两次独立计量。
  if(next.postId!==source.postId||next.permission!==source.permission||next.version!==current.version||next.engine!=='Codex'||
    item.body!==next.input||next.paths.length||item.approvalId||item.attemptId===saved.call||
    result.stamp!==fingerprint([next.stamp,saved.botId,step,item.id]))return
  const lines=compareLines(saved,current,item,String(result.text))
  if(!lines)return
  const proof={origin:'readonly',original:saved.original,call:saved.call,confirmed:current.confirmed,itemId:item.id,
    attemptId:item.attemptId,stamp:result.stamp,answer:fingerprint(result.text),lines}
  // 本机通过凭据只能在本人点按后生成，后续详情页每次重新计算，不从历史摘要单独推断。
  const prior=db.prepare(`SELECT x.proof FROM plan_events x JOIN plan_events i ON i.scope=x.scope AND i.taskId=x.taskId
    AND i.draftId=x.draftId AND i.kind='included' AND i.rowid<x.rowid
    WHERE x.scope=? AND x.taskId=? AND x.version=? AND x.draftId=? AND x.kind='verified'`)
    .get(current.scope,current.taskId,current.version,current.draftId)
  if(prior&&!isDeepStrictEqual(proof,JSON.parse(String(prior.proof))))return
  return {current,proof,passed:!!prior}
}

/** 从队列原答复打开本地核验。查看时只给出条数和核对票据，另行决定时在同一写事务重查各行后保存。 */
export function lineResult(db:DatabaseSync,command:ReadingCommand) {
  if(!hasReceipts(db))return
  const {decision}=command
  const check=decision.action==='checkLines'
  const run=()=>{
    const item=itemOf(db,command.itemId,command.scopeId)
    if(!item.taskId||item.state!=='done')return
    const row=db.prepare('SELECT draftId FROM plan_versions WHERE scope=? AND taskId=? AND version=?')
      .get(item.scope,item.taskId,item.source.version)
    const link=row&&signed(db,{scope:item.scope,taskId:item.taskId,draftId:String(row.draftId)})
    const facts=link&&outcome(db,link)
    if(!facts||facts.proof.itemId!==item.id)return
    // 本次核对只依赖原业务记录。缺项或换件时保持原状态，不扣款、不请求外部引擎。
    const {proof,current,passed}=facts
    const count=proof.lines.length,ticket=fingerprint(proof)
    if(passed)return {count,passed}
    if(decision.action!=='checkLines')return {count,passed,ticket}
    if(decision.ticket!==ticket)throw Error('REVISION_CONFLICT')
    const {taskId,version,draftId}=current
    record(db,item.scope,{taskId,draftId,baseVersion:version,requestId:randomUUID()},
      {kind:'verified',detail:'仅规则原文 '+count+' 行逐项一致，未核验程序行为或开发交付。',proof})
    return {count,passed:true}
  }
  return check?atomic(db,run):run()
}

/** 每次重读原任务进度都复查两段只读证明。缺表、失权或异常时不能覆盖其他来源，更不能抹去本地纳入事实。 */
export function readingProgress(db:DatabaseSync,target:Target) {
  try {
    if(!hasReceipts(db))return
    const link=signed(db,target)
    if(!link)return
    const facts=outcome(db,link)
    return {received:true,verified:facts?.passed===true}
  }catch{return}
}

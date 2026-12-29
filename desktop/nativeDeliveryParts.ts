import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {DeliveryPart,DeliveryTarget} from '../shared/nativeDelivery'
import type {QueueSource} from './queueSource'
import {checkSource} from './queueSource'
import {digest} from './checkoutGitScope'
import {deliveryPlan,outstandingIssues} from './nativeDeliveryAccess'
import type {Edition} from './nativeDeliveryRecords'

type Plan=ReturnType<typeof deliveryPlan>
type Execution={
  step:string;attemptId:string;engine:string;model:string;input:string;answer:string;source:string;version:number
  tokens:number|null;submittedAt:string|null;startedAt:string|null;firstAt:string|null;endedAt:string|null
}
export type Results={parts:DeliveryPart[];latest:string;stamp:string}

/** 收集每个有效工作步骤的真实结果，少一条也不做整版提交。领取、终态和计量必须是同一尝试，不接受文字自报。 */
export function deliveryResults(db:DatabaseSync,target:DeliveryTarget,plan:Plan):Results|undefined {
  const {scopeId,taskId,version}=target
  const hasLog=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='native_run_log'").get()
  if(!hasLog)return
  const rows=db.prepare(`SELECT q.step,q.attemptId,q.source,l.engine,l.model,l.input,l.answer,l.version,l.tokens,
      l.submitted_at AS submittedAt,l.started_at AS startedAt,l.first_at AS firstAt,l.ended_at AS endedAt
    FROM queue_live q JOIN queue_attempts a ON a.itemId=q.id AND a.id=q.attemptId
    JOIN queue_calls c ON c.attemptId=q.attemptId AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane
    JOIN native_run_log l ON l.item_id=q.id AND l.attempt_id=q.attemptId AND l.step=q.step
      AND l.scope_id=q.scope AND l.task_id=q.taskId AND l.version=json_extract(q.source,'$.version')
    WHERE q.scope=? AND q.taskId=? AND q.state='done' AND q.workState='done' AND q.body=json_extract(q.source,'$.input')
      AND json_extract(q.source,'$.follow') IS NULL
      AND a.state='done' AND a.startedAt IS NOT NULL AND a.endedAt IS NOT NULL AND c.state='ended' AND l.state='done'
    ORDER BY q.ordinal`).all(scopeId,taskId) as Execution[]
  // 同文追问与原步骤可能内容完全一致，须按上面的只读追问标记排除。旧分支只能按当前同一工作编号沿用。
  const latest=rows.filter(row=>row.version===version).at(-1)
  const required=rows.filter(row=>plan.steps.some(step=>step.id===row.step))
  if(!latest||!required.includes(latest)||!plan.steps.every(step=>required.filter(row=>row.step===step.id).length===1))return
  const parts:DeliveryPart[]=[]
  for(const row of required) {
    const source=JSON.parse(row.source) as QueueSource
    const step=plan.steps.find(step=>step.id===row.step)
    if(!step||step.postId!==source.postId||source.engine!==row.engine||source.scope!==scopeId||
      source.taskId!==taskId||source.step!==row.step||!row.answer?.trim()||!row.input?.trim()||
      !row.submittedAt||!row.startedAt||!row.endedAt)return
    // 验收决定前重验原件与授权，写事务内只核对同一份数据库快照，避免持锁启动 Git 或等待磁盘。
    checkSource(db,source,!db.isTransaction)
    parts.push({step:row.step,title:step.title,executor:source.executor,attemptId:row.attemptId,engine:row.engine,
      model:row.model,input:row.input,answer:row.answer,tokens:row.tokens??undefined,submittedAt:row.submittedAt??undefined,
      startedAt:row.startedAt??undefined,firstAt:row.firstAt??undefined,endedAt:row.endedAt})
  }
  return {parts,latest:latest.attemptId,stamp:digest(JSON.stringify(parts))}
}

/** 对正文类任务建立待核对的版本。研发分工必须走真实操作、测试和复核链，不得因已有文字答复绕过专用证据。 */
export function collectDelivery(db:DatabaseSync,target:DeliveryTarget,plan:Plan,results:Results,prior?:Edition):Edition {
  if(plan.steps.some(step=>step.skill==='代码开发')||!results.parts.length||prior&&prior.target.version>=target.version)
    throw Error('REVISION_CONFLICT')
  const first=results.parts[0]
  // 沿用同一份版本、退回及验收记录，无文件的任务不发放撤销凭证，也不向其他执行者转交旧聊天。
  return {target,developer:first.step,rootId:'',path:'',priorText:'',nextText:'',priorStamp:'',itemId:'',
    inventory:'',git:'',reviewRequired:false,view:{id:randomUUID(),version:target.version,number:(prior?.view.number??0)+1,
      stage:'ready',owner:plan.owner.name,writer:first.executor,createdAt:new Date().toISOString(),patch:'',rootName:'',
      head:'',before:'',after:results.stamp,attemptId:results.latest,parts:results.parts,issues:outstandingIssues(db,prior)}}
}

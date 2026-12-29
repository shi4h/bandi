import type {DatabaseSync} from 'node:sqlite'
import type {Job} from '../shared/agent'
import type {PlanAnswer} from '../shared/plan'
import {fingerprint} from './queueRecords'
import {isNativeWorkStore} from './records'

/** 只按当前个人主会话核对本地回合。回答、回合、计量任一未完成，或已切换聊天，都不能新建或打开引用。 */
function managerAnswer(db:DatabaseSync,jobId:string,personal:string) {
  if(!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const row=db.prepare(`SELECT j.project,j.body FROM local_projects.jobs j
    JOIN chats c ON c.scope=j.scope AND c.id=j.project AND c.title='主会话'
    JOIN last_view v ON v.scope=c.scope AND v.chat=c.id
    JOIN queue_calls q ON q.scope=j.scope AND q.attemptId=j.id AND q.sessionId=('manager:'||j.project)
    WHERE j.scope=? AND j.id=? AND j.running=0 AND q.state='ended' AND q.taskId IS NULL`).get(personal,jobId)
  if(!row)throw Error('SCOPE_DENIED')
  // 只投影本人点选的问答。不传日志、前一题、客户端路径、内存引用票或任何执行能力。
  const job:Job=JSON.parse(String(row.body))
  if(job.id!==jobId||!job.manager||job.origin!==row.project||job.project!==row.project||job.taskId||
    job.state!=='ended'||job.meter?.state!=='ended'||!job.output.trim()||!job.question.trim())throw Error('SOURCE_CHANGED')
  const value={question:job.question,answer:job.output,engine:job.engine}
  return {value,proof:fingerprint([jobId,personal,job.origin,value])}
}

/** 用户按原答生成草案时，在同一拆单事务中保存关系。改写过的输入不得被标注为原答。 */
export function recordManagerAnswer(db:DatabaseSync,batch:string,jobId:string){
  const row=db.prepare('SELECT message,personal FROM plan_batches WHERE requestId=?').get(batch)
  if(!db.isTransaction||!row)throw Error('SCOPE_DENIED')
  const {value,proof}=managerAnswer(db,jobId,String(row.personal))
  if(row.message!==value.answer.trim())throw Error('SOURCE_CHANGED')
  db.prepare('INSERT INTO plan_manager_sources(batch,job,proof) VALUES(?,?,?)').run(batch,jobId,proof)
}

// 首版的正式任务号来自分工版本。变更、换任或改派后的可编辑正文不能把本人带到另一条问答。
const fromTask=` FROM plan_manager_sources s JOIN plan_drafts d ON d.batch=s.batch AND d.status='confirmed'
  JOIN plan_versions v ON v.scope=d.scope AND v.draftId=d.draftId AND v.version=1
  JOIN plan_batches b ON b.requestId=s.batch JOIN org_scopes p ON p.id=b.personal AND p.kind='personal'`

/** 只有主会话本人列表获得可回看的原任务编号。范围内列表、承接人和执行器不取得任何个人关联。 */
export function originTasks(db:DatabaseSync,scopeId?:string){
  if(scopeId||!isNativeWorkStore(db))return
  const found=db.prepare('SELECT v.taskId'+fromTask).all()
  return found.length?found.map(row=>String(row.taskId)):undefined
}

/** 本地只读回看。任务号码不唯一或旧答复在落库后发生变化，都必须回原记录核实而非显示相似问答。 */
export function readManagerAnswer(db:DatabaseSync,taskId:string):NonNullable<PlanAnswer['original']>{
  if(!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const rows=db.prepare('SELECT b.personal,b.message,s.job,s.proof'+fromTask+' WHERE v.taskId=? LIMIT 2').all(taskId)
  if(rows.length!==1)throw Error('SCOPE_DENIED')
  const [row]=rows
  const {value,proof}=managerAnswer(db,String(row.job),String(row.personal))
  if(proof!==row.proof||row.message!==value.answer.trim())throw Error('SOURCE_CHANGED')
  return value
}

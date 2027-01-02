import type {DatabaseSync} from 'node:sqlite'
import {historyText,type AgentCommand,type AgentTask,type Job} from '../shared/agent'

type ListCmd=Extract<AgentCommand,{kind:'list'}>
type HistoryParams={
  db:DatabaseSync
  scope:string
  chatId:string
  stateProject:boolean
  cmd:ListCmd
  related?:string
  tasks?:AgentTask[]
  active:ReadonlyMap<string,{job:Job}>
  redact:(job:Job)=>Job
}

/** 按 status（状态筛选）判断 job（Job）是否命中。 */
function matchesStatus(job:Job,status:ListCmd['status']) {
  if(!status||status==='all')return true
  if(status==='failed')return ['failed','attention','interrupted','stopped','cancelled'].includes(job.state)
  if(status==='running')return job.state==='running'||job.state==='queued'||job.state==='paused'||job.approvals.length>0
  return job.state==='ended'
}

/** 用脱敏后的文本匹配 term（小写关键词），避免敏感凭据被搜索侧信道命中。 */
function matchesQuery(job:Job,task:AgentTask|undefined,term:string) {
  const fields=[
    job.name,
    task?.title,
    task?.displayTitle,
    job.question,
    job.output,
    job.error,
    job.role,job.actor?.name,job.actor?.botId,
    job.engine,
    job.model,
    ...(job.replies?.flatMap(reply=>[reply.role,reply.engine,reply.model,reply.actor?.name,reply.actor?.botId])??[])
  ]
  return fields.some(value=>value&&historyText(value).toLowerCase().includes(term))
}

/** 从 local_projects.jobs 查询符合条件的回合页，支持按项目索引过滤、状态筛选与脱敏关键词真搜索。 */
export function queryJobPage(params:HistoryParams):{jobs:Job[];older?:number} {
  const {db,scope,chatId,stateProject,cmd,related,tasks,active,redact}=params
  const filter=stateProject?chatId:cmd.history&&cmd.project?cmd.project:null
  const taskId=cmd.taskId??null
  const before=cmd.before??Number.MAX_SAFE_INTEGER
  const term=cmd.history?cmd.query?.trim().toLowerCase()??'':''
  const status=cmd.history?cmd.status:'all'
  // 受理前的归属判断只登记恢复依据，失联后才作为需核实的记录展示。
  const baseSql=`SELECT seq,id,body FROM local_projects.jobs j WHERE scope=? AND (? IS NULL OR project=?)
    AND (j.running=0 OR json_extract(j.body,'$.routing') IS NOT 1)
    AND (j.project=? OR EXISTS(SELECT 1 FROM local_projects.folders f WHERE f.scope=j.scope AND f.chat=j.project AND f.path IS NOT NULL))`
    +(taskId?" AND json_extract(body,'$.taskId') IN (?,?) ":'')+' AND seq<? ORDER BY seq DESC LIMIT ?'

  if(!term&&(!status||status==='all')) {
    const rows=db.prepare(baseSql).all(scope,filter,filter,chatId,...(taskId?[taskId,related??null]:[]),before,16)
    const jobs=rows.slice(0,15).map(row=>active.get(String(row.id))?.job??redact(JSON.parse(String(row.body))))
    return {jobs,older:rows.length>15?Number(rows[14].seq):undefined}
  }

  const byTask=new Map<string,AgentTask>()
  for(const task of tasks??[]) {
    byTask.set(task.id,task)
    if(task.relatedTaskId)byTask.set(task.relatedTaskId,task)
  }
  const stmt=db.prepare(baseSql)
  const matched:{seq:number;job:Job}[]=[]
  let cursor=before
  let scanned=0
  const maxScan=1000
  const batchSize=80
  while(matched.length<16&&scanned<maxScan) {
    const rows=stmt.all(scope,filter,filter,chatId,...(taskId?[taskId,related??null]:[]),cursor,batchSize)
    if(!rows.length)break
    for(const row of rows) {
      scanned++
      cursor=Number(row.seq)
      const job=active.get(String(row.id))?.job??redact(JSON.parse(String(row.body)))
      if(!matchesStatus(job,status))continue
      const task=job.taskId?byTask.get(job.taskId):undefined
      if(term&&!matchesQuery(job,task,term))continue
      matched.push({seq:cursor,job})
      if(matched.length>=16)break
    }
    if(rows.length<batchSize)break
  }
  return {
    jobs:matched.slice(0,15).map(entry=>entry.job),
    older:matched.length>15?matched[14].seq:undefined
  }
}

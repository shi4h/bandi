import type {DatabaseSync} from 'node:sqlite'
import type {PlanBatchPart,PlanEntry,PlanProgress,PlanTask} from '../shared/plan'
import {requiredStarts} from './planWork'
import {loginProgress} from './loginForm'
import {readingProgress} from './queueReadingLines'
import {isNativeWorkStore} from './records'
import {nativeChangeProgress} from './nativeQueueChanges'

/** 只查本机主会话本人最近一次拆单。传入原文时只匹配相同原文，未获明确选择的分句、正文及项目设置不回传。 */
export function lastBatch(db:DatabaseSync,message?:string):PlanBatchPart[]|undefined {
  const batch=db.prepare(`SELECT b.requestId FROM plan_batches b JOIN org_scopes s ON s.id=b.personal
    JOIN plan_receipts r ON r.requestId=b.requestId AND r.scope=b.personal
    WHERE s.kind='personal' AND (? IS NULL OR b.message=?) ORDER BY b.rowid DESC LIMIT 1`).get(message??null,message??null)
  if(!batch)return
  // 首版确认时草案上的任务编号仍可能为空，只认正式版本记录。取消项不能根据同名目标重新关联其他任务。
  const rows=db.prepare(`SELECT d.part AS position,d.scope AS scopeId,d.draftId,d.status,v.taskId
    FROM plan_drafts d LEFT JOIN plan_versions v ON v.scope=d.scope AND v.draftId=d.draftId AND v.version=1
    WHERE d.batch=? ORDER BY d.part`).all(batch.requestId)
  return rows.map(row=>({index:Number(row.position),scopeId:String(row.scopeId),draftId:String(row.draftId),
    status:row.status as PlanBatchPart['status'],...(row.status==='confirmed'&&row.taskId?{taskId:String(row.taskId)}:{})}))
}

type Event={scope:string,taskId:string,draftId:string,version:number,kind:string,proof:string,entry:PlanEntry,
  source:number,simulation:number,reading:number,native:number}

/** 按原项目、任务、草案和登记请求逐一核对每段依据，不能从文字相似、另一份补充或新版本推断执行者已接收。 */
function evidence(db:DatabaseSync,row:Event,events:Event[]):PlanProgress {
  const started=requiredStarts(db,row.scope,row.taskId,row.proof).length>0
  const group=events.filter(item=>item.version===row.version)
  const received=group.find(item=>item.kind==='received')
  const rejected=group.some(item=>item.kind==='rejected')
  const native=isNativeWorkStore(db)
  const stopped=group.some(item=>item.kind==='stopped'&&(native?item.native:item.source||item.simulation))
  // 真实受控回合与模拟回执分开。即使未启动，只有用户单独确认、正式版本保存后才有纳入事实。
  const result:PlanProgress={entry:row.entry,version:row.version,started,stopped,rejected}
  // 正式工作由本人确认纳入之后才发送新版。沿用原版查询会漏掉真正的签收，也会把旧演练错算进来。
  if(native){
    const revision=events.find(item=>item.kind==='included'&&item.version>row.version)
    if(rejected||!revision)return result
    result.included=revision.version
    // 同一补充的签收与验收分别向原始尝试和本版交付求证，缺少某项时仅展示已核实的事实。
    const evidence=nativeChangeProgress(db,{scopeId:row.scope,taskId:row.taskId,version:revision.version},row.draftId)
    if(evidence?.received&&events.some(item=>item.kind==='received'&&item.version===revision.version&&item.native))
      result.received='native'
    if(evidence?.verified)result.verified='native'
    return result
  }
  // 独立签收归原版，逐行核验归正式新版。真实结果必须可从服务原件复算，不能只认事件名。
  const reading=received?.reading?readingProgress(db,row):undefined
  if(received?.source)result.received='project'
  else if(received?.simulation)result.received='sample'
  else if(reading?.received)result.received='readonly'
  if(rejected)return result
  const included=events.find(item=>item.kind==='included'&&item.version>row.version)
  if(!included)return result
  result.included=included.version
  // 核验项目表单时须重查实际原件。通用模拟事件不能代替这份证据，旧库缺同一次主机资格时仅供历史回查。
  const login=loginProgress(db,{scope:row.scope,taskId:row.taskId,version:included.version})
  if(login)result.loginTrial=login
  if(login?.passed||events.some(item=>item.kind==='verified'&&item.version===included.version&&item.simulation))
    result.verified='sample'
  else if(reading?.verified)result.verified='readonly'
  return result
}

/** 给当前允许查看的工作卡补充最新一条要求的进度。项目列表只查本项目，输出不包含任何补充原文或凭据。 */
export function withProgress(db:DatabaseSync,tasks:PlanTask[],scopeId?:string):PlanTask[] {
  if(!tasks.length)return tasks
  const sql=`WITH latest AS (
      SELECT max(rowid) AS id FROM plan_events WHERE kind='recorded' AND (? IS NULL OR scope=?) GROUP BY scope,taskId
    ) SELECT r.scope,r.taskId,r.draftId,json_extract(e.proof,'$.origin')='readonly' AS reading,
    json_extract(e.proof,'$.origin')='native' AS native,
    e.version,e.kind,CASE WHEN e.kind='recorded' THEN r.proof ELSE '' END AS proof,
    json_extract(r.proof,'$.entry') AS entry,json_extract(e.proof,'$.origin')='project' AS source,
    json_type(e.proof,'$.receipts')='array' OR (e.kind='verified' AND json_type(e.proof,'$.results')='array'
      AND json_extract(e.proof,'$.origin') IS NULL) AS simulation
    FROM latest l JOIN plan_events r ON r.rowid=l.id
    JOIN plan_events e ON e.scope=r.scope AND e.taskId=r.taskId AND e.draftId=r.draftId
    JOIN plan_versions v ON v.scope=e.scope AND v.taskId=e.taskId AND v.version=e.version
    WHERE e.rowid=r.rowid OR (e.rowid>r.rowid AND
      (e.kind='verified' OR json_extract(e.proof,'$.original')=r.requestId)
      AND (e.kind NOT IN ('included','verified') OR v.draftId=r.draftId))`
  const groups=new Map<string,Event[]>()
  for(const event of db.prepare(sql).all(scopeId??null,scopeId??null) as Event[]){
    const key=JSON.stringify([event.scope,event.taskId])
    const current=groups.get(key)??[]
    current.push(event)
    groups.set(key,current)
  }
  // 同名任务、同一项目内连续补充，以及不同项目的重复任务号均不得互换进度。
  return tasks.map(task=>{
    const events=groups.get(JSON.stringify([task.scopeId,task.taskId]))
    const row=events?.find(item=>item.kind==='recorded')
    return row&&events?{...task,progress:evidence(db,row,events)}:task
  })
}

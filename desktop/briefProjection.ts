import type {DatabaseSync} from 'node:sqlite'
import type {BriefCard,BriefDue,BriefDuration,BriefField,BriefItem} from '../shared/brief'
import {chooseRepresentative,deadlineTime,nearestDeadline} from '../shared/briefOrder'
import {visibleDeadlines} from './briefAccess'
import {briefFacts,type BriefFact} from './briefFacts'
import {taskDue,taskImpact,taskNumber,type TaskKey} from './briefRecords'
import {fingerprint} from './queueRecords'

export type BriefQuery={scopeId:string,viewId:string,fields:BriefField[],at:string}
type Origin={item:BriefItem,key?:TaskKey}
type Evidence=ReturnType<typeof materials>

/** 连续起点和统计时间属于同一次查看。执行不计等待，未知、无时区、未来起点都不能折成零分钟。 */
function duration(fact:BriefFact,at:string):BriefDuration {
  if (fact.waiter==='ai') return {state:'none'}
  if (!fact.since||fact.waiter==='unknown') return {state:'unknown'}
  const start=deadlineTime({state:'known',at:fact.since}),end=Date.parse(at)
  return start===undefined||start>end?{state:'unknown'}:{state:'waiting',ms:end-start}
}

/** 同一任务的多个独立决定共用一次元数据核验。未选期限或影响时不查对应事实，版本和修订仅作本机防重放依据。 */
function materials(db:DatabaseSync,query:BriefQuery) {
  const {scopeId,fields}=query
  const due=new Map<string,ReturnType<typeof taskDue>>()
  const impact=new Map<string,ReturnType<typeof taskImpact>>()
  const deadlines:{due:BriefDue}[]=[]
  let partial=false
  if (fields.includes('due')) {
    // 项目最近明确期限覆盖未完成的可见任务，包括没有待决定项的任务。不可据其他任务的时间替换代表。
    const visible=visibleDeadlines(db,scopeId)
    partial=visible.partial
    for (const task of visible.tasks) {
      const result=taskDue(db,{scopeId,...task})
      due.set(task.taskId,result)
      deadlines.push({due:result.due})
    }
  }
  /** 影响仅对已核实当版整项权限的任务读取。原建议与用户确认的来源不能由窗口声明。 */
  function influence(key:TaskKey) {
    if (!impact.has(key.taskId)) impact.set(key.taskId,taskImpact(db,key))
    return impact.get(key.taskId)!.impact
  }
  return {partial,due,impact,influence,nearest:nearestDeadline(deadlines,fields)}
}

/** 生成字段白名单内的代表候选。原任务标识仅驻留本地服务，单步可见不推导整项的期限或影响。 */
function candidate(fact:BriefFact,query:BriefQuery,evidence:Evidence):Origin {
  const {fields,scopeId,at}=query
  const key=fact.taskVisible&&fact.taskId&&fact.version?{scopeId,taskId:fact.taskId,version:fact.version}:undefined
  const item:BriefItem={ref:fact.ref}
  if (fields.includes('risk')) item.risk=fact.blocker
  if (fields.includes('wait')) item.wait=fact.waiter
  if (fields.includes('duration')) item.duration=duration(fact,at)
  // 已选但不能核实与用户没有选择必须在协议中可区分，不可把无法核实显示为未设置。
  if (fields.includes('impact')) item.impact=key?evidence.influence(key):{source:'unknown'}
  if (fields.includes('due')) item.due=key?evidence.due.get(key.taskId)?.due??{state:'unknown'}:{state:'unknown'}
  return {item,key}
}

/** 逐项计有效决定。外部等待和运行不计待决定，部分权限没有可见决定时不发出完整零或隐藏项总数。 */
function summarize(card:BriefCard,facts:BriefFact[]) {
  if (!card.fields.includes('todo')) return
  const counts:NonNullable<BriefCard['counts']>={}
  const pending=facts.filter(fact=>fact.group==='pending')
  if (!pending.length&&card.state==='partial') return
  for (const {kind} of pending) counts[kind]=(counts[kind]??0)+1
  card.todo=pending.length
  card.counts=counts
}

/** 在调用方的同一快照中取得一个获准项目。只把白名单投影交给窗口，原任务键留给单独确认影响的事务。 */
export function projectBrief(db:DatabaseSync,query:BriefQuery):{card:BriefCard,key?:TaskKey} {
  const {scopeId,viewId,fields}=query
  const source=briefFacts(db,scopeId)
  const identity=[viewId,scopeId,fields,source.stamp]
  const card:BriefCard={...query,state:source.state,stamp:fingerprint(identity)}
  if (source.state==='unknown') return {card}
  const evidence=materials(db,query)
  if (evidence.partial) card.state='partial'
  // 先按同一规则选原项，再加可核验的任务编号。既不混合不同项的优点，也不向窗口下发未选的候选。
  const rows=source.facts.map(fact=>candidate(fact,query,evidence))
  const item=chooseRepresentative(rows.map(row=>row.item),fields)
  const key=rows.find(row=>row.item===item)?.key
  if (item&&key&&fields.includes('impact')) item.task={number:taskNumber(db,key),version:key.version}
  if (item) card.item=item
  // 部分访问且没有公开期限时不宣称全项目未设置。比较仍只用代表项自己的时间。
  if (evidence.nearest) card.nearest=card.state==='partial'&&evidence.nearest.state==='unset'?
    {state:'unknown'}:evidence.nearest
  summarize(card,source.facts)
  card.stamp=fingerprint([...identity,card.state,[...evidence.due],[...evidence.impact],item?.task])
  return {card,key}
}

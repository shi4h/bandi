import {display,redactSecrets} from './redaction'
import type {AgentTask,LedgerTask,ProjectSummary} from '../shared/agent'
import type {TaskContext} from '../shared/context'
export type {LedgerTask} from '../shared/agent'
export type LedgerProject=ProjectSummary&{progress:NonNullable<ProjectSummary['progress']>;tasks:LedgerTask[]}
export const progressLimit=8

/** 将 projects（项目摘要数组）、tasks（任务快照数组）、contexts（按任务编号索引的上下文）合并成 LedgerProject[]。
 * results（可选只读 Map，按最新回合编号索引的脱敏回报）缺项时留空。展示和绑定共用项目内从一开始的编号。 */
export function buildLedger(projects:ProjectSummary[],tasks:AgentTask[],contexts:Map<string,TaskContext>,
  results?:ReadonlyMap<string,string>):LedgerProject[] {
  const live=new Map(tasks.map(task=>[task.id,task]))
  return projects.map(project=>{
    const progress=(project.progress??[]).slice(0,progressLimit).map(({id,title,status,closed,tree})=>{
      const task=live.get(id)
      return {id,title,status:task?.status??status,closed:task?.closed??closed,tree}
    })
    const entries=progress.map(({id,title,status,closed},i)=>{
      const task=live.get(id),packet=contexts.get(id)
      return {index:i+1,id,title,status,closed,phase:task?.phase??status,pending:task?.pending,
        goal:packet&&redactSecrets(packet.goal).replace(/\s+/g,' ').slice(0,160),risk:packet?.risk,openQuestions:packet?.openQuestions.length,
        lastResult:task?.project===project.project&&results?.has(task.latest)?display(results.get(task.latest)!,200):undefined}
    })
    return {...project,progress,tasks:entries}
  })
}

/** 清除 value（string 可选摘要）中的 UUID，返回可进入快照的 string 或 undefined。 */
export function snapshotText(value?:string) {
  return value&&redactSecrets(value).replace(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/gi,'[编号已隐藏]')
}

/** 投影 items（LedgerProject[]），仅 detail（boolean 汇报模式）允许展示结果，返回只含本轮序号的对象数组。 */
export function ledgerForPrompt(items:LedgerProject[],detail:boolean) {
  return items.map((item,i)=>({project:i+1,name:snapshotText(item.name),phase:snapshotText(item.phase),
    ...(detail?{count:item.count}:{}),tasks:item.tasks.slice(0,progressLimit).map((row,index)=>({
      task:index+1,title:snapshotText(row.title),status:row.status,closed:row.closed,goal:snapshotText(row.goal),
      phase:snapshotText(row.phase),risk:row.risk,openQuestions:row.openQuestions,
      ...(detail?{lastResult:snapshotText(row.lastResult)}:{})
    }))}))
}

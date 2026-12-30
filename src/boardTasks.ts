import {agentRoles,approvalNotices,cliEngines,type AgentTask,type Approval,type Job} from '../shared/agent'
import {roleLabel} from './RoleAvatar'

export type BoardView='board'|'members'|'pending'|'chat'
export type Column='待执行'|'执行中'|'待确认'|'已完成'
export type BoardTask={task:AgentTask;member:string;engine?:string;column:Column}
export type RequestRow={job:Job;approval:Approval;member:string}

const tones=['var(--accent)','var(--green)','var(--cue-blue)','var(--amber)','var(--danger)']
/** 读取 job（宿主 Job）当前阶段的展示信息。执行人字段留给主执行者，测试或复核只在运行期间显示。
 * 阶段名来自 AgentManager.phase 的固定标签，仅供界面使用，不解析模型回复。 */
export function stageOwner(job:Job) {
  if(job.state==='running'&&job.phase){
    const [role,target]=job.phase.split(' · ')
    const [engine,model]=target?.split(' / ')??[]
    if(Object.values(agentRoles).includes(role)&&cliEngines.some(value=>value===engine))return {role,engine,model}
  }
  return {role:job.role,engine:job.engine,model:job.model}
}

/** 从 id（string，宿主项目编号）选取稳定的项目色，返回 CSS 颜色。筛选或移除其他目录时不换色。 */
export function projectTone(id:string) {
  return tones[id.charCodeAt(0)%tones.length]
}

/** 根据 status（string，宿主任务状态）返回看板列。未验收、异常或旧版未知状态均需核实，保留原状态文案。 */
function boardColumn(status:string):Column {
  if(status==='已完成')return '已完成'
  if(['排队中','待执行','已暂停'].includes(status))return '待执行'
  if(['执行中','验证中','测试中','审核中','分析中'].includes(status))return '执行中'
  return '待确认'
}

/** 合并 tasks（AgentTask[]，完整索引）与 jobs（Job[]，可见回合）。返回任务行、需决定的任务和按回合去重的请求。
 * 只用同项目、同任务的当前回合补充旧索引，不能把已翻页或前一轮的负责人套到新一轮上。 */
export function boardTasks(tasks:AgentTask[],jobs:Job[]) {
  const records=new Map(jobs.map(job=>[job.id,job]))
  const requests:RequestRow[]=approvalNotices(jobs.filter(job=>!job.manager),true)
    .map(({job,approval})=>({job,approval,member:roleLabel(stageOwner(job).role)}))
  const hasRequest=new Set(requests.map(({job})=>job.taskId))
  const rows:BoardTask[]=tasks.map(task=>{
    const record=records.get(task.active??task.latest)
    const job=record?.project===task.project&&record.taskId===task.id?record:undefined
    const owner=job&&stageOwner(job)
    const member=roleLabel(owner?.role||task.role||task.choice?.role)
    const engine=owner?.engine||task.engine||task.choice?.engine
    return {task,member,engine,column:boardColumn(task.status)}
  })
  // 每个审批、答复各自保留编号。没有表单的待验收、异常等直接回到原任务处理。
  const decisions=rows.filter(({column,task})=>column==='待确认'&&!hasRequest.has(task.id)&&!['已取消','已停止'].includes(task.status))
  return {rows,decisions,requests}
}

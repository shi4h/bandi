import {actorLabel,taskStatusLabel,type Actor,agentRoles,approvalNotices,cliEngines,type AgentTask,type Approval,type Job} from '../shared/agent'
import {roleLabel} from './RoleAvatar'

export type BoardView='board'|'members'|'pending'|'chat'
export type Column='待执行'|'执行中'|'待确认'|'已完成'
export type BoardTask={actor?:Actor;task:AgentTask;member:string;engine?:string;column:Column;working:boolean;status:string;phase:string}
export type RequestRow={actor?:Actor;job:Job;approval:Approval;member:string}

const tones=['var(--accent)','var(--green)','var(--cue-blue)','var(--amber)','var(--danger)']
/** 读取 job（宿主 Job）当前阶段的展示信息。执行人字段留给主执行者，测试或复核只在运行期间显示。
 * 阶段名来自 AgentManager.phase 的固定标签，仅供界面使用，不解析模型回复。 */
export function stageOwner(job:Job) {
  if(job.state==='running'&&job.phase){
    const [role,target]=job.phase.split(' · ')
    const [engine,model]=target?.split(' / ')??[]
    if(Object.values(agentRoles).includes(role)&&cliEngines.some(value=>value===engine))return {role,engine,model,actor:Object.values(job.assignees??{}).find(a=>agentRoles[a.role]===role)??job.actor}
  }
  return {actor:job.actor,role:job.role,engine:job.engine,model:job.model}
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

/** 把 ms（number，累计执行毫秒）格式化为精确到秒的中文时长字符串，非法计量返回空串。 */
export function formatElapsed(ms:number) {
  if(!Number.isFinite(ms)||ms<0)return ''
  const total=Math.floor(ms/1000)
  if(total<60)return total+' 秒'
  const minutes=Math.floor(total/60)
  const seconds=String(total%60).padStart(2,'0')+' 秒'
  if(minutes<60)return minutes+' 分 '+seconds
  return Math.floor(minutes/60)+' 小时 '+String(minutes%60).padStart(2,'0')+' 分 '+seconds
}

/** 返回 task（AgentTask）截至 now（number，当前时间戳毫秒）的计时文案。
 * 仅执行中累加本段时间，暂停和等待不计入。旧任务缺少计量时返回空串，避免拿创建时间代替执行时间。 */
export function taskElapsed(task:AgentTask,now=Date.now()) {
  const running=!task.closed&&boardColumn(task.status)==='执行中'
  const start=task.runningSince
  const ticking=running&&start!==undefined&&Number.isFinite(start)&&start>0
  if(!ticking&&task.elapsedMs===undefined)return ''
  const duration=formatElapsed((task.elapsedMs??0)+(ticking?Math.max(0,now-start):0))
  return duration?(running?'已运行 ':'耗时 ')+duration:''
}

/** 合并 tasks（AgentTask[]，完整索引）与 jobs（Job[]，可见回合）。返回任务行、需决定的任务和按回合去重的请求。
 * 只用同项目、同任务的当前回合补充旧索引，不能把已翻页或前一轮的负责人套到新一轮上。 */
export function boardTasks(tasks:AgentTask[],jobs:Job[]) {
  const records=new Map(jobs.map(job=>[job.id,job]))
  const requests:RequestRow[]=approvalNotices(jobs.filter(job=>!job.manager),true)
    .map(({job,approval})=>{
      const owner=stageOwner(job)
      const actor=approval.actor??owner.actor
      return {job,approval,actor,member:actor?actorLabel(actor):roleLabel(owner.role)}
    })
  const hasRequest=new Set(requests.map(({job})=>job.taskId))
  const rows:BoardTask[]=tasks.map(task=>{
    const record=records.get(task.active??task.offer?.job??task.latest)
    const job=record?.project===task.project&&record.taskId===task.id?record:undefined
    const owner=job&&(!task.pending||task.active||task.offer)?stageOwner(job):undefined
    const actor=owner?.actor??task.actor
    const member=actor?actorLabel(actor):roleLabel(task.offer?.role||owner?.role||task.role||task.choice?.role)
    const engine=owner?.engine||task.engine||task.choice?.engine
    const column=task.closed?'已完成':boardColumn(task.status)
    // 只在对应回合实际运行时启用道具。分页外仍可依据宿主活动编号和正在执行的时间段判断。
    const working=column==='执行中'&&(job?job.state==='running'&&!job.approvals.length:!!task.active||!!task.runningSince)
    // 归档只终结任务，旧回合的待处理状态不再属于当前阶段。遗留核验问题单独由宿主提供。
    const phase=column==='已完成'?task.verificationHint??'':task.phase===task.status?'':task.phase
    const status=column==='已完成'?(phase?'已归档':'已完成'):taskStatusLabel(task)
    return {task,actor,member,engine,column,working,status,phase}
  })
  // 每个审批、答复各自保留编号。没有表单的待验收、异常等直接回到原任务处理。
  const decisions=rows.filter(({column,task})=>column==='待确认'&&!hasRequest.has(task.id)&&!['已取消','已停止'].includes(task.status))
  return {rows,decisions,requests}
}

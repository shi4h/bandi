import type {DatabaseSync} from 'node:sqlite'
import type {EngineCheck,Scope} from '../shared/org'
import type {ToolSettings} from '../shared/local'
import {assess,engineName,type Engine} from './admission'
import {checkTools} from './tools'
import {workLabels} from './orgWork'
import {scopeOf} from './orgRecords'
import {assignedStep,confirmedPlan} from './queueSource'

const engines=engineName.options

type PlanRow={taskId:string,version:number,plan:string,title:string,workGroup:string,review:string,mapping:string}
type WorkRow={id:string,postId:string,executor:string,name:string,state:keyof typeof workLabels,engine:Engine}

/** 对照一版计划、工作和原始来源，返回仍需执行或核实的步骤。改版保留原工作号时不拿新版本号替换首次入队版本。 */
function confirmedSteps(row:PlanRow,work:WorkRow[]):EngineCheck['steps'] {
  const {taskId,title,version}=row
  const plan=confirmedPlan(row),{order,snapshot}=plan.review
  const index=new Map(work.map(item=>[item.id,item]))
  // 直接从工作卡出发会静默漏掉已丢失关联的步骤。按确认时的顺序逐项核对，缺卡和重复映射都不能当成没有工作。
  const count=order.length
  if (!count||title!==snapshot.form.goal||new Set(order).size!==count||new Set(plan.ids.values()).size!==count||
      [plan.steps.size,plan.ids.size,index.size,snapshot.form.steps.length].some(size=>size!==count)) throw Error('REVISION_CONFLICT')
  return order.flatMap(key=>{
    const {step,actor,engine}=assignedStep(plan,key)
    const item=index.get(plan.ids.get(key)??'')
    // 两个有效引擎互换也会误报复核归属。用与入队相同的单步覆盖规则对照，不能靠联系人默认值补位。
    if (!item||item.postId!==actor.id||item.executor!==actor.name||item.name!==step.title||
        !engines.includes(engine)||item.engine!==engine) throw Error('REVISION_CONFLICT')
    if (item.state==='done'||item.state==='withdrawn') return []
    return [{taskId,title,version,stepId:item.id,name:item.name,engine,executor:item.executor,status:workLabels[item.state]}]
  })
}

/** 在当前项目信息内逐版读取，复用同一查询。只提取首次入队所选引擎，不加载目录档案、追问或客户端历史。 */
function pendingSteps(db:DatabaseSync,scope:string):EngineCheck['steps'] {
  const versions=db.prepare(`SELECT p.taskId,p.version,p.review,p.mapping,p.workGroup,t.plan,t.title
    FROM plan_versions p JOIN lead_tasks t USING(scope,taskId,version)
    WHERE p.scope=? AND p.version=(SELECT max(version) FROM plan_versions WHERE scope=p.scope AND taskId=p.taskId)
    ORDER BY t.rowid`)
  // 追问会保留同一工作号。只关联原登记项，要求队列来源同时对应项目、任务、步骤和原执行任职。
  const working=db.prepare(`SELECT w.id,w.postId,w.title name,w.state,s.executor,json_extract(q.source,'$.engine') engine
    FROM lead_task_steps s JOIN org_work w ON w.scope=s.scope AND w.id=s.step AND w.plan=s.workGroup
    LEFT JOIN queue_items q ON q.ordinal=(SELECT min(ordinal) FROM queue_items
      WHERE scope=s.scope AND taskId=$task AND step=s.step)
      AND json_extract(q.source,'$.scope')=w.scope AND json_extract(q.source,'$.taskId')=$task
      AND json_extract(q.source,'$.step')=w.id AND json_extract(q.source,'$.postId')=w.postId
    WHERE s.scope=$scope AND s.plan=$plan AND s.workGroup=$group AND w.active=1`)
  const steps:EngineCheck['steps']=[]
  // 外层游标使各次只读核对共享同一次读取，不对文件或工具探测持有写锁。原始方案内容不传到窗口。
  for(const row of versions.iterate(scope) as Iterable<PlanRow>){
    const work=working.all({$task:row.taskId,$scope:scope,$plan:row.plan,$group:row.workGroup}) as WorkRow[]
    steps.push(...confirmedSteps(row,work))
  }
  return steps
}

/** 只报告原生服务当前核实的安装版本和默认选择。客户端入口存在无法证明登录、余额、权限或每一步已获准执行。 */
function nativeClients(settings:ToolSettings):EngineCheck['clients'] {
  return engines.map(engine=>{
    const version=settings.versions[engine]
    const reasons:string[]=[]
    if(!version)reasons.push('没有核实到当前程序，请在设置中重新检测。')
    if(!settings.choice)reasons.push('请先在设置中选择本机默认引擎。')
    // 每款引擎独立列出实际控制边界，同名模型或其他引擎的版本均不是权限依据。
    reasons.push(engine==='Codex'?'本机 app-server 仅可回查本次临时线程，停止需等待原回执。':
      '独立 ACP 以取消回执核实停止，断开后无法查询上游终态。')
    return {engine,status:version?'已检测':'未检测到',version,reasons}
  })
}

/** 在已绑定窗口的项目修订上生成本次诊断。Windows 只读宿主已核实的状态，演练包仍按原命令入口检查。 */
export function projectEngineCheck(db:DatabaseSync,scope:Scope,read?:()=>ToolSettings):EngineCheck {
  if (scope.kind!=='project') throw Error('SCOPE_DENIED')
  const steps=pendingSteps(db,scope.id)
  // Windows 安装版使用受限搜索路径。另扫 PATH 会与主窗检测矛盾，不能据此错误地报告两款引擎都不可用。
  if(read){
    const settings=read(),clients=nativeClients(settings)
    if(scopeOf(db,scope.id).revision!==scope.revision)throw Error('REVISION_CONFLICT')
    return {scopeId:scope.id,revision:scope.revision,checked:Date.now(),local:{choice:settings.choice},clients,steps}
  }
  const tools=checkTools()
  // 入口探测期间另一窗口可能改了项目或任职。仅读取前核权会把旧步骤交回新修订，返回前按同一项目再核对，不自动重试。
  if (scopeOf(db,scope.id).revision!==scope.revision) throw Error('REVISION_CONFLICT')
  // 普通预检不继承专用进程的实例与授权。E01 至 E04 复用现行未核实原因，不能从归档、模拟回合或另一客户端借用通过项。
  const clients=engines.map(engine=>{
    const {checks}=assess({engine,scopeId:scope.id})
    const reasons=checks.filter(check=>!check.passed).map(check=>check.reason)
    // 问答准入不能证明逐次操作、启动与停止归属。这里不给出任何可被调度器用作许可的回执。
    reasons.push('项目写入、命令审批和按回合启动与停止尚未核实')
    return {engine,status:tools[engine],reasons}
  })
  return {scopeId:scope.id,revision:scope.revision,checked:tools.checked,clients,steps}
}

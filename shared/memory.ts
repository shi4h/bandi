import {renderContext,type TaskContext} from './context'
import {contextRole,type AgentRole} from './roles'

export const roleMethods:Record<AgentRole,string>={
  lead:'只判断分工或直接答疑，不执行项目变更。按当前任务目标核对范围。',
  analysis:'只读梳理事实、待确认项及影响范围，引用实际文件。',
  development:'沿用已有实现，做最小修改并核对结果。未获本轮明确授权不得提交、推送、发布或删除。',
  review:'首行使用 [PASS]、[FAIL] 或 [UNKNOWN]。独立核对实际改动和验收证据，不改文件。',
  test:'真实运行范围匹配的测试，引用命令与输出，区分通过、失败和未验证。',
  docs:'只写用户要求的文档，核对术语、步骤和相对链接。',
  architect:'只读梳理边界、备选方案和权衡，不落代码。',
  release:'只读核查版本、发布清单和回退依据，不执行发布。'
}
export type MemoryLayers={role:string;project:string;task:string}
type MemoryInput={role:AgentRole;memory?:string;skill?:string;packet?:TaskContext}

/** 将 input（MemoryInput 角色、可选项目记忆、技能和任务包）投影为独立 MemoryLayers，任务标题只由上下文渲染。 */
export function memoryLayers({role,memory,skill,packet}:MemoryInput):MemoryLayers {
  return {role:roleMethods[role],project:[memory,skill].filter(Boolean).join('\n'),
    task:packet?renderContext(packet,contextRole(role),{footer:false,budget:5000}):''}
}

/** 将 layers（MemoryLayers）拼成提示 string，优先截去项目层尾部。核心验收与约束单独超限时遵守上下文的保留规则。 */
export function renderMemory(layers:MemoryLayers):string {
  const role=layers.role?'【角色方法】\n'+layers.role:''
  const title='【项目记忆】\n'
  const fixed=[role,layers.task].filter(Boolean)
  const remaining=8000-fixed.join('\n').length-title.length-Number(fixed.length>0)
  const project=layers.project.slice(0,Math.max(0,remaining)).trimEnd()
  return [role,project?title+project:'',layers.task].filter(Boolean).join('\n')
}

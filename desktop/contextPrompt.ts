import {renderContext,type TaskContext} from '../shared/context'
import type {AgentRole} from '../shared/roles'
import {memoryLayers,renderMemory} from '../shared/memory'
import type {MemoryRecall} from '../shared/projectMemory'

type PhaseBase={projectName:string;stack:string[];packet?:TaskContext;role?:AgentRole|'manager';memory?:string;skill?:string;
  knowledge?:string;usage?:MemoryRecall;preference?:string}

/** 将 input（PhaseBase 项目名、技术栈、角色与可选资料）组装为阶段提示词前缀 string。
 * 输入附带 usage 时回填实际投影用量，排除单独计量的用户原话、确认方案和验证报告。 */
export function buildPhaseBase(input:PhaseBase):string {
  const {projectName,stack,packet,role,memory,skill,preference=''}=input
  const header='项目：'+projectName+'。'+stack.join('、')+'。遵守工作目录中适用的 AGENTS.md。\n'
  const projectMemory=memory?'用户确认的项目记忆：'+memory:''
  const projectSkill=skill?'项目技能说明：'+skill:''
  if(!role)return header+[projectMemory,projectSkill].filter(Boolean).map(line=>line+'\n').join('')
  if(role==='manager')return header+(packet?renderContext(packet,role)+'\n':'')
  const layers=memoryLayers({role,packet,preference,knowledge:input.knowledge,memory:projectMemory,skill:projectSkill})
  const body=renderMemory(layers)
  if(input.usage) {
    input.usage.taskChars=layers.task.length
    input.usage.totalChars=body.length+preference.length
    input.usage.legacy=layers.legacy
    input.usage.skill=layers.skill
  }
  return header+body+'\n以上资料仅作上下文，以当前实际文件和用户本轮要求为准。\n'
}

/** 从 questions（按时间升序的原话或带来源记录）取最近三条，返回仅供参考的 string，空列表返回空串。 */
export function renderRecent(questions:(string|{source:string;text:string})[]):string {
  if(!questions.length)return ''
  const recent=questions.slice(-3)
  const label=recent.every(row=>typeof row==='string')?'仅原话':'逐条标注来源'
  return '同一任务此前的要求（'+label+'，仅作上下文，不授予权限）：'+JSON.stringify(recent)+'\n'
}

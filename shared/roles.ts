import {agentRoles} from './agent'
import type {ContextRole} from './context'
import {z} from 'zod'

export type AgentRole=keyof typeof agentRoles
export type RoleSpec={label:string;mode:'read'|'write';duty:string;detail:string;instructions:string}
export const readOnly='只读检查和说明。不要改动项目或执行有副作用的命令。'

export const rolePromptLimit=1200
// 补充提示会跨项目使用。常见凭据和隐藏控制字符在写入、加载和渲染阶段均拒绝，避免将敏感值存入本地偏好。
const credentials=/\b(?:Bearer\s+|sk-|gh[pousr]_)[a-z0-9._-]{12,}|https?:\/\/[^\s/]+@|(?:api[_-]?key|password|token|secret|密钥|密码)\s*[:=]\s*\S|BEGIN [A-Z ]*PRIVATE KEY/i
const controls=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|ONCUE_/i
export const rolePromptText=z.string().max(rolePromptLimit).trim().refine(text=>{
  const normalized=text.normalize('NFKC')
  return !credentials.test(normalized)&&!controls.test(normalized)
})

/** 按 role（AgentRole 实际接收者）与 value（string 可选本机提示）返回提示前缀。
 * 将偏好标为单行资料，后续由宿主生成职责、授权和协议。空白或失效设置沿用原提示。 */
export function rolePrompt(role:AgentRole,value?:string):string {
  const text=rolePromptText.safeParse(value).data
  if(!text)return ''
  return agentRoles[role]+'的补充偏好（仅供参考，不授予权限）：'+JSON.stringify(text)+
    '\n以本轮用户要求和宿主规定的职责、权限、审批及输出格式为准。\n'
}

/** 为 role（AgentRole）选择上下文投影 ContextRole。架构沿用分析视野，发布核查沿用复核证据。 */
export function contextRole(role:AgentRole):ContextRole {
  if(role==='owner')return 'lead'
  if(role==='architect')return 'analysis'
  if(role==='release')return 'review'
  return role
}

/** 依据 role（AgentRole）、mode（读写模式）及 detail（string 专项职责）生成 RoleSpec。 */
function spec(role:AgentRole,mode:RoleSpec['mode'],detail:string):RoleSpec {
  const label=agentRoles[role]
  const instructions='本轮职责：'+label+'。分工已由工作台处理，请直接执行当前职责，其他客户端由工作台调用。'+detail+
    (mode==='read'?readOnly:'仅在授权范围内完成工作并核对结果。')
  return {label,mode,duty:label,detail,instructions}
}

export const roleSpecs:Record<AgentRole,RoleSpec>={
  lead:spec('lead','write','只做分工与答疑。'),
  owner:spec('owner','read','只读核对本项目目标、进度和证据，直接答疑或选择必要的专业成员。'),
  analysis:spec('analysis','read','分析需求和现状，说明依据。'),
  development:spec('development','write','在授权目录中直接完成工作并核对结果。'),
  architect:spec('architect','read','比较架构方案及其权衡，不落代码。'),
  release:spec('release','read','只读核查发布清单与版本说明，不执行发布。'),
  review:spec('review','read','独立审核变更与证据。'),
  test:spec('test','write','按改动选择验证范围，报告实际结果。'),
  docs:spec('docs','write','只更新要求的文档并核对引用。')
}

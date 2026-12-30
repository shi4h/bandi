import {agentRoles} from './agent'
import type {ContextRole} from './context'

export type AgentRole=keyof typeof agentRoles
export type RoleSpec={label:string;mode:'read'|'write';duty:string;detail:string;instructions:string}
export const readOnly='只读检查和说明。不要改动项目或执行有副作用的命令。'

/** 为 role（AgentRole）选择上下文投影 ContextRole。架构沿用分析视野，发布核查沿用复核证据。 */
export function contextRole(role:AgentRole):ContextRole {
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
  analysis:spec('analysis','read','分析需求和现状，说明依据。'),
  development:spec('development','write','在授权目录中直接完成工作并核对结果。'),
  architect:spec('architect','read','比较架构方案及其权衡，不落代码。'),
  release:spec('release','read','只读核查发布清单与版本说明，不执行发布。'),
  review:spec('review','read','独立审核变更与证据。'),
  test:spec('test','write','按改动选择验证范围，报告实际结果。'),
  docs:spec('docs','write','只更新要求的文档并核对引用。')
}

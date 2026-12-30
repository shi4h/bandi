import type {AgentPolicy} from './agent'
import type {CliEngine,RoleSettings} from './local'

type Engines={personalDefault?:CliEngine;personalRoles?:RoleSettings}
export const policyPending='执行设置已变化，待核实'

/** 从 policy（项目策略）和 engines（个人客户端设置）复制执行字段，按角色排序以消除键顺序差异。 */
export function executionPolicySnapshot(policy:AgentPolicy,engines:Engines) {
  const {permission,test,review,fixes,mcp}=policy
  // 排队期间项目覆盖的角色分工也可能变更，快照保存合并后的实际路由。
  const routes=Object.entries({...engines.personalRoles,...policy.roles}).sort(([a],[b])=>a.localeCompare(b))
  const personalRoles=Object.fromEntries(routes.map(([role,{engine,model}])=>[role,{engine,model}]))
  return {permission,test,review,fixes,compact:policy.compact!==false,mcp,handoff:!!policy.handoff,parallel:!!policy.parallel,
    personalDefault:engines.personalDefault??'',personalRoles}
}
export type PolicySnapshot=ReturnType<typeof executionPolicySnapshot>
const labels={permission:'权限',test:'测试',review:'审核',fixes:'返修上限',compact:'自动压缩',mcp:'MCP',
  handoff:'收尾交接',parallel:'并行工作树',personalDefault:'默认客户端',personalRoles:'角色分工'}

/** 返回 before（受理快照，旧队列可缺省）与 now（当前快照）的本机差异说明，不把角色配置发到通知。 */
export function policyDifferences(before:PolicySnapshot|undefined,now:PolicySnapshot) {
  if(!before)return []
  const result:string[]=[]
  const label=(value:unknown)=>typeof value==='boolean'?(value?'开':'关'):String(value)
  for(const key of Object.keys(labels) as (keyof PolicySnapshot)[]) {
    if(JSON.stringify(before[key])===JSON.stringify(now[key]))continue
    result.push(key==='personalRoles'?'角色分工已变化':labels[key]+'：'+label(before[key])+'→'+label(now[key]))
  }
  return result
}

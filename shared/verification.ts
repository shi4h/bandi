import {z} from 'zod'
import {dispatchRoles} from './agent'
import {classifyRisk,verificationPlan} from './risk'

const verdict=z.enum(['off','pending','pass','fail','unknown'])
export const verificationState=z.strictObject({
  version:z.literal(1),risk:z.enum(['low','medium','high']),reasons:z.array(z.string()).max(3),
  files:z.array(z.string().max(4096)).max(16),incompleteDiff:z.boolean(),attempt:z.int().nonnegative(),
  maxFixes:z.int().nonnegative(),repairing:z.boolean().optional(),checks:z.strictObject({test:verdict,review:verdict}),verified:z.boolean(),
  exemption:z.string().optional(),assessment:z.boolean(),routedRole:z.enum(dispatchRoles).optional()
})
export type VerificationState=z.infer<typeof verificationState>
type Checks={test:boolean;review:boolean}
type Assessment=Parameters<typeof classifyRisk>[0]&Checks&{incompleteDiff?:boolean;primaryTest?:boolean;priorFailure?:boolean}

/** 用 fixes（数值返修上限）创建状态。prior 为已核验的旧状态，retry 表示新回合，仅继承风险依据与已确定角色。 */
export function begin(fixes:number,prior?:VerificationState,retry=false):VerificationState {
  if(prior&&!retry)return prior
  return {version:1,risk:prior?.risk??'low',reasons:prior?.reasons??[],files:prior?.files??[],
    incompleteDiff:prior?.incompleteDiff??false,attempt:0,maxFixes:fixes,checks:{test:'off',review:'off'},
    verified:false,assessment:false,routedRole:prior?.routedRole}
}

/** 将 input（累计差异、授权及已选检查）并入 state（验证状态）。新一轮验证必须取得新证据，风险只能升高。 */
export function afterAssessment(state:VerificationState,input:Assessment):VerificationState {
  const all=[...new Set([...state.files,...input.files])]
  const files=all.filter(file=>file.length<=4096).slice(0,16)
  const incompleteDiff=state.incompleteDiff||!!input.incompleteDiff||all.some(file=>file.length>4096)
  let {risk,reasons}=classifyRisk({...input,files:all})
  const failed=input.priorFailure||Object.values(state.checks).some(value=>value==='fail'||value==='unknown')
  if(risk==='low'&&(incompleteDiff||failed||state.attempt>0)) {
    risk='medium'
    reasons=[incompleteDiff?'差异不完整':'已有验证问题须复验']
  }
  if(state.risk==='high'||state.risk==='medium'&&risk==='low') {
    risk=state.risk
    reasons=state.reasons
  }
  const plan=verificationPlan({test:input.test,review:input.review,fixes:state.maxFixes},risk)
  const checks:VerificationState['checks']={test:plan.test||input.primaryTest?'pending':'off',review:plan.review?'pending':'off'}
  // 即使恢复时已选阶段缺失，也不能把之前未解决的检查当作已关闭。
  for(const kind of ['test','review'] as const) {
    const prior=state.checks[kind]
    if(prior==='unknown'||prior==='fail'&&(!state.repairing||checks[kind]==='off'))checks[kind]=prior
  }
  return {...state,risk,reasons,files,incompleteDiff,checks,repairing:false,maxFixes:plan.fixes,verified:false,assessment:true,
    exemption:risk==='low'?plan.note:undefined}
}

/** 用 kind（测试或审核）及 result（正式结论）更新 state，返回当前验证进度。 */
export function recordCheck(state:VerificationState,kind:'test'|'review',result:'pass'|'fail'|'unknown'):VerificationState {
  const checks={...state.checks,[kind]:result}
  const verified=Object.values(checks).every(value=>value==='pass'||value==='off')
  return {...state,checks,verified}
}

/** 根据 state（验证状态）和 read（只读标志 boolean）返回下一步与新状态。
 * 暂停时审核可能仍待执行，已知的终止条件优先。返修启动前扣减额度，恢复同一次返修时沿用该额度。 */
export function planNext(state:VerificationState,read:boolean) {
  const values=Object.values(state.checks)
  if(!state.assessment||values.includes('unknown'))return {action:'attention',state}
  if(values.includes('fail')) {
    if(read)return {action:'attention',state}
    if(state.repairing&&state.attempt>0)return {action:'repair',state}
    if(state.attempt>=state.maxFixes)return {action:'attention',state}
    return {action:'repair',state:{...state,attempt:state.attempt+1,repairing:true}}
  }
  return {action:values.includes('pending')?'attention':'done',state}
}

/** 核对 state（当前验证证据）及 policy（项目验证开关），返回是否达到自动交付门槛。 */
export function canDeliver(state:VerificationState,policy:Checks) {
  if(!(policy.test||policy.review)||planNext(state,true).action!=='done')return false
  const passed=state.verified&&Object.values(state.checks).includes('pass')
  return passed||!!state.exemption&&state.risk==='low'&&!state.incompleteDiff&&!state.attempt
}

import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'

const personalKind=z.enum(['preference','experience'])
const proposal=z.strictObject({
  attemptId:z.string(),botId:z.string(),kind:personalKind,
  body:z.string().trim().min(1).max(2000),revision:z.int().nonnegative()
})
export type PersonalProposal=z.infer<typeof proposal>

/** 个人提议仅接受原五个字段。直接调用服务时也不能用偏好或经验的标签掩盖项目或任务归属。 */
export function personalProposal(input:unknown):PersonalProposal {
  const parsed=proposal.safeParse(input)
  if (!parsed.success) throw Error('INVALID_REQUEST')
  return parsed.data
}

// 以下只供本机按结构化事实核对候选。来源、任职、用户决定和当前已确认方案由本机提供，不是模型声明。
const key=z.string().min(1).refine(value=>value.trim()===value)
const revision=z.int().positive()
const reference=z.strictObject({id:key,revision})
const plan=z.strictObject({taskId:key,planId:key,revision})
const owner={scopeId:key,botId:key,permission:revision}
const decision=reference.extend({state:z.enum(['proposed','confirmed','canceled','revoked'])})
const context=z.strictObject({
  ...owner,scope:z.enum(['personal','project']),confirmedPlan:plan.optional(),
  sources:z.array(reference),decisions:z.array(decision)
})
// 只按明确指定的规则编号比较，禁止从正文抽取用户画像。长期类别不能接收携带任务方案的条目。
// 原文首尾可能携带排版含义，拒绝空白正文但不替来源改写或归一化。
const fields={...owner,...reference.shape,source:reference,ruleId:key,body:z.string().refine(value=>!!value.trim())}
const candidate=z.discriminatedUnion('kind',[
  z.strictObject({...fields,kind:z.enum([...personalKind.options,'projectKnowledge','projectRule'])}),
  z.strictObject({...fields,kind:z.literal('temporary'),plan})
])
export type RuleContext=z.infer<typeof context>
export type RuleCandidate=z.infer<typeof candidate>
type Origin={id:string;revision:number;source:RuleCandidate['source'];state:'proposed'|'confirmed'}
type Alternative={kind:RuleCandidate['kind'];body:string;plan?:RuleContext['confirmedPlan'];origins:Origin[]}

/** 输入是本次可见的当前版本清单，不是事件流。相同重送幂等，互相矛盾的修订或决定必须先核实。 */
function current<T extends {id:string}>(items:T[]) {
  const unique=new Map<string,T>()
  for (const item of items) {
    const prior=unique.get(item.id)
    if (prior&&!isDeepStrictEqual(prior,item)) throw Error('REVISION_CONFLICT')
    unique.set(item.id,item)
  }
  return unique
}

/** 逐项核对当前任职与适用层级。任务要求只比较已确认的同一方案，不能退回按项目默认值展示。 */
function inScope(target:RuleContext,item:RuleCandidate) {
  if (item.scopeId!==target.scopeId || item.botId!==target.botId || item.permission!==target.permission) return false
  if (item.kind==='temporary') return isDeepStrictEqual(item.plan,target.confirmedPlan)
  // 当前不跨范围共享个人偏好或通用经验，也不把项目规则改归到个人范围。
  const scope=personalKind.safeParse(item.kind).success?'personal':'project'
  return scope===target.scope
}

/** 先核对当前候选修订与用户决定，再核对可见来源版本。没有可核依据的旧条目不能出现在冲突展示中。 */
function visible(target:RuleContext,items:RuleCandidate[]) {
  const sources=current(target.sources),decisions=current(target.decisions)
  const rows=items.filter(item=>inScope(target,item)&&decisions.get(item.id)?.revision===item.revision)
  const results=new Map<string,Map<string,Alternative>>()
  // 同一候选编号重送不能换正文或来源。不同编号同文时，各自保留明确的来源及决定。
  for (const item of current(rows).values()) {
    const {id,revision,ruleId,source,kind,body}=item
    const {state}=decisions.get(id)!
    if (state==='canceled'||state==='revoked'||sources.get(source.id)?.revision!==source.revision) continue
    // 进入这一层的临时要求已限定同一版方案。类别不同，即便正文完全相同也不合并。
    const group=results.get(ruleId)??new Map<string,Alternative>()
    const identity=JSON.stringify([kind,body])
    const binding=item.kind==='temporary'?{plan:item.plan}:{}
    const choice:Alternative=group.get(identity)??{kind,body,...binding,origins:[]}
    // 已确认和待确认分别标在各来源，不把某次确认扩展到相同正文的其他来源。
    choice.origins.push({id,revision,state,source})
    group.set(identity,choice)
    results.set(ruleId,group)
  }
  return results
}

/** 只返回本次核对的分组与分歧，不选择赢家、不形成输入或落库。调用方必须提供当前可见来源及决定快照。 */
export function reviewMemoryRules(target:RuleContext,items:readonly RuleCandidate[]) {
  const view=context.safeParse(target)
  if (!view.success) throw Error('SCOPE_DENIED')
  const batch=z.array(candidate).safeParse(items)
  if (!batch.success) throw Error('INVALID_REQUEST')
  // 相同规则下的长期默认值与本版例外并列显示。不同值须显式核对，不按输入顺序或最新时间覆盖。
  const {scope,scopeId,botId,permission}=view.data
  const groups=Array.from(visible(view.data,batch.data),([ruleId,choices])=>{
    const alternatives=Array.from(choices.values())
    return {ruleId,alternatives,conflict:new Set(alternatives.map(choice=>choice.body)).size>1}
  })
  return {scope,scopeId,botId,permission,groups}
}

import {z} from 'zod'
import type {DeliveryBaseline} from './deliveryEvidence'

const index=z.int().min(1).max(9)
const reference=z.int().min(1).max(128)
const note=z.string().trim().min(1).max(300).regex(/^[^\p{Cc}\p{Cf}]+$/u)
export const unitProposal=z.strictObject({number:index,role:z.enum(['development','docs']),objective:note,reason:note,
  write:reference,read:z.array(reference).max(16),after:z.array(index).max(7),criteria:z.array(reference).min(1).max(128)})
export const failedUnit=z.strictObject({criterion:z.string().regex(/^v[1-9]\d*-[1-9]\d*$/),number:index,reason:note})
export type FailedUnit=z.infer<typeof failedUnit>
export type UnitProposal=z.infer<typeof unitProposal>
export type UnitScope={objective:string;reason:string;criteria:string[];reads:{folder:string;identity:string}[];conflicts:number[]}
export const adjustment=z.strictObject({action:z.enum(['wait','reassign','decision']),after:z.array(index).max(7),
  role:z.enum(['development','docs']),reason:note})
export type Adjustment=z.infer<typeof adjustment> & {job:string;number:number;trace:string;attempt:string;source:string;seal:string}

export const flowChoice=z.strictObject({number:index,after:z.array(index).max(8)})
export type FlowChoice=z.infer<typeof flowChoice>
export type FlowBase={head:string;branch:string;identity:string}
/** 指向实际完成开发的原调用。继续或重试只复用指针，不复制成新尝试的调用。 */
export type ModuleReceipt={job:string;attempt:string;trace:string;version:string;seal:string}
export type FlowStep={id:string;number:number;after:number[];role:'development'|'docs'|'test';label:string;unit?:UnitScope;
  receipt?:ModuleReceipt;pendingIntegration?:string;
  base?:FlowBase;checkout?:{path:string;branch:string;identity:string;scope:string;module?:string;files?:string[]};
  baseline?:DeliveryBaseline;
  folder?:string;identity:string;input:string;initial?:string;version?:string;output?:string;failure?:string;
  status:'pending'|'running'|'done'|'failed'|'paused'|'blocked'|'interrupted'}

/** 根据 choices（模型提出的依赖关系）和 count（宿主本轮候选总数，末项为联测）校验计划，返回按原编号排列的 FlowChoice[]。
 * 末项必须汇合所有写入，拒绝孤立、自指、重复、跨快照编号以及循环。 */
export function checkedDependencies(choices:unknown,count:number):FlowChoice[] {
  const parsed=z.array(flowChoice).min(3).max(9).safeParse(choices)
  const invalid=Error('子步骤依赖无效，请重新分析。')
  if(!parsed.success||parsed.data.length!==count)throw invalid
  const ordered=parsed.data.sort((a,b)=>a.number-b.number)
  const seen=new Set<number>()
  const visiting=new Set<number>()
  /** 按 n（本轮编号 number）回溯依赖。访问尚在栈中的节点即为循环。 */
  function visit(n:number) {
    if(seen.has(n))return
    const step=ordered[n-1]
    if(!step||step.number!==n||visiting.has(n)||step.after.length!==new Set(step.after).size)throw invalid
    visiting.add(n)
    for(const parent of step.after)visit(parent)
    visiting.delete(n)
    seen.add(n)
  }
  visit(count)
  if(seen.size!==count)throw invalid
  return ordered
}

/** 以 steps（FlowStep[]）的原始宿主绑定生成不可变部分的字符串，用于恢复前比对已确认的方案。 */
export function flowBinding(steps?:FlowStep[]) {
  return JSON.stringify(steps?.map(({number,id,after,role,label,folder,identity,input,initial,base,unit})=>
    ({number,id,after,role,label,folder,identity,input,initial,base,unit})))
}

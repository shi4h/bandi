import {z} from 'zod'
import {skills} from './orgSkills'
import type {Post,Scope} from './org'

const key=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const text=z.string().trim().max(8000)
const skill=z.enum(skills)
const id=z.uuid()
// 步骤键只在当前方案内引用，不接受外部任务、执行尝试或审批标识作为依赖依据。
const step=z.strictObject({
  key,title:z.string().trim().min(1).max(200),input:text,postId:id,skill,
  override:z.enum(['','Codex','Antigravity']),resourceIds:z.array(id).max(24),
  rules:z.array(z.strictObject({id,choice:z.enum(['apply','skip'])})).max(12).optional(),
  dependsOn:z.array(key).max(64),requiresDelivery:z.boolean(),independent:z.boolean()
})

// 用户直接拟定不占用 Bot 任职。只有现任以项目负责人身份提议才绑定非零任期版本。
const proposer=z.strictObject({
  role:z.enum(['user','chief','lead','member']),postId:z.union([id,z.literal('')]),leadRevision:z.int().nonnegative()
})
export const planForm=z.strictObject({
  goal:text.min(1),acceptance:text.min(1),basis:text,feedback:text,proposer,
  deliveryId:id,deliverySkill:skill,steps:z.array(step).min(1).max(64)
})
export type PlanStep=z.infer<typeof step>
export type PlanForm=z.infer<typeof planForm>

// 上下文由服务按单一范围重新查询，表单不能自报权限、来源版本或成员默认配置。
export type PlanContext={
  scope:Scope
  native?:true
  rules?:{postId:string,id:string,body:string,confirmed:string}[]
  returned?:string
  chiefBotId:string
  posts:Pick<Post,'id'|'botId'|'name'|'permission'|'skills'|'resources'|'engine'>[]
  resources:{id:string;name:string;version:string;available:boolean}[]
}

// 只保留本次参与者、所选来源及其核对依据。执行引擎由本版的单次覆盖与当时默认值共同决定。
export type PlanSnapshot={
  form:PlanForm
  proposer:string
  delivery:string
  posts:Pick<Post,'id'|'name'|'permission'|'engine'>[]
  resources:{id:string;name:string;version:string}[]
  rules?:{key:string,id:string,body:string,confirmed:string,choice:'apply'|'skip'}[]
}
export type PlanReview={
  snapshot:PlanSnapshot
  changes:string[]
  affected:string[]
  handover:string[]
  order:string[]
}

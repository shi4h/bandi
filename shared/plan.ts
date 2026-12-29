import {z} from 'zod'
import {planForm,type PlanContext,type PlanForm,type PlanReview} from './planRules'
import type {PlanHistory} from './planWork'
import {organizationQuestionAddress} from './organizationQuestion'

// 入口与正文分开校验。任务只接受工作台签发的稳定编号，不能按标题或列表位置改派。
const id=z.uuid()
const body=z.string().trim().max(8000)
const entry=z.enum(['hub','project','detail'])
const version=z.int().nonnegative()
const key=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const edit=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.enum(['save','review']),form:planForm}),
  z.strictObject({kind:z.literal('confirm'),reviewId:id}),
  z.strictObject({kind:z.literal('cancel'),reason:body.min(1)}),
  z.strictObject({kind:z.literal('rebase'),form:planForm.optional()}),
  z.strictObject({kind:z.literal('record'),body:body.min(1),affected:z.array(key).min(1).max(64)})
])
// 一份拆单只提交用户选定的原文位置和目标范围。服务重新分句，禁止窗口自报某项目有权接收的原文。
const selection=z.strictObject({index:version,scopeId:id})
const address={entry,scopeId:id}
export const planCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('list'),scopeId:id.optional()}),
  z.strictObject({kind:z.literal('original'),taskId:id}),
  z.strictObject({kind:z.literal('split'),message:body.min(1)}),
  z.strictObject({kind:z.literal('batch'),message:body.min(1),originJob:id.optional(),items:z.array(selection).min(1).max(24)}),
  z.strictObject({kind:z.literal('open'),...address,draftId:id}),
  z.strictObject({kind:z.literal('new'),...address,body,postId:id.optional(),leadRevision:version.optional()}),
  // 原定稿由服务回查，窗口不能传答复、资料、来源编号或其权限。与手输正文的 new 分开校验。
  z.strictObject({kind:z.literal('answer'),entry:z.literal('project'),scopeId:id,address:organizationQuestionAddress,ticket:id}),
  z.strictObject({kind:z.literal('inspect'),...address,taskId:id}),
  // 仅接收服务签发的本版核对号，不能由页面填写结果、表头、时间、命令或变更摘要。
  z.strictObject({kind:z.literal('checkLoginForm'),...address,taskId:id,version:version.positive(),ticket:id}),
  z.strictObject({kind:z.literal('append'),...address,taskId:id,baseVersion:version.positive(),body:body.min(1)}),
  z.strictObject({kind:z.literal('edit'),scopeId:id,sessionId:id,draftId:id,revision:version,baseVersion:version,edit}),
  z.strictObject({kind:z.literal('close'),sessionId:id})
])
export type PlanEdit=z.infer<typeof edit>
export type PlanCommand=z.infer<typeof planCommand>
export type PlanEntry=z.infer<typeof entry>
export type PlanModel={
  sessionId:string,context:PlanContext,form:PlanForm,draftId:string,revision:number,taskId:string,
  baseVersion:number,entry:PlanEntry,body:string,history:PlanHistory,review?:PlanReview,reviewId?:string,
  warning?:string,error?:string,recorded:boolean,readOnly:boolean,
  // 本人可见的来源只供核对，不属于可编辑表单，也不进入步骤投影、执行线程或接手资料。
  source?:{state:'available',name:string,leadRevision?:number,text:string}|{state:'unavailable'}
}
export type PlanScope={id:string,name:string,kind:'project'|'personal',number:number}
export type PlanPart={index:number,text:string,scopeId?:string,choices:string[],reason?:string,followUp?:boolean}
export type PlanDraft={scopeId:string,draftId:string,revision:number,goal:string,taskId:string,baseVersion:number,entry:PlanEntry,recorded:boolean}
// 回查只展示原分句序号及当前处置，禁止把整句混合消息、操作号与其他项目的资料交给任务页。
export type PlanBatchPart={index:number,scopeId:string,draftId:string,status:'open'|'confirmed'|'cancelled',taskId?:string}
// 四段回执各自有证据。未经执行的本地变更可直接纳入，但不能据此补造接收或验证结果。
export type PlanProgress={entry:PlanEntry,version:number,received?:'sample'|'project'|'readonly'|'native',stopped:boolean,started:boolean,
  included?:number,verified?:'sample'|'readonly'|'native',rejected:boolean,loginTrial?:{ticket?:string,passed?:number}}
export type PlanTask={scopeId:string,taskId:string,goal:string,version:number,delivery:string,progress?:PlanProgress}
export type PlanList={scopes:PlanScope[],drafts:PlanDraft[],tasks:PlanTask[],originTasks?:string[],batch?:PlanBatchPart[]}
export type PlanAnswer={
  original?:{question:string,answer:string,engine:string}
  list?:PlanList,parts?:PlanPart[],model?:PlanModel,notice?:string,problem?:string,
  draftIds?:string[],changed?:string,taskId?:string,version?:number,previous?:PlanBatchPart[]
}

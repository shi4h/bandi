import {z} from 'zod'

// 任期履职对话和成员私聊必须分清。没有任期时不允许把负责人版本拼到普通任职上。
const id=z.uuid()
export const organizationQuestionAddress=z.strictObject({scopeId:id,postId:id,revision:z.int().positive(),
  termId:id.optional(),leadRevision:z.int().positive().optional()})
  .refine(a=>(a.termId===undefined)===(a.leadRevision===undefined))
const address=organizationQuestionAddress
const selected=z.array(id).max(12).refine(values=>new Set(values).size===values.length)

// 页面只有本次地址、明确选择的记忆编号和服务签发的核对号。模型、任职权限、问题原文均在服务端重新读取。
export const organizationQuestionCommand=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('status'),address}),
  z.strictObject({op:z.literal('history'),address,before:z.int().positive().optional()}),
  z.strictObject({op:z.literal('verify'),address,selected,again:z.literal(true).optional()}),
  z.strictObject({op:z.literal('send'),address,ticket:id,fictional:z.literal(true)}),
  z.strictObject({op:z.literal('cancel'),address})
])

export type OrganizationQuestionCommand=z.infer<typeof organizationQuestionCommand>
export type OrganizationQuestionAddress=OrganizationQuestionCommand['address']
type Complete={state:'completed';text:string;citations:number[];excerpts:string[]}
export type OrganizationQuestionResult=
  |{state:'unavailable'|'idle'|'checking'|'busy'|'blocked'|'unknown'}
  // 只有本页已完成且可供选入的答复，才附本窗一次性选择号。原项目之外保持只读历史。
  |{state:'history';items:({question:string}&(Complete|{state:'unknown'}))[];before?:number;choices?:(string|null)[]}
  |{state:'ready';ticket:string;expiresAt:number;question:string;excerpts:string[];recipient?:string}
  |Complete
export type OrganizationQuestionBridge=(command:OrganizationQuestionCommand)=>Promise<OrganizationQuestionResult>

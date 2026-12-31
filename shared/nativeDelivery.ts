import {z} from 'zod'

const id=z.uuid()
const target={scopeId:id,taskId:id,version:z.int().positive(),requestId:id}
const proof={...target,edition:id,stamp:z.string().length(64)}

// 仅接受用户对本版材料作出的决定。文件名、原文、程序、测试结论和复核意见一律由宿主重取。
export const nativeDeliveryCommand=z.discriminatedUnion('op',[
  z.strictObject({...target,op:z.literal('read')}),
  z.strictObject({...target,op:z.literal('collect'),stamp:z.string().length(64)}),
  z.strictObject({...proof,op:z.literal('submit')}),
  z.strictObject({...proof,op:z.literal('accept')}),
  z.strictObject({...proof,op:z.literal('return'),reasons:z.array(z.string().trim().min(1).max(500)).min(1).max(12)}),
  z.strictObject({...proof,op:z.literal('resolve'),issue:id}),
  z.strictObject({...proof,op:z.literal('prepareUndo')}),
  z.strictObject({...proof,op:z.literal('discardUndo'),ticket:id}),
  z.strictObject({...proof,op:z.literal('undo'),ticket:id})
])
export type NativeDeliveryCommand=z.infer<typeof nativeDeliveryCommand>
export type DeliveryTarget=Pick<NativeDeliveryCommand,'scopeId'|'taskId'|'version'>
export type DeliveryIssue={id:string;number:number;body:string;resolvedAt?:string}
export type DeliveryStage='writing'|'testing'|'reviewing'|'ready'|'pending'|'returned'|'accepted'|'stale'|'rejected'|'unknown'|'undone'
export type DeliveryDecision=Exclude<NativeDeliveryCommand['op'],'read'|'undo'|'discardUndo'>
export type DeliveryPart={
  title:string;executor:string;step:string;attemptId:string;engine:string;model:string;input:string;answer:string
  submittedAt?:string;startedAt?:string;firstAt?:string;endedAt?:string;tokens?:number
}
export type DeliveryTest={
  command:string;input:string;description:string
  status:'waiting'|'allowed'|'refused'|'passed'|'failed'|'unknown'|'expired'
  requestedAt:string;decidedAt?:string;finishedAt?:string;exitCode?:number;output?:string
}
// 只把客户端声明过的终态分类留给本人。原始异常、路径和服务端请求号不能成为公开交付内容。
export type DeliveryReview={
  attemptId:string;reviewer:string;decision:'approved'|'refused'|'expired';at:string
  text?:string;finishedAt?:string;materials?:string;failure?:string
  filtered?:'denied'|'other'
}
export type DeliveryEdition={
  id:string;version:number;number:number;stage:DeliveryStage;owner:string;writer:string;createdAt:string
  patch:string;rootName:string;head:string;before:string;after:string;attemptId:string;parts?:DeliveryPart[]
  approvedAt?:string;writtenAt?:string;explanation?:string;checks?:DeliveryTest;reviewRequired?:boolean
  review?:DeliveryReview
  // 失败的原许可不能给下一次使用。完整材料按原尝试留在执行记录，交付版只附只读的时间和原因。
  previousReviews?:Omit<DeliveryReview,'text'|'materials'>[]
  submittedAt?:string;decidedAt?:string;reason?:string;issues:DeliveryIssue[];returned?:DeliveryIssue[]
  undo?:{id:string;approvedAt:string;finishedAt?:string;status:'started'|'succeeded'|'unknown';after?:string}
}
export type DeliveryView=DeliveryTarget & {
  title:string;editions:DeliveryEdition[];stamp:string;available:DeliveryDecision[];reason?:string
  undo?:{ticket:string;expiresAt:number;patch:string;path:string}
}
export type NativeDeliveryAnswer={requestId:string;view?:DeliveryView;notice?:string;error?:string}

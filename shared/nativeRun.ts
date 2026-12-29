import {z} from 'zod'
import type {Approval,Step,StopReceipt} from './agent'

// 核对号仅由服务签发。窗口不能传回文件、命令、执行结果、用量或声称自己有权限。
const id=z.uuid()
const target={requestId:id,scopeId:id,taskId:id,itemId:id}
export const nativeRunCommand=z.discriminatedUnion('op',[
  z.strictObject({...target,op:z.literal('read')}),
  z.strictObject({...target,op:z.literal('answer'),attemptId:id,decisionId:id,permit:id,answer:z.string().trim().min(1).max(2000)})
])
export type NativeRunCommand=z.infer<typeof nativeRunCommand>
export type NativeDecision=Approval&{
  requestedAt:string,decidedAt?:string,answer?:string,expiresAt:number,permit?:string
}
export type NativeTrace={
  attemptId:string,engine:string,model:string,version:number,input:string,answer:string,stage:string,
  submittedAt?:string,startedAt?:string,firstAt?:string,endedAt?:string,tokens?:number,detail?:string,
  receipt?:Partial<StopReceipt>,actions:NativeDecision[],steps:Step[]
}
export type NativeRunAnswer={requestId:string,runs?:NativeTrace[],pending?:boolean,notice?:string,error?:string}

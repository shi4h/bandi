import {z} from 'zod'

const id=z.uuid(),key=z.string().min(1).max(160)
const target=z.strictObject({scopeId:id,taskId:key,stepId:key,version:z.int().positive()})
const kind=z.enum(['write','command','undo'])
const reviewed={requestId:id,target,stamp:z.string().regex(/^[a-f0-9]{64}$/)}

// 只有原项目、原任务版本和具体步骤能定位审批。窗口不可提交程序、参数、路径、补丁、许可时长或执行结果。
export const authCommand=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('leave'),requestId:id,scopeId:id}),
  z.strictObject({op:z.literal('read'),requestId:id,target}),
  z.strictObject({...reviewed,op:z.literal('propose'),kind}),
  // 后续选项只表达“拒绝这条命令后另起哪份预览”，有效取值不包括写入或批准，适用范围由当前服务再核。
  z.strictObject({...reviewed,op:z.literal('decide'),approvalId:id,allow:z.boolean(),reason:z.string().trim().max(300),
    followUp:z.enum(['command','undo']).optional()})
])
export type AuthCommand=z.infer<typeof authCommand>
export type AuthTarget=z.infer<typeof target>
export type ActionKind=z.infer<typeof kind>
export type ActionState='pending'|'approved'|'running'|'denied'|'expired'|'succeeded'|'failed'|'unknown'

// 只显示本次本机操作的必要证据。不能由窗口以这些字段重建可执行请求，也不传入项目其他文件或用户草稿。
export type ActionEntry={
  approvalId:string,kind:ActionKind,state:ActionState,originalId?:string,
  createdAt:string,expiresAt:string,decidedAt?:string,consumedAt?:string,finishedAt?:string,reason:string,
  cwd:string,path:string,patch:string,program:string,args:string[],impact:string,before:string,after:string,
  version:string,receiptId?:string,originalReceiptId?:string,startedAt?:string,resultVersion?:string,output?:string,exitCode?:number,started?:boolean
}
export type AuthDesk={
  target:AuthTarget,scopeName:string,taskTitle:string,stepTitle:string,botName:string,attemptId:string,
  stamp:string,entries:ActionEntry[],available:ActionKind[],notice:string,allowFollowUp?:true
}
export type AuthAnswer={requestId:string,desk?:AuthDesk,error?:string}

// 独立演练包在原项目取详情。通知只含失效范围，不包含补丁、命令、路径或许可。
declare global {interface Window {
  actionApproval?:(command:AuthCommand)=>Promise<AuthAnswer>
  onActionChange?:(listener:(scopeId:string)=>void)=>()=>void
}}

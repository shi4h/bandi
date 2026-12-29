import {z} from 'zod'

const id=z.uuid(),n=z.int().nonnegative(),amount=z.int().positive()
const text=z.string().trim().min(1).max(8000)
// 省略范围仅供主会话汇总。窗口只能选本机条目和已见的修订，不可指定线程、引擎、路径或许可。
const entry={scopeId:id.optional()}
const task={...entry,taskId:id,version:amount}
const target={...entry,itemId:id,token:z.string().length(64)}
// 运行参数与真实凭据只由服务生成。窗口可在首次执行时设置空缺名额或额度，不能替换引擎、正文、授权和结果。
const execution=z.strictObject({kind:z.literal('nativeConfirm'),...target,ticket:id,
  capacity:amount.optional(),allowance:amount.optional()})
// 核对原回执只提交本机条目和修订。客户端不能自报终态、尝试号或是否应退还次数。
const action=z.enum(['pause','stop','resume','retry','withdraw','reconcile'])
const signal=z.enum(['done','failed','stopped','unknown','received','started','notStarted'])
// 原步骤正文只由服务从确认版取得。核验与单次发送分用两个编号，窗口不指定配置、工具或任务输入。
const decision=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('status')}),
  z.strictObject({action:z.literal('verify'),fiction:z.literal(true),intent:id}),
  z.strictObject({action:z.literal('send'),textOnly:z.literal(true),ticket:id}),
  // 本地逐行核对仅回交原答复对应的摘要。禁止窗口自报成果、验收条件或通过情况。
  z.strictObject({action:z.literal('checkLines'),ticket:z.string().length(64)}),
  z.strictObject({action:z.literal('cancel'),intent:id})
])
export const queueCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('list'),...entry}),
  z.strictObject({kind:z.literal('nativePreview'),...target}),
  execution,
  z.strictObject({kind:z.literal('reading'),...target,decision}),
  z.strictObject({kind:z.literal('capacity'),capacity:amount,expected:n}),
  z.strictObject({kind:z.literal('budget'),...task,amount,revision:n}),
  z.strictObject({kind:z.literal('dispatch'),...entry}),
  z.strictObject({kind:z.literal('question'),body:text}),
  z.strictObject({kind:z.literal('follow'),...target,body:text}),
  z.strictObject({kind:z.literal('act'),...target,action}),
  z.strictObject({kind:z.literal('taskPause'),...task,token:z.string().length(64)}),
  // 仅独立队列演练包可选择模拟端的下一种结果，尝试与回合由本机服务定位。
  z.strictObject({kind:z.literal('sample'),...target,signal})
])
export type QueueCommand=z.infer<typeof queueCommand>
export type QueueAction=z.infer<typeof action>
export type QueueSignal=z.infer<typeof signal>
export type NativeQueueCommand=Extract<QueueCommand,{kind:'nativePreview'|'nativeConfirm'}>
// 目录与执行人来自本机确认分工；角色、模型及真实输入则使用本次选中的客户端。每次重新核对都换票。
export type NativeQueuePreview={model:string,input:string,permission:'read'|'ask',recipient:string,notice?:string}
export type NativeQueueReview=NativeQueuePreview&{ticket:string,expiresAt:number,paths:string[],itemId:string,token:string,
  initialCapacity:boolean,initialBudget:boolean}
export type NativeQueueStage='running'|'approval'|'question'
export type ReadingCommand=Extract<QueueCommand,{kind:'reading'}>
export type ReadingResult=
  |{state:'idle',question:string,intent:string}
  |{state:'checking',intent:string}
  |{state:'ready',question:string,intent:string,ticket:string,expiresAt:number}
  |{state:'blocked'|'unknown'|'busy'}
  |{state:'done',question:string,text:string,lines?:{ticket?:string,count:number,passed:boolean}}
export type QueueRow={
  itemId:string,revision:number,token:string,lane:string,title:string,executor:string,engine:string,
  position:number,status:string,reason:string,since:string,attempts:number,inputPreview?:string,reading?:'preview'|'result'|'receipt',
  actions:QueueAction[],signals:QueueSignal[],canFollow:boolean,impact:string[],withdrawImpact?:string[],
  native?:'preview'|'armed'|'activity'
}
// 只给本机用户显示所在范围的任务摘要。输入快照、目录路径、回合与内部占用凭证保留在服务。
export type QueueGroup={
  scopeId:string,scope:string,taskId:string|null,version:number,goal:string,delivery:string,lead:string,
  status:string,token:string,canPause:boolean,sameOwner:boolean,rows:QueueRow[],
  // 只给本范围当前有权处理或回看的队列号。跨入口不按标题或成员名称推断定位。
  focusId?:string,
  budget:{limit:number,used:number,held:number,revision:number}
}
export type QueueEvent={seq:number,at:string,title:string,label:string,detail:string}
// 只反映当前服务是否允许模拟派发。旧投影缺少此字段时沿用原宿主提示，不能据此申请派发权限。
// 总管问答只在主会话汇总正在占用的名额，不形成工作卡或暴露原会话与内容。
export type QueueView={capacity:number,occupied:number,groups:QueueGroup[],events:QueueEvent[],simulated?:boolean,
  reading?:true,native?:true,managerOccupied?:number}
export type QueueAnswer={
  view:QueueView,notice?:string,changed?:string[],reading?:ReadingResult,execution?:NativeQueueReview,executionIssue?:string,
  restored?:{lane:string,body:string,question:boolean},restoreBlocked?:boolean
}

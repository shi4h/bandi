import {z} from 'zod'

const id=z.uuid(),n=z.int().nonnegative(),amount=z.int().positive()
const text=z.string().trim().min(1).max(8000)
// 省略范围仅供主会话汇总。窗口只能选本机条目和已见的修订，不可指定线程、引擎、路径或许可。
const entry={scopeId:id.optional()}
const task={...entry,taskId:id,version:amount}
const target={...entry,itemId:id,token:z.string().length(64)}
const action=z.enum(['pause','stop','resume','retry','withdraw'])
const signal=z.enum(['done','failed','stopped','unknown','received','started','notStarted'])
export const queueCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('list'),...entry}),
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
export type QueueRow={
  itemId:string,revision:number,token:string,lane:string,title:string,executor:string,engine:string,
  position:number,status:string,reason:string,since:string,attempts:number,inputPreview?:string,
  actions:QueueAction[],signals:QueueSignal[],canFollow:boolean,impact:string[],withdrawImpact?:string[]
}
// 只给本机用户显示所在范围的任务摘要。输入快照、目录路径、回合与内部占用凭证保留在服务。
export type QueueGroup={
  scopeId:string,scope:string,taskId:string|null,version:number,goal:string,delivery:string,lead:string,
  status:string,token:string,canPause:boolean,sameOwner:boolean,rows:QueueRow[],
  budget:{limit:number,used:number,held:number,revision:number}
}
export type QueueEvent={seq:number,at:string,title:string,label:string,detail:string}
export type QueueView={capacity:number,occupied:number,groups:QueueGroup[],events:QueueEvent[]}
export type QueueAnswer={
  view:QueueView,notice?:string,changed?:string[],
  restored?:{lane:string,body:string,question:boolean},restoreBlocked?:boolean
}

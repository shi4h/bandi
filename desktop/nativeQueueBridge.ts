import type {DatabaseSync} from 'node:sqlite'
import type {NativeQueueCommand,NativeQueueReview,NativeQueueStage} from '../shared/queue'
import type {Item} from './queueRecords'

// 只有宿主明确构造的安全说明可以跨进程展示。客户端原错可能带目录、账号或命令，不能直接回显。
export class NativeQueueIssue extends Error {}
export type NativeConfirm=Extract<NativeQueueCommand,{kind:'nativeConfirm'}>
export type NativePreview=Extract<NativeQueueCommand,{kind:'nativePreview'}>
export type NativeQueuePort={
  preview:(command:NativePreview)=>NativeQueueReview
  // 磁盘核对、落地决定、实际执行分别位于写事务之前、之内和之后，不在锁内等引擎。
  authorize:(command:NativeConfirm)=>{record:()=>string,activate:()=>void}
  reconcile:(item:Item)=>{notice:string,resolved:boolean}
  check:()=>void
  capacityChanged:()=>void
  stage:(item:Item)=>NativeQueueStage|undefined
}

// 原生连接能力只由服务登记。即使该连接暂时未装入运行器，库的用途标记仍会拒绝模拟投递和回执。
export const nativeQueuePorts=new WeakMap<DatabaseSync,NativeQueuePort>()

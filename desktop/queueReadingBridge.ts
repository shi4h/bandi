import type {DatabaseSync} from 'node:sqlite'
import type {ReadingCommand,ReadingResult,QueueRow} from '../shared/queue'
import type {Item} from './queueRecords'

type ReadingPort={
  visible:(item:Item)=>QueueRow['reading']
  canResumeQuestion:(item:Item)=>boolean
  handle:(command:ReadingCommand)=>ReadingResult
  check:()=>void
}

// 仅受控新库的宿主可注入实际执行端。普通队列构建只认识此接口，不从数据库记录或页面字段猜测能力。
export const readingPorts=new WeakMap<DatabaseSync,ReadingPort>()

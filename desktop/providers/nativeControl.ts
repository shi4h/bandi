import {z} from 'zod'
import type {StopReceipt} from '../../shared/agent'

const running=z.object({id:z.string().min(1),cwd:z.string().min(1),modelProvider:z.string().min(1),
  ephemeral:z.literal(true),status:z.object({type:z.literal('active')}),turns:z.array(z.unknown()).length(0)})

/** 对照刚握手的 owner，只认可本次客户端 data 给出的活动临时线程。工作目录只作字符串比较，不能打开回包指定的路径。 */
export function codexActive(data:unknown,owner:{id:string;cwd:string;modelProvider:string}):boolean {
  const result=running.safeParse(data)
  // 请求没有要历史，若回包主动附带其他回合也不可借其推断状态，更不能把这些内容交给工作台。
  return result.success&&result.data.id===owner.id&&result.data.cwd===owner.cwd&&result.data.modelProvider===owner.modelProvider
}

/** 将 protocol 对应的原调用终态 value 映射为可保存的事实。自然完成与主动取消分列，失联或其他信号一律未知。 */
export function stopResult(protocol:'Codex'|'ACP',value:unknown):StopReceipt['end'] {
  if(protocol==='Codex'&&value==='interrupted')return 'interrupted'
  if(protocol==='ACP'&&value==='cancelled')return 'cancelled'
  if(value===(protocol==='Codex'?'completed':'end_turn'))return 'completed'
  return 'unknown'
}

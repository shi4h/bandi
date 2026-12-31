import {policyPending} from '../shared/policy'
import {z} from 'zod'

// 锁屏只允许工作台定义的阶段，不能直接显示服务或模型返回的任意字符串。
const phase=z.enum(['正在测试验证','正在代码审核','已暂停',policyPending,'待确认','本轮结束，仍有排队工作','待验收',
  '需处理验证意见','待返修','已停止','执行异常','已取消'])
export const agentNotice=z.strictObject({phase,job:z.uuid().optional()})
export type AgentNotice=z.infer<typeof agentNotice>
type NoticeKey={job?:string;phase:string}

/** 比较 last（可选上次事件及毫秒时间）与 next（NoticeKey），按 now、windowMs（number 毫秒）判断是否发送 boolean。 */
export function shouldNotify(last:NoticeKey&{at:number}|undefined,next:NoticeKey,now:number,windowMs=60_000):boolean {
  return !last||last.job!==next.job||last.phase!==next.phase||now-last.at>=windowMs
}

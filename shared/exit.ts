import {z} from 'zod'

// 主进程只接收固定类别的非负计数。不能用任职、草稿内容、外部线程或可执行动作填充退出清单。
const number=z.int().nonnegative()
export const exitDrafts=z.strictObject({
  personal:number,organization:number,plan:number,document:number,queue:number,decision:number,reply:number,submitting:number
})
export type ExitDrafts=z.infer<typeof exitDrafts>

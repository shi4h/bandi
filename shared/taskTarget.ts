import {z} from 'zod'

// 窗口只能指向一个已确认任务和明确的任职，不接收自报姓名、执行参数或权限结论。
export const taskTarget=z.strictObject({
  taskId:z.string().min(1).max(100),version:z.int().positive(),postId:z.uuid(),permission:z.int().positive(),
  role:z.enum(['lead','delivery']),leadRevision:z.int().nonnegative()
})
export const taskDraft=z.strictObject({
  target:taskTarget,body:z.string().max(8000),revision:z.int().nonnegative(),mode:z.enum(['discuss','new','change'])
})
export type TaskTarget=z.infer<typeof taskTarget>
export type TaskDraft=z.infer<typeof taskDraft>

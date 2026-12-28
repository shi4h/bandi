import {__PROJECT_SEED__ as project} from '../tests/projectInject'
import {winParallel} from '../tests/winParallel'
import type {ReviewCommand,ReviewAnswer} from '../shared/review'

declare const __WIN_ROLE__:string
declare const __PROJECT_CHANNEL__:string

/** 只在同版新库首次创建时路由。双仓保留原逐次审批，并发只读任务只接独立通道，空载和基础回归没有交付资格。 */
export function __PROJECT_SEED__(session:Parameters<typeof project>[0]) {
  const mode=__WIN_ROLE__
  if(mode==='bench')return project(session)
  // 基础和并发场景未挂接交付管道。若保留 idle，窗口会显示无法消费的提议按钮，需与重开保持一致。
  session.tracking?.close()
  if(/^p[124]$/.test(mode))return winParallel(session,__PROJECT_CHANNEL__,Number(mode[1]))
  // 零档既不创建任务也不连接引擎。未知用途必须失败，不能把传错参数的并发轮次算作空载。
  if(mode!=='base'&&mode!=='p0')throw Error('SCOPE_DENIED')
  return async({requestId}:ReviewCommand):Promise<ReviewAnswer>=>({requestId,error:'SCOPE_DENIED'})
}

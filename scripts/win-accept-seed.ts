import {__PROJECT_SEED__ as project} from '../tests/projectInject'
import {winParallel} from '../tests/winParallel'
import {DeskTracking} from '../desktop/reviewDesk'
import type {ReviewCommand,ReviewAnswer} from '../shared/review'

declare const __WIN_ROLE__:string
declare const __W20_DELIVERY__:boolean
declare const __PROJECT_CHANNEL__:string

/** 只在同版新库首次创建时路由。双仓保留原逐次审批，并发只读任务只接独立通道，空载和基础回归没有交付资格。 */
export function __PROJECT_SEED__(session:Parameters<typeof project>[0]) {
  const mode=__WIN_ROLE__
  const w20=typeof __W20_DELIVERY__==='boolean'&&__W20_DELIVERY__
  // 双仓实装要先由本人选定本地目录和本次任务，不能把预置双仓等同于已获开发授权。
  if(mode==='bench'&&w20)return project({...session,chooseDelivery:true})
  // 仅首次建库持有专门的等待对象，未接管道时只停用该对象。不能退回自动创建任务的临时双仓分支。
  if(mode==='desk'&&w20&&session.tracking instanceof DeskTracking)
    return project({...session,chooseDelivery:true,desk:true})
  if(mode==='bench'||w20&&(mode==='login'||/^cut[0-3]$/.test(mode)))return project(session)
  // 基础和并发场景未挂接交付管道。若保留 idle，窗口会显示无法消费的提议按钮，需与重开保持一致。
  session.tracking?.close()
  if(/^p[124]$/.test(mode))return winParallel(session,__PROJECT_CHANNEL__,Number(mode[1]))
  // 零档既不创建任务也不连接引擎。未知用途必须失败，不能把传错参数的并发轮次算作空载。
  // 个人无 Git 入口不具备双仓资格。即使带上同名虚构目录，交接仍按空通道处理。
  const empty=w20&&/^(?:roots|h10|h100|h1000|org|desk|desktext|paper|qread|asklost|memory|brief|lead|plan|qsim)$/.test(mode)
  if(!empty&&mode!=='base'&&mode!=='p0')throw Error('SCOPE_DENIED')
  return async({requestId}:ReviewCommand):Promise<ReviewAnswer>=>({requestId,error:'SCOPE_DENIED'})
}

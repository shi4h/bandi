import type {DatabaseSync} from 'node:sqlite'
import {stepSources} from '../queueSource'
import {isIsolatedProject} from '../queueState'
import {reserveProject} from '../projectCodex'
import type {ProviderInstances,ProposalPort} from './registry'

import {trialEngines} from './policy'
export {trialEngines}
type Request=Parameters<typeof reserveProject>[0]&{providers:ProviderInstances}
type Target={scopeId:string,taskId:string,version:number}

/** 解析确认版的独立复核选择，驱动只能按本次服务中显式绑定的实例收件。 */
export function reviewRoute(db:DatabaseSync,providers:ProviderInstances,target:Target) {
  const {scopeId,taskId,version}=target
  const [developer,reviewer]=stepSources(db,scopeId,taskId)
  if (developer?.engine!==trialEngines.proposal||reviewer?.engine!==trialEngines.review||
      developer.postId===reviewer.postId||reviewer.version!==version) throw Error('SCOPE_DENIED')
  const route=providers.resolve({scopeId,engine:reviewer.engine},'review')
  // 同一实例可有多份工作，交接权只绑定原任务和计划版。
  return route&&{...route,target:{scopeId,taskId,version},belongsTo:(connection:DatabaseSync)=>db===connection&&db.isOpen}
}

/** 仅在专用库从原任务定位这一步，资格失效时不允许预留。宿主端口不接触数据库或项目目录。 */
function proposalRoute(request:Request,purpose:'proposal'|'supplement') {
  const {db,key,providers}=request
  if (!isIsolatedProject(db)) throw Error('SCOPE_DENIED')
  const {scopeId,taskId,stepId,version}=key
  const work=stepSources(db,scopeId,taskId).find(item=>item.step===stepId)
  if (work?.engine!==trialEngines[purpose]||work.version!==version) throw Error('SCOPE_DENIED')
  const route=providers.resolve({scopeId,engine:work.engine},purpose)
  if (!route) throw Error('CAPABILITY_UNVERIFIED')
  return route
}

type Attempt={attemptId:string,start:(raw:unknown)=>void,lost:()=>void}

/** 先校验控制器启动回执，再许可单题投递。撤销、断管或错回合一律交回原尝试登记未知。 */
async function exchange(route:ReturnType<typeof proposalRoute>,attempt:Attempt,receive:(raw:unknown)=>void) {
  try {
    await route.run(async()=>{
      const port:ProposalPort=route.port
      attempt.start(await port.open(attempt.attemptId))
      // 资格可能在等待启动或接收时变化。先保留已经发生的启动计量，禁止接着发送或生成申请。
      if (!route.current()) throw Error('SCOPE_DENIED')
      const reply=await port.permitted()
      if (!route.current()) throw Error('SCOPE_DENIED')
      receive(reply)
    })
  } catch (error) {
    attempt.lost()
    throw error
  }
}

/** 首轮提议与安全停下后的补充使用同一实例、不同回合。确认新版或批准操作仍由原服务单独办理。 */
export async function propose(request:Request) {
  const selected=proposalRoute(request,'proposal')
  const run=reserveProject(request)
  await exchange(selected,run,raw=>run.publish(raw))
  return {
    lost:()=>run.lost(),finish:()=>run.finish(),
    // 仅转发停止状态会把已撤销误报成拒绝。完成后按需读取本轮服务核对的结果，不复制初始值或接受外层填报。
    get reversed(){return run.reversed},
    /** 仅原提议实例可接收最少进度。未声明补充能力时不冻结旧任务或预留第二次调用。 */
    async supplement(caseId:string) {
      const route=proposalRoute(request,'supplement')
      if (!selected.current()||route.instanceId!==selected.instanceId) throw Error('CAPABILITY_UNVERIFIED')
      const next=run.supplement(caseId)
      await exchange(route,next,raw=>next.receive(raw))
      return next
    }
  }
}

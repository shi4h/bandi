import {randomUUID} from 'node:crypto'
import {defaultProviderContinuationIdentity,withInstanceIdentity} from './one/identity'
import type {QuestionDriver} from './questions'
import type {Client} from './cliSession'
import type {ReviewInput} from '../reviewSession'

// 开发和补充只交换本次尝试号与受控证明。真正的写入、命令及验收没有对应的引擎端口。
export type ProposalPort={
  open:(attemptId:string)=>Promise<unknown>
  permitted:()=>Promise<unknown>
}
export type ReviewPort=(packet:{attemptId:string,input:ReviewInput},current:(candidate:unknown)=>boolean)=>Promise<unknown>
// 本机任务端口仅供宿主在核对后的尝试中取得客户端，不能从普通问答端或页面升级权限。
type Ports={question:QuestionDriver,proposal:ProposalPort,supplement:ProposalPort,review:ReviewPort,work:()=>Client}
type Purpose=keyof Ports
type Target={scopeId:string,engine:string}
type Config=Target&{
  instanceId:string,driverKind:string,ports:Partial<Ports>
  available:()=>boolean
  dispose?:()=>void
}
type Entry={config:Config,busy:boolean,stop?:AbortController}
type Choice={entry:Entry,generation:string}

/** 以独立字段编码，范围或实例名称中即使含分隔符也不会与别的目标碰撞。 */
function key(scopeId:string,...parts:string[]) {
  return JSON.stringify([scopeId,...parts])
}

/** 配置归宿主所有。仅做被动状态检查，认证失效或控制器不可读时拒绝，不能尝试其他实例。 */
function available(entry:Entry) {
  try {return entry.config.available()===true} catch {return false}
}

/** 每次服务开机新建，实例和用途选择均不从旧队列、聊天历史或客户端环境恢复。 */
export class ProviderInstances {
  private entries=new Map<string,Entry>()
  private choices=new Map<string,Choice>()
  private closed=false

  /** 一个实例只能属于一个范围。先登记独立端口，再由宿主明确选择，不自动启用首个可用账号。 */
  register(config:Config) {
    const {scopeId,instanceId,driverKind,engine}=config
    const id=key(scopeId,instanceId)
    if (this.closed||this.entries.has(id)||[scopeId,instanceId,driverKind,engine].some(v=>!v||v.trim()!==v))
      throw Error('INVALID_REQUEST')
    // 固定该代实例的函数引用，替换驱动须撤下原实例，防止在用户确认后换掉传输端。
    const ports={...config.ports}
    if (ports.question) ports.question=Object.freeze({...ports.question})
    if (ports.proposal) ports.proposal=Object.freeze({...ports.proposal})
    if (ports.supplement) ports.supplement=Object.freeze({...ports.supplement})
    this.entries.set(id,{config:{...config,ports},busy:false})
  }

  /** 宿主只看本范围内的能力摘要，端口、账号凭据和在途资料不出注册表。 */
  list(scopeId:string) {
    return [...this.entries.values()].filter(entry=>entry.config.scopeId===scopeId).map(entry=>{
      const {config,busy}=entry
      const {continuationKey}=defaultProviderContinuationIdentity(config)
      const identity=withInstanceIdentity({...config,continuationGroupKey:key(scopeId,continuationKey)})
      // 只列实际挂载的用途。入口存在、可用、已经选中三者分别判断。
      const purposes=Object.keys(config.ports).filter(name=>!!config.ports[name as Purpose])
      return identity({engine:config.engine,available:available(entry),busy,purposes})
    })
  }

  /** 仅切换指定范围、引擎和用途。切换后再切回仍要重新确认，在途调用继续归原实例。 */
  select(scopeId:string,instanceId:string,purpose:Purpose) {
    const entry=this.entries.get(key(scopeId,instanceId))
    if (!entry?.config.ports[purpose]) throw Error('CAPABILITY_UNVERIFIED')
    const id=key(scopeId,entry.config.engine,purpose)
    if (this.choices.get(id)?.entry!==entry) this.choices.set(id,{entry,generation:randomUUID()})
  }

  /** 只在已选择且能力匹配时发放短期引用。项目分阶段发送需反复核验这一次选择。 */
  resolve<K extends Purpose>({scopeId,engine}:Target,purpose:K) {
    const id=key(scopeId,engine,purpose),choice=this.choices.get(id)
    if (!choice) return
    const {entry,generation}=choice,{config}=entry
    const port=config.ports[purpose]
    if (!port||entry.busy||!available(entry)) return
    // 重装同名实例也不得接收旧核对和原回包。已经开始的问答只看原实例是否仍在。
    const registered=()=>this.entries.get(key(scopeId,config.instanceId))===entry
    const current=()=>registered()&&this.choices.get(id)===choice&&available(entry)
    const ready=()=>!entry.busy&&current()
    /** 未实测并发时每个实例只接一轮。停止只发信号，终态与计量由原业务回执核实。 */
    async function run<T>(invoke:(signal:AbortSignal)=>Promise<T>) {
      if (!ready()) throw Error('CAPABILITY_UNVERIFIED')
      const stop=new AbortController()
      entry.busy=true
      entry.stop=stop
      try {
        // 失联后驱动可能永远不返回，或在撤销后才报告失败。两者都不得把未知改判为明确失败。
        const revoked=new Promise<never>((_,reject)=>{
          stop.signal.addEventListener('abort',()=>reject(Error('OUTCOME_UNKNOWN')),{once:true})
        })
        const result=await Promise.race([revoked,invoke(stop.signal)])
        if (!registered()||stop.signal.aborted) throw Error('OUTCOME_UNKNOWN')
        return result
      } finally {
        entry.busy=false
        entry.stop=undefined
      }
    }
    return {instanceId:config.instanceId,generation,port,current,ready,run}
  }

  /** 先撤销全部选择，再通知本实例的传输端停下。断开并不等同于远端已停止。 */
  remove(scopeId:string,instanceId:string) {
    const id=key(scopeId,instanceId),entry=this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    for (const [name,choice] of this.choices) if (choice.entry===entry) this.choices.delete(name)
    // 清理异常不能使已注销的配置重新可用，也不得影响其余实例的关闭。
    entry.stop?.abort()
    try {entry.config.dispose?.()} catch { /* 失联按原尝试核实，禁止重启客户端。 */ }
  }

  /** 服务退出撤销全部临时身份，避免页面重载或重连时以旧资格投递。 */
  close() {
    this.closed=true
    for (const {config} of this.entries.values()) this.remove(config.scopeId,config.instanceId)
  }
}

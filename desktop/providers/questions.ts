import {isDeepStrictEqual} from 'node:util'
import type {Records} from '../records'
import type {Provider,Route} from '../question'
import type {PreparedInput} from '../input'
import {textInput} from '../readonly'
import type {ProviderInstances} from './registry'

type Packet=ReturnType<typeof textInput>
type Metadata=Pick<PreparedInput,'engine'|'permission'|'scopeId'|'requestedModel'>
type Inspection=Omit<Route,'transport'|'generation'>&{
  transport:(packet:Packet,emit:(text:string)=>void,signal:AbortSignal,canSend:()=>boolean)=>ReturnType<Route['transport']>
}
export type QuestionDriver={
  maxBytes:number
  excerpts:boolean
  probe:(target:Metadata)=>Inspection|undefined
  // 仅供宿主在本地比对固定验收题，不向被探测的客户端提供预览资料。
  accepts?:(packet:Packet)=>boolean
}

/** 在受理前排除超出实例输入能力的整份问答。不截断原件、不移除引用，也不自动更换接收方。 */
function supports(driver:QuestionDriver,packet:Packet) {
  if (packet.excerpts.length&&driver.excerpts!==true) return false
  if (!Number.isSafeInteger(driver.maxBytes)||Buffer.byteLength(JSON.stringify(packet))>driver.maxBytes) return false
  return !driver.accepts||driver.accepts(structuredClone(packet))===true
}

/** 从服务已选实例生成问答核对。权限与实测包仍由 Questions 和受理事务独立验证。 */
export function questionProvider(instances:ProviderInstances,records:Records):Provider {
  return input=>{
    const {scopeId,engine,permission}=input
    const binding=instances.resolve({scopeId,engine},'question')
    if (!binding) return
    const {port,generation,instanceId}=binding
    const expected=textInput(input)
    if (!supports(port,expected)) return
    // profileRef 是既有证据和历史记录中的配置引用。只接收本范围内该实例的报告，禁止串用同驱动另一账号。
    const route=port.probe({scopeId,engine,permission,...(input.requestedModel?{requestedModel:input.requestedModel}:{})})
    if (!route||route.current.profileRef!==instanceId||typeof route.transport!=='function') return
    const {current,evidence,recipient,notice,transport}=route
    // ACP 初始化可能跨越撤权或配置切换，发送前再次核对原任职。受理已清空草稿，不能重新读取下一份输入。
    const canSend=()=>{
      const actor=records.identity()
      return binding.current()&&actor.scopeId===scopeId&&actor.botId===input.botId&&
        actor.permission===permission&&actor.skill===input.skill&&actor.skillRevision===input.skillRevision
    }
    let used=false
    return {current,evidence,recipient,notice,generation,
      /** 同一受理最多投递一次。按次停止与整实例撤销都必须在最终外发及收件时生效。 */
      async transport(packet,emit,stop) {
        if (used||!canSend()||!isDeepStrictEqual(packet,expected)) throw Error('OUTCOME_UNKNOWN')
        used=true
        return binding.run(revoked=>{
          const signal=stop?AbortSignal.any([revoked,stop]):revoked
          return transport(packet,text=>{if (!signal.aborted) emit(text)},signal,()=>!signal.aborted&&canSend())
        })
      }}
  }
}

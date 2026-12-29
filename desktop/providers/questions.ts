import {nativeTools,nativePolicy} from '../nativeMode'
import {isDeepStrictEqual} from 'node:util'
import type {Records} from '../records'
import type {Provider,Route} from '../question'
import type {PreparedInput} from '../input'
import {textInput} from '../readonly'
import {memoryCurrent} from '../memoryInput'
import type {ProviderInstances} from './registry'
import type {UsageCallbacks} from '../nativePersonalUsage'

type Packet=ReturnType<typeof textInput>
type Metadata=Pick<PreparedInput,'engine'|'permission'|'scopeId'|'requestedModel'>
type Inspection=Omit<Route,'transport'|'generation'>&{
  transport:(packet:Packet,emit:(text:string)=>void,signal:AbortSignal,canSend:()=>boolean,
    stats?:UsageCallbacks)=>ReturnType<Route['transport']>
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
    // 角色、目录原文及模型只能进入已选原生实例。历史问答与同名验收端口不能获得这些字段。
    const extended=engine==='Gemini'||input.requestedModel||input.questionRole||input.project
    if(extended&&(!nativeTools||!records.personalDefault))return
    const binding=instances.resolve({scopeId,engine},'question')
    if (!binding) return
    const {port,generation,instanceId}=binding
    const expected=textInput(input)
    if (!supports(port,expected)) return
    // profileRef 是既有证据和历史记录中的配置引用。只接收本范围内该实例的报告，禁止串用同驱动另一账号。
    const route=port.probe({scopeId,engine,permission,...(input.requestedModel?{requestedModel:input.requestedModel}:{})})
    if (!route||route.current.profileRef!==instanceId||typeof route.transport!=='function') return
    // 改用本机客户端时不能把配置丢失视为允许回退中转，必须有同一平台和该引擎的已选实例。
    if(nativeTools&&(instanceId!=='cli-'+engine||route.current.policyRevision!==nativePolicy))return
    if(input.requestedModel&&route.current.model!==input.requestedModel)return
    const {current,evidence,recipient,notice,transport}=route
    // 原生启动可能跨越撤权、记忆撤销或配置切换，守卫前按原决定重查，不能读取已清空或下一份草稿。
    const canSend=()=>{
      const actor=records.identity()
      return binding.current()&&memoryCurrent(records,input)&&actor.scopeId===scopeId&&actor.botId===input.botId&&
        actor.permission===permission&&actor.skill===input.skill&&actor.skillRevision===input.skillRevision
    }
    let used=false
    return {current,evidence,recipient,notice,generation,
      /** 同一受理最多投递一次。按次停止与整实例撤销都必须在最终外发及收件时生效。 */
      async transport(packet,emit,stop,stats) {
        if (used||!canSend()||!isDeepStrictEqual(packet,expected)) throw Error('OUTCOME_UNKNOWN')
        used=true
        return binding.run(revoked=>{
          const signal=stop?AbortSignal.any([revoked,stop]):revoked
          // 观测回调只属于这次已领取的原生问答，不进入给客户端的正文，不能改变投递权限。
          return transport(packet,text=>{if (!signal.aborted) emit(text)},signal,()=>!signal.aborted&&canSend(),stats)
        })
      }}
  }
}

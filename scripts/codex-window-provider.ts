import {createConnection} from 'node:net'
import type {QuestionDriver} from '../desktop/providers/questions'
import type {Transport} from '../desktop/delivery'
import {isDeepStrictEqual} from 'node:util'

// 只在测试窗口编译到临时副本。此进程不接触用户配置、认证值、外部 URL 或任意客户资料。
const context=JSON.parse(process.env.BANDI_WINDOW_CASE!)
const {runId,verifiedAt,checks,expected,profile,policy,version,model}=context
const pipe=process.env.BANDI_WINDOW_PIPE!
let consumed=false

/** 仅向本次测试的本机管道交付一次虚构题。超时、断开和格式异常一律待核实，不自动补发。 */
const forward:Transport=async (packet,emit)=>{
  if (consumed||!isDeepStrictEqual(packet,expected)||!/^bandi-[a-f0-9]{32}$/.test(pipe)) throw Error('UNKNOWN')
  consumed=true
  return new Promise((resolve,reject)=>{
    const socket=createConnection('\\\\.\\pipe\\'+pipe)
    let response=''
    // 只在一次独立连接传输规则、虚构题目与已选片段。失败不回显任何报文。
    socket.setEncoding('utf8')
    socket.setTimeout(95000,()=>socket.destroy(Error('UNKNOWN')))
    socket.on('error',reject)
    socket.on('connect',()=>socket.write(JSON.stringify(packet)+'\n'))
    socket.on('data',chunk=>{
      response+=chunk
      if (response.length>32000) socket.destroy(Error('UNKNOWN'))
    })
    // 最终回执还要由实际服务校验来源范围与尝试归属。
    socket.on('end',()=>{
      try {
        const result=JSON.parse(response)
        // 丢失终态时只把控制程序已经核验的片段交给增量入口，不伪造引用、失败终态或可重试结论。
        if (context.interrupt===true) {
          if (result && Object.keys(result).length===1 && typeof result.partial==='string' &&
              result.partial.length>0 && result.partial.length<=2000) emit(result.partial)
          return reject(Error('UNKNOWN'))
        }
        resolve(result)
      }
      catch {reject(Error('UNKNOWN'))}
    })
  })
}

/** 仅匹配本轮明示的单道虚构题和两个选区。证据由独立验收驱动传入，正式应用不读取此模块。 */
export const instanceId=profile
export const driverKind='codex-app-server'
export const questionDriver:QuestionDriver={
  maxBytes:256000,excerpts:true,accepts:packet=>isDeepStrictEqual(packet,expected),probe
}

/** 核对宿主预先验证的本轮配置，只有受理后才通过本次管道投递。 */
function probe(input:Parameters<QuestionDriver['probe']>[0]):ReturnType<QuestionDriver['probe']> {
  if (consumed||input.engine!=='Codex') return
  const current={engine:input.engine,scopeId:input.scopeId,profileRef:profile,clientVersion:version,model,
    accountRef:'temporary-'+runId,policyRevision:policy,permissionRevision:String(input.permission),
    toolsRevision:'projection-1',isolatedContext:true,nativeMemory:false,threadReadOnly:true,
    turnReadOnly:true,hostActionsDisabled:true,nativeApprovalEnforced:true}
  // 四项实测须来自本轮同一控制进程，任一缺项交给正式准入函数拒绝。
  const evidence={kind:'observed',runId,profile:current,verifiedAt,expiresAt:verifiedAt+120000,
    checks:Object.fromEntries(Object.entries(checks).map(([id,ok])=>
      [id,{runId,evidenceRef:runId+'/'+id,result:ok===true?'passed':'unknown'}]))}
  const local=profile==='仅本机环回'&&policy==='P1-CDX-LOCAL-01'
  const recipient=local?'Codex · '+profile:'指定第三方 HTTP 中转 · '+profile
  const notice=local?'仅虚构题，明文传输限本机环回，合成答复。':
    '明文传输可能暴露密钥和内容。仅限本次虚构题。原生只读，操作须本人审批。'
  return {current,evidence,recipient,notice,transport:forward}
}

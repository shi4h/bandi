import {appendFileSync,writeFileSync} from 'node:fs'
import {createConnection} from 'node:net'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {Channel} from '../desktop/channel'
import type {Simulator} from '../desktop/step'
import {createTaskTrial} from '../desktop/taskTrial'
import {provider as original} from './task-fixture'

// 只编入本次独立窗口。原聊天用固定模拟定稿，任务另取独立证明。此进程不读取用户配置、认证和中转地址。
export const provider=original
const context=JSON.parse(process.env.BANDI_TRIAL_CASE!)
const pipe=process.env.BANDI_TRIAL_PIPE!
const {runId,model,verifiedAt,checks,profile,policy,version,goal,criteria,mode}=context
const source='【模拟】两份日期不一致，最终日期待确认。'
const parts=['计划 6 月 18 日上线，周三再核对准备情况。','建议改到 6 月 20 日，等产品负责人确认。',
  'A6  上线准备清单已完成首轮核对，最终日期待确认。']
const excerpts=parts.map((text,index)=>({number:index+1,text}))
const tasks={
  normal:['整理上线计划','先列原计划，再列变更建议和准备进展，标明日期待确认。'],
  lost:['整理上线准备进展','先列准备进展，再列原计划和变更建议，标明日期待确认。'],
  failed:['核对签发人姓名','须有签字原文才能提交，缺少签字依据时明确报告无法交付。']
} as const
type Mode=keyof typeof tasks

/** 双重核实固定样本。验证入口不能将其他草稿、单次引擎覆盖或文档片段作为新增任务发出。 */
function verifyCase() {
  if (!/^bandi-[a-f0-9]{32}$/.test(pipe)||!Object.hasOwn(tasks,mode)) throw Error('INVALID_REQUEST')
  const [label,condition]=tasks[mode as Mode]
  const suffix=typeof goal==='string'?goal.slice(label.length):''
  if (!/^（T-[0-9A-F]{12}）$/.test(suffix)||goal!==label+suffix||criteria!==condition)
    throw Error('INVALID_REQUEST')
}

/** 逐个计数确认提交。丢回执组只在服务已经持久化新首版后，向窗口模拟与真实超时相同的失联响应。 */
function installFault() {
  const receive=Channel.prototype.receive
  let dropped=false
  Channel.prototype.receive=async function(raw,paths) {
    if (!raw||typeof raw!=='object'||!('op' in raw)||raw.op!=='task.confirm')
      return receive.call(this,raw,paths)
    appendFileSync(join(__dirname,'trial-confirms'),'1')
    const reply=await receive.call(this,raw,paths)
    // 先观察完整的当前任务回执，绝不将原调用失败或启动前的错误伪装成写后失联。
    const work=reply.status?.work
    if (mode!=='lost'||dropped||!work?.trial||work.document?.version!==1||
        work.state!=='submitted'||work.confirmationId!==reply.requestId) return reply
    dropped=true
    writeFileSync(join(__dirname,'trial-dropped'),'1',{flag:'wx'})
    return {requestId:reply.requestId,error:'OFFLINE'}
  }
}

/** 仅允许严格核验过的原文和模型排序结果，任何其他文本、动作或终态一律保留待核实。 */
function receipt(raw:string) {
  const value=JSON.parse(raw)
  if (JSON.stringify(value)!==raw.replace(/\r?\n$/,'')) throw Error('OUTCOME_UNKNOWN')
  // 仅信任本机控制端在进入执行器之前的明确拒绝。超时、断流和无回执仍走待核实分支。
  if (isDeepStrictEqual(value,{state:'not_started'})) return {state:'not_started' as const}
  if (mode==='failed'&&isDeepStrictEqual(value,{state:'failed'})) return {state:'failed' as const}
  // 成品正文只允许由原三处事实和一条待确认结论组成，不能把额外材料或来源路径写回本地。
  const order=mode==='lost'?[3,1,2]:[1,2,3]
  const lines=order.map(n=>parts[n-1]+' ['+n+']')
  const result=[...lines,'待核实：最终上线日期待产品负责人确认。'].join('\n')
  if (mode==='failed'||!isDeepStrictEqual(value,{state:'submitted',result})) throw Error('OUTCOME_UNKNOWN')
  return {state:'submitted' as const,result}
}

/** 本批临时命名管道只接一条已领取任务。任何异常都不重试，返回的标识由本服务从原领取包补齐。 */
const execute:Simulator=async packet=>{
  appendFileSync(join(__dirname,'trial-calls'),'1')
  const {sessionId,turnId,attemptId,...data}=packet
  // 本地固定样本不符时尚未打开管道。旧逻辑把这类拒绝也当成未知，导致未启动的预留无法释放。
  if (!isDeepStrictEqual(data,{goal,criteria,message:source,excerpts}))
    return {sessionId,turnId,attemptId,state:'not_started'}
  // 进程异常后也不得再次发起同一项。临时标记只负责防重，实际调用次数用独立追加记录核实。
  writeFileSync(join(__dirname,'trial-started'),'1',{flag:'wx'})
  return new Promise((resolve,reject)=>{
    const socket=createConnection('\\\\.\\pipe\\'+pipe)
    let raw=''
    socket.setEncoding('utf8')
    socket.setTimeout(125000,()=>socket.destroy(Error('OUTCOME_UNKNOWN')))
    // 原始报文不进日志。任务、尝试和线程标识只在服务内部留存，不交给模型。
    socket.on('error',()=>reject(Error('OUTCOME_UNKNOWN')))
    socket.on('connect',()=>socket.write(JSON.stringify(data)+'\n'))
    socket.on('data',chunk=>{
      raw+=chunk
      if (raw.length>4096) socket.destroy(Error('OUTCOME_UNKNOWN'))
    })
    // 只有终态可核实时才可解除预留。对方主动关闭或响应截断不能当成“未启动”。
    socket.on('end',()=>{
      try {resolve({sessionId,turnId,attemptId,...receipt(raw)})}
      catch {reject(Error('OUTCOME_UNKNOWN'))}
    })
  })
}

verifyCase()
installFault()
export const harness=createTaskTrial({runId,model,verifiedAt,checks,profile,policy,version},execute)

import {z} from 'zod'
import {assess} from '../admission'
import type {QuestionDriver} from './questions'
import {parseSessionModeState} from './one/sessionConfig'

// 连接器由本机宿主提供独立空目录和短期双向管道，负责进程隔离、逐帧限长、超时和关闭。
// 只接受已经过 E01–E04 的配置。驱动不能指定命令、读取宿主环境或查询现有会话。
export type AcpConnection={
  cwd:string
  send:(frame:object)=>void
  receive:()=>Promise<unknown>
  close:()=>void
}
type Probe=NonNullable<ReturnType<QuestionDriver['probe']>>
type Setup={
  agentName:string,modeId:string,maxBytes:number,excerpts:boolean
  inspect:()=>Omit<Probe,'transport'>|undefined
  connect:(signal:AbortSignal)=>Promise<AcpConnection>
}
// 会话与账号标识必须原样匹配，不能靠裁剪空白把另一会话的消息并入本轮。
const id=z.string().min(1).max(256).refine(value=>value.trim()===value)
const choice=z.object({value:id,name:id,description:z.string().optional()})
const select=z.object({category:z.enum(['mode','model']),type:z.literal('select'),currentValue:id,
  options:z.array(z.union([choice,z.object({options:z.array(choice)})]))})
const session=z.object({
  sessionId:id,
  modes:z.object({currentModeId:id,availableModes:z.array(z.object({id,name:id}))}).optional(),
  models:z.object({currentModelId:id,availableModels:z.array(z.object({modelId:id}))}).optional(),
  configOptions:z.array(select).optional()
})
const init=z.object({protocolVersion:z.literal(1),agentInfo:z.object({name:id,version:id}),agentCapabilities:z.object({})})
const notification=z.strictObject({jsonrpc:z.literal('2.0'),method:z.literal('session/update'),
  params:z.strictObject({sessionId:id,update:z.strictObject({
    sessionUpdate:z.enum(['agent_message_chunk','agent_thought_chunk']),messageId:id.optional(),
    content:z.strictObject({type:z.literal('text'),text:z.string().max(64000)})})})})
const answer=z.strictObject({text:z.string().trim().min(1).max(64000),citations:z.array(z.int().positive()).max(8000)})

/** 只接受当前请求号的成功回包，错误、反向操作和通知不能充当握手或终态。 */
function result(frame:unknown,request:number) {
  return z.strictObject({jsonrpc:z.literal('2.0'),id:z.literal(request),result:z.record(z.string(),z.unknown())}).parse(frame).result
}

/** 同时核对新旧两种原生声明。模式名只用于核对实测配置，本身不证明只读或工具已经关闭。 */
function validateSession(frame:unknown,modeId:string,model:string) {
  const opened=session.parse(result(frame,2))
  const options=opened.configOptions??[]
  const modes=parseSessionModeState(opened)
  if (!modes||modes.currentModeId!==modeId||modes.availableModes.filter(m=>m.id===modeId).length!==1)
    throw Error('CAPABILITY_UNVERIFIED')
  // 不使用默认模型哨兵，也不主动设置模式。声明冲突或实际模型未知时在投递前退出。
  if (model==='Default'||new Set(options.map(o=>o.category)).size!==options.length||
      !opened.models&&!options.some(o=>o.category==='model')) throw Error('CAPABILITY_UNVERIFIED')
  if (opened.models&&(opened.models.currentModelId!==model||
      opened.models.availableModels.filter(m=>m.modelId===model).length!==1)) throw Error('CAPABILITY_UNVERIFIED')
  // 分组选择也必须唯一命中当前配置，不能把“存在这个选项”解释成它正在生效。
  for (const option of options) {
    const expected=option.category==='mode'?modeId:model
    const values=option.options.flatMap(item=>'options' in item?item.options:[item])
    if (option.currentValue!==expected||values.filter(v=>v.value===expected).length!==1) throw Error('CAPABILITY_UNVERIFIED')
  }
  return opened.sessionId
}

/** 仅本会话的首个可见消息可形成答复。思考过程不对外展示，任何工具、审批或变更通知均中止本轮。 */
async function collect(pipe:AcpConnection,sessionId:string,signal:AbortSignal) {
  let body='',message:string|undefined,started=false
  for (let count=0;count<2048;count++) {
    const frame=await pipe.receive()
    signal.throwIfAborted()
    // 仅在收到同号终态时交给业务层，断管或主动中断均不从增量猜测费额和完成状态。
    if (frame&&typeof frame==='object'&&'id' in frame) {
      z.strictObject({stopReason:z.literal('end_turn'),usage:z.object({totalTokens:z.int().nonnegative()}).optional()})
        .parse(result(frame,3))
      return answer.parse(JSON.parse(body))
    }
    const {params}=notification.parse(frame)
    if (params.sessionId!==sessionId) throw Error('OUTCOME_UNKNOWN')
    if (params.update.sessionUpdate==='agent_thought_chunk') continue
    // ACP 允许不提供消息号，但一旦提供，后续必须保持同一口径。
    if (started&&message!==params.update.messageId) throw Error('OUTCOME_UNKNOWN')
    started=true
    message=params.update.messageId
    body+=params.update.content.text
    if (body.length>128000) throw Error('OUTCOME_UNKNOWN')
  }
  throw Error('OUTCOME_UNKNOWN')
}

/** 使用全新会话，初始化期间不送正文。接收方、证据或生效配置变化时即使确认号有效也不得继续。 */
async function turn(pipe:AcpConnection,setup:Setup,input:{
  signal:AbortSignal,profile:Probe['current'],current:()=>boolean,prompt:string
}) {
  const {signal,profile,current,prompt}=input
  signal.throwIfAborted()
  pipe.send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}})
  const {agentInfo}=init.parse(result(await pipe.receive(),1))
  if (agentInfo.name!==setup.agentName||agentInfo.version!==profile.clientVersion) throw Error('CAPABILITY_UNVERIFIED')
  // 此处只传独立临时目录，不把工作台目录和工具服务挂入客户端。
  signal.throwIfAborted()
  pipe.send({jsonrpc:'2.0',id:2,method:'session/new',params:{cwd:pipe.cwd,mcpServers:[]}})
  const sessionId=validateSession(await pipe.receive(),setup.modeId,profile.model)
  if (!current()||signal.aborted) throw Error('CAPABILITY_UNVERIFIED')
  // 会话只使用一次。请求停止不代表收到停止回执，连接器关闭后按原尝试核实。
  pipe.send({jsonrpc:'2.0',id:3,method:'session/prompt',params:{sessionId,prompt:[{type:'text',text:prompt}]}})
  return collect(pipe,sessionId,signal)
}

/** 通用 ACP 只提供经宿主实测的文本问答，不推断项目、审批、续跑、写文件或主动停止能力。 */
export function acpQuestions(config:Setup):QuestionDriver {
  const setup={...config}
  const format='只返回 JSON 对象，text 为回答，citations 为引用片段编号数组。'
  // 输入上限计入本适配器增加的格式要求，避免原选区恰好到上限时仍在受理后超量。
  const overhead=Buffer.byteLength(JSON.stringify({format}))-1
  return {excerpts:setup.excerpts,maxBytes:setup.maxBytes-overhead,
    probe(target) {
      const inspected=setup.inspect()
      if (!inspected) return
      const {current:profile,evidence,recipient,notice}=inspected
      const {proofKey}=assess({...target,current:profile},evidence)
      // 两次握手之间可能过期或撤权。每次新会话在真正投递前重查同一接收方与同一批实测。
      const current=()=>{
        const now=setup.inspect()
        return !!proofKey&&now?.recipient===recipient&&now.notice===notice&&
          assess({...target,current:now.current},now.evidence).proofKey===proofKey
      }
      return {...inspected,async transport(packet,_emit,signal,canSend) {
        const prompt=JSON.stringify({...packet,format})
        if (!current()) throw Error('CAPABILITY_UNVERIFIED')
        const pipe=await setup.connect(signal)
        // 任一握手阶段失联均需释放管道。关闭仅执行一次，避免对已回收资源继续操作。
        let closed=false
        const close=()=>{if (!closed) {closed=true;pipe.close()}}
        signal.addEventListener('abort',close,{once:true})
        try {return await turn(pipe,setup,{signal,profile,current:()=>canSend()&&current(),prompt})}
        finally {signal.removeEventListener('abort',close);close()}
      }}
    }}
}

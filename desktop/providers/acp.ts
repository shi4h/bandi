import {z} from 'zod'
import {assess} from '../admission'
import type {QuestionDriver} from './questions'
import {parseSessionModeState} from './one/sessionConfig'
import {isAcpEnd} from './nativeControl'

// 连接器由本机宿主提供独立空目录和短期双向管道，负责进程隔离、逐帧限长、超时和关闭。
// 既有受控驱动与 Mac 个人客户端共用连接契约，各自核对会话。连接器只允许宿主固定的命令。
export type AcpConnection={
  cwd:string
  send:(frame:object)=>void
  receive:()=>Promise<unknown>
  close:()=>void
  // 仅本机会话可把已核实的终态用量交给所属任务。通知中的上下文占用不代表本轮消耗。
  reportTokens?:(count:number)=>void
  // 仅绑定当前临时会话的原生事件，供任务调度核算预留；历史协议无需实现这些回调。
  started?:()=>void
  ended?:(state:string)=>void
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

/** 按 opened（会话声明）为 pipe（AcpConnection）上的 sessionId（string）选择 model（string）。
 * 返回 Promise<void>，必须先获得对应配置回执，拒绝时停止发送本题。 */
async function selectModel(pipe:AcpConnection,sessionId:string,opened:Record<string,unknown>,model:string) {
  const options=z.array(z.object({category:z.string().optional()}).passthrough()).parse(opened.configOptions??[])
  const setting=options.find(option=>option.category==='model')
  const config=z.object({id,type:z.literal('select'),currentValue:id})
  if(setting) {
    const selected=config.parse(setting)
    if(selected.currentValue===model)return
    pipe.send({jsonrpc:'2.0',id:5,method:'session/set_config_option',params:{sessionId,configId:selected.id,value:model}})
  } else {
    if(opened.models && session.shape.models.unwrap().parse(opened.models).currentModelId===model)return
    pipe.send({jsonrpc:'2.0',id:5,method:'session/set_model',params:{sessionId,modelId:model}})
  }
  for(let i=0;i<8;i++) {
    const frame=await pipe.receive()
    if(isLocalMetadata(frame,sessionId))continue
    const ack=result(frame,5)
    if(setting) {
      const values=z.array(z.object({id}).passthrough()).parse(ack.configOptions)
      if(config.parse(values.find(option=>option.id===setting.id)).currentValue!==model)throw Error('CLI_MODEL')
    }
    return
  }
  throw Error('CLI_MODEL')
}

/** 在 pipe（AcpConnection）建立新会话，核对 name、version（string）、计划模式和可选 model（模型 ID）。返回会话号 Promise<string>，握手不含草稿。 */
export async function openPersonalAcp(pipe:AcpConnection,name:string,version:string,model?:string) {
  pipe.send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{}}})
  const {agentInfo}=init.parse(result(await pipe.receive(),1))
  if(agentInfo.name!==name||agentInfo.version!==version)throw Error('CLIENT')
  pipe.send({jsonrpc:'2.0',id:2,method:'session/new',params:{cwd:pipe.cwd,mcpServers:[]}})
  const opened=result(await pipe.receive(),2)
  const sessionId=id.parse(opened.sessionId)
  if(name==='gemini-cli') {
    const modes=session.shape.modes.unwrap().parse(opened.modes)
    // Gemini 在临时目录可能回落到 default。仅在客户端声明支持时显式切到计划模式。
    if(modes.currentModeId!=='plan') {
      if(!modes.availableModes.some(mode=>mode.id==='plan'))throw Error('CLIENT')
      pipe.send({jsonrpc:'2.0',id:4,method:'session/set_mode',params:{sessionId,modeId:'plan'}})
      let frame=await pipe.receive()
      // Gemini 0.73 会在应答前以正文通知报告模式，命令列表也可能先到。仅丢弃同会话的明确模式回执。
      for(let i=0;i<4;i++) {
        const ack=notification.safeParse(frame)
        const mode=ack.success&&ack.data.params.sessionId===sessionId&&
          ack.data.params.update.sessionUpdate==='agent_message_chunk'&&ack.data.params.update.content.text==='[MODE_UPDATE] plan'
        if(!mode&&!isLocalMetadata(frame,sessionId))break
        frame=await pipe.receive()
      }
      result(frame,4)
    }
  }
  if(model) {
    try {await selectModel(pipe,sessionId,opened,model)} catch {throw Error('CLI_MODEL')}
  }
  return sessionId
}

/** 判断 frame（unknown）是否为 sessionId（string）所属的非正文通知，返回 boolean。工具调用或反向请求必须拒绝。 */
function isLocalMetadata(frame:unknown,sessionId:string) {
  return z.strictObject({jsonrpc:z.literal('2.0'),method:z.literal('session/update'),params:z.object({
    sessionId:z.literal(sessionId),update:z.object({sessionUpdate:z.enum(['available_commands_update','usage_update','session_info_update'])})
  })}).safeParse(frame).success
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

/** 从 pipe（AcpConnection）收集 sessionId（string）的可见答复。signal（AbortSignal）中断收件，local（boolean）允许本机通知。
 * preview（可选函数）只接收已核对的累计正文（string）。同号成功终态才通知 pipe 的可选用量接收方，返回终态正文 Promise<string>。 */
export async function collectAcp(pipe:AcpConnection,sessionId:string,signal:AbortSignal,local=false,preview?:(body:string)=>void) {
  let body='',message:string|undefined,started=false
  for (let count=0;count<2048;count++) {
    const frame=await pipe.receive()
    signal.throwIfAborted()
    // 仅在收到同号终态时交给业务层，断管或主动中断均不从增量猜测费额和完成状态。
    if (frame&&typeof frame==='object'&&'id' in frame) {
      const end=result(frame,3)
      if(local) {
        // 终态通常只带请求号。若客户端额外声明会话归属，不能凭同号采信另一个会话的正文和用量。
        if('sessionId' in end&&end.sessionId!==sessionId)throw Error('OUTCOME_UNKNOWN')
        if(!isAcpEnd(end.stopReason))throw Error('OUTCOME_UNKNOWN')
        pipe.started?.()
        pipe.ended?.(end.stopReason)
        if(end.stopReason!=='end_turn')throw Error('MODEL_FAILED')
        // 本机审核原先只有文本回执。只认本次答复的整数总量，缺项和异常均保留未知，不能将占用当作费用。
        const usage=z.object({totalTokens:z.int().nonnegative()}).safeParse(end.usage)
        if(usage.success)pipe.reportTokens?.(usage.data.totalTokens)
      } else z.strictObject({stopReason:z.literal('end_turn'),usage:z.object({totalTokens:z.int().nonnegative()}).optional()}).parse(end)
      return body
    }
    if(local&&isLocalMetadata(frame,sessionId))continue
    const {params}=notification.parse(frame)
    if (params.sessionId!==sessionId) throw Error('OUTCOME_UNKNOWN')
    if(local&&params.update.content.text.length)pipe.started?.()
    if (params.update.sessionUpdate==='agent_thought_chunk') continue
    // ACP 允许不提供消息号，但一旦提供，后续必须保持同一口径。
    if (started&&message!==params.update.messageId) throw Error('OUTCOME_UNKNOWN')
    started=true
    message=params.update.messageId
    body+=params.update.content.text
    if (body.length>128000) throw Error('OUTCOME_UNKNOWN')
    preview?.(body)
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
  return answer.parse(JSON.parse(await collectAcp(pipe,sessionId,signal)))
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

import type {OrgAnswer} from '../shared/org'
import type {PlanAnswer,PlanCommand} from '../shared/plan'

type Query=NonNullable<Window['organization']>
const refused=new Set(['INVALID_REQUEST','SCOPE_DENIED','SOURCE_CHANGED','SOURCE_LIMIT','REQUEST_CONFLICT','REVISION_CONFLICT'])

/** 只为同一窗口的待查请求生成稳定比较值。实际指令由主进程和服务按契约校验，避免在普通应用重复打包校验库。 */
function intentKey(command:PlanCommand){
  return JSON.stringify(command,(_name,value)=>{
    if(typeof value==='string')return value.trim()
    // 对象键顺序不影响用户意图，步骤和选择数组则保留原顺序。比较值从不作为授权或实际提交内容。
    if(!value||typeof value!=='object'||Array.isArray(value))return value
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]))
  })
}

/** 空回执不能证明写入成功。重查时服务只返回原受理摘要，不会再签一次核对号或恢复旧编辑模型。 */
function complete(command:PlanCommand,answer:PlanAnswer){
  if(answer.problem||command.kind==='close')return true
  if(command.kind==='original')return !!answer.original
  if(command.kind==='list')return !!answer.list
  // 验证不是打开草案，必须收到给原任务的版本回执，不能借通用提示解除未决状态。
  if(command.kind==='checkLoginForm')return answer.taskId===command.taskId&&answer.version===command.version&&!!answer.notice
  if(command.kind==='split')return !!answer.list&&Array.isArray(answer.parts)
  // 拆单与编辑可以收到精简回执。读草案和重新比较仍需可供当前窗口展示的模型。
  if(command.kind==='batch')return !!(answer.draftIds?.length||answer.notice)
  if(command.kind==='edit'&&command.edit.kind!=='rebase')
    return !!(answer.model||answer.notice||answer.draftIds?.length||answer.taskId&&answer.version)
  return !!answer.model
}

/** 同一渲染窗口只创建一个实例，跨组件重挂保留未核实的编号。窗口关闭即释放，不落盘或跨窗口共享。 */
export class PlanRequests {
  private readonly active=new Map<string,Promise<OrgAnswer>>()
  private readonly pending=new Map<string,string>()

  /** 等待上限只让界面退出忙碌状态，超时不代表服务取消了原写入。 */
  constructor(private readonly timeoutMs=30_000){}

  /** 只在用户明确发起时调用本机桥。等待摘要期间原组件可能继续编辑，先固定点击时的命令。 */
  async send(command:PlanCommand,query:Query):Promise<OrgAnswer>{
    const frozen=structuredClone(command)
    const intent=intentKey(frozen)
    const current=this.active.get(intent)
    if(current)return current
    // 在异步摘要开始时占住本轮意图。收到确切答复后再次提交相同正文，才代表新的一批。
    const result=this.submit(intent,frozen,query)
    this.active.set(intent,result)
    try{return await result}
    finally{this.active.delete(intent)}
  }

  /** 原编号必须在调用桥之前保留。丢失、错号或未知失败只留摘要和编号，重试时仍由服务校验原命令。 */
  private async submit(intent:string,command:PlanCommand,query:Query):Promise<OrgAnswer>{
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(intent))
    const key=String.fromCharCode(...new Uint8Array(bytes))
    const requestId=this.pending.get(key)??crypto.randomUUID()
    this.pending.set(key,requestId)
    // 迟到的原答复不再触碰待查表，避免超时后另一轮成功时错误释放新意图的编号。
    const reply=await this.once({op:'plan',requestId,command},query)
    if(reply?.requestId!==requestId)throw Error('OUTCOME_UNKNOWN')
    if(reply.error==='OUTCOME_UNKNOWN'&&!reply.plan)return reply
    // 仅接受可判定的同号答复。未知错误或无正文的回复不能作业务拒绝，也不能进入成功界面。
    const accepted=!reply.error&&reply.plan&&complete(command,reply.plan)
    const denied=reply.error&&!reply.plan&&refused.has(reply.error)
    if(!accepted&&!denied)throw Error('OUTCOME_UNKNOWN')
    this.pending.delete(key)
    return reply
  }

  /** 计时仅覆盖一次桥调用。失败不透传宿主异常或自动补发，仍须用户主动重查。 */
  private async once(action:Parameters<Query>[0],query:Query){
    let timer:ReturnType<typeof setTimeout>|undefined
    const timeout=new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error('OUTCOME_UNKNOWN')),this.timeoutMs)
    })
    try{return await Promise.race([query(action),timeout])}
    catch{throw Error('OUTCOME_UNKNOWN')}
    finally{clearTimeout(timer)}
  }
}

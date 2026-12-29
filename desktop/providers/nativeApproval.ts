import {z} from 'zod'
import type {Step} from '../../shared/agent'
import type {AgentRun} from './projectAgent'
import type {Payload} from './agentRpc'
import {inspectNativeChanges,type NativeFilePatch} from './nativeFileApproval'

export type NativeWriteRequest={
  detail:string;current:()=>boolean;decide:(allowed:boolean)=>void;complete:(success:boolean)=>void
}
type ObserveWrite=(item:string,patch:NativeFilePatch)=>NativeWriteRequest
type Entry={proof:ReturnType<typeof inspectNativeChanges>;snapshot:string;approved:boolean;request?:NativeWriteRequest}
const observers=new WeakMap<object,ObserveWrite>()

/** 仅让服务内持有原执行对象的交付器接收写入回执。客户端和页面均无法自行注册或跨回合复用。 */
export function bindNativeWrite(run:AgentRun,observe:ObserveWrite) {
  if(observers.has(run)||run.permission!=='ask'||run.client.engine!=='Codex')throw Error('SCOPE_DENIED')
  observers.set(run,observe)
}
const id=z.string().min(1).max(512)
const refused={decision:'decline'}
const commandMethod='item/commandExecution/requestApproval'
const fileMethod='item/fileChange/requestApproval'

/** 将已核全量的文件预览 entry 投影为本次工具记录，审批仍读取独立原件。缺件时不展示可能含本地路径的原报文。 */
function fileStep(itemId:string,entry:Entry|undefined,state:Step['state']):Step {
  if(!entry)return {id:itemId,title:'无法核对文件变更',state:'pending'}
  const [title,...body]=entry.proof.detail.split('\n')
  return {id:itemId,title,detail:body.join('\n'),state}
}

/** 按本机原生回合管理逐次请求。客户端给出的编号只在本轮有效，文件和命令许可永远不能混用。 */
export class NativeApproval {
  private readonly entries=new Map<string,Entry>()
  private readonly consumed=new Set<string>()
  private readonly waiting=new Set<string>()
  private uncertain=false
  private readonly observeWrite?:ObserveWrite

  /** 仅接收本回合 run 所有的工作目录、权限、复验和逐次决定，不保留全文或客户端登录上下文。 */
  constructor(private run:Pick<AgentRun,'cwd'|'permission'|'valid'|'ask'|'patchOnly'>) {
    this.observeWrite=observers.get(run)
  }

  /** 对 item 中的完整差异做第一次原件核对，done 表示客户端已完成。返回给用户的相对路径、正文与实际回执。 */
  observe(item:Payload,done:boolean):Step {
    const itemId=id.parse(item.id)
    const old=this.entries.get(itemId)
    const snapshot=JSON.stringify(item.changes)
    if(done) {
      this.entries.delete(itemId)
      // 完成前不能用另一版补丁替换已审批的内容；拒绝、失败和无法对齐的写入必须分开。
      if(item.status==='declined'||item.status==='failed'){
        if(old?.approved)old.request?.complete(false)
        return fileStep(itemId,old,'failed')
      }
      if(!old?.approved||snapshot!==old.snapshot||item.status!=='completed'){
        this.uncertain=true
        return fileStep(itemId,old,'pending')
      }
      // 原生完成通知不能替代本机读回。交付器再次核验完整后态和 Git 基线后才会写入实际成功回执。
      old.request?.complete(true)
      return fileStep(itemId,old,'done')
    }
    // 同一次工具的重复通知不续期。不同内容替换后，旧审批对象即使随后改回也不能再允许。
    if(old&&old.snapshot===snapshot)return fileStep(itemId,old,'active')
    this.entries.delete(itemId)
    if(old?.approved)this.uncertain=true
    try {
      if(!this.run.valid())throw Error()
      const entry={proof:inspectNativeChanges(this.run.cwd,item.changes),snapshot,approved:false}
      this.entries.set(itemId,entry)
      return fileStep(itemId,entry,'active')
    } catch {return fileStep(itemId,undefined,'pending')}
  }

  /** 对原生 method 和 params 只核准同一回合 turn 内的一项请求。其他方法继续由原生客户端按已有策略处理。 */
  async decide(method:string,params:Payload,turn:string) {
    const run=this.run
    if((method!==commandMethod&&method!==fileMethod)||run.permission!=='ask'||!run.valid()||!turn||params.turnId!==turn)return refused
    // 受限开发回合依赖原对象登记的交付取证器。复制对象或遗漏登记时必须拒绝，不能回退到普通文件审批。
    if(run.patchOnly&&!this.observeWrite)return refused
    // 不允许根据短预览、长期目录许可、持久规则或网络权限代替一次明确的文件或命令决定。
    const itemId=id.safeParse(params.itemId)
    if(!itemId.success||params.grantRoot||params.additionalPermissions||params.networkApprovalContext)return refused
    const key=itemId.data
    if(this.consumed.has(key)||this.waiting.has(key))return refused
    this.waiting.add(key)
    try {
      if(method===fileMethod)return await this.file(key)
      // 研发交付使用宿主另行审批的受限测试。不能让客户端用任意命令绕过实际测试程序、输入与目录的绑定。
      if(this.observeWrite)return refused
      return await this.command(key,params)
    } finally {
      // 用户拒绝、超时或消息重复均不能再领取同一操作，重新提议必须有新的工具编号。
      this.waiting.delete(key)
      this.consumed.add(key)
    }
  }

  /** 只允许按 key 已核准的整份文件变更。等待时撤权、原件变化或客户端更换差异都必须重新提出。 */
  private async file(key:string) {
    const entry=this.entries.get(key)
    const current=()=>!!entry&&this.entries.get(key)===entry&&entry.proof.current()&&(!entry.request||entry.request.current())
    if(!entry||!current())return refused
    if(this.observeWrite) {
      if(!entry.proof.patch)return refused
      try {entry.request=this.observeWrite(key,entry.proof.patch)}
      catch {return refused}
    }
    // 即使用户一直停留在核对页，过期、换凭据或窗口关闭都不能在回调返回后再次放行。
    const detail=entry.request?.detail??entry.proof.detail
    const result=await this.run.ask({title:'允许修改文件？',detail,options:['拒绝','允许一次']},current)
    // 不能把点击本身登记成实际写入；只有同一条完成事件才会将对应工具记录记为成功。
    const allowed=result==='允许一次'&&this.run.valid()&&current()
    entry.request?.decide(allowed)
    if(!allowed)return refused
    entry.approved=true
    return {decision:'accept'}
  }

  /** 本次命令 key 必须给出完整实际命令及原工作目录。只转交当前用户决定，不接收额外网络授权或永久放行。 */
  private async command(key:string,params:Payload) {
    if(this.entries.has(key)||params.cwd!==this.run.cwd||typeof params.command!=='string'||!params.command.trim())return refused
    const detail='当前项目目录\n'+params.command
    // 长命令、控制字符或可能含登录值时不能截断、隐藏部分参数后让人批准另一条实际命令。
    if(detail.length>48000||/[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/.test(detail)||
      /(?:\bBearer\s|sk-|gh[pousr]_|password|api[_-]?key|authorization|:\/\/[^/\s]+@)/i.test(detail))return refused
    const answer=await this.run.ask({title:'允许执行此命令？',detail,options:['拒绝','允许一次']})
    return answer==='允许一次'&&this.run.valid()&&!this.entries.has(key)?{decision:'accept'}:refused
  }

  /** 只有收到同版完成回执，才能把开发结果转交复核；未决文件的实际状态留给本人确认，不自动重放。 */
  verify() {
    if(this.uncertain||[...this.entries.values()].some(item=>item.approved))throw Error('未核实本轮文件变更的完整回执，请检查项目差异。')
  }
}

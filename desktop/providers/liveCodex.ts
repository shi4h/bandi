import {appendFileSync} from 'node:fs'
import {join} from 'node:path'
import type {CodexStatus} from '../../shared/local'
import type {Records} from '../records'
import type {QuestionDriver} from './questions'
import type {ProviderInstances} from './registry'
import {exchange,openPipe,type Pipe,type Binding,type Meter} from './codexPipe'

const instanceId='CDX-local-projection-http-01'
type Observer=(stage:'verify'|'ask',meter:Meter)=>void
// 身份只从当前受信服务解析。组织按独立任职重建这五项，不能把个人会话或原有资格当作组织注册凭证。
type Actor=Pick<ReturnType<Records['identity']>,'scopeId'|'botId'|'permission'|'skill'|'skillRevision'>

/** 只为实窗验收记录数字。没有读回报告的入口，失败、成功均不得记录题目、回答或配置。 */
function observe(stage:Parameters<Observer>[0],meter:Meter) {
  if (process.env.BANDI_CODEX_MEASURE==='1')
    appendFileSync(join(process.argv[2],'meter.jsonl'),JSON.stringify({stage,...meter})+'\n')
}

/** 为同一用户决定设置硬上限。超时让旧管道失效，不能把重验所得身份交给原请求。 */
async function bounded<T>(job:Promise<T>,ms:number) {
  let timer:NodeJS.Timeout|undefined
  try {
    return await Promise.race([job,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error('OUTCOME_UNKNOWN')),ms)
    })])
  } finally {clearTimeout(timer)}
}

/** 每个服务只持有一个短期问答身份。验证和普通问答分开触发，查看状态、重载和启动均不会联网。 */
export class LiveCodex {
  private state:CodexStatus['state']='idle'
  private pipe?:Pipe
  private binding?:Binding
  private deadline=0
  private actor?:Actor

  /** 只登记当前范围的问答能力。调用方提供受信任职解析和独立注册表，实际客户端、四证与出站条件仍逐批验证。 */
  constructor(private records:{identity:()=>Actor},private providers:ProviderInstances,private connect=openPipe,private meter:Observer=observe) {
    const {scopeId}=records.identity()
    // 二次 JSON 编码会转义引号与反斜杠。给外层规则和模型留足空间，拒绝超限整题。
    const question:QuestionDriver={maxBytes:31000,excerpts:true,probe:target=>this.probe(target)}
    providers.register({scopeId,engine:'Codex',driverKind:'codex-app-server',instanceId,ports:{question},
      available:()=>this.current(),dispose:()=>this.block()})
    providers.select(scopeId,instanceId,'question')
  }

  /** 切换设置时撤销旧验证。active（boolean）指示是否重新选择中转，切回后由本人另行验证。 */
  selectRelay(active:boolean) {
    if(this.pipe)this.block()
    this.state='idle'
    if(active)this.providers.select(this.records.identity().scopeId,instanceId,'question')
  }

  /** 先解除原管道归属再关闭，避免迟到的退出事件撤销下一批身份。 */
  private block() {
    const pipe=this.pipe
    this.pipe=undefined
    this.state='blocked'
    this.binding=undefined
    this.deadline=0
    pipe?.close()
  }

  /** 比对本批原任职及本机文件身份。临时不可读也立即停用，不能切回旧配置继续使用。 */
  private current() {
    if (!this.pipe||!this.actor) return false
    try {
      const a=this.records.identity(),b=this.actor
      if (a.botId===b.botId&&a.scopeId===b.scopeId&&a.permission===b.permission&&
        a.skill===b.skill&&a.skillRevision===b.skillRevision&&this.pipe.current()) return true
    } catch { /* 撤权后身份查询可能直接拒绝。 */ }
    this.block()
    return false
  }

  /** 按本批原生证据签发时刻及单调时钟上限核验。时钟回拨到签发前、任一时钟到点均不再受理新题。 */
  private fresh(binding:Binding) {
    const elapsed=Date.now()-binding.verifiedAt
    return elapsed>=0&&elapsed<120000&&performance.now()<this.deadline
  }

  /** 查询只返回当批状态及原截止点。仅显式 verify 能新开一批，等待中和答复中拒绝重复点击。 */
  status(verify=false):CodexStatus {
    if (this.pipe) this.current()
    const expiresAt=(this.binding?.verifiedAt??0)+120000
    // 自然到期不等于本机配置故障。解除原批次后回到可由本人重新验证的初始状态。
    if (this.state==='ready'&&(!this.binding||!this.fresh(this.binding))) {
      this.block()
      this.state='idle'
    }
    if (verify&&['idle','blocked'].includes(this.state)) void this.verify()
    return this.state==='ready'?{state:this.state,expiresAt}:{state:this.state}
  }

  /** 仅供独立文档服务核对同一配置。缺少当前原生进程或实测证明时绝不签发身份，窗口不能读取此值。 */
  verifiedSignature() {
    const id=this.pipe?.signature
    if(this.status().state!=='ready'||!id||!/^[a-f0-9]{64}$/.test(id))throw Error('CAPABILITY_UNVERIFIED')
    return id
  }

  /** 只在四份真实观察同批且未过期时开放核对。启动失败不影响本地草稿，重验必须重新决定。 */
  private async verify() {
    this.state='checking'
    let pipe:Pipe|undefined
    try {
      this.actor=this.records.identity()
      pipe=this.pipe=this.connect(()=>{if (this.pipe===pipe) this.block()})
      const result=await bounded(exchange({pipe,allowed:()=>this.pipe===pipe&&this.current(),
        observe:m=>this.meter('verify',m)}),150000)
      // 另一批或已过期的完成事件一律丢弃，不能用收到回执的时间刷新准入。
      if (this.pipe!==pipe||!this.current()||result.op!=='ready') throw Error('OUTCOME_UNKNOWN')
      // 回拨时仅凭墙钟会在原生守卫已拒绝后仍受理题目。扣除四题已耗时间，只记录本批剩余额度。
      const received=performance.now()
      const elapsed=Date.now()-result.binding.verifiedAt
      if (elapsed<0||elapsed>=120000) throw Error('CAPABILITY_UNVERIFIED')
      this.deadline=received+(120000-elapsed)
      this.binding=result.binding
      this.state='ready'
    } catch {if (this.pipe===pipe) this.block()}
  }

  /** 原生客户端就绪后最后核权，仅在同管道取得一份完整答案才交还原尝试。 */
  private send:NonNullable<ReturnType<QuestionDriver['probe']>>['transport']=async(packet,emit,signal,canSend)=>{
    const pipe=this.pipe,binding=this.binding
    if (!pipe||!binding||this.status().state!=='ready') throw Error('OUTCOME_UNKNOWN')
    this.state='busy'
    const current=()=>this.pipe===pipe&&!signal.aborted&&canSend()
    // 只通知本次私有管道退出。用户停止跟踪后原尝试保留已核实片段，其他服务和进程不受影响。
    const stop=()=>{if (this.pipe===pipe) this.block()}
    signal.addEventListener('abort',stop,{once:true})
    // 到期禁止新出站。已在有效期内发出的请求仍接收原回执，但不容许撤权、换目标或管道失联。
    try {
      const allowed=()=>current()&&this.fresh(binding)
      const append=(text:string)=>{
        if (!current()) throw Error('OUTCOME_UNKNOWN')
        emit(text)
      }
      const result=await bounded(exchange({pipe,allowed,append,observe:m=>this.meter('ask',m)},packet),105000)
      if (!current()||result.op!=='answer') throw Error('OUTCOME_UNKNOWN')
      this.state='ready'
      return result.answer
    } catch {
      if (this.pipe===pipe) this.block()
      throw Error('OUTCOME_UNKNOWN')
    } finally {signal.removeEventListener('abort',stop)}
  }

  /** 按核准时的权限与实例生成四项观察。前端只看当批别名，不接收原始模型、账号或地址。 */
  private probe(target:Parameters<QuestionDriver['probe']>[0]) {
    // 已选中转只接受原生核验时绑定的目标，不接收本机直连分工指定的模型覆盖。
    if (target.requestedModel||this.status().state!=='ready'||!this.binding||!this.actor||target.engine!=='Codex') return
    const {runId,verifiedAt,policy,version,checks}=this.binding
    const current={engine:target.engine,scopeId:this.actor.scopeId,profileRef:instanceId,clientVersion:version,
      model:'本批固定目标 '+runId.slice(0,8),accountRef:'temporary-'+runId,policyRevision:policy,
      permissionRevision:String(this.actor.permission),toolsRevision:'projection-1',isolatedContext:true,
      nativeMemory:false,threadReadOnly:true,turnReadOnly:true,hostActionsDisabled:true,nativeApprovalEnforced:true}
    // 只有内存中的实测包可生成这些引用，准入、草稿和受理仍由原服务独立重验。
    const evidence={kind:'observed',runId,profile:current,verifiedAt,expiresAt:verifiedAt+120000,
      checks:Object.fromEntries(Object.keys(checks).map(id=>[id,{runId,evidenceRef:runId+'/'+id,result:'passed'}]))}
    return {current,evidence,recipient:'Codex · 本机已选第三方中转',transport:this.send,
      notice:'仅限虚构问题和虚构资料。HTTP 明文传输可能暴露密钥和内容。原生只读，操作须本人审批。'}
  }
}

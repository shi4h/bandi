import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import type {ReadingCommand,ReadingResult} from '../shared/queue'
import {assess} from './admission'
import {legacyQuestionHost,type LiveCodex} from './providers/legacyQuestion'
import {ProviderInstances} from './providers/registry'
import {textInput} from './readonly'
import {readingPorts} from './queueReadingBridge'
import {canResumeQuestion,hasReadingStore,readStep,reserveStep,runningActor,settleStep,startedStep,visibleReading} from './queueReadingRecords'
import {lineResult} from './queueReadingLines'
import {isIsolatedProject} from './queueState'

type Options={db:DatabaseSync;created:boolean;notify:(scope:string)=>void;connect?:ConstructorParameters<typeof LiveCodex>[2]}
type Preview=ReturnType<typeof readStep>&{command:ReadingCommand;intent:string}
type Ticket=ReturnType<typeof reserveStep>
type Session=Preview&{instances:ProviderInstances;host:LiveCodex;ticket:string;attempt?:Ticket;expires?:NodeJS.Timeout}

/** 只对当前步骤专用注册表验四证、目标和只读能力。题目仅含原输入，不沿用个人或其他项目的端口、资料与历史。 */
function route(session:Session) {
  const {actor:{scopeId,permission},instances,question}=session
  const engine='Codex'
  const binding=instances.resolve({scopeId,engine},'question')
  const driver=binding?.port
  const probe=driver?.probe({scopeId,permission,engine})
  if (!binding||!driver||!probe||probe.current.profileRef!==binding.instanceId||
    probe.current.permissionRevision!==String(permission)) throw Error('CAPABILITY_UNVERIFIED')
  // 保持原生投影的长度及权限限制，既不截断问题也不降级转发给其他客户端。
  const packet=textInput({question,sources:[]})
  const proof=assess({scopeId,engine,current:probe.current},probe.evidence)
  if (!proof.allowed||!proof.expiresAt||!Number.isSafeInteger(driver.maxBytes)||
    Buffer.byteLength(JSON.stringify(packet))>driver.maxBytes||driver.accepts&&!driver.accepts(structuredClone(packet)))
    throw Error('CAPABILITY_UNVERIFIED')
  return {binding,probe,packet,expiresAt:proof.expiresAt}
}

/** 按物理连接和原条目分开持有核验资格。未投递凭据不落盘，重开只能看已结算答复或待核实占用。 */
class StepReader {
  private previews=new Map<string,Preview>()
  private sessions=new Map<string,Session>()

  /** 只持有当前受控库和本机守卫工厂。测试的内存协议端也必须逐题给出完整核验帧。 */
  constructor(private options:Options) {}
  get db() {return this.options.db}

  /** 定位队列入口时只返回动作类别。未授予阅读能力的项目没有任何正文或票据。 */
  visible(item:Parameters<typeof visibleReading>[1]) {return visibleReading(this.db,item)}

  /** 恢复只重查本地受理与任职，不能触碰当前验证管道，也不对暂停的任务授予恢复权。 */
  canResumeQuestion(item:Parameters<typeof canResumeQuestion>[1]) {return canResumeQuestion(this.db,item)}

  /** 出站和收件时重新读取同一任职及单步快照。领取后的占用凭证替代旧排队修订，防止误杀刚领取的回合。 */
  private validate(session:Session) {
    if (this.sessions.get(session.command.itemId)!==session) throw Error('SCOPE_DENIED')
    const actor=session.attempt?runningActor(this.db,session.attempt):readStep(this.db,session.command).actor
    if (!isDeepStrictEqual(actor,session.actor)) throw Error('SCOPE_DENIED')
  }

  /** 先撤下内存资格再断开实例，迟到的回执不允许冲销待核实记录。数据库写入异常交由原重开恢复机制核实。 */
  private stop(session:Session,completed=false) {
    const {command:{itemId},attempt}=session
    if (!this.sessions.delete(itemId)) return
    clearTimeout(session.expires)
    session.instances.close()
    if (!attempt) return
    try {
      if (!completed) settleStep(this.db,attempt)
    } finally {this.options.notify(session.actor.scopeId)}
  }

  /** 队列打断或暂停后重新核权。仍匹配的其他会话继续各自接收，不能把用户的决定扩展成全部停止。 */
  check() {
    for (const session of this.sessions.values()) {
      try {this.validate(session)}
      catch {this.stop(session)}
    }
  }

  /** 页面离开时撤销预览与核验。若保留内存票据，页面重开后会误用上一批授权；已明确投递的原任务仍独立收件。 */
  detach() {
    this.previews.clear()
    for (const session of this.sessions.values()) if (!session.attempt) this.stop(session)
  }

  /** 先移除入口和预览，逐一停止原接收。关闭或重开不会将现有待核实记录交给新实例。 */
  close() {
    readingPorts.delete(this.db)
    this.previews.clear()
    for (const session of this.sessions.values()) this.stop(session)
  }

  /** 仅本人核过虚构内容才开四题。身份函数在每项挑战前重读本步权限，不允许把过期预览交给新任职。 */
  private verify(preview:Preview) {
    const {command,actor}=preview
    const instances=new ProviderInstances()
    const identity=()=>{
      if (session) this.validate(session)
      return actor
    }
    // 构造器只登记本次范围；进入核验前重新核权，此后每次守卫和收件也独立重查。
    let session:Session|undefined
    const host=legacyQuestionHost({identity},instances,this.options.connect)
    session={...preview,ticket:randomUUID(),host,instances}
    this.sessions.set(command.itemId,session)
    // 未等完验证就离开面板时不得永久遗留原管道。准入本身始终另有更短的两分钟期限。
    const original=session
    session.expires=setTimeout(()=>{
      if (this.sessions.get(command.itemId)===original&&!original.attempt) this.stop(original)
    },270000)
    host.status(true)
    return session
  }

  /** 先将本机原生守卫登记为启动，再仅放行这一题。传输需多次核权，但不能多记启动、重复放行或补投。 */
  private async deliver(session:Session,chosen:ReturnType<typeof route>,attempt:Ticket) {
    const {binding,probe,packet}=chosen
    const validate=()=>this.validate(session)
    let started=false,completed=false,prefix=''
    try {
      const result=await binding.run(signal=>probe.transport(packet,text=>{prefix+=text},signal,()=>{
        if (signal.aborted||!binding.current()) return false
        if (!started) {
          startedStep(this.db,attempt,validate)
          started=true
          this.options.notify(session.actor.scopeId)
        }
        return true
      }))
      // 无资料时任何引文、未覆盖已收片段的答案、撤销后的终态都不算收到本步结果。
      if (!started||!binding.current()||result.citations.length||!result.text.trim()||!result.text.startsWith(prefix)) return
      settleStep(this.db,attempt,{text:result.text,stamp:session.actor.stamp,validate})
      completed=true
    } catch {
      // 未见完整回执只能保留占用，不能自动重新问一次。
    } finally {
      if (this.sessions.get(attempt.itemId)===session) this.stop(session,completed)
    }
  }

  /** 本步核验与正式投递各需一次独立决定。待核验状态只查询本机进度，禁止刷新页面自动申请新的四题。 */
  private status(session:Session,decision:ReadingCommand['decision']):ReadingResult {
    if (session.attempt) return {state:'busy'}
    this.validate(session)
    const {intent,question,ticket}=session
    const status=session.host.status()
    if (status.state==='checking') return {state:'checking',intent}
    if (status.state!=='ready') throw Error('CAPABILITY_UNVERIFIED')
    const chosen=route(session)
    if (decision.action!=='send') return {state:'ready',intent,ticket,question,expiresAt:chosen.expiresAt}
    if (decision.ticket!==ticket) throw Error('REQUEST_CONFLICT')
    // 先在原任务预留，再启动私有管道。关窗、重开和旧决定均不能绕过名额与预算。
    const attempt=session.attempt=reserveStep(this.db,session.command,()=>this.validate(session))
    clearTimeout(session.expires)
    void this.deliver(session,chosen,attempt)
    this.options.notify(session.actor.scopeId)
    return {state:'busy'}
  }

  /** 按条目隔离意图。旧页面、错范围或错票只拒绝该请求，不能停掉当前其他步骤的独立核验。 */
  handle(command:ReadingCommand):ReadingResult {
    const {itemId,decision,scopeId,token}=command
    let session=this.sessions.get(itemId)
    if (session&&(session.command.scopeId!==scopeId||session.command.token!==token)) return {state:'blocked'}
    try {
      if (session) {
        if (decision.action==='cancel'&&decision.intent===session.intent&&!session.attempt) {
          this.stop(session)
          return {state:'blocked'}
        }
        if (decision.action==='send'&&decision.ticket!==session.ticket) return {state:'blocked'}
        return this.status(session,decision)
      }
      const fresh=readStep(this.db,command)
      // 原答复仍由现行任职核权，逐行验收必须另点本地核对。单纯查看或旧按钮不会创建验收事实。
      if (fresh.text) {
        const lines=lineResult(this.db,command)
        if(decision.action==='checkLines'&&lines?.passed)this.options.notify(fresh.actor.scopeId)
        return {state:'done',text:fresh.text,question:fresh.question,...(lines&&{lines})}
      }
      const previous=this.previews.get(itemId)
      const same=previous&&previous.command.scopeId===scopeId&&previous.command.token===token&&
        isDeepStrictEqual(previous.actor,fresh.actor)
      // 只有先看过当前原文才产生核验号。丢失回执、过期或取消后原号不能再开第二批。
      if (decision.action==='status') {
        const intent=same?previous.intent:randomUUID()
        this.previews.set(itemId,{...fresh,command,intent})
        return {state:'idle',intent,question:fresh.question}
      }
      if (decision.action!=='verify'||!same||decision.intent!==previous.intent) return {state:'blocked'}
      this.previews.delete(itemId)
      session=this.verify(previous)
      return this.status(session,decision)
    } catch {
      if (session) this.stop(session)
      return {state:session?.attempt?'unknown':'blocked'}
    }
  }
}

/** 安装入口须由宿主明确给出专用新库或其原库。普通演练、重复注入、缺表旧库均不得取得真实执行端。 */
export function enableQueueReading(options:Options) {
  const {db,created}=options
  if (!isIsolatedProject(db)||readingPorts.has(db)) throw Error('SCOPE_DENIED')
  if (!hasReadingStore(db,created)) return {close(){},detach(){}}
  const port=new StepReader(options)
  readingPorts.set(db,port)
  return {close:()=>port.close(),detach:()=>port.detach()}
}

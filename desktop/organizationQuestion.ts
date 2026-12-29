import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {organizationQuestionCommand,type OrganizationQuestionAddress as Address,
  type OrganizationQuestionResult as Result} from '../shared/organizationQuestion'
import type {OrgInput} from '../shared/org'
import {assess,assessQuestion,CliSelection} from './admission'
import type {MacCli} from './providers/macCli'
import type {OrganizationService} from './organization'
import {textInput} from './readonly'
import {legacyQuestionHost,type LiveCodex} from './providers/legacyQuestion'
import {ProviderInstances} from './providers/registry'
import {OrganizationQuestionStore} from './organizationQuestionStore'
import {answerChoices,clearAnswerChoices} from './planAnswer'
import type {Records} from './records'

type Factory=ConstructorParameters<typeof LiveCodex>[2]
type Submission={address:Address;input:OrgInput;key:string;packet:ReturnType<typeof textInput>}
type Session=Submission&{ticket:string;instances:ProviderInstances;host?:LiveCodex;state:'checking'|'busy'
  native?:{current:()=>boolean;limit:number;recipient:string;proof?:string}}

/** 仅主窗已进入的团队和项目可解析本任职。本人浏览历史不要求已有草稿或可用客户端。 */
function owner(service:OrganizationService,address:Address) {
  const scopes=service.handle({op:'scopes',requestId:randomUUID()}).scopes
  const scope=scopes?.find(item=>item.id===address.scopeId)
  if (!scope||!['team','project'].includes(scope.kind)) throw Error('SCOPE_DENIED')
  const input=service.handle({op:'input',requestId:randomUUID(),...address}).input
  if (!input) throw Error('SCOPE_DENIED')
  return input
}

/** 仅对已保存的文字生成本次意图。原任职及任期绑定聊天身份，同题有未决结果时不能凭资料变更再投。 */
function read(service:OrganizationService,address:Address) {
  const input=owner(service,address)
  if (!input.draft.trim()) throw Error('CAPABILITY_UNVERIFIED')
  // 用原任职和问题识别本机已消费的决定。编辑规则、切换项目或重开面板都不能自动再发同一道题。
  const key=createHash('sha256').update(JSON.stringify([input.scopeId,input.postId,input.permission,address.termId,input.draft])).digest('hex')
  return {input,key}
}

/** 逐条复核本人本次勾选的记忆。每条仅投影正文，不把档案当文件读取，过长或越权整题拒绝。 */
function submission(service:OrganizationService,address:Address,selected:string[]):Submission {
  const {input,key}=read(service,address)
  const parts=selected.map(id=>{
    const rule=input.memories.find(row=>row.id===id)
    if (!rule?.body.trim()) throw Error('SCOPE_DENIED')
    return {text:rule.body}
  })
  const packet=textInput({question:input.draft,sources:[{parts}]})
  if (Buffer.byteLength(JSON.stringify(packet))>31000) throw Error('SOURCE_LIMIT')
  return {address,input,key,packet}
}

/** 仅从这一批注册表取得问答端口。四证绑定目标、任职和配置，个人或先前项目的资格不能进入本次确认。 */
function route(session:Session) {
  const {input:{scopeId,permission,engine},instances,packet}=session
  const binding=instances.resolve({scopeId,engine},'question')
  const driver=binding?.port
  const probe=driver?.probe({scopeId,permission,engine})
  if (!binding||!driver||!probe||probe.current.profileRef!==binding.instanceId||
    probe.current.permissionRevision!==String(permission)) throw Error('CAPABILITY_UNVERIFIED')
  // 仅支持指定的文本投影。能力不足不能降级、改用另一模型或删掉用户选段。
  if ((packet.excerpts.length&&!driver.excerpts)||!Number.isSafeInteger(driver.maxBytes)||
    Buffer.byteLength(JSON.stringify(packet))>driver.maxBytes||
    (driver.accepts&&!driver.accepts(structuredClone(packet)))) throw Error('SOURCE_LIMIT')
  // 原生实例只认本机选择对象。旧版验证通道不能被用来给本机工作区放行，反之亦然。
  const native=session.native
  if(native&&(!(probe.evidence instanceof CliSelection)||!native.current()||performance.now()>=native.limit))
    throw Error('CAPABILITY_UNVERIFIED')
  const proof=(native?assessQuestion:assess)({scopeId,engine,current:probe.current},probe.evidence)
  if (!proof.allowed||!proof.expiresAt) throw Error('CAPABILITY_UNVERIFIED')
  // 客户端端口能重新签发核对。旧按钮不能因轮询到期自动换票。
  if(native){
    if(!proof.proofKey||native.proof&&native.proof!==proof.proofKey)throw Error('CAPABILITY_UNVERIFIED')
    native.proof=proof.proofKey
  }
  return {binding,probe,expiresAt:proof.expiresAt}
}

/** 仅本次主窗授权的新库有此服务。重开可读原记录，但不会重建一次性注册表、核对号或已失联的投递。 */
export class OrganizationQuestion {
  private active?:Session
  private closed=false
  private store:OrganizationQuestionStore

  /** 组织服务与宿主连接来自同一主窗。仅首次建库可创建账本，可选管道只供离线内存协议试验。 */
  constructor(private organization:OrganizationService,private records:Records,created:boolean,private connect?:Factory,
    private tools?:MacCli) {
    this.store=new OrganizationQuestionStore(records,created)
  }

  /** 问答真正受理后才占用客户端设置。仅预览时允许更换，但必须重新核对。 */
  get busy(){return this.active?.state==='busy'}

  /** 解绑先解除归属再停本地接收。已受理的摘要继续占用，不推断远端停止、不恢复客户端。 */
  detach() {
    clearAnswerChoices(this.organization)
    const previous=this.active
    this.active=undefined
    previous?.instances.close()
  }

  /** 服务结束时丢弃一次性能力，关闭后不能再次创建实例，也不将最后一次问答写入个人记录。 */
  close() {
    this.closed=true
    this.detach()
  }

  /** 只有当前地址、权限、草稿、目录状态及所有已确认记忆仍一致才允许继续。任何撤销或版本变化即停用。 */
  private current(session:Session) {
    if (this.active!==session||this.closed||session.native&&!session.native.current()) return false
    try {return isDeepStrictEqual(read(this.organization,session.address).input,session.input)}
    catch {return false}
  }

  /** 按原任职注册本次只读实例。本机版本不创建中转连接或发送验证题，历史专用构建仍沿原许可路径。 */
  private begin(request:Submission) {
    const {input,address}=request
    const instances=new ProviderInstances()
    if(this.records.nativeWork){
      const client=this.tools?.workspace(input.engine)
      if(!client)throw Error('CLIENT')
      client.register(instances,input.scopeId,'question')
      // 配置、任职和问题原文一起决定本次投递，不能带入个人问答或别的任期。
      this.active={...request,instances,state:'checking',ticket:randomUUID(),native:{
        current:client.current,limit:performance.now()+900_000,recipient:input.engine+' '+client.version+' · 客户端默认模型'}}
      return
    }
    if(input.engine!=='Codex')throw Error('CAPABILITY_UNVERIFIED')
    const identity=()=>{
      if (this.closed||!isDeepStrictEqual(read(this.organization,address).input,input)) throw Error('SCOPE_DENIED')
      // 任职及任期不借用个人资料 Bot 的专业版本，任职修订一并绑定本轮技能。
      const {botId,scopeId,permission}=input
      return {botId,scopeId,permission,skill:JSON.stringify([input.postId,address.termId,input.skills]),
        skillRevision:address.revision}
    }
    const host=legacyQuestionHost({identity},instances,this.connect)
    this.active={...request,instances,host,state:'checking',ticket:randomUUID()}
    host.status(true)
  }

  /** 原生回报必须逐字覆盖已收片段、符合引用边界并仍归原任职。失联、缺证、撤权均保留已消费状态。 */
  private async deliver(session:Session,chosen:ReturnType<typeof route>) {
    const {binding,probe}=chosen
    const {packet}=session
    try {
      let prefix=''
      const result=await binding.run(signal=>probe.transport(packet,text=>{prefix+=text},signal,
        ()=>!signal.aborted&&binding.current()&&this.current(session)))
      // 不把由引擎拼写的路径或外来编号当作资料，业务引用仅由本次选段序号回查。
      const {text,citations}=result
      if (!this.current(session)||!binding.current()||!text.trim()||!text.startsWith(prefix)||
        Boolean(citations.length)!==Boolean(packet.excerpts.length)||
        citations.some(n=>!Number.isSafeInteger(n)||n<1||n>packet.excerpts.length)) return
      this.store.complete(session,{state:'completed',text,citations:[...new Set(citations)],
        excerpts:packet.excerpts.map(item=>item.text)})
    } catch {
      // 失联后不创建第二次投递，下一次只按摘要显示待核实。
    } finally {
      if (this.active===session) this.active=undefined
      session.instances.close()
    }
  }

  /** 服务核验后返回本次真实投影供本人逐字确认。核对号只在本进程有效，提交前重查同一配置、任职与时限。 */
  private status(session:Session,ticket?:string):Result {
    if (!this.current(session)) throw Error('SCOPE_DENIED')
    if (session.state==='busy') return {state:'busy'}
    const status=session.host?.status()
    if (status?.state==='checking'&&!ticket) return {state:'checking'}
    if (!session.native&&status?.state!=='ready') throw Error('CAPABILITY_UNVERIFIED')
    const chosen=route(session)
    if (!ticket) return {state:'ready',ticket:session.ticket,expiresAt:chosen.expiresAt,
      question:session.packet.question,excerpts:session.packet.excerpts.map(item=>item.text),
      ...(session.native?{recipient:session.native.recipient}:{})}
    // 先消费核对号再进入异步传输。提交后回执丢失也不能复用验证或自动换模型。
    if (ticket!==session.ticket) throw Error('REQUEST_CONFLICT')
    this.store.reserve(session)
    session.state='busy'
    void this.deliver(session,chosen)
    return {state:'busy'}
  }

  /** 同步处理受限指令。状态轮询不验证、不恢复、不发送；错范围请求不能读到其他任职的在途结果。 */
  handle(raw:unknown):Result {
    if (this.closed||!this.store.available) return {state:'unavailable'}
    const parsed=organizationQuestionCommand.safeParse(raw)
    if (!parsed.success) return {state:'blocked'}
    const {address,op}=parsed.data
    const session=this.active
    if (session&&!isDeepStrictEqual(session.address,address)) return {state:'blocked'}
    try {
      if (op==='cancel') {
        this.detach()
        return {state:session?.state==='busy'?'unknown':'idle'}
      }
      if (session) return this.status(session,parsed.data.op==='send'?parsed.data.ticket:undefined)
      if (parsed.data.op==='history') {
        // 只在原任职核验通过后签发本页选择号。选择号既不能发送问题，也不能确认分工。
        const input=owner(this.organization,address)
        const offer=answerChoices(this.records.db,this.organization,address,input)
        return this.store.history({address,input},parsed.data.before,offer)
      }
      // 选入后原卡会先关闭，界面自动查询状态可能早于分工请求。无副作用的轮询不能抢先消费本窗选择号。
      if(op!=='status')clearAnswerChoices(this.organization)
      const prior=this.store.latest({address,...read(this.organization,address)})
      // 旧核对号永不获得新的机会。只有已完成且本人重新选材、明确再次验证时才可再问同一题。
      if (prior&&(prior.state==='unknown'||parsed.data.op!=='verify'||!parsed.data.again)) return prior
      if (op==='status') return {state:'idle'}
      if (parsed.data.op!=='verify') return {state:'blocked'}
      this.detach()
      this.begin(submission(this.organization,address,parsed.data.selected))
      return this.status(this.active!)
    } catch {
      this.detach()
      return {state:session?.state==='busy'?'unknown':'blocked'}
    }
  }
}

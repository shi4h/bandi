import {isDeepStrictEqual} from 'node:util'
import {assess,assessQuestion,CliSelection} from '../admission'
import {nativePolicy,nativeWindows} from '../nativeMode'
import {fingerprint} from '../queueRecords'
import {documentAnswer,documentInput,type Amendment} from '../documentInput'
import {localDecision,taskRecord} from '../dispatch'
import {feedbackStatus} from '../feedback'
import {readDocument} from '../document'
import {finalizedAnswer,nativeDocumentSource} from '../history'
import type {Address,Records} from '../records'
import {confirmedInput,type TaskDraft} from '../task'
import {verifyOriginals} from '../taskSources'
import type {Simulator} from '../step'
import type {LiveCodex} from './liveCodex'
import type {ProviderInstances} from './registry'
import {trackDocumentUsage} from '../nativePersonalUsage'

export type DocumentTarget=Readonly<{
  purpose:'task-document';scopeId:string;engine:'Codex';model:string;clientVersion:string;native?:true
  profileRef:string;policyRevision:string;signature:string;permission:number;skillRevision:number
}>
type Lease=ReturnType<typeof independentRoute>|ReturnType<typeof localRoute>
type Packet=Parameters<Simulator>[0]
type Claim={target:DocumentTarget;confirmationId:string;paths:string[];claimId:string}
const licenses=new WeakMap<DocumentTarget,Lease>()

/** 文档通道使用独占注册表和新原生宿主。只有当批四证、配置、任职与只读投影都一致时才签发一次性领取能力。 */
function independentRoute(records:Records,host:LiveCodex,instances:ProviderInstances) {
  const {scopeId,permission,skillRevision}=records.identity()
  const engine='Codex'
  const binding=instances.resolve({scopeId,engine},'question')
  const probe=binding?.port.probe({scopeId,permission,engine})
  if(!binding||!probe||!binding.port.excerpts||binding.instanceId!==probe.current.profileRef||
    probe.current.permissionRevision!==String(permission))throw Error('CAPABILITY_UNVERIFIED')
  // 文档与聊天各自实测同一受限文本协议。只用本次原生输出来确认接收者，不授予项目端口或本机操作。
  const proof=assess({scopeId,engine,current:probe.current},probe.evidence)
  if(!proof.allowed||!proof.expiresAt)throw Error('CAPABILITY_UNVERIFIED')
  const {profileRef,clientVersion,policyRevision}=probe.current
  const signature=host.verifiedSignature()
  // 用同一配置原件的摘要约束再交付，换批次不能延续核对票。公开别名中不含账户、密钥和当前模型原名。
  const target:DocumentTarget=Object.freeze({purpose:'task-document',scopeId,engine,profileRef,clientVersion,
    policyRevision,permission,skillRevision,signature,model:'本机已选 Codex · '+signature.slice(0,8)})
  return {records,binding,probe,target,expiresAt:proof.expiresAt,host,used:false}
}

/** 在本机实例表 instances 上单独核对 records 的文档任务。只有当前选择的原生 Codex 可以签发，绝不代用历史中转四证。 */
function localRoute(records:Records,instances:ProviderInstances) {
  const {scopeId,permission,skillRevision}=records.identity()
  const engine='Codex',role=records.personalRoles?.docs
  if(!nativeWindows||records.personalDefault!==engine||role?.engine&&role.engine!==engine)throw Error('CAPABILITY_UNVERIFIED')
  const requestedModel=role?.engine===engine?role.model||undefined:undefined
  // 启动的是同一个只读文字端口。任务拥有独立的审批、确认号、领取和投递，不获得任何项目工具权限。
  const binding=instances.resolve({scopeId,engine},'question')
  const probe=binding?.port.probe({scopeId,permission,engine,requestedModel})
  if(!binding?.port.excerpts||!probe||!(probe.evidence instanceof CliSelection)||binding.instanceId!=='cli-Codex'||
    probe.current.profileRef!==binding.instanceId||probe.current.policyRevision!==nativePolicy||
    probe.current.permissionRevision!==String(permission)||probe.current.model!==(requestedModel||'客户端默认'))throw Error('CAPABILITY_UNVERIFIED')
  const proof=assessQuestion({scopeId,engine,current:probe.current},probe.evidence)
  if(!proof.allowed||!proof.expiresAt)throw Error('CAPABILITY_UNVERIFIED')
  // 业务目标只持久化已核实的公开选择，重新选择的代次与期限只用于这张临时核对票。
  const {clientVersion,model,profileRef,policyRevision}=probe.current
  const signature=fingerprint([scopeId,engine,model,profileRef,clientVersion,policyRevision,permission,skillRevision])
  const target:DocumentTarget=Object.freeze({purpose:'task-document',native:true,scopeId,engine,profileRef,clientVersion,
    policyRevision,permission,skillRevision,signature,model})
  return {records,binding,probe,target,expiresAt:proof.expiresAt,requestedModel,used:false}
}

/** Windows 仅复用本机程序和短期选择。每次收件都由工作台的任务投递流程独立复核原件，关闭由所属实例表统一处理。 */
export class NativeDocument {
  readonly quick={goal:'整理带出处的周报',criteria:'引用全部选中片段，列出冲突和需要谁确认的事项。'}
  /** records 与 instances 均由当前服务创建，不接收页面指定的引擎、地址或脚本。 */
  constructor(private records:Records,private instances:ProviderInstances) {}

  /** 为当前 scopeId 生成一次性内存凭据。配置、资料不齐时保留草案，绝不降级到其他引擎或模拟执行。 */
  target(scopeId:string) {
    if(this.records.identity().scopeId!==scopeId)throw Error('SCOPE_DENIED')
    const route=localRoute(this.records,this.instances)
    licenses.set(route.target,route)
    return route.target
  }
}

/** 旧验证宿主单独建立自己的临时实例。正式个人工作区禁止申请任何旧文档许可，普通服务也不加载旧客户端。 */
export function independentDocument(records:Records,host:LiveCodex,instances:ProviderInstances) {
  if(nativeWindows||records.nativeWork)throw Error('CAPABILITY_UNVERIFIED')
  const route=independentRoute(records,host,instances)
  licenses.set(route.target,route)
  return route.target
}

/** 在领取、真实写入和签收分别复核原生票 permit。端口忙时不能再次领取，仍须核对未过期的同一选择。
 * 原先只验证实例代次，同一端口内重选模型或替换程序可能让旧回复被签收。核对失败仅保留原尝试，不自动改投。 */
function currentSelection(permit:ReturnType<typeof localRoute>) {
  const {records,binding,target,probe,requestedModel}=permit
  const {scopeId,engine,permission}=target
  const role=records.personalRoles?.docs
  if(!nativeWindows||!target.native||records.personalDefault!==engine||role?.engine&&role.engine!==engine||
    (role?.engine===engine?role.model||undefined:undefined)!==requestedModel)return false
  // 失效时不以旧参数重选端口。即使新票同名同模型也必须由用户重新核对。
  if(!(probe.evidence instanceof CliSelection)||Date.now()>=permit.expiresAt||!probe.evidence.current())return false
  const live=binding.port.probe({scopeId,permission,engine,requestedModel})
  return live?.evidence===probe.evidence&&isDeepStrictEqual(live.current,probe.current)
}

/** 每次只认原服务、真实凭据和同一批次。配置恢复或验证刷新后不得继续使用旧核对票。 */
function lease(records:Records,address:Address,target:DocumentTarget) {
  const permit=licenses.get(target)
  const {permission,scopeId,skillRevision}=records.locate(address)
  if(!permit||permit.records!==records||target.permission!==permission||target.scopeId!==scopeId||
      target.skillRevision!==skillRevision||permit.used||!permit.binding.ready()||Date.now()>=permit.expiresAt)
    throw Error('CAPABILITY_UNVERIFIED')
  // 本机与中转凭据不可互换。原生选择由当前服务签发，换任、重扫或更换模型后禁止使用旧核对。
  if('host' in permit) {
    const live=permit.binding.port.probe({scopeId,permission,engine:target.engine})
    if(!live||!isDeepStrictEqual(live.current,permit.probe.current)||permit.host.verifiedSignature()!==target.signature)
      throw Error('CAPABILITY_UNVERIFIED')
  } else if(!currentSelection(permit))throw Error('CAPABILITY_UNVERIFIED')
  return permit
}

/** 保存稳定业务归属。只有本次原件核对号额外绑定实测批次，重开后回看文档不受两分钟执行时限影响。 */
export function documentKey(records:Records,address:Address,target:DocumentTarget,review=false) {
  const permit=lease(records,address,target)
  if(review&&target.native&&permit.probe.evidence instanceof CliSelection)
    return JSON.stringify([target,permit.binding.generation,permit.probe.evidence.id])
  return JSON.stringify(review?[target,permit.probe.current.accountRef]:target)
}

/** 只给本次原件核对页提供宿主已签发的截止点。旧程序只显示核对号，过期后按钮与服务失效时间不同步。
 * 时间取同一内存许可，不能随重选延长或写入持久目标，否则再次查看旧成果会被当成另一任务。 */
export function documentDeadline(records:Records,address:Address,target:DocumentTarget) {
  return lease(records,address,target).expiresAt
}

/** 文档只来自本任职真实定稿中明确勾选的片段。没有资料、只保存过问题或本机模拟来源一律不能领取。 */
export function checkDocumentSource(records:Records,address:Address,target:DocumentTarget,draft:TaskDraft) {
  const {scopeId,chatId}=address
  if(target.native) {
    const state=records.locate(address)
    // 旧答复没有个人非记忆登记时不得追认。只允许同一用户、可见任职和普通个人聊天，强隔离要求不能降格。
    if(!nativeWindows||state.project||state.isolation==='system'||records.personalDefault!=='Codex'||
      state.target.engine!=='Codex'||target.profileRef!=='cli-Codex'||target.policyRevision!==nativePolicy)
      throw Error('CAPABILITY_UNVERIFIED')
  }
  // 仅比配置名会让同名零调用样本混入真实生成。要求原问答已有唯一启动计量，仍须重验同范围的可见定稿。
  const row=records.db.prepare('SELECT h.text,h.engine,h.profileRef,h.clientVersion,h.policyRevision FROM visible_history h '+
    'JOIN attempts a ON a.id=h.attemptId WHERE h.scope=? AND h.chat=? AND h.attemptId=? AND a.calls=1 AND '+
    (target.native?nativeDocumentSource:finalizedAnswer))
    .get(scopeId,chatId,draft.attemptId)
  if(!row||row.engine!==target.engine||draft.engine!==target.engine||row.profileRef!==target.profileRef||
    row.policyRevision!==target.policyRevision||row.clientVersion!==target.clientVersion||row.text!==draft.message||
    !draft.sources.length||draft.permission!==target.permission)throw Error('CAPABILITY_UNVERIFIED')
}

/** 仅从所见父版和逐条意见确认当前批次。无退回的初稿用 0，重做用该版首个意见号，失配时不给批次。 */
function amendmentBatch(records:Records,address:Address,claim:Claim,packet:Packet,change?:Amendment) {
  return localDecision(records,false,()=>{
    const row=records.db.prepare('SELECT taskId,parentVersion,responses FROM revision_runs WHERE attemptId=?').get(packet.attemptId)
    if(!change)return row?undefined:0
    if(!row||row.responses!==null||change.version!==row.parentVersion)return
    // 仍须是最近的有效退回版本，意见不能增删、调换或撤销。守卫只读，绝不恢复旧决定。
    const current=readDocument(records,address,claim.confirmationId)
    if(!current||current.taskId!==row.taskId||current.version!==change.version||current.body!==change.body)return
    const feedback=feedbackStatus(records,address,claim.confirmationId,current.version)
    const items=feedback.items.map(({id,text,required})=>({id,text,required}))
    if(!feedback.returned||!isDeepStrictEqual(items,change.items))return
    // 意见清单横跨多个版本。只按已核实的提出版本划界，禁止从正文猜测哪条是本人本轮变更。
    const first=feedback.items.find(item=>item.raised===current.version)?.id
    if(!first||feedback.items.some(item=>(item.id>=first)!==(item.raised===current.version)))return
    return first
  })
}

/** 启动、出站和接收均复核本次独立领取。只有同一未结算尝试可取原件和意见批次，不赋予重做以外的权限。 */
function ownedBatch(records:Records,address:Address,claim:Claim,packet:Packet,change?:Amendment) {
  const {target,confirmationId,claimId,paths}=claim
  const row=taskRecord(records,address,confirmationId)
  const match=records.db.prepare("SELECT 1 FROM task_runs WHERE queue=? AND id=? AND claimId=? AND sessionId=? AND turnId=? AND state='unknown'")
    .get(row.queueId,packet.attemptId,claimId,packet.sessionId,packet.turnId)
  if(!match||row.state!=='unknown'||row.pending!==1||row.target!==JSON.stringify(target))return
  // 换原件、撤权、覆盖草案均不允许带出旧片段。检查在事务外完成，模型等待期间不持锁。
  const draft=confirmedInput(records,address,row)
  checkDocumentSource(records,address,target,draft)
  // 先拦截错版或未退回，再触碰本次重新选择的原件。失效预览不可借重做读取资料。
  const first=amendmentBatch(records,address,claim,packet,change)
  if(first===undefined)return
  if(draft.goal!==packet.goal||draft.criteria!==packet.criteria||draft.message!==packet.message||
    !isDeepStrictEqual(verifyOriginals(draft.sources,paths),packet.excerpts))return
  return first
}

/** 从同一笔预留投递一次，冻结退回版本对应的意见分界。回执结构错误按实际失败计量，断线、换版或撤权保留未知。 */
export async function executeDocument(records:Records,address:Address,claim:Claim,packet:Packet,change?:Amendment) {
  const permit=lease(records,address,claim.target)
  const {binding,probe}=permit
  const current=()=>ownedBatch(records,address,claim,packet,change)
  const first=current()
  if(first===undefined)throw Error('SOURCE_CHANGED')
  // 首版的编号为 0。缺少凭据不能和首版等同，退回批次改变即使意见文字相同也禁止沿用。
  const input=documentInput(packet,change,first)
  // 正文到达或原件核准后仍可能切换同一实例。仅本机路由复查短期选择，独立中转保持原来的宿主校验。
  const valid=()=>('host' in permit||currentSelection(permit))&&current()===first
  const {attemptId,sessionId,turnId}=packet
  // 来源改变或超出能力时不删减用户决定。出站仍须在同一验证期限、同一注册表和原任务内。
  if(!Number.isSafeInteger(binding.port.maxBytes)||Buffer.byteLength(JSON.stringify(input))>binding.port.maxBytes)
    throw Error('SOURCE_CHANGED')
  permit.used=true
  let prefix=''
  // 只读观测属于原生成文的真实新尝试。旧中转与试验库不启用回调，也不在查阅、人工编辑或导出时触发。
  const watch=records.nativeWork&&claim.target.native?trackDocumentUsage(records.db,{
    ...address,attemptId,sessionId,turnId,claimId:claim.claimId,confirmationId:claim.confirmationId
  },input):undefined
  const answer=await binding.run(async signal=>{
    try {
      const result=await probe.transport(input,text=>{
        prefix+=text
        if(text.trim())watch?.first()
      },signal,()=>!signal.aborted&&binding.current()&&valid(),watch?.callbacks)
      // 终稿是第一份有效回报时要明确记来源。失联只保留已收到的时间点，不补充启动或终态。
      if(result.text.trim())watch?.first(true)
      return result
    } finally {watch?.close()}
  })
  // 迟到回报不能把已撤权的尝试改判为成功，错误不得拼接模型正文或个人路径。
  if(!binding.current()||!valid()||!answer.text.startsWith(prefix))throw Error('OUTCOME_UNKNOWN')
  const owner={attemptId,sessionId,turnId}
  try{return {...owner,state:'submitted' as const,...documentAnswer(packet,answer,change)}}
  catch{return {...owner,state:'failed' as const,responses:[]}}
}

import {createHash,randomUUID} from 'node:crypto'
import {acceptQuestion,previousQuestion} from './accept'
import type {Delivery,Transport} from './delivery'
import type {Action,Answer} from '../shared/local'
import type {Records} from './records'
import {assessQuestion,questionEngine,CliSelection,type Profile} from './admission'
import {textInput} from './readonly'
import {prepareInput} from './input'
import {pathNotice} from './workbenchPlatform'

type Check=Extract<Action,{op:'chat.check'}>
type Input=ReturnType<typeof prepareInput>
type Send=Extract<Action,{op:'chat.send'}>
export type Route={generation?:string;current:Profile;evidence:unknown;recipient:string;notice:string;transport:Transport}
// 仅由服务进程提供。检查阶段不启动模型，不把原生身份、命令或认证交给窗口。
export type Provider=(input:Input)=>Route|undefined
type Destination={id:string;recipient:string;model:string;version:string;expiresAt:number;notice:string;cli?:boolean}
type Confirmation={id:string;digest:string}
const feedback:Record<string,string>={
  PROJECT_PATH:pathNotice,
  PROJECT_CHANGED:'项目目录不可读或已被替换，请检查文件夹并重新添加。草稿已保留。',
  PROJECT_EMPTY:'尚未找到可读的项目说明或源码。可以添加文件后重试，或在问题中写出源码相对路径。',
  PROJECT_FILE:'指定文件无法读取。请核对项目内相对路径，并选择不超过 1 MiB 的非空 UTF-8 源码文件。',
  PROJECT_LOCAL_ONLY:'请在设置中切换到本机客户端后再向项目提问。',
  CAPABILITY_UNVERIFIED:'能力或引擎不可用，请重新选择',
  EMPTY_INPUT:'请先输入问题',
  OUTCOME_UNKNOWN:'有未核实的尝试，请先核实结果',
  SOURCE_CHANGED:'资料已变化或不可读，请移除或重新选择',
  SOURCE_LIMIT:'所选资料过多，请缩小引用范围'
}

/** 按 Unicode 码点统计本次可见正文，不把字数当成模型 Token 或实际费用。 */
function characters(text:string) {
  let size=0
  for (const _ of text) size++
  return size
}

/** 仅把来源位置、版本及字数送回当前视图。资料原文不进入检查日志或历史。 */
function summarize(input:Input,checks:ReturnType<typeof assessQuestion>['checks'],delivery?:Destination) {
  const {engine,scopeId,chatId,revision}=input
  if (!questionEngine.safeParse(engine).success) throw Error('SCOPE_DENIED')
  // 使用与本地适配层一致的编号和正文口径。多段整份引用显示连续编号，不把文件元数据计入正文。
  const packet=textInput(input)
  let next=0
  const materials=input.sources.map(source=>{
    const first=next+1
    const parts=packet.excerpts.slice(next,next+source.parts.length)
    next+=parts.length
    return {id:source.id,name:source.name,location:source.location,version:source.version,
      first,last:next,characters:parts.reduce((sum,p)=>sum+characters(p.text),0)}
  })
  return {engine,scopeId,chatId,revision,materials,checks,questionSize:characters(packet.question),delivery}
}

export type Review=ReturnType<typeof summarize>

/** 接收方名称和限制来自服务管理的公开字段。核对不保留正文，只绑定输入、视图、目标及本批证据。 */
function inspect(input:Input,viewId:string,provider?:Provider) {
  const {engine,scopeId,permission}=input
  const route=provider?.(input)
  // 任职权限修订必须与配置关联，即使旧配置自身证据完整也不能跨任职复用。
  const ready=route && route.current.permissionRevision===String(permission) &&
    route.recipient.trim() && route.notice.trim() && typeof route.transport==='function'
  const target={engine,scopeId,current:ready?route.current:undefined}
  const {checks,proofKey,expiresAt}=assessQuestion(target,route?.evidence)
  if (!route || !proofKey || !expiresAt) return {checks}
  // 同名实例重装或先切走再切回时配置摘要可能相同。绑定本次选择代次，旧核对不能指向新通道。
  const {recipient,notice}=route
  const digest=createHash('sha256').update(JSON.stringify({input,viewId,recipient,notice,proofKey,generation:route.generation})).digest('hex')
  return {checks,verified:{route,target,digest,expiresAt}}
}

/** 仅解释校验期可预期的拒绝。未知错误必须走失联核实，不能把受理后的异常误报为未提交。 */
function denied(records:Records,action:Check|Send,error:unknown):Answer {
  const code=error instanceof Error?error.message:''
  if (!Object.hasOwn(feedback,code)) throw error
  const {requestId,viewId}=action
  return {requestId,viewId,reason:feedback[code],snapshot:records.snapshot(action,code==='SOURCE_CHANGED')}
}

/** 一次只绑定当前视图最后一份核对。页面不能提供证据、选择其他账号或指定调用参数。 */
export class Questions {
  private ticket?:Confirmation

  /** 记录与执行器共用当前服务连接。未配置提供方时只允许检查，不能通过窗口动态装载。 */
  constructor(private records:Records,private delivery:Delivery,private provider?:Provider) {}

  /** 切换、重载、解绑或开始另一次核对都会撤销尚未提交的旧确认。 */
  reset() {this.ticket=undefined}

  /** 用户主动预览时只读取已选版本，返回逐项结论和公开接收方，不登记尝试。 */
  review(action:Check):Answer {
    this.reset()
    const {viewId,requestId}=action
    try {
      const input=prepareInput(this.records,action)
      const {checks,verified}=inspect(input,viewId,this.provider)
      // 随机编号只用来指向当前核对，无法凭它跳过提交时的准入检查。
      let destination:Destination|undefined
      if (verified) {
        const {route:{recipient,notice,current},expiresAt,digest}=verified
        const id=randomUUID()
        this.ticket={id,digest}
        destination={id,recipient,notice,model:current.model,version:current.clientVersion,expiresAt}
        if(verified.route.evidence instanceof CliSelection)destination.cli=true
      }
      // 没有同配置证据时即便检测到命令也保持停用。
      const review=summarize(input,checks,destination)
      const reason=destination?undefined:input.engine+' 未通过个人问答验证，已保留草稿'
      return {requestId,viewId,snapshot:this.records.snapshot(action,false),review,reason}
    } catch (error) {return denied(this.records,action,error)}
  }

  /** 仅在提交前的拒绝分支返回保留稿件的提示，首次受理后把同一份输入交给服务端执行器。 */
  send(action:Send):Answer {
    const {scopeId,chatId,requestId,viewId,reviewId,revision}=action
    const previous=previousQuestion(this.records,action)
    if (previous) return this.receipt(action,previous.revision)
    // 校验旧回执优先于修订检查。新请求必须对应本视图最后一份核对，不能重复使用。
    const ticket=this.ticket
    if (!ticket || ticket.id!==reviewId) throw Error('REQUEST_CONFLICT')
    this.reset()
    let accepted
    try {
      const input=prepareInput(this.records,action)
      const {verified}=inspect(input,viewId,this.provider)
      if (!verified || verified.digest!==ticket.digest) throw Error('CAPABILITY_UNVERIFIED')
      // 受理事务还会复验权限、任职、证据时效、稿件和原件版本。
      const {engine,permission,skillRevision}=input
      const intent={scopeId,chatId,requestId,reviewId,revision,engine,permission,skillRevision}
      const {route,target}=verified
      const receipt=acceptQuestion(this.records,intent,target,route.evidence,input)
      accepted={receipt,input,transport:route.transport,expiresAt:verified.expiresAt}
    } catch (error) {return denied(this.records,action,error)}
    // 回执已经持久化。启动失联也只能查原尝试，绝不重新受理。
    const {receipt,input,transport,expiresAt}=accepted
    if (receipt.first) this.delivery.start({scopeId,chatId,requestId,attemptId:receipt.attemptId},input,transport,expiresAt)
    return this.receipt(action,receipt.revision)
  }

  /** 回执只表明本地已受理。本服务确实跟踪的调用才能显示为进行中。 */
  private receipt(action:Send,accepted:number):Answer {
    const {requestId,viewId}=action
    return {requestId,viewId,accepted,snapshot:this.records.snapshot(action,false),history:this.delivery.page(action)}
  }
}

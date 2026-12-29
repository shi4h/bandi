import {randomUUID} from 'node:crypto'
import {fingerprint} from './queueRecords'
import {acceptDocument} from './review'
import {DocumentExport,type Reveal} from './export'
import type {ExportChoice} from './exportLedger'
import type {Action,Answer,TaskStatus} from '../shared/local'
import type {Records,Address} from './records'
import {confirmTask,inspectTask,replayConfirmation,simulationKey,taskRecord,taskTargetKey,type Simulation,type TaskTarget} from './dispatch'
import {documentStep,simulateStep,trialStep,type Simulator} from './step'
import {checkDocumentSource,documentDeadline,documentKey,type NativeDocument,type DocumentTarget} from './providers/documentChannel'
import {documentUsage} from './nativePersonalUsage'
import {bindTaskTrial,checkTrial,trialSource,type TaskTrialHarness,type TrialTarget} from './taskTrial'
import {checkTask,confirmedInput,taskStatus,type QuickSuggestion,type TaskDraft} from './task'
import {verifyTaskSources} from './taskSources'
import {edition,redo,revise,type Reviser,type RevisionAction} from './revision'
import {documentIssue,submitDocument,verifyDocumentSource} from './document'

type Review=Extract<Action,{op:'task.review'}>
type Accept=Extract<Action,{op:'task.accept'}>
type PrepareExport=Extract<Action,{op:'task.exportPrepare'}>
type Confirm=Extract<Action,{op:'task.confirm'}>
type Ticket={key:string;target:string;paths:string[];reviewId:string}
type SimulationHarness={target:(scopeId:string)=>Simulation;simulate:Simulator;revise?:Reviser;quick?:QuickSuggestion}
type DocumentHarness={document:Pick<NativeDocument,'target'>;quick:QuickSuggestion;revise?:never}
export type TaskHarness=SimulationHarness|TaskTrialHarness|DocumentHarness

// 一次确认只允许生成首版一次。重做额度须在原文档退回后另行追加，不能由页面自行填入。
const allowance=1

/** 绑定当前窗口、聊天修订与具体草案。切换视图和编辑后，旧核对都不能为另一份输入背书。 */
function key(action:Review|Confirm) {
  const {viewId,scopeId,chatId,revision,input}=action
  return JSON.stringify([viewId,scopeId,chatId,revision,input.attemptId,input.revision])
}

/** 核对票额外绑定本次验证批号。再次验证同一个文件配置后，旧票也不能让旧批次继续出站。 */
function reviewTarget(records:Records,address:Address,target:TaskTarget) {
  return target.purpose==='task-document'?documentKey(records,address,target,true):taskTargetKey(records,address,target)
}

/** 窗口按真实用途展示接收方和代价。即使刚好同名，也不能把独立文档与离线模拟标成同一条路径。 */
function route(target:TaskTarget) {
  if(target.purpose==='task-document')return target.native?{live:true,native:true as const}:{live:true}
  return target.purpose==='task-trial'?{trial:true}:{}
}

/** 仅通过独立服务注入任务目标。普通问答许可不提供任务目标，实测也不能继承模拟器的后续操作。 */
export class TaskDesk {
  private ticket?:Ticket
  private returnedTicket?:{id:string;key:string}
  private exports:DocumentExport
  private trial?:TrialTarget
  /** records 是本服务的连接。harness 只由对应主机装配，普通原生构建独立签发成文能力，页面不能指定执行器。 */
  constructor(private records:Records,private harness?:TaskHarness) {
    this.exports=new DocumentExport(records)
    if (harness && 'trial' in harness) this.trial=bindTaskTrial(records,harness)
  }

  /** 放弃当前视图的原件读取和导出核对，草案重编与重订阅均不能延长其有效期。 */
  reset() {
    this.ticket=undefined
    this.returnedTicket=undefined
    this.exports.reset()
  }

  /** 回查只核对原目标，不续发已过期的执行许可。模拟宿主不能靠改写用途获得试验能力。 */
  private configured(address:Address):TaskTarget {
    if (this.trial) return this.trial
    if (!this.harness || 'trial' in this.harness) throw Error('CAPABILITY_UNVERIFIED')
    if('document' in this.harness)return this.harness.document.target(address.scopeId)
    const target=this.harness.target(address.scopeId)
    if (target && target.purpose!=='task-simulation') throw Error('CAPABILITY_UNVERIFIED')
    return target
  }

  /** 单步且有明确资料才可显示执行入口。真实文档、固定试验及本机模拟各自核对来源，不能借其他路径的核验。 */
  private target(address:Address,draft:TaskDraft) {
    const target=this.configured(address)
    if (!target || target.engine!==draft.engine || !draft.sources.length) return
    if (target.purpose==='task-trial') {
      if (!trialSource(this.records,address,draft)) return
      checkTrial(this.records,address,target)
    } else if(target.purpose==='task-document')checkDocumentSource(this.records,address,target,draft)
    else simulationKey(address,target)
    return target
  }

  /** 仅对当前工作区允许的新提议投影短时资格。回查历史不调用此方法，旧文档不会获得新时间或再次投递。 */
  private offer(address:Address,target:TaskTarget) {
    const base={model:target.model,allowance,...route(target)}
    return target.purpose==='task-document'?{...base,expiresAt:documentDeadline(this.records,address,target)}:base
  }

  /** 来源答复只关联本范围当前有效任职的最近一次派发。关闭重开可以找回结果，不依赖页面保存回执。 */
  status(address:Address,attemptId:string):TaskStatus {
    const {quick,...status}=taskStatus(this.records,address,attemptId,this.harness?.quick)
    if (!this.harness) return status
    if (status.draft) {
      // 不选资料或选用其他引擎时，四题全过仍不能生成。先说明本地限制，避免用户因笼统的缺证提示重复付费。
      if ('document' in this.harness) {
        if (!status.draft.sources.length) return {...status,localOnly:'sources'}
        if (status.draft.engine!=='Codex') return {...status,localOnly:'engine'}
      }
      try {
        const target=this.target(address,status.draft)
        return target?{...status,offer:this.offer(address,target)}:status
      } catch (error) {
        // 期限结束后仍可查看已准备的草案，不能提示用户继续确认。
        if ((this.trial||'document' in this.harness) && error instanceof Error && error.message==='CAPABILITY_UNVERIFIED') return status
        throw error
      }
    }
    // 尚未确认或仅取消时没有任务。读状态不触发领取、补额度或保存成果。
    const row=this.records.db.prepare(`SELECT r.requestId FROM local_tasks t JOIN task_receipts r ON r.task=t.id
      WHERE t.scope=? AND t.chat=? AND t.sourceAttempt=? ORDER BY t.revision DESC,r.rowid LIMIT 1`)
      .get(address.scopeId,address.chatId,attemptId)
    if (row) return this.result(address,String(row.requestId))
    if (!quick) return status
    // 仅隔离服务的目标与本次回答一致时显示快捷摘要。核对号仍需保存正式草案并重选原件才能取得。
    try {
      const target=this.target(address,quick)
      if (target) return {...status,quick,offer:this.offer(address,target)}
    } catch (error) {
      // 宿主配置不合格时保留普通草案入口，不把不可用的执行目标交给窗口确认。
      if (!(error instanceof Error) || error.message!=='CAPABILITY_UNVERIFIED') throw error
    }
    return status
  }

  /** 将本次退回版本与实际收件实例、重新领取的预算和全部意见绑定。只返回短时摘要，不能作为派发指令。 */
  private returnedKey(address:Address,confirmationId:string,version:number,target:DocumentTarget) {
    const {document,history}=edition(this.records,address,confirmationId,version)
    if(!history?.canRedo||!document||history.latest!==version)throw Error('REVISION_CONFLICT')
    // 两个不同视图的相同文档不共用点击决定，聊天修订和意见版本都按读取时的真实状态重查。
    const state=this.records.locate(address)
    const view='viewId' in address?address.viewId:undefined
    if(!view||state.project||state.isolation==='system')throw Error('SCOPE_DENIED')
    const route=reviewTarget(this.records,address,target)
    return fingerprint([view,state.scopeId,state.chatId,state.revision,confirmationId,version,document.digest,
      history.budgetRevision,history.remaining,history.items,route])
  }

  /** 只给当前用户可见的原生成文退回项签发审核号。没有权限时仍可查原文，但不能给旧目标重发。 */
  private returnedOffer(address:Address,confirmationId:string,version:number) {
    try {
      const target=this.configured(address)
      const stored=taskRecord(this.records,address,confirmationId)
      if(target.purpose!=='task-document'||!target.native||JSON.stringify(target)!==stored.target)return
      // 退回前后的资料提议都复核原题，切引擎后即使选回原名也要重新领取。
      checkDocumentSource(this.records,address,target,confirmedInput(this.records,address,stored))
      const key=this.returnedKey(address,confirmationId,version,target),id=randomUUID()
      this.returnedTicket={id,key}
      return {reviewId:id,expiresAt:documentDeadline(this.records,address,target)}
    } catch {return}
  }

  /** 回查同一任务、版本和导出回执。只把已保存成果及所见版本的决定投影给当前窗口。 */
  private result(address:Address,confirmationId:string,version?:number,exportId?:string):TaskStatus {
    const view=inspectTask(this.records,address,confirmationId)
    const {goal,criteria,revision,owner}=view.plan
    const {document,history,review,lastExport}=edition(this.records,address,confirmationId,version,exportId)
    const live=view.target.purpose==='task-document'
    if(history&&!(live?this.harness&&'document' in this.harness:
      this.harness?.revise&&view.target.purpose==='task-simulation'))history.canRedo=false
    // 核对失败与磁盘失败的下一步不同，关闭重开也不能把无效候选变成可重试保存的版本。
    const reason=view.state==='submitted'&&!document?documentIssue(this.records,address,confirmationId):view.reason
    // 人工修改只改变本版作者。原交付负责人取自确认方案，成功定位权只取自当前服务。
    if (lastExport?.state==='succeeded' && this.exports.canReveal(lastExport.exportId)) lastExport.canReveal=true
    // 重做时须再次完整展示原来源，不能只告知“重选原件”而隐去这次对外发送的正文。
    const selected=live?{message:this.originalMessage(address,confirmationId)}:{}
    // 重交是新的一次真实投递。只有本人可见的当前退回版本才签新票，旧单不引入新增字段。
    this.returnedTicket=undefined
    const reissue=view.target.native&&history?.canRedo&&document?this.returnedOffer(address,confirmationId,document.version):undefined
    // 切换版本时重新核本版尝试，人工修改不得照抄父版本的模型用量。
    const usage=this.records.nativeWork&&view.target.native&&document?documentUsage(this.records.db,document):undefined
    const local=view.target.native?{model:view.target.model,...reissue,...usage?{documentUsage:usage}:{}}:{}
    return {revision:revision+1,work:{...route(view.target),...selected,...local,confirmationId,goal,criteria,owner,state:view.state,reason,document,history,review,lastExport}}
  }

  /** 仅使用系统选择器交付的原件。即使取消或核对失败，也先作废旧标识与旧路径。 */
  review(action:Review,paths:string[]):TaskStatus {
    this.reset()
    if (!this.harness) throw Error('CAPABILITY_UNVERIFIED')
    const {input}=action
    if (!paths.length) return this.status(action,input.attemptId)
    // 实测批次失效后不能为准备新动作再次读取原件；读取完毕仍须复验权限和时效。
    if (this.trial) checkTrial(this.records,action,this.trial)
    if('document' in this.harness)this.configured(action)
    const {draft,excerpts}=verifyTaskSources(this.records,action,input,paths)
    const target=this.target(action,draft)
    if (!target) throw Error('CAPABILITY_UNVERIFIED')
    // 页面只能得到临时核对号和公开说明，持有核对号不会自动启动任务。
    const reviewId=randomUUID()
    this.ticket={key:key(action),target:reviewTarget(this.records,action,target),paths:[...paths],reviewId}
    // 只把本次刚核实的引用交给当前核对页。确认时重新读原件，不接受窗口传回的文字。
    const projection=target.purpose==='task-document'?{excerpts:excerpts.map(item=>item.text)}:{}
    return {revision:draft.revision,draft,offer:{...this.offer(action,target),reviewId,...projection}}
  }

  /** 首次确认消费核对号，同号重送只查回执。原件重选及任务执行只允许首次有票的当前视图触发。 */
  async confirm(action:Confirm):Promise<TaskStatus> {
    const ticket=this.ticket
    const {requestId,input:{attemptId,revision,reviewId}}=action
    const harness=this.harness
    if (!harness) throw Error('CAPABILITY_UNVERIFIED')
    // 旧逻辑先验一次性票，导致受理后丢回执的请求重送被误拒。先按原意图只读回查，不消费其他新票。
    const input={requestId,attemptId,revision,allowance,challenge:{reviewId,chatRevision:action.revision}}
    if (replayConfirmation(this.records,action,input,()=>this.configured(action)))
      return this.result(action,requestId)
    if (this.records.locate(action).revision!==action.revision) throw Error('REVISION_CONFLICT')
    if (!ticket || reviewId!==ticket.reviewId || ticket.key!==key(action)) throw Error('REVISION_CONFLICT')
    this.reset()
    // 二次核对目标与权限，再由本地事务消费同一草案修订。只沿用当前视图重选过的原件。
    const draft=checkTask(this.records,action,{attemptId,revision})
    const target=this.target(action,draft)
    if (!target || ticket.target!==reviewTarget(this.records,action,target)) throw Error('CAPABILITY_UNVERIFIED')
    confirmTask(this.records,action,input,target,ticket.paths)
    // 接受之后失败仍然是一项任务。调用前再次按实际配置领取，派发与结果保存各自独立。
    try {
      const current=this.configured(action)
      const claim={confirmationId:requestId,claimId:randomUUID(),paths:ticket.paths}
      // 试验必须出示原内存授权，绝不将模型执行回退到本地模拟接收方。
      const view=await this.generate(action,claim,current,harness)
      if (view.state==='submitted') return this.publish(action,requestId)
    } catch {
      // 受理后不以异常推断未执行。以已入账状态为准，不能把任务还原成未派发。
    }
    return this.result(action,requestId)
  }

  /** 每次派发复核宿主与用途配对。即使第三方未连接，也不允许在本地模拟补做真实交付。 */
  private generate(action:Confirm,claim:{confirmationId:string;claimId:string;paths:string[]},target:TaskTarget,harness:TaskHarness) {
    if('document' in harness){
      if(target.purpose!=='task-document')throw Error('CAPABILITY_UNVERIFIED')
      return documentStep(this.records,action,{...claim,target})
    }
    if(target.purpose==='task-document')throw Error('CAPABILITY_UNVERIFIED')
    return target.purpose==='task-trial'
      ?trialStep(this.records,action,{...claim,target},harness.simulate)
      :simulateStep(this.records,action,{...claim,target},harness.simulate)
  }

  /** 换宿主重开不能让试验成果变成可修改的模拟稿。首版保存仅限原批次的同一受理，不续期、不执行。 */
  private writable(address:Address,confirmationId:string,publish=false) {
    if (!this.harness) throw Error('CAPABILITY_UNVERIFIED')
    const {target}=taskRecord(this.records,address,confirmationId)
    const {purpose}=JSON.parse(target)
    if('document' in this.harness&&purpose==='task-document')return
    if('simulate' in this.harness&&!this.trial&&purpose==='task-simulation')return
    if (!publish || !this.trial || taskTargetKey(this.records,address,this.trial)!==target)
      throw Error('CAPABILITY_UNVERIFIED')
  }

  /** 保存失败可单独重试同一首版，不允许新建尝试、替换文字或改变出处。 */
  publish(address:Address,confirmationId:string) {
    this.writable(address,confirmationId,true)
    try {submitDocument(this.records,address,confirmationId)}
    catch {
      // 回查已持久化的状态并单独核实候选，禁止将宿主异常原文、路径或未验证的候选交给页面。
      return this.result(address,confirmationId)
    }
    return this.result(address,confirmationId)
  }

  /** 只接受窗口看到且完整落库的版本。此决定不触发导出、自动回复或长期记忆。 */
  accept(action:Accept) {
    this.writable(action,action.confirmationId)
    const {confirmationId,version,deliveryId,digest,requestId}=action
    acceptDocument(this.records,action,confirmationId,{version,deliveryId,digest,requestId})
    return this.result(action,confirmationId,version)
  }

  /** 准备时只使用原生选择结果。取消与确认共享一次性目标号，不接受页面补传路径或正文。 */
  exportDocument(action:PrepareExport|ExportChoice,paths:string[]):Answer {
    this.writable(action,action.confirmationId)
    const {requestId,viewId,confirmationId,version}=action
    if (action.op==='task.exportPrepare') {
      const preview=this.exports.prepare(action,paths)
      return {requestId,viewId,preview,status:this.result(action,confirmationId,version)}
    }
    // 核对失败或进程异常均不能用另一张票兜底。查回本次结果时仍需复核范围。
    if (paths.length) throw Error('INVALID_REQUEST')
    this.exports.decide(action)
    return {requestId,viewId,status:this.result(action,confirmationId,version,action.exportId)}
  }

  /** 只有显式注入的隔离任务服务可定位刚保存的成果，主进程只接收经过复核的目标。 */
  reveal(action:Reveal) {
    if (!this.harness || this.trial) throw Error('CAPABILITY_UNVERIFIED')
    return this.exports.reveal(action)
  }

  /** 版本查询只读指定版本，决定成功后重新核对最新版本。切换版本时原有目标预览立即过期。 */
  revise(action:RevisionAction) {
    if (!this.harness || (action.op==='task.allow'&&!this.harness.revise&&!('document' in this.harness))) throw Error('CAPABILITY_UNVERIFIED')
    if (action.op!=='task.version') this.writable(action,action.confirmationId)
    this.exports.reset()
    revise(this.records,action)
    return this.result(action,action.confirmationId,action.op==='task.version'?action.version:undefined)
  }

  /** 沿用原任务和方案再次投递，不允许从窗口切换模型、指定负责人或直接写入回应。 */
  async redo(action:Extract<Action,{op:'task.redo'}>,paths:string[]) {
    this.writable(action,action.confirmationId)
    const harness=this.harness
    if(!harness||this.trial)throw Error('CAPABILITY_UNVERIFIED')
    // 用户决定重发前独立重验。引擎、配置或客户端变更由原任务键再次拦截，没有降级路径。
    if('document' in harness) {
      const target=harness.document.target(action.scopeId)
      if(target.native) {
        const ticket=this.returnedTicket
        if(!ticket||action.reviewId!==ticket.id)throw Error('REVISION_CONFLICT')
        // 只消费相同票，迟到的旧请求不能冲掉刚打开的新票。原件重验及调用额度仍由原有重做服务决定。
        this.returnedTicket=undefined
        if(ticket.key!==this.returnedKey(action,action.confirmationId,action.version,target))throw Error('CAPABILITY_UNVERIFIED')
      } else if(action.reviewId)throw Error('INVALID_REQUEST')
      await redo(this.records,action,paths,target)
    } else if(action.reviewId)throw Error('INVALID_REQUEST')
    else if(harness.revise)
      await redo(this.records,action,paths,harness.target(action.scopeId),harness.revise)
    else throw Error('CAPABILITY_UNVERIFIED')
    return this.result(action,action.confirmationId)
  }

  /** 只读回查当前任务所选的原回答，重新计算摘要。重做前不查整段历史，也不恢复旧授权。 */
  private originalMessage(address:Address,confirmationId:string) {
    return confirmedInput(this.records,address,taskRecord(this.records,address,confirmationId)).message
  }

  /** 用户只选一份原件，取消与版本失效分别反馈。只传回命中片段，不保留文件权限。 */
  source(action:Extract<Action,{op:'task.source'}>,paths:string[]) {
    if (!this.harness) throw Error('CAPABILITY_UNVERIFIED')
    if (!paths.length) return
    if (paths.length!==1) throw Error('INVALID_REQUEST')
    const {index,version}=action
    const selection=version===undefined?index:{index,version}
    return verifyDocumentSource(this.records,action,action.confirmationId,selection,paths[0])
  }
}

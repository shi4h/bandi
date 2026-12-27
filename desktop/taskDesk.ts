import {randomUUID} from 'node:crypto'
import {acceptDocument} from './review'
import {DocumentExport,type Reveal} from './export'
import type {ExportChoice} from './exportLedger'
import type {Action,Answer,TaskStatus} from '../shared/local'
import type {Records,Address} from './records'
import {confirmTask,inspectTask,replayConfirmation,simulationKey,taskRecord,taskTargetKey,type Simulation,type TaskTarget} from './dispatch'
import {simulateStep,trialStep,type Simulator} from './step'
import {bindTaskTrial,checkTrial,trialSource,type TaskTrialHarness,type TrialTarget} from './taskTrial'
import {checkTask,taskStatus,type QuickSuggestion,type TaskDraft} from './task'
import {verifyTaskSources} from './taskSources'
import {edition,redo,revise,type Reviser,type RevisionAction} from './revision'
import {documentIssue,submitDocument,verifyDocumentSource} from './document'

type Review=Extract<Action,{op:'task.review'}>
type Accept=Extract<Action,{op:'task.accept'}>
type PrepareExport=Extract<Action,{op:'task.exportPrepare'}>
type Confirm=Extract<Action,{op:'task.confirm'}>
type Ticket={key:string;target:string;paths:string[];reviewId:string}
type SimulationHarness={target:(scopeId:string)=>Simulation;simulate:Simulator;revise?:Reviser;quick?:QuickSuggestion}
export type TaskHarness=SimulationHarness|TaskTrialHarness

// 隔离样本限一次首版启动。实际产品额度及正式引擎证据不由此设置。
const allowance=1

/** 绑定当前窗口、聊天修订与具体草案。切换视图和编辑后，旧核对都不能为另一份输入背书。 */
function key(action:Review|Confirm) {
  const {viewId,scopeId,chatId,revision,input}=action
  return JSON.stringify([viewId,scopeId,chatId,revision,input.attemptId,input.revision])
}

/** 仅通过独立服务注入任务目标。普通问答许可不提供任务目标，实测也不能继承模拟器的后续操作。 */
export class TaskDesk {
  private ticket?:Ticket
  private exports:DocumentExport
  private trial?:TrialTarget
  /** records 是本服务的连接。harness 仅由独立测试构建注入，不能通过窗口或设置启用。 */
  constructor(private records:Records,private harness?:TaskHarness) {
    this.exports=new DocumentExport(records)
    if (harness && 'trial' in harness) this.trial=bindTaskTrial(records,harness)
  }

  /** 放弃当前视图的原件读取和导出核对，草案重编与重订阅均不能延长其有效期。 */
  reset() {
    this.ticket=undefined
    this.exports.reset()
  }

  /** 回查只核对原目标，不续发已过期的执行许可。模拟宿主不能靠改写用途获得试验能力。 */
  private configured(address:Address):TaskTarget {
    if (this.trial) return this.trial
    if (!this.harness || 'trial' in this.harness) throw Error('CAPABILITY_UNVERIFIED')
    const target=this.harness.target(address.scopeId)
    if (target && target.purpose!=='task-simulation') throw Error('CAPABILITY_UNVERIFIED')
    return target
  }

  /** 单步且有明确资料才可显示执行入口，实测只允许本批模拟问答定稿，并在展示和确认时检查剩余期限。 */
  private target(address:Address,draft:TaskDraft) {
    const target=this.configured(address)
    if (!target || target.engine!==draft.engine || !draft.sources.length) return
    if (target.purpose==='task-trial') {
      if (!trialSource(this.records,address,draft)) return
      checkTrial(this.records,address,target)
    } else simulationKey(address,target)
    return target
  }

  /** 来源答复只关联本范围当前有效任职的最近一次派发。关闭重开可以找回结果，不依赖页面保存回执。 */
  status(address:Address,attemptId:string):TaskStatus {
    const {quick,...status}=taskStatus(this.records,address,attemptId,this.harness?.quick)
    if (!this.harness) return status
    if (status.draft) {
      try {
        const target=this.target(address,status.draft)
        return target?{...status,offer:{model:target.model,allowance,...(this.trial?{trial:true}:{})}}:status
      } catch (error) {
        // 期限结束后仍可查看已准备的草案，不能提示用户继续确认。
        if (this.trial && error instanceof Error && error.message==='CAPABILITY_UNVERIFIED') return status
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
      if (target) return {...status,quick,offer:{model:target.model,allowance}}
    } catch (error) {
      // 宿主配置不合格时保留普通草案入口，不把不可用的执行目标交给窗口确认。
      if (!(error instanceof Error) || error.message!=='CAPABILITY_UNVERIFIED') throw error
    }
    return status
  }

  /** 回查同一任务、版本和导出回执。只把已保存成果及所见版本的决定投影给当前窗口。 */
  private result(address:Address,confirmationId:string,version?:number,exportId?:string):TaskStatus {
    const view=inspectTask(this.records,address,confirmationId)
    const {goal,criteria,revision,owner}=view.plan
    const {document,history,review,lastExport}=edition(this.records,address,confirmationId,version,exportId)
    if (history && (!this.harness?.revise || view.target.purpose==='task-trial')) history.canRedo=false
    // 核对失败与磁盘失败的下一步不同，关闭重开也不能把无效候选变成可重试保存的版本。
    const reason=view.state==='submitted'&&!document?documentIssue(this.records,address,confirmationId):view.reason
    // 人工修改只改变本版作者。原交付负责人取自确认方案，成功定位权只取自当前服务。
    if (lastExport?.state==='succeeded' && this.exports.canReveal(lastExport.exportId)) lastExport.canReveal=true
    const trial=view.target.purpose==='task-trial'?{trial:true}:{}
    return {revision:revision+1,work:{...trial,confirmationId,goal,criteria,owner,state:view.state,reason,document,history,review,lastExport}}
  }

  /** 仅使用系统选择器交付的原件。即使取消或核对失败，也先作废旧标识与旧路径。 */
  review(action:Review,paths:string[]):TaskStatus {
    this.reset()
    if (!this.harness) throw Error('CAPABILITY_UNVERIFIED')
    const {input}=action
    if (!paths.length) return this.status(action,input.attemptId)
    // 实测批次失效后不能为准备新动作再次读取原件；读取完毕仍须复验权限和时效。
    if (this.trial) checkTrial(this.records,action,this.trial)
    const {draft}=verifyTaskSources(this.records,action,input,paths)
    const target=this.target(action,draft)
    if (!target) throw Error('CAPABILITY_UNVERIFIED')
    // 页面只能得到临时核对号和公开说明，持有核对号不会自动启动任务。
    const reviewId=randomUUID()
    this.ticket={key:key(action),target:taskTargetKey(this.records,action,target),paths:[...paths],reviewId}
    return {revision:draft.revision,draft,offer:{model:target.model,allowance,reviewId,...(this.trial?{trial:true}:{})}}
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
    if (!target || ticket.target!==taskTargetKey(this.records,action,target)) throw Error('CAPABILITY_UNVERIFIED')
    confirmTask(this.records,action,input,target,ticket.paths)
    // 接受之后失败仍然是一项任务。调用前再次按实际配置领取，派发与结果保存各自独立。
    try {
      const current=this.configured(action)
      const claim={confirmationId:requestId,claimId:randomUUID(),paths:ticket.paths}
      // 试验必须出示原内存授权，绝不将模型执行回退到本地模拟接收方。
      const view=current.purpose==='task-trial'
        ?await trialStep(this.records,action,{...claim,target:current},harness.simulate)
        :await simulateStep(this.records,action,{...claim,target:current},harness.simulate)
      if (view.state==='submitted') return this.publish(action,requestId)
    } catch {
      // 受理后不以异常推断未执行。以已入账状态为准，不能把任务还原成未派发。
    }
    return this.result(action,requestId)
  }

  /** 换宿主重开不能让试验成果变成可修改的模拟稿。首版保存仅限原批次的同一受理，不续期、不执行。 */
  private writable(address:Address,confirmationId:string,publish=false) {
    if (!this.harness) throw Error('CAPABILITY_UNVERIFIED')
    const {target}=taskRecord(this.records,address,confirmationId)
    if (!this.trial && JSON.parse(target).purpose==='task-simulation') return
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
    if (!this.harness || (action.op==='task.allow'&&!this.harness.revise)) throw Error('CAPABILITY_UNVERIFIED')
    if (action.op!=='task.version') this.writable(action,action.confirmationId)
    this.exports.reset()
    revise(this.records,action)
    return this.result(action,action.confirmationId,action.op==='task.version'?action.version:undefined)
  }

  /** 沿用原任务和方案再次投递，不允许从窗口切换模型、指定负责人或直接写入回应。 */
  async redo(action:Extract<Action,{op:'task.redo'}>,paths:string[]) {
    if (this.trial || !this.harness?.revise) throw Error('CAPABILITY_UNVERIFIED')
    const target=this.harness.target(action.scopeId)
    await redo(this.records,action,paths,target,this.harness.revise)
    return this.result(action,action.confirmationId)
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

import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {nativeRunCommand,type NativeRunAnswer} from '../shared/nativeRun'
import type {NativeDelivery} from './nativeDelivery'
import type {MacCli} from './providers/macCli'
import {isTurnEnd} from './providers/nativeControl'
import {ProviderInstances} from './providers/registry'
import {projectTurn,type AgentRun} from './providers/projectAgent'
import {checkSource} from './queueSource'
import {assertNativeDeliverySource} from './nativeDeliverySource'
import {filteredReason} from './nativeDeliveryVerdict'
import {atomic,fingerprint,itemOf,type Item} from './queueRecords'
import {sealNativeLog} from './nativeQueueRecovery'
import type {NativeQueueRun,NativeQueueResult} from './nativeQueue'
import {clientBinding,prepareWork} from './nativeRunInput'
import {NativeRunDecision} from './nativeRunDecision'
import {RunLog,runHistory} from './nativeRunLog'

type Live={log:RunLog,decision:NativeRunDecision,ctx:NativeQueueRun,ended?:string}
type Setup={tools:MacCli,delivery:NativeDelivery,notify:(scope:string)=>void}
type Work=ReturnType<typeof prepareWork>

/** 原生管道错误不得原样带入页面。只有受控适配器产生的说明可回显，账号、命令和路径由相应核对页单独处理。 */
function failure(error:unknown,state:NativeQueueResult) {
  if(state==='unknown')return '已投递或已授权，未取得完整终态。保留占用，请先核对原客户端及项目，切勿重复执行。'
  if(state==='stopped')return '原回合已明确确认中断。已执行的操作不会自动撤销。'
  const msg=error instanceof Error?error.message:''
  if(msg==='TOOL_DENIED')return '只读任务请求了工具，已停止接收。请核对实际客户端记录。'
  if(/^(?:Codex |ACP |客户端|原件|独立|测试|已拒绝|本次|没有收到|未能|请|复核|未完成|未核实|已保留)[\p{Script=Han}a-zA-Z0-9 ，。、《》·（）“”！-]{1,180}$/u.test(msg))return msg
  return state==='notStarted'?'未投递。请检查登录、所选模型、文件和本次授权后重新核对。':'本步未能交付，请检查原任务记录。'
}

/** 判断可证明的终态。只要投递边界已经跨过，单靠进程异常、超时或窗口关闭都不能推断未启动。 */
function failedResult(run:Live,error:unknown):NativeQueueResult {
  if(!run.log.data.submittedAt)return 'notStarted'
  if(!run.ended||error instanceof Error&&error.message==='OUTCOME_UNKNOWN')return 'unknown'
  if(['interrupted','cancelled'].includes(run.ended))return 'stopped'
  return 'failed'
}

/** 引擎只接触独立临时目录和用户核对的摘录。即使用户选了目录也不把源项目当作只读会话的工作目录。 */
async function readOnly(run:AgentRun) {
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'bandi-task-')))
  run.cwd=root
  run.textOnly=true
  try {await projectTurn(run)}
  finally {
    // 只清理由本调用创建的随机目录，清理失败不能授权再次调用客户端。
    try{rmSync(root,{recursive:true,force:true,maxRetries:3})}catch{throw Error('OUTCOME_UNKNOWN')}
  }
}

/** 原队列唯一的本机执行适配器。注册表按尝试隔离；本类不分配队列号、不调度、不重试。 */
export class NativeRuns {
  private active=new Map<string,Live>()
  private stopped=false
  constructor(private db:DatabaseSync,private setup:Setup){}

  /** 客户端设置只在没有尚待收尾的尝试时可写。等待队列中的旧核对单由队列根据代次失效。 */
  get busy(){return !!this.active.size}

  /** 退出清单只计算仍有资格的操作申请，等待补充问题不属于已授予操作。 */
  get approvals(){
    return [...this.active.values()].filter(({log})=>log.data.actions.some(row=>!!row.permit&&!row.input)).length
  }

  /** 返回当前引擎代次摘要。确认后切换、重装或失去客户端时，旧占用不会被转给另一引擎。 */
  bind(item:Item){return clientBinding(this.setup.tools,item)}

  /** 从已确认的分工、原任务和依赖交付材料重建输入；领取和投递前按同一逻辑匹配。 */
  private work(item:Item) {
    return prepareWork(this.db,this.setup.tools,item,value=>this.setup.delivery.preview(value))
  }

  /** 只向用户核对页传实际输入和权限，不传驱动、临时会话标识、程序位置或控制通道。 */
  preview(item:Item){return this.work(item).preview}

  /** 回报只能按原队列行和当前任职整份读取。撤权、改派、跨项目或失效步骤都不回传旧正文与操作明细。 */
  handle(raw:unknown):NativeRunAnswer {
    const parsed=nativeRunCommand.safeParse(raw)
    if(!parsed.success||this.stopped)return {requestId:'',error:'当前请求不可用。'}
    const cmd=parsed.data,{requestId}=cmd
    try{
      const item=itemOf(this.db,cmd.itemId,cmd.scopeId)
      if(item.taskId!==cmd.taskId||!item.step||item.source.scope!==item.scope||
        item.source.taskId!==item.taskId||item.source.step!==item.step)throw Error('SCOPE_DENIED')
      checkSource(this.db,item.source,false)
      // 本步可能收到了原版退回意见。原交付任职失权后，也不能借运行详情或迟到审批取出这份文字。
      const edition=assertNativeDeliverySource(this.db,item.source)
      const live=this.active.get(item.id)
      let notice:string|undefined
      // 每次回答都要再次核对原件和实际尝试。迟到的答案只告知拒收，不会转交给下一步。
      if(cmd.op==='answer')notice=live?.decision.answer(cmd)?'已记录本次决定，等待实际回报。':'原核对已失效或已处理，未重复操作。'
      const pending=live?.decision.check()
      const runs=runHistory(this.db,item.id,live?.log.data)
      if(edition?.review&&!edition.decidedAt){
        // 已过滤的旧记录可能仍含过期的重试指引。只改对应尝试的展示，不动封存回执。
        const attempts=new Map([edition.review,...edition.previousReviews??[]].map(review=>[review.attemptId,review]))
        for(const trace of runs){
          const review=attempts.get(trace.attemptId)
          if(review)trace.detail=filteredReason(review)??trace.detail
        }
      }
      return {requestId,notice,runs,pending}
    }catch{return {requestId,error:'任务、来源或任职已变化，请回原项目查看最新分工。'}}
  }

  /** 连接原队列回调和一次性审批。每个动作都绑定同一客户端、原范围、当前请求及所见差异。 */
  private callbacks(live:Live,work:Work) {
    const {ctx,log,decision}=live
    const events:Pick<AgentRun,'submitted'|'started'|'firstText'|'ended'|'step'|'receipt'|'text'|'tokens'|'ask'|'diff'|'sessionReady'>={
      submitted:()=>{
        if(this.stopped||!ctx.valid()||log.data.submittedAt)throw Error('SCOPE_DENIED')
        log.mark('submittedAt')
      },
      started:()=>{
        if(this.stopped||log.data.startedAt)return
        ctx.started()
        log.mark('startedAt')
      },
      // 复核流程在终态后还要独立校验原件。即使尚不可显示正文，也应在收到首个有效片段时计时。
      firstText:()=>{
        if(this.stopped||ctx.signal.aborted||live.ended||log.data.firstAt)return
        log.data.firstAt=new Date().toISOString()
        log.save()
      },
      ended:state=>{
        if(this.stopped||live.ended)return
        if(!log.data.startedAt||!isTurnEnd(ctx.item.source.engine,state))throw Error('OUTCOME_UNKNOWN')
        live.ended=state
        log.data.endedAt=new Date().toISOString()
        log.save()
      },
      text:text=>{if(!this.stopped&&!ctx.signal.aborted)log.text(text)},
      step:step=>{if(!this.stopped&&!ctx.signal.aborted)log.step(step)},
      receipt:change=>{if(!this.stopped)log.receipt(change)},
      tokens:count=>{
        if(!this.stopped&&Number.isSafeInteger(count)&&count>=0)log.data.tokens=count
      },
      // 普通只读回合无权申请文件操作。用户补充问题仍需本人逐条决定。
      ask:(value,current)=>!work.intent&&!value.input?Promise.resolve('拒绝'):decision.ask(value,current),
      // 不保留原生会话以供下一步调用。文件差异由写前证据保存，流式差异不能代替许可。
      sessionReady:()=>{},diff:()=>{}
    }
    return events
  }

  /** 在原队列成功领取后才为这一次投递注册新实例，退出或撤权只取消对应客户端，其他任务独立继续。 */
  private async invoke(live:Live,work:Work) {
    const {ctx}=live,{scope:scopeId,source:{engine}}=ctx.item
    const registry=new ProviderInstances()
    try {
      const selected=this.setup.tools.workspace(engine)
      if(!selected||!ctx.valid())throw Error('CLIENT')
      selected.register(registry,scopeId,'work')
      const instance=registry.resolve({scopeId,engine},'work')
      if(!instance)throw Error('CLIENT')
      // 真实工作目录只交给受限开发和复核控制器，后者另在空目录发题。
      await instance.run(async signal=>{
        const run:AgentRun={client:instance.port(),cwd:work.intent?.root.path??'',model:work.model,
          permission:work.preview.permission,mcp:false,prompt:work.preview.input,signal:AbortSignal.any([ctx.signal,signal]),
          valid:()=>!this.stopped&&instance.current()&&ctx.valid(),...this.callbacks(live,work)}
        if(work.intent)await this.setup.delivery.run({...work.intent,attemptId:ctx.ticket.id,run})
        else await readOnly(run)
      })
    }finally{registry.close()}
  }

  /** 收到明确结论、非空原生答复及有效身份后才可报告本步完成。验收、退回、追加签收均另有独立依据。 */
  async run(ctx:NativeQueueRun):Promise<NativeQueueResult> {
    if(this.stopped||this.active.has(ctx.item.id)||!ctx.valid())return 'notStarted'
    const log=new RunLog(this.db,ctx)
    const decision=new NativeRunDecision(ctx,log,()=>this.setup.notify(ctx.item.scope))
    const live:Live={ctx,log,decision}
    this.active.set(ctx.item.id,live)
    let state:NativeQueueResult='unknown',detail:string|undefined
    try{
      const work=this.work(ctx.item)
      if(fingerprint(work.preview)!==fingerprint(ctx.preview))throw Error('SOURCE_CHANGED')
      await this.invoke(live,work)
      if(!ctx.valid()||!log.data.startedAt||!['completed','end_turn'].includes(live.ended??'')||
        !log.data.answer.trim())throw Error('NO_EVIDENCE')
      // 原执行者须在本次完整答复中单独给出确认码，普通问候和重复文本都不能证明收到补充。
      if(work.receipt&&log.data.answer.split(/\r?\n/).some(line=>line.trim()===work.receipt))
        ctx.received(work.receipt)
      state='done'
    }catch(error){
      state=failedResult(live,error)
      detail=failure(error,state)
    }finally{
      decision.close()
      this.active.delete(ctx.item.id)
      // 终态与原生结束依据须一起落账。封存出错时由队列保留占用，重开不凭部分文本猜测终态。
      if(!this.stopped)atomic(this.db,()=>{
        log.finish(state,detail)
        sealNativeLog(this.db,ctx.ticket.id,live.ended)
      })
    }
    return state
  }

  /** 仅使旧页面持有的操作号失效。查看其他任务不会停止这个项目，回到原步骤需要重新按原件核对。 */
  detach(){for(const live of this.active.values())live.decision.detach()}

  /** 队列等待原进程短暂收尾后，不再接收活动尝试的迟到正文或写入已关闭的连接。 */
  close(){
    this.stopped=true
    for(const live of this.active.values())live.decision.close()
    this.active.clear()
  }
}

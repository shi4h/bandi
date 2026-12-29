import type {DatabaseSync} from 'node:sqlite'
import type {Job} from '../shared/agent'
import type {TurnEvents} from './providers/projectAgent'
import {isNativeWorkStore} from './records'
import {atomic} from './queueRecords'
import {meterBlock,reserveCall,settleCall,type MeterTarget} from './queueMeter'

type Input={db:DatabaseSync,scope:string,job:Job,stop:AbortSignal}

/** 总管普通问题沿用原聊天回合，只在队列计量表共享一个名额。没有工作卡、任务额度、项目目录或隐式补发。 */
export class NativeChatTurn {
  private readonly target:MeterTarget
  private readonly db:DatabaseSync
  private readonly job:Job
  private readonly stop:AbortSignal
  private resume?:()=>void
  private phase:'new'|'held'|'submitted'|'started'|'ended'|'settled'='new'

  /** 入参来自已核验本机主会话。旧账号、项目、跨聊天引用、空白稿或恢复号全部不能在这里重新派发。 */
  constructor({db,scope,job,stop}:Input){
    if(!isNativeWorkStore(db)||!job.manager||job.taskId||job.project!==job.origin||!job.question.trim()||
      job.state!=='running'||job.meter)throw Error('SCOPE_DENIED')
    this.target={scope,taskId:null,sessionId:'manager:'+job.origin,paths:[]}
    this.db=db
    this.job=job
    this.stop=stop
    // 上一会话缺终态时不能用新尝试占位。受理前就说明原因，原草稿仍在原聊天。
    if(meterBlock(db,this.target)==='session')throw Error('上一轮问答结果待核实。为避免重复调用已保留草稿，请回看原回合。')
    job.meter={state:'waiting'}
  }

  /** 只有其他工作结算、改变名额或本人停止时才需要马上重查。重复通知不能为同一问题领第二个号。 */
  wake(){
    this.resume?.()
  }

  /** 只等待当前用户确认过的这一条问题。名额暂不足时不启动任何客户端，不占住写事务。 */
  async acquire(){
    const expires=Date.now()+600000,deadline=performance.now()+600000
    if(this.phase!=='new')throw Error('REQUEST_CONFLICT')
    while(!this.stop.aborted){
      const remaining=Math.min(deadline-performance.now(),expires-Date.now())
      if(remaining<=0||remaining>600000)throw Error('排队已超过本次许可时限，问题未发出。请重新核对。')
      // 与任务的最后一次竞争使用同一写事务。领取与投递分开，初始化错误只退还本次未送出的预留。
      const claimed=atomic(this.db,()=>{
        const reason=meterBlock(this.db,this.target)
        if(reason==='capacity')return false
        if(reason||!reserveCall(this.db,this.target,this.job.id))throw Error('REQUEST_CONFLICT')
        return true
      })
      if(claimed){
        this.phase='held'
        this.job.meter!.state='held'
        this.job.phase='正在启动'
        return
      }
      this.job.phase='等待名额'
      await this.wait(remaining)
    }
    throw Error('停止等待，问题未发送。')
  }

  /** 执行回报与变更名额会通知同一会话；计时仅用于许可失效，不轮询本机程序或整张工作表。 */
  private wait(remaining:number){
    return new Promise<void>(resolve=>{
      const done=()=>{
        if(this.resume!==done)return
        this.resume=undefined
        this.stop.removeEventListener('abort',done)
        clearTimeout(timer)
        resolve()
      }
      const timer=setTimeout(done,Math.ceil(remaining))
      timer.unref()
      this.resume=done
      this.stop.addEventListener('abort',done,{once:true})
      if(this.stop.aborted)done()
    })
  }

  /** 客户端投递前、确认启动及同号终态分别记账。任何次序冲突都不把无法确认的执行判作免费。 */
  events():TurnEvents{
    const meter=this.job.meter!
    return {
      submitted:()=>{
        if(this.phase!=='held'||this.stop.aborted)throw Error('SCOPE_DENIED')
        this.phase='submitted'
        meter.state='submitted'
        meter.submittedAt=new Date().toISOString()
      },
      started:()=>{
        if(this.phase==='started')return
        if(this.phase!=='submitted')throw Error('OUTCOME_UNKNOWN')
        atomic(this.db,()=>settleCall(this.db,this.job.id,'started'))
        this.phase='started'
        meter.state='started'
        meter.startedAt=new Date().toISOString()
      },
      ended:status=>{
        const known=this.job.engine==='Codex'?['completed','interrupted','failed']:
          ['end_turn','cancelled','max_tokens','max_turn_requests','refusal']
        if(this.phase!=='started'||!known.includes(status))throw Error('OUTCOME_UNKNOWN')
        this.phase='ended'
        meter.endedAt=new Date().toISOString()
      }
    }
  }

  /** 只记录原生正文第一段。工具进度、开始通知、最终拼接的提示语都不能当作首响。 */
  first(body:string){
    const meter=this.job.meter!
    if(!meter.firstAt&&!meter.endedAt&&meter.submittedAt&&body.trim())meter.firstAt=new Date().toISOString()
  }

  /** 与个人回合最终记录在同一事务落账。缺终态的占用留给本人核实，绝不从本机进程退出推断远端停止。 */
  finish(){
    if(!this.db.isTransaction||this.phase==='settled')throw Error('REVISION_CONFLICT')
    const state=this.phase
    const meter=this.job.meter!
    if(state==='new'||state==='held'){
      if(state==='held')settleCall(this.db,this.job.id,'notStarted')
      meter.state='notStarted'
    }else if(state==='ended'){
      settleCall(this.db,this.job.id,'ended')
      meter.state='ended'
    }else{
      meter.state='unknown'
      this.job.state='interrupted'
      this.job.phase='缺少本轮终态，保留名额等待核实'
    }
    this.phase='settled'
  }
}

/** 新库只有总管问答写入本表。投递前必先成功预留，等待中退出且从未领取的旧问题可以明确标为未投递。
 * 已有预留时仍按未知处理，不能用内存丢失、最后一条输出或客户端进程消失补造终态。 */
export function restoreChatTurns(db:DatabaseSync,scope:string) {
  if(!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  atomic(db,()=>{
    db.prepare(`UPDATE local_projects.jobs AS j SET running=0,
      body=json_set(body,'$.state','stopped','$.meter.state','notStarted','$.phase','上次退出时仍在等名额，未投递',
        '$.approvals',json('[]'))
      WHERE scope=? AND running=1 AND json_extract(body,'$.manager')=1 AND json_extract(body,'$.meter.state')='waiting'
        AND NOT EXISTS(SELECT 1 FROM queue_calls c WHERE c.attemptId=j.id)`).run(scope)
    // 原快照可能仍写着等待，但另一事务已经领取或启动。没有确切结束依据时保留原名额。
    db.prepare(`UPDATE local_projects.jobs SET running=0,body=json_set(body,'$.state','interrupted',
      '$.phase','上次连接中断，结果待核实','$.meter.state','unknown','$.approvals',json('[]'))
      WHERE running=1 AND scope=?`).run(scope)
  })
}

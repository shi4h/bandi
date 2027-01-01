import type {ConcurrencyView} from '../shared/agent'
import type {CliEngine} from '../shared/local'
import {resourceSampler,type Sampler} from './workbenchResources'

export type Lane={engine:string;model:string}
export type Occupation=Lane&{slots:number;waiting?:boolean}
export type Quota={remaining:number;until?:number;limited?:boolean;account?:boolean}

// C08 短只读任务的进程树样本只用于区分成本。为工具、长任务及未测客户端预留余量。
const costMiB:Record<CliEngine,number>={Codex:256,Antigravity:640,Gemini:768}
const estimate=(engine:string)=>Object.hasOwn(costMiB,engine)?costMiB[engine as CliEngine]:768
const reserveMiB=512
const unknownSlots=2
const recovering='等待持续空闲，逐步扩容'
const modelKey=(lane:Lane)=>JSON.stringify([lane.engine,lane.model])

/** 压力立即生效。只允许连续两个宿主采样各确认一次，再放宽一位。 */
class Ramp {
  private healthy=0
  constructor(public value=0) {}

  lower(limit:number) {
    this.value=Math.min(this.value,limit)
    this.healthy=0
  }

  tick(limit:number,initial=false,step=1) {
    if(initial)this.value=limit
    if(limit<=this.value)this.lower(limit)
    else if(++this.healthy>=2) {
      this.value=Math.min(limit,this.value+step)
      this.healthy=0
    }
  }
}

type Window={quota:Quota;freshUntil:number;slots:Ramp}
function allowance(report:Quota|undefined) {
  if(!report)return unknownSlots
  if(report.remaining===0)return 0
  if(report.remaining<=10)return 1
  if(report.remaining<=25)return 2
  return Infinity
}

/** 列表刷新、并发入队和重放请求都不能加速扩容。 */
export class AdaptiveConcurrency {
  private readonly ceiling=new Ramp()
  private readonly memory=new Ramp()
  private reason=''
  private readonly windows=new Map<string,Window>()

  constructor(private sample:Sampler=resourceSampler(),private now=Date.now) {}

  observe(lane:Lane,quota:Quota) {
    if(!Number.isFinite(quota.remaining)||quota.remaining<0||quota.remaining>100)return
    const key=quota.account?lane.engine:modelKey(lane)
    const previous=this.windows.get(key)
    const now=this.now()
    if(quota.until!==undefined&&(!Number.isFinite(quota.until)||quota.until<=now))return
    // 并行回合可能迟报旧快照，同一窗口内不根据迟到的较大余额放宽。
    if(previous&&previous.freshUntil>now) {
      if(previous.quota.remaining<quota.remaining)return
      if(previous.quota.remaining===0) {
        if(!previous.quota.limited&&quota.limited)return
        if(!previous.quota.limited&&previous.quota.until!==undefined&&(quota.until??0)<previous.quota.until)return
      }
    }
    if(!quota.remaining&&!quota.limited&&!quota.until) {
      const reset=previous?.quota.limited?undefined:previous?.quota.until??this.windows.get(lane.engine)?.quota.until
      if(reset&&reset>now)quota={...quota,until:reset}
    }
    const freshUntil=Math.min(quota.until??Infinity,quota.remaining>0?now+60000:Infinity)
    const slots=previous?.slots??new Ramp(unknownSlots)
    if(!previous||allowance(quota)<slots.value)slots.lower(allowance(quota))
    this.windows.set(key,{quota,freshUntil,slots})
    return quota
  }

  private report(window?:Window) {
    if(window&&window.freshUntil>this.now())return window.quota
  }

  blocked(lane:Lane) {
    for(const key of [lane.engine,modelKey(lane)]) {
      const report=this.report(this.windows.get(key))
      if(report?.remaining===0)return report.limited?'模型限流':'额度耗尽'
    }
  }

  tick(limit:number,initial=false) {
    const {availableMiB,cores,load}=this.sample()
    const knownMemory=availableMiB!==undefined&&Number.isFinite(availableMiB)&&availableMiB>=0
    const knownCpu=cores!==undefined&&Number.isSafeInteger(cores)&&cores>0&&load!==undefined&&Number.isFinite(load)&&load>=0
    const memory=knownMemory?Math.max(0,availableMiB-reserveMiB):768
    const cpu=knownCpu?(load>=0.95?0:Math.max(1,Math.floor(cores*(1-load)))):1
    const desired=Math.min(limit,cpu,knownMemory?Math.floor(memory/costMiB.Codex):1)
    this.reason=!knownMemory||!knownCpu?'资源指标缺失，保守调度':desired===limit?'全局上限':desired===cpu?'CPU 负载':'可用内存'
    this.ceiling.tick(desired,initial)
    // 以最轻引擎的单席开销为步长，避免重引擎在内存回升时一次补满。
    this.memory.tick(memory,initial,costMiB.Codex)
    if(this.ceiling.value<desired)this.reason=recovering
    for(const [key,window] of this.windows) {
      const report=this.report(window)
      window.slots.tick(Math.min(limit,allowance(report)),initial)
      if(!report&&window.slots.value>=unknownSlots)this.windows.delete(key)
    }
  }

  lower(limit:number) {
    this.ceiling.lower(limit)
  }

  /** 同一采样周期刚预留的名额也扣除估算开销，避免连续领取反复使用同一份空闲内存。 */
  decision(limit:number,lane:Lane,occupied:Occupation[]):ConcurrencyView {
    const account=this.windows.get(lane.engine)
    const model=this.windows.get(modelKey(lane))
    const reports=[this.report(account),this.report(model)].filter(value=>value!==undefined)
    const report=reports.sort((a,b)=>a.remaining-b.remaining)[0]
    const quota=this.blocked(lane)??(report?'窗口剩余 '+report.remaining+'%':'额度未知')
    let used=0,sameEngine=0,sameModel=0,available=this.memory.value
    for(const row of occupied) {
      used+=row.slots
      // 交接中的原尝试仍占全局预留，上一阶段已结束，不再消耗引擎额度和内存。
      if(row.waiting)continue
      available-=row.slots*estimate(row.engine)
      if(row.engine!==lane.engine)continue
      sameEngine+=row.slots
      if(row.model===lane.model)sameModel+=row.slots
    }
    const byMemory=Math.max(0,used+Math.floor(available/estimate(lane.engine)))
    const engineSlots=Math.min(account?.slots.value??limit,report?limit:unknownSlots)
    const modelSlots=model?.slots.value??limit
    const byQuota=used+Math.min(engineSlots-sameEngine,modelSlots-sameModel)
    const target=Math.min(limit,this.ceiling.value,byMemory,byQuota)
    let reason=this.reason
    if(target===limit)reason='全局上限'
    else if(target===byMemory&&target<this.ceiling.value)reason='可用内存'
    else if(target===byQuota)reason=Math.min(engineSlots,modelSlots)<allowance(report)?recovering:quota
    return {limit,target,reason,quota,engine:lane.engine}
  }
}

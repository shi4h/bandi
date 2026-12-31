import assert from 'node:assert/strict'
import type {AgentManager} from '../desktop/agentManager'
import type {Engine} from './providerPeer'

export type Timing=Parameters<NonNullable<AgentManager['onTiming']>>[0]
export type Reading={pid:number;attempt:string;cpu:number;rss:number}
export type Frame={before:number;after:number;index:number;rows:Reading[]}
type Lane={job:string;attempt:string;trace:string;engine:Engine;pid:number;requested:number;spawned:number;ready:number;events:Timing[]}
export type Sample={cores:number;host:number;count:number;lanes:Lane[];frames:Frame[]}
export const order=[0,1,4,1,4,0,4,0,1]
export const interval=100
// 活动档用协议屏障保留六个间隔。空闲档保留 W19 的 3600 ms。
export const frameCount=(count:number)=>count?7:37

function ordered(values:number[]) {
  assert.ok(values.every((v,i)=>Number.isFinite(v)&&v>=0&&(!i||v>=values[i-1])))
}

/** 限本夹具的新会话、只读、单阶段、客户端默认模型。首个子进程消息是读到 initialize 的旁路回报。 */
function timing(lane:Lane) {
  const {job,attempt,trace,engine,events,requested,spawned,ready}=lane
  assert.ok(job&&attempt&&trace)
  const codex=engine==='Codex'
  const expected=['reserved','spawn','pipe','initialized',...(codex?['configured']:[]),'session','submitted','started','ended','settled']
  assert.deepEqual(events.map(e=>e.stage),expected)
  for(const event of events) {
    assert.equal(event.job,job)
    assert.equal(event.attempt,attempt)
    assert.equal(event.trace,['reserved','settled'].includes(event.stage)?undefined:trace)
  }
  const at=Object.fromEntries(events.map(e=>[e.stage,e.at]))
  ordered([requested,...events.map(e=>e.at)])
  ordered([at.pipe,spawned,ready,at.initialized])
  return {engine,reservedAt:at.reserved,submitted:at.submitted,startedAt:at.started,ended:at.ended,
    requestToReserveMs:at.reserved-requested,
    reservationToSubmitMs:at.submitted-at.reserved,startupMs:at.started-at.reserved,
    prepareMs:at.spawn-at.reserved,pipeMs:at.pipe-at.spawn,
    spawnMs:spawned-at.spawn,coldMs:ready-spawned,initializeMs:at.initialized-ready,
    configMs:codex?at.configured-at.initialized:null,sessionMs:at.session-(at.configured??at.initialized),
    submitMs:at.submitted-at.session,ackMs:at.started-at.submitted,settleMs:at.settled-at.ended}
}

/** 只纳入整帧都在共同在途期内的相邻读数。每个采样请求覆盖同一宿主和所有原尝试的独占管道。 */
export function measure({cores,count,host,lanes,frames}:Sample) {
  assert.ok([0,1,4].includes(count)&&Number.isSafeInteger(cores)&&cores>0)
  assert.deepEqual(lanes.map(l=>l.engine),count===4?['Antigravity','Antigravity','Codex','Codex']:count?['Codex']:[])
  for(const key of ['job','trace','attempt'] as const)assert.equal(new Set(lanes.map(l=>l[key])).size,count)
  const ids=new Map([['host',host] as const,...lanes.map(l=>[l.attempt,l.pid] as const)])
  assert.equal(ids.size,count+1)
  assert.equal(new Set(ids.values()).size,count+1)
  const rows=lanes.map(timing)
  assert.equal(frames.length,frameCount(count))
  const start=count?Math.max(...rows.map(r=>r.submitted)):frames[0].before
  const end=count?Math.min(...rows.map(r=>r.ended)):frames.at(-1)!.after
  assert.ok(start<end)
  // 合成端等全部确认后同步采样，末帧齐备才放行终态。边界帧缺失也不得缩窗。
  assert.ok(frames[0].before>=start&&frames.at(-1)!.after<=end)
  assert.ok(frames[0].before-start<interval&&end-frames.at(-1)!.after<interval)
  let peakMiB=0,peakCpu=0
  for(const [i,frame] of frames.entries()) {
    const {before,after,index,rows}=frame,prior=frames[i-1]
    ordered([before,after])
    assert.ok(index===i&&after-before<interval)
    assert.equal(rows.length,ids.size)
    const seen=new Set<string>()
    let rss=0,cpu=0
    for(const row of rows) {
      assert.ok(Number.isSafeInteger(row.pid)&&row.pid>0&&ids.get(row.attempt)===row.pid&&!seen.has(row.attempt))
      seen.add(row.attempt)
      assert.ok(Number.isSafeInteger(row.rss)&&row.rss>0&&Number.isSafeInteger(row.cpu)&&row.cpu>=0)
      rss+=row.rss
      if(prior) {
        const last=prior.rows.find(r=>r.attempt===row.attempt)!
        assert.ok(row.cpu>=last.cpu)
        cpu+=row.cpu-last.cpu
      }
    }
    if(!prior)continue
    const ms=before-prior.before
    assert.ok(before>prior.after&&ms>=interval/2&&ms<2*interval)
    const percent=cpu/1000/ms/cores*100
    assert.ok(percent<=100)
    peakMiB=Math.max(peakMiB,rss/1024/1024)
    peakCpu=Math.max(peakCpu,percent)
  }
  // 匿名进程号只在本组有效，0 为宿主，后续编号与各路相同。仅输出可复算的数字。
  const members=[...ids.keys()]
  const samples=frames.map(f=>({index:f.index,before:f.before,after:f.after,processes:f.rows.map(r=>({
    member:members.indexOf(r.attempt),cpuUs:r.cpu,rssBytes:r.rss}))}))
  return {count,cores,window:[start,end],intervals:frames.length-1,peakMiB,peakCpu,lanes:rows,frames:samples}
}

/** 轮换顺序、同机核数和独立批次都满足后才给逐档峰值。W19 阈值仅供对照。 */
export function review(batches:Sample[]) {
  assert.deepEqual(batches.map(s=>s.count),order)
  assert.equal(new Set(batches.map(s=>s.cores)).size,1)
  // 只接受原始事件与进程帧。各次峰值必须从本批重算，缺值不能经 Math.max 变成 NaN 后判作未超线。
  const samples=batches.map(measure)
  for(const [i,sample] of samples.entries()) {
    assert.ok(!i||sample.window[0]>samples[i-1].window[1])
  }
  const peaks=([0,1,4] as const).map(count=>{
    const groups=samples.filter(s=>s.count===count)
    const lanes=groups.flatMap(s=>s.lanes)
    const peakMiB=Math.max(...groups.map(s=>s.peakMiB)),peakCpu=Math.max(...groups.map(s=>s.peakCpu))
    const requestToReserveMs=count?Math.max(...lanes.map(l=>l.requestToReserveMs)):null
    const startupMs=count?Math.max(...lanes.map(l=>l.startupMs)):null
    // scripts/win_accept_budget.py 的四个相关上限，不能据合成子集签发实装结论。
    const limits={peakMiB:({0:700,1:850,4:1300})[count],peakCpu:15,requestToReserveMs:50,startupMs:1000}
    const over={peakMiB:peakMiB>limits.peakMiB,peakCpu:peakCpu>limits.peakCpu,
      requestToReserveMs:requestToReserveMs===null?null:requestToReserveMs>limits.requestToReserveMs,
      startupMs:startupMs===null?null:startupMs>limits.startupMs}
    return {count,peakMiB,peakCpu,requestToReserveMs,startupMs,limits,over}
  })
  return {samples,peaks}
}

import assert from 'node:assert/strict'
import {test} from 'node:test'
import {frameCount,measure,order,review,type Sample} from './workspaceMetrics'

function sample():Sample {
  const stages=['reserved','spawn','pipe','initialized','configured','session','submitted','started','ended','settled'] as const
  const lanes=Array.from({length:4},(_,i)=>{
    const job='job'+i,attempt='a'+i,trace='t'+i
    const engine=i<2?'Antigravity':'Codex'
    const events=stages.flatMap((stage,j)=>stage==='configured'&&i<2?[]:[{stage,job,attempt,
      trace:stage==='reserved'||stage==='settled'?undefined:trace,at:[10,11,12,30,31,32,40+i,50,800+i,820][j]}])
    return {job,attempt,trace,engine,pid:i+2,requested:5,spawned:14,ready:25,events} as const
  })
  const frames=[100,200,300,400,500,600,700].map((before,index)=>({index,before,after:before+1,
    rows:['host',...lanes.map(lane=>lane.attempt)].map((attempt,i)=>({attempt,pid:i+1,
      cpu:1000*index,rss:(i===index?10:1)*1024*1024}))}))
  return {cores:4,count:4,host:1,lanes,frames}
}

test('T06 同帧相加再取峰，按最晚投递和最早结束裁窗，ACP 无配置读耗时',()=>{
  const result=measure(sample())
  assert.deepEqual(result.window,[43,800])
  assert.equal(result.peakMiB,14)
  assert.equal(result.peakCpu,1.25)
  assert.deepEqual(result.frames[0].processes[0],{member:0,cpuUs:0,rssBytes:10485760})
  assert.equal(result.intervals,6)
  assert.equal(result.lanes[0].configMs,null)
  assert.equal(result.lanes[2].configMs,1)
  assert.equal(result.lanes[0].startupMs,40)
  assert.equal(result.lanes[0].startedAt-result.lanes[0].reservedAt,40)
  assert.equal(result.lanes[0].reservationToSubmitMs,30)
})

const corruptions:Record<string,(s:Sample)=>void>={
  缺帧:s=>s.frames.splice(1,1),少首帧:s=>s.frames.shift(),少尾帧:s=>s.frames.pop(),
  漏周期:s=>{s.frames[2].before=410;s.frames[2].after=411},
  不重叠:s=>{s.lanes[0].events.at(-2)!.at=55;s.lanes[1].events.find(e=>e.stage==='submitted')!.at=55;
    s.lanes[1].events.find(e=>e.stage==='started')!.at=56},
  丢进程:s=>s.frames[1].rows.pop(),换进程:s=>s.frames[1].rows[2].pid++,
  旧进程:s=>s.frames.forEach(frame=>frame.rows[2].attempt='old'),
  重复进程:s=>{s.frames[0].rows[2]=s.frames[0].rows[1]},
  计数倒退:s=>s.frames[0].rows[1].cpu=2000,空读数:s=>s.frames[2].rows[0].rss=0,
  错尝试:s=>s.lanes[1].events[1].attempt='old',错阶段:s=>s.lanes[1].events[1].trace='old',
  错任务:s=>s.lanes[0].events[0].job='other',无流水:s=>s.lanes[1].trace='',
  跨批拼接:s=>s.frames[2].index++,丢失管道时点:s=>s.lanes[0].events[2].at=NaN,
  进程早于管道返回:s=>s.lanes[0].spawned=11,
  开窗延迟漏帧:s=>s.frames.forEach(f=>{f.before+=60;f.after+=60}),
  末帧后延迟关窗:s=>s.frames.forEach(f=>{f.before-=35;f.after-=35}),
  缺应答:s=>s.lanes[0].events.splice(-3,1),缺预留:s=>s.lanes[0].events.shift(),
  重复预留:s=>s.lanes[0].events.unshift(s.lanes[0].events[0]),
  倒序:s=>s.lanes[0].ready=31,少一路:s=>s.lanes.pop(),无穷:s=>s.lanes[0].events.at(-1)!.at=Infinity
}
for(const [name,corrupt] of Object.entries(corruptions))test('T06 拒绝'+name,()=>{
  const input=sample()
  corrupt(input)
  assert.throws(()=>measure(input),assert.AssertionError)
})

test('T06 014、140、401 同机三轮取原始最大值，缺组、错序、换机与重复批次拒绝',()=>{
  const groups=order.map((count,i)=>{
    const input=sample(),offset=i*6000
    input.count=count
    input.lanes=input.lanes.slice(4-count)
    // 把初始化等待加在真实分段上，三轮汇总从原事件重算。
    const delay=i===4?960.001:60
    for(const lane of input.lanes) {
      lane.requested+=offset
      lane.spawned+=offset
      lane.ready+=offset
      for(const event of lane.events)event.at+=offset+(event.at>=30?delay:0)
    }
    const rows=input.frames[0].rows.filter(r=>r.attempt==='host'||input.lanes.some(l=>l.attempt===r.attempt))
    input.frames=Array.from({length:frameCount(count)},(_,index)=>{
      const before=offset+delay+110+100*index
      return {index,before,after:before+1,rows}
    })
    return input
  })
  const [idle,one,all]=review(groups).peaks
  assert.equal(idle.startupMs,null)
  assert.equal(one.startupMs,100)
  assert.ok(Math.abs(all.startupMs!-1000.001)<1e-8)
  assert.equal(all.over.startupMs,true)
  assert.deepEqual(all.limits,{peakMiB:1300,peakCpu:15,requestToReserveMs:50,startupMs:1000})
  assert.deepEqual([idle.limits.peakMiB,one.limits.peakMiB],[700,850])
  assert.throws(()=>review(groups.slice(0,3)))
  assert.throws(()=>review([...groups].reverse()))
  assert.throws(()=>review(groups.map((s,i)=>i===3?groups[1]:s)))
  assert.throws(()=>review(groups.map((s,i)=>i===7?{...s,cores:8}:s)))
  assert.throws(()=>review(groups.map((s,i)=>i===2?{...s,frames:[]}:s)))
  groups[4].frames[1].rows[0].cpu=NaN
  assert.throws(()=>review(groups))
})

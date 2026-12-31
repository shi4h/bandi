import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {build} from 'esbuild'
import electron from 'electron'
import test from 'node:test'
import {analyze,observeMac,queueOffsets} from './workspace-mac.mjs'

function archive(version) {
  return JSON.parse(readFileSync(new URL('../docs/evidence/t06-intel-oncue-899bd87/'+version+'.json',import.meta.url)))
}

test('T06 两版各三轮复算原共同窗口和峰值，8 个读错帧影响 14 个间隔，另 23 个成员变化',()=>{
  const results=[]
  for(const version of ['3890590','899bd87']) {
    const {cores,periodMs,rounds}=archive(version)
    assert.equal(rounds.length,3)
    for(const {expected,...raw} of rounds) {
      const result=analyze({...raw,cores,periodMs})
      const {window,valid,errors,changes,peakAt,peakKiB,maxMs}=result
      assert.deepEqual({window,valid,errors,changes,peakAt,peakKiB,maxMs},expected)
      assert.equal(result.comparable,false)
      assert.equal(result.withinBudget,false)
      results.push(result)
    }
  }
  const sum=field=>results.reduce((total,r)=>total+r[field],0)
  assert.deepEqual(['valid','readFrames','errors','changes'].map(sum),[108,8,14,23])
})

// 稳定期的三个窗内帧形成两个完整间隔，跨界帧及不同帧的各自峰值不能相加。
function stable() {
  const roles=['Browser','service','Tab','network','GPU','Antigravity','Antigravity','Codex','Codex']
  const frames=[0,100,200,300,400].map((before,index)=>{
    const rows=roles.map((role,id)=>[id,role,id<5?null:id-5,id===index?100:1,100,index])
    return [before,before+2,before*1e6,0,rows]
  })
  const offsets=roles.slice(5).map((_,i)=>[0,0,0,0,i?1:0,10,401])
  return {cores:4,periodMs:100,skipped:0,frames,offsets,native:offsets.map(()=>[0,10])}
}

test('四路单调计时全部缺失时仍复算窗口和峰值，完整低负载样本也不能通过预算',()=>{
  const sample=stable()
  delete sample.native
  const result=analyze(sample)
  assert.equal(result.withinBudget,false)
  assert.equal(result.comparable,false)
  assert.equal(result.nativeMaxMs,null)
  assert.deepEqual([result.window,result.valid,result.peakKiB,result.maxMs],[[1,401],2,108,10])
})

test('任一路单调计时缺项、额外字段、非有限或顺序错误均拒收',()=>{
  for(const entry of [[0,10,1],undefined,null,[0],[0,NaN],[Infinity,10],[-1,10],[11,10],[0,12]]) {
    const sample=stable()
    sample.native[2]=entry
    assert.throws(()=>analyze(sample),assert.AssertionError)
  }
  const sample=stable()
  sample.native.pop()
  assert.throws(()=>analyze(sample),assert.AssertionError)
})

test('窗口由实际投递和终态固定，跨界帧仅作边缘证据，漏帧、漏边、时钟逆跳均不可比',()=>{
  const result=analyze(stable())
  assert.deepEqual(result.window,[1,401])
  assert.deepEqual([result.valid,result.peakKiB,result.peakAt,result.withinBudget],[2,108,202,true])
  assert.deepEqual(result.edges,{before:1,after:1,crossing:2})
  for(const index of [0,2,4]) {
    const sample=stable()
    sample.frames.splice(index,1)
    assert.equal(analyze(sample).comparable,false)
  }
  for(const field of [0,2]) {
    const sample=stable()
    sample.frames[2][field]=0
    assert.equal(analyze(sample).comparable,false)
  }
  assert.equal(analyze({...stable(),skipped:1}).comparable,false)
  const late=stable()
  late.offsets[0][5]=1000.001
  late.native[0][1]=1000
  late.offsets[0][6]=1100
  assert.equal(analyze(late).withinBudget,false)
})

test('根数相同也拒绝错路、根身份变更、失去服务和累计值倒退，短命后代保留相邻两个缺口',()=>{
  for(const alter of [rows=>rows[8][2]=2,rows=>rows[7][1]='child',rows=>rows[7][0]=99,
    rows=>rows.splice(1,1),rows=>rows[3][5]=0,rows=>rows[1][0]=0]) {
    const sample=stable()
    alter(sample.frames[2][4])
    assert.equal(analyze(sample).comparable,false)
  }
  const roots=stable()
  roots.frames[2][4][7][0]=99
  assert.equal(analyze(roots).rootFrames,1)
  const short=stable()
  short.frames[2][4].push([20,'child',2,1500000,1500000,0])
  const observed=analyze(short)
  assert.equal(observed.changes,2)
  assert.equal(observed.rawPeakKiB,1500108)
  assert.equal(observed.peakKiB,null)
  assert.equal(observed.withinBudget,false)
})

// 同一服务时钟下，实际写返回晚于 submitted，首个有效 ACP 事件可以晚于共同窗口。
function attempts() {
  return ['Antigravity','Antigravity','Codex','Codex'].map((engine,i)=>{
    const binding={job:'j'+i,attempt:'a'+i,trace:'t'+i}
    const stages=['reserved','spawn','pipe','initialized','configured','session','submitted','started','ended','settled']
    const events=stages.flatMap((stage,j)=>stage==='configured'&&i<2?[]:[{...binding,stage,
      trace:j===0||j===9?undefined:binding.trace,at:[100,130,140,150,170,180,190,i?240:800,i?500:900,990][j]}])
    return {...binding,engine,events,write:{...binding,pid:50+i,at:200+i}}
  })
}

test('正式队列事件必须同一尝试和流水，由原管道实际写入界定窗口，错回合及重用 PID 均拒绝',()=>{
  const roots=[0,1,2,3].map(i=>[i,50+i,132])
  assert.deepEqual(queueOffsets(attempts(),roots)[0],[100,140,150,180,200,800,900])
  for(const change of [lane=>lane.events[0].attempt='old',lane=>lane.write.trace='old',
    lane=>lane.events[7].trace='old',lane=>lane.write.at=180,lane=>lane.events.splice(7,1)]) {
    const lanes=attempts()
    change(lanes[2])
    assert.throws(()=>queueOffsets(lanes,roots))
  }
  assert.throws(()=>queueOffsets(attempts(),[...roots,[10,50,180]]))
  roots[2][2]=110
  assert.throws(()=>queueOffsets(attempts(),roots))
})

// 仅本例的进程树，共用一根匿名管道。关闭写端后所有叶子退出，父节点逐层回收。
const family=`
import json, os, time

def wait(children):
    os.read(0, 1)
    for child in children:
        os.waitpid(child, 0)
    os._exit(0)

def leaf():
    pid = os.fork()
    if not pid:
        wait([])
    return pid

browser = os.getpid()
apps = [leaf() for _ in range(3)]
service = os.fork()
if service:
    wait(apps + [service])
print(json.dumps([browser, os.getpid()] + apps), flush=True)
start = time.time_ns() / 1e6
branch = os.fork()
if not branch:
    wait([leaf()])
roots = [leaf(), leaf(), branch, leaf()]
print(json.dumps([start, time.time_ns() / 1e6, roots]), flush=True)
wait(roots)
`

test('macOS 原生采样在同一帧抓取五个应用成员、四个服务直接根和 Codex 孙进程，匿名化后仍可复算',async t=>{
  const tree=spawn('/usr/bin/python3',['-I','-S','-B','-c',family],{env:{}})
  const closed=once(tree,'close')
  t.after(async()=>{
    tree.stdin.end()
    assert.equal((await closed)[0],0)
  })
  const lines=createInterface({input:tree.stdout})[Symbol.asyncIterator]()
  const apps=JSON.parse((await lines.next()).value)
  const [start,end,pids]=JSON.parse((await lines.next()).value)
  const bindings=apps.map((pid,i)=>[pid,['Browser','service','Tab','GPU','network'][i]])
  const probe=await observeMac(bindings)
  t.after(()=>probe.close())
  const missing=await observeMac(bindings)
  t.after(()=>missing.close())
  const submitted=Date.now()
  await delay(620)
  const ended=Date.now()
  await delay(200)
  const lanes=attempts()
  for(const [i,lane] of lanes.entries()) {
    const when={reserved:start-10,spawn:start,pipe:end,initialized:end,configured:end,session:end,
      submitted,started:submitted+5,ended,settled:ended+10}
    for(const event of lane.events)event.at=when[event.stage]
    Object.assign(lane.write,{at:submitted,pid:pids[i]})
  }
  await assert.rejects(missing.stop(lanes),/单调计时/)
  for(const lane of lanes)lane.native=[1,submitted+5-(start-10)]
  const sample=await probe.stop(lanes)
  const report=analyze(sample)
  assert.equal(report.comparable,true)
  assert.ok(report.valid>=4&&report.peakKiB>0)
  assert.deepEqual(report.window,[submitted-start+10,ended-start+10])
  const rows=sample.frames[1][4]
  assert.equal(rows.length,10)
  assert.deepEqual(rows.filter(row=>row[1]==='child').map(row=>row[2]),[2])
  assert.ok(!JSON.stringify(sample).includes('pid'))
  await assert.rejects(observeMac(bindings.map(([pid,role],i)=>[i?pid:process.pid,role])))
})

test('离线工作台经 Channel 和正式队列投递四路，按管道写返回和原调用出生身份复算',async t=>{
  const root=mkdtempSync(join(process.cwd(),'bandi-t06-mac-'))
  let browser,probe,closed
  t.after(async()=>{
    if(probe)await probe.close()
    if(browser?.connected)browser.disconnect()
    await closed
    rmSync(root,{recursive:true})
  })
  await build({entryPoints:['tests/workspaceBench.ts','tests/workspacePeer.ts'],bundle:true,
    platform:'node',target:'node24',outdir:root,outExtension:{'.js':'.cjs'}})
  const host=`
    const {spawn}=require('node:child_process')
    const apps=['GPU','Tab','network'].map(role=>spawn('/bin/cat',[],{stdio:['pipe','ignore','ignore']}))
    const service=spawn(process.execPath,['workspaceBench.cjs','--mac-tree'],{stdio:['ignore','ignore','inherit','ipc']})
    process.send([process.pid,service.pid,...apps.map(c=>c.pid)])
    process.on('message',()=>service.send('start'))
    service.once('message',lanes=>{if(process.connected)process.send(lanes)})
    service.once('exit',code=>{if(code!==0)process.exit(1)})
    process.once('disconnect',()=>{
      for(const child of apps)child.stdin.end()
      if(service.connected)service.disconnect()
    })
  `
  browser=spawn(electron,['-e',host],{cwd:root,env:{ELECTRON_RUN_AS_NODE:'1',PATH:'',TMPDIR:root,
    GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:''},stdio:['ignore','ignore','inherit','ipc']})
  closed=once(browser,'exit')
  const [apps]=await once(browser,'message',{signal:AbortSignal.timeout(5000)})
  probe=await observeMac(apps.map((pid,i)=>[pid,['Browser','service','GPU','Tab','network'][i]]))
  browser.send('start')
  const [lanes]=await once(browser,'message',{signal:AbortSignal.timeout(10000)})
  await delay(200)
  const sample=await probe.stop(lanes)
  const result=analyze(sample)
  assert.equal(result.comparable,true)
  assert.ok(result.nativeMaxMs>0)
  assert.ok(result.valid>=4&&result.peakKiB>0)
  for(const [i,lane] of lanes.entries()) {
    assert.equal(sample.offsets[i][4],lane.write.at-lanes[0].events[0].at)
    assert.equal(sample.offsets[i][5]-sample.offsets[i][0],lane.events.at(-3).at-lane.events[0].at)
  }
})

test('新采集帧保留单调时钟周期序号和读错分类，丢失一帧即使抖动后不足 200 ms 也拒收',()=>{
  const sample=stable()
  sample.frames.forEach((frame,i)=>frame.push({},i))
  sample.frames.splice(2,1)
  sample.frames[2][2]-=2000000
  sample.frames[2][0]-=2
  assert.equal(analyze(sample).comparable,false)
  const lost=stable()
  lost.frames[2][3]=1
  lost.frames[2].push({identity:1},2)
  const result=analyze(lost)
  assert.equal(result.errors,2)
  assert.deepEqual(result.readCauses,{identity:1})
  assert.equal(result.comparable,false)
})

test('离线复算命令每轮逐一对照，六轮均报告覆盖未知，禁止从同一原始帧补出可比样本',()=>{
  const reports=JSON.parse(execFileSync(process.execPath,['scripts/workspace-mac.mjs','--replay']))
  assert.equal(reports.length,6)
  assert.equal(reports.filter(r=>r.comparable).length,0)
  assert.ok(reports.every(r=>!r.withinBudget))
  assert.ok(reports.slice(0,3).every(r=>r.nativeMaxMs===null))
  assert.ok(reports.slice(3).every(r=>r.nativeMaxMs>1000))
  assert.deepEqual(reports.map(r=>r.gaps.length),[6,6,6,6,6,7])
  assert.ok(reports.every(r=>r.rootFrames===0&&r.cadence.invalid.length===0&&r.cadence.skipped===0))
  assert.ok(reports.flatMap(r=>r.gaps).every(g=>g.lanes.length&&g.lanes.every(l=>l===2||l===3)))
  assert.equal(reports.at(-1).zeroRss,1)
})

test('取样器失败、边缘时钟跳变、无共同窗口和不可用根不产生通过结论',()=>{
  assert.equal(analyze({...stable(),failure:true}).comparable,false)
  const sample=stable()
  sample.frames[1][0]+=60
  sample.frames[1][1]+=60
  assert.equal(analyze(sample).comparable,false)
  const missed=stable()
  missed.frames[0][0]-=98
  missed.frames[0][1]-=98
  assert.equal(analyze(missed).comparable,false)
  const bad=stable()
  bad.offsets[0][6]=1
  bad.offsets[0][5]=1
  assert.throws(()=>analyze(bad))
  const root=stable()
  for(const frame of root.frames)frame[4].pop()
  assert.equal(analyze(root).comparable,false)
})

test('同源单调启动耗时在边界上优先保留超线事实，拒收与系统时间冲突的证据',()=>{
  const sample=stable()
  sample.offsets[0][5]=1000
  sample.offsets[0][6]=1200
  const native=[[0,1000.0001],[0,10],[0,10],[0,10]]
  assert.equal(analyze({...sample,native}).withinBudget,false)
  native[0][1]=999.99
  assert.equal(analyze({...sample,native}).withinBudget,true)
  native[0][1]=100
  assert.throws(()=>analyze({...sample,native}))
})

test('首帧缺根只污染相邻间隔，保留后续完整间隔的超限证据和全窗不可比结论',()=>{
  const sample=stable()
  sample.frames[1][4].pop()
  sample.frames[3][4][0].splice(3,2,1400000,1400000)
  const r=analyze(sample)
  assert.deepEqual([r.rootFrames,r.valid,r.comparable,r.peakKiB],[1,1,false,1400107])
})

import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {safeJson} from './win-report.mjs'

const engines=['Antigravity','Antigravity','Codex','Codex']
const essential=['Browser','service','network','GPU','Tab']
const sum=rows=>rows.reduce((total,row)=>total+row[3],0)

// 脱敏后仍需逐路跟踪同一个出生身份。四个根不能由重复编号、别路或孤儿补足。
function rootIds(rows) {
  const roots=rows.filter(row=>row[2]!==null&&row[1]!=='child')
  if(roots.length!==4||new Set(rows.map(row=>row[0])).size!==rows.length)return
  for(const [,role,lane] of rows) {
    if(lane===null) {
      if(role==='child'||engines.includes(role))return
    } else if(lane<0||lane>=4||role!=='child'&&role!==engines[lane])return
  }
  const ids=engines.map((role,i)=>roots.find(row=>row[2]===i&&row[1]===role)?.[0])
  for(const role of ['Browser','service']) {
    const matches=rows.filter(row=>row[1]===role)
    if(matches.length!==1)return
    ids.push(matches[0][0])
  }
  if(ids.every(Number.isSafeInteger))return ids
}

// b14f9ab workspace-metrics-process.pair，CPU 为 100 ns 累计值，RSS 为 KiB。
function continuous(previous,current,cores,delta) {
  if(delta<=0||!essential.every(role=>current.some(row=>row[1]===role)))return false
  const prior=new Map(previous.map(row=>[row[0],row]))
  for(const [id,role,lane,rss,peak,cpu] of current) {
    const last=prior.get(id)
    if(!last||last[1]!==role||last[2]!==lane||!last[3]||!rss||peak<last[4]||cpu<last[5])return false
    if((cpu-last[5])/10000/delta/cores>1)return false
    prior.delete(id)
  }
  return !prior.size
}

function timing(offsets,native) {
  assert.equal(offsets.length,4)
  for(const row of offsets)assert.ok(row.length===7&&row.every((n,i)=>Number.isFinite(n)&&n>=0&&(!i||n>=row[i-1])))
  const start=Math.max(...offsets.map(row=>row[4])),end=Math.min(...offsets.map(row=>row[6]))
  assert.ok(start<end,'没有共同在途窗口')
  const startupMs=offsets.map(row=>row[5]-row[0])
  const maxMs=Math.max(...startupMs)
  if(native!==undefined) {
    assert.ok(Array.isArray(native)&&native.length===4,'四路均须提供原尝试单调计时')
    for(const [i,pair] of native.entries()) {
      assert.ok(Array.isArray(pair)&&pair.length===2,'每路须提供发布与启动两项单调计时')
      const [publish,elapsed]=pair
      assert.ok(Number.isFinite(publish)&&Number.isFinite(elapsed)&&publish>=0&&publish<=elapsed)
      assert.ok(Math.abs(elapsed-startupMs[i])<=1,'原尝试单调时钟与归档不符')
    }
  }
  const nativeMaxMs=native?Math.max(...native.map(row=>row[1])):null
  return {start,end,startupMs,maxMs,nativeMaxMs}
}

// 旧归档保留边缘各一帧。新采集器还保留全程周期序号，严格按原序核对，不能跨缺口拼接。
function coverage(frames,start,end,periodMs,skipped) {
  const edges={before:0,after:0,crossing:0}
  const intervals=[],bad=new Set(),inside=[],readCauses={}
  const indexed=frames.some(frame=>frame.length>5)
  let earliest=-Infinity,latest=Infinity
  for(const [i,frame] of frames.entries()) {
    const [before,after,ns,errors,rows,causes,index]=frame
    assert.ok([before,after].every(Number.isFinite)&&Number.isSafeInteger(ns))
    assert.ok(Number.isSafeInteger(errors)&&errors>=0&&Array.isArray(rows))
    for(const [id,role,lane,rss,peak,cpu] of rows) {
      assert.ok([id,rss,peak,cpu].every(n=>Number.isSafeInteger(n)&&n>=0)&&peak>=rss)
      assert.ok(lane===null||Number.isSafeInteger(lane))
      assert.ok([...essential,...engines,'child','utility','other'].includes(role))
    }
    if(before<start)edges.before++
    if(after>end)edges.after++
    if(before<start&&after>=start||before<=end&&after>end)edges.crossing++
    // 两个时钟的相对原点须落在所有夹时区间内。旧归档的系统时钟只保留整数毫秒。
    earliest=Math.max(earliest,before-ns/1e6)
    latest=Math.min(latest,after-ns/1e6)
    if(indexed&&(!Number.isSafeInteger(index)||i&&index!==frames[i-1][6]+1))bad.add(i)
    if(before>=start&&after<=end) {
      inside.push(frame)
      const reasons=causes??{unknown:errors}
      let total=0
      for(const [name,count] of Object.entries(reasons)) {
        assert.ok(['unknown','identity','parent','read','binding','empty','enumerate','vanished','duplicate'].includes(name))
        assert.ok(Number.isSafeInteger(count)&&count>=0)
        total+=count
        if(count)readCauses[name]=(readCauses[name]??0)+count
      }
      assert.equal(total,errors)
    }
    if(after<before||after-before>=periodMs)bad.add(i)
    if(!i)continue
    const prior=frames[i-1],delta=(ns-prior[2])/1e6
    intervals.push(delta)
    if(before<=prior[1]||[delta,before-prior[0]].some(ms=>ms<periodMs/2||ms>=periodMs*2))bad.add(i)
  }
  const clockGapMs=Math.max(0,earliest-latest)
  const cadence={clockGapMs,minMs:intervals.length?Math.min(...intervals):null,maxMs:intervals.length?Math.max(...intervals):null,
    invalid:[...bad],skipped}
  const complete=skipped===0&&!bad.size&&clockGapMs<=1&&edges.before>0&&edges.after>0
  return {inside,edges,cadence,bad,readCauses,complete}
}

/** 输入沿用 Intel 脱敏归档。只对原始相邻帧计数，读错和成员变化可同时发生。 */
export function analyze({offsets,native,frames,cores,periodMs,skipped,failure=false}) {
  assert.ok(Number.isSafeInteger(cores)&&cores>0&&periodMs===100)
  const {start,end,startupMs,maxMs,nativeMaxMs}=timing(offsets,native)
  const {inside,edges,cadence,bad,readCauses,complete}=coverage(frames,start,end,periodMs,skipped)
  const readFrames=inside.filter(f=>f[3]>0).length
  const zeroRss=inside.reduce((n,frame)=>n+frame[4].filter(row=>row[3]===0).length,0)
  let roots
  const invalidRoots=new Set(inside.filter(frame=>{
    const ids=rootIds(frame[4])
    roots??=ids
    return !ids||ids.some((id,i)=>id!==roots[i])
  }))
  const rawPeakKiB=inside.length?Math.max(...inside.map(f=>sum(f[4]))):null
  const gaps=[]
  let valid=0,errors=0,changes=0,peakAt=null,peakKiB=null
  for(let i=1;i<frames.length;i++) {
    const a=frames[i-1],b=frames[i]
    if(a[0]<start||a[1]>end||b[0]<start||b[1]>end)continue
    const delta=(b[2]-a[2])/1e6
    const old=new Set(a[4].map(row=>row[0])),now=new Set(b[4].map(row=>row[0]))
    const left=a[4].filter(row=>!now.has(row[0])),joined=b[4].filter(row=>!old.has(row[0]))
    const changed=[...left,...joined]
    let reason
    if(a[3]||b[3]) {reason='read';errors++}
    else if(invalidRoots.has(a)||invalidRoots.has(b))reason='root'
    else if(changed.length) {reason='members';changes++}
    else if(bad.has(i))reason='interval'
    else if(!continuous(a[4],b[4],cores,delta))reason='counter'
    if(reason) {
      gaps.push({from:a[0],to:b[1],reason,left:left.length,joined:joined.length,
        lanes:[...new Set(changed.map(row=>row[2]))]})
      continue
    }
    valid++
    const rss=sum(b[4])
    if(rss>peakKiB) {peakKiB=rss;peakAt=b[1]}
  }
  // 旧档可复算系统时钟与进程帧，缺同源单调计时的轮次只保留观察值。
  const comparable=nativeMaxMs!==null&&valid>0&&!failure&&!gaps.length&&complete
  return {window:[start,end],edges,cadence,valid,readFrames,rootFrames:invalidRoots.size,errors,changes,gaps,
    failure,readCauses,zeroRss,rawPeakKiB,peakAt,peakKiB,startupMs,maxMs,nativeMaxMs,comparable,
    withinBudget:comparable&&peakKiB<=1300*1024&&maxMs<=1000&&nativeMaxMs<=1000}
}

/** roots 为采样器看到的服务直接子进程 [匿名号, PID, 出生毫秒]，仅在控制器内关联。 */
export function queueOffsets(lanes,roots) {
  assert.equal(lanes.length,4)
  assert.equal(roots.length,4,'本轮服务直接子进程数不符')
  for(const field of ['job','attempt','trace'])assert.equal(new Set(lanes.map(l=>l[field])).size,4)
  assert.equal(new Set(lanes.map(l=>l.write.pid)).size,4)
  assert.equal(new Set(roots.map(row=>row[0])).size,4)
  return lanes.map(({engine,job,attempt,trace,events,write},i)=>{
    assert.ok(engine===engines[i]&&job&&attempt&&trace)
    const stages=['reserved','spawn','pipe','initialized',...(i<2?[]:['configured']),
      'session','submitted','started','ended','settled']
    assert.deepEqual(events.map(e=>e.stage),stages)
    for(const [j,e] of events.entries()) {
      assert.ok(e.job===job&&e.attempt===attempt&&e.trace===(j===0||j===events.length-1?undefined:trace))
      assert.ok(Number.isFinite(e.at)&&(!j||events[j-1].at<=e.at))
    }
    const at=Object.fromEntries(events.map(e=>[e.stage,e.at]))
    assert.ok(write.job===job&&write.attempt===attempt&&write.trace===trace)
    assert.ok(write.at>=at.submitted&&write.at<=at.started&&Number.isFinite(write.at))
    const root=roots.find(row=>row[1]===write.pid)
    assert.ok(root&&Number.isSafeInteger(write.pid)&&write.pid>0&&root[2]>=at.spawn&&root[2]<=at.pipe,
      '无法把直接根出生时刻绑定到原调用')
    return [at.reserved,at.pipe,at.initialized,at.session,write.at,at.started,at.ended]
  })
}

/** 主控与工作台、采样器为父子关系。采集器按自己的单调时钟采样，管道关闭即退。 */
export async function observeMac(bindings) {
  assert.equal(process.platform,'darwin')
  assert.ok(essential.every(role=>bindings.some(entry=>entry[1]===role)))
  assert.equal(new Set(bindings.map(entry=>entry[0])).size,bindings.length)
  for(const [pid,role] of bindings) {
    assert.ok(Number.isSafeInteger(pid)&&pid>0&&pid<=2147483647&&[...essential,'utility'].includes(role))
  }
  const script=fileURLToPath(new URL('./workspace-mac.py',import.meta.url))
  const child=spawn('/usr/bin/python3',['-I','-S','-B',script],{env:{},stdio:['pipe','pipe','ignore']})
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const closed=once(child,'close').catch(()=>[null])
  child.stdin.on('error',()=>child.kill())
  child.stdin.write(JSON.stringify(bindings)+'\n')
  const timeout=setTimeout(()=>child.kill(),5000)
  try {
    assert.equal((await lines.next()).value,'ready','无法建立本轮进程树基线')
  } catch(error) {
    child.stdin.end()
    await closed
    throw error
  } finally {clearTimeout(timeout)}
  async function stop(lanes) {
    child.stdin.end('stop\n')
    const result=await lines.next()
    assert.equal((await closed)[0],0,'取样失败')
    const {frames,cores,skipped,roots}=JSON.parse(result.value)
    const timings=queueOffsets(lanes,roots)
    const origin=Math.min(...timings.map(row=>row[0]))
    const offsets=timings.map(row=>row.map(n=>n-origin))
    const byRoot=new Map(roots.map(([id,pid])=>[id,lanes.findIndex(lane=>lane.write.pid===pid)]))
    for(const frame of frames) {
      frame[0]-=origin
      frame[1]-=origin
      for(const row of frame[4]) {
        if(row[2]===null)continue
        row[2]=byRoot.get(row[2])
        if(row[1]==='client')row[1]=engines[row[2]]
      }
    }
    const native=lanes.map(lane=>lane.native)
    timing(offsets,native)
    const sample={offsets,native,frames,cores,periodMs:100,skipped}
    safeJson(sample)
    return sample
  }
  async function close() {
    if(!child.stdin.writableEnded)child.stdin.end()
    await closed
  }
  return {stop,close}
}

if(process.argv[1]===fileURLToPath(import.meta.url)) {
  assert.deepEqual(process.argv.slice(2),['--replay'])
  const results=[]
  for(const version of ['3890590','899bd87']) {
    const url=new URL('../docs/evidence/t06-intel-oncue-899bd87/'+version+'.json',import.meta.url)
    const data=JSON.parse(readFileSync(url,'utf8'))
    safeJson(data)
    assert.equal(data.version.slice(0,7),version)
    assert.equal(data.rounds.length,3)
    for(const [index,{expected,...raw}] of data.rounds.entries()) {
      const result=analyze({...raw,cores:data.cores,periodMs:data.periodMs})
      const {window,valid,errors,changes,peakAt,peakKiB,maxMs}=result
      assert.deepEqual({window,valid,errors,changes,peakAt,peakKiB,maxMs},expected)
      results.push({version,round:index+1,...result})
    }
  }
  process.stdout.write(safeJson(results))
}

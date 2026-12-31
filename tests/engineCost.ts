import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate as flush} from 'node:timers/promises'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import type {AgentCommand} from '../shared/agent'

const engines=['Antigravity','Antigravity','Codex','Codex','Antigravity','Codex','Antigravity','Codex'] as const

/** 仅用虚拟整秒推进轮询，按原尝试记录预留。所有目录独立，客户端由受控回执替代。 */
async function replay(t:TestContext,durations:number[],urgent=false) {
  const parent=realpathSync.native(tmpdir())
  const dir=mkdtempSync(join(process.platform==='darwin'&&parent.startsWith('/private/')?process.cwd():parent,'oncue-c08-'))
  const records=new Records(dir)
  records.personalDefault='Codex'
  const {scopeId,botId}=records.identity()
  const projects=records.projects=new LocalProjects(records.db,dir)
  const paths=engines.map((_,i)=>join(dir,'demo'+i))
  const ids=paths.map(path=>{
    mkdirSync(path)
    return projects.add(scopeId,botId,path)
  })
  let time=0
  const starts:number[]=[]
  const order:number[]=[]
  const pending=new Map<number,()=>void>()
  const reserved:{job:string;attempt:string}[]=[]
  const manager=records.agents=new AgentManager(records,engine=>({engine,file:'',env:{},version:'1.0',current:()=>true}),async run=>{
    const i=paths.indexOf(run.cwd)
    assert.equal(run.client.engine,engines[i])
    assert.equal(starts[i],undefined)
    starts[i]=time
    order.push(i)
    await new Promise<void>(resolve=>{
      pending.set(i,resolve)
      run.signal.addEventListener('abort',()=>resolve(),{once:true})
    })
    run.text('已核对')
  })
  manager.onTiming=event=>{
    if(event.stage==='reserved')reserved.push({job:event.job,attempt:event.attempt})
  }
  const channel=new Channel(records)
  const binding={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  const view=()=>({...binding,revision:records.locate().revision,requestId:randomUUID()})
  function send(command:AgentCommand) {
    const result=channel.handle({...view(),op:'agent',command})
    assert.ok(result.agent&&!result.agent.error,result.agent?.error??result.error)
    return result.agent
  }
  try {
    assert.ok(channel.handle({...view(),op:'view.subscribe'}).snapshot)
    const list=()=>send({kind:'list'}).view!
    const jobs=ids.map((project,i)=>{
      if(i===4) {
        const four=list()
        assert.equal(four.running,4)
        assert.equal(four.held,0)
      }
      const engine=engines[i]
      const saved=channel.handle({...view(),op:'draft.save',body:'用 '+engine+' 分析示例通知',engine})
      assert.equal(saved.error,undefined)
      const result=send({kind:'start',role:'auto',project,engine:'',permission:'read',fresh:true,worktree:false,review:false,test:false})
      assert.ok(result.accepted&&result.target)
      return result.target
    })
    await flush()
    const snapshot=list()
    assert.deepEqual(snapshot.jobs.map(row=>row.state),engines.map((_,i)=>i<5?'running':'queued'))
    assert.equal(snapshot.running,5)
    assert.deepEqual(reserved.map(row=>row.job),jobs.slice(0,5))
    if(urgent)assert.ok(send({kind:'control',action:'raise',job:jobs[7]}).accepted)
    const limit=durations.reduce((sum,n)=>sum+n,0)
    for(time=1;time<=limit;time++) {
      for(const [i,finish] of pending)if(starts[i]+durations[i]===time) {
        pending.delete(i)
        finish()
      }
      await flush()
      t.mock.timers.tick(1000)
      await flush()
      assert.equal(manager.running,pending.size)
      assert.ok(pending.size<=5)
      if(!pending.size&&order.length===jobs.length)break
    }
    const final=list()
    assert.deepEqual(final.jobs.map(job=>job.state),engines.map(()=>'ended'))
    assert.deepEqual(final.jobs.map(job=>job.engine),engines)
    assert.deepEqual(order,urgent?[0,1,2,3,4,7,5,6]:[0,1,2,3,4,5,6,7])
    assert.deepEqual(reserved,order.map(i=>({job:jobs[i],attempt:final.jobs[i].attempt})))
    return starts
  } finally {
    channel.close()
    await manager.close()
    records.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
}

/** 档案的同一完整间隔峰值帧，按每路进程树合计。版本与分组见 T06 实窗归档。 */
function samples(version:string) {
  type ProcessRow=[member:number,role:string,lane:number|null,rssKiB:number,maxKiB:number,cpu:number]
  type Frame=[before:number,after:number,clock:number,errors:number,rows:ProcessRow[]]
  type Round={offsets:number[][];expected:{peakAt:number;peakKiB:number};frames:Frame[]}
  const path=join('docs','evidence','t06-intel-oncue-899bd87',version+'.json')
  const data=JSON.parse(readFileSync(path,'utf8')) as {version:string;rounds:Round[]}
  assert.equal(data.version.slice(0,7),version)
  assert.equal(data.rounds.length,3)
  return data.rounds.map(({offsets,frames,expected})=>{
    const peak=frames.find(frame=>frame[1]===expected.peakAt)
    assert.ok(peak)
    assert.equal(peak[3],0)
    const rows=peak[4]
    assert.equal(rows.reduce((sum,row)=>sum+row[3],0),expected.peakKiB)
    const costs=offsets.map((_,lane)=>{
      const members=rows.filter(row=>row[2]===lane)
      assert.deepEqual(members.filter(row=>row[1]!=='child').map(row=>row[1]),[engines[lane]])
      return members.reduce((sum,row)=>sum+row[3],0)
    })
    assert.equal(costs.length,4)
    assert.ok(costs.every(cost=>cost>0))
    // 两种引擎各两路，保留整数组和比较临界值，展示时再除以 Codex 组和。
    const heavy=costs[0]+costs[1]
    const unit=costs[2]+costs[3]
    const [a,b,c,d]=offsets.map(lane=>Math.ceil((lane[6]-lane[0])/1000))
    assert.ok([a,b,c,d].every(value=>value>0))
    const weights=engines.map(engine=>engine==='Antigravity'?heavy:unit)
    return {durations:[a,b,c,d,a,c,b,d],weights,heavy,unit}
  })
}

/** 同批到达、无目录冲突的离线对照。只用正式入口实测顺序，逐项等到有空位。 */
function estimate(durations:number[],weights:number[],limit=Infinity) {
  const starts:number[]=[]
  for(const weight of weights) {
    let time=starts.at(-1)??0
    const earlier=starts.map((start,i)=>({end:start+durations[i],weight:weights[i]}))
    for(;;) {
      const active=earlier.filter(job=>job.end>time)
      const cost=active.reduce((sum,job)=>sum+job.weight,weight)
      if(active.length<4||active.length===4&&cost<=limit)break
      time=Math.min(...active.map(job=>job.end))
    }
    starts.push(time)
  }
  return starts
}

/** 权重峰值只会发生在新任务开始时。这里计算相对负载，不估算实际内存。 */
function metrics(starts:number[],durations:number[],weights:number[],unit=1) {
  const ends=starts.map((start,i)=>start+durations[i])
  const loads=starts.map(time=>starts.reduce((total,start,i)=>
    start<=time&&time<ends[i]?total+weights[i]:total,0))
  return {wait:starts.reduce((sum,time)=>sum+time,0),longest:Math.max(...starts),
    finish:Math.max(...ends),peak:Number((Math.max(...loads)/unit).toFixed(2))}
}

test('C08 成本对照允许四路高成本并行，第五路超额时等待，后项不能超车',()=>{
  const durations=[8,9,9,9,2,1]
  const weights=[3,3,3,3,1,1]
  assert.deepEqual(estimate(durations,weights,12),[0,0,0,0,8,8])
  // 第六项单独可放入，仍须等候第五项。
  assert.deepEqual(estimate(durations,[3,3,3,1,3,1],12),[0,0,0,0,8,8])
  assert.deepEqual(estimate(durations,[1,1,1,1,1,1],12),[0,0,0,0,0,2])
})

test('C08 同时在途的权重才相加，终态时刻释放，排队时间从批次到达计',()=>{
  assert.deepEqual(metrics([0,0,2],[2,5,3],[3,1,2]),{wait:2,longest:2,finish:5,peak:4})
})

test('C08 正式队列保留点名、加急与同级顺序，合成队列逐项对齐预留',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  await replay(t,[10,10,3,4,10,3,10,4],true)
  for(const version of ['3890590','899bd87'])for(const [round,sample] of samples(version).entries()) {
    const {durations,weights,heavy,unit}=sample
    const starts=await replay(t,durations)
    assert.deepEqual(estimate(durations,weights),starts)
    assert.deepEqual(estimate(durations,weights,4*heavy+unit),starts)
    const regular=metrics(starts,durations,weights,unit)
    // 取能容纳任意四路的最小成本上限，只在离线推演中限制第五路。
    const candidate=estimate(durations,weights,4*Math.max(...weights))
    assert.deepEqual(candidate.slice(0,4),[0,0,0,0])
    const weighted=metrics(candidate,durations,weights,unit)
    assert.ok(weighted.peak<regular.peak)
    assert.ok(weighted.wait>regular.wait)
    assert.ok(weighted.finish>regular.finish)
    t.diagnostic(JSON.stringify({version,round:round+1,seconds:durations.slice(0,4),ratio:heavy/unit,regular,weighted}))
  }
})

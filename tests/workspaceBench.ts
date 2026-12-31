import assert from 'node:assert/strict'
import cp,{type ChildProcess,type SpawnOptions} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {cpus} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import {frameCount,interval,order,review,type Frame,type Reading,type Timing} from './workspaceMetrics'
import type {Engine} from './providerPeer'

const now=()=>performance.now()
const spawn=cp.spawn
const cores=cpus().length
const macTree=process.argv[2]==='--mac-tree'

/** 仅接受已登记的独立合成项目，原通道的 cwd、参数、进程句柄和关停逻辑均由适配器持有。 */
function connect(options:SpawnOptions,args:string[]) {
  // Windows 客户端环境会滤掉 Electron 开关，仅在启动本测试替身时设置 Node 模式。
  const child=spawn(process.execPath,[join(__dirname,'workspacePeer.cjs'),...args],{
    ...options,env:{...options.env,ELECTRON_RUN_AS_NODE:'1'},stdio:['pipe','pipe','ignore','ipc']})
  const probe={child,spawned:NaN,ready:NaN,closed:false,written:NaN}
  if(macTree) {
    // 只在四路进程树夹具中记录本管道的实际写返回，submitted 标记发生在写入前。
    assert.ok(child.stdin)
    const write=child.stdin.write.bind(child.stdin)
    child.stdin.write=(chunk:string)=>{
      const ok=write(chunk)
      const at=now(),{method}=JSON.parse(chunk)
      if(method==='turn/start'||method==='session/prompt') {
        assert.ok(Number.isNaN(probe.written))
        probe.written=at
      }
      return ok
    }
  }
  child.once('spawn',()=>{probe.spawned=now()})
  child.once('message',message=>{
    assert.equal(message,'ready')
    probe.ready=now()
    child.send('initialize')
  })
  child.once('close',()=>{probe.closed=true})
  return probe
}

type Request={job:string;project:string;engine:Engine;requested:number;events:Timing[];probe?:ReturnType<typeof connect>}

async function reading(child:ChildProcess,attempt:string,index:number):Promise<Reading> {
  const reply=once(child,'message',{signal:AbortSignal.timeout(2000)})
  child.send(index)
  const [row]=await reply
  assert.equal(row.index,index)
  assert.equal(row.pid,child.pid)
  return {pid:row.pid,attempt,cpu:row.cpu,rss:row.rss}
}

async function capture(requests:Request[]) {
  const frames:Frame[]=[]
  for(let index=0;index<frameCount(requests.length);index++) {
    if(index)await wait(interval)
    const before=now(),{user,system}=process.cpuUsage()
    const host={attempt:'host',pid:process.pid,cpu:user+system,rss:process.memoryUsage.rss()}
    const children=await Promise.all(requests.map(r=>reading(r.probe!.child,r.events[0].attempt,index)))
    frames.push({index,before,after:now(),rows:[host,...children]})
  }
  return frames
}

async function until(done:()=>boolean) {
  const limit=now()+10000
  while(!done()) {
    assert.ok(now()<limit,'等待队列超时')
    await wait(5)
  }
}

async function batch(count:number) {
  const dir=mkdtempSync(join(__dirname,'batch-'))
  const records=new Records(dir)
  const {scopeId,botId}=records.identity()
  const projects=records.projects=new LocalProjects(records.db,dir)
  const fixture=join(dir,'offline-peer.exe')
  const manager=records.agents=new AgentManager(records,engine=>({engine,file:fixture,version:'1.0',
    env:{PATH:'',TMPDIR:dir,TMP:dir,TEMP:dir},current:()=>true}))
  const channel=new Channel(records)
  const binding={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  const view=()=>({...binding,revision:records.locate().revision,requestId:randomUUID()})
  const paths=new Map<string,Request>()
  const requests:Request[]=[]
  const events:Timing[]=[]
  const published=new Map<string,number>()
  manager.onTiming=event=>{
    if(macTree&&event.stage==='reserved')published.set(event.job,now())
    events.push(event)
  }
  cp.spawn=((file:string,args:string[],options:SpawnOptions)=>{
    assert.equal(file,fixture)
    const request=paths.get(String(options.cwd))
    assert.ok(request&&!request.probe)
    assert.equal(args[0],request.engine==='Codex'?'app-server':'acp')
    request.probe=connect(options,args)
    return request.probe.child
  }) as typeof cp.spawn
  syncBuiltinESMExports()
  try {
    assert.equal(channel.handle({...view(),op:'view.subscribe'}).error,undefined)
    for(let i=0;i<count;i++) {
      const path=join(dir,'project'+i)
      mkdirSync(path)
      const project=projects.add(scopeId,botId,path)
      const engine=count===4&&i<2?'Antigravity':'Codex'
      const request:Request={job:randomUUID(),project,engine,requested:NaN,events:[]}
      paths.set(path,request)
      requests.push(request)
    }
    await wait(1000)
    for(const request of requests) {
      const {job,engine,project}=request
      records.personalDefault=engine
      assert.equal(channel.handle({...view(),op:'draft.save',body:'检查入口',engine}).error,undefined)
      const input={...view(),requestId:job,op:'agent',command:{kind:'start',project,role:'auto',engine:'',permission:'read',
        fresh:true,worktree:false,review:false,test:false}}
      request.requested=now()
      const reply=channel.handle(input)
      assert.ok(reply.agent?.accepted,reply.agent?.error??reply.error)
      assert.equal(reply.agent.target,job)
      // 与顺序确认对照一致，每路取得启动凭据再发下一项，所有原回合在共同窗口后才结束。
      await until(()=>events.some(e=>e.job===job&&e.stage==='started')||!!request.probe?.closed)
      assert.ok(request.probe&&!request.probe.closed)
      request.events=events.filter(e=>e.job===job)
      assert.equal(request.events.at(-1)?.stage,'started')
      const active=records.db.prepare(`SELECT json_extract(j.body,'$.attempt') attempt FROM local_projects.jobs j
        JOIN local_projects.agent_runs r ON r.seq=j.seq AND r.scope=j.scope AND r.project=j.project
          AND r.task=json_extract(j.body,'$.taskId') AND r.state='running'
        WHERE j.scope=? AND j.id=? AND j.project=? AND j.running=1`).get(scopeId,job,project)
      assert.ok(active?.attempt&&active.attempt===request.events[0].attempt)
    }
    assert.deepEqual(manager.executionCounts,{running:count,unknown:0})
    const frames=await capture(requests)
    for(const request of requests)request.probe!.child.send('end')
    await until(()=>manager.running===0)
    const lanes=requests.map(({job,project,engine,requested,probe})=>{
      assert.ok(probe?.closed&&probe.child.pid)
      const rows=records.db.prepare(`SELECT json_extract(j.body,'$.attempt') attempt,t.id trace
        FROM local_projects.jobs j JOIN local_projects.agent_runs r ON r.seq=j.seq AND r.scope=j.scope
          AND r.project=j.project AND r.task=json_extract(j.body,'$.taskId') AND r.state='ended'
        JOIN local_projects.agent_traces t ON t.job=j.id AND t.id=json_extract(t.body,'$.id')
          AND json_extract(t.body,'$.attempt')=json_extract(j.body,'$.attempt') AND json_extract(t.body,'$.engine')=?
          AND json_extract(t.body,'$.finished') IS NOT NULL AND json_extract(t.body,'$.failed') IS NULL
        WHERE j.scope=? AND j.project=? AND j.id=? AND j.running=0 AND json_extract(j.body,'$.state')='ended'`)
        .all(engine,scopeId,project,job)
      assert.equal(rows.length,1)
      const {attempt,trace}=rows[0]
      assert.ok(typeof attempt==='string'&&typeof trace==='string')
      return {job,engine,requested,attempt,trace,pid:probe.child.pid,spawned:probe.spawned,ready:probe.ready,
        written:probe.written,published:published.get(job),
        events:events.filter(e=>e.job===job)}
    })
    assert.equal(events.length,lanes.reduce((n,lane)=>n+lane.events.length,0))
    for(const table of ['jobs','agent_runs','agent_traces'])
      assert.equal(records.db.prepare('SELECT COUNT(*) n FROM local_projects.'+table).get()?.n,count)
    return {count,host:process.pid,cores,frames,lanes}
  } finally {
    channel.close()
    await manager.close()
    cp.spawn=spawn
    syncBuiltinESMExports()
    records.db.close()
  }
}

async function run() {
  if(macTree) {
    assert.ok(process.send&&process.platform==='darwin')
    await once(process,'message')
    const {lanes}=await batch(4)
    const epoch=(ms:number)=>performance.timeOrigin+ms
    process.send(lanes.map(({job,engine,attempt,trace,pid,events,written,published})=>{
      const started=events.find(event=>event.stage==='started')
      assert.ok(started&&published!==undefined)
      return {job,engine,attempt,trace,native:[published-events[0].at,started.at-events[0].at],
        events:events.map(event=>({...event,at:epoch(event.at)})),write:{job,attempt,trace,pid,at:epoch(written)}}
    }))
    return
  }
  const batches=[]
  for(const count of order)batches.push(await batch(count))
  const timing={reservedAt:'同一尝试写入 running=1，提交成功后发布',Codex:'turn/start 应答',Antigravity:'agent_message_chunk'}
  const scope='离线合成宿主和直连协议替身，仅采样宿主及各路直接子进程，未覆盖完整应用与客户端进程树'
  console.log(JSON.stringify({scope,timing,...review(batches)}))
}
void run()

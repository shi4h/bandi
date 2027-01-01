import assert from 'node:assert/strict'
import cp,{type SpawnOptions} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import path,{join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {MacCli} from '../desktop/providers/macCli'
import {ProviderInstances} from '../desktop/providers/registry'
import {Records} from '../desktop/records'
import type {AgentCommand} from '../shared/agent'
import type {Timing} from './workspaceMetrics'

function segments(times:number[]) {
  assert.equal(times.length,7)
  assert.ok(times.every((at,i)=>Number.isFinite(at)&&(!i||at>=times[i-1])))
  const [reserved,pipe,init,session,submitted,started,ended]=times
  return {pipe:pipe-reserved,initialize:init-pipe,session:session-init,submit:submitted-session,
    first:started-submitted,startup:started-reserved,finish:ended-started}
}

// 固定匿名证据取写入返回。合成诊断的 submitted 在写入前，两者只共用预留到首个有效事件的口径。
test('C06 六轮实窗即使消除全部投递前等待也超过启动预算',t=>{
  const samples=[]
  for(const version of ['3890590','899bd87']) {
    const path=join('docs/evidence/t06-intel-oncue-899bd87',version+'.json')
    const {rounds}=JSON.parse(readFileSync(path,'utf8'))
    assert.equal(rounds.length,3)
    for(const {offsets,native} of rounds) {
      for(const lane of [0,1]) {
        const row=offsets[lane]
        const sample=segments(row)
        if(version==='899bd87')assert.ok(Math.abs(sample.startup-native[lane][1])<1)
        samples.push(sample)
      }
    }
  }
  assert.equal(samples.length,12)
  assert.ok(samples.every(s=>s.first>1000))
  assert.equal(Math.max(...samples.map(s=>s.startup)),14218)
  const range=(values:number[])=>[Math.min(...values),Math.max(...values)]
  t.diagnostic(JSON.stringify({throughInit:range(samples.map(s=>s.pipe+s.initialize)),
    session:range(samples.map(s=>s.session)),submit:range(samples.map(s=>s.submit)),
    first:range(samples.map(s=>s.first)),startup:range(samples.map(s=>s.startup))}))
})

test('C07 双项目冷启和原任务续接均独占进程，按同一次尝试计时',async t=>{
  const w=workbench(t)
  const cold=w.projects.map(project=>w.start(project))
  await w.complete(cold,'session/new')
  const continued=w.projects.map((project,i)=>w.start(project,cold[i]))
  await w.complete(continued,'session/load')
  const [a,b,c,d]=w.ports
  assert.notEqual(a.session,b.session)
  assert.equal(c.session,a.session)
  assert.equal(d.session,b.session)
  assert.equal(new Set(w.ports.map(p=>p.child.pid)).size,4)
})

const spawn=cp.spawn
type Waits={session:number;first:number}
type Mode='normal'|'replace'|'drop'|'upgrade'|'rejectLoad'|'silent'|'instantLoad'|'settings'
function connect(options:SpawnOptions,args:string[],beforeSession:()=>void) {
  const child=spawn(process.execPath,[join(process.cwd(),'tests/agyPeer.cjs'),...args],{
    ...options,stdio:['pipe','pipe','ignore','ipc']})
  const port={child,methods:[] as string[],session:'',text:'',closed:false,waits:undefined as Waits|undefined}
  child.on('message',message=>{
    const {method,sessionId,text,waits}=message as {method:string;sessionId?:string;text?:string;waits?:Waits}
    port.methods.push(method)
    if(waits)port.waits=waits
    if(sessionId) {
      port.session=sessionId
      beforeSession()
      child.send('opened')
    }
    if(text)port.text=text
  })
  child.once('close',()=>{port.closed=true})
  return port
}

// 沿用 workspaceBench 的子进程边界和 providerLifecycle 的持久库、订阅、公开队列入口。
function workbench(t:TestContext,waits:Waits={session:60,first:80},mode:Mode='normal') {
  const dir=mkdtempSync(join(process.cwd(),'agy-offline-'))
  const paths=['north','south'].map(name=>join(dir,name))
  for(const path of paths)mkdirSync(path)
  const settings=mode==='settings'
  const bin=join(dir,'.local/bin')
  const file=settings?join(bin,process.platform==='win32'?'agy.exe':'agy'):join(dir,'offline.exe')
  if(settings) {
    // 探测只接触合成 HOME 的三个空文件，版本应答在进程边界返回。
    mkdirSync(bin,{recursive:true})
    // 普通测试包沿用 Mac 设置入口，Windows 的进程校验要求 exe。仅映射本次合成目录下的 agy。
    const originalJoin=path.join
    const alias=join(bin,'agy')
    const mapping=alias===file?undefined:t.mock.method(path,'join',(...parts:string[])=>{
      const name=originalJoin(...parts)
      return name===alias?file:name
    })
    for(const program of [file,join(bin,'codex'),join(bin,'gemini')])writeFileSync(program,'',{mode:0o700})
    const versions=t.mock.method(cp,'spawnSync',(program:string,args:string[])=>{
      assert.equal(path.dirname(program),bin)
      assert.deepEqual(args,['--version'])
      return {status:0,stdout:'1.0.0'}
    })
    Object.assign(globalThis,{__RELAY_AVAILABLE__:false})
    t.after(()=>{
      versions.mock.restore()
      mapping?.mock.restore()
      syncBuiltinESMExports()
      Reflect.deleteProperty(globalThis,'__RELAY_AVAILABLE__')
    })
  }
  const ports:ReturnType<typeof connect>[]=[]
  const events:Timing[]=[]
  let current=true
  const probe=t.mock.method(cp,'spawn',(program:string,args:string[],options:SpawnOptions)=>{
    assert.equal(program,file)
    assert.ok(paths.includes(String(options.cwd)))
    assert.deepEqual(args,['acp','--stdio','--disable-telemetry','--include-default-customizations=false','--sandbox','--process-per-session'])
    // 沿用 workspaceBench，只给已核对的替身注入 Node 模式和脚本参数。Windows 会过滤客户端环境。
    const env=fixtureEnv(host.version)
    const port=connect({...options,env},args,()=>{if(mode==='replace')current=false})
    ports.push(port)
    return port.child
  })
  syncBuiltinESMExports()
  const engine='Antigravity'
  const projects:string[]=[]
  function fixtureEnv(version:string) {
    return {HOME:dir,PATH:'',TMPDIR:dir,ELECTRON_RUN_AS_NODE:'1',
      AGY_FIXTURE_WAITS:JSON.stringify(waits),AGY_FIXTURE_MODE:mode,AGY_FIXTURE_VERSION:version}
  }
  function open(version='1.0') {
    const profile=settings?join(dir,'Library','Application Support','fixture'):dir
    mkdirSync(profile,{recursive:true})
    const records=new Records(profile)
    records.personalDefault=engine
    const {scopeId,botId}=records.identity()
    const tools=settings?new MacCli(records,new ProviderInstances(),undefined,profile):undefined
    const local=records.projects??=new LocalProjects(records.db,profile)
    if(!projects.length)projects.push(...paths.map(path=>local.add(scopeId,botId,path)))
    const env={HOME:dir,PATH:'',TMPDIR:dir}
    let selection:{instanceId:string;generation:string}|undefined
    function select(instanceId?:string) {
      selection=instanceId?{instanceId,generation:randomUUID()}:undefined
    }
    select('cli-Antigravity')
    const capacity=new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192}))
    const manager=records.agents??=new AgentManager(records,name=>name===engine?{engine,file,version,env,selection,current:()=>current}:undefined,
      undefined,capacity)
    manager.onTiming=event=>events.push(event)
    const channel=new Channel(records)
    const binding={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
    const view=()=>({...binding,revision:records.locate().revision,requestId:randomUUID()})
    assert.equal(channel.handle({...view(),op:'view.subscribe'}).error,undefined)
    async function close() {
      channel.close()
      await manager.close()
      records.db.close()
    }
    return {view,channel,close,select,tools,version:settings?'1.0.0':version}
  }
  let host=open()
  async function reopen(version?:string) {
    await host.close()
    host=open(version)
  }
  t.after(async()=>{
    await host.close()
    probe.mock.restore()
    syncBuiltinESMExports()
    rmSync(dir,{recursive:true})
    assert.ok(ports.every(port=>port.closed))
  })
  function send(command:AgentCommand) {
    const reply=host.channel.handle({...host.view(),op:'agent',command})
    assert.ok(reply.agent,reply.error)
    return reply.agent
  }
  function start(project:string,taskId?:string) {
    const body='整理通知 '+project
    assert.equal(host.channel.handle({...host.view(),op:'draft.save',body,engine}).error,undefined)
    const reply=send({kind:'start',project,taskId,role:'analysis',engine:'',permission:'read',fresh:!taskId,
      worktree:false,review:false,test:false})
    assert.ok(reply.accepted&&reply.target,reply.error)
    return reply.target
  }
  const list=()=>send({kind:'list'}).view!
  const stages=(job:string)=>events.filter(e=>e.job===job)
  async function complete(jobs:string[],method:'session/new'|'session/load',expected=waits) {
    await t.waitFor(()=>assert.ok(jobs.every(job=>stages(job).at(-1)?.stage==='started')),{timeout:4000})
    assert.equal(list().running,jobs.length)
    const batch=ports.slice(-jobs.length)
    await t.waitFor(()=>assert.ok(batch.every(port=>port.text)))
    for(const [i,port] of batch.entries()) {
      assert.deepEqual(port.waits,expected)
      assert.deepEqual(port.methods,['initialize',method,'session/prompt'])
      assert.ok(port.text.includes(projects[i])&&!port.text.includes(projects[1-i]))
      port.child.send('finish')
    }
    await t.waitFor(()=>assert.equal(list().running,0))
    for(const job of jobs) {
      assert.equal(list().jobs.find(row=>row.id===job)?.state,'ended')
      const [trace]=send({kind:'trace',job}).traces!
      const lane=stages(job)
      assert.deepEqual(lane.map(e=>e.stage),['reserved','spawn','pipe','initialized','session','submitted','started','ended','settled'])
      assert.ok(trace.attempt&&lane.every(e=>e.attempt===trace.attempt))
      assert.ok(lane.slice(1,-1).every(e=>e.trace===trace.id))
      const sample=segments(lane.filter(e=>e.stage!=='spawn'&&e.stage!=='settled').map(e=>e.at))
      assert.ok(sample.session>=expected.session-5&&sample.first>=expected.first-5)
      t.diagnostic(method+' '+JSON.stringify({injected:expected,...sample},(_,v)=>typeof v==='number'?Math.round(v):v))
    }
    assert.ok(batch.every(port=>port.closed))
  }
  return {projects,ports,start,complete,list,send,stages,reopen,select:(id?:string)=>host.select(id),get tools(){return host.tools!}}
}

test('C07 同目录新任务不续接，零注入等待保留本地进程开销',async t=>{
  const w=workbench(t,{session:0,first:0})
  await w.complete(w.projects.map(project=>w.start(project)),'session/new')
  await w.complete(w.projects.map(project=>w.start(project)),'session/new')
  assert.equal(new Set(w.ports.map(p=>p.session)).size,4)
})

test('C07 会话应答前替换客户端身份，应答后不得发题',async t=>{
  const w=workbench(t,{session:0,first:0},'replace')
  const job=w.start(w.projects[0])
  await t.waitFor(()=>assert.ok(w.stages(job).some(e=>e.stage==='session')))
  await t.waitFor(()=>assert.ok(w.ports[0].closed||w.ports[0].text))
  assert.deepEqual(w.ports[0].methods,['initialize','session/new'])
  assert.equal(w.stages(job).some(e=>e.stage==='submitted'),false)
  assert.equal(w.list().jobs[0].state,'failed')
  assert.equal(w.list().held,0)
})

test('C07 断管后重开仍占用原尝试，重试不再发题',async t=>{
  const w=workbench(t,{session:0,first:0},'drop')
  const job=w.start(w.projects[0])
  await t.waitFor(()=>assert.ok(w.ports[0]?.closed||w.stages(job).some(e=>e.stage==='started')))
  assert.ok(w.ports[0].closed)
  await t.waitFor(()=>assert.equal(w.list().held,1))
  const attempt=w.list().jobs[0].attempt
  assert.ok(attempt)
  await w.reopen()
  const view=w.list()
  assert.equal(view.held,1)
  assert.equal(view.jobs[0].attempt,attempt)
  assert.equal(view.jobs[0].state,'interrupted')
  const [trace]=w.send({kind:'trace',job}).traces!
  assert.equal(trace.closeReason,'pipe')
  assert.ok(trace.closedAt&&!trace.finished)
  assert.ok(w.send({kind:'control',job,action:'retry'}).error)
  assert.equal(w.ports.length,1)
  assert.deepEqual(w.ports[0].methods,['initialize','session/new','session/prompt'])
})

test('C07 关停只取消在途会话，回收子进程，排队项无提前预留或投递',async t=>{
  const w=workbench(t,{session:0,first:0})
  const [project]=w.projects
  const job=w.start(project)
  await t.waitFor(()=>assert.equal(w.stages(job).at(-1)?.stage,'started'))
  const queued=w.start(project)
  assert.equal(w.list().jobs.find(row=>row.id===queued)?.state,'queued')
  assert.deepEqual(w.stages(queued),[])
  await w.reopen()
  assert.equal(w.ports.length,1)
  assert.equal(w.ports[0].closed,true)
  assert.deepEqual(w.ports[0].methods,['initialize','session/new','session/prompt','session/cancel'])
  assert.deepEqual(w.stages(queued),[])
  assert.equal(w.list().held,0)
})

for(const mode of ['upgrade','normal'] as const)test('C07 同任务重开换版只建新会话，旧号不出站 · '+mode,async t=>{
  const w=workbench(t,{session:0,first:0},mode)
  const [project]=w.projects
  const original=w.start(project)
  await w.complete([original],'session/new')
  await w.reopen('2.0')
  const job=w.start(project,original)
  await w.complete([job],'session/new')
  assert.notEqual(w.ports[1].session,w.ports[0].session)
  assert.ok(!w.ports[1].text.includes(w.ports[0].session))
})

test('C07 原绑定加载被拒后不补发',async t=>{
  const w=workbench(t,{session:0,first:0},'rejectLoad')
  const [project]=w.projects
  const original=w.start(project)
  await w.complete([original],'session/new')
  const job=w.start(project,original)
  await t.waitFor(()=>assert.ok(w.ports[1]?.closed||w.ports[1]?.text))
  assert.deepEqual(w.ports[1].methods,['initialize','session/load'])
  assert.equal(w.ports[1].session,w.ports[0].session)
  assert.equal(w.list().jobs.find(row=>row.id===job)?.state,'failed')
  assert.equal(w.ports.length,2)
})

test('C07 关停无取消应答，原管道仍回收，重开保留待核实',async t=>{
  const w=workbench(t,{session:0,first:0},'silent')
  const job=w.start(w.projects[0])
  await t.waitFor(()=>assert.equal(w.stages(job).at(-1)?.stage,'started'))
  await w.reopen()
  assert.equal(w.ports[0].closed,true)
  assert.equal(w.ports[0].methods.at(-1),'session/cancel')
  assert.equal(w.list().held,1)
  assert.equal(w.send({kind:'trace',job}).traces![0].closeReason,'stop')
  assert.equal(w.ports.length,1)
})

test('C07 乐观对照仅免去续接的会话等待，仍须等待本题首个事件',async t=>{
  const w=workbench(t,{session:60,first:80},'instantLoad')
  const [project]=w.projects
  const original=w.start(project)
  await w.complete([original],'session/new')
  await w.complete([w.start(project,original)],'session/load',{session:0,first:80})
})

for(const change of ['同版重开','更换实例','重新选择','缺少选择凭据'] as const)
  test('C07 同任务 '+change+' 后新建会话，旧号不出站',async t=>{
    const w=workbench(t,{session:0,first:0})
    const [project]=w.projects
    const job=w.start(project)
    await w.complete([job],'session/new')
    if(change==='同版重开')await w.reopen()
    if(change==='更换实例')w.select('other')
    if(change==='重新选择')w.select('cli-Antigravity')
    if(change==='缺少选择凭据')w.select(undefined)
    await w.complete([w.start(project,job)],'session/new')
    assert.notEqual(w.ports[1].session,w.ports[0].session)
    if(change==='缺少选择凭据')await w.complete([w.start(project,job)],'session/new')
    else {
      await w.complete([w.start(project,job)],'session/load')
      assert.equal(w.ports[2].session,w.ports[1].session)
    }
  })

test('C07 工作台引擎设置只读列表保留绑定，重选与重扫各自撤销原会话',async t=>{
  const w=workbench(t,{session:0,first:0},'settings')
  const [project]=w.projects
  assert.equal((await w.tools.settings('Antigravity')).choice,'Antigravity')
  const job=w.start(project)
  await w.complete([job],'session/new')
  await w.tools.settings('list')
  await w.complete([w.start(project,job)],'session/load')
  assert.equal(w.ports[1].session,w.ports[0].session)
  for(const choice of ['Antigravity','scan'] as const) {
    assert.equal((await w.tools.settings(choice)).busy,false)
    await w.complete([w.start(project,job)],'session/new')
    assert.notEqual(w.ports.at(-1)!.session,w.ports.at(-2)!.session)
  }
})

test('C07 同任务项目路由切换再切回也须新建会话',async t=>{
  const w=workbench(t,{session:0,first:0})
  const [project]=w.projects
  const job=w.start(project)
  await w.complete([job],'session/new')
  const policy=w.send({kind:'list',project}).view!.policy!
  const roles={lead:{engine:'Antigravity' as const,model:'other'}}
  assert.ok(w.send({kind:'save',project,policy:{...policy,roles}}).accepted)
  assert.ok(w.send({kind:'save',project,policy}).accepted)
  await w.complete([w.start(project,job)],'session/new')
  assert.notEqual(w.ports[1].session,w.ports[0].session)
  await w.complete([w.start(project,job)],'session/load')
  assert.equal(w.ports[2].session,w.ports[1].session)
})

test('C07 同任务握手期间重选项目路由，旧号不出站',async t=>{
  const w=workbench(t,{session:0,first:0})
  const [project]=w.projects
  const job=w.start(project)
  await w.complete([job],'session/new')
  const policy=w.send({kind:'list',project}).view!.policy!
  const next=w.start(project,job)
  assert.equal(w.stages(next).at(-1)?.stage,'pipe')
  const roles={lead:{engine:'Antigravity' as const,model:'other'}}
  assert.ok(w.send({kind:'save',project,policy:{...policy,roles}}).accepted)
  await t.waitFor(()=>assert.ok(w.ports[1]?.closed||w.ports[1]?.text))
  assert.deepEqual(w.ports[1].methods,['initialize'])
  assert.equal(w.list().jobs.find(row=>row.id===next)?.state,'failed')
  assert.equal(w.list().held,0)
})

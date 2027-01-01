import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {constants} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {Worker} from 'node:worker_threads'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {exitImpact} from '../desktop/exitImpact'
import {exitPrompt} from '../desktop/exitPrompt'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import type {AgentCommand,AgentStart,Job} from '../shared/agent'
import {peer,type Engine,type Start} from './providerPeer'
import type {Timing} from './workspaceMetrics'

/** 仅模拟客户端发现与传输，重开时连同库、通道和订阅一起重建。 */
function workbench(t:TestContext,engine:Engine,mode:Start='auto') {
  const parent=realpathSync.native(tmpdir())
  const local=process.platform==='darwin'&&parent.startsWith('/private/')
  const dir=mkdtempSync(join(local?process.cwd():parent,'oncue-lifecycle-'))
  const cwd=join(dir,'demo')
  mkdirSync(cwd)
  const peers:ReturnType<typeof peer>[]=[]
  const probe=t.mock.method(cp,'spawn',(file:string,_args:string[],options:{cwd:string})=>{
    assert.equal(file,join(dir,'fixture.exe'))
    assert.ok(options.cwd===cwd||options.cwd===join(dir,'OnCue'))
    const port=peer(engine,options.cwd,mode)
    peers.push(port)
    return port.child
  })
  syncBuiltinESMExports()
  function open(projectId?:string) {
    const records=new Records(dir)
    records.personalDefault=engine
    const {scopeId,botId}=records.identity()
    const projects=records.projects=new LocalProjects(records.db,dir)
    const project=projectId??projects.add(scopeId,botId,cwd)
    const selection=mode==='holdResume'?{instanceId:engine,generation:randomUUID()}:undefined
    const manager=records.agents=new AgentManager(records,name=>({engine:name,file:join(dir,'fixture.exe'),
      env:{},version:'1.0',selection,current:()=>true}),undefined,new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192})))
    const channel=new Channel(records)
    const binding={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
    const view=()=>({...binding,revision:records.locate().revision,requestId:randomUUID()})
    assert.equal(channel.handle({...view(),op:'view.subscribe'}).error,undefined)
    function send(command:AgentCommand,requestId:string=randomUUID()) {
      const reply=channel.handle({...view(),requestId,op:'agent',command})
      assert.ok(reply.agent,reply.error)
      return reply.agent
    }
    async function close() {
      channel.close()
      await manager.close()
      records.db.close()
    }
    return {send,close,project,view,channel,records}
  }
  let host=open()
  t.after(async()=>{
    await host.close()
    probe.mock.restore()
    syncBuiltinESMExports()
    rmSync(dir,{recursive:true,force:true})
  })
  async function reopen() {
    await host.close()
    host=open(host.project)
  }
  const send=(command:AgentCommand,id?:string)=>host.send(command,id)
  const list=()=>send({kind:'list'}).view!
  const row=(id:string)=>list().jobs.find(job=>job.id===id)!
  const wait=(id:string,state:Job['state'])=>t.waitFor(()=>assert.equal(row(id)?.state,state),{timeout:4000})
  const start:AgentStart={kind:'start',project:host.project,role:'auto',engine:'',permission:'read',fresh:false,worktree:false,review:false,test:false}
  function startRequest(project=start.project,options:Partial<AgentStart>={}) {
    const saved=host.channel.handle({...host.view(),op:'draft.save',body:'检查入口',engine})
    assert.equal(saved.error,undefined)
    return {...host.view(),op:'agent',command:{...start,project,...options}}
  }
  function submit(project=start.project,options:Partial<AgentStart>={}) {
    const request=startRequest(project,options)
    const reply=host.channel.handle(request)
    assert.ok(reply.agent?.accepted,reply.agent?.error??reply.error)
    assert.equal(reply.agent.target,request.requestId)
    return request
  }
  async function submitted(index=0) {
    await t.waitFor(()=>assert.equal(peers[index]?.prompts.length,1),{timeout:4000})
    return peers[index]
  }
  async function route() {
    const saved=host.channel.handle({...host.view(),op:'draft.save',body:'核对效果',engine})
    assert.equal(saved.error,undefined)
    const result=await host.channel.receive({...host.view(),op:'agent',command:{...start,infer:true}})
    return result.agent!
  }
  function checkSlots(running:number,held:number) {
    const view=list()
    assert.equal(view.running,running)
    assert.equal(view.held,held)
    assert.equal(host.records.agents!.running,running+held)
  }
  return {startRequest,submit,submitted,reopen,send,list,row,wait,peers,project:host.project,route,checkSlots,
    get manager(){return host.records.agents!},
    get db(){return host.records.db},
    impact:()=>exitImpact(host.records),
    replay:(request:ReturnType<typeof submit>)=>host.channel.handle(request)}
}

test('E05 写入预留后、进入活动表前重入，最后一个名额只给首次领取',async t=>{
  const w=workbench(t,'Codex')
  assert.ok(w.send({kind:'concurrency',limit:1,expected:8}).accepted)
  let observed=0,refusal:string|undefined
  w.manager.onTiming=event=>{
    if(event.stage!=='reserved'||observed)return
    observed=w.manager.running
    refusal=w.replay(w.startRequest('manager')).agent?.error
  }
  w.submit()
  await w.submitted()
  assert.equal(observed,1)
  assert.match(refusal!,/全局上限/)
  w.checkSlots(1,0)
  assert.equal(w.peers.length,1)
})

test('E05 Codex 窗口按较少余额收缩，耗尽后新任务不预留、不投递',async t=>{
  const w=workbench(t,'Codex')
  const job=w.submit().requestId
  const port=await w.submitted()
  const read=()=>w.list().concurrency!
  assert.equal(read().quota,'额度未知')
  port.send({method:'account/rateLimits/updated',params:{rateLimits:{primary:{usedPercent:40},secondary:{usedPercent:95}}}})
  await t.waitFor(()=>assert.equal(read().quota,'窗口剩余 5%'))
  assert.equal(read().target,1)
  port.notice('turn/completed',{turn:{id:'turn',status:'failed',error:{codexErrorInfo:'usageLimitExceeded'}}})
  await w.wait(job,'failed')
  assert.equal(read().target,0)
  assert.equal(read().reason,'额度耗尽')
  const next=w.submit(w.project,{fresh:true}).requestId
  assert.equal(w.row(next).phase,'额度耗尽')
  assert.equal(w.row(next).attempt,undefined)
  await w.reopen()
  assert.equal(read().target,0)
  assert.equal(w.row(next).phase,'额度耗尽')
  assert.equal(w.peers.length,1)
})

test('E05 ACP 429 保留原尝试且阻止同模型新增投递',async t=>{
  const w=workbench(t,'Antigravity')
  const job=w.submit().requestId
  const port=await w.submitted()
  port.send({id:port.prompts[0],error:{code:429,message:'敏感错误正文'}})
  await w.wait(job,'interrupted')
  w.checkSlots(0,1)
  assert.equal(w.list().concurrency!.quota,'模型限流')
  await w.reopen()
  w.checkSlots(0,1)
  assert.equal(w.list().concurrency!.quota,'模型限流')
  assert.doesNotMatch(JSON.stringify(w.list()),/敏感错误正文/)
  assert.match(w.replay(w.startRequest('manager')).agent!.error!,/模型限流/)
  assert.equal(w.peers.length,1)
})

test('B05 退出确认 · 断管保占只计待核实，与活动总管分列，重开仍须确认',async t=>{
  const w=workbench(t,'Codex')
  const edits={personal:0,organization:0,plan:0,document:0,queue:0,decision:0,reply:0,submitting:0}
  const prompt=()=>exitPrompt({impact:w.impact(),edits,terminals:0,unsettled:false})
  const job=w.submit().requestId
  const port=await w.submitted()
  port.child.stdout.end()
  await w.wait(job,'interrupted')
  for(let i=0;i<2;i++) {
    if(i)await w.reopen()
    const warning=prompt()
    assert.ok(warning)
    assert.match(warning.message,/还有 1 个任务回合/)
    assert.match(warning.detail!,/运行中 0，停止中 0，待核实 1/)
    assert.deepEqual(warning.buttons,['取消','仍然退出'])
    assert.equal(warning.defaultId,0)
    assert.equal(warning.cancelId,0)
    w.checkSlots(0,1)
    assert.deepEqual(w.list().busy,[w.project])
  }
  const lead=w.submit('manager').requestId
  const active=await w.submitted(1)
  w.checkSlots(1,1)
  const both=prompt()!
  assert.match(both.message,/还有 2 个任务回合/)
  assert.match(both.detail!,/运行中 1，停止中 0，待核实 1/)
  active.text()
  active.end('completed')
  await w.wait(lead,'ended')
  assert.match(prompt()!.detail!,/运行中 0，停止中 0，待核实 1/)
  const pending=w.row(job)
  assert.ok(pending.stopReview)
  assert.ok(w.send({kind:'confirmStopped',job,project:w.project,attempt:pending.attempt!,review:pending.stopReview.digest}).accepted)
  w.checkSlots(0,0)
  assert.equal(prompt(),undefined)
})

test('B 集成 · 总管独立回合协议异常，重开后从主会话核实',async t=>{
  const w=workbench(t,'Codex')
  const job=w.submit('manager').requestId
  const port=await w.submitted()
  port.end('unexpected')
  await w.wait(job,'interrupted')
  await w.reopen()
  const current=w.send({kind:'list',history:true}).view!.jobs.find(row=>row.id===job)!
  assert.ok(current.manager)
  w.checkSlots(0,1)
  assert.equal(w.send({kind:'trace',job}).traces![0].finished,undefined)
  assert.ok(current.stopReview)
  assert.ok(w.send({kind:'confirmStopped',job,project:current.project,attempt:current.attempt!,review:current.stopReview.digest}).accepted)
  w.checkSlots(0,0)
  assert.equal(w.peers.length,1)
})

for(const posted of [false,true])test('E01 归属判断改派再切回，拒收旧绑定并按写入结算 · '+(posted?'已投递':'握手中'),async t=>{
  const w=workbench(t,'Codex')
  const job=w.submit().requestId
  const first=await w.submitted()
  first.text()
  first.end('completed')
  await w.wait(job,'ended')
  const project=w.project,taskId=w.row(job).taskId!
  assert.ok(w.send({kind:'budget',project,taskId,latest:job,revision:0,amount:1}).accepted)
  const policy=w.send({kind:'list',project}).view!.policy!
  const changes:boolean[]=[]
  const reassign=()=>{
    const roles={lead:{engine:'Codex' as const,model:'other'}}
    for(const value of [{...policy,roles},policy])changes.push(!!w.send({kind:'save',project,policy:value}).accepted)
  }
  if(!posted)w.manager.onTiming=event=>{
    if(event.stage!=='session')return
    reassign()
    const port=w.peers[1]
    port.child.stdin.on('data',()=>{if(port.prompts.length)port.child.stdout.end()})
  }
  const response=w.route()
  if(posted) {
    const port=await w.submitted(1)
    reassign()
    port.notice('item/completed',{item:{type:'agentMessage',id:'route',text:'{"target":1}'}})
    port.end('completed')
  }
  const result=await response
  assert.deepEqual(changes,[true,true])
  assert.deepEqual(w.peers.map(port=>port.prompts.length),[1,Number(posted)])
  assert.match(result.error!,/角色设置已变化/)
  await w.reopen()
  const budget=w.list().tasks!.find(task=>task.id===taskId)!.budget!
  assert.deepEqual([budget.used,budget.held,budget.remaining],posted?[1,0,0]:[0,0,1])
  w.checkSlots(0,0)
})

test('B 集成 · 归属判断仅在失联后展示原记录，重开核停不重发',async t=>{
  const w=workbench(t,'Codex')
  const job=w.submit().requestId
  const first=await w.submitted()
  first.text()
  first.end('completed')
  await w.wait(job,'ended')
  const events:Timing[]=[]
  w.manager.onTiming=e=>events.push(e)
  const response=w.route()
  const port=await w.submitted(1)
  const before=w.list().jobs.map(row=>row.id)
  w.checkSlots(1,0)
  assert.equal(w.impact().running,1)
  assert.equal(w.impact().unknown,0)
  port.end('unexpected')
  assert.match((await response).error!,/待核实/)
  assert.equal(w.impact().running,0)
  assert.equal(w.impact().unknown,1)
  await w.reopen()
  const pending=w.list().jobs.at(-1)!
  assert.ok(pending.manager&&pending.stopReview)
  assert.equal(pending.state,'interrupted')
  const [trace]=w.send({kind:'trace',job:pending.id}).traces!
  assert.equal(trace.closeReason,'protocol')
  assert.deepEqual(events.map(e=>e.stage),['reserved','spawn','pipe','initialized','configured','session','submitted','started'])
  assert.ok(events.every(e=>e.job===pending.id&&e.attempt===pending.attempt))
  assert.ok(events.slice(1).every(e=>e.trace===trace.id))
  assert.equal(w.impact().unknown,1)
  assert.match((await w.route()).error!,/待核实/)
  assert.ok(w.send({kind:'confirmStopped',project:pending.project,job:pending.id,attempt:pending.attempt!,review:pending.stopReview.digest}).accepted)
  w.checkSlots(0,0)
  assert.equal(w.impact().unknown,0)
  assert.equal(w.peers.length,2)
  assert.deepEqual(before,[job])
})

test('B 集成 · 旧核对快照不能确认新差异，原执行的退出记录缺失后拒绝释放',async t=>{
  const w=workbench(t,'Codex')
  const job=w.submit().requestId
  const port=await w.submitted()
  port.end('unexpected')
  await w.wait(job,'interrupted')
  const pending=w.row(job)
  const confirm={kind:'confirmStopped',project:w.project,job,attempt:pending.attempt!,review:pending.stopReview!.digest} as const
  w.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.diff','补充改动') WHERE id=?").run(job)
  assert.ok(w.send(confirm).error)
  const next=w.row(job).stopReview!
  assert.notEqual(next.digest,confirm.review)
  w.db.prepare("UPDATE local_projects.agent_traces SET body=json_set(body,'$.closedAt','无响应') WHERE job=?").run(job)
  assert.equal(w.row(job).stopReview,undefined)
  assert.ok(w.send({...confirm,review:next.digest}).error)
  w.checkSlots(0,1)
  assert.equal(w.peers.length,1)
})

test('T06 · 直接启动按原尝试写入计时，提交等待读锁算入启动且提交后才发布',async t=>{
  const w=workbench(t,'Codex')
  // 第二个连接持有临时项目库的读锁。允许写入，直到实际 COMMIT 需要排他锁才开始延迟释放。
  const gate=new Int32Array(new SharedArrayBuffer(4))
  const reader=new Worker(`
    const {workerData,parentPort}=require('node:worker_threads')
    const {DatabaseSync}=require('node:sqlite')
    const db=new DatabaseSync(workerData.file,{readOnly:true})
    db.exec('BEGIN; SELECT count(*) FROM jobs')
    parentPort.postMessage('locked')
    Atomics.wait(workerData.gate,0,0,5000)
    Atomics.wait(workerData.gate,0,1,40)
    db.close()
  `,{eval:true,workerData:{file:w.db.location('local_projects'),gate}})
  await once(reader,'message')
  const released=once(reader,'exit')
  w.db.exec('PRAGMA busy_timeout=3000')
  let before=0,written=0,commit=0,attempt=''
  w.db.function('before_write',()=>{before=performance.now();return null})
  w.db.function('record_write',id=>{
    written=performance.now()
    attempt=String(id)
    return null
  })
  w.db.exec(`CREATE TEMP TRIGGER before_insert BEFORE INSERT ON local_projects.jobs WHEN NEW.running=1 BEGIN
      SELECT before_write(); END;
    CREATE TEMP TRIGGER observe_insert AFTER INSERT ON local_projects.jobs WHEN NEW.running=1 BEGIN
      SELECT record_write(json_extract(NEW.body,'$.attempt')); END`)
  w.db.setAuthorizer((action,op)=>{
    if(action===constants.SQLITE_TRANSACTION&&op==='COMMIT'&&written&&!commit) {
      commit=performance.now()
      Atomics.store(gate,0,1)
      Atomics.notify(gate,0)
    }
    return constants.SQLITE_OK
  })
  const reservations:(Timing&{published:number;inTransaction:boolean})[]=[]
  let started=0
  w.manager.onTiming=e=>{
    if(e.stage==='reserved')reservations.push({...e,published:performance.now(),inTransaction:w.db.isTransaction})
    if(e.stage==='started')started=e.at
  }
  let job:string
  try {job=w.submit().requestId}
  finally {
    Atomics.store(gate,0,2)
    Atomics.notify(gate,0)
    assert.deepEqual(await released,[0])
  }
  const port=await w.submitted()
  port.text()
  port.end('completed')
  await w.wait(job,'ended')
  assert.equal(reservations.length,1)
  const reserved=reservations[0]
  assert.equal(reserved.inTransaction,false)
  assert.equal(reserved.job,job)
  assert.equal(reserved.attempt,attempt)
  assert.ok(before>0&&written>=before&&commit>=written&&reserved.published-commit>=40)
  assert.ok(reserved.at>=before)
  assert.ok(reserved.at<=commit,`预留晚于提交开始 ${reserved.at-commit} ms`)
  assert.ok(started-reserved.at>=40)
  t.diagnostic('提交开始至发布 '+(reserved.published-commit).toFixed(2)+' ms，预留至启动 '+(started-reserved.at).toFixed(2)+' ms')
})

test('T06 · 诊断时钟不可用时继续正常领取，缺失预留不以启动时刻补齐',async t=>{
  const w=workbench(t,'Codex')
  const events:Timing[]=[]
  w.manager.onTiming=e=>events.push(e)
  w.db.setAuthorizer((action,_,name)=>action===constants.SQLITE_FUNCTION&&name==='oncue_reserved_at'
    ?constants.SQLITE_DENY:constants.SQLITE_OK)
  const job=w.submit().requestId
  const port=await w.submitted()
  port.text()
  port.end('completed')
  await w.wait(job,'ended')
  assert.ok(events.some(e=>e.stage==='started'))
  assert.ok(!events.some(e=>e.stage==='reserved'))
  assert.equal(w.peers.length,1)
})

test('T06 · 写入后 COMMIT 被拒无预留，同号重发按新尝试只报一次',async t=>{
  const w=workbench(t,'Codex')
  const request=w.startRequest()
  const events:Timing[]=[]
  const attempts:string[]=[]
  w.manager.onTiming=e=>events.push(e)
  w.db.function('record_attempt',id=>attempts.push(String(id)))
  w.db.exec(`CREATE TEMP TRIGGER observe_attempt AFTER INSERT ON local_projects.jobs WHEN NEW.running=1 BEGIN
    SELECT record_attempt(json_extract(NEW.body,'$.attempt')); END`)
  w.db.setAuthorizer((action,op)=>action===constants.SQLITE_TRANSACTION&&op==='COMMIT'&&attempts.length===1
    ?constants.SQLITE_DENY:constants.SQLITE_OK)
  assert.ok(w.replay(request).agent?.error)
  w.db.setAuthorizer(null)
  assert.equal(w.db.isTransaction,false)
  assert.equal(attempts.length,1)
  assert.equal(events.length,0)
  assert.equal(w.peers.length,0)
  assert.equal(w.row(request.requestId),undefined)
  assert.ok(w.replay(request).agent?.accepted)
  const port=await w.submitted()
  port.text()
  port.end('completed')
  await w.wait(request.requestId,'ended')
  assert.equal(attempts.length,2)
  assert.notEqual(attempts[0],attempts[1])
  assert.deepEqual(events.filter(e=>e.stage==='reserved').map(e=>e.attempt),[attempts[1]])
})

test('T06 · 显式重试只计成功的排队领取，包含自动提交前的索引更新',async t=>{
  const w=workbench(t,'Codex')
  const job=w.submit().requestId
  const first=await w.submitted()
  first.end('interrupted')
  await w.wait(job,'stopped')
  const reservations:Timing[]=[]
  w.manager.onTiming=e=>{if(e.stage==='reserved')reservations.push(e)}
  // 领取的 UPDATE 同步更新运行索引。先让它失败，再在同一位置延迟自动提交。
  let indexing=0
  w.db.function('delay_index',()=>{
    indexing=performance.now()
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40)
    return null
  })
  w.db.exec(`CREATE TEMP TRIGGER observe_claim BEFORE UPDATE OF state ON local_projects.agent_runs
      WHEN OLD.state='queued' AND NEW.state='running' BEGIN SELECT delay_index(); END;
    CREATE TEMP TRIGGER reject_claim AFTER UPDATE OF state ON local_projects.agent_runs
      WHEN OLD.state='queued' AND NEW.state='running' BEGIN SELECT RAISE(ABORT,'领取失败'); END`)
  const id=randomUUID(),retry={kind:'control',job,action:'retry'} as const
  assert.equal(w.send(retry,id).target,id)
  assert.equal(w.send(retry,id).target,id)
  await t.waitFor(()=>assert.ok(indexing>0),{timeout:4000})
  assert.equal(w.row(id).state,'queued')
  assert.equal(w.peers.length,1)
  assert.equal(reservations.length,0)
  w.db.exec('DROP TRIGGER reject_claim')
  const ready=performance.now()
  const port=await w.submitted(1)
  port.text()
  port.end('completed')
  await w.wait(id,'ended')
  assert.equal(reservations.length,1)
  const reserved=reservations[0]
  assert.equal(reserved.job,id)
  assert.equal(reserved.attempt,w.row(id).attempt)
  assert.notEqual(reserved.attempt,w.row(job).attempt)
  assert.ok(ready<=reserved.at&&reserved.at<=indexing)
})

test('T06 · ACP 同号非空思考片段先于正文时只计一次启动',async t=>{
  const w=workbench(t,'Antigravity')
  const starts:string[]=[]
  w.manager.onTiming=e=>{if(e.stage==='started')starts.push(e.attempt)}
  const job=w.submit().requestId
  const port=await w.submitted()
  const thought={sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'合成思考'}}
  port.update({...thought,content:{type:'text',text:''}})
  port.send({method:'session/update',params:{sessionId:'other',update:thought}})
  assert.deepEqual(starts,[])
  port.update(thought)
  const attempt=w.row(job).attempt
  assert.ok(attempt)
  assert.deepEqual(starts,[attempt])
  port.update(thought)
  port.text()
  port.end('end_turn')
  await w.wait(job,'ended')
  assert.deepEqual(starts,[attempt])
})

for(const engine of ['Codex','Antigravity'] as const) {
  const stopped=engine==='Codex'?'interrupted':'cancelled'
  const completed=engine==='Codex'?'completed':'end_turn'
  test('E05 '+engine+' 首次握手改派再恢复，未写入请求且不消耗原预算或追加额度',async t=>{
    const w=workbench(t,engine)
    const policy=w.send({kind:'list',project:w.project}).view!.policy!
    const changes:boolean[]=[]
    w.manager.onTiming=event=>{
      if(event.stage!=='initialized')return
      const roles={analysis:{engine,model:'other'}}
      for(const value of [{...policy,roles},policy])
        changes.push(!!w.send({kind:'save',project:w.project,policy:value}).accepted)
    }
    const job=w.submit(w.project,{callLimit:1}).requestId
    await t.waitFor(()=>assert.equal(changes.length,2))
    assert.deepEqual(changes,[true,true])
    assert.equal(w.peers[0].prompts.length,0)
    await w.wait(job,'failed')
    const taskId=w.row(job).taskId!
    const budget=()=>w.list().tasks!.find(task=>task.id===taskId)!.budget!
    assert.deepEqual([budget().used,budget().held,budget().remaining],[0,0,1])
    assert.ok(w.send({kind:'budget',project:w.project,taskId,latest:job,revision:1,amount:1}).accepted)
    await w.reopen()
    assert.deepEqual([budget().used,budget().held,budget().remaining],[0,0,2])
    assert.equal(w.peers.length,1)
    w.checkSlots(0,0)
  })

  test('E05 '+engine+' 普通交接握手时改派再切回，旧调用不得投递',async t=>{
    const w=workbench(t,engine)
    const policy=w.send({kind:'list',project:w.project}).view!.policy!
    const changes:boolean[]=[]
    w.manager.onTiming=event=>{
      if(event.stage!=='initialized'||w.peers.length!==2)return
      const roles={analysis:{engine,model:'other'}}
      for(const value of [{...policy,roles},policy])
        changes.push(!!w.send({kind:'save',project:w.project,policy:value}).accepted)
    }
    const job=w.submit().requestId
    const lead=await w.submitted()
    const text='ONCUE_ROLE=analysis'
    if(engine==='Codex')lead.notice('item/completed',{item:{type:'agentMessage',id:'route',text}})
    else lead.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}})
    lead.end(completed)
    await t.waitFor(()=>assert.equal(changes.length,2))
    assert.deepEqual(changes,[true,true])
    assert.equal(w.peers[1].prompts.length,0)
    await w.wait(job,'failed')
    w.checkSlots(0,0)
    assert.equal(w.peers.length,2)
  })

  test('C07 '+engine+' 等待恢复应答时切换项目路由，原会话不得收到新题',async t=>{
    const w=workbench(t,engine,'holdResume')
    const first=w.submit().requestId
    const original=await w.submitted()
    original.text()
    original.end(completed)
    await w.wait(first,'ended')
    const policy=w.send({kind:'list',project:w.project}).view!.policy!
    const stages:string[]=[]
    w.manager.onTiming=event=>stages.push(event.stage)
    const next=w.submit(w.project,{taskId:first}).requestId
    await t.waitFor(()=>assert.ok(w.peers[1]?.resume.reply))
    const port=w.peers[1]
    const roles={lead:{engine,model:'other'}}
    assert.ok(w.send({kind:'save',project:w.project,policy:{...policy,roles}}).accepted)
    port.resume.reply!()
    await tick()
    assert.equal(port.prompts.length,0)
    await w.wait(next,'failed')
    assert.ok(stages.includes('session')&&!stages.includes('submitted'))
    assert.match(w.row(next).error!,/本轮未发送/)
    w.checkSlots(0,0)
    assert.equal(w.peers.length,2)
  })
  test('T06 · '+engine+' 仅原回合有效回执确认启动，排队不预留',async t=>{
    const w=workbench(t,engine,'manual')
    const events:Timing[]=[]
    w.manager.onTiming=event=>events.push(event)
    const job=w.submit().requestId
    const port=await w.submitted()
    const next=w.submit().requestId
    assert.equal(w.row(next).state,'queued')
    const stages=()=>events.filter(e=>e.job===job).map(e=>e.stage)
    if(engine==='Codex') {
      port.notice('turn/started',{turn:{id:'turn'}})
      port.send({id:port.prompts[0]+1,result:{turn:{id:'old'}}})
    }
    else {
      port.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:''}})
      port.send({method:'session/update',params:{sessionId:'other',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'旧'}}}})
    }
    await tick()
    assert.equal(stages().at(-1),'submitted')
    assert.ok(events.every(e=>e.job===job))
    if(engine==='Codex')port.send({id:port.prompts[0],result:{turn:{id:'turn'}}})
    port.text()
    assert.equal(stages().at(-1),'started')
    if(engine==='Antigravity')port.text()
    port.end(completed)
    await w.wait(job,'ended')
    assert.deepEqual(stages(),['reserved','spawn','pipe','initialized',...(engine==='Codex'?['configured']:[]),
      'session','submitted','started','ended','settled'])
    const [trace]=w.send({kind:'trace',job}).traces!
    assert.ok(trace.attempt)
    for(const event of events.filter(e=>e.job===job)) {
      assert.equal(event.attempt,trace.attempt)
      if(!['reserved','settled'].includes(event.stage))assert.equal(event.trace,trace.id)
    }
    const following=await w.submitted(1)
    assert.equal(events.filter(e=>e.job===next&&e.stage==='reserved').length,1)
    assert.notEqual(w.row(next).attempt,trace.attempt)
    if(engine==='Codex')following.send({id:following.prompts[0],result:{turn:{id:'turn'}}})
    following.text()
    following.end(completed)
    await w.wait(next,'ended')
  })
  for(const scenario of ['响应超时','成功后进程未关闭','断管后进程未关闭'])test('B 集成 · '+engine+' 超时保占 · '+scenario,async t=>{
    const w=workbench(t,engine)
    t.mock.timers.enable({apis:['setTimeout']})
    const job=w.submit().requestId
    const port=await w.submitted()
    const missingClose=scenario!=='响应超时'
    if(missingClose) {
      // 分开触发流关闭和进程 close，验证 dispose 的四秒期限。
      port.child.stdin.removeAllListeners('close')
      if(scenario==='成功后进程未关闭') {
        port.text()
        port.end(completed)
      } else port.child.stdout.end()
      await tick()
      assert.ok(port.child.stdin.destroyed)
      assert.equal(w.row(job).state,'running')
    }
    t.mock.timers.tick(missingClose?4001:600001)
    await tick()
    t.mock.timers.reset()
    await w.wait(job,'interrupted')
    w.checkSlots(0,1)
    assert.equal(w.row(job).finished,undefined)
    assert.ok(w.send({kind:'control',job,action:'retry'}).error)
    if(missingClose) {
      port.child.emit('close')
      await w.reopen()
      const pending=w.row(job)
      const trace=w.send({kind:'trace',job}).traces![0]
      assert.equal(trace.closedAt,undefined)
      assert.equal(trace.closeReason,undefined)
      assert.equal(pending.stopReview,undefined)
      assert.ok(w.send({kind:'confirmStopped',project:w.project,job,attempt:pending.attempt!,review:'0'.repeat(64)}).error)
      assert.ok(w.send({kind:'control',job,action:'retry'}).error)
      w.checkSlots(0,1)
      assert.deepEqual(w.list().busy,[w.project])
      assert.equal(w.impact().running,0)
      assert.equal(w.impact().unknown,1)
    } else {
      const trace=w.send({kind:'trace',job}).traces![0]
      assert.equal(trace.closeReason,'timeout')
      assert.ok(trace.closedAt)
      assert.equal(trace.finished,undefined)
      assert.equal(w.row(job).stopReview?.calls[0].id,trace.id)
    }
    assert.equal(w.peers.length,1)
  })
  test('B 集成 · '+engine+' 已发请求被拒绝，保留占用',async t=>{
    const w=workbench(t,engine,'manual')
    const job=w.submit().requestId
    const port=await w.submitted()
    port.send({id:port.prompts[0],error:{code:-1}})
    await w.wait(job,'interrupted')
    w.checkSlots(0,1)
    const trace=w.send({kind:'trace',job}).traces![0]
    assert.equal(trace.closeReason,'rejected')
    assert.equal(w.row(job).stopReview?.calls[0].id,trace.id)
    assert.ok(w.send({kind:'control',job,action:'retry'}).error)
    assert.equal(w.peers.length,1)
  })
  test('B 集成 · '+engine+' 本地停止后错号回执，等到停止超时仍保占',async t=>{
    const w=workbench(t,engine)
    const job=w.submit().requestId
    const port=await w.submitted()
    assert.ok(w.send({kind:'stop',job}).accepted)
    port.end(stopped,true)
    await w.wait(job,'interrupted')
    w.checkSlots(0,1)
    const trace=w.send({kind:'trace',job}).traces![0]
    assert.equal(trace.finished,undefined)
    assert.equal(trace.closeReason,'stop')
    assert.equal(w.row(job).stopReview?.calls[0].id,trace.id)
    assert.equal(w.peers.length,1)
  })
  test('B 集成 · '+engine+' 停止后断管，重开和重放仍保占',async t=>{
    const w=workbench(t,engine)
    const stages:string[]=[]
    w.manager.onTiming=event=>stages.push(event.stage)
    const request=w.submit(),job=request.requestId
    const port=await w.submitted()
    assert.equal(w.replay(request).error,'REVISION_CONFLICT')
    const stop={kind:'stop',job} as const
    const id=randomUUID()
    assert.ok(w.send(stop,id).accepted)
    assert.ok(w.send(stop,id).accepted)
    await t.waitFor(()=>assert.equal(port.stops.length,1))
    port.end(stopped,true)
    port.child.stdout.end()
    await w.wait(job,'interrupted')
    assert.ok(stages.includes('submitted'))
    assert.ok(!stages.includes('ended')&&!stages.includes('settled'))
    const attempt=w.row(job).attempt
    assert.ok(attempt)
    for(let i=0;i<2;i++) {
      await w.reopen()
      assert.equal(w.replay(request).error,'SCOPE_DENIED')
      assert.match(w.send(request.command,job).error!,/请求编号已用于其他工作/)
      assert.ok(w.send({kind:'control',job,action:'retry'}).error)
      assert.equal(w.send({kind:'trace',job}).traces![0].finished,undefined)
      assert.equal(w.row(job).attempt,attempt)
      assert.equal(w.row(job).finished,undefined)
      w.checkSlots(0,1)
      assert.deepEqual(w.list().busy,[w.project])
      assert.equal(w.peers.length,1)
    }
    const review=w.row(job).stopReview
    assert.ok(review)
    const traces=w.send({kind:'trace',job}).traces!
    assert.equal(traces[0].closeReason,'pipe')
    assert.ok(traces[0].closedAt)
    assert.deepEqual(review.calls,traces.map(({id,stage,closedAt})=>({id,stage,closedAt})))
    const confirm={kind:'confirmStopped',project:w.project,job,attempt,review:review.digest} as const
    assert.ok(w.send({...confirm,project:randomUUID()}).error)
    assert.ok(w.send({...confirm,attempt:randomUUID()}).error)
    assert.ok(w.send({...confirm,review:'0'.repeat(64)}).error)
    w.checkSlots(0,1)
    const check=randomUUID()
    assert.ok(w.send(confirm,check).accepted)
    await w.reopen()
    assert.ok(w.send(confirm,check).accepted)
    assert.ok(w.send(confirm).error)
    w.checkSlots(0,0)
    assert.equal(w.row(job).state,'stopped')
    assert.deepEqual(w.list().busy,[])
    assert.match(w.row(job).phase,/人工核停/)
    assert.equal(w.send({kind:'trace',job}).traces![0].finished,undefined)
    assert.equal(w.peers.length,1)
    const next=w.send({kind:'control',job,action:'retry'}).target!
    const retry=await w.submitted(1)
    assert.ok(w.send(confirm,check).accepted)
    assert.ok(w.send({...confirm,job:next}).error)
    assert.equal(w.row(next).state,'running')
    retry.text()
    retry.end(completed)
    await w.wait(next,'ended')
    assert.equal(w.peers.length,2)
  })
  test('B 集成 · '+engine+' 投递前握手失败，释放占用',async t=>{
    const w=workbench(t,engine,'reject')
    const job=w.submit().requestId
    await w.wait(job,'failed')
    assert.match(w.row(job).error!,/本轮未发送/)
    assert.equal(w.peers[0].prompts.length,0)
    w.checkSlots(0,0)
  })
  test('B 集成 · '+engine+' 原回合明确失败，释放占用',async t=>{
    const w=workbench(t,engine)
    const job=w.submit().requestId
    const port=await w.submitted()
    port.end(engine==='Codex'?'failed':'refusal')
    await w.wait(job,'failed')
    w.checkSlots(0,0)
    assert.ok(w.send({kind:'trace',job}).traces![0].failed)
  })
  test('B 集成 · '+engine+' 已收到成功回执，等待进程关闭时晚到的停止不能覆盖成功',async t=>{
    const w=workbench(t,engine)
    const job=w.submit().requestId
    const port=await w.submitted()
    port.child.stdin.removeAllListeners('close')
    port.text()
    port.end(completed)
    await tick()
    assert.ok(port.child.stdin.destroyed)
    assert.equal(w.impact().running,1)
    assert.ok(w.send({kind:'stop',job}).accepted)
    port.child.emit('close')
    await w.wait(job,'ended')
    assert.deepEqual(port.stops,[])
    assert.ok(w.send({kind:'stop',job}).error)
    assert.ok(w.send({kind:'control',job,action:'retry'}).error)
    assert.equal(w.row(job).state,'ended')
    w.checkSlots(0,0)
    assert.equal(w.peers.length,1)
  })
  test('B 集成 · '+engine+' 停止与成功回执相遇不能开放重试',async t=>{
    const w=workbench(t,engine)
    const job=w.submit().requestId
    const port=await w.submitted()
    port.text()
    assert.ok(w.send({kind:'stop',job}).accepted)
    port.end(completed)
    await t.waitFor(()=>w.checkSlots(0,0))
    assert.equal(w.row(job).state,'ended')
    assert.ok(w.send({kind:'control',job,action:'retry'}).error)
    assert.equal(w.peers.length,1)
  })
  test('B 集成 · '+engine+' 开发完成时请求停止，保留回执并阻止联测和整轮重放',async t=>{
    const w=workbench(t,engine)
    const job=w.submit(w.project,{permission:'ask',role:'development',test:true,review:true}).requestId
    const port=await w.submitted()
    port.text()
    assert.ok(w.send({kind:'stop',job}).accepted)
    port.end(completed)
    await w.wait(job,'attention')
    assert.match(w.row(job).error!,/阶段完成回执/)
    assert.ok(w.send({kind:'trace',job}).traces![0].finished)
    await w.reopen()
    assert.ok(w.send({kind:'control',job,action:'retry'}).error)
    assert.equal(w.peers.length,1)
  })
  test('B 集成 · '+engine+' 停止与明确失败相遇，以原号失败为准',async t=>{
    const w=workbench(t,engine)
    const job=w.submit().requestId
    const port=await w.submitted()
    assert.ok(w.send({kind:'stop',job}).accepted)
    port.end(engine==='Codex'?'failed':'refusal')
    await w.wait(job,'failed')
    w.checkSlots(0,0)
    assert.ok(w.send({kind:'trace',job}).traces![0].failed)
  })
  test('B 集成 · '+engine+' 停止后须等原号核停',async t=>{
    const w=workbench(t,engine)
    const job=w.submit().requestId
    const port=await w.submitted()
    assert.ok(w.send({kind:'stop',job}).accepted)
    await t.waitFor(()=>assert.equal(port.stops.length,1))
    port.end(stopped,true)
    assert.ok(w.send({kind:'control',job,action:'retry'}).error)
    w.checkSlots(1,0)
    port.end(stopped)
    await w.wait(job,'stopped')
    const trace=w.send({kind:'trace',job}).traces![0]
    assert.ok(trace.finished)
    assert.ok(trace.stopped)
    assert.equal(trace.failed,undefined)
    w.checkSlots(0,0)
  })
  test('B 集成 · '+engine+' 原回合主动核停，重开后显式重试一次，旧回执无效',async t=>{
    const w=workbench(t,engine)
    const request=w.submit(),job=request.requestId
    const first=await w.submitted()
    first.end(stopped)
    await w.wait(job,'stopped')
    w.checkSlots(0,0)
    await w.reopen()
    assert.equal(w.row(job).state,'stopped')
    const retry={kind:'control',job,action:'retry'} as const
    const id=randomUUID()
    assert.equal(w.send(retry,id).target,id)
    assert.equal(w.send(retry,id).target,id)
    const next=await w.submitted(1)
    first.end(completed)
    next.end(stopped,true)
    await tick()
    assert.equal(w.row(id).state,'running')
    next.text()
    next.end(completed)
    await w.wait(id,'ended')
    await w.reopen()
    assert.equal(w.send(retry,id).target,id)
    assert.ok(w.send(retry).error)
    assert.equal(w.row(job).state,'stopped')
    assert.equal(w.row(id).retryOf,job)
    assert.match(w.row(id).output,/离线回报/)
    assert.equal(w.peers.length,2)
    w.checkSlots(0,0)
  })
}

for(const engine of ['Codex','Antigravity'] as const)test('E01 · '+engine+' 实投未获启动回执，断管重开核停只扣原调用一次',async t=>{
  const w=workbench(t,engine,'manual')
  const job=w.submit('manager',{callLimit:2}).requestId
  const port=await w.submitted()
  const counts=()=>{
    const {used,held,remaining}=w.list().budgets![job]
    return [used,held,remaining]
  }
  const posted=counts()
  port.child.stdout.end()
  await w.wait(job,'interrupted')
  await w.reopen()
  const row=w.row(job)
  const confirm={kind:'confirmStopped',project:row.project,job,attempt:row.attempt!,review:row.stopReview!.digest} as const
  const id=randomUUID()
  assert.ok(w.send(confirm,id).accepted)
  await w.reopen()
  assert.ok(w.send(confirm,id).accepted)
  assert.deepEqual(counts(),[1,0,1])
  assert.deepEqual(posted,[1,0,1])
  assert.equal(w.peers.length,1)
})

for(const mode of ['manual','reject'] as const)test('E01 · 恢复已留原回执的预留，只结算匹配调用 · '+mode,async t=>{
  const w=workbench(t,'Codex',mode)
  const job=w.submit('manager',{callLimit:1}).requestId
  if(mode==='manual') {
    const port=await w.submitted()
    port.send({id:port.prompts[0],error:{code:-1}})
    await w.wait(job,'interrupted')
  } else await w.wait(job,'failed')
  const original=w.row(job)
  // 模拟已写调用档案，回合仍持有运行位和同号预留时崩溃。旧版只有已投递请求被拒的协议证据。
  w.db.prepare("UPDATE local_projects.agent_calls SET state='held' WHERE job=?").run(job)
  w.db.prepare("UPDATE local_projects.jobs SET running=1,body=json_set(body,'$.state','running') WHERE id=?").run(job)
  if(mode==='manual')w.db.prepare("UPDATE local_projects.agent_traces SET body=json_remove(body,'$.posted') WHERE job=?").run(job)
  await w.reopen()
  assert.equal(w.row(job).state,'interrupted')
  if(mode==='manual') {
    const check=w.row(job).stopReview!
    assert.ok(w.send({kind:'confirmStopped',project:original.project,job,attempt:original.attempt!,review:check.digest}).accepted)
  }
  await w.reopen()
  const {used,held,remaining}=w.list().budgets![job]
  assert.deepEqual([used,held,remaining],mode==='manual'?[1,0,0]:[0,0,1])
  assert.equal(w.peers.length,1)
})

test('E01 · 旧档只有退出证据时核停不退款，异号投递证明也不能改写预留',async t=>{
  const w=workbench(t,'Antigravity','manual')
  const job=w.submit('manager',{callLimit:1}).requestId
  const port=await w.submitted()
  port.child.stdout.end()
  await w.wait(job,'interrupted')
  w.db.prepare("UPDATE local_projects.agent_calls SET state='held' WHERE job=?").run(job)
  w.db.prepare("UPDATE local_projects.agent_traces SET body=json_remove(body,'$.posted') WHERE job=?").run(job)
  await w.reopen()
  const row=w.row(job)
  assert.ok(w.send({kind:'confirmStopped',project:row.project,job,attempt:row.attempt!,review:row.stopReview!.digest}).accepted)
  w.checkSlots(0,0)
  assert.equal(w.list().budgets![job].held,1)
  w.db.prepare("UPDATE local_projects.agent_traces SET body=json_set(body,'$.posted',json('true'),'$.attempt',?) WHERE job=?").run(randomUUID(),job)
  await w.reopen()
  const budget=w.list().budgets![job]
  assert.deepEqual([budget.used,budget.held,budget.remaining],[0,1,0])
})

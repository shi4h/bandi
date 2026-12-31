import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {exitImpact} from '../desktop/exitImpact'
import {exitPrompt} from '../desktop/exitPrompt'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import type {AgentCommand,AgentStart,Job} from '../shared/agent'
import {peer,type Engine,type Start} from './providerPeer'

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
    const manager=records.agents=new AgentManager(records,name=>({engine:name,file:join(dir,'fixture.exe'),env:{},version:'1.0',current:()=>true}))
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
  function submit(project=start.project,options:Partial<AgentStart>={}) {
    const saved=host.channel.handle({...host.view(),op:'draft.save',body:'检查入口',engine})
    assert.equal(saved.error,undefined)
    const request={...host.view(),op:'agent',command:{...start,project,...options}}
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
  return {submit,submitted,reopen,send,list,row,wait,peers,project:host.project,route,checkSlots,
    get manager(){return host.records.agents!},
    get db(){return host.records.db},
    impact:()=>exitImpact(host.records),
    replay:(request:ReturnType<typeof submit>)=>host.channel.handle(request)}
}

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

test('B 集成 · 归属判断仅在失联后展示原记录，重开核停不重发',async t=>{
  const w=workbench(t,'Codex')
  const job=w.submit().requestId
  const first=await w.submitted()
  first.text()
  first.end('completed')
  await w.wait(job,'ended')
  const response=w.route()
  const port=await w.submitted(1)
  const before=w.list().jobs.map(row=>row.id)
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
  assert.equal(w.send({kind:'trace',job:pending.id}).traces![0].closeReason,'protocol')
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
  test('T06 · '+engine+' 仅原回合有效回执确认启动，排队不预留',async t=>{
    const w=workbench(t,engine,'manual')
    const events:{job:string;attempt:string;stage:string;trace?:string}[]=[]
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

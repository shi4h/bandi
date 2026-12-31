import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {PassThrough} from 'node:stream'
import {test,type TestContext} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {NativeDelivery} from '../desktop/nativeDelivery'
import {enableNativeQueue} from '../desktop/nativeQueue'
import {NativeRuns} from '../desktop/nativeRuns'
import {fingerprint} from '../desktop/queueRecords'
import {collectAcp} from '../desktop/providers/acp'
import type {MacCli} from '../desktop/providers/macCli'
import {controls,open,publish,ref,reopen} from './nativeQueueFixture'

type Engine='Antigravity'|'Codex'
type Start='auto'|'manual'|'reject'

/** 只替换客户端发现和进程。每次启动独占一对流，没有进程号，握手、请求号和回调仍由产品解析。 */
function peer(engine:Engine,cwd:string,start:Start){
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
  child.stdin.on('close',()=>child.emit('close'))
  const codex=engine==='Codex'
  const send=(frame:object)=>child.stdout.write(JSON.stringify(codex?frame:{jsonrpc:'2.0',...frame})+'\n')
  const prompts:number[]=[],stops:string[]=[]
  child.stdin.on('data',chunk=>{
    const {method,id,params}=JSON.parse(String(chunk))
    const result=(value:object)=>send({id,result:value})
    if(method==='initialize'&&start==='reject')return send({id,error:{code:-1}})
    if(method==='initialize')result(codex?{userAgent:'oncue/1.0'}:{agentInfo:{name:'Antigravity ACP Server',version:'1.0'}})
    if(method==='config/read')result({config:{}})
    if(method==='thread/start')result({modelProvider:'offline',thread:{id:'thread',ephemeral:params.ephemeral,modelProvider:'offline'},
      cwd,model:params.model,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly',networkAccess:false}})
    if(method==='turn/start'){
      prompts.push(id)
      if(start==='auto')result({turn:{id:'turn'}})
    }
    if(method==='session/new')result({sessionId:'offline'})
    if(method==='session/set_model')result({})
    if(method==='session/prompt')prompts.push(id)
    if(method==='turn/interrupt'||method==='session/cancel'){
      stops.push(method)
      if(codex)result({})
    }
  })
  const update=(value:object)=>send({method:'session/update',params:{sessionId:'offline',update:value}})
  const notice=(method:string,params:object)=>send({method,params:{threadId:'thread',turnId:'turn',...params}})
  const text=()=>codex?notice('item/completed',{item:{type:'agentMessage',id:'item',text:'离线回报'}}):
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'离线回报'}})
  const end=(status:unknown,wrong=false)=>codex?notice('turn/completed',{turn:{id:wrong?'other':'turn',status}}):
    send({id:wrong?prompts[0]+1:prompts[0],result:{stopReason:status}})
  return {engine,child,prompts,stops,send,update,text,end}
}

function fixture(t:TestContext,start:Start='auto'){
  const root=mkdtempSync(join(tmpdir(),'bandi-turn-'))
  const {db}=open(root),peers:ReturnType<typeof peer>[]=[]
  const file=(engine:string)=>join(root,engine+'.exe')
  t.mock.method(cp,'spawn',(path:string,_args:string[],options:cp.SpawnOptions)=>{
    const engine=path===file('Codex')?'Codex':'Antigravity'
    assert.equal(path,file(engine))
    const port=peer(engine,String(options.cwd),start)
    peers.push(port)
    return port.child
  })
  syncBuiltinESMExports()
  const generation=randomUUID()
  const workspace:MacCli['workspace']=engine=>{
    const client={engine,file:file(engine),version:'1.0',env:{PATH:''},current:()=>true}
    const route={engine,model:'offline'}
    return {generation,choice:engine,version:client.version,current:client.current,
      roles:{lead:route,development:route,review:route},register(registry,scopeId,purpose){
        registry.register({scopeId,engine,instanceId:'offline',driverKind:engine==='Codex'?'codex-app-server':'acp',
          ports:{work:()=>client},available:client.current})
        registry.select(scopeId,'offline',purpose)
      }}
  }
  const notify=()=>{}
  const runs=new NativeRuns(db,{tools:{workspace} as MacCli,delivery:new NativeDelivery(db,notify),notify})
  const queue=enableNativeQueue(db,{bind:item=>runs.bind(item),preview:item=>runs.preview(item),run:ctx=>runs.run(ctx),notify})
  const {send,group,prepare}=controls(db)
  async function close(){
    if(!db.isOpen)return
    for(const port of peers)port.child.stdout.end()
    await queue.close()
    runs.close()
    db.close()
  }
  t.after(async()=>{
    try{await close()}finally{
      t.mock.restoreAll()
      syncBuiltinESMExports()
      rmSync(root,{recursive:true,force:true})
    }
  })
  async function begin(engine:Engine,child=false){
    const {taskId}=publish(db,{engine,keys:child?['A','B']:['A'],child})
    const row=()=>group(taskId).rows[0]
    const index=peers.length
    send(prepare(row(),2))
    await tick()
    const port=peers[index]
    assert.equal(port?.engine,engine)
    assert.equal(port.prompts.length,start==='reject'?0:1)
    return {port,taskId,row}
  }
  return {db,root,close,begin,send,group,peers}
}

/** 从原尝试同时读投递、运行、占位和封存，避免仅凭页面文案判断是否结算。 */
function attempt(db:DatabaseSync,taskId:string,submitted=true){
  const rows=db.prepare(`SELECT a.id,a.state,a.startedAt,a.endedAt,c.state AS meter,n.state AS log,n.submitted_at,n.started_at,
    n.ended_at,n.receipt,n.answer,n.first_at,p.result FROM queue_attempts a JOIN queue_calls c ON a.id=c.attemptId
    JOIN native_run_log n ON a.id=n.attempt_id JOIN native_queue_claims p ON a.id=p.attemptId WHERE n.task_id=?`).all(taskId)
  assert.equal(rows.length,1)
  if(submitted)assert.ok(rows[0].submitted_at)
  else assert.equal(rows[0].submitted_at,null)
  return rows[0]
}

function pending(db:DatabaseSync,taskId:string,started:boolean){
  const entry=attempt(db,taskId)
  assert.equal(entry.state,'unknown')
  assert.equal(entry.log,'unknown')
  assert.equal(entry.meter,started?'started':'held')
  assert.equal(!!entry.startedAt,started)
  assert.equal(!!entry.started_at,started)
  assert.equal(entry.endedAt,null)
  assert.equal(entry.ended_at,null)
  assert.equal(entry.receipt,null)
  assert.equal(entry.result,null)
  const {send,group}=controls(db)
  assert.equal(send({kind:'list'}).view.occupied,1)
  const {used,held}=group(taskId).budget
  assert.deepEqual([used,held],started?[1,0]:[0,1])
}

for(const [name,reason] of [['缺失',undefined],['数组',['end_turn']],['错协议','interrupted']] as const){
  test('T12 ACP 已有首响，终态'+name+'保留已启动占用',async t=>{
    const {db,begin}=fixture(t)
    const {port,taskId}=await begin('Antigravity')
    port.text()
    port.end(reason)
    await tick()
    pending(db,taskId,true)
  })
}

for(const name of ['空应答','空更新','错协议','非字符串'])test('T12 ACP '+name+'不能证明启动或消耗',async t=>{
  const {db,begin}=fixture(t)
  const {port,taskId}=await begin('Antigravity')
  if(name==='空更新')port.update({})
  if(name==='空应答'||name==='空更新')port.send({id:port.prompts[0]})
  else port.end(name==='错协议'?'completed':42)
  await tick()
  pending(db,taskId,false)
})

for(const [name,status] of [['缺失',undefined],['数组',['completed']],['错协议','cancelled'],['仍在执行','inProgress'],
  ['对象',{type:'failed'}]] as const){
  test('T12 Codex 同号终态'+name+'保留已启动占用',async t=>{
    const {db,begin}=fixture(t)
    const {port,taskId}=await begin('Codex')
    port.text()
    port.end(status)
    await tick()
    pending(db,taskId,true)
  })
}

test('T12 独立复核 ACP 错协议终态不能触发启动、结束和用量回调',async()=>{
  const events:string[]=[]
  const pipe={cwd:'',send:()=>{},close:()=>{},started:()=>events.push('started'),ended:(state:string)=>events.push(state),
    reportTokens:()=>events.push('tokens'),receive:async()=>({jsonrpc:'2.0',id:3,result:{stopReason:'completed',usage:{totalTokens:8}}})}
  await assert.rejects(collectAcp(pipe,'offline',new AbortController().signal,true),/OUTCOME_UNKNOWN/)
  assert.deepEqual(events,[])
})

test('T12 独立复核 ACP 空片段后断线仍未取得启动证据',async()=>{
  const frames=[{jsonrpc:'2.0',method:'session/update',params:{sessionId:'offline',
    update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:''}}}}]
  let started=0
  const pipe={cwd:'',send:()=>{},close:()=>{},started:()=>started++,receive:async()=>{
    if(!frames.length)throw Error('OUTCOME_UNKNOWN')
    return frames.shift()
  }}
  await assert.rejects(collectAcp(pipe,'offline',new AbortController().signal,true),/OUTCOME_UNKNOWN/)
  assert.equal(started,0)
})

test('T12 ACP 外会话更新和同请求号的外会话终态均不计费，冷启保留原预留',async t=>{
  const {db,begin,root,close}=fixture(t)
  const {port,taskId}=await begin('Antigravity')
  port.send({method:'session/update',params:{sessionId:'other',update:{sessionUpdate:'agent_message_chunk',
    content:{type:'text',text:'外会话'}}}})
  port.send({id:port.prompts[0],result:{sessionId:'other',stopReason:'end_turn'}})
  await tick()
  pending(db,taskId,false)
  const {id}=attempt(db,taskId)
  await close()
  for(let i=0;i<2;i++)await reopen(root,next=>{
    pending(next,taskId,false)
    assert.equal(attempt(next,taskId).id,id)
  })
})

function settled(db:DatabaseSync,taskId:string,state:'done'|'failed'|'stopped'){
  const entry=attempt(db,taskId)
  assert.equal(entry.state,state)
  assert.equal(entry.log,state)
  assert.equal(entry.meter,'ended')
  assert.ok(entry.startedAt&&entry.started_at&&entry.ended_at&&entry.endedAt)
  const {used,held}=controls(db).group(taskId).budget
  assert.deepEqual([used,held],[1,0])
  const label={done:'本机回合已结束',failed:'本机回合未通过',stopped:'已核实停止'}[state]
  for(const event of ['已预留','本机客户端已启动',label]){
    assert.equal(db.prepare('SELECT count(*) n FROM queue_events WHERE attemptId=? AND label=?').get(entry.id,event)?.n,1)
  }
  return entry
}

/** 一次写入多行，让真实 readline 连续处理应答和通知，中间没有事件循环让步。 */
async function codexBlock(t:TestContext){
  const {db,begin,send}=fixture(t,'manual')
  const {port,taskId}=await begin('Codex')
  const ack={id:port.prompts[0],result:{turn:{id:'turn'}}}
  const started={method:'turn/started',params:{threadId:'thread',turn:{id:'turn'}}}
  const end=(status:string,id='turn')=>({method:'turn/completed',params:{threadId:'thread',turn:{id,status}}})
  const message=(text:unknown)=>({method:'item/completed',params:{threadId:'thread',turnId:'turn',
    item:{type:'agentMessage',id:'item',text}}})
  async function write(...frames:object[]){
    port.child.stdout.write(frames.map(frame=>JSON.stringify(frame)).join('\n')+'\n')
    await tick()
  }
  return {db,taskId,port,send,ack,started,end,message,write}
}

test('T12 Codex 启动应答紧接同号失败，无单独开始通知也只结一次',async t=>{
  const {db,taskId,send,ack,end,write}=await codexBlock(t)
  await write(ack,end('failed'))
  settled(db,taskId,'failed')
  assert.equal(send({kind:'list'}).view.occupied,0)
})

test('T12 Codex 同块中错号终态不抢占随后同号的正常正文和完成',async t=>{
  const {db,taskId,ack,end,message,write}=await codexBlock(t)
  await write(ack,end('failed','other'),message('已完成'),end('completed'))
  assert.equal(settled(db,taskId,'done').answer,'已完成')
})

test('T12 Codex 开始通知和错号应答均不能授权提前到达的正文及终态',async t=>{
  const {db,taskId,port,ack,started,end,message,write}=await codexBlock(t)
  await write(started,{...ack,id:ack.id+1},message('过早'),end('completed'),ack)
  const current=attempt(db,taskId)
  assert.equal(current.state,'running')
  assert.equal(current.first_at,null)
  assert.equal(current.answer,'')
  port.end('failed')
  await tick()
  settled(db,taskId,'failed')
})

test('T12 Codex 启动应答与开始通知冲突，同块终态不能确认启动或结算',async t=>{
  const {db,taskId,ack,started,end,write}=await codexBlock(t)
  await write(started,{id:ack.id,result:{turn:{id:'other'}}},end('failed','other'))
  pending(db,taskId,false)
})

test('T12 Codex 数组正文不能凭完成终态写入首响或签收成果',async t=>{
  const {db,taskId,ack,message,end,write}=await codexBlock(t)
  await write(ack)
  await write(message(['冒充正文']),end('completed'))
  const entry=settled(db,taskId,'failed')
  assert.equal(entry.answer,'')
  assert.equal(entry.first_at,null)
})

test('T12 Codex 数组正文后断线，保留已启动占用且无首响',async t=>{
  const {db,taskId,port,ack,message,write}=await codexBlock(t)
  await write(ack,message(['冒充正文']))
  port.child.stdout.end()
  await tick()
  pending(db,taskId,true)
  assert.equal(attempt(db,taskId).first_at,null)
})

for(const malformed of [false,true])test('T12 Codex 已有增量，末条正文'+(malformed?'类型错误不可完成':'省略时沿用同号文本'),async t=>{
  const {db,taskId,ack,message,end,write}=await codexBlock(t)
  await write(ack)
  await write({method:'item/agentMessage/delta',params:{threadId:'thread',turnId:'turn',itemId:'item',delta:'原始增量'}},
    message(malformed?['冒充正文']:undefined),end('completed'))
  assert.equal(settled(db,taskId,malformed?'failed':'done').answer,'原始增量')
})

for(const engine of ['Antigravity','Codex'] as const){
  const success=engine==='Codex'?'completed':'end_turn'
  test('T12 '+engine+' 合法完成仍需非空正文',async t=>{
    const {db,begin}=fixture(t)
    const {port,taskId}=await begin(engine)
    port.end(success)
    await tick()
    settled(db,taskId,'failed')
  })
  test('T12 '+engine+' 停止后错协议的中断不能写入停止回执',async t=>{
    const {db,begin,send}=fixture(t)
    const {port,taskId,row}=await begin(engine)
    port.text()
    send({kind:'act',action:'stop',...ref(row())})
    port.end(engine==='Codex'?'cancelled':'interrupted')
    await tick()
    pending(db,taskId,true)
  })
  for(const reason of engine==='Codex'?['failed']:['max_tokens','max_turn_requests','refusal']){
    test('T12 '+engine+' 明确失败 '+reason+' 结算一次',async t=>{
      const {db,begin,send}=fixture(t)
      const {port,taskId}=await begin(engine)
      port.end(reason)
      await tick()
      settled(db,taskId,'failed')
      assert.equal(send({kind:'list'}).view.occupied,0)
    })
  }
  test('T12 '+engine+' 停止应答和错号不释放，同管道迟到的原号中断只结一次',async t=>{
    const {db,begin,send}=fixture(t)
    const {port,taskId,row}=await begin(engine)
    port.text()
    send({kind:'act',action:'stop',...ref(row())})
    const stop=engine==='Codex'?'interrupted':'cancelled'
    port.end(stop,true)
    await tick()
    assert.deepEqual(port.stops,[engine==='Codex'?'turn/interrupt':'session/cancel'])
    const before=attempt(db,taskId)
    assert.equal(before.state,'stopping')
    assert.equal(before.meter,'started')
    assert.equal(before.ended_at,null)
    assert.equal(send({kind:'list'}).view.occupied,1)
    port.end(stop)
    port.end(stop)
    await tick()
    const after=settled(db,taskId,'stopped')
    assert.equal(after.id,before.id)
    assert.equal(JSON.parse(String(after.receipt)).end,stop)
    assert.equal(send({kind:'list'}).view.occupied,0)
    assert.equal(port.prompts.length,1)
  })
}

test('T12 双路 A1 失联、B1 同号完成一次，A2 等依赖，两次冷启和核对均不重发',async t=>{
  const {db,root,close,begin,send,group,peers}=fixture(t)
  const a=await begin('Antigravity',true)
  a.port.text()
  const b=await begin('Codex')
  b.port.text()
  b.port.end('completed',true)
  await tick()
  assert.equal(send({kind:'list'}).view.occupied,2)
  assert.equal(group(a.taskId).rows[1].status,'等待依赖')
  assert.equal(group(a.taskId).rows[1].native,undefined)
  const first=attempt(db,a.taskId),second=attempt(db,b.taskId)
  assert.equal(second.state,'running')
  a.port.child.stdout.end()
  await tick()
  assert.equal(send({kind:'list'}).view.occupied,2)
  assert.equal(a.row().status,'待核实')
  b.port.end('completed')
  b.port.end('completed')
  await tick()
  function check(conn:DatabaseSync){
    const view=controls(conn)
    const [original,child]=view.group(a.taskId).rows
    assert.equal(child.status,'已暂停')
    assert.equal(child.native,undefined)
    assert.match(view.send({kind:'act',action:'reconcile',...ref(original)}).notice??'',/仍保留占用/)
    pending(conn,a.taskId,true)
    assert.equal(attempt(conn,a.taskId).id,first.id)
    assert.equal(settled(conn,b.taskId,'done').id,second.id)
    assert.equal(conn.prepare('SELECT count(*) n FROM queue_attempts').get()?.n,2)
    assert.deepEqual(peers.map(port=>port.prompts.length),[1,1])
  }
  check(db)
  await close()
  for(let i=0;i<2;i++)await reopen(root,check)
})

function interruptSettlement(db:DatabaseSync){
  // 只中断本连接的队列提交。终态、原件和封存均由 NativeRuns 从管道写入。
  db.exec(`CREATE TEMP TRIGGER failed_settlement BEFORE UPDATE OF state ON queue_attempts
    WHEN NEW.state IN ('done','failed','stopped','notStarted') BEGIN SELECT RAISE(ABORT,'INTERRUPTED'); END`)
}

/** 046511a 至 17c563a 的原格式。仅将本次真实日志按旧格式编码，保留所有原件、时间和归属。 */
function legacyResult(db:DatabaseSync){
  const proof=db.prepare('SELECT * FROM native_queue_claims').get()!
  const log=db.prepare('SELECT * FROM native_run_log WHERE attempt_id=?').get(proof.attemptId)
  assert.ok(log&&proof.result&&proof.finishedAt)
  return fingerprint([proof.claim,proof.endReason,proof.finishedAt,log])
}

function reconciled(db:DatabaseSync){
  return db.prepare("SELECT count(*) n FROM queue_events WHERE label='按原回执核对结束'").get()?.n
}

function oldFormat(db:DatabaseSync){
  db.prepare('UPDATE native_queue_claims SET result=?').run(legacyResult(db))
}

function wrongVersion(db:DatabaseSync){
  db.exec("UPDATE native_queue_claims SET result='v2:'||substr(result,4)")
}

const rejectedSeals:[name:string,change:(db:DatabaseSync)=>void,status?:string,coldFirst?:boolean][]=[
  ['旧格式手动核对',oldFormat],
  ['旧格式冷启',oldFormat,'completed',true],
  ['旧格式失败',oldFormat,'failed'],
  ['旧格式中断',oldFormat,'interrupted'],
  ['旧摘要补前缀',db=>db.prepare('UPDATE native_queue_claims SET result=?').run('v1:'+legacyResult(db))],
  ['错版',wrongVersion],
  ['去掉版本',db=>db.exec('UPDATE native_queue_claims SET result=substr(result,4)')],
  ['缺摘要',db=>db.exec('UPDATE native_queue_claims SET result=NULL')],
  ['缺结束时间',db=>db.exec('UPDATE native_run_log SET ended_at=NULL')]
]
for(const [mode,change,status='completed',coldFirst] of rejectedSeals){
  test('T12 已投递回执'+mode+'保留原号、用量和占位',async t=>{
    const {db,root,close,begin,peers,send}=fixture(t)
    const {port,taskId,row}=await begin('Codex')
    interruptSettlement(db)
    port.text()
    if(status==='interrupted')send({kind:'act',action:'stop',...ref(row())})
    port.end(status)
    await tick()
    db.exec('DROP TRIGGER failed_settlement')
    const original=attempt(db,taskId)
    assert.equal(original.state,'unknown')
    assert.equal(original.meter,'started')
    assert.equal(original.log,status==='interrupted'?'stopped':status==='completed'?'done':'failed')
    assert.ok(original.result)
    change(db)
    const before=attempt(db,taskId)
    function check(conn:DatabaseSync){
      const {send,group}=controls(conn)
      const row=group(taskId).rows[0]
      assert.equal(row.status,'待核实')
      const command={kind:'act' as const,action:'reconcile' as const,...ref(row)},requestId=randomUUID()
      const result=send(command,requestId)
      assert.match(result.notice??'',/仍保留占用，未重发/)
      assert.equal(send(command,requestId).notice,result.notice)
      assert.equal(result.view.occupied,1)
      const {used,held}=group(taskId).budget
      assert.deepEqual([used,held],[1,0])
      assert.deepEqual(attempt(conn,taskId),before)
      assert.equal(reconciled(conn),0)
      assert.deepEqual(peers.map(p=>p.prompts.length),[1])
    }
    if(!coldFirst)check(db)
    await close()
    for(let i=0;i<2;i++)await reopen(root,check)
  })
}

for(const mode of ['旧格式','当前格式','错版'])test('T12 '+mode+'未投递回执按原始预留核实，两次冷启零投递',async t=>{
  const {db,root,close,begin,peers}=fixture(t,'reject')
  interruptSettlement(db)
  const {taskId}=await begin('Codex')
  const read=(conn:DatabaseSync)=>attempt(conn,taskId,false)
  const original=read(db)
  assert.equal(original.state,'unknown')
  assert.equal(original.log,'notStarted')
  assert.equal(original.meter,'held')
  assert.ok(original.result)
  if(mode==='旧格式')oldFormat(db)
  if(mode==='错版')wrongVersion(db)
  const proof=read(db).result
  await close()
  for(let i=0;i<2;i++)await reopen(root,next=>{
    const {send,group}=controls(next)
    const row=read(next),{used,held}=group(taskId).budget
    const unresolved=mode==='错版'
    assert.equal(row.id,original.id)
    assert.equal(row.result,proof)
    assert.equal(row.state,unresolved?'unknown':'notStarted')
    assert.equal(row.meter,unresolved?'held':'notStarted')
    assert.equal(reconciled(next),unresolved?0:1)
    assert.deepEqual([send({kind:'list'}).view.occupied,used,held],unresolved?[1,0,1]:[0,0,0])
    assert.deepEqual(peers.map(p=>p.prompts.length),[0])
  })
})

test('T12 已结算的旧格式回执连续冷启不改写、不再次补结',async t=>{
  const {db,root,close,begin,peers}=fixture(t)
  const {port,taskId}=await begin('Codex')
  port.text()
  port.end('completed')
  await tick()
  oldFormat(db)
  const original=settled(db,taskId,'done')
  await close()
  for(let i=0;i<2;i++)await reopen(root,next=>{
    assert.deepEqual(settled(next,taskId,'done'),original)
    assert.equal(controls(next).send({kind:'list'}).view.occupied,0)
    assert.equal(reconciled(next),0)
    assert.deepEqual(peers.map(p=>p.prompts.length),[1])
  })
})

test('T12 当前封存可手动核对一次，同号回查和两次重开不重复结算',async t=>{
  const {db,root,close,begin,peers,send}=fixture(t)
  const {port,taskId,row}=await begin('Codex')
  interruptSettlement(db)
  port.text()
  port.end('completed')
  await tick()
  db.exec('DROP TRIGGER failed_settlement')
  const original=attempt(db,taskId)
  assert.equal(original.state,'unknown')
  assert.match(String(original.result),/^v1:[0-9a-f]{64}$/)
  const command={kind:'act' as const,action:'reconcile' as const,...ref(row())},requestId=randomUUID()
  const result=send(command,requestId)
  assert.match(result.notice??'',/已核实原回合完成/)
  function check(conn:DatabaseSync){
    const replay=controls(conn).send(command,requestId)
    assert.equal(replay.notice,result.notice)
    assert.equal(replay.view.occupied,0)
    assert.equal(settled(conn,taskId,'done').id,original.id)
    assert.equal(reconciled(conn),1)
    assert.deepEqual(peers.map(p=>p.prompts.length),[1])
  }
  check(db)
  await close()
  for(let i=0;i<2;i++)await reopen(root,check)
})

test('T12 同号只读回执封存后结算中断，连续冷启只补结原尝试一次',async t=>{
  const {db,root,close,begin,peers}=fixture(t)
  const {port,taskId}=await begin('Antigravity')
  interruptSettlement(db)
  port.text()
  port.end('end_turn')
  await tick()
  const original=attempt(db,taskId)
  assert.ok(original.result)
  assert.equal(original.log,'done')
  assert.equal(original.state,'unknown')
  assert.equal(original.meter,'started')
  await close()
  for(let i=0;i<2;i++)await reopen(root,next=>{
    const after=settled(next,taskId,'done')
    assert.equal(after.id,original.id)
    assert.equal(after.result,original.result)
    assert.equal(controls(next).send({kind:'list'}).view.occupied,0)
    assert.equal(reconciled(next),1)
    assert.deepEqual(peers.map(port=>port.prompts.length),[1])
  })
})

import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {peer,type Engine,type Start} from './providerPeer'
import {projectTurn,type AgentRun} from '../desktop/providers/projectAgent'

function fixture(t:TestContext,engine:Engine='Codex',start:Start='auto') {
  const cwd=process.cwd(),port=peer(engine,cwd,start)
  const probe=t.mock.method(cp,'spawn',()=>port.child)
  syncBuiltinESMExports()
  t.after(()=>{probe.mock.restore();syncBuiltinESMExports()})
  const texts:string[]=[],tokens:number[]=[]
  const controller=new AbortController()
  const run:AgentRun={client:{engine,file:join(cwd,'fixture.exe'),version:'1.0',env:{},current:()=>true},cwd,
    model:'',permission:'ask',prompt:'离线核对',mcp:false,signal:controller.signal,valid:()=>!controller.signal.aborted,
    ask:async()=> '拒绝',sessionReady:()=>{},step:()=>{},diff:()=>{},text:value=>texts.push(value),tokens:value=>tokens.push(value)}
  return {...port,run,texts,tokens,controller}
}

const started={method:'turn/started',params:{threadId:'thread',turn:{id:'turn'}}}
const end=(status:unknown='completed',id='turn')=>({method:'turn/completed',params:{threadId:'thread',turn:{id,status}}})
const message=(text:unknown,turnId:unknown='turn')=>({method:'item/completed',params:{threadId:'thread',turnId,
  item:{type:'agentMessage',id:'item',text}}})

test('B01 Codex 同块的提前正文和终态不能抢占启动应答后原回合的结果',async t=>{
  const port=fixture(t,'Codex','manual')
  const turn=projectTurn(port.run)
  await tick()
  const ack={id:port.prompts[0],result:{turn:{id:'turn'}}}
  assert.ok(ack.id)
  const frames=[started,{...ack,id:ack.id+1},message('过早'),end('failed'),ack,
    end('failed','other'),message('过期','other'),message('无归属',null),message('有效'),end()]
  port.child.stdout.write(frames.map(frame=>JSON.stringify(frame)).join('\n')+'\n')
  await turn
  assert.deepEqual(port.texts,['有效'])
})

const unknown={code:'OUTCOME_UNKNOWN',reason:'protocol'}
for(const status of [['completed'],'inProgress',null,'cancelled'])test('B01 Codex 拒绝未知或跨协议终态 '+JSON.stringify(status),async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  port.text()
  port.end(status)
  port.end('completed')
  await assert.rejects(turn,unknown)
})

test('B01 Codex 同号终态只认一次，迟到正文及失败不得改变已确认结果',async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  port.text()
  port.end('completed')
  port.send(started)
  port.send(message('过期'))
  port.end('failed')
  await turn
  assert.deepEqual(port.texts,['离线回报'])
})

for(const result of [{sessionId:'other',stopReason:'end_turn'},{stopReason:'completed'},{stopReason:['end_turn']}])
  test('B01 ACP 错会话或未知终态不结算用量 '+JSON.stringify(result),async t=>{
    const port=fixture(t,'Antigravity')
    const turn=projectTurn(port.run)
    await tick()
    port.text()
    port.send({id:port.prompts[0],result:{...result,usage:{totalTokens:17}}})
    await assert.rejects(turn,unknown)
    assert.deepEqual(port.tokens,[])
  })

test('D04 Antigravity 只读仅允许内置读取，证据不足直接报告，禁用自主执行提示',async t=>{
  const port=fixture(t,'Antigravity')
  port.run.permission='read'
  let prompt=''
  port.child.stdin.on('data',chunk=>{
    const frame=JSON.parse(String(chunk))
    if(frame.method==='session/prompt')prompt=frame.params.prompt[0].text
  })
  const turn=projectTurn(port.run)
  await tick()
  port.text()
  port.end('end_turn')
  await turn
  assert.doesNotMatch(prompt,/自主调查并执行|命令未获许可时/)
  assert.match(prompt,/内置只读文件工具/)
  assert.match(prompt,/禁止.*命令/)
  assert.match(prompt,/证据不足.*UNKNOWN/)
})

test('D04 Antigravity 资料补审只接受无工具的书面回报',async t=>{
  const port=fixture(t,'Antigravity')
  port.run.permission='read'
  port.run.evidenceOnly=true
  let prompt=''
  port.child.stdin.on('data',chunk=>{
    const frame=JSON.parse(String(chunk))
    if(frame.method==='session/prompt')prompt=frame.params.prompt[0].text
  })
  const turn=projectTurn(port.run)
  await tick()
  port.update({sessionUpdate:'tool_call',toolCallId:'read',status:'completed',title:'读取文件'})
  port.text()
  port.end('end_turn')
  await assert.rejects(turn,{code:'TURN_FAILED'})
  assert.match(prompt,/不调用工具/)
  assert.doesNotMatch(prompt,/内置只读文件工具|自主调查/)
})

test('B01 ACP 只接收当前请求的首个终态，反向请求、外会话、过期和重复帧不增加正文或用量',async t=>{
  const port=fixture(t,'Antigravity')
  const turn=projectTurn(port.run)
  await tick()
  const update={sessionUpdate:'agent_message_chunk',content:{type:'text',text:'过期'}}
  port.send({method:'session/update',params:{sessionId:'other',update}})
  port.send({id:'reverse',method:'session/update',params:{sessionId:'offline',update}})
  port.end('refusal',true)
  port.text()
  port.send({id:port.prompts[0],result:{stopReason:'end_turn',usage:{totalTokens:7}}})
  port.update(update)
  port.end('refusal')
  await turn
  assert.deepEqual(port.texts,['离线回报'])
  assert.deepEqual(port.tokens,[7])
})

for(const [name,extra] of [['结果与错误并存',{error:null}],['应答携带请求参数',{params:{}}],['协议版本错',{jsonrpc:'1.0'}]] as const)
  test('B01 ACP 异常应答不能冒充完成 '+name,async t=>{
    const port=fixture(t,'Antigravity')
    const turn=projectTurn(port.run)
    await tick()
    port.text()
    port.send({id:port.prompts[0],...extra,result:{stopReason:'end_turn'}})
    await assert.rejects(turn,unknown)
  })

for(const engine of ['Codex','Antigravity'] as const)test('B01 '+engine+' 非字符串正文同块后接成功不能掩盖协议错误',async t=>{
  const port=fixture(t,engine)
  const turn=projectTurn(port.run)
  await tick()
  if(engine==='Codex')port.send(message(['伪造']))
  else port.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:['伪造']}})
  port.end(engine==='Codex'?'completed':'end_turn')
  await assert.rejects(turn,unknown)
  assert.deepEqual(port.texts,[])
})

test('B01 Codex 启动应答指向外线程时不记录正文或终态',async t=>{
  const port=fixture(t,'Codex','manual')
  const turn=projectTurn(port.run)
  await tick()
  port.send({id:port.prompts[0],result:{threadId:'other',turn:{id:'turn'}}})
  port.text()
  port.end('completed')
  await assert.rejects(turn,unknown)
  assert.deepEqual(port.texts,[])
})

for(const engine of ['Codex','Antigravity'] as const) {
  test('B02 '+engine+' 投递后断管保留未知，不把半段正文当完成',async t=>{
    const port=fixture(t,engine)
    const turn=projectTurn(port.run)
    await tick()
    port.text()
    port.child.stdout.end()
    await assert.rejects(turn,{code:'OUTCOME_UNKNOWN',reason:'pipe'})
  })
}

test('B02 启动失败与投递前断管可区分，错误不回显环境路径',async t=>{
  const port=fixture(t)
  port.child.stdin.removeAllListeners('data')
  const turn=projectTurn(port.run)
  port.child.emit('error',Error('内部路径'))
  await assert.rejects(turn,{code:'CLI_START',reason:'spawn',message:/^无法启动客户端。本轮未发送。$/})
  assert.deepEqual(port.prompts,[])
})

test('B02 投递前断管不占用已发送结果',async t=>{
  const port=fixture(t)
  port.child.stdin.removeAllListeners('data')
  const turn=projectTurn(port.run)
  port.child.stdout.end()
  await assert.rejects(turn,{code:'CLI_START',reason:'pipe'})
  assert.deepEqual(port.prompts,[])
})

/** 虚拟时钟只推进宿主期限。若挂起未收尾，主动断管让测试能退出并报告实际错误。 */
async function elapse(port:ReturnType<typeof fixture>,turn:Promise<void>,ms:number,t:TestContext) {
  const observed=turn.then(()=>undefined,error=>error)
  t.mock.timers.tick(ms)
  await tick()
  port.child.stdout.end()
  return observed
}

for(const engine of ['Codex','Antigravity'] as const) {
  test('B02 '+engine+' 活动回合静默超时有界，错号终态不能续期',async t=>{
    t.mock.timers.enable({apis:['setTimeout']})
    const port=fixture(t,engine)
    const turn=projectTurn(port.run)
    await tick()
    t.mock.timers.tick(590000)
    port.end(engine==='Codex'?'completed':'end_turn',true)
    const error=await elapse(port,turn,10001,t)
    assert.equal(error.code,'OUTCOME_UNKNOWN')
    assert.equal(error.reason,'timeout')
  })
  test('B02 '+engine+' 停止命令及错号回执不能代替原回合中断',async t=>{
    t.mock.timers.enable({apis:['setTimeout']})
    const port=fixture(t,engine)
    const turn=projectTurn(port.run)
    await tick()
    port.controller.abort()
    port.text()
    port.end(engine==='Codex'?'interrupted':'cancelled',true)
    const error=await elapse(port,turn,1501,t)
    assert.equal(error.code,'OUTCOME_UNKNOWN')
    assert.equal(error.reason,'stop')
    assert.deepEqual(port.stops,[engine==='Codex'?'turn/interrupt':'session/cancel'])
    assert.deepEqual(port.texts,[])
  })
}

test('B02 ACP 握手未结束时停止只回收本进程，不发送空会话取消',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const port=fixture(t,'Antigravity')
  port.child.stdin.removeAllListeners('data')
  const sent:string[]=[]
  port.child.stdin.on('data',line=>sent.push(JSON.parse(String(line)).method))
  const turn=projectTurn(port.run)
  port.controller.abort()
  const error=await elapse(port,turn,1501,t)
  assert.deepEqual(sent,['initialize'])
  assert.equal(error.code,'CLI_START')
  assert.equal(error.reason,'stop')
})

test('B02 握手挂起与已投递后的超时能区分',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const port=fixture(t)
  port.child.stdin.removeAllListeners('data')
  const error=await elapse(port,projectTurn(port.run),45001,t)
  assert.equal(error.code,'CLI_START')
  assert.equal(error.reason,'timeout')
})

test('B02 已有终态但子进程一直不确认关闭，回收有界且保留待核实证据',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const port=fixture(t)
  port.child.stdin.removeAllListeners('close')
  const turn=projectTurn(port.run)
  await tick()
  port.text()
  port.end('completed')
  await tick()
  const observed=turn.then(()=>undefined,error=>error)
  t.mock.timers.tick(5000)
  await tick()
  const result=await Promise.race([observed,Promise.resolve('仍在等待')])
  port.child.emit('close')
  assert.equal(result?.code,'OUTCOME_UNKNOWN')
  assert.equal(result?.reason,'close')
  assert.ok(port.child.stdout.destroyed)
})

test('B01 Codex 追加应答不能指向过期回合',async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  const steer=port.run.steer!('补充')
  port.end('completed')
  await turn
  await assert.rejects(steer,unknown)
})

test('B01 Codex 压缩应答后才收到开始通知，仍须等同号终态',async t=>{
  const port=fixture(t)
  port.run.prompt='/compact'
  const turn=projectTurn(port.run)
  await tick()
  port.send(started)
  port.end('completed',true)
  port.end('completed')
  port.child.stdout.end()
  await turn
  assert.deepEqual(port.texts,['上下文已压缩。'])
})

for(const engine of ['Codex','Antigravity'] as const)test('B02 '+engine+' 原回合确认停止与失联可区分',async t=>{
  const port=fixture(t,engine)
  const turn=projectTurn(port.run)
  await tick()
  port.controller.abort()
  const status=engine==='Codex'?'interrupted':'cancelled'
  port.end(status)
  port.end(status)
  await assert.rejects(turn,{code:'TURN_STOPPED',reason:status})
  assert.equal(port.prompts.length,1)
})

for(const start of ['auto','wrongLoad','wrongVersion'] as const)
  test('B01 ACP 重开不支持恢复、错会话或错版本均在投递前拒绝 '+start,async t=>{
    const port=fixture(t,'Antigravity',start)
    if(start!=='wrongVersion')port.run.session='offline'
    const turn=projectTurn(port.run)
    const rejected=assert.rejects(turn,{code:'CLI_START',reason:'protocol'})
    await tick()
    port.child.stdout.end()
    await rejected
    assert.deepEqual(port.prompts,[])
  })

for(const engine of ['Codex','Antigravity'] as const)test('B01 '+engine+' 已失效的工作范围不接收迟到正文和完成',async t=>{
  const port=fixture(t,engine)
  const turn=projectTurn(port.run)
  await tick()
  port.run.valid=()=>false
  port.text()
  port.end(engine==='Codex'?'completed':'end_turn')
  await assert.rejects(turn,unknown)
  assert.deepEqual(port.texts,[])
})

test('B02 初始化明确拒绝与已发送后未取得终态的错误分列',async t=>{
  const port=fixture(t,'Codex','reject')
  await assert.rejects(projectTurn(port.run),{code:'CLI_START',reason:'rejected'})
  assert.deepEqual(port.prompts,[])
})

for(const engine of ['Codex','Antigravity'] as const)test('B02 '+engine+' 已投递后请求出错不推断回合终态',async t=>{
  const port=fixture(t,engine,'manual')
  const turn=projectTurn(port.run)
  await tick()
  port.send({id:port.prompts[0],error:{code:-32603,message:'敏感详情'}})
  port.text()
  await assert.rejects(turn,{code:'OUTCOME_UNKNOWN',reason:'rejected'})
  assert.deepEqual(port.texts,[])
})

test('B01 启动前已经停止不再写入请求',async t=>{
  const port=fixture(t)
  port.controller.abort()
  port.run.valid=()=>true
  const turn=projectTurn(port.run)
  const rejected=assert.rejects(turn,{code:'CLI_START',reason:'stop'})
  await tick()
  port.child.stdout.end()
  await rejected
  assert.deepEqual(port.prompts,[])
})

test('B01 Codex 过期回合的失败不能触发本轮超窗恢复，真实失败独立保留',async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  port.send({method:'turn/completed',params:{threadId:'thread',turn:{id:'other',status:'failed',error:{codexErrorInfo:'contextWindowExceeded'}}}})
  port.end('failed')
  await assert.rejects(turn,/回合未完成/)
})

test('B01 Codex 成功状态夹带错误不得作为完成',async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  port.send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed',error:{message:'异常'}}}})
  await assert.rejects(turn,unknown)
})

test('B01 未决反向请求复用相同编号不能取得两次批准',async t=>{
  const port=fixture(t,'Antigravity')
  let asks=0
  port.run.ask=async()=>{asks++;return '允许一次'}
  const turn=projectTurn(port.run)
  await tick()
  const request={id:'reverse',method:'session/request_permission',params:{sessionId:'offline',
    toolCall:{toolCallId:'a',kind:'edit',title:'修改'},options:[{kind:'allow_once',optionId:'once',name:'允许一次'}]}}
  port.send(request)
  port.send(request)
  port.text()
  port.end('end_turn')
  await assert.rejects(turn,unknown)
  assert.equal(asks,1)
})

test('B01 Codex 非整数用量不强转计入当前任务',async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  const usage=(totalTokens:unknown)=>port.send({method:'thread/tokenUsage/updated',params:{threadId:'thread',turnId:'turn',
    tokenUsage:{last:{totalTokens},total:{totalTokens}}}})
  usage([999])
  usage('17')
  usage(8)
  port.end('completed')
  await turn
  assert.deepEqual(port.tokens,[8])
})

for(const [kind,reply] of [['启动应答带已结束状态',{turn:{id:'turn',status:'completed'}}],
  ['嵌套线程错号',{turn:{id:'turn',threadId:'other'}}],['空白回合号',{turn:{id:' '}}]] as const)
  test('B01 Codex '+kind+'不能绑定回合',async t=>{
    const port=fixture(t,'Codex','manual')
    const turn=projectTurn(port.run)
    await tick()
    port.send({id:port.prompts[0],result:reply})
    port.send(end('completed',reply.turn.id))
    await assert.rejects(turn,unknown)
  })

test('B02 启动握手缺少会话号，不回显协议载荷',async t=>{
  const port=fixture(t,'Antigravity')
  port.child.stdin.removeAllListeners('data')
  port.child.stdin.on('data',chunk=>{
    const {method,id}=JSON.parse(String(chunk))
    port.send({id,result:method==='initialize'?{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.0'}}:{}})
  })
  await assert.rejects(projectTurn(port.run),{code:'CLI_START',reason:'protocol'})
})

for(const start of ['wrongThread','wrongVersion','invalidDirectory'] as const)
  test('B02 Codex 重开验证线程、版本与原始目录类型 '+start,async t=>{
    const port=fixture(t,'Codex',start)
    port.run.session='thread'
    const rejected=assert.rejects(projectTurn(port.run),{code:'CLI_START',reason:'protocol'})
    await tick()
    port.child.stdout.end()
    await rejected
    assert.deepEqual(port.prompts,[])
  })

test('B02 Codex 错号开始通知不能成为停止目标',async t=>{
  const port=fixture(t,'Codex','manual')
  const turn=projectTurn(port.run)
  await tick()
  port.send(started)
  port.controller.abort()
  await assert.rejects(turn,{code:'OUTCOME_UNKNOWN',reason:'stop'})
  assert.deepEqual(port.stops,[])
})

for(const stream of ['stdin','stdout'] as const)test('B02 '+stream+' 直接关闭无需等待静默期限',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const port=fixture(t)
  port.child.stdin.removeAllListeners('close')
  const turn=projectTurn(port.run).catch(error=>error)
  await tick()
  port.child[stream].destroy()
  await tick()
  const closed=port.child.stdin.destroyed
  t.mock.timers.tick(4100)
  await tick()
  port.child.emit('close')
  const error=await turn
  assert.ok(closed)
  assert.equal(error.code,'OUTCOME_UNKNOWN')
  assert.equal(error.reason,'close')
})

for(const engine of ['Antigravity','Codex'] as const)test('C07 '+engine+' 握手期间原绑定失效，恢复请求不得携带旧号',async t=>{
  const port=fixture(t,engine,'wrongLoad')
  port.run.session=engine==='Codex'?'thread':'offline'
  const sent:string[]=[]
  port.child.stdin.on('data',chunk=>{
    const {method}=JSON.parse(String(chunk))
    sent.push(method)
    if(method===(engine==='Codex'?'config/read':'initialize'))port.run.valid=()=>false
  })
  await assert.rejects(projectTurn(port.run),{code:'CLI_START',reason:'protocol'})
  assert.deepEqual(sent,engine==='Codex'?['initialize','initialized','config/read']:['initialize'])
})

// 合成客户端在指定请求的应答到达前切换路由，记录后续实际写入的协议方法。
async function acpSettings(t:TestContext,changeAt:'session/load'|'session/set_mode'|'new',
  {configOption=false,gemini=true}={}) {
  const port=fixture(t,'Antigravity')
  if(gemini) {
    port.run.client.engine='Gemini'
    port.run.client.file=join(port.run.cwd,'node.exe')
    port.run.client.prefix=[join(port.run.cwd,'gemini.js')]
  }
  port.run.permission='read'
  port.run.model='audit-2'
  if(changeAt!=='new')port.run.session='offline'
  let current=changeAt!=='new'
  port.run.canResume=()=>current
  const sent:string[]=[]
  port.child.stdin.removeAllListeners('data')
  port.child.stdin.on('data',chunk=>{
    const {method,id,params}=JSON.parse(String(chunk))
    sent.push(method)
    if(method===changeAt)current=false
    if(method==='initialize')port.send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true},
      agentInfo:{name:gemini?'gemini-cli':'Antigravity ACP Server',version:'1.0'}}})
    else if(method==='session/load'||method==='session/new')port.send({id,result:{sessionId:'offline',modes:{currentModeId:'default'},
      configOptions:configOption?[{category:'model',id:'model'}]:[]}})
    else {
      assert.equal(params.sessionId,'offline')
      if(method==='session/prompt') {
        port.text()
        port.send({id,result:{stopReason:'end_turn'}})
      } else port.send({id,result:{}})
    }
  })
  if(changeAt==='new')await projectTurn(port.run)
  else await assert.rejects(projectTurn(port.run),{code:'CLI_START',reason:'protocol'})
  return sent
}

test('C07 ACP 恢复应答期间改选，旧会话不再设置模式',async t=>{
  assert.deepEqual(await acpSettings(t,'session/load'),['initialize','session/load'])
})

test('C07 ACP 直接设置模型前改选，旧会话不再设置模型',async t=>{
  assert.deepEqual(await acpSettings(t,'session/load',{gemini:false}),['initialize','session/load'])
})

for(const configOption of [false,true]) {
  const method=configOption?'session/set_config_option':'session/set_model'
  test('C07 ACP 等待模式应答时改选，旧会话不再发送 '+method,async t=>{
    assert.deepEqual(await acpSettings(t,'session/set_mode',{configOption}),['initialize','session/load','session/set_mode'])
  })
  test('C07 ACP 新会话正常设置模式及模型 '+method,async t=>{
    assert.deepEqual(await acpSettings(t,'new',{configOption}),['initialize','session/new','session/set_mode',method,'session/prompt'])
  })
}

test('B02 ACP 恢复原会话仅接收发题后的正文，历史回放和重复终态不重发',async t=>{
  const port=fixture(t,'Antigravity')
  port.run.session='offline'
  port.child.stdin.removeAllListeners('data')
  const sent:string[]=[]
  port.child.stdin.on('data',chunk=>{
    const {method,id}=JSON.parse(String(chunk))
    sent.push(method)
    if(method==='initialize')port.send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true},
      agentInfo:{name:'Antigravity ACP Server',version:'1.0'}}})
    if(method==='session/load') {
      port.text()
      port.send({id,result:{}})
      port.text()
    }
    if(method==='session/prompt') {
      port.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'当前回答'}})
      port.send({id,result:{stopReason:'end_turn'}})
      port.send({id,result:{stopReason:'max_tokens'}})
    }
  })
  await projectTurn(port.run)
  assert.deepEqual(sent,['initialize','session/load','session/prompt'])
  assert.deepEqual(port.texts,['当前回答'])
})

test('B01 恢复 Codex 线程时已知历史回合号不能用作新回合号',async t=>{
  const port=fixture(t,'Codex','staleTurn')
  port.run.session='thread'
  const rejected=assert.rejects(projectTurn(port.run),unknown)
  await tick()
  port.text()
  port.end('completed')
  await rejected
  assert.deepEqual(port.texts,[])
})

test('B02 无关通知不能延长静默回收期限',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  t.mock.timers.tick(590000)
  port.send({method:'unknown',params:{threadId:'thread',turnId:'turn'}})
  const error=await elapse(port,turn,10001,t)
  assert.equal(error.reason,'timeout')
})

test('B02 核准的正文活动会延长静默期限',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  t.mock.timers.tick(590000)
  port.text()
  t.mock.timers.tick(10001)
  port.end('completed')
  await turn
})

test('B02 子进程先退出而后代持管时，留出尾帧时间后按失联回收',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const port=fixture(t)
  const turn=projectTurn(port.run).catch(error=>error)
  await tick()
  port.child.emit('exit',1)
  assert.equal(port.child.stdin.destroyed,false)
  t.mock.timers.tick(1500)
  await tick()
  const closed=port.child.stdin.destroyed
  port.child.stdout.end()
  const error=await turn
  assert.ok(closed)
  assert.equal(error.reason,'pipe')
})

test('B02 子进程先退出仍接收已写入管道的同号终态',async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  port.child.emit('exit',0)
  port.text()
  port.end('completed')
  port.child.stdout.end()
  await turn
  assert.deepEqual(port.texts,['离线回报'])
})

test('B01 ACP 配置应答指向其他会话时不得发送正文',async t=>{
  const port=fixture(t,'Antigravity')
  port.run.model='offline'
  port.child.stdin.on('data',chunk=>{
    const {id,method}=JSON.parse(String(chunk))
    if(method==='session/set_model')port.send({id,result:{sessionId:'other'}})
  })
  const rejected=assert.rejects(projectTurn(port.run),{code:'CLI_START',reason:'protocol'})
  await tick()
  port.child.stdout.end()
  await rejected
  assert.deepEqual(port.prompts,[])
})

test('B01 ACP 同一结果中携带错误不能确认完成',async t=>{
  const port=fixture(t,'Antigravity')
  const turn=projectTurn(port.run)
  await tick()
  port.text()
  port.send({id:port.prompts[0],result:{stopReason:'end_turn',error:{message:'出错'}}})
  await assert.rejects(turn,unknown)
})

test('B01 压缩启动应答指向其他线程时不得确认完成',async t=>{
  const port=fixture(t)
  port.run.prompt='/compact'
  port.child.stdin.prependListener('data',chunk=>{
    const {id,method}=JSON.parse(String(chunk))
    if(method==='thread/compact/start')port.send({id,result:{threadId:'other'}})
  })
  const rejected=assert.rejects(projectTurn(port.run),unknown)
  await tick()
  port.send(started)
  port.end('completed')
  await rejected
})

test('B02 已开始的 ACP 回合即使报超窗错误也不能绕过待核实而重发',async t=>{
  const port=fixture(t,'Antigravity')
  const turn=projectTurn(port.run)
  await tick()
  port.text()
  port.send({id:port.prompts[0],error:{code:-32603,data:{code:'context_length_exceeded'}}})
  await assert.rejects(turn,{code:'OUTCOME_UNKNOWN',reason:'rejected'})
})

test('B01 ACP 缺少已协商的 JSON-RPC 版本不能冒充终态',async t=>{
  const port=fixture(t,'Antigravity')
  const turn=projectTurn(port.run)
  await tick()
  port.text()
  port.child.stdout.write(JSON.stringify({id:port.prompts[0],result:{stopReason:'end_turn'}})+'\n')
  await assert.rejects(turn,unknown)
})

test('B01 ACP 缺少握手协议版本时不发送正文',async t=>{
  const port=fixture(t,'Antigravity')
  port.child.stdin.prependListener('data',chunk=>{
    const {id,method}=JSON.parse(String(chunk))
    if(method==='initialize')port.send({id,result:{agentInfo:{name:'Antigravity ACP Server',version:'1.0'}}})
  })
  const rejected=assert.rejects(projectTurn(port.run),{code:'CLI_START',reason:'protocol'})
  await tick()
  port.child.stdout.end()
  await rejected
  assert.deepEqual(port.prompts,[])
})

test('B01 Codex 同一批先出现协议损坏再出现正常终态时只能待核实',async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  port.send({method:'item/agentMessage/delta',params:{threadId:'thread',turnId:'turn',itemId:'item',delta:['伪造']}})
  port.end('completed')
  await assert.rejects(turn,unknown)
  assert.deepEqual(port.texts,[])
})

test('B01 Codex 未核准的启动通知不触发任何输入或命令许可',async t=>{
  const port=fixture(t,'Codex','manual')
  let asks=0
  port.run.ask=async()=>{asks++;return '允许一次'}
  const turn=projectTurn(port.run)
  await tick()
  port.send(started)
  port.send({method:'item/tool/requestUserInput',id:'ask',params:{threadId:'thread',turnId:'turn',questions:[{id:'q',question:'继续？'}]}})
  port.send({id:port.prompts[0],result:{turn:{id:'turn'}}})
  port.text()
  port.end('completed')
  await turn
  assert.equal(asks,0)
})

test('B01 Codex 终态后的同号追加应答也不能确认为已接收',async t=>{
  const port=fixture(t)
  const turn=projectTurn(port.run)
  await tick()
  port.child.stdin.prependListener('data',chunk=>{
    const {id,method}=JSON.parse(String(chunk))
    if(method==='turn/steer') {
      port.end('completed')
      port.send({id,result:{turnId:'turn'}})
    }
  })
  const checked=assert.rejects(port.run.steer!('补充'),unknown)
  await Promise.all([turn,checked])
})

test('B01 Codex 启动应答两个回合号冲突时，中断终态不能核停',async t=>{
  const port=fixture(t,'Codex','manual')
  const turn=projectTurn(port.run)
  await tick()
  port.send({id:port.prompts[0],result:{turnId:'other',turn:{id:'turn'}}})
  port.controller.abort()
  port.end('interrupted')
  await assert.rejects(turn,unknown)
  assert.deepEqual(port.stops,[])
})

test('B02 Codex 压缩开始通知嵌套线程冲突时，中断终态不能核停',async t=>{
  const port=fixture(t)
  port.run.prompt='/compact'
  const turn=projectTurn(port.run)
  await tick()
  port.send({method:'turn/started',params:{threadId:'thread',turn:{id:'turn',threadId:'other'}}})
  port.controller.abort()
  port.end('interrupted')
  await assert.rejects(turn,unknown)
  assert.deepEqual(port.stops,[])
})

test('B01 Codex 初始化缺失 userAgent 时不得建线程或投递',async t=>{
  const port=fixture(t)
  const sent:string[]=[]
  port.child.stdin.prependListener('data',chunk=>{
    const {id,method}=JSON.parse(String(chunk))
    sent.push(method)
    if(method==='initialize')port.send({id,result:{}})
  })
  const rejected=assert.rejects(projectTurn(port.run),{code:'CLI_START',reason:'protocol'})
  await tick()
  port.child.stdout.end()
  await rejected
  assert.deepEqual(sent,['initialize'])
})

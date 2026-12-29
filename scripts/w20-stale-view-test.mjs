import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {holdView} from './w20-stale-view-frame.mjs'
import {staleViewProof,viewFacts} from './w20-stale-view-proof.mjs'

/** 纯内存框架夹具。只解析严格的只读调用文本，不执行其中脚本，不加载 Electron、文件、窗口、原服务或引擎。 */
function fixture(t){
  const target={scopeId:randomUUID(),taskId:randomUUID(),version:1}
  const row={id:randomUUID(),version:1,stage:'ready',stamp:'a'.repeat(64),
    test:{source:'approved',attemptId:randomUUID(),checks:[{passed:true,observed:'字段顺序正确'}]}}
  const first={target,project:true,kind:'export',available:['return'],stamp:'b'.repeat(64),versions:[row]}
  const history={...structuredClone(row),stage:'returned',decidedAt:'原版决定'}
  const next={id:randomUUID(),version:2,stage:'testing',stamp:'c'.repeat(64),issues:[{item:'01',resolvedAt:'核对'},{item:'02'}]}
  const second={...first,available:['test'],stamp:'d'.repeat(64),versions:[history,next]}
  // 首次处理后立即移除本帧监听。嵌套调用仍命中该监听即说明可能重入，禁止继续。
  const state={reads:[],desk:first,first,second,history,next}
  const ipc={
    handleOnce(name,listener){assert.equal(name,'review-delivery');state.callback=listener},
    removeHandler(name){assert.equal(name,'review-delivery');state.callback=null}
  }
  const frame={ipc,async executeJavaScript(text){
    assert.equal(state.callback,null)
    const raw=text.match(/^window\.reviewDelivery\((.*)\)$/)?.[1]
    const command=JSON.parse(raw),{requestId}=command
    assert.deepEqual(command,{op:'read',target,requestId})
    // 旧请求与后续验二版的只读查询必须各有独立请求号，不得借重试原请求继续取答。
    assert.ok(!state.reads.includes(requestId))
    state.reads.push(requestId)
    const result={requestId,desk:structuredClone(state.desk)}
    state.edit?.(result)
    state.reply??=result
    return result
  }}
  const contents=Object.assign(new EventEmitter(),{mainFrame:frame,isDestroyed:()=>false})
  const owner={webContents:contents,isDestroyed:()=>false},profile='本批隔离目录'
  const BrowserWindow={getAllWindows:()=>[owner]},app={isPackaged:true,getPath:()=>profile}
  const wire=holdView({BrowserWindow,app},{profile,target})
  t.after(()=>wire.dispose())
  const request={op:'read',target,requestId:randomUUID()}
  const event={sender:contents,senderFrame:frame}
  /** 主动激活这一条读取。调用失败仍保留原错误，清理只负责中止未决应答。 */
  function start(command=request,from=event,...extra){
    const callback=state.callback
    state.callback=null
    const pending=callback(from,command,...extra)
    pending.catch(()=>{})
    return pending
  }
  return {state,request,event,contents,wire,start}
}

test('同窗同任务只转交一次首版只读原号，二版已核第一条后原样返回，不将旧命令投给新的查询',async t=>{
  const {state,request,wire,start}=fixture(t)
  let released=false
  const pending=start().then(reply=>{released=true;return reply})
  await wire.captured()
  assert.equal(released,false)
  assert.deepEqual(state.reads,[request.requestId])
  // 原请求指向首版。第二版第一次核验时，旧答复仍然没有交还给调用方。
  state.desk=state.second
  state.edit=()=>assert.equal(released,false)
  await wire.release()
  assert.strictEqual(await pending,state.reply)
  assert.ok(released)
  state.edit=undefined
  assert.deepEqual(await wire.evidence(),{forwarded:1,released:1,bound:true})
  await assert.rejects(wire.release(),/STALE_VIEW_PHASE/)
  assert.equal(state.reads.length,3)
})

for(const [label,edit] of [
  ['夹带审批字段',cmd=>{cmd.stamp='a'.repeat(64)}],
  ['写意图',cmd=>{cmd.op='test'}],
  ['异任务',cmd=>{cmd.target.taskId=randomUUID()}],
  ['异项目',cmd=>{cmd.target.scopeId=randomUUID()}],
  ['不同分工',cmd=>{cmd.target.version=2}],
  ['异帧',(_,event)=>{event.senderFrame={}}],
  ['异窗',(_,event)=>{event.sender={}}],
  ['非法请求号',cmd=>{cmd.requestId='无效输入'}]
])test(label+'不得转交到任何业务入口',async t=>{
  const {state,request,event,start}=fixture(t)
  const cmd=structuredClone(request)
  edit(cmd,event)
  await assert.rejects(start(cmd),/STALE_VIEW_INTERCEPT/)
  assert.equal(state.reads.length,0)
})

for(const [label,edit] of [
  ['答复错号',reply=>{reply.requestId=randomUUID()}],
  ['服务失联',reply=>{reply.error='OFFLINE'}],
  ['来源为二版补测',reply=>{reply.desk.versions[0].test.source='memory'}],
  ['首版命令不通过',reply=>{reply.desk.versions[0].test.checks[0].passed=false}],
  ['原回执缺号',reply=>{delete reply.desk.versions[0].test.attemptId}]
])test(label+'不能冒充可暂存的首版真实命令',async t=>{
  const {state,start,wire}=fixture(t)
  state.edit=edit
  await assert.rejects(start(),/STALE_VIEW_INTERCEPT/)
  await assert.rejects(wire.captured(),/STALE_VIEW_CAPTURE/)
  assert.equal(state.reads.length,1)
})

for(const [label,edit] of [
  ['首版尚未退回',state=>{state.history.stage='ready'}],
  ['更换原回执',state=>{state.history.test.attemptId=randomUUID()}],
  ['沿用取证',state=>{state.next.stamp=state.history.stamp}],
  ['提前补测',state=>{state.next.test=state.history.test}],
  ['二项都已核对',state=>{state.next.issues[1].resolvedAt='误核'}],
  ['可直接提交',state=>{state.second.available=['submit']}],
  ['重载',(_,contents)=>contents.emit('did-start-navigation')]
])test(label+'只中止本次展示，不重发',async t=>{
  const {state,wire,start,contents}=fixture(t)
  const pending=start()
  await wire.captured()
  state.desk=state.second
  edit(state,contents)
  await assert.rejects(wire.release(),/STALE_VIEW_/)
  await assert.rejects(wire.release(),/STALE_VIEW_PHASE/)
  wire.dispose()
  await assert.rejects(pending,/STALE_VIEW_INTERCEPT/)
  assert.ok(state.reads.length<=2)
})

test('释放后核对号变化仍须阻断，禁止只看版号相同',async t=>{
  const {state,wire,start}=fixture(t)
  const pending=start()
  await wire.captured()
  state.desk=state.second
  await wire.release()
  await pending
  state.second.stamp='e'.repeat(64)
  await assert.rejects(wire.evidence(),/STALE_VIEW_CHANGED/)
})

test('未读即取消时只撤销原帧临时监听',t=>{
  const {state,wire,contents}=fixture(t)
  wire.dispose()
  assert.equal(state.callback,null)
  assert.equal(contents.listenerCount('did-start-navigation'),0)
  assert.equal(state.reads.length,0)
})

test('同页导航后原帧仍在，取消未消费的读取不遗留监听',t=>{
  const {state,wire,contents}=fixture(t)
  contents.emit('did-start-navigation')
  wire.dispose()
  assert.equal(state.callback,null)
  assert.equal(state.reads.length,0)
})

test('重复唤起失效监听不得第二次读取首版',async t=>{
  const {state,wire,event,request,start}=fixture(t)
  const replay=state.callback,pending=start()
  await wire.captured()
  await assert.rejects(replay(event,request),/STALE_VIEW_ONCE/)
  assert.equal(state.reads.length,1)
  wire.dispose()
  await assert.rejects(pending,/STALE_VIEW_INTERCEPT/)
})

test('二版核权读取异常只留固定短码，不带原调用内容',async t=>{
  const {state,wire,start}=fixture(t)
  const pending=start()
  await wire.captured()
  state.edit=()=>{throw Error('模拟桥错误正文')}
  await assert.rejects(wire.release(),{message:'STALE_VIEW_BRIDGE'})
  wire.dispose()
  await assert.rejects(pending,/STALE_VIEW_INTERCEPT/)
})

/** 仅读取既有核账结构内的脱敏字段，覆盖一版已批准、二版缺测这一唯一允许的观察时刻。 */
function records(){
  const first={版:1,阶段:'已退回',决定:'首版退回',原操作:{原写入回执及后态一致:true},尝试绑定:true,
    测试来源:'工作台固定命令',测试项:1,测试观察:[{通过:true,观察:'字段顺序正确'}]}
  const next={版:2,阶段:'未测试',意见核对:['01'],测试项:0,测试观察:[],测试:null,测试开始:null,
    测试来源:null,尝试绑定:null,复核:null,提交:null,决定:null}
  const task={分工版:1,负责人不变:true,独立任职:true,尝试总数:1,未结束:0,复核次数:0,
    版本:[first,next],决定:['准备','退回','准备','核对01'].map(动作=>({动作}))}
  const auth={允许:2,拒绝:0,已领取:2,回执:2,计量数:1,模拟事件:0}
  return {task,auth,calls:{写入:1,命令启动:1,命令正常退出:1}}
}
const wire={forwarded:1,released:1,bound:true}

test('仅放行固定脱敏观察，缺字段、多字段、真实迟到误称或计数变化都拒绝',()=>{
  const value=viewFacts(records(),records(),wire)
  assert.ok(staleViewProof(value))
  assert.throws(()=>staleViewProof({...value,真实命令迟到:true}))
  for(const [key,item] of Object.entries(value)){
    const partial={...value}
    delete partial[key]
    assert.throws(()=>staleViewProof(partial))
    assert.throws(()=>staleViewProof({...value,[key]:item===true?false:item+1}))
  }
})

for(const [label,edit] of [
  ['多一次批准',data=>data.auth.允许++],
  ['多一次启动',data=>data.calls.命令启动++],
  ['多一次尝试',data=>data.task.尝试总数++],
  ['提前提交',data=>data.task.决定.push({动作:'提交'})],
  ['二版出现未通过结果',data=>data.task.版本[1].测试观察.push({通过:false})],
  ['原件未核准',data=>{data.task.版本[0].尝试绑定=false}]
])test(label+'即使前后都一样也不接受',()=>{
  const snapshot=records()
  edit(snapshot)
  assert.throws(()=>viewFacts(records(),snapshot,wire),/STALE_VIEW_COUNTS/)
  assert.throws(()=>viewFacts(snapshot,structuredClone(snapshot),wire),/STALE_VIEW_/)
})

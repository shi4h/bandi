import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate} from 'node:timers/promises'
import {Channel} from '../desktop/channel'
import {Records} from '../desktop/records'
import {ProviderInstances} from '../desktop/providers/registry'
import {questionProvider} from '../desktop/providers/questions'
import {LiveCodex} from '../desktop/providers/liveCodex'
import type {Pipe} from '../desktop/providers/codexPipe'

const meter={op:'meter',status:200,elapsedMs:100,requestBytes:100,responseBytes:120,tokens:24}

/** 仅替换专属管道。四道验证、用户普通问题和停止信号均通过真实的服务注册与受理，不开客户端。 */
function setup(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'bandi-live-test-'))
  const records=new Records(root),providers=new ProviderInstances()
  const channel=new Channel(records,questionProvider(providers,records))
  t.after(()=>{channel.close();providers.close();records.db.close();rmSync(root,{recursive:true,force:true})})
  // 模拟单向输出序列，严禁把发送题目当作守卫放行。允许在等待最终计量期间主动断管。
  const frames:object[]=[],commands:object[]=[]
  const transport={changed:false,closed:false}
  let pending:((frame:object)=>void)|undefined
  const pipe:Pipe={current:()=>!transport.changed&&!transport.closed,
    write:frame=>{commands.push(frame)},
    next:async()=>frames.shift()??new Promise(resolve=>{pending=resolve}),
    close:()=>{transport.closed=true;pending?.({op:'blocked'})}}
  const driver=new LiveCodex(records,providers,()=>pipe,()=>{})
  const {scopeId,chatId,permission,skillRevision}=records.locate()
  // 使用真实临时库和同一视图确认，未知状态要同时检查调用次数、正文和是否清稿。
  records.db.prepare("UPDATE chats SET body='虚构问答' WHERE id=?").run(chatId)
  const view={scopeId,chatId,viewId:randomUUID(),revision:0}
  channel.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  const check=()=>channel.handle({...view,op:'chat.check',requestId:randomUUID(),permission,skillRevision})
  const send=(reviewId:string)=>channel.handle({...view,op:'chat.send',requestId:randomUUID(),reviewId})
  const history=()=>channel.handle({...view,revision:1,op:'chat.history',requestId:randomUUID()}).history!.items[0]
  const stop=(attemptId:string)=>channel.handle({...view,revision:1,op:'chat.stopTracking',requestId:randomUUID(),attemptId})
  return {records,driver,commands,frames,transport,check,send,history,stop}
}

/** 单批依次放入四组原生挑战与数字计量。错误包不能由历史通过项补齐。 */
function observations() {
  const binding={runId:randomBytes(12).toString('hex'),verifiedAt:Date.now(),
    checks:{E01:true,E02:true,E03:true,E04:true},version:'0.180.0',policy:'P1-CDX-LOCAL-01',
    profile:'CDX-local-projection-http-01'}
  const frames=Array.from({length:4},()=>[{op:'guard',id:randomBytes(16).toString('hex')},meter]).flat()
  return {binding,frames:[...frames,{op:'ready',binding}] as object[]}
}

/** 只有点击一次验证才发起四题，再次点击或反复查询禁止额外放行。 */
async function verify(h:ReturnType<typeof setup>,batch=observations()) {
  h.frames.push(...batch.frames)
  assert.equal(h.driver.status(true).state,'checking')
  assert.equal(h.driver.status(true).state,'checking')
  await setImmediate()
  return h.driver.status().state
}

test('缺证、混入本机演练、数字冒充真值、过期、重复守卫均不得开放',async t=>{
  for (const reason of ['version','check','expired','duplicate','delta']) {
    const h=setup(t),batch=observations()
    assert.equal(h.check().review?.delivery,undefined)
    assert.deepEqual(h.commands,[])
    if (reason==='version') batch.binding.version='模拟'
    if (reason==='check') Object.assign(batch.binding.checks,{E03:1})
    if (reason==='expired') batch.binding.verifiedAt-=120001
    // 按实际挑战编号与阶段校验，不允许多题共享一次决定或把验证片段误作用户问题。
    if (reason==='duplicate') batch.frames[2]=batch.frames[0]
    if (reason==='delta') batch.frames[1]={op:'delta',text:'预检'}
    assert.equal(await verify(h,batch),'blocked')
    assert.equal(h.check().snapshot?.draft.body,'虚构问答')
    assert.ok(h.transport.closed)
  }
})

test('核对后墙钟仍在允许范围但单调时钟到期，不受理或续期',async t=>{
  const h=setup(t),batch=observations()
  batch.binding.verifiedAt-=15000
  let monotonic=performance.now()
  t.mock.method(performance,'now',()=>monotonic)
  assert.equal(await verify(h,batch),'ready')
  const review=h.check().review!.delivery!
  // 模拟第三方验证已用十五秒，回拨后墙钟仍有效。轮询不能从此刻另加两分钟，按原剩余时间截止。
  monotonic+=100000
  assert.equal(h.driver.status().state,'ready')
  monotonic+=5000
  assert.equal(h.driver.status().state,'idle')
  assert.equal(h.send(review.id).accepted,undefined)
  // 不生成待核实尝试，不通知真实目标，不重复挑战；本题可继续作为草稿编辑。
  assert.equal(h.commands.length,5)
  assert.equal(h.records.locate().pending,0)
  assert.equal(h.records.locate().draft.body,'虚构问答')
  assert.ok(h.transport.closed)
})

test('核对后变更配置或任职须保稿且不领取普通题',async t=>{
  for (const reason of ['config','permission']) {
    const h=setup(t)
    assert.equal(await verify(h),'ready')
    const review=h.check().review!.delivery!
    if (reason==='config') h.transport.changed=true
    else h.records.db.exec('UPDATE posts SET permission=permission+1')
    // 读到换任或文件身份已变化后，不能用可用状态缓存完成原受理。
    const sent=h.send(review.id)
    assert.equal(sent.accepted,undefined)
    assert.equal(h.records.locate().draft.body,'虚构问答')
    assert.equal(h.commands.length,5)
    assert.equal(h.records.locate().pending,0)
  }
})

test('核验后仅放行一次用户题，真实增量与终态一致才显示完成，迟到停止无效',async t=>{
  const h=setup(t)
  assert.equal(await verify(h),'ready')
  h.frames.push({op:'guard',id:'a'.repeat(32)},{op:'delta',text:'已收到'},meter,
    {op:'answer',answer:{text:'已收到虚构题',citations:[]}})
  assert.equal(h.send(h.check().review!.delivery!.id).accepted,1)
  await setImmediate()
  const item=h.history()
  assert.equal(item.seq,2)
  assert.equal(item.text,'已收到虚构题')
  assert.equal(item.state,'completed')
  h.stop(item.attemptId)
  assert.equal(h.history().state,'completed')
  assert.equal(h.commands.length,7)
})

test('同一尝试停止跟踪后保留前缀，拒绝错号、重复、迟到与自动重发',async t=>{
  const h=setup(t)
  await verify(h)
  h.frames.push({op:'guard',id:'e'.repeat(32)},{op:'delta',text:'首段'})
  h.send(h.check().review!.delivery!.id)
  await setImmediate()
  const item=h.history()
  h.stop(randomUUID())
  assert.equal(h.history().state,'running')
  h.stop(item.attemptId)
  h.stop(item.attemptId)
  await setImmediate()
  // 只撤销本地跟踪，不据此交付结果、放开同题或重用临时通道。
  assert.equal(h.history().text,'首段')
  assert.equal(h.history().state,'unknown')
  assert.equal(h.records.locate().pending,1)
  assert.equal(h.driver.status().state,'blocked')
  assert.equal(h.commands.length,7)
  assert.ok(h.transport.closed)
})

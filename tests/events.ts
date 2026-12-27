import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mergeEvent,observeAttempt} from '../desktop/events'

// 下列均为虚构的本地事件序列。不创建执行记录、外部线程或模型请求。
const owner={scopeId:'个人',chatId:'甲',requestId:'请求一',attemptId:'尝试一'}
const first={...owner,kind:'delta',seq:1,text:'原计划'}
const second={...owner,kind:'delta',seq:2,text:' 6 月 18 日'}
const end={...owner,kind:'finished',seq:3,state:'completed'}
const snapshot={...owner,kind:'snapshot',seq:2,text:first.text+second.text,state:'running'}

test('CHAT-03 离线 · 切换对话、异域和陌生尝试都不能改变原视图',()=>{
  const a=Object.freeze(observeAttempt(owner))
  const b=observeAttempt({...owner,chatId:'乙'})
  assert.equal(mergeEvent(b,first),b)
  // 各个归属字段分别构造不匹配，防止只比较聊天或尝试标识。
  for (const field of Object.keys(owner)) {
    assert.equal(mergeEvent(a,{...first,[field]:'其他'}),a)
    assert.equal(mergeEvent(a,{...snapshot,[field]:'其他'}),a)
  }
  assert.equal(mergeEvent(a,first).text,'原计划')
  assert.throws(()=>observeAttempt({...owner,scopeId:''}))
})

test('CHAT-03 离线 · 重复、非法和迟到事件不改变已确认文本或终态',()=>{
  const start=observeAttempt(owner)
  for (const seq of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(mergeEvent(start,{...first,seq}),start)
  }
  assert.equal(mergeEvent(start,{...first,command:'不允许的附加字段'}),start)
  const one=mergeEvent(start,first)
  assert.equal(mergeEvent(one,{...first,text:'重复'}),one)
  // 连续增量与窗口重载后的全量恢复必须收敛，终态不能被更新序号翻转。
  const done=mergeEvent(mergeEvent(one,second),end)
  assert.equal(done.text,snapshot.text)
  assert.equal(done.state,'completed')
  const restored=mergeEvent(start,{...snapshot,seq:3,state:'completed'})
  assert.deepEqual(restored,done)
  for (const late of [first,{...second,seq:4},{...end,seq:5,state:'failed'},{...snapshot,seq:6}])
    assert.equal(mergeEvent(done,late),done)
})

test('CHAT-03 离线 · 序号缺口暂停归并，补齐至最高已见序号才可继续',()=>{
  const one=mergeEvent(observeAttempt(owner),first)
  const gap=mergeEvent(one,{...second,seq:3})
  assert.equal(gap.state,'unknown')
  assert.equal(gap.seq,1)
  assert.equal(gap.text,first.text)
  // 旧快照、迟到片段与缺少前文的终态均不能结算。
  assert.equal(mergeEvent(gap,second),gap)
  const waiting=mergeEvent(gap,{...end,seq:4})
  assert.equal(waiting.requiredSeq,4)
  assert.equal(mergeEvent(waiting,{...snapshot,seq:3}),waiting)
  assert.equal(mergeEvent(waiting,{...snapshot,seq:4,text:'冲突原文'}),waiting)
  // 取得同一尝试的连续正文后，增量仅接在快照之后。
  const resumed=mergeEvent(waiting,{...snapshot,seq:4})
  assert.equal(resumed.state,'running')
  assert.equal(resumed.requiredSeq,undefined)
  assert.equal(mergeEvent(resumed,{...second,seq:5,text:'。'}).text,snapshot.text+'。')
})

test('CHAT-03 离线 · 失联和未知回执不自动判失败或完成，重载后仍待核实',()=>{
  const one=mergeEvent(observeAttempt(owner),first)
  const offline=mergeEvent(one,{...owner,kind:'offline'})
  assert.equal(offline.state,'unknown')
  assert.equal(offline.seq,1)
  // 失联时迟到的完成通知不证明完整结果，核对快照仍未知时继续保留。
  const pending=mergeEvent(offline,end)
  assert.equal(pending.state,'unknown')
  const restored=mergeEvent(pending,{...snapshot,seq:3,state:'unknown'})
  assert.equal(restored.text,snapshot.text)
  assert.equal(restored.state,'unknown')
  assert.equal(mergeEvent(restored,{...snapshot,seq:3,state:'completed'}),restored)
  // 服务报告未知与视图断线不同，前者拥有真实事件序号。
  const unknown=mergeEvent(one,{...owner,kind:'unknown',seq:2})
  assert.equal(unknown.seq,2)
  assert.equal(unknown.state,'unknown')
  assert.equal(mergeEvent(unknown,{...snapshot,seq:3,state:'completed'}).state,'completed')
})

test('CHAT-03 离线 · 失败和停止保留已收片段，无正文不能冒充成功',()=>{
  const start=observeAttempt(owner)
  assert.equal(mergeEvent(start,{...end,seq:1}).state,'unknown')
  for (const state of ['failed','stopped']) {
    const result=mergeEvent(mergeEvent(start,first),{...end,seq:2,state,reason:'测试中止'})
    assert.equal(result.state,state)
    assert.equal(result.text,first.text)
    if (state==='failed') assert.equal(result.reason,'测试中止')
    assert.equal(mergeEvent(result,end),result)
  }
})

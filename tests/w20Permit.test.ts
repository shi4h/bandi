import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fixture} from './w20DocumentFixture'
import {sameQuestionPermit} from '../src/OrganizationQuestion'
import {permitOpen,watchPermitDeadline} from '../src/usePermitDeadline'
import {localTaskHint} from '../src/TaskPanel'

test('任职问答仅同票原文允许保留勾选，旧确认不带给不同题号、截止时间或新规则',()=>{
  const first={state:'ready',ticket:'本次',question:'虚构问题',excerpts:['资料甲','资料乙'],expiresAt:3000} as const
  const original={...first,excerpts:[...first.excerpts]}
  assert.ok(sameQuestionPermit(original,structuredClone(original),2999))
  // 第七候选在同面板复用过期的勾选。即使新票给出了相同文字，也只能以本轮本人明确核对为准。
  assert.ok(!sameQuestionPermit(undefined,original,1))
  assert.ok(!sameQuestionPermit(original,original,3000))
  assert.ok(!sameQuestionPermit(original,{state:'expired'},1))
  assert.ok(!sameQuestionPermit(original,{state:'blocked'},1))
  for(const update of [{ticket:'另一次'},{expiresAt:3100},{question:'不同问题'},{excerpts:['资料甲']},
    {excerpts:['资料乙','资料甲']},{excerpts:['资料甲','资料丙']},{excerpts:[]}]){
    assert.ok(!sameQuestionPermit(original,{...original,...update},1))
  }
})

test('真实截止点含边界，到期后一次切窗、显示和计时器不能重复撤下或续期',t=>{
  const events={window:new EventTarget(),document:new EventTarget()}
  const times:number[]=[]
  t.mock.timers.enable({apis:['Date','setTimeout'],now:9000})
  const stop=watchPermitDeadline(10000,value=>times.push(value),events)
  t.mock.timers.tick(999)
  events.window.dispatchEvent(new Event('focus'))
  assert.equal(permitOpen(10000),true)
  assert.deepEqual(times,[])
  // 此时实际时钟已走到期限，模拟休眠导致原回调尚未执行。恢复应先消除旧资格。
  t.mock.timers.setTime(10000)
  assert.equal(permitOpen(10000),false)
  events.document.dispatchEvent(new Event('visibilitychange'))
  events.window.dispatchEvent(new Event('pageshow'))
  t.mock.timers.tick(5000)
  stop()
  assert.deepEqual(times,[10000])
})

test('回拨后单调时钟到期，原核对页的多次切回不延长期限',t=>{
  const events={window:new EventTarget(),document:new EventTarget()}
  const times:number[]=[]
  let monotonic=3000
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000})
  t.mock.method(performance,'now',()=>monotonic)
  const stop=watchPermitDeadline(11000,value=>times.push(value),events)
  // 系统时间只前进两百毫秒。页面切回来也应保留首次得到的一秒剩余时间。
  monotonic+=900
  t.mock.timers.tick(200)
  events.window.dispatchEvent(new Event('focus'))
  assert.deepEqual(times,[])
  monotonic+=100
  events.document.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(times,[11000])
  stop()
})

test('五分钟导出预览跨多次唤醒不提前撤下，截止点只处理一次',t=>{
  const events={window:new EventTarget(),document:new EventTarget()}
  const times:number[]=[]
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000})
  const stop=watchPermitDeadline(310000,value=>times.push(value),events)
  // 分段走过两次单次唤醒上限，不能把两分钟当作全部业务期限。
  for(const step of [120000,120000,59999])t.mock.timers.tick(step)
  assert.deepEqual(times,[])
  t.mock.timers.tick(1)
  events.window.dispatchEvent(new Event('focus'))
  assert.deepEqual(times,[310000])
  stop()
})

test('静置到期、卸载后不回调、异常期限不放行',t=>{
  const events={window:new EventTarget(),document:new EventTarget()}
  const times:number[]=[]
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000})
  const remove=watchPermitDeadline(1200,value=>times.push(value),events)
  remove()
  const end=watchPermitDeadline(1400,value=>times.push(value),events)
  t.mock.timers.tick(400)
  assert.deepEqual(times,[1400])
  end()
  // 不接受缺时刻、非整数、无限期或过去的时间，不能只看有无核对号。
  for(const time of [undefined,0,1400,1400.5,NaN,Infinity])assert.equal(permitOpen(time),false)
})

for(const reason of ['sources','engine'] as const)test('文档仅本地时区分限制，不重复验证 '+reason,async t=>{
  const h=await fixture(t)
  await h.s.verify()
  const quick=h.status().status?.quick
  assert.ok(quick)
  const {revision,goal,criteria,owner}=quick
  const input={attemptId:h.attemptId,revision,goal,criteria,owner,
    engine:reason==='engine'?'Antigravity':'Codex',indices:reason==='sources'?[]:quick.indices}
  // 引擎已通过独立四证仍不能为另一个账号或无资料草稿代建任务；回看时不应再建议付费验证。
  const status=h.s.api.handle({...h.s.action('task.prepare'),input}).status
  assert.ok(status?.draft)
  assert.equal(status.localOnly,reason)
  assert.equal(status.offer,undefined)
  assert.equal(h.status().status?.localOnly,reason)
  assert.equal(h.calls(),0)
  assert.match(localTaskHint(status.localOnly,true),reason==='engine'?/文档生成仅支持 Codex/:/未选引用原文/)
  assert.match(localTaskHint('sources',false),/原答复没有引用资料/)
})

test('文档快捷、已保存和原件核对三处只借原批到期时刻，截止时不能生成或丢稿',async t=>{
  const h=await fixture(t)
  const {document,api,action}=h.s
  await h.s.verify()
  const clock=document.status().expiresAt
  assert.ok(clock&&Number.isSafeInteger(clock)&&clock>Date.now())
  const status=h.status().status
  assert.equal(status?.offer?.expiresAt,clock)
  // 现成提议仍须显式保存。准备、重选都不能重新领取两分钟，更不可以借来个人问答资格。
  const quick=status?.quick
  assert.ok(quick)
  const {revision,goal,criteria,indices,owner,engine}=quick
  const input={revision,goal,criteria,indices,owner,engine,attemptId:h.attemptId}
  const saved=api.handle({...action('task.prepare'),input}).status
  assert.equal(saved?.offer?.expiresAt,clock)
  const target={attemptId:h.attemptId,revision:1}
  const ticket=api.handle({...action('task.review'),input:target},h.paths).status?.offer
  assert.ok(ticket?.reviewId&&ticket.expiresAt===clock)
  // 仅在本进程的虚构内存守卫中推进时间。实窗另以真实时钟等待，不拿模拟计时算产品通过。
  t.mock.method(Date,'now',()=>clock)
  const send={...action('task.confirm'),input:{...target,reviewId:ticket.reviewId}}
  assert.equal((await api.receive(send)).error,'CAPABILITY_UNVERIFIED')
  assert.equal(h.status().status?.offer,undefined)
  assert.deepEqual(h.status().status?.draft,saved?.draft)
  assert.equal(h.calls(),0)
})

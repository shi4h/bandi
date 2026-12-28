import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {history} from '../desktop/authRecords'
import {scopeOf} from '../desktop/orgRecords'
import {assess} from '../desktop/admission'
import {after,decide,desk,harness,prior} from './authHarness'

for (const timing of ['批准前','领取前','系统回拨']) {
  test(timing+'超出许可时间立即失效，重读不能延长期限',async t=>{
    const h=harness(t),original=h.read(),message=decide(original)
    assert.deepEqual(h.read(),original)
    if (timing==='领取前') desk(h.send(message))
    h.move(timing==='系统回拨'?-30000:600000)
    if (timing==='领取前') await h.starts.shift()!()
    else assert.equal(h.send(message).error,'REVISION_CONFLICT')
    const row=h.read().entries[0]
    assert.equal(row.expiresAt,original.entries[0].expiresAt)
    assert.equal(row.state,'expired')
    assert.equal(row.receiptId,undefined)
    assert.equal(h.contents(),prior)
  })
}

test('离开项目与回到同一任务均不能复用原核对页，另一窗口仍可在原现场拒绝',t=>{
  const h=harness(t),main=h.windows[0],old=decide(h.read()),side=decide(h.read(true),false)
  const leave=h.send({op:'leave',scopeId:h.key.scopeId,requestId:randomUUID()})
  assert.equal(leave.error,undefined)
  assert.equal(h.send(old).error,'SCOPE_DENIED')
  assert.equal(h.send({op:'read',target:h.key,requestId:randomUUID()}).error,'SCOPE_DENIED')
  assert.ok(main.handle({op:'open',requestId:randomUUID()}).view)
  assert.equal(h.send(old).error,'SCOPE_DENIED')
  main.handle({op:'visit',targetId:h.key.scopeId,requestId:randomUUID()})
  assert.equal(h.send(old).error,'REVISION_CONFLICT')
  assert.equal(desk(h.send(side,true)).entries[0].state,'denied')
  assert.equal(h.contents(),prior)
})

test('仅建议与无可用引擎不提供直接操作，伪造动作、命令、外发和回执都没有副作用',t=>{
  const h=harness(t),view=h.read()
  const {scopeId}=h.key
  for (const engine of ['Codex','Antigravity'] as const) {
    const checks=assess({engine,scopeId})
    assert.equal(checks.allowed,false)
    // 即使引擎附带看似有效的编号和命令，宿主也没有让它消费用户许可或打开任意外发的接口。
    for (const op of ['request_action','action_result','execute','send','terminal','approve'])
      assert.equal(h.send({op,engine,target:h.key,requestId:randomUUID()}).error,'INVALID_REQUEST')
  }
  for (const field of ['program','args','patch','path','cwd','command','engine','secondary','expiresAt','endpoint','result'])
    assert.equal(h.send({...decide(view),[field]:'测试字段'}).error,'INVALID_REQUEST')
  for (const key of ['scopeId','taskId','stepId','version']) {
    const target={...h.key,[key]:key==='version'?2:randomUUID()}
    const reply=h.send({...decide(view),target})
    assert.ok(reply.error&&!reply.desk)
  }
  assert.equal(h.starts.length,0)
  assert.equal(h.contents(),prior)
  assert.deepEqual(h.read(),view)
  assert.equal(h.db.prepare('SELECT 1 FROM auth_decisions').get(),undefined)
})

test('配置在本人同意后改变，当前尝试失去原许可且不能再读操作详情',async t=>{
  const h=harness(t)
  desk(h.send(decide(h.read())))
  const {resourceId,postId,scopeId}=history(h.db,h.key)[0].context
  const answer=h.windows[0].handle({op:'configure',requestId:randomUUID(),scopeId,
    revision:scopeOf(h.db,scopeId).revision,postId,resources:[resourceId],engine:'Antigravity',skills:['项目跟进']})
  assert.equal(answer.error,undefined)
  await h.starts.shift()!()
  assert.equal(history(h.db,h.key)[0].state,'expired')
  const reply=h.send({op:'read',target:h.key,requestId:randomUUID()})
  assert.ok(reply.error&&!reply.desk)
  assert.equal(h.contents(),prior)
})

test('程序身份无法核实时仍可核对原写入并独立撤销，不尝试运行替代程序',async t=>{
  const h=harness(t)
  const applied=await h.execute()
  const stat=fs.lstatSync
  // 仅替换本测试进程对程序身份的读取结果，不触碰真实 Electron、系统配置或文件。
  t.mock.method(fs,'lstatSync',(path:fs.PathLike,options?:fs.StatSyncOptions)=>{
    if (path===process.execPath) throw Error('未核实')
    return stat(path,options)
  })
  const current=h.read()
  assert.deepEqual(current.available,['undo'])
  assert.match(current.notice,/程序暂不可用/)
  assert.equal(h.send({op:'propose',kind:'command',target:h.key,requestId:randomUUID(),stamp:applied.stamp}).error,'REVISION_CONFLICT')
  await h.execute(h.propose('undo'))
  assert.equal(h.contents(),prior)
})

for (const approved of [false,true]) {
  test('重开后'+(approved?'已批准未领取':'待授权')+'的旧申请作废，旧回调不能补发',async t=>{
    const h=harness(t),message=decide(h.read())
    if (approved) desk(h.send(message))
    h.reopen()
    await h.starts.shift()?.()
    const current=h.read()
    assert.equal(current.entries[0].state,'expired')
    assert.deepEqual(current.available,[])
    const reply=h.send(message)
    if (approved) assert.equal(desk(reply).entries[0].state,'expired')
    else assert.equal(reply.error,'REVISION_CONFLICT')
    assert.equal(h.contents(),prior)
    assert.equal(h.starts.length,0)
  })
}

test('写入已经成功，关闭重开仍只读展示独立回执，未领取的测试不会启动',async t=>{
  const h=harness(t)
  const write=(await h.execute()).entries[0]
  desk(h.send(decide(h.propose('command'))))
  h.reopen()
  await h.starts.shift()!()
  const view=h.read()
  assert.deepEqual(view.entries[0],write)
  assert.equal(view.entries[1].state,'expired')
  assert.deepEqual(view.available,[])
  assert.equal(h.contents(),after)
})

test('原写入的效果记录损坏时，工作卡和详情都待核实且不开放后续动作',async t=>{
  const h=harness(t)
  const write=(await h.execute()).entries[0]
  // 只在此全新库模拟回执与原动作印记不符，不改变正向写入已经实际发生的事实。
  h.db.prepare("UPDATE auth_results SET result=json_set(result,'$.stamp','不匹配') WHERE id=?").run(write.receiptId!)
  const current=h.read()
  assert.equal(current.entries[0].state,'unknown')
  assert.ok(!current.entries[0].receiptId&&!current.entries[0].output)
  assert.deepEqual(current.available,[])
  const card=h.windows[0].handle({op:'visit',requestId:randomUUID(),targetId:h.key.scopeId}).view!.cards[0]
  assert.equal(card.steps[0].approval,'结果待核实')
  assert.equal(h.contents(),after)
})

test('命令确已运行但结果保存失败，重开两次保持待核实，不得重提或撤销',async t=>{
  const h=harness(t)
  await h.execute()
  const command=h.propose('command'),approved=decide(command)
  desk(h.send(approved))
  // 此触发器只在本例新库拦截第二份回执写入，验证事务回滚后不会遗留成功态或新建另一条操作。
  h.db.exec("CREATE TRIGGER lose_result BEFORE INSERT ON auth_results BEGIN SELECT RAISE(ABORT,'测试回执丢失'); END")
  await h.starts.shift()!()
  for (let index=0;index<3;index++) {
    if (index) h.reopen()
    const current=desk(h.send(approved)),row=current.entries[1]
    assert.equal(row.state,'unknown')
    assert.ok(row.consumedAt&&!row.receiptId)
    assert.deepEqual(current.available,[])
    assert.equal(h.starts.length,0)
    assert.equal(h.db.prepare('SELECT count(*) n FROM auth_results').get()?.n,1)
    assert.equal(h.contents(),after)
  }
})

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {Delivery,type Job,type Transport} from '../desktop/delivery'
import {beginHistory,historyPage,recordEvent} from '../desktop/history'
import type {PreparedInput} from '../desktop/input'
import {textInput} from '../desktop/readonly'
import {Records} from '../desktop/records'

/** 每例只开全新临时库，虚构适配器的调用计数不代表真实模型准入。 */
function fixture(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'bandi-delivery-'))
  const records=new Records(root)
  const delivery=new Delivery(records)
  t.after(()=>{delivery.close();if (records.db.isOpen) records.db.close()})
  return {records,root,delivery}
}

/** 按上层受理事务登记虚构问答。允许保留未提交事务来检查回滚时的投递边界。 */
function register(records:Records,index=0,commit=true) {
  const {scopeId,chats,botId,skill,permission,skillRevision}=records.locate()
  const {chatId,revision}=chats[index]
  const job:Job={scopeId,chatId,requestId:randomUUID(),attemptId:randomUUID()}
  const input:PreparedInput={scopeId,chatId,botId,skill,permission,skillRevision,revision,
    engine:'Codex',question:'核对样本'+index,sources:[{id:randomUUID(),name:'模拟.md',location:'整个文件',
      version:'样本一',parts:[{text:'仅供选区核对'+index,location:'第 1 段'}]}]}
  // 模拟受理成功但尚未调用，测试仅在本地内存传递选区。
  records.db.exec('BEGIN')
  records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(job.attemptId,scopeId,chatId)
  beginHistory(records.db,job,input,{profileRef:'模拟配置',policyRevision:'1',clientVersion:'样本',model:'模拟模型'})
  if (commit) records.db.exec('COMMIT')
  return {job,input}
}

/** 受控返回增量与终态，模拟页面切换或关闭后适配器仍有迟到消息。 */
function stub() {
  const packets:Parameters<Transport>[0][]=[]
  let append:Parameters<Transport>[1]
  let settle:(answer:Awaited<ReturnType<Transport>>)=>void
  const send:Transport=(packet,emit)=>new Promise(resolve=>{
    packets.push(packet)
    append=emit
    settle=resolve
  })
  return {packets,send,emit:(text:string)=>append(text),finish:(text:string,citations=[1])=>settle({text,citations})}
}

test('Mac 主动停止本机问答后保留前缀，回收期间拒绝迟到片段，结束后可以在原会话继续发送',async t=>{
  const {records,delivery}=fixture(t),first=register(records),client=stub()
  records.personalDefault='Codex'
  delivery.start(first.job,first.input,client.send)
  client.emit('已有片段')
  delivery.stop(first.job,first.job.attemptId)
  assert.equal(records.locate(first.job).pending,1)
  client.emit('迟到片段')
  client.finish('已有片段迟到片段')
  await tick()
  const item=delivery.page(first.job).items[0]
  assert.deepEqual([item.state,item.text,item.sources],['stopped','已有片段',[]])
  assert.equal(records.locate(first.job).pending,0)
  const next=register(records)
  delivery.start(next.job,next.input,async()=>({text:'新答复',citations:[1]}))
  delivery.stop(first.job,first.job.attemptId)
  await tick()
  assert.deepEqual(delivery.page(next.job).items.map(row=>row.state),['stopped','completed'])
  assert.equal(client.packets.length,1)
})

test('Mac 旧版已领取的 CLI 待核实记录可另发新题，原始状态保留，运行中和其他配置继续占用',async t=>{
  const {records,delivery}=fixture(t),{job,input}=register(records),client=stub()
  // 显式构造 Mac 专用服务的当前选择。只有历史的同名标记不足以让其他平台释放未知占用。
  records.personalDefault='Codex'
  records.db.prepare("UPDATE chat_history SET profileRef='cli-Codex',policyRevision='mac-cli-1' WHERE attemptId=?").run(job.attemptId)
  delivery.start(job,input,client.send)
  assert.equal(records.locate(job).pending,1)
  // 旧版主动停止留下的是 unknown，和新版本意外断管的状态相同。
  delivery.close()
  const state=records.locate(job)
  assert.equal(state.pending,0)
  assert.equal(historyPage(records.db,job).items[0].state,'unknown')
  assert.equal(records.db.prepare('SELECT calls FROM attempts WHERE id=?').get(job.attemptId)?.calls,1)
  records.db.prepare("UPDATE chat_history SET profileRef='其他配置' WHERE attemptId=?").run(job.attemptId)
  assert.equal(records.locate(job).pending,1)
})

test('CHAT-03 同一受理只领取一次，两聊天交错投递按原范围写入且只传选区',async t=>{
  const {records,delivery}=fixture(t)
  const a=register(records),b=register(records,1)
  const first=stub(),second=stub()
  const observer=new Delivery(records)
  // 跨聊天、请求或篡改原输入均不能借助已受理状态启动调用。
  assert.throws(()=>delivery.start(a.job,b.input,first.send),/SCOPE_DENIED/)
  assert.throws(()=>delivery.start({...a.job,requestId:randomUUID()},a.input,first.send),/SCOPE_DENIED/)
  const part=a.input.sources[0].parts[0],original=part.text
  part.text='替换资料'
  assert.throws(()=>delivery.start(a.job,a.input,first.send),/INPUT_MISMATCH/)
  // 正确输入首次领取后，原实例和同库另一实例重复调用均无效。
  part.text=original
  delivery.start(a.job,a.input,first.send)
  observer.start(a.job,a.input,first.send)
  delivery.start(a.job,a.input,first.send)
  delivery.start(b.job,b.input,second.send)
  // 仅投递持有者知道原尝试仍在运行，其他读者不能据数据库字段下结论。
  assert.deepEqual(first.packets,[textInput(a.input)])
  assert.deepEqual(second.packets,[textInput(b.input)])
  assert.equal(observer.page(a.job).items[0].state,'unknown')
  assert.equal(historyPage(records.db,a.job).items[0].state,'unknown')
  // 切换聊天不改变固定回调，后一条回答可以先完成。
  first.emit('冲')
  second.finish('另一聊天')
  await tick()
  assert.equal(delivery.page(b.job).items[0].text,'另一聊天')
  assert.equal(delivery.page(a.job).items[0].state,'running')
  // 完成回复携带已核对的本地引用，迟到片段和重复启动不能改变终态。
  first.emit('突')
  first.finish('冲突待确认')
  await tick()
  first.emit('迟到')
  delivery.start(a.job,a.input,first.send)
  const item=delivery.page(a.job).items[0]
  assert.deepEqual([item.state,item.seq,item.text,item.sources[0].location],['completed',3,'冲突待确认','第 1 段'])
  assert.equal(records.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,2)
  assert.equal(first.packets.length,1)
  assert.ok(!JSON.stringify(records.db.prepare('SELECT * FROM chat_history').all()).includes(original))
})

test('CHAT-03 领取时到期仅原输入可记零调用失败，重复过期请求不能覆盖在途调用',async t=>{
  const {records,delivery}=fixture(t)
  const a=register(records),b=register(records,1)
  const adapter=stub()
  const expiresAt=Date.now()+5000
  delivery.start(b.job,b.input,adapter.send,expiresAt)
  // 固定在到期的同一毫秒，不用睡眠制造时序。复制内容没有原受理凭据，不能提前结束。
  t.mock.method(Date,'now',()=>expiresAt)
  delivery.start(a.job,structuredClone(a.input),adapter.send,expiresAt)
  assert.equal(delivery.page(a.job).items[0].state,'unknown')
  assert.equal(records.locate(a.job).pending,1)
  // 仅原受理能登记未启动。即使再传更晚的截止时间也不能复活已结束的尝试。
  delivery.start(a.job,a.input,adapter.send,expiresAt)
  delivery.start(a.job,a.input,adapter.send,expiresAt+1000)
  const item=delivery.page(a.job).items[0]
  assert.deepEqual([item.state,item.reason,item.seq,records.locate(a.job).pending],
    ['failed','问答验证已过期，未启动模型',1,0])
  assert.equal(records.db.prepare('SELECT calls FROM attempts WHERE id=?').get(a.job.attemptId)?.calls,0)
  // 早于到期已领取的调用仍归原尝试，可以继续接收已发出请求的结果。
  delivery.start(b.job,b.input,adapter.send,expiresAt)
  assert.equal(delivery.page(b.job).items[0].state,'running')
  assert.deepEqual(adapter.packets,[textInput(b.input)])
  adapter.finish('正常结束')
  await tick()
  assert.equal(delivery.page(b.job).items[0].state,'completed')
})

test('CHAT-03 仅明确失败允许结束占用，失联、引用错误、正文冲突一律保留片段待核实',async t=>{
  for (const mode of ['失败','失联','错误引用','冲突','额外动作']) {
    const {records,delivery}=fixture(t)
    const {job,input}=register(records)
    const failed=mode==='失败'
    let calls=0
    // 原始异常不可展示，模拟额外动作也不能按普通回答接收。
    const send:Transport=async (_packet,emit)=>{
      calls++
      emit('保留')
      if (failed) throw Error('MODEL_FAILED')
      if (mode==='失联') throw Error('模拟内部信息')
      // 错误引用和正文冲突由真实历史模块检查。
      if (mode==='额外动作') return {text:'保留',citations:[1],action:'模拟动作'}
      if (mode==='冲突') return {text:'覆盖',citations:[1]}
      return {text:'保留',citations:[2]}
    }
    delivery.start(job,input,send)
    await tick()
    // 未知占用不能重发，失败也不能以同一尝试重新启动。
    delivery.start(job,input,send)
    const item=delivery.page(job).items[0]
    assert.deepEqual([calls,item.state,item.text,item.sources,records.locate(job).pending],
      [1,failed?'failed':'unknown','保留',[],failed?0:1],mode)
    assert.equal(item.reason,failed?'问答失败，已保留收到的内容':undefined)
  }
})

test('CHAT-03 完成回执落库失败时原子回滚并转为待核实，重开后保留片段和调用次数',async t=>{
  const {records,delivery,root}=fixture(t)
  const {job,input}=register(records)
  const adapter=stub()
  delivery.start(job,input,adapter.send)
  adapter.emit('片段')
  // 仅在本例临时库阻断最后一步，验证已写入的正文、引用、事件不会泄漏到提交结果。
  records.db.exec(`CREATE TEMP TRIGGER fail_finish BEFORE UPDATE OF state ON attempts
    WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'模拟终态失败'); END`)
  adapter.finish('片段和结尾')
  await tick()
  records.db.close()
  // 重新打开只读回执，原尝试即使仍有旧回调也不能再次投递。
  const back=new Records(root)
  t.after(()=>back.db.close())
  const next=new Delivery(back)
  next.start(job,input,adapter.send)
  const item=next.page(job).items[0]
  assert.deepEqual([item.text,item.state,item.sources,item.seq],['片段','unknown',[],2])
  assert.equal(back.db.prepare('SELECT calls FROM attempts').get()?.calls,1)
  assert.deepEqual(back.db.prepare('SELECT kind FROM chat_events ORDER BY seq').all().map(row=>row.kind),['delta','unknown'])
  assert.equal(adapter.packets.length,1)
})

test('CHAT-03 关闭或撤权后丢弃迟到增量和完成，已停止的尝试不被失联覆盖',async t=>{
  for (const mode of ['关闭','撤权','停止']) {
    const {records,delivery}=fixture(t)
    const {job,input}=register(records)
    const adapter=stub()
    delivery.start(job,input,adapter.send)
    adapter.emit('之前')
    // 模拟宿主停止或权限变更，服务不能再依据旧回调写入正文。
    if (mode==='关闭') delivery.close()
    if (mode==='撤权') records.db.exec('UPDATE posts SET active=0')
    if (mode==='停止') recordEvent(records,{...job,kind:'finished',state:'stopped',seq:2})
    adapter.emit('之后')
    adapter.finish('之前之后')
    await tick()
    // 直接核对状态，撤权的界面不再有权读取原聊天。
    if (mode==='撤权') assert.throws(()=>delivery.page(job),/SCOPE_DENIED/)
    const row=records.db.prepare('SELECT state,calls,text,sources FROM attempts JOIN chat_history ON id=attemptId').get()!
    assert.deepEqual({...row},{state:mode==='停止'?'stopped':'unknown',calls:1,text:'之前',sources:'[]'})
  }
})

test('CHAT-03 未提交、回滚、权限过期与重开连接均不能领取旧的零调用记录',t=>{
  const {records,delivery,root}=fixture(t)
  const rolled=register(records,0,false),adapter=stub()
  assert.throws(()=>delivery.start(rolled.job,rolled.input,adapter.send),/OUTCOME_UNKNOWN/)
  records.db.exec('ROLLBACK')
  assert.throws(()=>delivery.start(rolled.job,rolled.input,adapter.send),/SCOPE_DENIED/)
  // 码值仍为 running 不代表持有执行许可，技能变更后不可投递。
  const {job,input}=register(records)
  records.db.exec('UPDATE skills SET revision=2')
  assert.throws(()=>delivery.start(job,input,adapter.send),/SCOPE_DENIED/)
  records.db.exec('UPDATE skills SET revision=1')
  records.db.close()
  // 即使进程中还保留旧输入，重开的连接没有受理时的临时凭据。
  const back=new Records(root)
  t.after(()=>back.db.close())
  const next=new Delivery(back)
  next.start(job,input,adapter.send)
  assert.equal(next.page(job).items[0].state,'unknown')
  assert.equal(back.db.prepare('SELECT calls FROM attempts').get()?.calls,0)
  assert.equal(adapter.packets.length,0)
})

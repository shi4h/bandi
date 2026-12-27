import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {beginHistory,finishHistory,historyPage,historySource,recordEvent} from '../desktop/history'
import {Channel} from '../desktop/channel'
import {Records} from '../desktop/records'
import type {PreparedInput} from '../desktop/input'

/** 仅在新库中准备两个独立聊天，确保跨聊天查询不依赖展示顺序。 */
function fixture() {
  const root=mkdtempSync(join(tmpdir(),'bandi-history-'))
  const records=new Records(root)
  const {scopeId,chats}=records.locate()
  return {records,root,chat:chats[0].chatId,other:{scopeId,chatId:chats[1].chatId}}
}

/** 仅登记本地虚构问答，不走发送入口。调用次数固定为零，所有后续事件不得改变这一点。 */
function register(records:Records,chatId:string,question='核对日期') {
  const {scopeId}=records.identity()
  const owner={scopeId,chatId,attemptId:randomUUID(),requestId:randomUUID()}
  const input:PreparedInput={scopeId,chatId,question,revision:1,botId:'research',permission:1,
    skill:'organize',skillRevision:1,engine:'Codex',sources:[{id:randomUUID(),name:'例会.md',
      version:'版本一',location:'整个文件',parts:[{text:'不保存本段正文',location:'第 1 段'}]}]}
  // 上层受理和历史是同一笔短事务，测试不借用用户已存在的数据库。
  records.db.exec('BEGIN')
  records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(records.db,owner,input,{profileRef:'模拟配置',policyRevision:'1',clientVersion:'模拟版本',model:'模拟模型'})
  records.db.exec('COMMIT')
  return owner
}

/** 构造单一规范化本地结果，序号由宿主提供，引用由原片段编号解析。 */
function reply(owner:ReturnType<typeof register>,citations=[1],text='计划 6 月 18 日') {
  return {...owner,output:[{type:'message',state:'completed',text,citations}]}
}

test('CHAT-03 临时库 · 重启不重发，仅完成回执可确认正文与引用',()=>{
  const {records,root,chat,other}=fixture()
  const owner=register(records,chat)
  const first={...owner,kind:'delta' as const,seq:1,text:'计划'}
  assert.ok(recordEvent(records,first))
  assert.ok(!recordEvent(records,first))
  // 一般事件、错误引用、错误归属都不能写入完成状态或覆盖已收到的片段。
  assert.ok(!recordEvent(records,{...owner,kind:'finished',state:'completed',seq:2}))
  assert.ok(!recordEvent(records,{...owner,kind:'snapshot',state:'completed',seq:2,text:'计划'}))
  assert.throws(()=>finishHistory(records,owner,2,reply(owner,[])),/SOURCE_MISSING/)
  assert.throws(()=>finishHistory(records,owner,2,reply(owner,[2])),/SOURCE_MISSING/)
  assert.throws(()=>recordEvent(records,{...first,chatId:other.chatId}),/SCOPE_DENIED/)
  assert.throws(()=>recordEvent(records,{...first,requestId:randomUUID()}),/SCOPE_DENIED/)
  // 断开原连接。没有外部进程证明时，重新打开只读作待核实，不改变尝试。
  records.db.close()
  const back=new Records(root)
  const pending=historyPage(back.db,owner).items[0]
  assert.equal(pending.state,'unknown')
  assert.equal(pending.text,'计划')
  assert.equal(back.db.prepare('SELECT state FROM attempts').get()?.state,'running')
  assert.throws(()=>historySource(back.db,owner,owner.attemptId,0),/SCOPE_DENIED/)
  // 核对原答复后才可回查版本与位置，不能通过另一聊天、非法下标访问。
  assert.ok(finishHistory(back,owner,2,reply(owner)))
  const done=historyPage(back.db,owner).items[0]
  assert.equal(done.state,'completed')
  assert.equal(done.text,'计划 6 月 18 日')
  assert.equal(historySource(back.db,owner,owner.attemptId,0).location,'第 1 段')
  assert.throws(()=>historySource(back.db,other,owner.attemptId,0),/SCOPE_DENIED/)
  for (const index of [-1,0.5,1]) assert.throws(()=>historySource(back.db,owner,owner.attemptId,index),/SCOPE_DENIED/)
  // 终态后重复完成或迟到片段无副作用，历史不复制输入原文。
  assert.ok(!finishHistory(back,owner,2,reply(owner)))
  assert.ok(!recordEvent(back,{...first,seq:3}))
  assert.ok(!JSON.stringify(back.db.prepare('SELECT * FROM chat_history').get()).includes('不保存本段正文'))
  assert.equal(back.db.prepare('SELECT count(*) n FROM chat_events').get()?.n,2)
  assert.equal(back.db.prepare('SELECT calls FROM attempts').get()?.calls,0)
  back.db.close()
})

test('CHAT-03 临时库 · 缺口、补齐、失败片段及未知尝试跨重启保留',()=>{
  const {records,root,chat,other}=fixture()
  const owner=register(records,chat)
  const second=register(records,other.chatId)
  assert.ok(recordEvent(records,{...second,kind:'unknown',seq:1}))
  assert.ok(recordEvent(records,{...owner,kind:'delta',seq:1,text:'前文'}))
  // 缺失第二条。即使迟到也不能插入正文，必须由已确认的快照补齐。
  assert.ok(!recordEvent(records,{...owner,kind:'delta',seq:3,text:'迟到'}))
  assert.ok(!recordEvent(records,{...owner,kind:'delta',seq:2,text:'第二条'}))
  records.db.close()
  const back=new Records(root)
  assert.equal(historyPage(back.db,owner).items[0].seq,1)
  assert.equal(back.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
  // 重启后仍拒绝未覆盖缺口的快照，失败保留已核对正文。
  const snapshot={...owner,kind:'snapshot' as const,state:'running' as const,text:'前文补齐',seq:3}
  assert.ok(!recordEvent(back,{...snapshot,seq:2}))
  assert.ok(recordEvent(back,snapshot))
  assert.ok(recordEvent(back,{...owner,kind:'finished',seq:4,state:'failed',reason:'虚构失败'}))
  assert.ok(!finishHistory(back,owner,5,reply(owner)))
  const failed=historyPage(back.db,owner).items[0]
  assert.equal(failed.text,'前文补齐')
  assert.equal(failed.state,'failed')
  assert.equal(failed.reason,'虚构失败')
  assert.equal(historyPage(back.db,other).items[0].state,'unknown')
  back.db.close()
})

test('CHAT-03 临时库 · 向前分页与插入新消息不重叠，撤权拒绝后续写入',()=>{
  const {records,chat,other}=fixture()
  const first=register(records,chat,'第 1 条')
  finishHistory(records,first,1,reply(first))
  register(records,other.chatId,'另一聊天')
  // 连续结束旧工作再登记下一条，不借用同一聊天内并行执行的假设。
  for (let n=2;n<=21;n++) {
    const current=register(records,chat,'第 '+n+' 条')
    finishHistory(records,current,1,reply(current))
  }
  const page=historyPage(records.db,first)
  assert.equal(page.items.length,20)
  assert.equal(page.items[0].question,'第 2 条')
  assert.equal(page.items.at(-1)?.question,'第 21 条')
  // 下一次翻页以原页最早记录为边界，不能混入另一聊天或刚插入的消息。
  const latest=register(records,chat,'新插入')
  const older=historyPage(records.db,first,page.before)
  assert.equal(older.before,undefined)
  assert.deepEqual(older.items.map(item=>item.question),['第 1 条'])
  assert.throws(()=>historyPage(records.db,first,0),/INVALID_REQUEST/)
  // 新尝试失去任职后，不能继续接收回执或篡改已有历史。
  records.db.exec('UPDATE posts SET active=0')
  assert.throws(()=>finishHistory(records,latest,1,reply(latest)),/SCOPE_DENIED/)
  assert.equal(records.db.prepare('SELECT count(*) n FROM chat_events').get()?.n,21)
  records.db.close()
})

test('CHAT-03 临时库 · 模拟终态写入失败，事件、正文和引用原子回滚',()=>{
  const {records,chat}=fixture()
  const owner=register(records,chat)
  const {db}=records
  // 故障只发生在本次新库的连接中，不接触文件或真实服务。
  db.exec(`CREATE TEMP TRIGGER reject_terminal BEFORE UPDATE ON attempts
    WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'终态写入失败'); END`)
  assert.throws(()=>finishHistory(records,owner,1,reply(owner)),/终态写入失败/)
  assert.equal(db.prepare('SELECT count(*) n FROM chat_events').get()?.n,0)
  const history=historyPage(db,owner).items[0]
  assert.equal(history.seq,0)
  assert.equal(history.text,'')
  assert.deepEqual(history.sources,[])
  db.close()
})


test('CHAT-03 原聊天独立补齐，跨窗口、伪造游标与撤权不能回查，服务重启恢复最近入口',()=>{
  const {records,root,chat,other}=fixture()
  const api=new Channel(records)
  const open={op:'workspace.open',requestId:randomUUID()}
  assert.equal(api.handle(open).snapshot?.chatId,chat)
  // 主会话先收到半句，切换后才收到它的完整回执。
  const owner=register(records,chat)
  assert.ok(recordEvent(records,{...owner,kind:'delta',seq:1,text:'计划'}))
  const main={op:'view.subscribe',requestId:randomUUID(),viewId:randomUUID(),scopeId:other.scopeId,chatId:chat,revision:0}
  assert.equal(api.handle(main).history?.items[0].text,'计划')
  const next={...main,...other,viewId:randomUUID(),requestId:randomUUID()}
  assert.deepEqual(api.handle(next).history?.items,[])
  assert.ok(finishHistory(records,owner,2,reply(owner)))
  // 当前窗口只能看到资料 Bot，失效的订阅、伪造来源及非法分页不能读取另一份正文。
  const query={...next,op:'chat.history',requestId:randomUUID()}
  assert.deepEqual(api.handle(query).history?.items,[])
  assert.equal(api.handle({...main,op:'chat.history'}).error,'SCOPE_DENIED')
  assert.equal(api.handle({...query,before:-1}).error,'INVALID_REQUEST')
  const lookup={...query,op:'chat.source',attemptId:owner.attemptId,index:0}
  assert.equal(api.handle(lookup).error,'SCOPE_DENIED')
  assert.equal(api.handle({...lookup,path:'虚构路径'}).error,'INVALID_REQUEST')
  records.db.close()
  // 重启恢复用户最后成功打开的对话，不能因原会话收到回执而改变最近入口。
  const restarted=new Records(root),service=new Channel(restarted)
  assert.equal(service.handle(open).snapshot?.chatId,other.chatId)
  const after=service.handle(main)
  assert.equal(after.history?.items[0].text,'计划 6 月 18 日')
  assert.equal(after.history?.items[0].state,'completed')
  // 取消选择不返回文件。撤销任职后，订阅、回查和重连全部失效。
  const source={...main,op:'chat.source',attemptId:owner.attemptId,index:0}
  assert.deepEqual(service.handle(source).previews,[])
  // 即便 Bot 编号相同，新的任职版本也不能复用旧出处授权或在新入口重放旧正文。
  restarted.db.exec('UPDATE posts SET permission=2')
  assert.deepEqual(service.handle(main).history?.items,[])
  assert.equal(service.handle(source).error,'SCOPE_DENIED')
  assert.equal(restarted.db.prepare('SELECT count(*) n FROM chat_history').get()?.n,1)
  restarted.db.exec('UPDATE posts SET active=0')
  for (const op of [main,source,open,{...main,op:'chat.history'}])
    assert.equal(service.handle(op).error,'SCOPE_DENIED')
  restarted.db.close()
})

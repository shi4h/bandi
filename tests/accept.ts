import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Channel} from '../desktop/channel'
import {finishHistory,recordEvent} from '../desktop/history'
import {acceptQuestion} from '../desktop/accept'
import {Records,type Address} from '../desktop/records'

/** 独立临时库和虚构证据，仅覆盖本地受理分支。测试包不写入真实能力表也不触发引擎。 */
function setup(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'bandi-accept-'))
  const records=new Records(root)
  t.after(()=>{if (records.db.isOpen) records.db.close()})
  const {scopeId,chatId,revision,permission,skillRevision,chats}=records.locate()
  // 为两个聊天设置不同文字，用显式单次覆盖检验受理后默认值不变。
  const engine='Antigravity' as const
  const intent={requestId:randomUUID(),scopeId,chatId,revision,permission,skillRevision,engine}
  records.db.prepare("UPDATE chats SET body='核对日期',engine=? WHERE id=?").run(engine,chatId)
  records.db.prepare("UPDATE chats SET body='另一份草稿' WHERE id=?").run(chats[1].chatId)
  // 仅确认临时虚构文件中的一个位置。
  const path=join(root,'临时会议记录.md')
  writeFileSync(path,'选中内容\n\n不应进入本次问答')
  const [item]=records.sources.pick([path])
  records.sources.replace(intent,records.sources.prepare(intent,[{id:item.id,location:'第 1 段'}]))
  // 服务侧目标与样本记录绑定到同一次核验。
  const current={engine,scopeId,clientVersion:'虚构版本',profileRef:'虚构配置',accountRef:'虚构客户',
    model:'虚构模型',policyRevision:'1',permissionRevision:'1',toolsRevision:'1',isolatedContext:true,
    nativeMemory:false,threadReadOnly:true,turnReadOnly:true,nativeApprovalEnforced:true,hostActionsDisabled:true}
  const target={engine,scopeId,current}
  const runId=randomUUID(),verifiedAt=Date.now()
  const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>
    [id,{runId,evidenceRef:'本地样本-'+id,result:'passed'}]))
  const proof={kind:'observed',profile:current,runId,verifiedAt,expiresAt:verifiedAt+60_000,checks}
  return {records,root,intent,target,proof,path,other:{scopeId,chatId:chats[1].chatId}}
}

/** 逐项核对失败前后的业务记录，不能只检查是否抛错。 */
function unchanged(records:Records) {
  const {draft,revision}=records.locate()
  assert.equal(revision,0)
  assert.deepEqual({...draft},{body:'核对日期',engine:'Antigravity'})
  assert.equal(records.sources.saved(records.locate()).length,1)
  for (const table of ['receipts','attempts','chat_history'])
    assert.equal(records.db.prepare('SELECT count(*) n FROM '+table).get()?.n,0)
}

test('CHAT-02 缺证、异域、旧修订、不匹配引擎或资料变化不受理，完整保留草稿',t=>{
  const {records,intent,target,proof,path}=setup(t)
  assert.throws(()=>acceptQuestion(records,intent,target),/CAPABILITY_UNVERIFIED/)
  assert.throws(()=>acceptQuestion(records,intent,{...target,scopeId:randomUUID()},proof),/SCOPE_DENIED/)
  assert.throws(()=>acceptQuestion(records,intent,{...target,engine:'Codex'},proof),/CAPABILITY_UNVERIFIED/)
  // 预览后的任职、能力和聊天修订必须与意图一致，不能跳过版本检查。
  for (const field of ['revision','permission','skillRevision'])
    assert.throws(()=>acceptQuestion(records,{...intent,[field]:7},target,proof),/REVISION_CONFLICT/)
  writeFileSync(path,'已被替换')
  assert.throws(()=>acceptQuestion(records,intent,target,proof),/SOURCE_CHANGED/)
  unchanged(records)
})

test('CHAT-02 重复提交和重启按原请求回查，保留后来编辑，模型调用为零',t=>{
  const {root,records,intent,target,proof,other,path}=setup(t)
  const first=acceptQuestion(records,intent,target,proof)
  assert.ok(first.first)
  assert.equal(first.revision,1)
  // 核对原配置、会话与回合归属，历史和页面都不能带出账号、路径或原件内容。
  const saved=records.db.prepare('SELECT * FROM chat_history WHERE attemptId=?').get(first.attemptId)!
  assert.equal(saved.profileRef,target.current.profileRef)
  assert.equal(saved.policyRevision,target.current.policyRevision)
  assert.equal(new Set([saved.sessionId,saved.turnId,first.attemptId,intent.requestId]).size,4)
  for (const text of [target.current.accountRef,'选中内容','不应进入本次问答',root])
    assert.ok(!JSON.stringify(saved).includes(text))
  assert.deepEqual(acceptQuestion(records,intent,target,proof),{...first,first:false})
  // 只清除已提交的聊天。相同请求换引擎或聊天均应冲突。
  assert.deepEqual({...records.locate().draft},{body:'',engine:''})
  assert.equal(records.sources.saved(intent).length,0)
  assert.equal(records.locate(other).draft.body,'另一份草稿')
  for (const changed of [{...intent,engine:'Codex' as const},{...intent,...other}])
    assert.throws(()=>acceptQuestion(records,changed,target,proof),/REQUEST_CONFLICT/)
  // 回执可能晚于用户继续输入，不能用迟到结果再次清空文字。
  records.db.prepare("UPDATE chats SET body='后续文字',revision=2 WHERE id=?").run(intent.chatId)
  records.db.close()
  writeFileSync(path,'受理后的其他内容')
  const back=new Records(root)
  t.after(()=>back.db.close())
  // 旧请求无需重新准入或读取文件，即使证据缺失也只返回原尝试。
  assert.deepEqual(acceptQuestion(back,intent,target),{...first,first:false})
  assert.equal(back.locate().draft.body,'后续文字')
  assert.equal(back.locate().revision,2)
  const counts=back.db.prepare('SELECT count(*) n, sum(calls) calls FROM attempts').get()
  assert.deepEqual({...counts},{n:1,calls:0})
  // 相同聊天有待核实问题时保留下一份草稿，撤权后不得借回执查询旁路原归属。
  assert.throws(()=>acceptQuestion(back,{...intent,requestId:randomUUID(),revision:2},target,proof),/OUTCOME_UNKNOWN/)
  back.db.exec('UPDATE posts SET permission=permission+1')
  assert.throws(()=>acceptQuestion(back,intent,target),/SCOPE_DENIED/)
  back.db.exec('UPDATE posts SET active=0')
  assert.throws(()=>acceptQuestion(back,intent,target),/SCOPE_DENIED/)
})

test('CHAT-02 两条连接交错受理，只有一条得到首次受理标识',t=>{
  const {root,records,intent,target,proof}=setup(t)
  const second=new Records(root)
  t.after(()=>second.db.close())
  const read=records.sources.saved.bind(records.sources)
  let winner=''
  // 在第一条连接解析期间，由第二条连接完成同一意图，制造真实事务间隔。
  t.mock.method(records.sources,'saved',(address:Address)=>{
    const rows=read(address)
    winner=acceptQuestion(second,intent,target,proof).attemptId
    return rows
  })
  const result=acceptQuestion(records,intent,target,proof)
  assert.equal(result.first,false)
  assert.equal(result.attemptId,winner)
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,1)
})

test('CHAT-02 最后一步清理失败，受理回执、尝试与历史一起回滚',t=>{
  const {records,intent,target,proof}=setup(t)
  // 仅在本次临时库模拟最后一步失败，不能留下孤立尝试或清空原问题。
  records.db.exec("CREATE TEMP TRIGGER stop BEFORE DELETE ON sources BEGIN SELECT RAISE(ABORT,'模拟失败'); END")
  assert.throws(()=>acceptQuestion(records,intent,target,proof),/模拟失败/)
  unchanged(records)
})

test('CHAT-02 → CHAT-03 虚构双来源经受理、失联、关库、回执核对后仍能按编号定位，重查不调用',t=>{
  const {records,root,intent,target,proof,path}=setup(t)
  const later=join(root,'临时补充.txt')
  writeFileSync(path,'周一记录\n\n计划 6 月 18 日上线。')
  writeFileSync(later,'建议改到 6 月 20 日。\n\n未选段落')
  // 通过正式选区规则提交原稿第二段和补充第一段，输入顺序刻意与回复引用顺序不同。
  const [a,b]=records.sources.pick([path,later])
  const choices=[{id:a.id,location:'第 2 段'},{id:b.id,location:'第 1 段'}]
  records.sources.replace(intent,records.sources.prepare(intent,choices))
  const result=acceptQuestion(records,intent,target,proof)
  const {scopeId,chatId,requestId}=intent
  const owner={scopeId,chatId,requestId,attemptId:result.attemptId}
  // 模拟收到半句后断开，不将丢失的第二条片段自动补成成功。
  assert.ok(recordEvent(records,{...owner,kind:'delta',seq:1,text:'两份日期'}))
  assert.ok(!recordEvent(records,{...owner,kind:'delta',seq:3,text:'不能拼接'}))
  records.db.close()
  const back=new Records(root),channel=new Channel(back)
  t.after(()=>back.db.close())
  const view={scopeId,chatId,revision:result.revision,viewId:randomUUID(),requestId:randomUUID(),op:'view.subscribe'}
  const pending=channel.handle(view)
  assert.equal(pending.snapshot?.pending,1)
  assert.equal(pending.history?.items[0].text,'两份日期')
  // 旧序号的回执即便内容有效也不足以解除缺口。使用完整归属、编号与前缀核实最终文本。
  const text='两份日期不一致，补充建议 6 月 20 日，原稿为 6 月 18 日。'
  const reply={...owner,output:[{type:'message',state:'completed',text,citations:[2,1]}]}
  assert.ok(!finishHistory(back,owner,2,reply))
  assert.ok(finishHistory(back,owner,3,reply))
  const done=channel.handle({...view,requestId:randomUUID()})
  assert.equal(done.snapshot?.pending,0)
  assert.equal(done.history?.items[0].text,text)
  assert.deepEqual(done.history?.items[0].sources.map(row=>row.id),[b.id,a.id])
  // 原件单独重选，引用顺序由核实后的回答决定。回查不能恢复已清空的输入选区。
  const source={...view,op:'chat.source',requestId:randomUUID(),attemptId:owner.attemptId,index:0}
  const read=channel.handle(source,[later])
  assert.deepEqual(read.previews?.[0].parts,[{location:'第 1 段',text:'建议改到 6 月 20 日。'}])
  assert.deepEqual(back.sources.saved(intent),[])
  assert.deepEqual(acceptQuestion(back,intent,target),{...result,first:false})
  assert.deepEqual({...back.db.prepare('SELECT count(*) n,sum(calls) calls FROM attempts').get()},{n:1,calls:0})
})

test('CHAT-02 旧权限配置不能受理新任职的问题，核验失败时原件也不读取',t=>{
  const {records,intent,target,proof}=setup(t)
  records.db.exec('UPDATE posts SET permission=permission+1')
  const updated={...intent,permission:records.locate().permission}
  // 本地意图已刷新，旧配置和旧报告仍彼此匹配。必须在读取任何片段前识别这一差异。
  const saved=t.mock.method(records.sources,'saved')
  assert.throws(()=>acceptQuestion(records,updated,target,proof),/REVISION_CONFLICT/)
  assert.equal(saved.mock.callCount(),0)
  unchanged(records)
})

test('CHAT-02 原件核对期间证据被同批替换时回滚受理，不能用换过的依据清空草稿',t=>{
  const {records,intent,target,proof}=setup(t)
  const saved=records.sources.saved.bind(records.sources)
  t.mock.method(records.sources,'saved',(address:Address)=>{
    // 指向另一份报告，即便批次号和到期时间相同也要重新核对。
    proof.checks.E03.evidenceRef='另一份隔离记录'
    return saved(address)
  })
  assert.throws(()=>acceptQuestion(records,intent,target,proof),/CAPABILITY_UNVERIFIED/)
  unchanged(records)
})

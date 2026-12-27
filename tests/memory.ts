import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {prepareInput} from '../desktop/input'
import {textInput} from '../desktop/readonly'
import {beginHistory,finishHistory,recordEvent} from '../desktop/history'
import {cancelMemory,confirmMemory,listMemories,proposeMemory,revokeMemory} from '../desktop/memory'
import {Records,type Address} from '../desktop/records'

/** 仅使用本次临时库和两条独立聊天，所有回答由本地测试构造。 */
function setup(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'bandi-memory-'))
  const records=new Records(root)
  t.after(()=>{if (records.db.isOpen) records.db.close()})
  const {scopeId,chatId,botId,chats}=records.locate()
  return {root,records,address:{scopeId,chatId},other:{scopeId,chatId:chats[1].chatId},botId}
}

/** 通过原有历史服务写入一条虚构回执，未传文本时只登记尝试，便于核验非终态拒绝。 */
function answer(records:Records,address:Address,text?:string) {
  const {botId,permission,skill,skillRevision}=records.locate(address)
  const owner={...address,requestId:randomUUID(),attemptId:randomUUID()}
  const input={...address,botId,permission,skill,skillRevision,revision:0,
    question:'如何整理周报？',engine:'Codex' as const,sources:[]}
  // 只使用测试数据，不修改客户端配置或发起问答。
  records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,address.scopeId,address.chatId)
  beginHistory(records.db,owner,input,{profileRef:'虚构配置',policyRevision:'1',clientVersion:'测试',model:'测试'})
  if (text) assert.ok(finishHistory(records,owner,1,{...owner,
    output:[{type:'message',state:'completed',text,citations:[]}]}))
  return {owner,input:{attemptId:owner.attemptId,botId,kind:'preference' as const,body:'周报单列待确认项',revision:0}}
}

test('MEM-01 关闭、取消、修改与重复确认，重启只恢复用户确认的版本',t=>{
  const {records,root,address,botId,other}=setup(t)
  const {input}=answer(records,address,'本周上线日期待确认。')
  assert.deepEqual(listMemories(records,address,botId),[])
  const initial=proposeMemory(records,address,input)
  assert.equal(initial.source,'本周上线日期待确认。')
  // 关闭不作决定。重启重新核对相同候选后取消，仍没有任何可用项。
  records.db.close()
  const back=new Records(root)
  t.after(()=>{if (back.db.isOpen) back.db.close()})
  assert.deepEqual(listMemories(back,address,botId),[])
  assert.deepEqual(proposeMemory(back,address,input),initial)
  assert.equal(cancelMemory(back,address,initial).state,'canceled')
  assert.throws(()=>confirmMemory(back,address,initial),/REVISION_CONFLICT/)
  assert.deepEqual(listMemories(back,address,botId),[])
  // 重新提议会分配新标识，旧版确认、取消都无法改变修改后的决定。
  const draft=proposeMemory(back,address,input)
  assert.notEqual(draft.id,initial.id)
  const edited=proposeMemory(back,address,{...input,revision:draft.revision,body:'待确认项放在周报开头'})
  assert.equal(edited.id,draft.id)
  assert.ok(edited.revision>draft.revision)
  assert.throws(()=>confirmMemory(back,address,draft),/REVISION_CONFLICT/)
  assert.throws(()=>cancelMemory(back,address,draft),/REVISION_CONFLICT/)
  // 同一范围、同一任职可以从其他聊天查看已生效规则，不能从另一对话代作决定。
  assert.throws(()=>confirmMemory(back,other,edited),/SCOPE_DENIED/)
  const item=confirmMemory(back,address,edited)
  assert.equal(item.state,'confirmed')
  assert.ok(item.decidedAt)
  assert.deepEqual(confirmMemory(back,address,edited),item)
  assert.deepEqual(listMemories(back,other,botId),[item])
  // 再次重启仍只能看到最后确认的正文，重复确认沿用原决定时间。
  back.db.close()
  const reopened=new Records(root)
  t.after(()=>reopened.db.close())
  assert.deepEqual(listMemories(reopened,address,botId),[item])
  assert.deepEqual(confirmMemory(reopened,address,edited),item)
  assert.equal(reopened.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
})

test('MEM-01 只认完成回执、原聊天、有效任职和本范围的目标 Bot',t=>{
  const {records,address,other,botId}=setup(t)
  const running=answer(records,address)
  assert.throws(()=>proposeMemory(records,address,running.input),/SCOPE_DENIED/)
  recordEvent(records,{...running.owner,kind:'finished',state:'failed',seq:1})
  assert.throws(()=>proposeMemory(records,address,running.input),/SCOPE_DENIED/)
  // 失败时不输出正文或来自其他范围的身份信息。
  const {input}=answer(records,address,'另一条已完成的回答')
  assert.throws(()=>proposeMemory(records,other,input),/SCOPE_DENIED/)
  assert.throws(()=>proposeMemory(records,address,{...input,botId:'乙'}),/SCOPE_DENIED/)
  assert.throws(()=>listMemories(records,address,'乙'),/SCOPE_DENIED/)
  assert.throws(()=>listMemories(records,{...address,scopeId:randomUUID()},botId),/SCOPE_DENIED/)
  for (const body of ['  ','字'.repeat(2001)])
    assert.throws(()=>proposeMemory(records,address,{...input,body}),/INVALID_REQUEST/)
  // 旧任职在权限版本变化后不可见，原提议也不能再被确认。
  confirmMemory(records,address,proposeMemory(records,address,input))
  const pending=proposeMemory(records,address,{...input,body:'展示另一项偏好'})
  records.db.exec('UPDATE posts SET permission=permission+1')
  assert.deepEqual(listMemories(records,address,botId),[])
  assert.throws(()=>confirmMemory(records,address,pending),/SCOPE_DENIED/)
  records.db.exec('UPDATE posts SET active=0')
  assert.throws(()=>listMemories(records,address,botId),/SCOPE_DENIED/)
})

test('MEM-01 个人两类分别确认，跨回答相同偏好去重，数值冲突的候选保留独立修订',t=>{
  const {records,address,botId,other}=setup(t)
  const first=answer(records,address,'虚构回答甲')
  const second=answer(records,other,'虚构回答乙')
  const item=confirmMemory(records,address,proposeMemory(records,address,first.input))
  const duplicate=proposeMemory(records,other,second.input)
  assert.deepEqual(confirmMemory(records,other,duplicate),item)
  assert.deepEqual(confirmMemory(records,other,duplicate),item)
  assert.deepEqual(listMemories(records,address,botId),[item])
  // 同正文、不同类别应分别确认，不能把偏好直接提升为通用经验。
  const experience=proposeMemory(records,address,{...first.input,kind:'experience'})
  assert.equal(listMemories(records,address,botId).length,1)
  confirmMemory(records,address,experience)
  assert.equal(listMemories(records,address,botId).length,2)
  // 冲突候选不按相似内容吞并，用户决定保留第一条、取消第二条。
  const ten=proposeMemory(records,address,{...first.input,body:'提醒间隔 10 分钟'})
  const five=proposeMemory(records,address,{...first.input,body:'提醒间隔 5 分钟'})
  assert.notEqual(ten.id,five.id)
  confirmMemory(records,address,ten)
  cancelMemory(records,address,five)
  const bodies=listMemories(records,address,botId).map(entry=>entry.body)
  assert.ok(bodies.includes(ten.body) && !bodies.includes(five.body))
})

test('MEM-01 项目知识、项目内规则与任务临时要求拒绝写入个人长期记忆',t=>{
  const {records,address,botId}=setup(t)
  const {input}=answer(records,address,'涉及项目和单次任务的讨论')
  const separate=[
    {kind:'projectKnowledge',body:'甲项目由交付人核对时限'},
    {kind:'projectRule',body:'甲项目默认 10 分钟'},
    {kind:'temporary',body:'仅本次任务使用 5 分钟'}
  ]
  // 模拟绕过前端的错误分类。个人记忆服务不承接项目规则，单次要求也不能修改该项目规则。
  for (const entry of separate) {
    const forged={...input,...entry} as Parameters<typeof proposeMemory>[2]
    assert.throws(()=>proposeMemory(records,address,forged),/INVALID_REQUEST/)
  }
  assert.equal(records.db.prepare('SELECT count(*) n FROM personal_memory').get()?.n,0)
  assert.deepEqual(listMemories(records,address,botId),[])
})

test('MEM-02 本地 · 撤销后原确认、合并回执和旧撤销不能重启或影响另一条记忆',t=>{
  const {records,root,address,other,botId}=setup(t)
  const first=answer(records,address,'偏好来源甲')
  const second=answer(records,other,'偏好来源乙')
  const pending=proposeMemory(records,address,first.input)
  assert.throws(()=>revokeMemory(records,address,pending),/REVISION_CONFLICT/)
  cancelMemory(records,address,pending)
  // 对同一规则先取消后确认，另一聊天查询的有效数依次为 0 和 1。
  assert.deepEqual(listMemories(records,other,botId),[])
  const item=confirmMemory(records,address,proposeMemory(records,address,first.input))
  const merged=proposeMemory(records,other,second.input)
  assert.equal(confirmMemory(records,other,merged).id,item.id)
  assert.deepEqual(listMemories(records,other,botId),[item])
  // 错范围与错误版本不得撤销，有效条目在同一 Bot 的其他聊天可撤销。
  assert.throws(()=>revokeMemory(records,{...other,scopeId:randomUUID()},item),/SCOPE_DENIED/)
  assert.throws(()=>revokeMemory(records,other,{...item,revision:0}),/REVISION_CONFLICT/)
  revokeMemory(records,other,item)
  const record=records.db.prepare('SELECT decidedAt,revokedAt FROM personal_memory WHERE id=?').get(item.id)!
  assert.equal(record.decidedAt,item.decidedAt)
  assert.ok(record.revokedAt)
  // 重启验证新列表为 0，原回答与调用计数不变，迟到的决定不能重新启用。
  records.db.close()
  const back=new Records(root)
  t.after(()=>back.db.close())
  assert.deepEqual(listMemories(back,address,botId),[])
  assert.throws(()=>confirmMemory(back,address,item),/REVISION_CONFLICT/)
  assert.throws(()=>confirmMemory(back,other,merged),/REVISION_CONFLICT/)
  // 同文重新提议需要新的明确确认，重复旧撤销仍只作用于原条目。
  const later=confirmMemory(back,address,proposeMemory(back,address,first.input))
  assert.notEqual(later.id,item.id)
  revokeMemory(back,address,item)
  assert.deepEqual(listMemories(back,other,botId),[later])
  assert.deepEqual(back.db.prepare('SELECT decidedAt,revokedAt FROM personal_memory WHERE id=?').get(item.id),record)
  assert.deepEqual({...back.db.prepare('SELECT count(*) n,sum(calls) calls FROM attempts').get()},{n:2,calls:0})
})

test('MEM-02 本地 · 10、100、1000 条无关历史不挤占当前问题和只读约束，记忆未自动注入',t=>{
  const {records,address,other,botId}=setup(t)
  const {input}=answer(records,address,'仅用于人工确认的来源')
  const item=confirmMemory(records,address,proposeMemory(records,address,input))
  records.db.prepare('UPDATE chats SET body=? WHERE scope=? AND id=?').run('核对例会日期',other.scopeId,other.chatId)
  // 只测班底本地装配和有效条目查询。未准入时，不将已确认的偏好加入问答内容。
  const expected=textInput(prepareInput(records,other))
  assert.equal(expected.question,'核对例会日期')
  assert.ok(expected.rule.includes('不操作文件'))
  assert.ok(!JSON.stringify(expected).includes(item.body))
  let count=0
  for (const size of [10,100,1000]) {
    // 批量创建独立问答样本，排除造数时间。每次尝试只写本地虚构完成记录。
    while (count<size) answer(records,other,'无关历史 '+(++count))
    const samples:number[]=[]
    for (let n=0;n<11;n++) {
      const start=performance.now()
      const packet=textInput(prepareInput(records,other))
      const entries=listMemories(records,other,botId)
      samples.push(performance.now()-start)
      // 比较整个问题、规则及片段序列，禁止通过长度相同的内容替换原始约束。
      assert.deepEqual(packet,expected)
      assert.deepEqual(entries,[item])
    }
    t.diagnostic(size+' 条历史，本地装配和列表查询中位耗时 '+samples.sort((a,b)=>a-b)[5].toFixed(3)+' 毫秒')
  }
  // 撤销不改变对话草稿或历史。在未装配记忆的模式下，正文包仍须保持完全相同。
  revokeMemory(records,other,item)
  assert.deepEqual(listMemories(records,other,botId),[])
  assert.deepEqual(textInput(prepareInput(records,other)),expected)
  assert.deepEqual({...records.db.prepare('SELECT count(*) n,sum(calls) calls FROM attempts').get()},{n:1001,calls:0})
})

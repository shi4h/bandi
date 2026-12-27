import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {Socket} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {beginHistory,finishHistory} from '../desktop/history'
import {prepareInput} from '../desktop/input'
import {cancelMemory,confirmMemory,proposeMemory,revokeMemory,type MemoryItem} from '../desktop/memory'
import {memoryInput,recheckMemoryInput} from '../desktop/memoryInput'
import {textInput} from '../desktop/readonly'
import {Records} from '../desktop/records'

/** 每次新建独立库。主会话登记一条零调用的虚构定稿，另一聊天只准备待核对问题。 */
function setup(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'bandi-memory-input-'))
  const records=new Records(root)
  t.after(()=>{if (records.db.isOpen) records.db.close()})
  const {scopeId,chatId,botId,chats}=records.locate()
  // 通过不同的测试标记区分回答来源、原问题与本次问题，避免串入历史而未被察觉。
  const source={scopeId,chatId},target={scopeId,chatId:chats[1].chatId}
  const write=records.db.prepare('UPDATE chats SET body=? WHERE id=?')
  write.run('不应发送的旧问题',source.chatId)
  write.run('新题只核对所选内容。',target.chatId)
  // 先冻结问题再登记尝试，反过来会被未决占用保护拦截。只走本地归并，不启动任何模型。
  const owner={...source,attemptId:randomUUID(),requestId:randomUUID()}
  const prepared=prepareInput(records,source)
  records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(records.db,owner,prepared,
    {profileRef:'本地',policyRevision:'1',clientVersion:'虚构',model:'虚构'})
  assert.ok(finishHistory(records,owner,1,{...owner,
    output:[{type:'message',state:'completed',text:'不应发送的旧答复',citations:[]}]}))
  const input={attemptId:owner.attemptId,botId,revision:0,kind:'preference' as const,body:'并列日期分歧。'}
  return {records,source,target,root,input}
}

/** 只提交明确选中的标识和修订，不给装配层传入界面显示所用的回答摘要。 */
function ref({id,revision}:MemoryItem) {
  return {id,revision}
}

/** 同一来源可单独确认偏好和经验，调用方仅取得本次有效引用。 */
function approve(data:ReturnType<typeof setup>,body=data.input.body,kind:MemoryItem['kind']='preference') {
  const {records,source,input}=data
  const proposal=proposeMemory(records,source,{...input,body,kind})
  return ref(confirmMemory(records,source,proposal))
}

test('MEM-02 同文取消、确认、撤销的明确引用依次为 0、1、0，重新提议不能恢复旧选择',t=>{
  const data=setup(t)
  const {records,source,target,input}=data
  const candidate=proposeMemory(records,source,input)
  assert.throws(()=>memoryInput(records,target,[ref(candidate)]),/SCOPE_DENIED/)
  cancelMemory(records,source,candidate)
  // 主动选择取消项也必须拒绝，不能把它当作已确认的同文条目。
  assert.throws(()=>memoryInput(records,target,[ref(candidate)]),/SCOPE_DENIED/)
  const canceled=memoryInput(records,target,[])
  const choice=approve(data)
  const confirmed=memoryInput(records,target,[choice])
  assert.deepEqual(recheckMemoryInput(records,target,confirmed).memories,[{kind:input.kind,body:input.body}])
  // 另一聊天可以看到同一任职的明确决定，但既有空选择不会随确认操作自动增加。
  assert.deepEqual(recheckMemoryInput(records,target,canceled).memories,[])
  assert.deepEqual(memoryInput(records,target,[]).packet.memories,[])
  revokeMemory(records,target,choice)
  assert.throws(()=>recheckMemoryInput(records,target,confirmed),/SCOPE_DENIED/)
  const revoked=memoryInput(records,target,[])
  // 仅统计业务输入，不能据此推断第三方模型的读取量。
  assert.deepEqual([canceled,confirmed,revoked].map(s=>s.packet.memories.length),[0,1,0])
  const next=approve(data)
  assert.notEqual(next.id,choice.id)
  assert.throws(()=>recheckMemoryInput(records,target,confirmed),/SCOPE_DENIED/)
  assert.deepEqual(memoryInput(records,target,[next]).packet,confirmed.packet)
})

test('MEM-02 只投影指定的偏好、经验和资料片段，按选择顺序，不含路径、来源摘要、邻段及未选项',t=>{
  const data=setup(t)
  const {records,target,root,input}=data
  const preference=approve(data)
  approve(data,'只在本机保留此标记。')
  const experience=approve(data,'显式指出未知值。','experience')
  // 原件包含未选邻段，记忆来源和资料来源彼此独立。
  const path=join(root,'不应发送的文件名.md')
  writeFileSync(path,'未选择的第一段。\n\n只保留最后一段。')
  const [file]=records.sources.pick([path])
  records.sources.replace(target,records.sources.prepare(target,[{id:file.id,location:'第 2 段'}]))
  // 装配和重验都不得创建外部连接或启动进程，正式只读投影也保持不含记忆。
  const deny=()=>{throw Error('隔离验证不允许外发')}
  const probes=[t.mock.method(globalThis,'fetch',deny),t.mock.method(Socket.prototype,'connect',deny),
    t.mock.method(childProcess,'spawn',deny)]
  const plain=textInput(prepareInput(records,target))
  assert.deepEqual(Object.keys(plain).sort(),['excerpts','question','rule'])
  // 整包检查能发现附加字段和记忆泄漏，即便正文其余部分正确。
  const chosen=[experience,preference]
  const snapshot=memoryInput(records,target,chosen)
  const packet={rule:plain.rule,question:'新题只核对所选内容。',excerpts:[{number:1,text:'只保留最后一段。'}],
    memories:[{kind:'experience',body:'显式指出未知值。'},{kind:input.kind,body:input.body}]}
  assert.deepEqual(snapshot,{packet,refs:chosen})
  // 调用方改原数组或前次返回包不能污染下一次重验。
  chosen.reverse()
  recheckMemoryInput(records,target,snapshot).memories.length=0
  assert.deepEqual(recheckMemoryInput(records,target,snapshot),packet)
  for (const probe of probes) assert.equal(probe.mock.callCount(),0)
  assert.equal(records.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
  // 即便选中段落相同，原件变更仍需重新选择。
  writeFileSync(path,'不同的第一段。\n\n只保留最后一段。')
  assert.throws(()=>recheckMemoryInput(records,target,snapshot),/SOURCE_CHANGED/)
})

test('MEM-02 拒绝另一范围、重复、过期、夹带及混合无效条目，错误不含正文',t=>{
  const data=setup(t),foreign=setup(t)
  const {records,target}=data
  const choice=approve(data),other=approve(foreign)
  const extra={...choice,body:'不能写入错误的标记',state:'confirmed'}
  // 两库有同名 Bot 与同文偏好，地址和记忆标识都不能互换。
  assert.throws(()=>memoryInput(records,foreign.target,[choice]),/SCOPE_DENIED/)
  assert.throws(()=>memoryInput(records,target,[choice,other]),/SCOPE_DENIED/)
  assert.throws(()=>memoryInput(records,target,[choice,choice]),/INVALID_REQUEST/)
  assert.throws(()=>memoryInput(records,target,[{...choice,revision:choice.revision+1}]),/REVISION_CONFLICT/)
  assert.throws(()=>memoryInput(records,target,[extra]),{message:'INVALID_REQUEST'})
  // 既不能替换目标，也不能将原选择改成另一条同样有效的本机偏好。
  const snapshot=memoryInput(records,target,[choice])
  assert.throws(()=>recheckMemoryInput(records,data.source,snapshot),/INPUT_MISMATCH/)
  assert.throws(()=>recheckMemoryInput(records,target,structuredClone(snapshot)),/INPUT_MISMATCH/)
  snapshot.refs[0]=approve(data,'另一项有效偏好。')
  assert.throws(()=>recheckMemoryInput(records,target,snapshot),/INPUT_MISMATCH/)
  // 对已核对对象增添字段或改正文时，重验不得沿用来路不明的输入。
  const changed=memoryInput(records,target,[choice])
  changed.packet.memories[0].body='不能写入错误的标记'
  assert.throws(()=>recheckMemoryInput(records,target,changed),{message:'INPUT_MISMATCH'})
  Object.assign(snapshot.packet,{tools:['夹带操作']})
  snapshot.refs[0]=choice
  assert.throws(()=>recheckMemoryInput(records,target,snapshot),/INPUT_MISMATCH/)
})

test('MEM-02 排队后重验草稿、能力、来源连续性及任职，不能以正文相同冒充旧授权',t=>{
  const data=setup(t)
  const {records,target}=data
  const choice=approve(data)
  const draft=memoryInput(records,target,[choice])
  records.db.prepare('UPDATE chats SET revision=revision+1 WHERE id=?').run(target.chatId)
  assert.throws(()=>recheckMemoryInput(records,target,draft),/INPUT_MISMATCH/)
  // 能力修订和记忆正文独立绑定。模拟异常写入未更新记忆修订，旧快照也应失效。
  const skill=memoryInput(records,target,[choice])
  records.db.exec('UPDATE skills SET revision=revision+1')
  assert.throws(()=>recheckMemoryInput(records,target,skill),/INPUT_MISMATCH/)
  const body=memoryInput(records,target,[choice])
  records.db.prepare('UPDATE personal_memory SET body=? WHERE id=?').run('已变化',choice.id)
  assert.throws(()=>recheckMemoryInput(records,target,body),/INPUT_MISMATCH/)
  // 来源存在缺口时不能再作为有效依据，重验也不能绕过该限制。
  const answer=memoryInput(records,target,[choice])
  records.db.exec('UPDATE chat_history SET requiredSeq=2')
  assert.throws(()=>recheckMemoryInput(records,target,answer),/SCOPE_DENIED/)
  records.db.exec('UPDATE chat_history SET requiredSeq=NULL')
  // 换任使先前确认不可用，连没有选择记忆的旧输入也必须重新核对。
  const empty=memoryInput(records,target,[])
  records.db.exec('UPDATE posts SET permission=permission+1')
  assert.throws(()=>recheckMemoryInput(records,target,answer),/SCOPE_DENIED/)
  assert.throws(()=>recheckMemoryInput(records,target,empty),/INPUT_MISMATCH/)
  records.db.exec('UPDATE posts SET active=0')
  assert.throws(()=>memoryInput(records,target,[]),/SCOPE_DENIED/)
})

test('MEM-02 重新打开只恢复确认决定，旧核对不跨连接复用，撤销后重开仍不可选',t=>{
  const data=setup(t)
  const {records,root,target}=data
  const choice=approve(data)
  const prior=memoryInput(records,target,[choice])
  records.db.close()
  // 重新核对可使用持久化决定，禁止只凭前一连接的临时对象直接提交。
  const back=new Records(root)
  t.after(()=>{if (back.db.isOpen) back.db.close()})
  assert.throws(()=>recheckMemoryInput(back,target,prior),/INPUT_MISMATCH/)
  const fresh=memoryInput(back,target,[choice])
  assert.deepEqual(recheckMemoryInput(back,target,fresh),prior.packet)
  // 再次重开后从库中核实撤销，不能按旧正文或旧连接的结果填入。
  revokeMemory(back,target,choice)
  back.db.close()
  const reopened=new Records(root)
  t.after(()=>reopened.db.close())
  assert.throws(()=>memoryInput(reopened,target,[choice]),/SCOPE_DENIED/)
  assert.deepEqual(memoryInput(reopened,target,[]).packet.memories,[])
})

/** 同时记录装配与交付前重验的可见条数或阻断码。断言不携带问题、资料或用户偏好原文。 */
function transactionChecks(data:ReturnType<typeof setup>,choice:ReturnType<typeof ref>,
                           snapshot:ReturnType<typeof memoryInput>) {
  const {records,target}=data
  // 若错误地返回了新快照，继续验证这份未提交内容能否通过交付前重验；装配被拦截时则用先前的合法快照。
  let queued=snapshot
  const checks=[
    ()=>{queued=memoryInput(records,target,[choice]);return queued.packet},
    ()=>recheckMemoryInput(records,target,queued)
  ]
  // 两个入口均须独立执行，不能因第一项被拒绝就认为另一个入口同样安全。
  return checks.map(check=>{
    try {return check().memories.length}
    catch (error) {return error instanceof Error?error.message:'未知异常'}
  })
}

test('MEM-02 未提交确认不能用于装配或交付，回滚后原提议仍需明确确认',t=>{
  const data=setup(t)
  const {records,source,target,input}=data
  const snapshot=memoryInput(records,target,[])
  const choice=ref(proposeMemory(records,source,input))
  const {db}=records
  // 外层决定尚未登记回执。业务表即使已能看到确认，整笔事务仍可能回滚。
  db.exec('BEGIN')
  try {
    assert.equal(confirmMemory(records,source,choice).state,'confirmed')
    assert.deepEqual(transactionChecks(data,choice,snapshot),['INVALID_REQUEST','INVALID_REQUEST'])
  } finally {db.exec('ROLLBACK')}
  // 回滚后未决定的偏好不可选。独立提交成功后按新核对结果可正常装配一次。
  assert.throws(()=>memoryInput(records,target,[choice]),/SCOPE_DENIED/)
  assert.equal(recheckMemoryInput(records,target,snapshot).memories.length,0)
  confirmMemory(records,source,choice)
  assert.deepEqual(transactionChecks(data,choice,memoryInput(records,target,[choice])),[1,1])
  assert.equal(db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
})

test('MEM-02 读事务保留旧确认时，另一连接撤销后装配和重验均不允许交付旧正文',t=>{
  const data=setup(t)
  const {records,root,target}=data
  const choice=approve(data)
  const snapshot=memoryInput(records,target,[choice])
  // 仅本例临时库启用 WAL，使读事务能保留旧页，同时让另一连接实际提交撤销。
  const {db}=records
  assert.equal(db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode,'wal')
  const other=new Records(root)
  const query='SELECT state FROM personal_memory WHERE id=?'
  db.exec('BEGIN')
  try {
    assert.equal(db.prepare(query).get(choice.id)?.state,'confirmed')
    revokeMemory(other,target,choice)
    // 两个连接看到相反的事实，证明重验仅重新执行同一条查询不足以核实当前决定。
    assert.equal(other.db.prepare(query).get(choice.id)?.state,'revoked')
    assert.equal(db.prepare(query).get(choice.id)?.state,'confirmed')
    assert.deepEqual(transactionChecks(data,choice,snapshot),['INVALID_REQUEST','INVALID_REQUEST'])
  } finally {
    db.exec('ROLLBACK')
    other.db.close()
  }
  // 退出快照后旧选择已失权，只有主动重新选择空清单才能得到空包。
  assert.deepEqual(transactionChecks(data,choice,snapshot),['SCOPE_DENIED','SCOPE_DENIED'])
  assert.equal(recheckMemoryInput(records,target,memoryInput(records,target,[])).memories.length,0)
  assert.equal(db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
})

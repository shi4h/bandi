import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {proposeMemory} from '../desktop/memory'
import {Channel} from '../desktop/channel'
import {beginHistory,finishHistory,historyPage,historySource} from '../desktop/history'
import {Records,type Address} from '../desktop/records'
import {cancelTask,checkTask,prepareTask,taskStatus,type TaskInput} from '../desktop/task'

/** 模拟单独的问答回执，不经过引擎。回答故意颠倒引用顺序，以验证下标按回答而非原输入解析。 */
function answer(records:Records,address:Address,text:string,complete=true) {
  const owner={...address,attemptId:randomUUID(),requestId:randomUUID()}
  const {db}=records
  db.exec('BEGIN')
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,address.scopeId,address.chatId)
  // 两个同名文件来自不同版本，草案不得把两份拼接或携带未选文件内容。
  const sources=['周一','周三'].map(version=>({id:randomUUID(),name:'例会.md',version,
    location:'第 1 段',parts:[{location:'第 1 段',text:'虚构原文'}]}))
  beginHistory(db,owner,{...address,botId:'research',permission:1,skill:'organize',skillRevision:1,
    revision:0,question:'仅属原聊天的提问',engine:'Codex',sources},
    {profileRef:'模拟配置',policyRevision:'1',clientVersion:'模拟版本',model:'模拟模型'})
  db.exec('COMMIT')
  // 非终态样本用于检查资料不完整时拒绝建草案。
  if (complete) finishHistory(records,owner,1,{...owner,output:[{type:'message',state:'completed',text,citations:[2,1]}]})
  return owner.attemptId
}

/** 每例建立独立测试库，问答历史为本地虚构样本，实际调用次数始终为零。 */
function fixture() {
  const root=mkdtempSync(join(tmpdir(),'bandi-task-'))
  const records=new Records(root)
  const {scopeId,chatId,chats}=records.locate()
  const address={scopeId,chatId}
  answer(records,address,'未选回答')
  const attemptId=answer(records,address,'日期待确认')
  const input:TaskInput={attemptId,revision:0,goal:'整理周报',criteria:'保留原出处',
    owner:'research',engine:'Antigravity',indices:[0]}
  return {root,records,address,other:{scopeId,chatId:chats[1].chatId},input,attemptId}
}

test('TASK-01 本地 · 只取所选回答与出处，重开和重复核对不新增草案或尝试',()=>{
  const {root,records,address,input,attemptId}=fixture()
  const status=taskStatus(records,address,attemptId)
  assert.deepEqual(status,{revision:0})
  assert.equal(records.db.prepare('SELECT count(*) n FROM task_drafts').get()?.n,0)
  const draft=prepareTask(records,address,input)
  // 接受一次引擎覆盖，不改原问答的引擎、当前默认值或原消息。
  assert.equal(draft.engine,'Antigravity')
  assert.equal(records.identity().defaultEngine,'Codex')
  assert.equal(draft.message,'日期待确认')
  assert.deepEqual(draft.sources.map(item=>item.version),['周三'])
  assert.doesNotMatch(JSON.stringify(draft),/未选回答|虚构原文|原聊天的提问/)
  // 提交回执丢失重送和页面重新核对均回到同一版本。
  assert.deepEqual(prepareTask(records,address,input),draft)
  assert.deepEqual(prepareTask(records,address,{...input,revision:1}),draft)
  records.db.close()
  const back=new Records(root)
  assert.deepEqual(checkTask(back,address,{attemptId,revision:1}),draft)
  assert.equal(back.db.prepare('SELECT count(*) n FROM task_drafts').get()?.n,1)
  assert.equal(back.db.prepare('SELECT count(*) n FROM attempts').get()?.n,2)
  assert.equal(back.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
  back.db.close()
})

test('TASK-01 本地 · 移除出处、编辑、取消与重新准备均拒绝迟到旧版',()=>{
  const {records,address,input,attemptId}=fixture()
  const first={attemptId,revision:1}
  prepareTask(records,address,input)
  const update={...input,revision:1,goal:'仅整理结论',indices:[],engine:'Codex' as const}
  const revised=prepareTask(records,address,update)
  assert.deepEqual(revised.sources,[])
  // 删减后原核对页和旧取消操作均不再有效，重复同样编辑不会增版。
  assert.equal(revised.revision,2)
  assert.deepEqual(prepareTask(records,address,update),revised)
  assert.throws(()=>checkTask(records,address,first),/REVISION_CONFLICT/)
  assert.throws(()=>cancelTask(records,address,first),/REVISION_CONFLICT/)
  assert.throws(()=>prepareTask(records,address,input),/REVISION_CONFLICT/)
  // 取消保留版本边界。旧提交不能将已删除引用带回，也不能隐式重建。
  const second={attemptId,revision:2}
  const canceled=cancelTask(records,address,second)
  assert.deepEqual(cancelTask(records,address,second),canceled)
  assert.deepEqual(taskStatus(records,address,attemptId),{revision:3})
  assert.throws(()=>checkTask(records,address,second),/REVISION_CONFLICT/)
  assert.throws(()=>prepareTask(records,address,update),/REVISION_CONFLICT/)
  // 用户主动重建后旧取消不得再次生效。草案不会变成正式任务或调用。
  const next=prepareTask(records,address,{...input,revision:canceled.revision})
  assert.equal(next.revision,4)
  assert.throws(()=>cancelTask(records,address,second),/REVISION_CONFLICT/)
  assert.throws(()=>prepareTask(records,address,{...update,revision:2}),/REVISION_CONFLICT/)
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,2)
  assert.equal(records.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
  records.db.close()
})

test('TASK-01 本地 · 拒绝空目标、空验收、多个负责人、伪造正文和非定稿来源',()=>{
  const {records,address,input,other}=fixture()
  for (const bad of [{goal:' '},{criteria:'\n'},{owner:''},{owner:['research','其他']},{owner:'research,其他'},
    {goal:'甲'.repeat(2001)},{indices:[0,0]},{indices:[2]},{indices:[-1]},{indices:Array(8001).fill(0)},
    {message:'页面伪造的正文'},{sources:[]},{engine:'其他'}])
    assert.throws(()=>prepareTask(records,address,{...input,...bad} as TaskInput))
  // 不得通过相同 Bot 或已知尝试编号越过范围和聊天。
  assert.throws(()=>prepareTask(records,other,input),/SCOPE_DENIED/)
  assert.throws(()=>prepareTask(records,{...address,scopeId:randomUUID()},input),/SCOPE_DENIED/)
  const running=answer(records,address,'未核实',false)
  assert.throws(()=>prepareTask(records,address,{...input,attemptId:running}),/SCOPE_DENIED/)
  assert.equal(records.db.prepare('SELECT count(*) n FROM task_drafts').get()?.n,0)
  records.db.close()
})

test('TASK-01 本地 · 选中出处失效、能力变更和撤权都不能复用原草案',()=>{
  const {records,address,input,attemptId,other}=fixture()
  prepareTask(records,address,input)
  const version={attemptId,revision:1}
  assert.throws(()=>checkTask(records,other,version),/SCOPE_DENIED/)
  // 即使同名同下标发生替换，也不能用新资料覆盖准备时的选择。
  records.db.prepare("UPDATE chat_history SET sources=json_set(sources,'$[0].version','其他') WHERE attemptId=?").run(attemptId)
  assert.throws(()=>checkTask(records,address,version),/SOURCE_CHANGED/)
  records.db.exec('UPDATE skills SET revision=2')
  assert.throws(()=>checkTask(records,address,version),/REVISION_CONFLICT/)
  // 原任职已撤销时，打开、重新编辑、核对或取消都不得读写旧内容。
  records.db.exec('UPDATE posts SET active=0')
  assert.throws(()=>taskStatus(records,address,attemptId),/SCOPE_DENIED/)
  assert.throws(()=>prepareTask(records,address,input),/SCOPE_DENIED/)
  assert.throws(()=>checkTask(records,address,version),/SCOPE_DENIED/)
  assert.throws(()=>cancelTask(records,address,version),/SCOPE_DENIED/)
  assert.equal(records.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
  records.db.close()
})

test('TASK-01 与 MEM-01 窗口白名单拒绝夹带决定、伪造来源、错误视图和跨聊天确认',()=>{
  const {records,address,other,input,attemptId}=fixture()
  const api=new Channel(records)
  const view={...address,op:'view.subscribe',revision:0,requestId:randomUUID(),viewId:randomUUID()}
  assert.ok(api.handle(view).snapshot)
  // 提议、草案、确认是三个明确的用户意图。不能使用视图订阅的同一编号代表所有决定。
  const prepare={...view,op:'task.prepare',requestId:randomUUID(),input}
  const proposal={...view,op:'memory.propose',requestId:randomUUID(),input:{attemptId,revision:0,
    botId:input.owner,kind:'preference',body:'周报只列核实的完成项'}}
  // 输入与操作通过白名单逐层检查，缺乏真实准入时不能旁路派发或修改生效状态。
  for (const cmd of [{...prepare,op:'task.confirm'},{...prepare,input:{...input,sources:[]}},
    {...proposal,input:{...proposal.input,state:'confirmed'}},{...proposal,input:{...proposal.input,source:'伪造'}},
    {...proposal,op:'chat.send'}]) assert.equal(api.handle(cmd).error,'INVALID_REQUEST')
  const draft=api.handle(prepare).task!
  assert.equal(draft.revision,1)
  const pending=api.handle(proposal).memory!
  assert.equal(pending.state,'proposed')
  // 聊天修订独立于任务和记忆修订，同一任职换聊天只共享已经确认的偏好。
  const list={...view,op:'memory.list',botId:input.owner}
  assert.deepEqual(api.handle(list).memories,[])
  const decide={...view,op:'memory.confirm',requestId:randomUUID(),input:{id:pending.id,revision:pending.revision}}
  const next={...view,...other,viewId:randomUUID()}
  assert.ok(api.handle(next).snapshot)
  assert.equal(api.handle(decide).error,'SCOPE_DENIED')
  assert.equal(api.handle({...decide,...other,viewId:next.viewId}).error,'SCOPE_DENIED')
  assert.equal(api.handle({...prepare,...other,requestId:randomUUID(),viewId:next.viewId}).error,'SCOPE_DENIED')
  // 正确的原聊天可核对回执，重复确认不产生额外记忆，撤职后不再透露内容。
  assert.ok(api.handle(view).snapshot)
  assert.equal(api.handle(decide).memory?.state,'confirmed')
  assert.equal(api.handle(decide).memory?.id,pending.id)
  assert.equal(api.handle(list).memories?.length,1)
  assert.equal(api.handle({...view,op:'task.status',attemptId}).status?.draft?.revision,1)
  records.db.exec('UPDATE posts SET active=0')
  for (const action of [decide,prepare,list]) assert.equal(api.handle(action).error,'SCOPE_DENIED')
  assert.equal(records.db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
  records.db.close()
})

test('缺少连续终态的回答不可作为出处、任务或记忆来源，回查不改写原记录',()=>{
  const {records,address,input,attemptId}=fixture()
  const {db}=records
  // 模拟快照仍有缺口但尝试状态误记为完成，以及终态序号缺失两种矛盾。
  for (const [seq,required] of [[1,3],[0,null]]) {
    db.prepare('UPDATE chat_history SET seq=?,requiredSeq=? WHERE attemptId=?').run(seq,required,attemptId)
    const item=historyPage(db,address).items.find(row=>row.attemptId===attemptId)!
    assert.equal(item.state,'unknown')
    assert.equal(item.text,'日期待确认')
    // 正文仍可读，但展示层和服务端都不能将其作为已定稿依据。
    assert.deepEqual(item.sources,[])
    assert.throws(()=>historySource(db,address,attemptId,0),/SCOPE_DENIED/)
    assert.throws(()=>prepareTask(records,address,input),/SCOPE_DENIED/)
    assert.throws(()=>proposeMemory(records,address,{attemptId,revision:0,botId:'research',kind:'preference',body:'核对日期'}),/SCOPE_DENIED/)
  }
  assert.equal(db.prepare('SELECT count(*) n FROM personal_memory').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM task_drafts').get()?.n,0)
  assert.equal(db.prepare('SELECT state FROM attempts WHERE id=?').get(attemptId)?.state,'completed')
  db.close()
})

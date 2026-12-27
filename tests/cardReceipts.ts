import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {Channel} from '../desktop/channel'
import {beginHistory,finishHistory} from '../desktop/history'
import {Records,type Address} from '../desktop/records'

/** 只在本次临时库登记零调用定稿。不同来源使用不同尝试标识，便于检查同文合并是否越过撤销边界。 */
function source(records:Records,address:Address) {
  const owner={...address,requestId:randomUUID(),attemptId:randomUUID()}
  const input={...address,botId:'research',skill:'organize',permission:1,skillRevision:1,revision:0,
    question:'如何写周报？',engine:'Codex' as const,sources:[]}
  // 不启动客户端，不给测试窗口任何模型调用能力。
  records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,address.scopeId,address.chatId)
  beginHistory(records.db,owner,input,{profileRef:'演练',model:'模拟',clientVersion:'示例',policyRevision:'1'})
  assert.ok(finishHistory(records,owner,1,{...owner,output:[{type:'message',state:'completed',text:'日期待核实',citations:[]}]}))
  return owner.attemptId
}

/** 两个连接只指向本例新建目录。重开、切换聊天和权限变更均用真实通道，退出只清理本例的已知库文件。 */
function fixture(t:TestContext) {
  const parent=realpathSync(tmpdir())
  const root=mkdtempSync(join(parent,'bandi-card-'))
  const records=new Records(root)
  const {scopeId,chatId,chats,botId}=records.locate()
  const address={scopeId,chatId}
  const attemptId=source(records,address)
  const connections=[records]
  // 先关闭所有测试连接，再核对新目录的真实位置，绝不递归删除其他文件。
  t.after(()=>{
    for (const connection of connections) if (connection.db.isOpen) connection.db.close()
    assert.ok(dirname(root)===parent && realpathSync(root)===root)
    unlinkSync(join(root,'bandi-p1.sqlite'))
    rmdirSync(root)
  })
  /** 独立订阅带有新的视图号，但业务重送仍使用第一次的请求号。 */
  function open(chat=chatId,connection=new Records(root)) {
    if (connection!==records) connections.push(connection)
    const api=new Channel(connection)
    const view={scopeId,chatId:chat,viewId:randomUUID(),revision:connection.locate({scopeId,chatId:chat}).revision}
    assert.ok(api.handle({...view,op:'view.subscribe',requestId:randomUUID()}).snapshot)
    return {api,view,db:connection.db}
  }
  const first=open(chatId,records)
  // 请求中的模拟文字只允许写入对应业务表，回执只保留摘要和修订号。
  const prepare={...first.view,op:'task.prepare',requestId:randomUUID(),input:{
    attemptId,revision:0,goal:'整理本周进展',criteria:'区分待核实项',indices:[],owner:botId,engine:'Codex'}}
  const propose={...first.view,op:'memory.propose',requestId:randomUUID(),input:{
    attemptId,revision:0,botId,kind:'preference',body:'只列已核实日期'}}
  return {...first,open,records,prepare,propose,other:chats[1].chatId,address}
}

test('卡片请求号跨意图、跨聊天及与聊天写入双向互斥，失败不占号',t=>{
  const {api,view,open,other,db,propose,prepare}=fixture(t)
  const {requestId,input}=propose
  assert.equal(api.handle({...propose,input:{...input,botId:'其他'}}).error,'SCOPE_DENIED')
  const memory=api.handle(propose).memory!
  const decision={id:memory.id,revision:memory.revision}
  // 合法操作必须另有一次决定，重复同号不能把提议变成已确认、取消或另一份提议。
  for (const op of ['memory.confirm','memory.cancel'])
    assert.equal(api.handle({...view,op,requestId,input:decision}).error,'REQUEST_CONFLICT')
  assert.equal(api.handle({...prepare,requestId}).error,'REQUEST_CONFLICT')
  assert.equal(api.handle({...propose,input:{...input,body:'改用新规则'}}).error,'REQUEST_CONFLICT')
  const remote=open(other)
  assert.equal(remote.api.handle({...propose,...remote.view}).error,'REQUEST_CONFLICT')
  // 聊天写入与卡片共用全局编号。失败必须回滚草稿修订，不能让用户输入被抢先改写。
  const save={...view,op:'draft.save',requestId,body:'另一个问题',engine:''}
  assert.equal(api.handle(save).error,'REQUEST_CONFLICT')
  assert.equal(db.prepare('SELECT revision FROM chats WHERE id=?').get(view.chatId)?.revision,0)
  const fresh=randomUUID()
  assert.equal(api.handle({...save,requestId:fresh}).accepted,1)
  assert.equal(api.handle({...prepare,requestId:fresh,revision:1}).error,'REQUEST_CONFLICT')
  // 旧卡可只读回查，不受后来聊天修订影响。不得在新的请求号下沿用过期修订发起写入。
  assert.deepEqual(api.handle(propose).memory,memory)
  assert.equal(api.handle(prepare).error,'REVISION_CONFLICT')
  assert.equal(db.prepare('SELECT count(*) n FROM accepted_requests').get()?.n,2)
  assert.equal(db.prepare('SELECT state FROM personal_memory').get()?.state,'proposed')
})

test('草案重开只读回查原修订，取消后不得恢复旧目标或覆盖后续草案',t=>{
  const {api,open,prepare,view,db}=fixture(t)
  const first=api.handle(prepare).task!
  const remote=open()
  const changes=remote.db.prepare('SELECT total_changes() AS n')
  const before=changes.get()?.n
  assert.deepEqual(remote.api.handle({...prepare,viewId:remote.view.viewId}).task,first)
  assert.equal(changes.get()?.n,before)
  // 重送参数变动首先核对编号，换号后才可按实际修订编辑。
  const edit={...prepare,input:{...prepare.input,goal:'新版目标',revision:1}}
  assert.equal(api.handle(edit).error,'REQUEST_CONFLICT')
  assert.equal(api.handle({...edit,requestId:randomUUID()}).task?.revision,2)
  assert.equal(api.handle(prepare).error,'REVISION_CONFLICT')
  const cancel={...view,op:'task.cancel',requestId:randomUUID(),input:{attemptId:first.attemptId,revision:2}}
  // 取消回执只对应当时那一版。下一份草案出现后，旧取消不再返回成功。
  assert.equal(api.handle({...cancel,requestId:prepare.requestId}).error,'REQUEST_CONFLICT')
  assert.equal(api.handle(cancel).error,undefined)
  assert.equal(api.handle(cancel).error,undefined)
  assert.equal(api.handle({...edit,requestId:randomUUID(),input:{...edit.input,revision:3}}).task?.revision,4)
  assert.equal(api.handle(cancel).error,'REVISION_CONFLICT')
  assert.equal(db.prepare('SELECT revision FROM task_drafts').get()?.revision,4)
})

test('提议修改、取消、同文重提及重开后，旧回执不会新建候选或泄露已失效文字',t=>{
  const {api,open,db,propose,view}=fixture(t)
  const first=api.handle(propose).memory!
  const edit={...propose,requestId:randomUUID(),input:{...propose.input,revision:first.revision,body:'单列待确认项'}}
  const current=api.handle(edit).memory!
  assert.deepEqual(api.handle(edit).memory,current)
  assert.equal(api.handle(propose).error,'REVISION_CONFLICT')
  // 决定关闭旧候选后，以新编号重提同文也不允许重新解释原始请求。
  const cancel={...view,op:'memory.cancel',requestId:randomUUID(),input:{id:current.id,revision:current.revision}}
  assert.equal(api.handle(cancel).error,undefined)
  assert.equal(api.handle({...edit,requestId:randomUUID(),input:{...edit.input,revision:0}}).memory?.revision,3)
  db.close()
  const back=open()
  assert.equal(back.api.handle({...cancel,...back.view}).error,undefined)
  // 重新打开窗口只认数据库中的实际决定，回执表不存提议及回答原文。
  assert.deepEqual(back.api.handle({...edit,...back.view}),{requestId:edit.requestId,error:'REVISION_CONFLICT'})
  assert.equal(back.db.prepare('SELECT count(*) n FROM personal_memory').get()?.n,2)
  const audit=back.db.prepare('SELECT * FROM card_receipts').all()
  assert.doesNotMatch(JSON.stringify(audit),/日期|核实|待确认/)
})

test('跨聊天撤销使原确认及合并回执均失效，恢复同文必须另行决定，失权不透露任何正文',t=>{
  const {api,view,open,records,address,propose,other,db}=fixture(t)
  /** 每次确认均绑定本次来源及修订；不同来源即使正文相同也不能挪用确认权。 */
  function confirm(attemptId:string) {
    const proposal={...propose,requestId:randomUUID(),input:{...propose.input,attemptId}}
    const item=api.handle(proposal).memory!
    const request={...view,op:'memory.confirm',requestId:randomUUID(),input:{id:item.id,revision:item.revision}}
    const accepted=api.handle(request).memory!
    assert.deepEqual(api.handle(request).memory,accepted)
    return {proposal,request,accepted}
  }
  const original=confirm(propose.input.attemptId)
  const merged=confirm(source(records,address))
  assert.deepEqual(original.accepted,merged.accepted)
  const remote=open(other)
  // 同范围的另一聊天可以撤销，不能以原确认号改作撤销。
  const revoke={...original.request,...remote.view,op:'memory.revoke'}
  assert.equal(remote.api.handle(revoke).error,'REQUEST_CONFLICT')
  revoke.requestId=randomUUID()
  assert.deepEqual(remote.api.handle(revoke).memories,[])
  const later=confirm(propose.input.attemptId)
  assert.notEqual(later.accepted.id,original.accepted.id)
  // 迟到的撤销仅查回结果，保留新确认。旧确认也不能指向替代项。
  assert.deepEqual(remote.api.handle(revoke).memories,[later.accepted])
  for (const {proposal,request} of [original,merged]) {
    assert.deepEqual(api.handle(proposal),{requestId:proposal.requestId,error:'REVISION_CONFLICT'})
    assert.deepEqual(api.handle(request),{requestId:request.requestId,error:'REVISION_CONFLICT'})
  }
  // 真实撤权与候选失效产生不同反馈，二者都不得返回旧正文。
  db.exec('UPDATE posts SET permission=2')
  assert.equal(api.handle(later.proposal).error,'SCOPE_DENIED')
  assert.deepEqual(api.handle(later.request),{requestId:later.request.requestId,error:'SCOPE_DENIED'})
  assert.equal(remote.api.handle(revoke).error,'SCOPE_DENIED')
})

test('回执登记故障同时回滚任务草案、记忆与编号，修复后原请求只生效一次',t=>{
  const {api,db,prepare,propose}=fixture(t)
  // 故障发生在业务变更和全局编号登记之后，验证回滚覆盖完整受理事务。
  db.exec("CREATE TRIGGER stop_receipt AFTER INSERT ON card_receipts BEGIN SELECT RAISE(ABORT,'测试回滚'); END")
  for (const command of [prepare,propose]) assert.equal(api.handle(command).error,'UNAVAILABLE')
  for (const table of ['task_drafts','personal_memory','card_receipts','accepted_requests'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get()?.n,0)
  db.exec('DROP TRIGGER stop_receipt')
  // 重试只产生草案和候选，不创建任务执行或引擎调用。
  assert.equal(api.handle(prepare).task?.revision,1)
  assert.equal(api.handle(propose).memory?.revision,1)
  assert.equal(db.prepare('SELECT count(*) n FROM accepted_requests').get()?.n,2)
  assert.equal(db.prepare('SELECT sum(calls) n FROM attempts').get()?.n,0)
})

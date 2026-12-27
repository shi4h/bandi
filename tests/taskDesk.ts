import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {Channel} from '../desktop/channel'
import type {Simulation} from '../desktop/dispatch'
import {beginHistory,finishHistory} from '../desktop/history'
import type {Provider} from '../desktop/question'
import {Records} from '../desktop/records'
import {preview,resolveSelection} from '../desktop/sources'
import type {Simulator} from '../desktop/step'
import type {TaskHarness} from '../desktop/taskDesk'

const excerpt='计划 6 月 18 日上线。'
const message='日期待确认'
const candidate=excerpt+' [1]\n待核实：最终日期。'
type Packet=Parameters<Simulator>[0]

/** 独立构造可通过问答核对的假提供方，检验问答资格不能替代独立任务执行器。 */
function questions(scopeId:string,permission:number):Provider {
  const current={scopeId,engine:'Codex' as const,clientVersion:'虚构版本',profileRef:'本地问答',accountRef:'虚构身份',
    model:'问答目标',policyRevision:'1',toolsRevision:'1',permissionRevision:String(permission),
    isolatedContext:true,nativeMemory:false,threadReadOnly:true,turnReadOnly:true,
    nativeApprovalEnforced:true,hostActionsDisabled:true}
  const runId=randomUUID(),verifiedAt=Date.now()
  const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>[id,{result:'passed',runId,evidenceRef:id}]))
  const evidence={kind:'observed',profile:current,checks,runId,verifiedAt,expiresAt:verifiedAt+60000}
  // 只需要核对，不启动问答。任何任务若误用问答通道，测试将无法得到预期的任务结果。
  return ()=>({current,evidence,recipient:'模拟问答',notice:'仅供本机',transport:async()=>{throw Error('禁止调用问答')}})
}

/** 每项测试新建一个虚构来源和独立个人库。重开时只访问本项测试的同一个目录。 */
function fixture(t:TestContext,enabled=true) {
  const parent=realpathSync(tmpdir()),root=mkdtempSync(join(parent,'bandi-desk-'))
  const records=new Records(root),{db}=records
  const {scopeId,chatId,revision,botId,permission,skill,skillRevision,chats}=records.locate()
  const view={scopeId,chatId,revision,viewId:randomUUID()}
  // 真实解析一段虚构资料，来源消息不使用派发配置或执行回执。
  const path=join(root,'例会.md')
  writeFileSync(path,excerpt,{flag:'wx'})
  const {id,version}=preview(path)
  const source=resolveSelection({id,version,path,location:'第 1 段'})
  const attemptId=randomUUID(),owner={scopeId,chatId,requestId:randomUUID(),attemptId}
  // 原回答单独登记为零调用定稿。新问题仍留在原聊天，不能被任务接管。
  db.prepare("UPDATE chats SET body='另一道问题' WHERE id=?").run(chatId)
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(attemptId,scopeId,chatId)
  beginHistory(db,owner,{scopeId,chatId,revision,botId,permission,skill,skillRevision,engine:'Codex',
    question:'何时上线？',sources:[source]},{profileRef:'本机',policyRevision:'1',clientVersion:'虚构',model:'问答'})
  assert.ok(finishHistory(records,owner,1,{...owner,output:[{type:'message',state:'completed',text:message,citations:[1]}]}))
  // 隔离的模拟器固定回填本次三标识，记录实际收到的任务内容，允许单独挂起以观察竞争和切换。
  const target:Simulation={scopeId,purpose:'task-simulation',engine:'Codex',profileRef:'任务内部配置',
    model:'本机任务',policyRevision:'1'}
  const calls:Packet[]=[]
  const harness:TaskHarness={target:()=>target,simulate:async packet=>{
    const {attemptId,sessionId,turnId}=packet
    calls.push(packet)
    return {attemptId,sessionId,turnId,state:'submitted',result:candidate}
  }}
  const api=new Channel(records,questions(scopeId,permission),enabled?harness:undefined)
  t.after(()=>{
    // 仅清理本次分配的临时目录，避免失败样本留下测试库及原件。
    api.close()
    if (db.isOpen) db.close()
    assert.equal(dirname(realpathSync(root)),parent)
    rmSync(root,{recursive:true,force:true})
  })
  // 视图修订来自聊天，草案修订来自回答，两种修订不能互相替代。
  const other={...view,viewId:randomUUID(),chatId:chats[1].chatId}
  assert.equal(api.handle({...view,op:'view.subscribe',requestId:randomUUID()}).viewId,view.viewId)
  const input={attemptId,revision:0,goal:'整理上线计划',criteria:'标注日期出处',owner:botId,engine:'Codex',indices:[0]}
  const prepared=api.handle({...view,op:'task.prepare',requestId:randomUUID(),input})
  assert.equal(prepared.status?.draft?.revision,1)
  const review={...view,op:'task.review',requestId:randomUUID(),input:{attemptId,revision:1}}
  return {api,harness,target,calls,records,root,path,view,other,input,review,prepared,permission,skillRevision}
}

type Sample=ReturnType<typeof fixture>

/** 只有本地核验过的单一原件能换取确认票据。返回值不含文件路径、宿主目标或模拟器。 */
function confirmation({api,review,path,view}:Sample) {
  const checked=api.handle({...review,requestId:randomUUID()},[path])
  const offer=checked.status?.offer
  assert.ok(offer?.reviewId)
  assert.deepEqual(offer,{model:'本机任务',allowance:1,reviewId:offer.reviewId})
  assert.ok(!JSON.stringify(checked).includes('任务内部配置'))
  assert.ok(!JSON.stringify(checked).includes(JSON.stringify(path)))
  return {...view,op:'task.confirm',requestId:randomUUID(),input:{...review.input,reviewId:offer.reviewId}}
}

/** 按任务、实际执行、文档和出处分别核对，不能只看本次窗口是否收到响应。 */
function counts(records:Records,expected:number[]) {
  const rows=['local_tasks','task_runs','documents','document_sources'].map(table=>
    records.db.prepare('SELECT count(*) n FROM '+table).get()!.n)
  assert.deepEqual(rows,expected)
}

test('TASK-02 可通过普通问答核对仍无任务许可，伪造目标、路径或引擎不能启用入口',async t=>{
  const {api,view,review,prepared,permission,skillRevision,path,records}=fixture(t,false)
  const question=api.handle({...view,op:'chat.check',requestId:randomUUID(),permission,skillRevision})
  assert.equal(question.review?.delivery?.recipient,'模拟问答')
  assert.equal(prepared.status?.offer,undefined)
  // 通过问答取得的核对号，不能以任何方式换取任务执行或发布权限。
  const request={...review,op:'task.confirm',input:{...review.input,reviewId:question.review!.delivery!.id}}
  assert.equal((await api.receive(review,[path])).error,'CAPABILITY_UNVERIFIED')
  assert.equal((await api.receive(request)).error,'CAPABILITY_UNVERIFIED')
  for (const op of ['task.publish','task.source']) {
    const extra=op==='task.source'?{index:0}:{}
    assert.equal(api.handle({...view,op,requestId:randomUUID(),confirmationId:randomUUID(),...extra}).error,'CAPABILITY_UNVERIFIED')
  }
  counts(records,[0,0,0,0])
})

test('TASK-02 确认只接受核对编号，窗口不能夹带权限、路径、配置或替换正文',async t=>{
  const sample=fixture(t)
  const {api,records,path,calls,review}=sample
  const confirm=confirmation(sample)
  for (const extra of [{target:sample.target},{paths:[path]},{allowance:10},{simulate:true},{message:'替换'}]) {
    // 同时覆盖视图层和表单层的严格白名单。
    assert.equal((await api.receive({...confirm,...extra})).error,'INVALID_REQUEST')
    assert.equal((await api.receive({...confirm,input:{...confirm.input,...extra}})).error,'INVALID_REQUEST')
    assert.equal(api.handle({...review,input:{...review.input,...extra}},[path]).error,'INVALID_REQUEST')
  }
  assert.equal(api.handle(confirm).error,'INVALID_REQUEST')
  assert.equal((await api.receive(confirm,[path])).error,'SCOPE_DENIED')
  assert.equal((await api.receive({...confirm,input:{...confirm.input,reviewId:randomUUID()}})).error,'REVISION_CONFLICT')
  assert.equal(calls.length,0)
  counts(records,[0,0,0,0])
})

test('TASK-02 重新选材、取消选择、改稿、重新订阅与切换视图均使旧核对失效',async t=>{
  const sample=fixture(t)
  const {api,path,view,other,review,records,calls,input}=sample
  const first=confirmation(sample),second=confirmation(sample)
  assert.equal((await api.receive(first)).error,'REVISION_CONFLICT')
  const canceled=api.handle(review,[])
  assert.equal(canceled.status?.offer?.reviewId,undefined)
  assert.equal((await api.receive(second)).error,'REVISION_CONFLICT')
  // 失败重选也不可退回旧路径。相同视图重连只恢复本地记录。
  const bad=confirmation(sample)
  assert.equal(api.handle(review,[path,path]).error,'SOURCE_CHANGED')
  assert.equal((await api.receive(bad)).error,'REVISION_CONFLICT')
  const stale=confirmation(sample)
  api.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  assert.equal((await api.receive(stale)).error,'REVISION_CONFLICT')
  // 原视图不能继续使用票据，新视图也不能借标识引用另一个聊天。
  const old=confirmation(sample)
  api.handle({...other,op:'view.subscribe',requestId:randomUUID()})
  assert.equal((await api.receive(old)).error,'SCOPE_DENIED')
  assert.equal((await api.receive({...old,...other})).error,'REVISION_CONFLICT')
  api.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  assert.equal((await api.receive(old)).error,'REVISION_CONFLICT')
  // 编辑时去掉唯一来源，改稿后的快捷入口应关闭；即使保留旧编号也无法提交。
  const before=confirmation(sample)
  const changed=api.handle({...view,op:'task.prepare',requestId:randomUUID(),input:{...input,revision:1,indices:[]}})
  assert.equal(changed.status?.draft?.revision,2)
  assert.equal(changed.status?.offer,undefined)
  assert.equal((await api.receive(before)).error,'REVISION_CONFLICT')
  assert.equal(calls.length,0)
  counts(records,[0,0,0,0])
})

test('TASK-02 确认前目标或原件变化拒绝并消费票据',async t=>{
  const sample=fixture(t)
  const {target,path,api,calls,records}=sample
  const old=confirmation(sample)
  target.policyRevision='2'
  assert.equal((await api.receive(old)).error,'CAPABILITY_UNVERIFIED')
  target.policyRevision='1'
  assert.equal((await api.receive(old)).error,'REVISION_CONFLICT')
  // 受理前的目标校验抛错时也要消费原票。恢复配置后，必须重新核对才能发起任务。
  const invalid=confirmation(sample)
  target.profileRef='shared-memory-on'
  assert.equal((await api.receive(invalid)).error,'CAPABILITY_UNVERIFIED')
  target.profileRef='任务内部配置'
  assert.equal((await api.receive(invalid)).error,'REVISION_CONFLICT')
  // 同名资料变化时不执行任务，也不能把原件变化当作已重新授权。
  const original=confirmation(sample)
  writeFileSync(path,'新的日期')
  assert.equal((await api.receive(original)).error,'SOURCE_CHANGED')
  assert.equal((await api.receive(original)).error,'REVISION_CONFLICT')
  assert.equal(calls.length,0)
  counts(records,[0,0,0,0])
})

test('TASK-02 聊天修订改变不能续用或改造原票据',async t=>{
  // 来源版本含修改时间，覆盖后改回同文不恢复旧版本。修订竞争必须在另一份完整原件上单测。
  const sample=fixture(t)
  const {api,view,calls,records}=sample
  const ticket=confirmation(sample)
  // 既不能拿旧聊天修订确认，也不能把核对票据直接移到新草稿上。
  const saved=api.handle({...view,op:'draft.save',requestId:randomUUID(),body:'新草稿',engine:''})
  assert.equal(saved.accepted,view.revision+1)
  assert.equal((await api.receive(ticket)).error,'REVISION_CONFLICT')
  assert.equal((await api.receive({...ticket,revision:saved.accepted})).error,'REVISION_CONFLICT')
  assert.equal(calls.length,0)
  counts(records,[0,0,0,0])
})

for (const state of ['failed','unknown'] as const) {
  const label=state==='failed'?'明确失败':'失联待核实'
  test('TASK-02 执行'+label+'，重新查看、尝试发布和重送确认都不重复执行',async t=>{
    const sample=fixture(t)
    const {api,harness,calls,records,view,input}=sample
    harness.simulate=async packet=>{
      // 失联没有合法终态，既不能冒充未启动释放名额，也不能把异常文本展示成候选文档。
      calls.push(packet)
      if (state==='unknown') throw Error('不应展示的执行器内部信息')
      const {sessionId,turnId,attemptId}=packet
      return {sessionId,turnId,attemptId,state:'failed'}
    }
    const confirm=confirmation(sample)
    const result=await api.receive(confirm)
    const work=result.status?.work
    assert.equal(work?.state,state)
    assert.equal(work?.document,undefined)
    // 未进入提交的任务没有可发布首版。只允许查询同一状态及安全原因。
    assert.ok(work?.reason)
    assert.ok(!JSON.stringify(result).includes('执行器内部信息'))
    const publish={...view,op:'task.publish',requestId:randomUUID(),confirmationId:confirm.requestId}
    const lookup={...view,op:'task.status',requestId:randomUUID(),attemptId:input.attemptId}
    assert.deepEqual(api.handle(publish).status?.work,work)
    assert.deepEqual(api.handle(lookup).status?.work,work)
    // 同一确认回执只查原状态。新请求号既不能重用旧票，也不能重试失败或失联的尝试。
    assert.deepEqual((await api.receive(confirm)).status?.work,work)
    assert.equal((await api.receive({...confirm,requestId:randomUUID()})).error,'REVISION_CONFLICT')
    assert.equal(calls.length,1)
    counts(records,[1,1,0,0])
  })
}

test('TASK-02 执行中双击、切换与丢回执，重开按原确认或来源答复恢复同一个首版',async t=>{
  const sample=fixture(t)
  const {api,harness,other,view,records,calls,root,input}=sample
  let release!:()=>void
  const wait=new Promise<void>(done=>{release=done})
  const execute=harness.simulate
  // 人为让首次响应迟到。第二次点击即使换请求号也不得领取同一步骤。
  harness.simulate=async packet=>{const response=execute(packet);await wait;return response}
  const confirm=confirmation(sample)
  const pending=api.receive(confirm)
  assert.equal(records.db.isTransaction,false)
  assert.equal(calls.length,1)
  // 首次执行尚无可靠终态。重送仅查看已受理的同一项任务，不能等待或发起第二次执行。
  const inFlight=(await api.receive(confirm)).status?.work
  assert.equal(inFlight?.confirmationId,confirm.requestId)
  assert.equal(inFlight?.state,'unknown')
  assert.equal(inFlight.document,undefined)
  assert.equal((await api.receive({...confirm,requestId:randomUUID()})).error,'REVISION_CONFLICT')
  counts(records,[1,1,0,0])
  // 在任务运行中确认原聊天仍可继续编辑，切换之后不得把原任务结果送到新窗口。
  const saved=api.handle({...view,op:'draft.save',requestId:randomUUID(),body:'新问题',engine:''})
  assert.equal(saved.accepted,view.revision+1)
  assert.deepEqual((await api.receive(confirm)).status?.work,inFlight)
  api.handle({...other,op:'view.subscribe',requestId:randomUUID()})
  release()
  assert.deepEqual(await pending,{requestId:confirm.requestId,error:'SCOPE_DENIED'})
  counts(records,[1,1,1,1])
  const lookup={op:'task.status',requestId:randomUUID(),attemptId:input.attemptId}
  assert.equal(api.handle({...other,...lookup}).error,'SCOPE_DENIED')
  assert.equal((await api.receive({...confirm,...other})).error,'SCOPE_DENIED')
  // 故意丢失确认回执并关闭连接。只靠原回答号或原确认请求查回，禁止恢复时再次跑模拟器。
  api.close()
  records.db.close()
  const reopened=new Records(root)
  const back=new Channel(reopened,undefined,harness)
  try {
    const current={...view,viewId:randomUUID(),revision:saved.accepted}
    back.handle({...current,op:'view.subscribe',requestId:randomUUID()})
    const work=back.handle({...current,...lookup}).status?.work
    assert.equal(work?.confirmationId,confirm.requestId)
    assert.equal(work?.document?.body,candidate)
    // 新窗口标识仅用于本次路由，原聊天修订仍是当时意图的一部分，不能套用新修订。
    const retry={...confirm,viewId:current.viewId}
    assert.deepEqual((await back.receive(retry)).status?.work,work)
    assert.equal((await back.receive({...confirm,...current})).error,'REQUEST_CONFLICT')
    assert.equal((await back.receive({...retry,requestId:randomUUID()})).error,'REVISION_CONFLICT')
    assert.deepEqual(back.handle({...current,...lookup}).status?.work,work)
    assert.equal(reopened.locate(view).draft.body,'新问题')
    assert.equal(calls.length,1)
    counts(reopened,[1,1,1,1])
  } finally {back.close();reopened.db.close()}
})

test('TASK-02 已受理的同号重送只读冻结方案，核对号、来源、版本、目标与权限逐项复核',async t=>{
  const sample=fixture(t)
  const {api,target,path,records,calls,prepared}=sample
  const confirm=confirmation(sample)
  // 其他业务已经占用的编号不能消费本次核对票；使用本次唯一编号才能首次受理。
  assert.equal((await api.receive({...confirm,requestId:prepared.requestId})).error,'REQUEST_CONFLICT')
  assert.equal(calls.length,0)
  const result=await api.receive(confirm)
  assert.equal(result.status?.work?.document?.body,candidate)
  // 改变本轮虚构原件，再次确认仍只能读已接受结果，不能校验新原件或重发任务。
  writeFileSync(path,'同名文件已被替换')
  const writes=()=>records.db.prepare('SELECT total_changes() n').get()?.n
  const before=writes()
  assert.deepEqual(await api.receive(confirm),result)
  // 编号已受理后，任一输入改变均不能查回原结果，也不能给同票登记第二个决定。
  for (const extra of [{reviewId:randomUUID()},{attemptId:randomUUID()},{revision:2}]) {
    const changed={...confirm,input:{...confirm.input,...extra}}
    assert.equal((await api.receive(changed)).error,'REQUEST_CONFLICT')
  }
  target.model='另一个目标'
  assert.equal((await api.receive(confirm)).error,'REQUEST_CONFLICT')
  target.model='本机任务'
  assert.equal(writes(),before)
  // 在隔离测试库故意替换来源定稿，回执只允许重查当时的输入摘要，不能带入改写后的正文。
  records.db.prepare('UPDATE chat_history SET text=?').run('另一段回答')
  assert.equal((await api.receive(confirm)).error,'SOURCE_CHANGED')
  records.db.prepare('UPDATE chat_history SET text=?').run(message)
  // 能力或权限修订失效时，旧回执不能充当继续查看原任务的授权。
  records.db.exec('UPDATE skills SET revision=revision+1')
  assert.equal((await api.receive(confirm)).error,'REVISION_CONFLICT')
  records.db.exec('UPDATE posts SET permission=permission+1')
  assert.equal((await api.receive(confirm)).error,'SCOPE_DENIED')
  assert.equal(calls.length,1)
  counts(records,[1,1,1,1])
})

test('DOC-01 出处落库失败保留候选，重新发布只保存同一版，不重跑执行器',async t=>{
  const sample=fixture(t)
  const {records,api,calls,view,path,input}=sample
  const confirm=confirmation(sample)
  records.db.exec("CREATE TEMP TRIGGER reject_source BEFORE INSERT ON document_sources BEGIN SELECT RAISE(ABORT,'模拟磁盘故障'); END")
  const first=await api.receive(confirm)
  assert.equal(first.status?.work?.state,'submitted')
  assert.equal(first.status?.work?.document,undefined)
  // 保存未完成时既不能显示未经核验的候选，也不能泄露底层异常。
  assert.ok(!JSON.stringify(first).includes('模拟磁盘故障')&&!JSON.stringify(first).includes('待核实：最终日期。'))
  counts(records,[1,1,0,0])
  const publish={...view,op:'task.publish',requestId:randomUUID(),confirmationId:confirm.requestId}
  assert.equal(api.handle({...publish,result:'替换正文'}).error,'INVALID_REQUEST')
  assert.equal(api.handle(publish).status?.work?.document,undefined)
  // 解除临时故障并再次发布，完整回查同一版本和出处，确认没有新的执行消耗。
  records.db.exec('DROP TRIGGER reject_source')
  // 重新送达原确认只查未保存状态，不能偷偷替用户重试首版发布。
  assert.deepEqual((await api.receive(confirm)).status,first.status)
  counts(records,[1,1,0,0])
  const restored=api.handle(publish).status?.work?.document
  assert.equal(restored?.body,candidate)
  assert.equal(restored?.version,1)
  assert.deepEqual(api.handle({...publish,requestId:randomUUID()}).status?.work?.document,restored)
  const lookup={...view,op:'task.status',attemptId:input.attemptId,requestId:randomUUID()}
  assert.deepEqual(api.handle(lookup).status?.work?.document,restored)
  // 取消、重复选择、有效原件、同名替换分别反馈，错误原件不会覆盖已保存版本。
  const source={...publish,op:'task.source',index:0}
  assert.equal(api.handle(source).source,undefined)
  assert.equal(api.handle(source,[path,path]).error,'INVALID_REQUEST')
  assert.deepEqual(api.handle(source,[path]).source,{available:true,text:excerpt})
  writeFileSync(path,'错误版本')
  assert.deepEqual(api.handle(source,[path]).source,{available:false})
  assert.deepEqual(api.handle(lookup).status?.work?.document,restored)
  assert.equal(calls.length,1)
  counts(records,[1,1,1,1])
})

test('DOC-01 错误事实不会被误判为临时磁盘故障，关闭再查仍不提供未核实正文',async t=>{
  const sample=fixture(t)
  const {api,harness,view,input,records}=sample
  // 候选有合法编号，但日期与该编号对应的原文不一致。
  harness.simulate=async({sessionId,turnId,attemptId})=>({
    sessionId,turnId,attemptId,state:'submitted',result:'改成 9 月 8 日。 [1]'
  })
  const accepted=await api.receive(confirmation(sample))
  const work=accepted.status?.work
  assert.ok(work?.reason?.includes('出处或版本不符'))
  assert.ok(!JSON.stringify(work).includes('9 月 8 日'))
  const recheck=api.handle({...view,op:'task.status',attemptId:input.attemptId,requestId:randomUUID()})
  assert.deepEqual(recheck.status?.work,work)
  counts(records,[1,1,0,0])
})

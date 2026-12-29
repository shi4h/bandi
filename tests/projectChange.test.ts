import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {appendFileSync,writeFileSync} from 'node:fs'
import {test,type TestContext} from 'node:test'
import {history} from '../desktop/authRecords'
import {exitImpact} from '../desktop/exitImpact'
import {enableLoginForm} from '../desktop/loginForm'
import {planList} from '../desktop/planDesk'
import {PlanService} from '../desktop/planService'
import {recordProjectChange} from '../desktop/projectChange'
import {loginProposalInput,reserveProject} from '../desktop/projectCodex'
import {meterView} from '../desktop/queueMeter'
import {items} from '../desktop/queueRecords'
import {isolateProject} from '../desktop/queueState'
import {cancelAuthChange,confirmRecordedChange} from './authFixture'
import {after,decide,harness,prior} from './authHarness'
import {seedLoginProposal} from './projectLoginFixture'

test('DUAL-01 确认登录和分页只建原分工，A 仅授权前端，B 无目录、额度和执行尝试',t=>{
  const h=harness(t,seedLoginProposal),{db,key,home}=h
  const rows=items(db)
  assert.equal(rows.length,3)
  const login=rows.find(item=>item.step===key.stepId)!
  const order=rows.find(item=>item.scope!==key.scopeId)!
  // 任务与计量独立。预留前也不能借用一个虚构尝试号发起追加或顺带启动另一项目。
  assert.equal(login.source.input,loginProposalInput)
  assert.equal(login.source.title,'开发登录表单')
  assert.equal(login.source.paths.length,1)
  assert.deepEqual(order.source.paths,[])
  assert.equal(order.source.executor,'小谭')
  assert.equal(meterView(db,order.scope,order.taskId).limit,0)
  assert.deepEqual(meterView(db,key.scopeId,key.taskId),{capacity:1,limit:2,used:0,held:0,occupied:0,revision:1})
  assert.throws(()=>recordProjectChange({db,home,key,auth:h.service,attemptId:randomUUID()}))
  assert.ok(items(db).every(row=>!row.attemptId&&row.state==='queued'))
  assert.equal(h.contents(),prior)
})

/** 仅在新建单测库代入虚构提议回包，写入和待批命令均走实际审批服务，不模拟追加接收或停止。 */
async function writing(t:TestContext) {
  const h=harness(t,seedLoginProposal),{db,home,key}=h
  const caseId='W17-1357246813572468'
  const run=reserveProject({db,home,key,auth:h.service,caseId})
  const links={thread:'a'.repeat(64),turn:'b'.repeat(64),installation:'c'.repeat(64)}
  // 仅验证控制器在已有候选的条件下如何处理补充，不据此统计引擎实测。
  const proof={case:caseId,attemptId:run.attemptId,links}
  run.start(proof)
  run.publish({...proof,answer:{case:caseId,columns:['姓名','房间','电话'],test:'columns'}})
  await h.execute()
  const request={db,home,key,auth:h.service,attemptId:run.attemptId}
  return {h,request,run,proof}
}

/** 登记原卡追加，待批命令须失效。第二次关联只属于无目录的接收调用，不能沿用原生线程或工作号。 */
async function paused(t:TestContext) {
  const {h,run,proof}=await writing(t)
  h.propose('command')
  const next='W17-L-02468abcdef13579'
  const follow=run.supplement(next)
  const start={case:next,attemptId:follow.attemptId,links:{thread:'d'.repeat(64),turn:'e'.repeat(64),installation:'f'.repeat(64)}}
  const answer={case:next,received:true,mode:'mock',seconds:300,validAt299:true,validAt300:false}
  const actions=()=>h.db.prepare('SELECT kind FROM plan_events WHERE taskId=? ORDER BY rowid').all(h.key.taskId).map(row=>row.kind)
  return {h,follow,start,receipt:{...start,answer},actions,proof}
}

/** 对照当前夹具的真库核对独立接收占用。重复查询必须只读，原分工决定、冻结下游和 B 的等待各自保留。 */
function checkExit(h:ReturnType<typeof harness>,unknown:number) {
  const changes=h.db.prepare('SELECT total_changes() AS n')
  const before=changes.get()!.n
  for (let i=0;i<2;i++) {
    // 此时首轮已停下，独立计量不能证明接收端仍在活动。缺少终态时只能另计一项待核实。
    const view=exitImpact(h.records)
    assert.deepEqual([view.reserved,view.running,view.stopping,view.unknown],[0,0,0,unknown])
    assert.deepEqual([view.decisions,view.paused,view.queued],[1,1,1])
    assert.equal(changes.get()!.n,before)
    assert.equal(h.db.isTransaction,false)
  }
}

test('W17 登录补充只在已写后安全暂停，新线程单独确认接收，原版命令不执行且分页保持等待',async t=>{
  const {h,follow,start,receipt,actions,proof}=await paused(t)
  const {db,key}=h
  assert.deepEqual(actions(),['initial','recorded','stopped'])
  assert.equal(meterView(db,key.scopeId,key.taskId).held,1)
  checkExit(h,1)
  assert.throws(()=>follow.start({...start,links:proof.links}))
  assert.throws(()=>follow.confirm())
  follow.start(start)
  checkExit(h,1)
  assert.throws(()=>follow.start(start))
  // 同一补充的原生输入和最终答复都须有证据；错误期限、错题和误投的助手消息不能放行。
  assert.throws(()=>follow.receive({...receipt,answer:{...receipt.answer,seconds:600}}))
  assert.throws(()=>follow.receive({...receipt,attemptId:proof.attemptId}))
  assert.deepEqual(actions(),['initial','recorded','stopped'])
  follow.receive(receipt)
  checkExit(h,0)
  assert.throws(()=>follow.receive(receipt))
  assert.deepEqual(actions(),['initial','recorded','stopped','received'])
  const result=follow.confirm()
  assert.equal(result.version,2)
  assert.ok(result.ordersUnchanged&&result.checks.length===6&&result.checks.every(row=>row.passed))
  assert.deepEqual(actions(),['initial','recorded','stopped','received','included'])
  assert.deepEqual(meterView(db,key.scopeId,key.taskId),{capacity:1,limit:2,used:2,held:0,occupied:0,revision:1})
  assert.deepEqual(history(db,key).map(row=>row.state),['succeeded','expired'])
  assert.equal(h.starts.length,0)
  assert.equal(h.contents(),after)
  assert.throws(()=>follow.confirm())
})

/** 只有 W20 明确登记的原审批库能补这份模拟验证，先测同一原卡的四个独立事实和重复受理。 */
async function loginFormCase(t:TestContext) {
  const {h,follow,start,receipt,actions}=await paused(t)
  const {db,key}=h
  const {scopeId,taskId}=key
  enableLoginForm(db)
  follow.start(start)
  follow.receive(receipt)
  const progress=()=>planList(db,scopeId).tasks[0].progress
  assert.equal(progress()?.loginTrial,undefined)
  follow.confirm()
  assert.deepEqual(actions(),['initial','recorded','stopped','received','included'])
  const ticket=progress()?.loginTrial?.ticket
  assert.ok(ticket)
  assert.equal(progress()?.verified,undefined)
  const service=new PlanService(db,false)
  const command={kind:'checkLoginForm',scopeId,taskId,version:2,ticket,entry:'project'} as const
  const request={command,requestId:randomUUID()}
  const run=()=>service.handle(request,scopeId)
  return {h,actions,progress,service,run,command}
}

test('W20 同一登录补充须另行检查新版表单，旧命令仍失效，重查不重复，等长原件变化撤下当前结论',async t=>{
  const {h,actions,progress,service,run,command}=await loginFormCase(t)
  const {db,key}=h
  // 旧版任务、换号、另一入口无权查看时不能登记，失败也不消费已核对的意图。
  for(const patch of [{version:1},{taskId:randomUUID()},{ticket:randomUUID()}])
    assert.throws(()=>service.handle({requestId:randomUUID(),command:{...command,...patch}},key.scopeId))
  assert.throws(()=>service.handle({requestId:randomUUID(),command},randomUUID()))
  const result=run()
  assert.equal(result.version,2)
  assert.deepEqual(run(),result)
  assert.throws(()=>service.handle({requestId:randomUUID(),command},key.scopeId))
  assert.deepEqual(actions(),['initial','recorded','stopped','received','included','verified'])
  assert.deepEqual(progress()?.loginTrial,{passed:11})
  assert.equal(progress()?.verified,'sample')
  assert.deepEqual(history(db,key).map(row=>row.state),['succeeded','expired'])
  assert.equal(h.starts.length,0)
  assert.equal(meterView(db,key.scopeId,key.taskId).used,2)
  // 只修改原件中的虚构备注，表头与大小不变。原始事件供回查，现行页面不得保留核验通过。
  writeFileSync(h.file,h.contents().replace('用户备注','本次备注'))
  assert.equal(progress()?.verified,undefined)
  assert.equal(progress()?.loginTrial,undefined)
  assert.equal(actions().at(-1),'verified')
})

test('W20 领取模拟检查前原件已变，不能补一张历史成绩或再次执行旧命令',async t=>{
  const {h,actions,run,progress}=await loginFormCase(t)
  appendFileSync(h.file,'虚构新增\\n')
  assert.throws(run)
  assert.equal(progress()?.loginTrial,undefined)
  assert.equal(actions().at(-1),'included')
  assert.equal(h.db.prepare('SELECT count(*) n FROM plan_sample_artifacts').get()?.n,0)
  assert.equal(h.starts.length,0)
})

test('补充已投递后原件变化，保留本次占用与未核实状态，不补接收、不准确认',async t=>{
  const {h,follow,start,receipt,actions}=await paused(t)
  follow.start(start)
  appendFileSync(h.file,'用户新增\n')
  assert.throws(()=>follow.receive(receipt))
  follow.lost()
  assert.throws(()=>follow.confirm())
  assert.deepEqual(actions(),['initial','recorded','stopped'])
  assert.equal(meterView(h.db,h.key.scopeId,h.key.taskId).occupied,1)
})

test('W17 计量号误挂到已失联的当前工作且缺尝试记录时，只保留一次待核实提示',async t=>{
  const {h,follow}=await paused(t)
  // 仅破坏本例虚构行的引用，复现队列与独立计量同时指向一笔未知调用。不能据此增加实际尝试。
  const result=h.db.prepare("UPDATE queue_items SET attemptId=?,state='unknown' WHERE scope=? AND taskId=? AND step=?")
    .run(follow.attemptId,h.key.scopeId,h.key.taskId,h.key.stepId)
  assert.equal(result.changes,1)
  checkExit(h,1)
  assert.equal(h.db.prepare('SELECT id FROM queue_attempts WHERE id=?').get(follow.attemptId),undefined)
})

test('DUAL-01 原卡追加保留已写内容，过期命令不能消费，缺独立回执不准改版',async t=>{
  const {h,request}=await writing(t),{db,key}=h
  assert.throws(()=>recordProjectChange(request))
  const priorDecision=decide(h.propose('command'))
  assert.throws(()=>recordProjectChange({...request,attemptId:randomUUID()}))
  const progress=recordProjectChange(request)
  const [write,command]=history(db,key)
  assert.equal(progress.writeReceipt,write.receiptId)
  assert.equal(progress.attemptId,request.attemptId)
  assert.equal(command.state,'expired')
  assert.equal(command.consumedAt,undefined)
  // 旧按钮和伪造的宿主布尔值都不能替代逐项证据；本测试不补写停止、接收或新版记录。
  assert.ok(h.send(priorDecision).error)
  assert.equal(h.starts.length,0)
  assert.deepEqual(progress.check(),{writeVerified:true,commandExpired:true,ordersUnchanged:true})
  assert.throws(()=>progress.confirm(()=>true))
  assert.throws(()=>recordProjectChange(request))
  assert.equal(h.contents(),after)
  const events=db.prepare('SELECT kind,requestId FROM plan_events WHERE draftId=?').all(progress.draftId)
  assert.deepEqual(events.map(row=>[row.kind,row.requestId]),[['recorded',progress.original]])
  assert.equal(meterView(db,key.scopeId,key.taskId).occupied,1)
  assert.equal(db.prepare('SELECT max(version) AS v FROM plan_versions WHERE taskId=?').get(key.taskId)?.v,1)
})

test('DUAL-01 追加之前 B 的原分工变化不能被重新拍照覆盖，追加之后原文件变化也不能继续',async t=>{
  const {h,request}=await writing(t)
  h.propose('command')
  const order=items(h.db).find(row=>row.scope!==h.key.scopeId)!
  const revise=h.db.prepare('UPDATE queue_items SET revision=? WHERE id=?')
  // 只修改本例隔离库的 B 修订。若基线建立得太晚，错误申请就会穿过本轮核对。
  revise.run(order.revision+1,order.id)
  assert.throws(()=>recordProjectChange(request))
  revise.run(order.revision,order.id)
  const progress=recordProjectChange(request)
  appendFileSync(h.file,'本轮新增备注\n')
  assert.throws(()=>progress.check())
  assert.throws(()=>progress.confirm(()=>true))
})

test('DUAL-01 用户已撤回的原追加不得继续交给新线程，旧命令也不会恢复',async t=>{
  const {h,request}=await writing(t)
  h.propose('command')
  const progress=recordProjectChange(request)
  cancelAuthChange(h.db,h.key,progress.draftId)
  assert.throws(()=>progress.check())
  assert.equal(history(h.db,h.key).at(-1)?.state,'expired')
  assert.equal(h.contents(),after)
})

/** 仅在新库用原登录提议走到第二次独立收件，保留未获准确认的草案供窗口与宿主竞态验证。 */
async function received(t:TestContext) {
  const sample=await paused(t),{follow,h,start,receipt}=sample
  follow.start(start)
  follow.receive(receipt)
  const row=h.db.prepare("SELECT draftId FROM plan_events WHERE scope=? AND taskId=? AND kind='received'")
    .get(h.key.scopeId,h.key.taskId)
  assert.ok(row)
  return {...sample,draftId:String(row.draftId)}
}

test('W17 接收后断管，另一窗口重复确认和重开均不能代替宿主实时核对，原卡仍允许撤回',async t=>{
  const {h,follow,draftId,actions}=await received(t)
  follow.lost()
  // 直接走原分工编辑器的打开、核对和确认，故意跳过宿主；既有两条事件不能授权任何窗口提交。
  const ordinary=()=>confirmRecordedChange(h.db,h.key,draftId,()=>{})
  assert.throws(ordinary)
  assert.throws(ordinary)
  assert.throws(()=>follow.confirm())
  assert.deepEqual(actions(),['initial','recorded','stopped','received'])
  h.reopen()
  assert.throws(ordinary)
  cancelAuthChange(h.db,h.key,draftId)
  assert.deepEqual(actions(),['initial','recorded','stopped','received','rejected'])
  assert.equal(meterView(h.db,h.key.scopeId,h.key.taskId).used,2)
})

test('W17 两次收件齐备时，普通窗口仍不能抢先发布同一草案，撤回后宿主迟到也不得继续',async t=>{
  const {h,follow,draftId,actions}=await received(t)
  assert.throws(()=>confirmRecordedChange(h.db,h.key,draftId,()=>{}))
  cancelAuthChange(h.db,h.key,draftId)
  assert.throws(()=>follow.confirm())
  assert.deepEqual(actions(),['initial','recorded','stopped','received','rejected'])
})

for (const started of [false,true]) test('W17 重开早于'+(started?'在途':'预留')+'接收端断管，迟到清理不打开旧库、不补发、不释放占用',async t=>{
  const {h,follow,start,receipt,actions}=await paused(t)
  if (started) follow.start(start)
  h.reopen()
  // 专用标识只在连接内有效。未登记为 W17 时沿用普通审批口径，重新登记后恢复同一项待核实。
  checkExit(h,0)
  isolateProject(h.db)
  checkExit(h,1)
  // 先关库后收到通道关闭是合法顺序。重复清理不能创建新事实或接收原通道上的迟到答案。
  assert.doesNotThrow(()=>follow.lost())
  assert.doesNotThrow(()=>follow.lost())
  assert.throws(()=>follow.receive(receipt))
  assert.throws(()=>follow.confirm())
  assert.deepEqual(actions(),['initial','recorded','stopped'])
  // 断管只撤销内存中的提交资格。未见终态前既不能清除退出提醒，也不能推测启动事实。
  checkExit(h,1)
  assert.deepEqual(meterView(h.db,h.key.scopeId,h.key.taskId),
    {capacity:1,limit:2,used:started?2:1,held:started?0:1,occupied:1,revision:1})
})

test('W17 收件后换会话、夹入目录或篡改原停止事实都不能确认新版',async t=>{
  const {h,follow,actions,start,proof}=await received(t),{db}=h
  const call=db.prepare('SELECT sessionId,paths FROM queue_calls WHERE attemptId=?').get(start.attemptId)!
  const change=db.prepare('UPDATE queue_calls SET sessionId=?,paths=? WHERE attemptId=?')
  // 只破坏临时样本的一个维度，其他身份和 ended 状态不动，验证模型正确作答也无法替代调用归属。
  change.run(randomUUID(),call.paths,start.attemptId)
  assert.throws(()=>follow.confirm())
  change.run(call.sessionId,JSON.stringify(['未授权目录']),start.attemptId)
  assert.throws(()=>follow.confirm())
  change.run(call.sessionId,call.paths,start.attemptId)
  // 原生已结束和当前工作确已停下要分别保留，以免其他终态覆盖本轮专用的暂停事实。
  db.prepare("UPDATE queue_attempts SET state='done' WHERE id=?").run(proof.attemptId)
  assert.throws(()=>follow.confirm())
  assert.deepEqual(actions(),['initial','recorded','stopped','received'])
})

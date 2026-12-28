import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AuthService} from '../desktop/authService'
import {OrganizationService} from '../desktop/organization'
import {directory} from '../desktop/projectIndex'
import {finish} from '../desktop/queueFacts'
import {meterView,setCapacity} from '../desktop/queueMeter'
import {atomic,attemptOf,items} from '../desktop/queueRecords'
import {Records} from '../desktop/records'
import {runLoginChecks} from '../desktop/reviewChecks'
import {binding,editions,initializeReview} from '../desktop/reviewRecords'
import {endDevelopment,reviewBlock,runReviewStep} from '../desktop/reviewQueue'
import {ReviewService} from '../desktop/reviewService'
import {reviewSummary} from '../desktop/reviewSummary'
import type {QueueCommand,QueueRow} from '../shared/queue'
import type {ReviewDesk,ReviewTarget} from '../shared/review'
import {recordAuthChange} from './authFixture'
import {checked,command,exportHarness,options} from './reviewExportHarness'
import {seedReview} from './reviewFixture'

const conflict={message:'REVISION_CONFLICT'}

/** 每例独立建库，使用正常组织、分工和模拟调度注入两项任务；本组只验证队列，不提交文件或程序授权。 */
function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-review-queue-'))
  const identity=directory(root).identity,home=join(root,'商城研发')
  const {db}=new Records(root,{delivery:true,initialize:initializeReview})
  t.after(()=>{
    db.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===identity)
    rmSync(root,{recursive:true})
  })
  // 只提供本次虚构根，文件基线与真实命令另由专门用例验证，模拟完成不能作为二者的证据。
  mkdirSync(home)
  for (const name of ['前端','服务','小程序']) mkdirSync(join(home,name))
  writeFileSync(join(home,'前端','导出模板.csv'),'姓名,电话,房间\n用户备注,保持,原样\n',{flag:'wx'})
  writeFileSync(join(home,'服务','字段约定.csv'),'姓名,房间,电话\n',{flag:'wx'})
  const {scopeId,taskId,version,stepId}=seedReview(db,home)
  const primary=new OrganizationService(db,false,true)
  const project=primary.handle({op:'visit',targetId:scopeId,requestId:randomUUID()}).view!
  // 只按实际确认版和工作号定位。登录首版已停，不能取错成只有十分钟旧回执的那一轮。
  const login=db.prepare("SELECT scope scopeId,taskId,planVersion version FROM review_tasks WHERE kind='login'").get() as ReviewTarget
  const target={scopeId,taskId,version}
  const current=items(db,scopeId).find(row=>row.taskId===taskId&&row.step===stepId)!
  assert.ok(current.attemptId)
  assert.equal(login.version,2)
  /** 经窗口提交当前可选动作。失败回执仍保留给越权断言，不用空列表代替。 */
  const queue=(command:QueueCommand)=>primary.handle({op:'queue',requestId:randomUUID(),command})
  /** 每次取新快照，阻止因错误任务或过时队列令牌产生的假阳性。 */
  function rows(key:ReviewTarget) {
    const view=queue({kind:'list',scopeId}).queue!.view
    return view.groups.find(group=>group.taskId===key.taskId&&group.version===key.version)!.rows
  }
  const meter=(key:ReviewTarget)=>meterView(db,scopeId,key.taskId)
  return {db,home,target,login,attemptId:current.attemptId,primary,project,queue,rows,meter}
}

/** 操作只携带真实队列条目与所见令牌，不能向服务指定尝试、线程或许可标记。 */
function entry({itemId,token}:QueueRow) {
  return {itemId,token}
}

test('REVIEW-01 普通调度不启动五分钟测试，开发中保留申请停止与核实入口，不受理伪造结果',t=>{
  const {db,queue,rows,login,target,attemptId,meter}=fixture(t)
  const initial=meter(login)
  assert.equal(initial.used,1)
  assert.equal(initial.occupied,1)
  assert.ok(queue({kind:'dispatch'}).queue)
  assert.deepEqual(rows(login).map(row=>row.status),['等待复核操作','等待依赖'])
  assert.deepEqual(meter(login),initial)
  // 导出开发和第二步的原令牌有效。普通端不得代报完成、失败，也不得借追加正文绕开复核交接。
  const [running,reviewer]=rows(target)
  assert.equal(reviewer.status,'等待依赖')
  for (const row of [running,reviewer,...rows(login)]) {
    for (const signal of ['done','failed'] as const)
      assert.equal(queue({kind:'sample',signal,...entry(row)}).error,'REVISION_CONFLICT')
    assert.equal(queue({kind:'follow',body:'代为完成',...entry(row)}).error,'REVISION_CONFLICT')
  }
  // 请求停止没有结束证据，不能替代原回合完成。确证已停释放名额后仍不得顺带启动登录复核。
  assert.ok(queue({kind:'act',action:'stop',...entry(running)}).queue)
  assert.throws(()=>atomic(db,()=>endDevelopment(db,target,attemptId)),conflict)
  const stopping=rows(target)[0]
  assert.ok(queue({kind:'sample',signal:'stopped',...entry(stopping)}).queue)
  assert.deepEqual([meter(login).used,meter(login).occupied],[1,0])
  assert.throws(()=>atomic(db,()=>endDevelopment(db,target,attemptId)),conflict)
})

test('REVIEW-01 导出开发回合失败后依赖复核不能启动，同项目的独立登录测试仍能继续',async t=>{
  const {db,home,primary,target,attemptId,login,rows,meter}=fixture(t)
  const service=new ReviewService({db,home,git:'',owner:id=>primary.actionOwner(id),notify:()=>{}})
  t.after(()=>service.close())
  const current=items(db,target.scopeId).find(row=>row.attemptId===attemptId)!
  // 由本批内部模拟端对原回合报告失败。普通页面不能传入执行结果，也不能把失败记录改成成功。
  atomic(db,()=>finish(db,attemptOf(db,current),'failed'))
  const view=checked(await service.handle({op:'read',target,requestId:randomUUID()}))
  assertBlocked(view,/开发回合失败/)
  assert.throws(()=>atomic(db,()=>runReviewStep(db,target,'reviewer',()=>true)),conflict)
  assert.equal(rows(target)[1].attempts,0)
  // 另一任务使用自己的五分钟版核对号，正常测试不能替失败任务补上一份证据。
  const original=checked(await service.handle({op:'read',target:login,requestId:randomUUID()}))
  const tested=checked(await service.handle(command(original,'test')))
  assert.equal(tested.versions.at(-1)?.test?.checks.length,6)
  assert.deepEqual([meter(target).used,meter(login).used,meter(login).occupied],[1,2,0])
  assert.deepEqual(editions(db,binding(db,target)),[])
})

test('REVIEW-01 导出步骤仍在等待审批时，原尝试编号不能代替执行回执',t=>{
  const {db,home,target,attemptId,primary,meter}=fixture(t)
  const auth=new AuthService({db,home,owner:id=>primary.actionOwner(id),notify:()=>{}})
  t.after(()=>auth.close())
  auth.seed({...target,stepId:binding(db,target).developer})
  // 仅登记申请，未授权、不触碰文件。原占用及调用计数保持不变，不能进入复核。
  const before=meter(target)
  assert.throws(()=>atomic(db,()=>endDevelopment(db,target,attemptId)),conflict)
  assert.throws(()=>atomic(db,()=>runReviewStep(db,target,'reviewer',()=>true)),conflict)
  assert.deepEqual(meter(target),before)
})

test('REVIEW-01 原开发尝试仅可结算一次，重复复核保留独立线程与历史，不复用开发回合',t=>{
  const {db,target,attemptId,rows,meter}=fixture(t)
  const review=()=>atomic(db,()=>runReviewStep(db,target,'reviewer',()=>42))
  assert.throws(review,conflict)
  assert.throws(()=>atomic(db,()=>endDevelopment(db,target,randomUUID())),conflict)
  assert.throws(()=>atomic(db,()=>runReviewStep(db,target,'developer',()=>42)),conflict)
  assert.throws(()=>endDevelopment(db,target,attemptId),/INVALID_REQUEST/)
  // 本组只核验负责队列结算的内层函数，上层另查原授权与真实命令凭据。回放不能二次结算。
  atomic(db,()=>endDevelopment(db,target,attemptId))
  assert.throws(()=>atomic(db,()=>endDevelopment(db,target,attemptId)),conflict)
  assert.equal(rows(target)[1].status,'等待复核操作')
  const first=review(),second=review()
  assert.deepEqual([first.result,second.result],[42,42])
  // 再次取证不得覆盖前一次复核。逐项核实条目、会话、线程、回合、计量和已结束事实。
  const records=db.prepare(`SELECT q.id,q.lane,a.id attempt,a.threadId,a.turnId,a.endedAt,a.state
    FROM queue_items q JOIN queue_attempts a ON q.id=a.itemId
    WHERE q.scope=? AND q.taskId=? ORDER BY q.ordinal`).all(target.scopeId,target.taskId)
  assert.deepEqual(records.map(row=>row.attempt),[attemptId,first.attemptId,second.attemptId])
  for (const key of ['id','lane','threadId','turnId']) assert.equal(new Set(records.map(row=>row[key])).size,3)
  assert.ok(records.every(row=>row.endedAt&&row.state==='done'))
  assert.deepEqual([meter(target).used,meter(target).occupied],[3,0])
})

test('REVIEW-01 本版登录先测后复核，名额不足或错误版本不执行，回调失败和额度耗尽均不留额外记录',t=>{
  const {db,login,meter,rows}=fixture(t)
  const source=binding(db,login),current=editions(db,source).at(-1)!
  let calls=0
  const testLogin=(key=login)=>atomic(db,()=>runReviewStep(db,key,'developer',()=>{calls++;return runLoginChecks(5)}))
  const review=()=>atomic(db,()=>runReviewStep(db,login,'reviewer',()=>true))
  assert.throws(review,conflict)
  assert.throws(()=>testLogin({...login,version:1}),/SCOPE_DENIED/)
  // 当前一份原导出尝试占用名额，缩限为一后不能在原名额上挤入工作。恢复容量也不自动重发。
  atomic(db,()=>setCapacity(db,1,2))
  assert.match(reviewBlock(db,source,current),/等待执行名额/)
  assert.throws(()=>testLogin(),conflict)
  atomic(db,()=>setCapacity(db,2,1))
  assert.equal(reviewBlock(db,source,current),'')
  assert.equal(calls,0)
  const tested=testLogin()
  assert.ok(tested.result.checks.every(check=>check.passed))
  assert.throws(()=>testLogin(),conflict)
  assert.deepEqual([calls,meter(login).used],[1,2])
  // 原一次成功可查，再次交接若内存计算中断须连同本次新会话回滚。额度不够时也不能覆盖已完成步骤。
  review()
  assert.throws(()=>atomic(db,()=>runReviewStep(db,login,'reviewer',()=>{throw Error('本次中断')})),/本次中断/)
  assert.deepEqual([rows(login).length,meter(login).used],[2,3])
  const remaining=meter(login).limit-meter(login).used
  for (let i=0;i<remaining;i++) review()
  assert.match(reviewBlock(db,source,current),/额度不足/)
  assert.throws(review,conflict)
  assert.deepEqual([rows(login).length,meter(login).used,meter(login).held],[2+remaining,3+remaining,0])
})

/** 受阻页须说明确切原因并撤下按钮，不能在点击一个无效动作后才给出笼统冲突。 */
function assertBlocked(view:ReviewDesk,reason:RegExp) {
  assert.match(view.notice,reason)
  assert.deepEqual(view.available,[])
}

/** 只给原登录任务打开服务，不提供 Git 或外部执行器。读操作每次按当前窗口重新判断可用按钮。 */
function loginDesk(t:TestContext) {
  const {db,home,primary,login:target,project,meter}=fixture(t)
  const service=new ReviewService({db,home,git:'',owner:id=>primary.actionOwner(id),notify:()=>{}})
  t.after(()=>service.close())
  const read=async()=>checked(await service.handle({op:'read',target,requestId:randomUUID()}))
  return {db,target,primary,project,meter,service,read,source:binding(db,target)}
}

test('REVIEW-01 取得实际写入和命令回执后重开，开发回合待核实和已停止都不能准备首版',options,async t=>{
  const h=exportHarness(t),{scopeId,taskId}=h.target
  assert.equal(reviewBlock(h.db,h.source),'')
  await h.approve()
  assert.equal(reviewBlock(h.db,h.source),'')
  const original=await h.read()
  assert.deepEqual(original.available,['prepare'])
  // 只重开本例的库。原执行许可和命令成功事实仍在，但没有正常完成开发回合的证据。
  h.reopen()
  const queue=(command:QueueCommand)=>h.windows[0].handle({op:'queue',command,requestId:randomUUID()}).queue!.view
  const group=queue({kind:'list',scopeId}).groups.find(item=>item.taskId===taskId)!
  assert.deepEqual(group.rows.map(item=>item.status),['待核实','已暂停'])
  assertBlocked(await h.read(),/开发回合待核实/)
  assert.equal((await h.send(command(original,'prepare'))).error,'REVISION_CONFLICT')
  // 核实停止释放名额，不能恢复旧回合。连续查询不应替用户恢复、重测或创建版本。
  queue({kind:'sample',signal:'stopped',...entry(group.rows[0])})
  const changes=()=>h.db.prepare('SELECT total_changes() AS count').get()!.count
  const prior=changes()
  assert.match(reviewBlock(h.db,h.source),/开发回合已停止/)
  assert.equal(changes(),prior)
  assertBlocked(await h.read(),/开发回合已停止/)
  assert.equal(meterView(h.db,scopeId,taskId).occupied,0)
  assert.equal(editions(h.db,h.source).length,0)
})

for (const role of ['developer','reviewer'] as const) {
  test('REVIEW-01 项目撤回登录'+(role==='developer'?'测试':'复核')+'步骤后原队列仍等待，但入口必须说明已撤回',async t=>{
    const {db,primary,target,project,meter,source,service,read}=loginDesk(t)
    const {scopeId}=target
    // 待复核样本必须先实际测完本版，不能把等待前序误判为撤回；测试本身不启动外部程序。
    const first=await read()
    const current=role==='developer'?first:checked(await service.handle(command(first,'test')))
    const row=editions(db,source).at(-1)!
    assert.equal(row.stage,role==='developer'?'testing':'ready')
    assert.equal(reviewBlock(db,source,row),'')
    // 走项目相关工作入口撤回，核对仍排队的原条目和已撤回工作号；旧按钮不能消耗额度。
    const before=meter(target),workId=source[role]
    const answer=primary.handle({op:'withdraw',scopeId,revision:project.scope.revision,workId,requestId:randomUUID()})
    assert.equal(answer.error,undefined)
    const item=items(db,scopeId).find(entry=>entry.step===workId)!
    assert.deepEqual([item.state,item.workState],['queued','withdrawn'])
    // 原任务重读应先隐藏失效按钮，已打开的窗口即使保留旧令牌也不能继续。
    const blocked=await read()
    assertBlocked(blocked,role==='developer'?/开发步骤已撤回/:/复核步骤已撤回/)
    assert.equal(reviewSummary(db,target)?.stage,'blocked')
    assert.notEqual(blocked.stamp,current.stamp)
    const denied=await service.handle(command(current,role==='developer'?'test':'handoff'))
    assert.equal(denied.error,'REVISION_CONFLICT')
    assert.deepEqual(meter(target),before)
  })
}

test('REVIEW-01 追加新要求冻结原登录工作后不能继续旧测试',async t=>{
  const {db,target:login,meter,source,read}=loginDesk(t)
  const before=meter(login)
  // 登记追加而不确认新版，原编号仍可定位，等待中的测试和下游已被冻结。
  recordAuthChange(db,{...login,stepId:source.developer})
  assertBlocked(await read(),/开发步骤已暂停/)
  assert.equal(reviewSummary(db,login)?.stage,'blocked')
  assert.deepEqual(meter(login),before)
})

test('REVIEW-01 独立复核人失去目录授权后原交接不可再跑，已完成尝试保留',t=>{
  const {db,primary,project,target,attemptId,meter}=fixture(t)
  const {reviewerPost}=binding(db,target)
  atomic(db,()=>endDevelopment(db,target,attemptId))
  const before=meter(target)
  // 通过真实配置入口只收回目录，保留同名复核人，不能用旧快照替代当前权限。
  const actor=project.posts.find(post=>post.id===reviewerPost)!
  const answer=primary.handle({op:'configure',scopeId:target.scopeId,revision:project.scope.revision,
    requestId:randomUUID(),postId:actor.id,engine:actor.engine,skills:actor.skills,resources:[]})
  assert.equal(answer.error,undefined)
  let invoked=false
  assert.throws(()=>atomic(db,()=>runReviewStep(db,target,'reviewer',()=>{invoked=true})),/SCOPE_DENIED/)
  assert.equal(invoked,false)
  assert.deepEqual(meter(target),before)
})

import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {Socket} from 'node:net'
import {test,type TestContext} from 'node:test'
import {OrganizationService} from '../desktop/organization'
import {revokePost,scopeOf} from '../desktop/orgRecords'
import {meterView} from '../desktop/queueMeter'
import {atomic} from '../desktop/queueRecords'
import {editions} from '../desktop/reviewRecords'
import {ReviewService} from '../desktop/reviewService'
import type {ReviewAction,ReviewAnswer,ReviewCommand,ReviewDesk} from '../shared/review'
import {loginSample} from './reviewLoginHarness'

type Action=Exclude<ReviewAction,'resolve'>
type Harness=ReturnType<typeof harness>

/** 只接受成功回执中的本版桌面视图，不能用错误提示或页面本地状态拼出替代响应。 */
function desk(answer:ReviewAnswer){
  assert.equal(answer.error,undefined)
  assert.ok(answer.desk)
  return answer.desk
}

/** 提交对象只含原任务定位、窗口刚取得的核对印记和用户意图。窗口没有测试结果、复核结论或回执写入参数。 */
function command(view:ReviewDesk,op:Action,reason=''):ReviewCommand{
  const target=view.target
  const request={target,stamp:view.stamp,requestId:randomUUID()}
  return op==='return'?{...request,op,reason}:{...request,op}
}

/** 从最新成果取独立的运行状态。旧十分钟结果只作历史对照，不把它当作最新测试。 */
function current(view:ReviewDesk){
  const active=view.versions.at(-1)
  assert.ok(active)
  return active
}

/** 各场景各建新库和真实组织窗口实例。登录服务只能使用本地内存用例，所有阶段和结果均由服务自身记录。 */
function harness(t:TestContext){
  const sample=loginSample(t)
  const {org,target,scopeId,db,home}=sample
  const companion=new OrganizationService(db,true,true)
  const entered=org.handle({op:'visit',targetId:scopeId,requestId:randomUUID()})
  assert.equal(entered.view?.scope.id,scopeId)
  // 副窗先打开自己的个人空间，再自行选择项目。它不能借主窗身份在同一项目答复。
  const first=companion.handle({op:'open',requestId:randomUUID()})
  const selected=companion.handle({op:'select',scopeId:first.view?.scope.id,revision:first.view?.scope.revision,
    targetId:scopeId,requestId:randomUUID()})
  assert.equal(selected.view?.scope.id,scopeId)
  const notices:string[]=[]
  const service=new ReviewService({db,home,git:'',owner:(id,secondary)=>(secondary?companion:org).actionOwner(id),
    notify:id=>notices.push(id)})
  t.after(()=>service.close())
  /** 只接受本人明确发出的服务命令。原请求对象可重复提交，用于测试旧回执丢失与多窗口重送。 */
  const send=(raw:unknown,secondary=false)=>service.handle(raw,secondary)
  /** 每个窗口要取得本窗口当前印记。另一个窗口的视图不能作为重试依据。 */
  const read=async(secondary=false)=>desk(await send({op:'read',requestId:randomUUID(),target},secondary))
  /** 严格按本人看到的可选动作推进，避免测试直接跳过尚未满足的步骤。 */
  async function act(view:ReviewDesk,op:Action,reason=''){
    assert.ok(view.available.includes(op),op+' 应为本阶段可选操作')
    return desk(await send(command(view,op,reason)))
  }
  /** 额度来自真实本机尝试，不取自测试回执数量或窗口点击次数。 */
  const meter=()=>meterView(db,scopeId,target.taskId)
  return {...sample,send,read,act,meter,notices,companion}
}

/** 只靠实际的本版测试、交接和确认逐步进入待验收。缺失任何一步均不能产生验收回执。 */
async function submit(h:Harness,initial:ReviewDesk){
  const ready=await h.act(initial,'test')
  assert.equal(current(ready).stage,'ready')
  const reviewed=await h.act(ready,'handoff')
  assert.equal(current(reviewed).stage,'reviewed')
  const submitted=await h.act(reviewed,'submit')
  assert.equal(current(submitted).stage,'submitted')
  return submitted
}

/** 对照任务真实队列、会话、调用占位和消费次数。旧版只有一次安全停止，新版开发和每次复核各有独立终态。 */
function completed(h:Harness,expected:number){
  const {db,scopeId,target}=h
  const rows=db.prepare(`SELECT q.step,a.state,a.threadId,a.turnId,c.state AS charge FROM queue_items q
    JOIN queue_attempts a ON q.id=a.itemId JOIN queue_calls c ON a.id=c.attemptId
    WHERE q.scope=? AND q.taskId=? AND a.startedAt IS NOT NULL AND a.endedAt IS NOT NULL`).all(scopeId,target.taskId)
  assert.equal(rows.length,expected)
  assert.ok(rows.every(row=>row.charge==='ended'))
  // 即使重做沿用开发与复核步骤，后一次也必须使用独立回合，旧结果不能再次计费。
  assert.equal(new Set(rows.map(row=>row.turnId)).size,expected)
  assert.equal(new Set(rows.map(row=>row.threadId)).size,expected)
  assert.equal(rows.filter(row=>row.state==='stopped').length,1)
  assert.equal(rows.filter(row=>row.state==='done').length,expected-1)
  // 本版测试和复核分别归属已确认的两个工作，不能由同一开发执行者替代独立复核。
  for(const step of [h.source.developer,h.source.reviewer])
    assert.equal(rows.filter(row=>row.step===step).length,(expected-1)/2)
  assert.deepEqual([h.meter().used,h.meter().held,h.meter().limit],[expected,0,8])
}

test('REVIEW-01 登录从旧十分钟到本任务五分钟逐步获取证据，提交与验收分开，实发入口调用为零',async t=>{
  const h=harness(t)
  // 与本机问答预检一样，阻断并计数关键外发入口。观察只覆盖这些接口，不能据此声称操作系统全局隔离。
  const deny=()=>{throw Error('模拟登录禁止外部调用')}
  const probes=[t.mock.method(globalThis,'fetch',deny),t.mock.method(Socket.prototype,'connect',deny),
    t.mock.method(childProcess,'spawn',deny)]
  const initial=await h.read(),v2=current(initial)
  const legacy=initial.versions.find(row=>row.minutes===10)
  assert.ok(legacy&&legacy.test)
  assert.equal(legacy.stage,'stale')
  assert.ok(legacy.test.checks.some(item=>item.observed.includes('600 秒')))
  assert.deepEqual([initial.kind,v2.version,v2.minutes,v2.stage,v2.test,v2.session],
    ['login',2,5,'testing',undefined,undefined])
  // 旧证据尚存，新要求未跑。不允许把旧通过项装进本版或在没有测试时交接。
  assert.ok(!initial.available.includes('submit')&&!initial.available.includes('accept'))
  assert.ok((await h.send(command(initial,'handoff'))).error)
  assert.equal(h.meter().used,1)
  const ready=await h.act(initial,'test')
  const observed=current(ready).test!
  assert.equal(observed.source,'memory')
  assert.notEqual(observed.attemptId,legacy.test.attemptId)
  // 分别核对刚好到期前、到期时、到期后及重发结果，不能仅靠模型一句“通过”宣称已核实。
  assert.deepEqual(observed.checks.map(row=>row.observed),['第 0 秒可登录','错误输入被拒绝','第 299 秒可登录',
    '第 300 秒被拒绝','第 301 秒被拒绝','重发后旧码失效，新码可登录'])
  assert.ok(observed.checks.every(item=>item.passed))
  assert.ok((await h.send(command(ready,'submit'))).error)
  assert.equal(h.meter().used,2)
  // 复核真正拥有另一份会话，不得混入旧版结果、开发输入或当前项目的导出资料。
  const reviewed=await h.act(ready,'handoff')
  const checked=current(reviewed)
  assert.ok(checked.session?.passed)
  assert.match(checked.session.conclusion,/5 分钟/)
  assert.match(checked.unverified.join(''),/短信/)
  assert.doesNotMatch(JSON.stringify(checked.session),/600 秒|导出模板|用户备注|仅按当前要求/)
  completed(h,3)
  const submitted=await h.act(reviewed,'submit')
  assert.equal(h.single('pending').kind,'accept')
  // 本人验收只影响所见版本。复核与验收均不额外批准待处理的导出任务。
  const accepted=await h.act(submitted,'accept')
  assert.deepEqual([current(accepted).stage,accepted.available],['accepted',[]])
  assert.equal(h.single('recent').kind,'recent')
  assert.deepEqual(h.list().items.map(row=>row.anchor?.id),[h.first.stepId])
  assert.deepEqual(accepted.versions.find(item=>item.minutes===10),legacy)
  for(const op of ['test','handoff','submit','return','prepare','rebase'] as const)
    assert.ok((await h.send(command(accepted,op,'不得改动已验收结果'))).error)
  // 重取原任务时仍只有这一份验收结果和三次已经结算的本机调用。
  assert.deepEqual(current(await h.read()),current(accepted))
  completed(h,3)
  assert.ok(h.notices.length>0&&h.notices.every(scope=>scope===h.scopeId))
  assert.deepEqual(probes.map(probe=>probe.mock.callCount()),[0,0,0])
})

test('REVIEW-01 登录退回必须有理由，第三版保持原交付人并重新测试和复核，旧版只读',async t=>{
  const h=harness(t)
  const submitted=await submit(h,await h.read())
  const previous=current(submitted)
  assert.ok((await h.send(command(submitted,'return','  '))).error)
  const reason='请重新核对到期后重发的结果'
  const returned=await h.act(submitted,'return',reason)
  assert.deepEqual([current(returned).reason,current(returned).stage],[reason,'returned'])
  // 退回与重新取证是两个决定，重新打开不会自动测试。原任务和交付人始终不变。
  const next=await h.act(returned,'prepare')
  const fresh=current(next)
  assert.deepEqual([fresh.version,fresh.stage,fresh.test,fresh.session],[3,'testing',undefined,undefined])
  assert.equal(next.owner,submitted.owner)
  assert.deepEqual(next.target,submitted.target)
  assert.equal(h.meter().used,3)
  assert.ok((await h.send(command(submitted,'accept'))).error)
  const latest=await submit(h,next)
  // 新旧两版都要有可单独回查的输入、尝试、复核和决定。重做不能让旧验收按钮重新有效。
  const v3=current(latest)
  assert.notEqual(v3.test?.attemptId,previous.test?.attemptId)
  assert.notEqual(v3.session?.receiptId,previous.session?.receiptId)
  assert.notEqual(v3.session?.sessionId,previous.session?.sessionId)
  assert.notEqual(v3.session?.inputStamp,previous.session?.inputStamp)
  const accepted=await h.act(latest,'accept')
  assert.deepEqual(accepted.versions.find(row=>row.id===previous.id),current(returned))
  assert.equal(current(accepted).stage,'accepted')
  completed(h,5)
})

test('REVIEW-01 双窗竞争同一测试与验收，旧核对号和异窗确认均不能重复领取',async t=>{
  const h=harness(t)
  const left=await h.read(),right=await h.read(true)
  assert.notEqual(left.stamp,right.stamp)
  const once=command(left,'test')
  assert.ok((await h.send(once,true)).error)
  // 两窗分别使用本窗签发的有效凭据。只能第一份状态变更成功，完全相同的重送只重读。
  const results=await Promise.all([h.send(once),h.send(command(right,'test'),true)])
  assert.equal(results.filter(answer=>!answer.error).length,1)
  const ready=desk(results[0])
  assert.deepEqual(current(desk(await h.send(once))),current(ready))
  assert.equal((await h.send({...once,op:'handoff'})).error,'REQUEST_CONFLICT')
  assert.equal(h.meter().used,2)
  const handoff=command(ready,'handoff')
  const checked=desk(await h.send(handoff))
  assert.deepEqual(current(desk(await h.send(handoff))),current(checked))
  assert.ok((await h.send(command(ready,'handoff'))).error)
  // 一窗接受与另一窗退回互斥，用户决定重送不会让首次决定时间或实际计量发生变化。
  const submitted=await h.act(checked,'submit')
  const other=await h.read(true)
  const accept=command(submitted,'accept')
  const replies=await Promise.all([h.send(accept),h.send(command(other,'return','稍后再核对'),true)])
  assert.equal(replies.filter(answer=>!answer.error).length,1)
  assert.deepEqual(current(desk(await h.send(accept))),current(desk(replies[0])))
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM review_events').get()?.n,4)
  completed(h,3)
})

test('REVIEW-01 错误项目、任务、分工版、非授权视图和越权输入不收件，复核人撤任后不再交接',async t=>{
  const h=harness(t),view=await h.read()
  const cmd=command(view,'test')
  const other={scopeId:h.first.scopeId,taskId:h.first.taskId,version:h.first.version}
  for(const target of [{...view.target,scopeId:randomUUID()},other,{...view.target,version:1}]){
    const reply=await h.send({...cmd,target})
    assert.ok(reply.error)
    assert.equal(reply.desk,undefined)
  }
  // 白名单拒绝任意附加值。这里仅提供无业务含义的额外字段，不构造或填写测试回执。
  assert.equal((await h.send({...cmd,extra:'额外输入'})).error,'INVALID_REQUEST')
  h.org.actionOwner(h.scopeId,true)
  assert.equal((await h.send(cmd)).error,'SCOPE_DENIED')
  assert.equal(h.meter().used,1)
  // 副窗仍拥有独立有效身份。先实际执行，再撤销复核者资格，不得从旧窗口继续提交。
  const otherView=await h.read(true)
  const ready=desk(await h.send(command(otherView,'test'),true))
  atomic(h.db,()=>revokePost(h.db,scopeOf(h.db,h.scopeId),h.source.reviewerPost))
  for(const request of [command(ready,'handoff'),{op:'read',target:h.target,requestId:randomUUID()}]){
    const denied=await h.send(request,true)
    assert.equal(denied.error,'SCOPE_DENIED')
    assert.equal(denied.desk,undefined)
  }
  assert.equal(h.meter().used,2)
})

for(const loss of ['缺少开发结束时间','缺少开发计量凭据']){
  test('REVIEW-01 交接前'+loss+'不能启动复核',async t=>{
    const h=harness(t)
    const ready=await h.act(await h.read(),'test')
    const [saved]=editions(h.db,h.source)
    assert.ok(saved.testAttempt)
    // 在本例完成测试后才移除一项真实凭据。仅看开发步骤的完成状态会漏掉计量记录丢失。
    const fault=loss==='缺少开发结束时间'?
      h.db.prepare('UPDATE queue_attempts SET endedAt=NULL WHERE id=?').run(saved.testAttempt):
      h.db.prepare('DELETE FROM queue_calls WHERE attemptId=?').run(saved.testAttempt)
    assert.equal(fault.changes,1)
    const before=h.meter()
    const denied=await h.send(command(ready,'handoff'))
    assert.ok(denied.error==='REVISION_CONFLICT'||denied.error==='OUTCOME_UNKNOWN')
    assert.equal(denied.desk,undefined)
    // 失败必须发生在领取复核之前。若事后才发现证据不全并报错，仍会有额外尝试或已提交的回执。
    assert.deepEqual(h.meter(),before)
    assert.equal(h.db.prepare(`SELECT count(*) AS n FROM queue_attempts a JOIN queue_items q ON q.id=a.itemId
      WHERE q.scope=? AND q.taskId=? AND q.step=?`).get(h.scopeId,h.target.taskId,h.source.reviewer)?.n,0)
    assert.deepEqual(editions(h.db,h.source),[saved])
  })
}

// 只在已提交的本例专用库破坏一个字段。登录 v1 和 v2 都是真实登记过的分工，故换版后外键仍成立。
const brokenRegistrations=[
  ['开发测试','登记缺失','DELETE FROM plan_sample_attempts WHERE attemptId=?'],
  ['独立复核','登记缺失','DELETE FROM plan_sample_attempts WHERE attemptId=?'],
  ['开发测试','登记错版','UPDATE plan_sample_attempts SET version=1 WHERE attemptId=? AND version=2'],
  ['独立复核','登记错版','UPDATE plan_sample_attempts SET version=1 WHERE attemptId=? AND version=2'],
  ['开发测试','线程错配','UPDATE plan_sample_attempts SET threadId=turnId WHERE attemptId=?'],
  ['独立复核','回合错配','UPDATE plan_sample_attempts SET turnId=threadId WHERE attemptId=?'],
  ['独立复核','队列来源错版',`UPDATE queue_items SET source=json_set(source,'$.version',1) WHERE attemptId=?`]
] as const

for(const [role,loss,sql] of brokenRegistrations){
  test('REVIEW-01 提交后'+role+loss+'使验收失效且不能重发',async t=>{
    const h=harness(t)
    const submitted=await submit(h,await h.read())
    const [saved]=editions(h.db,h.source)
    // 封存的模拟测试编号与实际领取编号不同，按真实开发或复核尝试查账，不能拿前者定位队列。
    const attempt=role==='开发测试'?saved.testAttempt:saved.attemptId
    assert.ok(attempt)
    assert.equal(h.single('pending').kind,'accept')
    assert.equal(h.db.prepare(sql).run(attempt).changes,1)
    // 终态、额度和封存内容都完整，仍须因原始登记缺失或错配拒绝本人决定。
    const result=await h.send(command(submitted,'accept'))
    assert.equal(result.error,'OUTCOME_UNKNOWN')
    assert.equal(result.desk,undefined)
    assert.equal(h.single('pending').kind,'unknown')
    // 待核实仅改变可操作性，不覆盖先前提交、不生成验收事件，也不增加调用。
    assert.deepEqual(editions(h.db,h.source),[saved])
    assert.equal(h.db.prepare("SELECT count(*) AS n FROM review_events WHERE op='accept'").get()?.n,0)
    completed(h,3)
  })
}

for(const loss of ['复核终态丢失','开发测试终态丢失','成果封存损坏']){
  test('REVIEW-01 '+loss+'不能验收或补发',async t=>{
    const h=harness(t)
    const submitted=await submit(h,await h.read())
    const [saved]=editions(h.db,h.source)
    assert.ok(saved.attemptId&&saved.testAttempt&&saved.session)
    // 只在本例专用库破坏已有证据。原回执与领取均来自实际操作，不生成替代结果。
    const attempt=loss==='复核终态丢失'?saved.attemptId:saved.testAttempt
    const fault=loss==='成果封存损坏'?
      h.db.prepare("UPDATE review_versions SET seal='' WHERE id=?").run(saved.id):
      h.db.prepare('UPDATE queue_attempts SET endedAt=NULL WHERE id=?').run(attempt)
    assert.equal(fault.changes,1)
    const rejected=await h.send(command(submitted,'accept'))
    assert.equal(rejected.error,'OUTCOME_UNKNOWN')
    assert.equal(rejected.desk,undefined)
    // 拒绝后耗用仍为三次，不得把“待核实”解释成一次新的执行许可。
    assert.equal(h.meter().used,3)
    assert.equal(h.db.prepare("SELECT count(*) AS n FROM review_events WHERE op='accept'").get()?.n,0)
    assert.equal(h.db.prepare('SELECT count(*) AS n FROM review_versions').get()?.n,1)
  })
}

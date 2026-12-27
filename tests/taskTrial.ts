import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {Channel} from '../desktop/channel'
import {confirmTask,increaseAllowance,inspectTask,type Simulation} from '../desktop/dispatch'
import {beginHistory,finishHistory} from '../desktop/history'
import {Records} from '../desktop/records'
import {preview,resolveSelection} from '../desktop/sources'
import {simulateStep,trialStep,type Simulator} from '../desktop/step'
import {bindTaskTrial,createTaskTrial,type TaskTrialEvidence} from '../desktop/taskTrial'
import {locations,report,facts} from './documentFixture'

const {samples}=require('../scripts/samples.mjs') as {samples:(root:string)=>string[]}
type Packet=Parameters<Simulator>[0]

/** 仅在离线测试内构造同批虚构证据。没有客户端、网络或外部模型。 */
function proof():TaskTrialEvidence {
  const runId=randomBytes(16).toString('hex')
  return {runId,model:'本批验证目标 '+runId.slice(0,8),verifiedAt:Date.now(),
    profile:'CDX-task-http-01',policy:'P1-CDX-TASK-01',version:'0.180.0',checks:{E01:true,E02:true,E03:true,E04:true}}
}

/** 每例独立建立个人库和三份虚构原件。模拟问答只作出处，不给任务提供执行资格。 */
function source(t:TestContext,profileRef='模拟配置') {
  const root=mkdtempSync(join(tmpdir(),'bandi-task-trial-'))
  const records=new Records(root)
  t.after(()=>{if (records.db.isOpen) records.db.close()})
  const {scopeId,chatId,revision,botId,permission,skill,skillRevision}=records.locate()
  // 用与周报相同的实际文档和工作表解析器，未选段落不能带入试验。
  const paths=samples(root).slice(0,3)
  const sources=paths.map((path,i)=>{
    const {id,version}=preview(path)
    return resolveSelection({path,id,version,location:locations[i]})
  })
  const owner={scopeId,chatId,attemptId:randomUUID(),requestId:randomUUID()}
  const {attemptId}=owner
  // 直接登记零调用的本地问答，不注入或执行其他问答提供方。
  records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(attemptId,scopeId,chatId)
  beginHistory(records.db,owner,{scopeId,chatId,revision,botId,permission,skill,skillRevision,engine:'Codex',
    question:'【模拟】何时上线？',sources},{profileRef,policyRevision:'1',clientVersion:'模拟版本',model:'模拟模型'})
  const message='【模拟】两份日期不一致，最终日期待确认。'
  assert.ok(finishHistory(records,owner,1,{...owner,output:[{type:'message',state:'completed',text:message,citations:[1,2,3]}]}))
  const input={attemptId,revision:0,goal:'整理上线计划',criteria:'保留日期出处',owner:botId,engine:'Codex',indices:[0,1,2]}
  return {records,root,view:{scopeId,chatId,revision,viewId:randomUUID()},input,message,paths}
}

/** 通过正常通道订阅与准备，回调只记录实际收到的数据包。故障用例单独指定本地返回值。 */
function fixture(t:TestContext,options:{execute?:Simulator;profileRef?:string}={}) {
  const data=source(t,options.profileRef)
  const {records,view,input}=data
  const calls:Packet[]=[]
  const evidence=proof()
  // 保留执行器真实的同步抛错边界，不能因测试包装器使用 async 就只覆盖异步拒绝。
  const harness=createTaskTrial(evidence,packet=>{
    calls.push(packet)
    assert.equal(records.db.isTransaction,false)
    if (options.execute) return options.execute(packet)
    const {attemptId,sessionId,turnId}=packet
    return Promise.resolve({attemptId,sessionId,turnId,state:'submitted' as const,result:report})
  })
  // 接收方为独立的本地测试替身，页面只能提交原有的草案协议。
  const api=new Channel(records,undefined,harness)
  t.after(()=>api.close())
  api.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  const prepare={...view,op:'task.prepare',input,requestId:randomUUID()}
  const saved=api.handle(prepare)
  assert.equal(saved.status?.draft?.revision,1)
  const review={...view,op:'task.review',requestId:randomUUID(),input:{attemptId:input.attemptId,revision:1}}
  return {...data,api,calls,harness,evidence,review,prepare,saved}
}

/** 只有宿主重选本次三份原件后才可确认，返回的描述没有批次标识、配置或路径。 */
function ticket({api,review,paths,view,evidence}:ReturnType<typeof fixture>) {
  const status=api.handle(review,paths).status
  const offer=status?.offer
  assert.ok(offer?.trial && offer.reviewId)
  assert.deepEqual(offer,{trial:true,reviewId:offer.reviewId,model:evidence.model,allowance:1})
  assert.ok(!JSON.stringify(status).includes(evidence.runId))
  return {...view,op:'task.confirm',requestId:randomUUID(),input:{...review.input,reviewId:offer.reviewId}}
}

test('TASK-02 试验 · 问答、模拟配置、失效批次和复制的授权均不能启动',async t=>{
  const sample=fixture(t)
  const {records,view,harness,evidence,calls,paths,input}=sample
  for (const changed of [{profile:'CDX-task-loopback-01'},{policy:'P1-CDX-LOCAL-01'},{version:'任意'},
    {model:'其他模型'},{runId:'A'.repeat(32)},{verifiedAt:Date.now()+60000},{checks:{...evidence.checks,E03:false}},
    {checks:{...evidence.checks,E04:'true'}},{path:'额外字段'}]) {
    assert.throws(()=>createTaskTrial({...evidence,...changed} as TaskTrialEvidence,harness.simulate),/CAPABILITY_UNVERIFIED/)
  }
  // 拷贝目标、配置或回调函数均不能凭字段拿到本次使用权。绑定同一宿主的另一临时库也必须拒绝。
  assert.throws(()=>new Channel(records,undefined,{...harness}),/CAPABILITY_UNVERIFIED/)
  assert.throws(()=>new Channel(source(t).records,undefined,harness),/SCOPE_DENIED/)
  const duplicated=createTaskTrial(evidence,harness.simulate)
  assert.throws(()=>new Channel(source(t).records,undefined,duplicated),/SCOPE_DENIED/)
  await assert.rejects(harness.simulate({} as Packet),/CAPABILITY_UNVERIFIED/)
  const target=bindTaskTrial(records,harness)
  const request={requestId:randomUUID(),attemptId:input.attemptId,revision:1,allowance:1}
  assert.throws(()=>confirmTask(records,view,request,{...target},paths),/CAPABILITY_UNVERIFIED/)
  assert.throws(()=>confirmTask(records,view,request,target,paths),/CAPABILITY_UNVERIFIED/)
  // 校验还应发生在进入具体执行通道之前，不允许调换执行器类型。
  const claim={confirmationId:request.requestId,claimId:randomUUID(),paths}
  await assert.rejects(simulateStep(records,view,{...claim,target:target as unknown as Simulation},harness.simulate),
    /CAPABILITY_UNVERIFIED/)
  await assert.rejects(trialStep(records,view,{...claim,target:{...target,purpose:'task-simulation'} as unknown as typeof target},
    harness.simulate),/CAPABILITY_UNVERIFIED/)
  assert.equal(calls.length,0)
})

test('TASK-02 试验 · 仅完整三处模拟定稿可见入口，改动选区、过期或撤权均拒绝',async t=>{
  const wrong=fixture(t,{profileRef:'真实问答配置'})
  assert.equal(wrong.saved.status?.offer,undefined)
  const edited=fixture(t)
  for (const [i,indices] of [[0,2],[2,1,0]].entries()) {
    const changed={...edited.input,indices,revision:i+1}
    const result=edited.api.handle({...edited.prepare,requestId:randomUUID(),input:changed})
    assert.ok(result.status?.draft && !result.status.offer)
  }
  // 模拟用户阅读预览超过本批期限，保留原草案，但不发放新票或启动调用。
  const sample=fixture(t)
  const confirm=ticket(sample)
  const {api,calls,evidence,records,view,input}=sample
  const clock=t.mock.method(Date,'now',()=>evidence.verifiedAt+120000)
  assert.equal((await api.receive(confirm)).error,'CAPABILITY_UNVERIFIED')
  const status=api.handle({...view,op:'task.status',requestId:randomUUID(),attemptId:input.attemptId}).status
  assert.ok(status?.draft && !status.offer)
  clock.mock.restore()
  // 另建独立窗口验证任职变化，不能依赖过期错误掩盖撤权遗漏。
  const revoked=fixture(t)
  const old=ticket(revoked)
  revoked.records.db.exec('UPDATE posts SET permission=permission+1')
  assert.equal((await revoked.api.receive(old)).error,'SCOPE_DENIED')
  assert.equal(calls.length+revoked.calls.length+edited.calls.length+wrong.calls.length,0)
  assert.equal(records.db.prepare('SELECT count(*) n FROM local_tasks').get()?.n,0)
})

test('TASK-02 试验 · 预留提交时到期，确定未调用后释放额度，原号与换号都不能再启动',async t=>{
  const sample=fixture(t)
  const {records,view,paths,evidence,calls,harness,api}=sample
  const confirm=ticket(sample)
  const {requestId,input:{revision,attemptId,reviewId}}=confirm
  const target=bindTaskTrial(records,harness)
  // 只有本次临时库插入尝试后才推进时间。预留前仍然有效，执行前恰好跨过两分钟边界。
  let now=evidence.verifiedAt+119999
  const clock=t.mock.method(Date,'now',()=>now)
  records.db.function('expire_after_reservation',()=>++now)
  records.db.exec(`CREATE TEMP TRIGGER expire_trial AFTER INSERT ON task_runs BEGIN
    SELECT expire_after_reservation(); END`)
  // 受理、领取分开调用，保留原目标对象及领取号，验证重试确实被原登记拦截。
  const request={requestId,revision,attemptId,allowance:1,challenge:{reviewId,chatRevision:view.revision}}
  confirmTask(records,view,request,target,paths)
  const claim={confirmationId:requestId,claimId:randomUUID(),paths,target}
  const result=await trialStep(records,view,claim,harness.simulate)
  assert.equal(now,evidence.verifiedAt+120000)
  // 首版资格已经关闭，但计量只反映实际发生的调用，不允许把确定未启动记作已失败或未知。
  assert.deepEqual([result.started,result.pending,result.state,result.attempts.map(a=>a.state)],[0,0,'ready',['not_started']])
  clock.mock.restore()
  assert.deepEqual(await trialStep(records,view,claim,harness.simulate),result)
  const other={...claim,claimId:randomUUID()}
  await assert.rejects(trialStep(records,view,other,harness.simulate),/CAPABILITY_UNVERIFIED/)
  // 同号重查以及换视图重开不依赖原件或可用期，均不能重新获得一次执行资格。
  const next={...view,viewId:randomUUID()}
  api.handle({...next,op:'view.subscribe',requestId:randomUUID()})
  assert.equal((await api.receive({...confirm,...next})).status?.work?.state,'ready')
  assert.deepEqual(inspectTask(records,view,requestId),result)
  assert.equal(calls.length,0)
})

test('TASK-02 试验 · 原受理后尚未领取即中断，新连接与同批新宿主都不能续领',async t=>{
  const sample=fixture(t)
  const {records,view,paths,root,evidence,harness,calls}=sample
  const {input,requestId}=ticket(sample)
  const {revision,attemptId,reviewId}=input
  const request={requestId,revision,attemptId,allowance:1,challenge:{reviewId,chatRevision:view.revision}}
  // 在确认与领取间模拟服务中断。原回执保留，但没有任何真实调用。
  const original=bindTaskTrial(records,harness)
  const accepted=confirmTask(records,view,request,original,paths)
  assert.equal(accepted.state,'ready')
  sample.api.close()
  records.db.close()
  const back=new Records(root)
  t.after(()=>back.db.close())
  // 新连接即使新建同批注入，也只能回查原任务。读取回执不授予重新领取的资格。
  for (const service of [harness,createTaskTrial(evidence,harness.simulate)]) {
    const target=bindTaskTrial(back,service)
    assert.deepEqual(confirmTask(back,view,request,target,[]),accepted)
    const claim={confirmationId:requestId,claimId:randomUUID(),paths,target}
    await assert.rejects(trialStep(back,view,claim,service.simulate),/CAPABILITY_UNVERIFIED/)
  }
  assert.equal(calls.length,0)
  assert.equal(back.db.prepare('SELECT count(*) n FROM task_runs').get()?.n,0)
})

test('TASK-02 试验 · 同号在途重查、重连、过期回查仅一次首版；禁止追加、重做、验收和导出',async t=>{
  let release!:()=>void
  const pending=new Promise<void>(done=>{release=done})
  const sample=fixture(t,{execute:async({attemptId,sessionId,turnId})=>{
    await pending
    return {attemptId,sessionId,turnId,state:'submitted',result:report}
  }})
  const {api,view,records,calls,evidence,paths,message,harness,root}=sample
  const confirm=ticket(sample)
  const started=api.receive(confirm)
  assert.equal(calls.length,1)
  assert.equal(records.db.isTransaction,false)
  // 任务只得到三标识及四个获准业务字段。正文原件、历史位置、接收方配置不传递。
  assert.deepEqual(Object.keys(calls[0]).sort(),['attemptId','criteria','excerpts','goal','message','sessionId','turnId'])
  assert.equal(calls[0].message,message)
  assert.deepEqual(calls[0].excerpts,facts.map((text,i)=>({number:i+1,text})))
  assert.equal((await api.receive(confirm)).status?.work?.state,'unknown')
  assert.equal((await api.receive({...confirm,requestId:randomUUID()})).error,'REVISION_CONFLICT')
  release()
  const result=await started
  const work=result.status?.work
  assert.ok(work?.trial && work.document?.version===1)
  assert.equal(work.history?.canRedo,false)
  // 恢复仅依赖原受理输入和本地任务，不能重读源文件或再次发送。
  writeFileSync(paths[0],'同名替换')
  const row=inspectTask(records,view,confirm.requestId)
  assert.equal(row.target.purpose,'task-trial')
  assert.equal(row.target.runId,evidence.runId)
  assert.deepEqual([row.started,row.pending,row.attempts.length],[1,0,1])
  const base={...view,requestId:randomUUID(),confirmationId:confirm.requestId,version:1}
  const extra={deliveryId:work.document.deliveryId,digest:work.document.digest}
  for (const action of [{op:'task.redo'},{op:'task.allow',budgetRevision:1},{op:'task.accept',...extra},
    {op:'task.exportPrepare',...extra},{op:'task.edit',body:'手动添加'}])
    assert.equal((await api.receive({...base,...action})).error,'CAPABILITY_UNVERIFIED')
  assert.throws(()=>increaseAllowance(records,view,confirm.requestId,{revision:1,extra:1,requestId:randomUUID()}),
    /CAPABILITY_UNVERIFIED/)
  // 同一试验服务仍可恢复首版。换成模拟服务后，不能借模拟任务的发布和编辑权限改动该结果。
  const publish={...view,requestId:randomUUID(),confirmationId:confirm.requestId,op:'task.publish'}
  assert.deepEqual((await api.receive(publish)).status?.work?.document,work.document)
  const mock=new Channel(records,undefined,{target:scopeId=>({scopeId,purpose:'task-simulation',engine:'Codex',
    profileRef:'模拟配置',policyRevision:'1',model:'模拟模型'}),simulate:harness.simulate})
  t.after(()=>mock.close())
  const mockView={...view,viewId:randomUUID()}
  mock.handle({...mockView,op:'view.subscribe',requestId:randomUUID()})
  assert.equal((await mock.receive({...publish,...mockView})).error,'CAPABILITY_UNVERIFIED')
  for (const action of [{op:'task.accept',...extra},{op:'task.edit',body:'人工编辑'}])
    assert.equal((await mock.receive({...base,...mockView,...action})).error,'CAPABILITY_UNVERIFIED')
  // 重开同库且证据过期，仍可读取同一接受结果，不能重新领取。
  api.close()
  records.db.close()
  t.mock.method(Date,'now',()=>evidence.verifiedAt+130000)
  const back=new Records(root)
  const channel=new Channel(back,undefined,harness)
  t.after(()=>{channel.close();back.db.close()})
  const viewId=randomUUID()
  channel.handle({...view,viewId,op:'view.subscribe',requestId:randomUUID()})
  assert.deepEqual((await channel.receive({...confirm,viewId})).status,result.status)
  assert.equal(calls.length,1)
})

for (const fault of ['明确失败','同步异常','异步异常'] as const) {
  test('TASK-02 试验 · '+fault+'保留原记录，重载不能启动下一次',async t=>{
    const state=fault==='明确失败'?'failed':'unknown'
    const sample=fixture(t,{execute:({attemptId,sessionId,turnId})=>{
      // 回调已开始，即使错误名与执行前资格失效完全相同，也不能释放该次预留。
      if (fault==='同步异常') throw Error('CAPABILITY_UNVERIFIED')
      if (fault==='异步异常') return Promise.reject(Error('CAPABILITY_UNVERIFIED'))
      return Promise.resolve({attemptId,sessionId,turnId,state:'failed' as const})
    }})
    const {api,view,records,input,calls}=sample
    const confirm=ticket(sample)
    const result=await api.receive(confirm)
    const work=result.status?.work
    assert.ok(work?.trial && work.state===state && !work.document)
    assert.equal(work.reason,state==='failed'?'任务执行失败，已保留记录':'结果待核实，禁止重发')
    const row=inspectTask(records,view,confirm.requestId)
    assert.deepEqual([row.started,row.pending],state==='failed'?[1,0]:[0,1])
    // 身份恢复后以原请求与原答复分别查询，不把未知结果恢复为待派发草案。
    const next={...view,viewId:randomUUID()}
    api.handle({...next,op:'view.subscribe',requestId:randomUUID()})
    assert.deepEqual((await api.receive({...confirm,...next})).status,result.status)
    assert.deepEqual(api.handle({...next,op:'task.status',attemptId:input.attemptId,requestId:randomUUID()}).status,result.status)
    assert.equal(calls.length,1)
    assert.equal(records.db.prepare('SELECT count(*) n FROM task_runs').get()?.n,1)
  })
}

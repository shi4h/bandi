import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test,type TestContext} from 'node:test'
import {Channel} from '../desktop/channel'
import {inspectTask} from '../desktop/dispatch'
import {submitDocument} from '../desktop/document'
import {Records} from '../desktop/records'
import {edition,type Reviser} from '../desktop/revision'
import type {Answer} from '../shared/local'
import {facts,finish,pending,report,setup} from './documentFixture'

type Packet=Parameters<Reviser>[0]
type Data=ReturnType<typeof setup>
const items=[{text:'单列两个日期仍待确认',required:true},{text:'补充负责人的姓名',required:false}]
const note='待核实：两处日期尚有分歧，最终日期需要确认。'
const body=report.replace(pending,note)
const response={id:1,reply:'已在第四段单列待确认项',paragraph:4}

/** 只回应第一条要求，避免用模型的一句“已完成”替用户决定第二条是否已解决。 */
function submitted({attemptId,sessionId,turnId}:Packet) {
  return {attemptId,sessionId,turnId,state:'submitted' as const,result:body,responses:[response]}
}

/** 通过真实窗口契约订阅临时库。首次执行器不允许被修订入口误用，重做只接本地模拟回执。 */
function connect(t:TestContext,data:Data,records:Records,revise:Reviser) {
  const channel=new Channel(records,undefined,{target:()=>data.claim.target,revise,
    simulate:async()=>{throw Error('不得重新领取首次派发')}})
  t.after(()=>channel.close())
  const view={...data.address,revision:0,viewId:randomUUID()}
  assert.equal(channel.handle({...view,op:'view.subscribe',requestId:randomUUID()}).error,undefined)
  // 每个动作默认用全新编号；重发测试明确复用原意图，文件路径始终走宿主参数。
  const base={...view,confirmationId:data.confirmationId}
  const action=(op:string,version=1)=>({...base,op,version,requestId:randomUUID()})
  return {channel,action}
}

/** 对正常的窗口响应先检查错误与必需状态，避免可选链把缺少回执误当断言成功。 */
function work(answer:Answer) {
  assert.equal(answer.error,undefined)
  const result=answer.status?.work
  assert.ok(result?.document && result.history)
  return {...result,document:result.document,history:result.history}
}

/** 每例先模拟首次交付，再从渠道逐项退回。另记模拟器的实际调用次数，独立于数据库中的计量。 */
async function returned(t:TestContext,simulate:Reviser=async p=>submitted(p),allowance=2) {
  const data=setup(t,{allowance})
  await finish(data)
  const first=submitDocument(data.records,data.address,data.confirmationId)
  const calls:Packet[]=[]
  const run:Reviser=packet=>{calls.push(packet);return simulate(packet)}
  // 编号由服务产生，调用者只有文本和必需标志。
  const {channel,action}=connect(t,data,data.records,run)
  const reject={...action('task.return'),items}
  const result=work(channel.handle(reject))
  assert.deepEqual(result.history.items.map(i=>i.id),[1,2])
  assert.equal(result.history.returned,true)
  return {...data,first,channel,action,calls,run,reject}
}

test('DOC-02 通道退回两条只回应一条，逐条决定后人工另存，三版证据仍归原任务',async t=>{
  const {channel,action,calls,first,paths,records,address,confirmationId,reject}=await returned(t)
  assert.equal(work(channel.handle(reject)).history.items.length,2)
  assert.equal(channel.handle({...reject,items:items.slice(0,1)}).error,'REQUEST_CONFLICT')
  assert.equal(channel.handle({...action('task.edit'),body:'抢在重做前覆盖'}).error,'REVISION_CONFLICT')
  const request=action('task.redo')
  const second=work(await channel.receive(request,paths))
  // 核实重做真正看到的原文、位置和意见，不传原件路径或页面伪造的回应。
  assert.equal(calls.length,1)
  assert.equal(calls[0].body,report)
  assert.deepEqual(calls[0].items,items.map((item,i)=>({...item,id:i+1})))
  assert.deepEqual(calls[0].excerpts.map(p=>p.text),facts)
  assert.ok(!JSON.stringify(calls).includes(paths[0]))
  // 仅第一条有新证据，明确核对前不能默认为已解决。第二条可由用户保留待确认。
  const [one,two]=second.history.items
  assert.deepEqual([one.reply,one.paragraph,one.evidenceVersion,one.needsReview],[response.reply,4,2,true])
  assert.deepEqual([two.reply,two.paragraph,two.needsReview],[undefined,null,true])
  assert.equal(second.document.body,body)
  assert.deepEqual(second.history.comparison,{removed:[pending],added:[note],removedSources:[],addedSources:[]})
  const decide=action('task.decide',2)
  assert.equal(channel.handle({...decide,id:1,decision:'pending'}).error,'INVALID_REQUEST')
  assert.equal(channel.handle({...decide,id:2,decision:'resolved'}).error,'SOURCE_CHANGED')
  work(channel.handle({...decide,id:1,decision:'resolved'}))
  work(channel.handle({...action('task.decide',2),id:2,decision:'pending'}))
  // 另存时保持第一条证据不变，人工补充不计入重做次数。旧请求重送不会再保存一个版本。
  const edit={...action('task.edit',2),body:body+'\n人工记录复核日期'}
  const third=work(channel.handle(edit))
  assert.deepEqual(work(channel.handle(edit)),third)
  assert.equal(channel.handle({...edit,body:'同编号另一版'}).error,'REQUEST_CONFLICT')
  assert.equal(third.document.paragraphs.at(-1)?.manual,true)
  assert.equal(third.history.items[0].decisionVersion,2)
  assert.deepEqual([first,second.document,third.document].map(d=>[d.taskId,d.version,d.parentVersion,d.author]),
    [[first.taskId,1,null,'research'],[first.taskId,2,1,'research'],[first.taskId,3,2,'user']])
  // 回看旧版与原件时必须按实际所见版本定位，不能把第三版正文或意见冒充首版。
  assert.deepEqual(work(channel.handle(action('task.version',1))).document,first)
  assert.equal(work(channel.handle(action('task.version',2))).history.items[1].decision,'pending')
  assert.deepEqual(channel.handle({...action('task.source',1),index:1},[paths[1]]).source,{available:true,text:facts[1]})
  assert.equal(work(await channel.receive(request,paths)).document.version,3)
  assert.equal(calls.length,1)
  assert.equal(inspectTask(records,address,confirmationId).started,2)
})

test('DOC-02 额度仅针对所见退回版，重复追加、异版重送、越权和伪造入口均不可额外执行',async t=>{
  const data=await returned(t,undefined,1)
  const {channel,action,calls,paths,records,address,other,confirmationId}=data
  const request=action('task.redo')
  assert.equal((await channel.receive(request,paths)).error,'BUDGET_EXHAUSTED')
  const extra={...action('task.allow'),budgetRevision:1}
  assert.equal(work(channel.handle(extra)).history.remaining,1)
  assert.equal(work(channel.handle(extra)).history.remaining,1)
  assert.equal(channel.handle({...extra,version:2}).error,'REQUEST_CONFLICT')
  assert.equal(channel.handle({...action('task.allow'),budgetRevision:2}).error,'REVISION_CONFLICT')
  // 路径、回复或执行器不得从窗口意图注入。取消选择也不会领取一次操作。
  assert.equal((await channel.receive({...request,paths})).error,'INVALID_REQUEST')
  assert.equal(channel.handle(request,paths).error,'INVALID_REQUEST')
  assert.equal(work(await channel.receive(request,[])).history.remaining,1)
  assert.equal(calls.length,0)
  const foreign={...other,revision:0,viewId:randomUUID()}
  assert.ok(channel.handle({...foreign,op:'view.subscribe',requestId:randomUUID()}).snapshot)
  assert.equal((await channel.receive({...request,...foreign},paths)).error,'SCOPE_DENIED')
  assert.equal(channel.handle({...action('task.version'),...foreign}).error,'SCOPE_DENIED')
  // 原任务的额度和意见在另一聊天中都无法改动。
  assert.equal(channel.handle({...extra,...foreign}).error,'SCOPE_DENIED')
  assert.equal(inspectTask(records,address,confirmationId).allowance,2)
  assert.equal(calls.length,0)
})

test('DOC-02 两个连接竞争重做只领取一次，切走后迟到回执仅在原会话可查',async t=>{
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  const data=await returned(t,async packet=>{await gate;return submitted(packet)},3)
  const {records,root,address,other,channel,action,calls,paths,run,confirmationId}=data
  const back=new Records(root)
  t.after(()=>back.db.close())
  const rival=connect(t,data,back,run)
  const request=action('task.redo')
  const waiting=channel.receive(request,paths)
  assert.equal(calls.length,1)
  assert.ok(!records.db.isTransaction)
  // 不同请求不能争用在途尝试。相同请求只核实原领取，不会再次进入模拟器。
  const competing=rival.action('task.redo')
  assert.equal((await rival.channel.receive(competing,paths)).error,'OUTCOME_UNKNOWN')
  const duplicate=work(await rival.channel.receive({...competing,requestId:request.requestId},paths))
  assert.equal(duplicate.state,'unknown')
  assert.equal(duplicate.history.remaining,1)
  // 页面切到另一会话后，原任务可落库，但不向新视图返回正文。
  channel.handle({...other,op:'view.subscribe',revision:0,requestId:randomUUID(),viewId:randomUUID()})
  release()
  assert.equal((await waiting).error,'SCOPE_DENIED')
  assert.equal(edition(back,address,confirmationId).document?.version,2)
  assert.equal(inspectTask(back,address,confirmationId).started,2)
  assert.equal(calls.length,1)
})

test('DOC-02 明确失败及失联都保留原版，不因重连、换号或追加额度重放',async t=>{
  for (const failure of ['failed','unknown'] as const) {
    const data=await returned(t,async ({attemptId,sessionId,turnId})=>{
      if (failure==='unknown') throw Error('模拟断线，内部内容不得转交')
      return {attemptId,sessionId,turnId,state:'failed'}
    })
    const {channel,action,paths,first,root,run,calls,records,address,confirmationId}=data
    const request=action('task.redo')
    const blocked=work(await channel.receive(request,paths))
    assert.equal(blocked.state,failure)
    assert.deepEqual(blocked.document,first)
    assert.ok(!JSON.stringify(blocked).includes('内部内容'))
    // 模型已启动失败占用已用次数，未知则原额预留。两者均不得自动解锁新调用。
    const task=inspectTask(records,address,confirmationId)
    assert.deepEqual([task.started,task.pending],failure==='failed'?[2,0]:[1,1])
    records.db.close()
    const back=new Records(root)
    t.after(()=>back.db.close())
    const fresh=connect(t,data,back,run)
    const retry=fresh.action('task.redo')
    assert.equal(work(await fresh.channel.receive({...retry,requestId:request.requestId},paths)).state,failure)
    assert.equal((await fresh.channel.receive(retry,paths)).error,'OUTCOME_UNKNOWN')
    assert.equal(fresh.channel.handle({...fresh.action('task.allow'),budgetRevision:1}).error,'REVISION_CONFLICT')
    assert.equal(calls.length,1)
  }
})

test('DOC-02 伪造意见、重复回应、越界段落和错误出处不可作为可重试保存的回执',async t=>{
  for (const patch of [{responses:[{...response,id:99}]},{responses:[response,response]},
    {responses:[{...response,paragraph:9}]},{result:body.replace('[1]','[2]')}]) {
    const data=await returned(t,async packet=>({...submitted(packet),...patch}))
    const {channel,action,paths,calls,records,first}=data
    const result=work(await channel.receive(action('task.redo'),paths))
    assert.equal(result.state,'failed')
    assert.deepEqual(result.document,first)
    // 原子回滚新版本和意见，候选内容无法靠刷新、重试保存或换编号转成正式交付。
    assert.deepEqual([result.history.retrySave,result.history.canRedo],[false,false])
    assert.equal(channel.handle(action('task.store')).error,'REVISION_CONFLICT')
    assert.equal((await channel.receive(action('task.redo'),paths)).error,'OUTCOME_UNKNOWN')
    assert.equal(records.db.prepare('SELECT count(*) n FROM feedback_answers').get()?.n,0)
    assert.equal(calls.length,1)
  }
})

test('DOC-02 临时写入故障允许重开后只重试保存，正文、意见、依据与尝试一致',async t=>{
  const data=await returned(t)
  const {records,address,root,channel,action,paths,run,calls,confirmationId,first}=data
  records.db.exec(`CREATE TEMP TRIGGER block_answer BEFORE INSERT ON feedback_answers
    WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'模拟回应落库故障'); END`)
  const before=work(await channel.receive(action('task.redo'),paths))
  assert.deepEqual(before.document,first)
  assert.deepEqual([before.history.retrySave,before.history.canRedo],[true,false])
  // 失败前已写入新版、三条来源及第一条回应。这些内容要一起回滚，领取和原回执必须保留。
  assert.equal(records.db.prepare('SELECT count(*) n FROM documents').get()?.n,1)
  assert.equal(records.db.prepare('SELECT count(*) n FROM document_sources').get()?.n,3)
  assert.equal(records.db.prepare('SELECT count(*) n FROM feedback_answers').get()?.n,0)
  assert.equal((await channel.receive(action('task.redo'),paths)).error,'REVISION_CONFLICT')
  records.db.close()
  const back=new Records(root)
  t.after(()=>back.db.close())
  const fresh=connect(t,data,back,run)
  const store=fresh.action('task.store')
  assert.equal(fresh.channel.handle({...store,body:'替换正文'}).error,'INVALID_REQUEST')
  // 重试只用服务端已保存的候选和回应，不传路径或正文，重复点击也不产生第三版。
  const saved=work(fresh.channel.handle(store))
  assert.deepEqual(work(fresh.channel.handle(store)),saved)
  assert.deepEqual([saved.document.version,saved.document.body,saved.history.items[0].reply],[2,body,response.reply])
  assert.equal(saved.document.attemptId,calls[0].attemptId)
  assert.equal(saved.history.retrySave,false)
  assert.equal(inspectTask(back,address,confirmationId).started,2)
  assert.equal(calls.length,1)
})

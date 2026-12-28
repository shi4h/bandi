import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {test,type TestContext} from 'node:test'
import {history} from '../desktop/authRecords'
import {exitImpact} from '../desktop/exitImpact'
import {ProviderInstances} from '../desktop/providers/registry'
import {propose} from '../desktop/providers/project'
import {reserveProject} from '../desktop/projectCodex'
import {finish,sample} from '../desktop/queueFacts'
import {meterView} from '../desktop/queueMeter'
import {atomic,attemptOf,items} from '../desktop/queueRecords'
import {applyStart} from '../desktop/queueSchedule'
import {isolateProject,options} from '../desktop/queueState'
import {QueueService} from '../desktop/queueService'
import {queueView} from '../desktop/queueView'
import {seedProposal} from './reviewFixture'
import {decide,desk,harness,prior} from './authHarness'

/** 每个测试只登记本次明确的虚构分工。受控客户端的回执在内存构造，不触发网络或模型。 */
function example(t:TestContext) {
  const h=harness(t,seedProposal)
  const caseId='W17-0123456789abcdef'
  const run=reserveProject({db:h.db,home:h.home,auth:h.service,key:h.key,caseId})
  const links={thread:'1'.repeat(64),turn:'2'.repeat(64),installation:'3'.repeat(64)}
  const answer={case:caseId,columns:['姓名','房间','电话'],test:'columns'}
  const start={attemptId:run.attemptId,case:caseId,links}
  return {h,run,start,receipt:{...start,answer},state:()=>items(h.db).find(item=>item.step===h.key.stepId)!.state}
}

test('原分工无实例、无能力、换范围均不领取，原生启动后撤销则保留占用且不外发',async t=>{
  const h=harness(t,seedProposal),providers=new ProviderInstances()
  const {db,home,key}=h,{scopeId}=key,caseId='W17-1234567890abcdef'
  const request={db,home,key,auth:h.service,providers,caseId}
  let active=true,calls=0
  const proposal={
    async open(attemptId:string) {
      active=false
      return {attemptId,case:caseId,links:{thread:'1'.repeat(64),turn:'2'.repeat(64),installation:'3'.repeat(64)}}
    },
    async permitted() {calls++}
  }
  const config={scopeId,engine:'Codex',instanceId:'本轮',driverKind:'内存',available:()=>active,ports:{proposal}}
  providers.register({...config,scopeId:'另一项目'})
  providers.select('另一项目','本轮','proposal')
  isolateProject(db)
  await assert.rejects(propose(request),/CAPABILITY_UNVERIFIED/)
  // 另一身份具有提议能力也不会自动选用。当前项目在明确选择之前没有任何占位。
  providers.register(config)
  await assert.rejects(propose(request),/CAPABILITY_UNVERIFIED/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_calls').get()?.n,0)
  providers.select(scopeId,'本轮','proposal')
  await assert.rejects(propose(request),/SCOPE_DENIED/)
  assert.equal(calls,0)
  assert.equal(history(db,key).length,0)
  assert.equal(items(db).find(row=>row.step===key.stepId)?.state,'unknown')
  assert.equal(db.prepare('SELECT state FROM queue_calls').get()?.state,'started')
})

test('原生受控提议只建待办，拒写明确停止，原件不变，独立复核不启动',t=>{
  const {h,run,start,receipt,state}=example(t)
  assert.equal(state(),'claimed')
  assert.equal(history(h.db,h.key).length,0)
  assert.throws(()=>run.publish(receipt))
  run.start(start)
  assert.equal(state(),'running')
  assert.throws(()=>run.start(start))
  run.publish(receipt)
  assert.throws(()=>run.publish(receipt))
  assert.throws(()=>run.finish())
  assert.equal(h.read().entries[0].state,'pending')
  desk(h.send(decide(h.read(),false,'本轮不允许写入')))
  assert.equal(run.finish(),'stopped')
  assert.throws(()=>run.finish())
  assert.equal(h.contents(),prior)
  assert.equal(h.starts.length,0)
  assert.equal(items(h.db).filter(item=>item.attemptId).length,1)
})

test('跨项目尝试、复用身份、错回合、错题、非目标补丁和夹带动作均不可进入审批',t=>{
  const {h,run,start,receipt}=example(t)
  assert.throws(()=>run.start({...start,attemptId:randomUUID()}))
  assert.throws(()=>run.start({...start,links:{...start.links,turn:start.links.thread}}))
  run.start(start)
  const wrongAnswer={...receipt.answer,columns:['姓名','电话','房间']}
  for (const wrong of [{attemptId:randomUUID()},{case:'W17-1111111111111111'},
    {links:{...start.links,turn:'4'.repeat(64)}},{answer:wrongAnswer},{command:'执行'},{answer:{...receipt.answer,allow:true}}])
    assert.throws(()=>run.publish({...receipt,...wrong}))
  assert.equal(history(h.db,h.key).length,0)
  assert.equal(h.contents(),prior)
})

test('外发后原件仅改备注也须废止提议，保留用户新内容与待核实占用',t=>{
  const {h,run,start,receipt,state}=example(t)
  run.start(start)
  const next=prior.replace('原样','改动')
  writeFileSync(h.file,next)
  assert.throws(()=>run.publish(receipt))
  run.lost()
  assert.equal(state(),'unknown')
  assert.throws(()=>run.publish(receipt))
  assert.equal(h.contents(),next)
  assert.equal(history(h.db,h.key).length,0)
})

test('失联不能当作未启动退款，迟到或重复提议不能再用旧预留',t=>{
  const {h,run,start,receipt,state}=example(t)
  run.lost()
  assert.equal(state(),'unknown')
  assert.throws(()=>run.start(start))
  assert.throws(()=>run.publish(receipt))
  assert.throws(()=>reserveProject({db:h.db,home:h.home,auth:h.service,key:h.key,caseId:start.case}))
  assert.deepEqual(options(h.db,items(h.db).find(item=>item.step===h.key.stepId)!).signals,[])
  assert.equal(h.contents(),prior)
})

for (const started of [false,true]) test('W17 '+(started?'已启动':'仅预留')+'的提议在重开后才断管，旧对象失效且原占用不退',t=>{
  const {h,run,start,receipt,state}=example(t)
  if (started) run.start(start)
  const meter=()=>meterView(h.db,h.key.scopeId,h.key.taskId)
  const before=meter()
  // 重开前保留真实计量快照，避免仅凭恢复后的待核实标签判断是否退还或重复计费。
  assert.equal(before.held,started?0:1)
  assert.equal(before.used,started?1:0)
  assert.equal(before.occupied,1)
  // 首次提议既在队列也有计量，退出时只能按同一个尝试号计一次。
  const live=exitImpact(h.records)
  assert.deepEqual([live.reserved,live.running,live.unknown],started?[0,1,0]:[1,0,0])
  h.reopen()
  isolateProject(h.db)
  // 旧库先关闭时，重复断管均须安全结束。迟到消息应被本次对象挡住，不能再触及旧连接。
  assert.doesNotThrow(()=>run.lost())
  assert.doesNotThrow(()=>run.lost())
  assert.throws(()=>run.start(start),/REVISION_CONFLICT/)
  assert.throws(()=>run.publish(receipt),/REVISION_CONFLICT/)
  // 新连接只看原尝试，不能补发、补申请、改变文件或把未核实当成明确未启动。
  assert.equal(state(),'unknown')
  assert.deepEqual(meter(),before)
  assert.equal(history(h.db,h.key).length,0)
  assert.equal(h.contents(),prior)
  // 恢复后该次未知仍来自原尝试，不能再按保留的计量记录增加一次提示。
  const recovered=exitImpact(h.records)
  assert.deepEqual([recovered.reserved,recovered.running,recovered.unknown],[0,0,1])
})

test('启动后到候选到达之间不能从原队列伪造终态、追发或启动复核',t=>{
  const {h,run,start}=example(t)
  run.start(start)
  const work=items(h.db).find(item=>item.step===h.key.stepId)!
  assert.deepEqual(options(h.db,work),{actions:['stop'],signals:[],canFollow:false})
  const queue=new QueueService(h.db)
  assert.throws(()=>queue.handle({requestId:randomUUID(),command:{kind:'dispatch',scopeId:work.scope}},work.scope),/SCOPE_DENIED/)
  assert.equal(items(h.db).filter(row=>row.attemptId).length,1)
})

test('W17 内部演练函数也不能补启动、结束或接收，原提议仍能按实际证据启动',t=>{
  const {h,run,start,state}=example(t),{db}=h
  const current=()=>items(db,h.key.scopeId).find(row=>row.step===h.key.stepId)!
  const ticket=attemptOf(db,current())
  /** 直接探测后台入口，误放行时也强制撤销整个单测事务，不把模拟结果提交给这份专用账本。 */
  function denied(action:()=>unknown) {
    assert.throws(()=>atomic(db,()=>{
      action()
      throw Error('内部演练入口误放行')
    }),/SCOPE_DENIED/)
  }
  denied(()=>applyStart(db,ticket,'notStarted'))
  denied(()=>sample(db,current(),'started'))
  assert.equal(state(),'claimed')
  run.start(start)
  // 模拟接收另有分支，不能只防止默认终态。原启动凭证和已占用次数须始终保持一致。
  denied(()=>finish(db,ticket,'done'))
  denied(()=>sample(db,current(),'received'))
  denied(()=>sample(db,current(),'stopped'))
  assert.equal(state(),'running')
  assert.equal(meterView(db,h.key.scopeId,h.key.taskId).occupied,1)
})

test('W17 专用连接仍受理本人停止意图，失联不能把停止请求当作终态',t=>{
  const {h,run,start,state}=example(t),{db,key:{scopeId}}=h
  run.start(start)
  const work=items(db,scopeId).find(row=>row.step===h.key.stepId)!
  const {token,itemId}=queueView(db,scopeId).groups.flatMap(group=>group.rows).find(row=>row.itemId===work.id)!
  // 从本人所见的原入口请求停止，申请不退费、不制造成功或停止凭证。
  const queue=new QueueService(db)
  queue.handle({requestId:randomUUID(),command:{kind:'act',scopeId,itemId,token,action:'stop'}},scopeId)
  assert.equal(state(),'stopping')
  assert.equal(exitImpact(h.records).stopping,1)
  // 断管后仅由提议宿主登记未知。重开仍不能据用户意图释放实际占用。
  run.lost()
  h.reopen()
  isolateProject(h.db)
  assert.equal(state(),'unknown')
  assert.equal(meterView(h.db,scopeId,h.key.taskId).occupied,1)
})

test('写入与命令分别领取，只有两份成功回执才能完成开发，不能代替验收',async t=>{
  const {h,run,start,receipt,state}=example(t)
  run.start(start)
  run.publish(receipt)
  await h.execute()
  assert.throws(()=>run.finish())
  await h.execute(h.propose('command'))
  assert.equal(run.finish(),'done')
  assert.equal(state(),'done')
  assert.deepEqual(history(h.db,h.key).map(row=>row.state),['succeeded','succeeded'])
  assert.equal(items(h.db).filter(item=>item.attemptId).length,1)
})

test('测试完成后若只改了备注，旧回执仍可查，不能结算已变化的原件',async t=>{
  const {h,run,start,receipt,state}=example(t)
  run.start(start)
  run.publish(receipt)
  await h.execute()
  await h.execute(h.propose('command'))
  // 目录和标题都未变化，单凭权限摘要与两条成功记录会把旧测试当作当前成果。
  const changed=h.contents().replace('原样','增补')
  writeFileSync(h.file,changed)
  assert.throws(()=>run.finish(),/SOURCE_CHANGED/)
  run.lost()
  assert.equal(state(),'unknown')
  assert.equal(h.contents(),changed)
  assert.deepEqual(history(h.db,h.key).map(row=>row.state),['succeeded','succeeded'])
})

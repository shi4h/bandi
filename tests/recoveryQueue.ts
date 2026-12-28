import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {changeLead} from '../desktop/lead'
import {appoint,initializeOrg,scopeOf} from '../desktop/orgRecords'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan,readPlanHistory,recordChange} from '../desktop/planWork'
import {finish} from '../desktop/queueFacts'
import {atomic,attemptOf,items} from '../desktop/queueRecords'
import {claim,recoverQueue,startFact,type Ticket} from '../desktop/queueSchedule'
import {QueueService} from '../desktop/queueService'
import {arm} from '../desktop/queueState'
import {Records} from '../desktop/records'
import type {QueueCommand,QueueRow} from '../shared/queue'
import {windowFor} from './authFixture'

type Task={scopeId:string,taskId:string,version:number}
type Harness=ReturnType<typeof fixture>

/** 使用无目录的独立虚构项目。两个项目刻意同名执行者、同名步骤，只靠范围及工作号区分回执。 */
function project(db:DatabaseSync,name:string) {
  const send=windowFor(db),personal=send({op:'open'}).view!.scope
  const {scope}=send({op:'project',scopeId:personal.id,revision:personal.revision,name,
    selection:[],botName:'小林',engine:'Codex',skills:['项目跟进']}).view!
  const scopeId=scope.id,taskId=randomUUID(),postId=scope.leadId!
  // 不设置依赖和目录，让乙能否启动只取决于名额与调度决定。
  const review=reviewPlan(planContext(db,scopeId,false),{goal:'核对虚构样本',acceptance:'逐项核对',basis:'',feedback:'',
    deliveryId:postId,deliverySkill:'项目跟进',proposer:{role:'user',postId:'',leadRevision:0},
    steps:[{key:'a',title:'核对清单',postId,input:'检查本项目样例',skill:'项目跟进',override:'',resourceIds:[],
      dependsOn:[],requiresDelivery:true,independent:false}]})
  // 正式确认会分配原工作号与会话，不直接拼接排队记录、启动号或执行回执。
  atomic(db,()=>publishPlan(db,scopeId,{taskId,baseVersion:0,draftId:randomUUID(),requestId:randomUUID(),review}))
  return {scopeId,taskId,version:1,postId}
}

/** 每例单独建空库。重开先关原连接再调用正式恢复入口，不启动任何真实客户端或读取旧库。 */
function fixture(t:TestContext) {
  const parent=realpathSync(tmpdir()),folder=mkdtempSync(join(parent,'bandi-recovery-queue-'))
  const open=()=>new Records(folder,{initialize:initializeOrg}).db
  let db=open()
  // 重开会替换当前连接。清理必须关闭最后持有库文件的连接，不能只关首次启动的实例。
  t.after(()=>{
    if (db.isOpen) db.close()
    // 只回收本例明确创建的库，不能把重开后新增的其他文件当作临时样本一并清理。
    assert.ok(dirname(folder)===parent&&realpathSync(folder)===folder)
    unlinkSync(join(folder,'bandi-p2.sqlite'))
    rmdirSync(folder)
  })
  const a=project(db,'甲商城'),b=project(db,'乙订单')
  /** 主会话经服务的正常受理入口提交。只有同一用户意图重查才沿用原请求编号。 */
  function send(command:QueueCommand,requestId:string=randomUUID()) {
    return new QueueService(db).handle({command,requestId},'').view
  }
  /** 按项目与任务共同核对额度和当前回合，换版时不依赖列表位置。 */
  function group(task:Task) {
    const result=send({kind:'list'}).groups.find(row=>row.scopeId===task.scopeId&&row.taskId===task.taskId)
    assert.ok(result)
    return result
  }
  // 每项仅有一次额度，共享一个名额。重开后的补证不能被误当成对乙的一次新派发。
  send({kind:'capacity',capacity:1,expected:0})
  for (const task of [a,b]) send({kind:'budget',taskId:task.taskId,version:1,revision:0,amount:1})
  /** 重开只恢复本库。主动断开后同一夹具所有读写都取新连接，排除内存中旧凭据的影响。 */
  function reopen() {
    db.close()
    db=open()
    recoverQueue(db)
  }
  return {a,b,send,group,reopen,get db(){return db}}
}

/** 只领取甲并保留本次内部票据。预分配的模拟标识不能算作已经获得外部启动证明。 */
function reserve({db,a}:Harness) {
  const first=()=>items(db,a.scopeId)[0]
  atomic(db,()=>arm(db,first()))
  const ticket=claim(db,first())
  assert.ok(ticket)
  return ticket
}

/** 与窗口一样只提交指定条目和所见修订，不能把可读标题当作一次尝试的身份。 */
function address({itemId,token}:QueueRow) {
  return {itemId,token}
}

/** 按中断点保留原票据对应的本机事实。只有终态写入失败时才回滚回执事务，已核实的启动仍计入已用次数。 */
function interrupt(h:Harness,ticket:Ticket,point:string) {
  // 两种情形在本机都只有预留。实际是否启动要等重开后补证，不能用测试场景名称提前结算。
  if (point==='确定未启动'||point==='可能已启动') return
  startFact(h.db,ticket,'started')
  if (point==='停止未决') {
    // 用户已经请求停止，但模拟端尚未证实结束。中断时仍有一项已启动的占用。
    h.send({kind:'act',action:'stop',...address(h.group(h.a).rows[0])})
    assert.equal(h.group(h.a).rows[0].status,'停止中')
    return
  }
  // 终态准备写入后丢失连接，重开应看到原执行占用，不能用内存中的成功结果直接核销。
  assert.throws(()=>atomic(h.db,()=>{
    finish(h.db,ticket,'done')
    throw Error('模拟终态保存前中断')
  }),/模拟终态保存前中断/)
}

for (const point of ['确定未启动','可能已启动','已执行无回执','停止未决']) {
  test('REC-01 '+point+'，重开及迟到回执仅核实原尝试，其他项目须另行调度',t=>{
    const h=fixture(t),{a,b,send,group}=h
    const ticket=reserve(h)
    interrupt(h,ticket,point)
    // 在关闭连接前先调度乙，排除乙从未获准排队、因此无法验证意外接续的情况。
    const request=randomUUID()
    send({kind:'dispatch'},request)
    assert.equal(group(b).rows[0].status,'等待名额')
    // 重开与同号查收都不能重新调用。确认启动才消耗次数，缺少启动凭据时保留预留和名额。
    h.reopen()
    const view=send({kind:'dispatch'},request)
    const budget=group(a).budget,held=point==='确定未启动'||point==='可能已启动'
    assert.deepEqual([view.occupied,budget.held,budget.used,group(a).rows[0].status],[1,held?1:0,held?0:1,'待核实'])
    assert.equal(h.db.prepare('SELECT count(*) n FROM queue_attempts').get()?.n,1)
    // 即使持有甲的原条目和修订，乙的项目窗口也无权代甲核停。
    const row=group(a).rows[0]
    const wrong={kind:'sample',signal:'stopped',scopeId:b.scopeId,...address(row)} as const
    assert.throws(()=>new QueueService(h.db,true).handle({command:wrong,requestId:randomUUID()},b.scopeId),/SCOPE_DENIED/)
    // 原先只有预留时，先补齐真正启动的凭据才能报完成。明确未启动走独立的退还分支。
    if (point==='可能已启动') send({kind:'sample',signal:'started',...address(row)})
    const signal=point==='确定未启动'?'notStarted':point==='停止未决'?'stopped':'done'
    // 终态、同号重查和重复终态都不得改变乙，包含先等到启动再等到原完成的两段回报。
    const result={kind:'sample',signal,...address(group(a).rows[0])} as const
    const id=randomUUID()
    assert.equal(send(result,id).occupied,0)
    assert.equal(send(result,id).occupied,0)
    // 换请求号再提交旧令牌必须拒绝。已启动后再停止仍然用掉一次额度。
    assert.throws(()=>send(result),/REVISION_CONFLICT/)
    const used=signal==='notStarted'?0:1
    assert.deepEqual([group(a).budget.used,group(a).budget.held,group(b).budget.used],[used,0,0])
    // 已核实的旧工作不自动重试。本人再次点击调度只启动原来等待的另一个项目。
    h.reopen()
    assert.equal(send({kind:'dispatch'}).occupied,1)
    assert.deepEqual([group(b).rows[0].status,group(a).rows[0].attempts],['执行中',used])
  })
}

test('REC-01 未失联的普通终态仍会将名额交给已明确调度的另一项目',t=>{
  const {a,b,send,group}=fixture(t)
  // 正常完结是重开补证的对照，已获调度的乙应在本轮服务自动接替甲。
  send({kind:'dispatch'})
  assert.equal(group(b).rows[0].status,'等待名额')
  send({kind:'sample',signal:'done',...address(group(a).rows[0])})
  assert.equal(group(b).rows[0].status,'执行中')
})

for (const restart of [false,true]) {
  const expectation=restart?'服务重开后核停只释放原占用':'同一服务核停后继续已调度的独立项目'
  test('REC-01 已申请打断并收到不确定回执，'+expectation,t=>{
    const h=fixture(t),{a,b,group,send}=h
    // 先请求停止，再注入不确定结果。此时甲仍占用名额，乙已有资格但不能抢占。
    send({kind:'dispatch'})
    send({kind:'act',action:'stop',...address(group(a).rows[0])})
    send({kind:'sample',signal:'unknown',...address(group(a).rows[0])})
    // 两组唯一差别是服务是否实际退出。仅重新打开面板或换窗口查看不改变此前的调度资格。
    const first=send({kind:'list'})
    assert.equal(first.occupied,1)
    assert.deepEqual([group(a).rows[0].status,group(b).rows[0].status],['待核实','等待名额'])
    if (restart) h.reopen()
    // 服务重开前已经缺失终态，不能靠再写一次失联事件或重启原尝试来区分。
    assert.deepEqual(send({kind:'list'}),first)
    const result={kind:'sample',signal:'stopped',...address(group(a).rows[0])} as const
    const request=randomUUID()
    const ended=send(result,request)
    assert.deepEqual(send(result,request),ended)
    // 同服务的核停按原决定交还名额，重开只核销旧占用，直到本人发出新的调度决定。
    assert.equal(ended.occupied,restart?0:1)
    assert.equal(group(b).rows[0].status,restart?'等待调度':'执行中')
    assert.deepEqual([group(a).rows[0].status,group(a).budget.used],['已停止',1])
    if (restart) assert.equal(send({kind:'dispatch'}).occupied,1)
    assert.deepEqual([group(b).rows[0].status,group(b).budget.used,group(a).rows[0].attempts],['执行中',1,1])
  })
}

test('REC-01 未核实启动前拒绝重复失联和错配回执，不能重复登记事件、扣减或退还',t=>{
  const h=fixture(t),ticket=reserve(h)
  startFact(h.db,ticket,'unknown')
  h.reopen()
  const before=h.send({kind:'list'})
  // 重开和重复断联均无新证据。每次只错配一个身份字段，不能用其余三个相符项换取退款。
  assert.throws(()=>startFact(h.db,ticket,'unknown'),/REVISION_CONFLICT/)
  for (const key of ['id','itemId','threadId','turnId']) {
    const wrong={...ticket,[key]:randomUUID()}
    assert.throws(()=>startFact(h.db,wrong,'notStarted'),/REVISION_CONFLICT|SCOPE_DENIED/)
  }
  assert.deepEqual(h.send({kind:'list'}),before)
  // 补证后即使发送方重复上报同一启动或相反凭据，也只能结算一次已用次数。
  startFact(h.db,ticket,'started')
  assert.throws(()=>startFact(h.db,ticket,'started'),/REVISION_CONFLICT/)
  assert.throws(()=>startFact(h.db,ticket,'notStarted'),/REVISION_CONFLICT/)
  // 只有首次明确终态能释放占用。重复完成不能抹掉实际消耗的次数。
  atomic(h.db,()=>finish(h.db,ticket,'done'))
  assert.throws(()=>atomic(h.db,()=>finish(h.db,ticket,'done')),/REVISION_CONFLICT/)
  const {held,used}=h.group(h.a).budget
  assert.deepEqual([held,used,h.send({kind:'list'}).occupied],[0,1,0])
})

/** 仅模拟原卡已有一个待批动作。由正式补充冻结它，不构造审批授权或实际执行效果。 */
function supplement(h:Harness) {
  const {db,a:{scopeId,taskId}}=h
  const entry=items(db,scopeId)[0],ticket=attemptOf(db,entry)
  const target={taskId,baseVersion:1,draftId:randomUUID(),requestId:randomUUID()}
  const body='仅模拟短信，验证码五分钟有效'
  // 旧尝试已占用额度，补充会改变原输入，因此必须核实停止并签收，再由用户另行确认。
  db.prepare('UPDATE org_work SET approvalId=? WHERE scope=? AND id=?').run(randomUUID(),scopeId,entry.step)
  atomic(db,()=>recordChange(db,scopeId,{...target,entry:'hub',body,affected:['a']}))
  assert.equal(db.prepare('SELECT expired FROM org_work WHERE scope=? AND id=?').get(scopeId,entry.step)?.expired,1)
  const base=readPlanHistory(db,scopeId,taskId).versions[0].review.snapshot
  // 本次改变了步骤输入，确认后即使名称相同也须换工作号。保留旧票据以检验迟到回执不会串入。
  const steps=base.form.steps.map(step=>({...step,input:body}))
  const review=reviewPlan(planContext(db,scopeId,false),{...base.form,steps},base)
  /** 模拟用户独立确认；用当前连接重新提交，绝不在恢复或接收回执时自动发布。 */
  function confirm() {
    atomic(h.db,()=>publishPlan(h.db,scopeId,{...target,review,requestId:randomUUID()}))
  }
  return {ticket,confirm}
}

test('REC-01 旧版停止与签收不能确认新版，耗尽的额度和过期的审批均不会自动恢复',t=>{
  const h=fixture(t),{a,b,send,group}=h
  // 刻意在旧回合用完唯一额度后登记补充，再于新版确认前断开，检查两次决定能否独立恢复。
  send({kind:'dispatch'})
  const {ticket,confirm}=supplement(h)
  h.reopen()
  // 先核实旧回合，再单独核实接收；两种事实的回执都没有用户确认权。
  assert.throws(confirm,/OUTCOME_UNKNOWN/)
  const stop={kind:'sample',signal:'stopped',...address(group(a).rows[0])} as const
  const id=randomUUID()
  assert.equal(send(stop,id).occupied,0)
  // 释放名额只能证明执行已结束。签收缺失时仍不允许将补充纳入新版。
  assert.throws(confirm,/OUTCOME_UNKNOWN/)
  send({kind:'sample',signal:'received',...address(group(a).rows[0])})
  // 再次重开仍为原版，保留停止与接收依据，既不执行也不发布新分工。
  h.reopen()
  assert.deepEqual([group(a).version,group(a).budget.used,group(b).budget.used],[1,1,0])
  // 本人确认只替换受影响步骤，不能重置任务额度或将旧申请移到新步骤。
  confirm()
  assert.deepEqual([group(a).version,group(a).rows[0].status,group(a).budget.used],[2,'等待额度',1])
  assert.equal(items(h.db,a.scopeId)[0].approvalId,null)
  // 换版后旧回执重查只复述决定。新请求和服务内部旧票据都不能改变当前尝试。
  assert.equal(send(stop,id).occupied,0)
  assert.throws(()=>send(stop),/SCOPE_DENIED|REVISION_CONFLICT/)
  assert.throws(()=>atomic(h.db,()=>finish(h.db,ticket,'done')),/SCOPE_DENIED|REVISION_CONFLICT/)
  // 追加次数只改变可用上限，即使已有空位也不代表用户要求马上执行。
  const budget=group(a).budget
  assert.equal(send({kind:'budget',taskId:a.taskId,version:2,revision:budget.revision,amount:1}).occupied,0)
  // 重开仍需从甲显式调度，副窗不得顺带启动乙。
  h.reopen()
  assert.equal(send({kind:'list'}).occupied,0)
  const command={kind:'dispatch',scopeId:a.scopeId} as const
  new QueueService(h.db,true).handle({command,requestId:randomUUID()},a.scopeId)
  assert.deepEqual([group(a).rows[0].status,group(a).budget.used,group(b).budget.used],['执行中',2,0])
  // 再查旧版停止结果不能终结同名步骤的新尝试。
  assert.equal(send(stop,id).occupied,1)
  assert.equal(group(a).rows[0].status,'执行中')
})

test('REC-01 重开后换任并撤销原执行资格，迟到回执只能释放原占用，不能交给新负责人',t=>{
  const h=fixture(t),{a,b,send,group}=h
  // 取重开后、撤任前的有效令牌，排除旧按钮仅因重开而被拒绝的可能。
  send({kind:'dispatch'})
  h.reopen()
  const row=group(a).rows[0],{db}=h
  // 换任本身只改变负责人署名，实际执行和交付仍须绑定先前已确认的任职。
  const scope=scopeOf(db,a.scopeId)
  atomic(db,()=>{
    const postId=appoint(db,scope,{botName:'小禾',skills:['项目跟进'],engine:'Antigravity'})
    changeLead(db,a.scopeId,{postId,leadRevision:scope.leadRevision})
  })
  const current=group(a)
  assert.deepEqual([current.lead,current.delivery,current.rows[0].executor],['小禾','小林','小林'])
  // 从组织入口预览并确认撤任。旧窗口持有的操作令牌不能代替对最新冻结状态的核对。
  const org=windowFor(db,a.scopeId)
  const action={scopeId:a.scopeId,revision:scopeOf(db,a.scopeId).revision,target:{postId:a.postId}}
  const {reviewId}=org({op:'impact',...action})
  assert.ok(reviewId)
  // 完成撤任后才投递旧窗口回报。虽然原回合仍待核实，也必须重新取得冻结后的修订。
  org({op:'remove',...action,reviewId})
  assert.throws(()=>send({kind:'sample',signal:'done',...address(row)}),/REVISION_CONFLICT/)
  // 旧执行者虽失权，仍需允许定向核实其原结果；释放名额不表示将本次成果交由他人。
  assert.equal(send({kind:'sample',signal:'done',...address(group(a).rows[0])}).occupied,0)
  const final=group(a).rows[0]
  assert.deepEqual([final.status,final.actions,final.canFollow,group(b).budget.used],['已暂停',[],false,0])
  assert.deepEqual([final.executor,final.engine,items(db,a.scopeId)[0].workState],['小林','Codex','paused'])
})

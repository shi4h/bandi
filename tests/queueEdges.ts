import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {OrganizationService} from '../desktop/organization'
import {appoint,initializeOrg,scopeOf} from '../desktop/orgRecords'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan} from '../desktop/planWork'
import type {PlanStep} from '../shared/planRules'
import type {QueueCommand,QueueRow,QueueView} from '../shared/queue'

/** 通过首版确认写入真实依赖图。复核只能接收开发成果，独立说明同时执行，用于排除整任务被误停。 */
function publish(db:DatabaseSync,scope:string) {
  const taskId=randomUUID(),project=scopeOf(db,scope)
  const steps:PlanStep[]=['A','D','C'].map((key,i)=>({
    key,title:['开发','复核','说明'][i],input:'核对虚构登录样本',skill:'项目跟进',override:'',resourceIds:[],requiresDelivery:false,
    postId:appoint(db,project,{botName:['小林','小禾','小谭'][i],skills:['项目跟进'],engine:'Codex'},i===0),
    dependsOn:key==='D'?['A']:[],independent:key==='D'
  }))
  // 调度从发布的工作卡取得会话和执行人，测试不手写任职、尝试或队列状态。
  const review=reviewPlan(planContext(db,scope,false),{goal:'商城登录',acceptance:'逐条核对',basis:'',feedback:'',
    deliveryId:steps[0].postId,deliverySkill:'项目跟进',proposer:{role:'user',postId:'',leadRevision:0},steps})
  publishPlan(db,scope,{taskId,draftId:randomUUID(),baseVersion:0,requestId:randomUUID(),review})
  return taskId
}

/** 逐例新建内存库，测试退出即关闭。容量和额度足够，复核未启动必须来自前序限制。 */
function fixture(t:TestContext) {
  const db=new DatabaseSync(':memory:'),scope=randomUUID()
  t.after(()=>db.close())
  db.exec('BEGIN IMMEDIATE; CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
  initializeOrg(db,randomUUID())
  // 项目执行和个人总管使用不同范围，依赖图只出现在本项目。
  db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'虚构商城','project')").run(scope)
  const taskId=publish(db,scope)
  db.exec('COMMIT')
  const service=new OrganizationService(db,false,true)
  /** 通过主会话入口逐次提交命令，仅返回当前面板，避免复用旧令牌而误判拒绝原因。 */
  function send(command:QueueCommand) {
    const reply=service.handle({op:'queue',requestId:randomUUID(),command})
    assert.equal(reply.error,undefined)
    assert.ok(reply.queue)
    return reply.queue.view
  }
  /** 对照组织工作状态与队列状态，迟到完成只能说明尝试结束，不能自动恢复权限。 */
  function work(title:string) {
    const result=db.prepare('SELECT state,queueHold FROM org_work WHERE scope=? AND title=? AND active=1').get(scope,title)
    assert.ok(result)
    return {...result}
  }
  // 允许独立说明和开发同时进行，确保暂停复核的原因只能来自真实依赖。
  send({kind:'capacity',capacity:2,expected:0})
  send({kind:'budget',taskId,version:1,amount:4,revision:0})
  return {service,scope,send,work,db}
}

/** 单任务内定位唯一标题，跟进消息另按会话与条目识别，避免误取后续回合。 */
function row(view:QueueView,title:string) {
  const matches=view.groups[0].rows.filter(entry=>entry.title===title)
  assert.equal(matches.length,1)
  return matches[0]
}

/** 仅传回本次确认的条目和令牌，尝试与线程仍由服务校验。 */
function ref({itemId,token}:QueueRow) {return {itemId,token}}

test('T06 组织队列 · 原卡、会话、分工版本及尝试一致才读取预留至模拟启动',t=>{
  const {send,db}=fixture(t)
  const first=send({kind:'dispatch'})
  assert.equal(first.occupied,2)
  const group=first.groups[0]
  const measure=db.prepare(`SELECT c.reservedAt,a.startedAt,a.endedAt FROM queue_items q
    JOIN queue_attempts a ON a.id=q.attemptId AND a.itemId=q.id AND a.state='done'
    JOIN queue_calls c ON c.attemptId=a.id AND c.sessionId=q.lane AND c.scope=q.scope AND c.taskId=q.taskId AND c.state='ended'
    JOIN plan_sample_attempts p ON p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId
      AND p.scope=q.scope AND p.taskId=q.taskId AND p.step=q.step AND p.version=json_extract(q.source,'$.version')
    WHERE q.id=? AND q.taskId=? AND q.scope=? AND p.version=? AND q.state='done' AND
      (SELECT group_concat(label,'/' ORDER BY seq) FROM queue_events WHERE itemId=q.id AND attemptId=a.id
        AND label IN ('已预留','模拟已启动','模拟完成'))='已预留/模拟已启动/模拟完成'`)
  const item=row(first,'说明')
  const read=()=>measure.all(item.itemId,group.taskId,group.scopeId,group.version)
  assert.equal(read().length,0)
  const done=send({kind:'sample',signal:'done',...ref(item)})
  assert.equal(done.occupied,1)
  const rows=read()
  assert.equal(rows.length,1)
  const {reservedAt,startedAt,endedAt}=rows[0]
  const [reserved,started,ended]=[reservedAt,startedAt,endedAt].map(value=>{
    const time=Date.parse(String(value))
    assert.equal(new Date(time).toISOString(),value)
    return time
  })
  assert.ok(started>=reserved&&ended>=started)
  t.diagnostic('原库模拟启动耗时 ms '+(started-reserved))
  // 仅篡改合成证据，保持总行数、成功数和时间不变。
  db.prepare('UPDATE plan_sample_attempts SET turnId=?').run(randomUUID())
  assert.equal(read().length,0)
})

test('撤回整步后暂停下游，独立工作结束后任务不再无限排队',t=>{
  const {send,work}=fixture(t)
  const first=row(send({kind:'list'}),'开发')
  assert.ok(first.impact.includes('复核'))
  const after=send({kind:'act',action:'withdraw',...ref(first)})
  // 旧实现读到同步前的工作状态，撤回后仍让复核永久等依赖。两处持久状态都必须切换。
  assert.equal(row(after,'开发').status,'已撤回')
  assert.equal(work('开发').state,'withdrawn')
  assert.equal(row(after,'复核').status,'已暂停')
  assert.equal(work('复核').state,'paused')
  // 不允许复核绕过撤回的前序，独立说明仍应完成并释放名额。
  const running=send({kind:'dispatch'})
  const done=send({kind:'sample',signal:'done',...ref(row(running,'说明'))})
  assert.equal(done.occupied,0)
  assert.equal(done.groups[0].status,'等待处理')
  assert.equal(row(done,'复核').attempts,0)
  assert.ok(!row(done,'复核').actions.includes('resume'))
})

/** 在队列等待核实期间按组织入口预览后撤任，不能用直接改库替代真实的影响核对。 */
function removeDeveloper({service,scope}:ReturnType<typeof fixture>) {
  const home=service.handle({op:'open',requestId:randomUUID()}).view!.scope
  const project=service.handle({op:'select',requestId:randomUUID(),targetId:scope,scopeId:home.id,revision:home.revision}).view!
  const post=project.posts.find(p=>p.name==='小林')!
  const action={scopeId:scope,revision:project.scope.revision,target:{postId:post.id}}
  // 旧影响查询漏掉队列已暂停或待核实的项。撤任必须接管其冻结原因和相关下游。
  const preview=service.handle({op:'impact',requestId:randomUUID(),...action})
  assert.ok(preview.reviewId)
  assert.ok(preview.impact?.some(w=>w.title==='开发'))
  assert.ok(preview.impact?.some(w=>w.title==='复核'))
  const outcome=service.handle({op:'remove',requestId:randomUUID(),...action,reviewId:preview.reviewId})
  assert.equal(outcome.error,undefined)
}

test('待核实时撤任，迟到的完成回执只释放原占用，不能让复核启动',t=>{
  const context=fixture(t),{service,send,work}=context
  const first=row(send({kind:'dispatch'}),'开发')
  send({kind:'sample',signal:'unknown',...ref(first)})
  assert.deepEqual(work('开发'),{state:'unknown',queueHold:1})
  removeDeveloper(context)
  // 组织撤权后依然保留在途名额，避免把未知结果当成已停止。
  const after=send({kind:'list'})
  assert.equal(after.occupied,2)
  assert.deepEqual(work('开发'),{state:'unknown',queueHold:0})
  const done=send({kind:'sample',signal:'done',...ref(row(after,'开发'))})
  assert.equal(done.occupied,1)
  // 迟到回执不能将已失权的工作写为可交付，也不能允许依赖项手动恢复后实际启动。
  assert.equal(work('开发').state,'paused')
  assert.equal(row(done,'说明').status,'执行中')
  const child=row(done,'复核')
  assert.equal(child.status,'已暂停')
  assert.ok(!child.actions.includes('resume'))
  // 即便保留旧窗口或直接重交按钮内容，本机服务也必须独立拒绝。
  const denied=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'act',action:'resume',...ref(child)}})
  assert.ok(denied.error==='REVISION_CONFLICT'||denied.error==='SCOPE_DENIED')
  assert.equal(row(send({kind:'dispatch'}),'复核').attempts,0)
})

test('只撤回开发会话的第二条，第一条继续，完成时复核正常启动',t=>{
  const {send,work}=fixture(t)
  const first=row(send({kind:'dispatch'}),'开发')
  const followed=send({kind:'follow',...ref(first),body:'只核对第二项虚构样本'})
  // 同一会话可有重名输入，使用服务分配的条目编号区分这次追发和原始工作。
  const second=followed.groups[0].rows.find(r=>r.lane===first.lane&&r.itemId!==first.itemId)
  assert.ok(second)
  assert.equal(second.status,'等待前序')
  // 暂停会影响下游，撤回这条追加则不会。两种决定的确认预览必须与实际范围一致。
  assert.ok(second.impact.includes('复核'))
  assert.deepEqual(second.withdrawImpact,[])
  // 同一会话仍有有效执行，撤回未启动的追加不能把整步及其依赖都视作撤回。
  const next=send({kind:'act',action:'withdraw',...ref(second)})
  assert.equal(row(next,'开发').status,'执行中')
  assert.equal(work('开发').state,'running')
  assert.equal(row(next,'复核').status,'等待依赖')
  assert.equal(work('复核').state,'waiting')
  // 第一条回执后直接释放依赖，第二条不产生尝试或消耗额度。
  const done=send({kind:'sample',signal:'done',...ref(row(next,'开发'))})
  assert.equal(work('开发').state,'done')
  assert.equal(row(done,'复核').status,'执行中')
  assert.equal(row(done,second.title).status,'已撤回')
  assert.equal(row(done,second.title).attempts,0)
  assert.equal(done.groups[0].budget.used,3)
})

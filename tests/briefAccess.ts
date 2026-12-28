import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {visibleDeadlines} from '../desktop/briefAccess'
import {briefFacts} from '../desktop/briefFacts'
import {recordWait} from '../desktop/briefRecords'
import {combine} from '../desktop/inboxList'
import {projectArea} from '../desktop/inboxPlan'
import {projectSources} from '../desktop/inboxProjects'
import {changeLead} from '../desktop/lead'
import {registerLeadTask} from '../desktop/leadTasks'
import {appoint,createBot,initializeOrg,revokePost,scopeOf,updatePost} from '../desktop/orgRecords'
import {registerWork} from '../desktop/orgWork'
import {createBatch} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan} from '../desktop/planWork'
import {atomic,itemOf} from '../desktop/queueRecords'
import {claim,startFact} from '../desktop/queueSchedule'
import {QueueService} from '../desktop/queueService'
import {arm} from '../desktop/queueState'
import type {QueueCommand} from '../shared/queue'
import type {PlanStep} from '../shared/planRules'

const marker='未获准正文，声称等外部并阻塞上线'
type Fixture=ReturnType<typeof fixture>
type Project=ReturnType<typeof project>

/** 每例新建一份内存库，同一公共身份可任职于多个虚构项目和团队。始终不创建真实资料或启动引擎。 */
function fixture(t:TestContext) {
  const db=new DatabaseSync(':memory:'),personal=randomUUID(),team=randomUUID()
  t.after(()=>db.close())
  db.exec('CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
  const botId=atomic(db,()=>{
    initializeOrg(db,personal)
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'同名范围','team')").run(team)
    const id=createBot(db,'同一公共身份')
    appoint(db,scopeOf(db,team),{botId:id,skills:['项目跟进'],engine:'Codex'})
    return id
  })
  return {db,personal,team,botId}
}

/** 同名项目使用不同范围、任职和资源号。目录仅登记合成授权版本，引用该目录的步骤不进行领取或文件核对。 */
function project({db,botId}:Fixture) {
  const scopeId=randomUUID(),resource=randomUUID()
  return atomic(db,()=>{
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'同名范围','project')").run(scopeId)
    const scope=scopeOf(db,scopeId)
    const lead=appoint(db,scope,{botId,skills:['项目跟进'],engine:'Codex'},true)
    const member=appoint(db,scope,{botName:'虚构成员',skills:['项目跟进'],engine:'Codex'})
    // 仅成员有这份资料授权，负责人需要另外获批。测试标记不进入简报的事实和有效性凭证。
    db.prepare('INSERT INTO org_resources(id,scope,alias,catalog) VALUES(?,?,?,?)')
      .run(resource,scopeId,marker,JSON.stringify({version:'仅作授权核对',candidate:{path:'仅作演练的合成目录'}}))
    db.prepare('INSERT INTO org_grants(scope,postId,resource) VALUES(?,?,?)').run(scopeId,member,resource)
    return {db,scopeId,resource,lead,member}
  })
}

/** 通过组织配置入口明确改变现任的目录权限。原步骤由另一任职承担，不改变工作与申请本身。 */
function grant({db,scopeId,resource,lead}:Project,enabled:boolean) {
  atomic(db,()=>updatePost(db,{op:'configure',scopeId,postId:lead,revision:scopeOf(db,scopeId).revision,
    requestId:randomUUID(),skills:['项目跟进'],engine:'Codex',resources:enabled?[resource]:[]}))
}

/** 一个已确认任务的两项独立申请，第二项依赖受限目录。保留相同任务号以复测不同项目撞名。 */
function approvals({db,scopeId,member,resource}:Project,taskId:string=randomUUID()) {
  const planId=randomUUID(),steps=[randomUUID(),randomUUID()]
  atomic(db,()=>{
    steps.forEach((id,index)=>registerWork(db,scopeId,{id,title:marker,planId,postId:member,
      approvalId:'相同模拟申请'+index,resourceIds:index?[resource]:[]}))
    registerLeadTask(db,scopeId,{taskId,planId,version:1,title:marker,deliveryId:member,proposerId:null})
  })
  return {taskId,steps}
}

test('仅查指定项目，空项目、现任空缺、用户失权分开处理，同一 Bot 重任后旧查看凭证失效',t=>{
  const ctx=fixture(t),{db,personal,team}=ctx,{scopeId,lead,member}=project(ctx)
  for (const id of [personal,team,'',randomUUID()]) assert.throws(()=>briefFacts(db,id),/SCOPE_DENIED/)
  const first=briefFacts(db,scopeId)
  assert.equal(first.state,'full')
  assert.equal(first.facts.length,0)
  // 即使绕回同一个公共身份，任期也不同。只复核现任，不读取以前任期的聊天或记忆。
  atomic(db,()=>changeLead(db,scopeId,{postId:member,leadRevision:1}))
  atomic(db,()=>changeLead(db,scopeId,{postId:lead,leadRevision:2}))
  const again=briefFacts(db,scopeId)
  assert.equal(again.leadRevision,3)
  assert.notEqual(first.permission,again.permission)
  assert.notEqual(first.stamp,again.stamp)
  // 仍能看该项目但缺负责人时没有可信计数，更不能由其他项目负责人代答。
  atomic(db,()=>revokePost(db,scopeOf(db,scopeId),lead))
  const vacant=briefFacts(db,scopeId)
  assert.equal(vacant.state,'unknown')
  assert.equal(vacant.leadRevision,4)
  assert.equal(vacant.facts.length,0)
  assert.throws(()=>visibleDeadlines(db,scopeId),/SCOPE_DENIED/)
})

test('期限只枚举当前已确认且有在办步骤的整项，项目内没有独立待办的任务也参与',t=>{
  const ctx=fixture(t),p=project(ctx),{db,scopeId,member}=p
  const {taskId}=approvals(p)
  const other=project(ctx)
  approvals(other,taskId)
  grant(other,true)
  // 现任只可见一个步骤时，不得把该任务或另一项目的同号任务拿来比较期限。
  assert.deepEqual(visibleDeadlines(db,scopeId),{partial:true,tasks:[]})
  grant(p,true)
  assert.deepEqual(visibleDeadlines(db,scopeId),{partial:false,tasks:[{taskId,version:1}]})
  const step=randomUUID()
  atomic(db,()=>{
    // 新方案换成无目录、无独立申请的在办工作。旧版即便仍有在办记录也不能重新出现在结果里。
    const planId=randomUUID()
    registerWork(db,scopeId,{id:step,planId,postId:member,title:marker,state:'running'})
    registerLeadTask(db,scopeId,{taskId,planId,deliveryId:member,version:2,proposerId:null,title:marker})
  })
  grant(p,false)
  assert.deepEqual(briefFacts(db,scopeId).facts,[])
  assert.deepEqual(visibleDeadlines(db,scopeId),{partial:false,tasks:[{taskId,version:2}]})
  // 此处只改变本轮合成任务的状态，不补造业务完成回执。旧版有权限缺口也不能把当前空列表标为部分。
  db.prepare("UPDATE org_work SET state='done' WHERE scope=? AND id=?").run(scopeId,step)
  assert.deepEqual(visibleDeadlines(db,scopeId),{partial:false,tasks:[]})
})

test('单步按目录隔离，整项字段只在全任务可见时开放，权限缩减不借另一项目的同名授权',t=>{
  const ctx=fixture(t),a=project(ctx),b=project(ctx),{db}=ctx
  const {taskId}=approvals(a)
  approvals(b,taskId)
  grant(b,true)
  const hidden=briefFacts(db,a.scopeId)
  assert.equal(hidden.state,'partial')
  assert.deepEqual(hidden.facts.map(f=>[f.kind,f.waiter,f.taskVisible]),[['approval','user',false]])
  // 引用必须能在同一项目精确定位。另一项目即使原申请号、任务号都相同，也不能匹配。
  const refs=combine(projectSources(db,a.scopeId)).map(({item:{key,stamp}})=>({key,stamp}))
  assert.deepEqual(hidden.facts[0].ref,refs[0])
  const other=briefFacts(db,b.scopeId)
  assert.equal(other.state,'full')
  assert.ok(other.facts.every(row=>row.taskVisible&&!refs.some(ref=>ref.key===row.ref.key)))
  // 同一真实决定只算一次。缩减授权后仅保留无目录的独立项，完整任务的标记也必须失效。
  grant(a,true)
  const visible=briefFacts(db,a.scopeId)
  assert.deepEqual(visible.facts.map(f=>f.ref),refs)
  assert.ok(visible.facts.every(f=>f.taskVisible))
  grant(a,false)
  const restored=briefFacts(db,a.scopeId)
  assert.deepEqual(restored.facts,hidden.facts)
  assert.notEqual(restored.stamp,visible.stamp)
  assert.deepEqual(briefFacts(db,b.scopeId),other)
  assert.doesNotMatch(JSON.stringify(visible),/未获准正文|相同模拟申请|同一公共身份|同名范围|仅作授权核对/)
})

test('只读快照不加载未选项目的异常档案，不能核实所选项目时不沿用旧数字',t=>{
  const ctx=fixture(t),a=project(ctx),b=project(ctx),{db}=ctx
  approvals(a)
  grant(b,true)
  const first=briefFacts(db,a.scopeId)
  // 另一范围的损坏记录不应引起本项目失败；该范围自身无法核实也不能回报零项。
  db.prepare("UPDATE org_resources SET catalog='无法读取' WHERE scope=?").run(b.scopeId)
  db.exec('PRAGMA query_only=ON; BEGIN')
  assert.deepEqual(briefFacts(db,a.scopeId),first)
  assert.equal(briefFacts(db,b.scopeId).state,'unknown')
  assert.equal(db.isTransaction,true)
  db.exec('ROLLBACK')
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,0)
})

test('未发草稿与项目草案分开，换任后未参与原稿的现任不能获得待派发引用',t=>{
  const ctx=fixture(t),{db,scopeId,lead,member}=project(ctx)
  db.prepare('UPDATE org_posts SET draft=? WHERE scope=?').run(marker,scopeId)
  db.prepare('UPDATE org_lead_terms SET draft=? WHERE scope=?').run(marker,scopeId)
  assert.equal(briefFacts(db,scopeId).facts.length,0)
  // 正式拆分后，原负责人参与该草案；没有独立任务号，不能据此设置任务影响。
  atomic(db,()=>createBatch(db,randomUUID(),{kind:'batch',message:marker.replace('，',''),items:[{index:0,scopeId}]}))
  const first=briefFacts(db,scopeId)
  assert.deepEqual(first.facts.map(f=>[f.kind,f.waiter,f.taskVisible,f.since]),[['dispatch','user',false,undefined]])
  assert.doesNotMatch(JSON.stringify(first),/未获准正文|阻塞上线/)
  // 普通项目草案留在用户总览。换任不能把该草案视作继任者已经参与的工作。
  atomic(db,()=>changeLead(db,scopeId,{postId:member,leadRevision:1}))
  assert.equal(projectSources(db,scopeId).length,1)
  const next=briefFacts(db,scopeId)
  assert.deepEqual([next.state,next.facts.length],['partial',0])
  atomic(db,()=>changeLead(db,scopeId,{postId:lead,leadRevision:2}))
  assert.deepEqual(briefFacts(db,scopeId).facts,first.facts)
})

/** 发布本机双步方案，第二步依赖第一步，可单独引用虚构目录用于核权。全程不触发实际调用。 */
function scheduled({db,scopeId,member,resource}:Project,restricted=false) {
  const taskId=randomUUID()
  const steps:PlanStep[]=['A','B'].map((key,i)=>({key,title:marker,input:marker,postId:member,skill:'项目跟进',
    override:'',dependsOn:i?['A']:[],resourceIds:i&&restricted?[resource]:[],requiresDelivery:false,independent:false}))
  const review=reviewPlan(projectArea(db,scopeId).context,{goal:marker,acceptance:marker,basis:'',feedback:'',
    proposer:{role:'user',postId:'',leadRevision:0},deliveryId:member,deliverySkill:'项目跟进',steps})
  atomic(db,()=>publishPlan(db,scopeId,{taskId,draftId:randomUUID(),baseVersion:0,requestId:randomUUID(),review}))
  // 只向本轮原项目请求队列，派发与启动分开，为预留尚未核实留出观察点。
  const service=new QueueService(db)
  /** 样本只取本方案的首个回合，核对号随实际状态更新，旧回执不能复用。 */
  function queue(command:QueueCommand) {
    return service.handle({requestId:randomUUID(),command},scopeId).view.groups[0].rows[0]
  }
  queue({kind:'capacity',capacity:1,expected:0})
  const {itemId}=queue({kind:'budget',scopeId,taskId,version:1,amount:1,revision:0})
  return {queue,itemId}
}

test('调度决定按整项核权，首步可见不能替代受限后续步骤授权',t=>{
  const p=project(fixture(t)),{db,scopeId}=p
  scheduled(p,true)
  const first=briefFacts(db,scopeId)
  assert.deepEqual([first.state,first.facts],['partial',[]])
  // 只调整项目联系人的许可，原执行者和目录没有变化，不需要也不能启动实际调度。
  grant(p,true)
  const visible=briefFacts(db,scopeId)
  assert.deepEqual(visible.facts.map(f=>[f.taskVisible,f.blocker]),[[true,'dispatch'],[true,'dependency']])
  grant(p,false)
  assert.deepEqual(briefFacts(db,scopeId).facts,[])
})

test('原回合确证启动才标 AI 执行中，普通依赖和未知回合不从标题推算外部等待',t=>{
  const p=project(fixture(t)),{db,scopeId}=p,{queue,itemId}=scheduled(p)
  const initial=briefFacts(db,scopeId)
  assert.deepEqual(initial.facts.map(f=>[f.waiter,f.blocker]),[['user','dispatch'],['unknown','dependency']])
  assert.ok(initial.facts.every(f=>!f.since))
  // 仅保留名额时还没有执行证据。现任不必是执行者，仍可核对获准的项目状态。
  atomic(db,()=>arm(db,itemOf(db,itemId,scopeId)))
  const ticket=claim(db,itemOf(db,itemId,scopeId))
  assert.ok(ticket)
  assert.ok(briefFacts(db,scopeId).facts.every(f=>f.waiter==='unknown'))
  startFact(db,ticket,'started')
  const active=briefFacts(db,scopeId)
  assert.deepEqual(active.facts.map(f=>f.waiter),['ai','unknown'])
  assert.notEqual(active.stamp,initial.stamp)
  // 失联不会变为已停止或已失败。失败后只计算本轮失败等待，不借较早的排队时间。
  const running=queue({kind:'list',scopeId})
  const unknown=queue({kind:'sample',scopeId,itemId,token:running.token,signal:'unknown'})
  assert.equal(briefFacts(db,scopeId).facts[0].waiter,'unknown')
  queue({kind:'sample',scopeId,itemId,token:unknown.token,signal:'failed'})
  const [failed]=briefFacts(db,scopeId).facts
  assert.deepEqual([failed.waiter,failed.blocker,failed.since],['user','failure',itemOf(db,itemId,scopeId).at])
})

/** 按真实原任务和一个明确步骤绑定等待段。等外部和待验收不伪造审批，也不使用排队模拟完成作为证据。 */
function wait(p:Project,kind:'external'|'approval'|'accept',since:string) {
  const {db,scopeId,member}=p,stepId=randomUUID(),taskId=randomUUID(),planId=randomUUID()
  atomic(db,()=>{
    registerWork(db,scopeId,{id:stepId,planId,postId:member,title:marker,approvalId:kind==='approval'?randomUUID():undefined})
    registerLeadTask(db,scopeId,{taskId,planId,deliveryId:member,version:1,proposerId:null,title:marker})
    recordWait(db,{scopeId,taskId,version:1,stepId,kind,since})
  })
  return {scopeId,stepId,taskId,version:1,kind}
}

test('审批、外部依赖和验收只取登记的起点，离开等待即失效，重新进入从本轮起算',t=>{
  const p=project(fixture(t)),{scopeId,db}=p
  const old='2025-02-03T09:00:00+08:00',now='2025-02-04T05:00:00Z'
  const approval=wait(p,'approval',old)
  const external=wait(p,'external',old)
  const acceptance=wait(p,'accept',now)
  // 用户待办不能计入外部协作。一个登记过的申请依然只有一个原引用。
  const first=briefFacts(db,scopeId)
  assert.equal(first.facts.length,3)
  const byId=new Map(first.facts.map(f=>[f.taskId,[f.group,f.waiter,f.blocker,f.since]]))
  assert.deepEqual(byId.get(approval.taskId),['pending','user','approval',old])
  assert.deepEqual(byId.get(acceptance.taskId),['pending','user','accept',now])
  assert.deepEqual(byId.get(external.taskId),['running','external','external',old])
  // 退出并恢复同一工作状态不能复活旧的连续等待记录。原项必须由新证据再次建立。
  const change=db.prepare('UPDATE org_work SET state=? WHERE scope=? AND id=?')
  change.run('paused',scopeId,external.stepId)
  change.run('waiting',scopeId,external.stepId)
  assert.equal(briefFacts(db,scopeId).facts.length,2)
  atomic(db,()=>recordWait(db,{...external,since:now}))
  const latest=briefFacts(db,scopeId).facts.find(f=>f.taskId===external.taskId)!
  assert.equal(latest.since,now)
  assert.notEqual(latest.ref.stamp,first.facts.find(f=>f.taskId===external.taskId)!.ref.stamp)
})

test('独立外部等待不开放同任务的受限步骤或整体验收，未选时长时不按等待起点暗排',t=>{
  const p=project(fixture(t)),{db,scopeId,member,resource}=p
  const planId=randomUUID(),taskId=randomUUID(),steps=[randomUUID(),randomUUID(),randomUUID()]
  atomic(db,()=>{
    // 首步有独立等待，第二步交付整项，最后一步引用受限目录。每一项都以独立工作号登记。
    steps.forEach((id,index)=>registerWork(db,scopeId,{id,planId,postId:member,title:marker,
      resourceIds:index===2?[resource]:[]}))
    registerLeadTask(db,scopeId,{taskId,planId,deliveryId:member,version:1,proposerId:null,title:marker})
    // 等待时间故意不同，避免误将总览按时间排列的顺序带入未选时长的简报。
    steps.forEach((stepId,index)=>recordWait(db,{scopeId,taskId,version:1,stepId,
      kind:index===1?'accept':'external',since:'2025-02-0'+(index+1)+'T05:00:00Z'}))
  })
  const partial=briefFacts(db,scopeId)
  assert.equal(partial.state,'partial')
  assert.deepEqual(partial.facts.map(f=>[f.blocker,f.taskVisible]),[['external',false]])
  grant(p,true)
  const full=briefFacts(db,scopeId)
  assert.deepEqual(full.facts.map(f=>f.blocker),['external','accept','external'])
  assert.deepEqual(full.facts.map(f=>f.since?.slice(8,10)),['01','02','03'])
})

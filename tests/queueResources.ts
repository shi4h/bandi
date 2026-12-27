import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {initializeOrg,scopeOf} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import type {PlanCommand,PlanEdit,PlanModel} from '../shared/plan'
import type {QueueCommand,QueueRow} from '../shared/queue'

const config={skills:['项目跟进'],engine:'Codex'}

/** 空内存库与临时父目录每例独占。两个相同的子目录名用于区分真实物理冲突和显示名称相同。 */
function fixture(t:TestContext,shared=false){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec("BEGIN;CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER);INSERT INTO bots VALUES('research','资料 Bot',1)")
  initializeOrg(db,randomUUID())
  db.exec('COMMIT')
  // 两个检出都放在本次新建的父目录下，不能从本机工作区借用现成项目。
  const root=mkdtempSync(join(tmpdir(),'bandi-queue-resources-'))
  // 授权两个虚构项目独立选择自己的父目录，只有指定共享时才复用第一份检出。
  for(const name of ['甲','乙']){
    const path=join(root,name,'前端')
    mkdirSync(path,{recursive:true})
    writeFileSync(join(path,'index.ts'),'// 虚构项目'+name)
  }
  // 同名目录本身不构成冲突。复用同一检出后也必须分配不同的授权身份。
  const a=project(db,'虚构商城',join(root,'甲'))
  const b=project(db,'虚构排班',join(root,shared?'甲':'乙'))
  assert.notEqual(a.resourceId,b.resourceId)
  const service=new OrganizationService(db,false,true)
  /** 通过隔离组织协议发送一次明确决定，核实返回的范围摘要不含输入路径。 */
  function send(command:QueueCommand,error?:string){
    const requestId=randomUUID()
    const answer=service.handle({op:'queue',requestId,command})
    assert.equal(answer.requestId,requestId)
    // 区分权限、来源和过期修订，不能把未知失败当作符合预期的业务拒绝。
    assert.equal(answer.error,error,command.kind+' 回执 '+answer.error)
    assert.ok(!JSON.stringify(answer).includes('bandi-queue-resources-'))
    if(error)assert.equal(answer.queue,undefined)
    else assert.ok(answer.queue)
    return answer.queue?.view
  }
  /** 每项单独追加调用数，再由主会话手动调度。测试不向外部执行器投递。 */
  function dispatch(capacity:number){
    send({kind:'capacity',expected:0,capacity})
    for(const {taskId} of [a,b])send({kind:'budget',taskId,revision:0,amount:3,version:1})
    return send({kind:'dispatch'})!
  }
  return {db,a,b,service,send,dispatch}
}

/** 每个项目单独走选择、预览、创建和授权，不以自报路径替代确认。项目服务随后仍可修改自己的权限。 */
function project(db:DatabaseSync,name:string,parent:string){
  const service=new OrganizationService(db,false,true)
  let scopeId=service.handle({op:'open',requestId:randomUUID()}).view!.scope.id
  /** 读取当前修订模拟用户刷新后的决定；实际写入和权限校验全由组织服务完成。 */
  function run(op:string,data:object={},paths:string[]=[]){
    const {revision}=scopeOf(db,scopeId)
    const answer=service.handle({op,requestId:randomUUID(),scopeId,revision,...data},paths)
    assert.equal(answer.error,undefined,op+' 回执 '+answer.error)
    return answer
  }
  const [candidate]=run('pick',{},[parent]).candidates!
  // 只选本次虚构子目录的候选号，保留真实预览、确认和资源号分配流程。
  const [preview]=run('preview',{ids:[candidate.id]}).preview!
  const selection=[{id:preview.id,alias:preview.name}]
  const view=run('project',{...config,name,botName:name+'负责人',selection}).view!
  scopeId=view.scope.id
  // 目录绑定与任职授权分开办理。同一目录在两个项目的资源号、任职和权限版本不能共用。
  const postId=view.posts[0].id,resourceId=view.resources[0].id
  run('configure',{...config,postId,resources:[resourceId]})
  const {taskId,record}=confirm(service,scopeId,resourceId)
  /** 撤销实际任职必须确认刚核对的影响清单，不能直接将状态改为暂停来替代测试。 */
  function revoke(){
    const target={postId}
    const {reviewId}=run('impact',{target})
    assert.ok(reviewId)
    return run('remove',{target,reviewId}).view!
  }
  return {scopeId,taskId,postId,resourceId,path:view.resources[0].path,run,revoke,record}
}

/** 只通过当前项目确认一项单步分工，工作号和排队来源由正式服务在同一事务生成。 */
function confirm(service:OrganizationService,scopeId:string,resourceId:string){
  /** 复制供窗口使用的结果，防止测试直接改到服务持有的草案。 */
  function plan(command:PlanCommand){
    const answer=service.handle({op:'plan',requestId:randomUUID(),command})
    assert.equal(answer.error,undefined)
    assert.ok(answer.plan)
    assert.equal(answer.plan.problem,undefined)
    return structuredClone(answer.plan)
  }
  /** 核对和确认各自绑定当时的窗口、草案修订和原版。 */
  function edit(m:PlanModel,edit:PlanEdit){
    const {draftId,revision,sessionId,baseVersion}=m
    return plan({kind:'edit',scopeId,draftId,revision,sessionId,baseVersion,edit})
  }
  const initial=plan({kind:'new',scopeId,entry:'project',body:'核对本次前端样本'}).model!
  const {form}=initial
  form.acceptance='仅模拟本地目录核验'
  // 必须由用户在分工中选中实际输入，只给成员目录授权不足以触发领取前的原件核对。
  form.steps[0].resourceIds=[resourceId]
  const preview=edit(initial,{kind:'review',form}).model!
  const result=edit(preview,{kind:'confirm',reviewId:preview.reviewId!})
  const taskId=result.taskId!
  assert.ok(taskId)
  /** 真实追加必须绑定本次确认得到的步骤。用户确认补充后保留开始事实，不模拟接收或提前释放名额。 */
  function record(){
    const body='再核对前端标题'
    const proposal=plan({kind:'append',scopeId,taskId,entry:'project',body,baseVersion:1}).model!
    const reply=edit(proposal,{kind:'record',body,affected:[form.steps[0].key]})
    assert.equal(reply.model?.recorded,true)
  }
  return {taskId,record}
}

/** 将服务给出的当前行原样定位到具体决定，不能靠两个项目相同的任务标题还原目标。 */
function address({itemId,token}:QueueRow){
  return {itemId,token}
}

for(const shared of [true,false]){
  test('QUEUE-01 两个项目'+(shared?'共享检出须等待原占用结束':'同名独立检出可并行'),t=>{
    const {db,a,b,dispatch,send}=fixture(t,shared)
    const view=dispatch(2)
    assert.equal(a.path===b.path,shared)
    assert.deepEqual(view.groups.map(g=>g.taskId),[a.taskId,b.taskId])
    assert.equal(view.occupied,shared?1:2)
    // 两个独立资源号指向同一检出时，阻碍是目录而非名额。结束后只能启动尚未执行的那一项。
    const [first,second]=view.groups.map(g=>g.rows[0])
    assert.equal(first.status,'执行中')
    assert.equal(second.status,shared?'等待目录':'执行中')
    assert.equal(second.attempts,shared?0:1)
    const next=send({kind:'sample',...address(first),signal:'done'})!
    assert.equal(next.occupied,1)
    assert.equal(next.groups[1].rows[0].status,'执行中')
    assert.deepEqual(next.groups.map(g=>g.budget.used),[1,1])
    assert.equal(db.prepare('SELECT count(*) n FROM queue_attempts').get()?.n,2)
  })
}

for(const change of ['撤任','收回目录授权','目录变动']){
  test('QUEUE-01 等待名额期间'+change+'，释放名额不会以旧来源启动',t=>{
    const {a,b,db,dispatch,send}=fixture(t)
    const [first,waiting]=dispatch(1).groups.map(g=>g.rows[0])
    assert.equal(waiting.status,'等待名额')
    // 目录权限变更走配置入口，保留执行任职，区别于撤任和原件变化。
    if(change==='撤任')b.revoke()
    else if(change==='收回目录授权')b.run('configure',{...config,postId:b.postId,resources:[]})
    else writeFileSync(join(b.path,'new.ts'),'// 排队期间的虚构变更')
    // 完成回执会触发已准入项的调度，随后手动再调度一次也不能借用释放出的名额。
    const next=send({kind:'sample',...address(first),signal:'done'})!
    assert.equal(next.occupied,0)
    const blocked=send({kind:'dispatch'})!.groups.find(g=>g.taskId===b.taskId)!
    assert.equal(blocked.rows[0].status,'已暂停')
    assert.equal(blocked.rows[0].attempts,0)
    assert.equal(blocked.budget.used+blocked.budget.held,0)
    // 页面重新请求恢复也必须失败，计数对照到原始调用，不能先启动再把条目改回等待。
    send({kind:'act',...address(blocked.rows[0]),action:'resume'},change==='目录变动'?'SOURCE_CHANGED':'SCOPE_DENIED')
    assert.deepEqual(db.prepare('SELECT taskId FROM queue_calls').all().map(row=>row.taskId),[a.taskId])
  })
}

test('QUEUE-01 只有来源失效且未启动时，主会话仍按实际变动刷新工作卡',t=>{
  const {a,b,service,send}=fixture(t)
  send({kind:'capacity',expected:0,capacity:1})
  send({kind:'budget',taskId:a.taskId,revision:0,amount:1,version:1})
  // 只给甲额度，随后改动甲的虚构资料，排除其他启动或当前项目回执顺带通知父页的情况。
  writeFileSync(join(a.path,'new.ts'),'// 调度前的新内容')
  const request={op:'queue',requestId:randomUUID(),command:{kind:'dispatch'}}
  const result=service.handle(request).queue!
  assert.equal(result.view.occupied,0)
  assert.deepEqual(result.changed,[a.scopeId])
  // 乙虽在主会话中可见，仍停留在原等待状态。同号回查不能再通知一次或再次调度。
  const rows=result.view.groups.map(g=>[g.scopeId,g.rows[0].status,g.rows[0].attempts])
  assert.deepEqual(rows,[[a.scopeId,'已暂停',0],[b.scopeId,'等待额度',0]])
  assert.deepEqual(service.handle(request).queue?.changed,[])
})

test('QUEUE-01 主动暂停后改引擎再改回，恢复时旧权限版本仍不可用',t=>{
  const {b,dispatch,send}=fixture(t)
  const [first,waiting]=dispatch(1).groups.map(g=>g.rows[0])
  send({kind:'act',...address(waiting),action:'pause'})
  send({kind:'sample',...address(first),signal:'done'})
  // 新配置仍拥有相同目录，先换引擎再改回，单独核验权限版本变化也能拒绝旧授权。
  for(const engine of ['Antigravity','Codex']){
    b.run('configure',{...config,postId:b.postId,engine,resources:[b.resourceId]})
    const original=send({kind:'list'})!.groups[1].rows[0]
    // 回到相同引擎标签也不恢复原权限修订，不能悄悄把旧输入改投到当前配置。
    assert.equal(original.engine,'Codex')
    send({kind:'act',...address(original),action:'resume'},'SCOPE_DENIED')
    const view=send({kind:'dispatch'})!
    assert.equal(view.occupied,0)
    assert.equal(view.groups[1].rows[0].attempts,0)
    assert.equal(view.groups[1].rows[0].status,'已暂停')
  }
})

test('QUEUE-01 运行时撤任保留占用，核实原回合后只放行其他项目',t=>{
  const {a,b,db,dispatch,send}=fixture(t,true)
  const first=dispatch(2).groups[0].rows[0]
  const original=db.prepare('SELECT id FROM queue_attempts WHERE itemId=?').get(first.itemId)!
  assert.equal(a.revoke().work[0].status,'待核实')
  // 甲仍有不明的执行结果。重读不得使共用物理目录的乙提前占用。
  const held=send({kind:'list'})!
  const current=held.groups[0].rows[0]
  assert.equal(held.occupied,1)
  assert.equal(current.status,'待核实')
  assert.equal(current.canFollow,false)
  assert.equal(held.groups[1].rows[0].status,'等待目录')
  // 旧控件不得发新回合或确认已停。仅本次复查的目标能传回绑定原尝试的模拟结束事实。
  send({kind:'follow',...address(first),body:'撤任后不再发送'},'SCOPE_DENIED')
  send({kind:'sample',...address(first),signal:'stopped'},'REVISION_CONFLICT')
  const result=send({kind:'sample',...address(current),signal:'stopped'})!
  assert.equal(db.prepare('SELECT state FROM queue_calls WHERE attemptId=?').get(original.id)?.state,'ended')
  assert.equal(db.prepare('SELECT state FROM queue_attempts WHERE id=?').get(original.id)?.state,'stopped')
  // 甲已结束但未获新许可。原目录现在由乙占用，重复旧回执不能再次释放占用。
  assert.equal(result.occupied,1)
  assert.equal(result.groups[1].taskId,b.taskId)
  assert.equal(result.groups[1].rows[0].status,'执行中')
  assert.deepEqual(result.groups.map(g=>g.budget.used),[1,1])
  // 甲已无权继续，核停回执只改变原工作，旧按钮既不能重复结算也不能再发起尝试。
  assert.equal(a.run('sync').view!.work[0].status,'已暂停')
  send({kind:'sample',...address(current),signal:'stopped'},'REVISION_CONFLICT')
  send({kind:'act',...address(result.groups[0].rows[0]),action:'retry'},'SCOPE_DENIED')
  assert.equal(send({kind:'list'})!.occupied,1)
  assert.equal(db.prepare('SELECT count(*) n FROM queue_attempts').get()?.n,2)
})

test('QUEUE-01 同号撤回可核实旧事实，原任职撤销后不能再取回未发正文',t=>{
  const {a,db,dispatch,send,service}=fixture(t)
  const [first]=dispatch(1).groups[0].rows
  const body='本次独立撤回标记 '+randomUUID()
  const next=send({kind:'follow',...address(first),body})!.groups[0].rows[1]
  assert.equal(next.status,'等待前序')
  // 首次撤回及授权仍有效时的同号查询只能恢复原会话文字，回查不生成第二条撤回事件。
  const request={op:'queue',requestId:randomUUID(),command:{kind:'act',...address(next),action:'withdraw'}}
  const initial=service.handle(request).queue!
  assert.deepEqual(initial.restored,{lane:first.lane,body,question:false})
  assert.deepEqual(service.handle(request).queue?.restored,initial.restored)
  a.revoke()
  // 原任务、历史摘要仍可见，旧授权失效后只提示无法恢复正文，不能让另一项目接手草稿。
  const replay=service.handle(request)
  assert.equal(replay.requestId,request.requestId)
  assert.equal(replay.queue?.restoreBlocked,true)
  assert.equal(replay.queue?.restored,undefined)
  // 即使正文不再返回，历史决定仍须可查且只能有一条撤回事件。
  assert.ok(!JSON.stringify(replay).includes(body))
  assert.equal(replay.queue?.view.groups[0].rows[1].status,'已撤回')
  assert.equal(db.prepare("SELECT count(*) n FROM queue_events WHERE itemId=? AND label='已撤回'").get(next.itemId)?.n,1)
})

for(const change of ['撤任','收回目录授权','原件更新']){
  test('QUEUE-01 补充已记录后'+change+'，原回合可核停但无权接收新要求',t=>{
    // 原件更新使用独立检出，不把乙也改为失效来源。其他两种撤权共享物理目录，乙仍有自己的授权。
    const {db,a,b,dispatch,send}=fixture(t,change!=='原件更新')
    dispatch(1)
    a.record()
    if(change==='撤任')a.revoke()
    else if(change==='收回目录授权')a.run('configure',{...config,postId:a.postId,resources:[]})
    else writeFileSync(join(a.path,'after.ts'),'// 等待接收期间的变动')
    // 本次补充只冻结甲。甲的启动与停止都须凭原尝试核实，不能因为来源失效就提前发起乙。
    const waiting=send({kind:'list'})!
    const current=waiting.groups[0].rows[0]
    assert.equal(current.status,'待核实')
    assert.equal(waiting.occupied,1)
    assert.equal(waiting.groups[1].rows[0].attempts,0)
    // 之前核停逻辑复用了接收所需的在任条件，撤任后队列已停止但工作卡仍待核实。分别检查两处。
    const stopped=send({kind:'sample',...address(current),signal:'stopped'})!
    const original=stopped.groups[0].rows[0]
    assert.equal(original.status,'已停止')
    assert.equal(a.run('sync').view!.work[0].status,'已暂停')
    assert.equal(db.prepare('SELECT state FROM queue_calls WHERE scope=?').get(a.scopeId)?.state,'ended')
    // 名额与共享目录移交乙，甲不获新的执行权。接收决定还需单独复查撤权及原来源。
    assert.equal(stopped.occupied,1)
    assert.equal(stopped.groups[1].taskId,b.taskId)
    assert.equal(stopped.groups[1].rows[0].status,'执行中')
    // 任职与目录授权在读数据库时就能拦截。原件改动须在明确接收前、写事务之外再次扫描发现。
    if(change!=='原件更新')assert.equal(original.signals.includes('received'),false)
    send({kind:'sample',...address(original),signal:'received'},change==='原件更新'?'SOURCE_CHANGED':'SCOPE_DENIED')
    // 旧成员不能用未更新的页面制造接收、纳入或验证证据，重新调度也不能再启动甲。
    const invalid=db.prepare(`SELECT count(*) n FROM plan_events WHERE scope=? AND taskId=?
      AND kind IN ('received','included','verified')`).get(a.scopeId,a.taskId)
    assert.equal(invalid?.n,0)
    assert.equal(send({kind:'dispatch'})!.groups[0].rows[0].attempts,1)
  })
}

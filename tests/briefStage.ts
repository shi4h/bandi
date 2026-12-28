import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {InboxService} from '../desktop/inboxService'
import {initializeOrg,scopeOf} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import {items} from '../desktop/queueRecords'
import {Records} from '../desktop/records'
import type {BriefCard} from '../shared/brief'
import type {BriefCommand} from '../shared/briefCommand'
import type {OrgAnswer} from '../shared/org'
import type {PlanCommand,PlanEdit,PlanModel} from '../shared/plan'
import type {QueueCommand,QueueRow,QueueView} from '../shared/queue'

const config={skills:['项目跟进'],engine:'Codex'}
type Trial=ReturnType<typeof fixture>
type Project=ReturnType<typeof project>

/** 每次独占全新试验库。仅组织服务启用本机模拟队列，不构建真实引擎或读取已有应用目录。 */
function fixture(t:TestContext) {
  const parent=realpathSync(tmpdir()),root=mkdtempSync(join(parent,'bandi-brief-stage-'))
  const records=new Records(root,{initialize:initializeOrg})
  const {db}=records
  // 同名资料使用独立目录和内容。先关闭库，再按精确清单核对本轮路径，不递归删除未知残留。
  const files:string[]=[],folders:string[]=[]
  t.after(()=>{
    db.close()
    assert.equal(dirname(root),parent)
    assert.equal(realpathSync(root),root)
    for (const path of [...files,join(root,'bandi-p2.sqlite')]) {
      assert.equal(realpathSync(path),path)
      unlinkSync(path)
    }
    for (const path of [...folders,root]) {
      assert.equal(realpathSync(path),path)
      rmdirSync(path)
    }
  })
  for (const label of ['甲','乙']) {
    const base=join(root,label),folder=join(base,'资料'),file=join(folder,'package.json')
    mkdirSync(folder,{recursive:true})
    writeFileSync(file,JSON.stringify({name:'虚构'+label+'资料'}),{flag:'wx'})
    files.push(file)
    folders.push(folder,base)
  }
  return {db,root,hub:new OrganizationService(db,false,true,new InboxService(records))}
}

/** 仅按已知原入口提交业务命令。错误必须与预期一致，拒绝时不能附上旧详情、定位或新入口。 */
function request(service:OrganizationService,action:object,paths:string[]=[],error?:string):OrgAnswer {
  const requestId=randomUUID()
  const answer=service.handle({...action,requestId},paths)
  assert.equal(answer.error,error)
  assert.equal(answer.requestId,requestId)
  if (error) assert.deepEqual(answer,{requestId,error})
  return answer
}

/** 通过项目草案、核对及确认建立任务。甲由首任提议，独立交付人执行，第二步依赖首步。 */
function confirm(service:OrganizationService,scopeId:string,roles:{lead:string,owner:string,resource:string},label:string) {
  /** 原服务可返回业务问题。只复制实际回执编辑，避免直接修改服务内保存的核对内容。 */
  function plan(command:PlanCommand) {
    const {plan}=request(service,{op:'plan',command})
    assert.ok(plan)
    assert.equal(plan.problem,undefined)
    return structuredClone(plan)
  }
  /** 核对和确认分别使用当前草案的修订与会话，禁止借上一份核对号确认另一份任务。 */
  function edit(model:PlanModel,edit:PlanEdit) {
    const {draftId,revision,sessionId,baseVersion}=model
    return plan({kind:'edit',scopeId,draftId,revision,sessionId,baseVersion,edit})
  }
  const model=plan({kind:'new',scopeId,entry:'project',body:'核对本项目资料'}).model!
  const {form}=model
  form.proposer={role:'lead',postId:roles.lead,leadRevision:1}
  form.acceptance='仅在模拟队列中核对资料来源'
  form.deliveryId=roles.owner
  // 同名来源绑定各自独立目录号。甲的后序通过真正依赖边关联，不能用追发消息替代。
  const first={...form.steps[0],key:'review',title:'核对资料',postId:roles.owner,resourceIds:[roles.resource],
    input:'核对虚构'+label+'样本'}
  form.steps=[first]
  if (label==='甲') form.steps.push({...first,key:'report',title:'整理清单',input:'根据前序整理清单',dependsOn:[first.key]})
  const preview=edit(model,{kind:'review',form}).model!
  const reply=edit(preview,{kind:'confirm',reviewId:preview.reviewId!})
  assert.equal(reply.version,1)
  assert.ok(reply.taskId)
  return reply.taskId
}

/** 每项目独立选择本轮虚构父目录。负责人、交付人与备任分别获得明确授权，不能凭项目管理身份读取资料。 */
function project({db,root}:Trial,label:'甲'|'乙') {
  const service=new OrganizationService(db,false,true)
  let scopeId=request(service,{op:'open'}).view!.scope.id
  /** 每次取当前范围修订，实际任职、核对号及目录资格仍由服务校验。 */
  function run(op:string,data:object={},paths:string[]=[]) {
    return request(service,{op,scopeId,revision:scopeOf(db,scopeId).revision,...data},paths)
  }
  const base=join(root,label)
  const [choice]=run('pick',{},[base]).candidates!
  const [entry]=run('preview',{ids:[choice.id]}).preview!
  assert.equal(entry.name,'资料')
  const selection=[{id:entry.id,alias:entry.name}]
  const view=run('project',{...config,selection,name:'项目'+label,botName:label+'首任'}).view!
  scopeId=view.scope.id
  // 甲另聘交付人与下一任负责人。乙保留首任兼交付，验证换任不会波及他项。
  const lead=view.posts[0].id,resource=view.resources[0].id
  const owner=label==='甲'?run('appoint',{...config,botName:'甲交付'}).view!.posts.find(p=>p.name==='甲交付')!.id:lead
  const next=label==='甲'?run('appoint',{...config,botName:'甲继任'}).view!.posts.find(p=>p.name==='甲继任')!.id:lead
  for (const postId of new Set([lead,owner,next])) run('configure',{...config,postId,resources:[resource]})
  // 核对实际输入预览。两份同名资料的低风险来源相同，资源号和目录身份必须各自对应。
  const input=run('input',{postId:owner}).input!
  assert.deepEqual(input.sources.map(s=>[s.name,s.id,s.modules[0].sources]),[['资料',resource,['package.json']]])
  const taskId=confirm(service,scopeId,{lead,owner,resource},label)
  return {scopeId,taskId,lead,owner,next,resource,run,path:join(base,'资料')}
}

/** 在主窗分别配置任务次数。仅用户请求调度后才核对实际启动，所有开始和结束回执都来自隔离模拟端。 */
function queue(ctx:Trial,command:QueueCommand) {
  const {queue}=request(ctx.hub,{op:'queue',command})
  assert.ok(queue)
  return queue.view
}

/** 用真实范围与任务号定位队列，不能按同名步骤或行号把两份资料的动作混在一起。 */
function group(view:QueueView,p:Project) {
  const group=view.groups.find(g=>g.scopeId===p.scopeId&&g.taskId===p.taskId)
  assert.ok(group)
  return group
}

/** 只提交当前行刚取得的动作凭据。尤其须等待追发完成后才能核对停止的最新影响清单。 */
function address({itemId,token}:QueueRow) {
  return {itemId,token}
}

/** 从授权目录到已受理输入逐一检查，只读本轮记录；相同目录显示名并不代表共用目录或同一会话。 */
function parallel(ctx:Trial,a:Project,b:Project) {
  assert.notEqual(a.resource,b.resource)
  queue(ctx,{kind:'capacity',expected:0,capacity:2})
  for (const {taskId} of [a,b]) queue(ctx,{kind:'budget',taskId,version:1,amount:3,revision:0})
  const started=queue(ctx,{kind:'dispatch'})
  assert.equal(started.occupied,2)
  const [front,child]=group(started,a).rows
  assert.deepEqual([front.status,child.status,group(started,b).rows[0].status],['执行中','等待依赖','执行中'])
  // 甲第二条明确加入同会话，不能因乙同时使用同名资料而投到乙或前序依赖步骤。
  const active=queue(ctx,{kind:'follow',...address(front),body:'继续核对本次资料'})
  const rows=group(active,a).rows
  const current=rows.find(row=>row.itemId===front.itemId)!
  const follow=rows.find(row=>row.lane===front.lane&&row.itemId!==front.itemId)!
  assert.equal(follow.status,'等待前序')
  assert.equal(current.impact.length,2)
  // 比对实际队列来源，路径仅限服务侧核验，摘要不输出路径、输入正文或内部标识。
  for (const p of [a,b]) {
    const admitted=items(ctx.db,p.scopeId)
    assert.equal(admitted.length,p===a?3:1)
    assert.ok(admitted.every(row=>row.taskId===p.taskId&&row.source.postId===p.owner&&
      row.source.paths.length===1&&row.source.paths[0]===p.path))
  }
  return {current,child,follow,other:group(active,b).rows[0]}
}

/** 前序停止分为请求与核实两次。只释放甲的真实占用，甲同会话下一条和独立下游均不得启动。 */
function stop(ctx:Trial,a:Project,b:Project) {
  const {current,follow,child,other}=parallel(ctx,a,b)
  const pending=queue(ctx,{kind:'act',action:'stop',...address(current)})
  const stopping=group(pending,a).rows.find(r=>r.itemId===current.itemId)!
  assert.deepEqual([pending.occupied,stopping.status],[2,'停止中'])
  const stopped=queue(ctx,{kind:'sample',signal:'stopped',...address(stopping)})
  assert.equal(stopped.occupied,1)
  // 每个受影响项保留原行号和未启动事实，用户未恢复前不能因为有空余名额自动继续。
  const first=group(stopped,a)
  for (const row of [follow,child]) {
    const paused=first.rows.find(r=>r.itemId===row.itemId)!
    assert.deepEqual([paused.status,paused.attempts],['已暂停',0])
    assert.match(paused.reason,/前序/)
  }
  assert.deepEqual(group(stopped,b).rows,[other])
  assert.deepEqual([first.budget.used,group(stopped,b).budget.used],[1,1])
  return {current,other}
}

/** 总览须能从真实原项定位停止与继续，不为暂不可恢复的下游再造多个待决定项。 */
function inbox(ctx:Trial,a:Project,b:Project) {
  const {current,other}=stop(ctx,a,b)
  const {inbox}=request(ctx.hub,{op:'inbox',command:{kind:'list'}})
  const view=inbox!.view!
  const halted=view.items.find(row=>row.scopeId===a.scopeId&&row.anchor?.id===current.itemId)!
  const running=view.items.find(row=>row.scopeId===b.scopeId&&row.anchor?.id===other.itemId)!
  assert.deepEqual([view.pending,halted.kind,running.kind],[1,'failure','running'])
  assert.match(halted.reason,/已停止/)
  assert.match(running.reason,/模拟执行中/)
  // 先从原总览回到甲，核对同会话后续和依赖的实际暂停原因，乙的队列不进入甲现场。
  const origin={key:halted.key,stamp:halted.stamp}
  const back=request(ctx.hub,{op:'visit',targetId:a.scopeId,origin})
  assert.equal(back.queue?.view.groups.length,1)
  assert.equal(group(back.queue!.view,a).rows.filter(row=>row.status==='已暂停'&&/前序/.test(row.reason)).length,2)
  return {halted,running}
}

/** 只走主窗简报协议，按本次选择逐项目读取，不用组织全量摘要代替受控定位。 */
function brief({hub}:Trial,command:BriefCommand) {
  const {brief}=request(hub,{op:'brief',command})
  assert.ok(brief)
  return brief
}

/** 返回可用于本次查看的原始凭据；取不到代表项时不能改用其他任务充当入口。 */
function jump(card:BriefCard) {
  const {scopeId,viewId,stamp,item}=card
  assert.ok(item)
  return {proof:{scopeId,viewId,stamp},ref:item.ref}
}

/** 甲乙共享统计时刻，申请和核实仍独立。甲的停止属于用户待处理，乙的进行中不能增加待决定数。 */
function compare(ctx:Trial,a:Project,b:Project) {
  const {viewId}=brief(ctx,{kind:'begin',scopes:[a.scopeId,b.scopeId],fields:['todo','risk','wait']})
  assert.ok(viewId)
  const first=brief(ctx,{kind:'read',scopeId:a.scopeId,viewId}).card!
  const other=brief(ctx,{kind:'read',scopeId:b.scopeId,viewId}).card!
  assert.equal(first.at,other.at)
  // 用户已核实的打断只表示原回合停止，不能把它与执行器实际失败混为一种阻塞。
  assert.deepEqual([first.todo,first.item?.wait,first.item?.risk],[1,'user','stopped'])
  assert.deepEqual([other.todo,other.item?.wait,other.item?.risk],[0,'ai','running'])
  return {first:jump(first),other:jump(other)}
}

/** 按原任务重开，先核项目内编号与原版。两个项目内均为首项，相同编号不能互换实际定位。 */
function original({hub}:Trial,p:Project) {
  const {view}=request(hub,{op:'open',targetId:p.scopeId,taskId:p.taskId})
  const card=view!.cards.find(card=>card.taskId===p.taskId)!
  assert.equal(card.scopeId,p.scopeId)
  assert.equal(card.schedule?.number,1)
  assert.equal(card.version,1)
  return card
}

/** 甲换任与改派独立，现任变化不能改变已确认任务的提议、交付、执行或原版本。 */
function reopen(ctx:Trial,p:Project,changed:boolean) {
  const card=original(ctx,p)
  assert.deepEqual([card.proposer,card.lead?.name,card.delivery.name],['甲首任',changed?'甲继任':'甲首任','甲交付'])
  assert.equal(card.lead?.postId,changed?p.next:p.lead)
  assert.equal(card.delivery.postId,p.owner)
  assert.deepEqual(card.steps.map(step=>[step.executor,step.status]),[['甲交付','已暂停'],['甲交付','已暂停']])
  return card
}

/** 甲撤销查看后，乙仍能继续自己的资料任务。正常结束仅代表模拟终态，不伪造成果验收。 */
function finish(ctx:Trial,a:Project,b:Project) {
  const active=queue(ctx,{kind:'list'})
  const [row]=group(active,b).rows
  assert.equal(active.occupied,1)
  assert.equal(row.status,'执行中')
  const final=queue(ctx,{kind:'sample',...address(row),signal:'done'})
  // 乙完成未解冻甲，同会话追发和下游依赖均未启动。复查原始尝试总数，防止回跳或换任偷偷重发。
  assert.equal(final.occupied,0)
  assert.equal(group(final,b).status,'待核对成果')
  assert.deepEqual(group(final,a).rows,group(active,a).rows)
  assert.equal(ctx.db.prepare('SELECT count(*) n FROM queue_attempts').get()?.n,2)
}

/** 换任前后分别从甲乙项目打开原任务，不使用上一轮缓存判断署名是否变化。 */
function changeLead(ctx:Trial,a:Project,b:Project) {
  // 即使乙的三项职责由同一人承担，也要从原卡核实，不得根据甲的人员变化推断乙已交接。
  const second=original(ctx,b)
  assert.deepEqual([second.proposer,second.lead?.name,second.delivery.name],['乙首任','乙首任','乙首任'])
  assert.equal(second.steps[0].status,'执行中')
  // 原任务重开与真实换任核对分开，确保已派发任务在换任前后能以原号和原署名回查。
  const old=reopen(ctx,a,false)
  const change={postId:a.next,leadRevision:old.leadRevision}
  const {reviewId}=a.run('leadReview',change)
  assert.ok(reviewId)
  a.run('leadChange',{...change,reviewId})
  const current=reopen(ctx,a,true)
  assert.deepEqual(current.steps,old.steps)
  assert.equal(current.leadRevision,old.leadRevision+1)
  assert.deepEqual(original(ctx,b),second)
}

/** 新一轮只撤甲。重放刚才的原引用和进入请求验证服务拒绝，乙的有效查看不被连带注销。 */
function revoke(ctx:Trial,a:Project,b:Project) {
  const {first,other}=compare(ctx,a,b)
  const {jump:target}=brief(ctx,{kind:'locate',...first})
  assert.ok(target?.target.page==='queue'&&target.target.taskId===a.taskId)
  const visit={op:'visit',targetId:a.scopeId,origin:first.ref,proof:first.proof}
  assert.equal(request(ctx.hub,visit).view?.scope.id,a.scopeId)
  const {viewId,scopeId}=first.proof
  assert.equal(brief(ctx,{kind:'revoke',viewId,scopeId}).valid,true)
  // 撤销后，读取、代表定位和刚刚成功的进入请求都不得回显甲。乙的原回合继续且只占用一次。
  request(ctx.hub,{op:'brief',command:{kind:'read',scopeId,viewId}},[],'SCOPE_DENIED')
  request(ctx.hub,{op:'brief',command:{kind:'locate',...first}},[],'SCOPE_DENIED')
  request(ctx.hub,visit,[],'SCOPE_DENIED')
  assert.equal(brief(ctx,{kind:'verify',proof:other.proof}).valid,true)
}

test('P2 阶段联合验证：同名资料独立并行、前序停止、总览定位、换任和按项目撤销本次查看',t=>{
  const ctx=fixture(t),a=project(ctx,'甲'),b=project(ctx,'乙')
  assert.notEqual(a.taskId,b.taskId)
  const {halted,running}=inbox(ctx,a,b)
  const prior=compare(ctx,a,b)
  assert.equal(prior.first.ref.key,halted.key)
  assert.equal(prior.other.ref.key,running.key)
  // 已撤下的旧任期查看不能沿用。换任产生的过期和用户明确撤销查看分别验证。
  changeLead(ctx,a,b)
  request(ctx.hub,{op:'brief',command:{kind:'locate',...prior.first}},[],'REVISION_CONFLICT')
  revoke(ctx,a,b)
  finish(ctx,a,b)
  // 停止核实后的原总览必须直接解释甲的两条暂停路径，不能只靠事后回查队列推断影响。
  assert.match(halted.reason,/同会话后续和依赖步骤已暂停/)
  t.diagnostic('甲总览'+halted.reason+'乙总览'+running.reason+'换任未改派，撤甲后旧读、定位和进入全部被拒绝。')
  t.diagnostic('甲、乙各启动一次。甲追发与下游均未启动。乙模拟结束，最终占用为零。')
})

import {test,type TestContext} from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {changeLead} from '../desktop/lead'
import {appoint,initializeOrg,revokePost,scopeOf} from '../desktop/orgRecords'
import {impactWork,listWork,registerWork} from '../desktop/orgWork'
import {OrganizationService} from '../desktop/organization'
import {openTaskContact,registerLeadTask,saveTaskDraft,taskCards} from '../desktop/leadTasks'
import {taskRecipient,type TaskDraft,type TaskTarget} from '../shared/leadTasks'

/** 每个测试仅初始化新内存库。个人样本只有一个资料身份，没有历史对话或外部连接。 */
function setup(t:TestContext) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`BEGIN; CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER); INSERT INTO bots VALUES('research','资料 Bot',1)`)
  initializeOrg(db,randomUUID())
  return db
}

/** 两个项目刻意使用相同的任务编号、公共身份和方案号，以便发现漏检范围。 */
function project(db:DatabaseSync,name='商城') {
  const scope=randomUUID()
  db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(scope,name)
  const initial=scopeOf(db,scope)
  const config={skills:['项目跟进'] as ['项目跟进'],engine:'Codex' as const}
  // 使用真实任职和换任版本，不用名称定位联系人。
  const lead=appoint(db,initial,{...config,botName:'小林'},true)
  const delivery=appoint(db,initial,{...config,botName:'研发 Bot'})
  const executor=appoint(db,initial,{...config,botId:'research'})
  return {scope,lead,delivery,executor}
}

/** 内部登记一份已确认样本和原执行者的拒绝记录。没有发送、真实审批或运行测试命令。 */
function record(db:DatabaseSync,p:ReturnType<typeof project>,version=1,taskId='工作甲') {
  const {scope,lead,delivery,executor}=p
  const planId=taskId+'-v'+version
  const id='核对-'+planId
  registerWork(db,scope,{planId,id,title:'核对结果',postId:executor,approvalId:'申请-'+planId})
  // 模拟用户先前拒绝操作的事实，另留一项依赖交付权限的实际等待记录供撤权对照。
  db.prepare("UPDATE org_work SET state='paused',reason='测试请求已拒绝' WHERE scope=? AND id=?").run(scope,id)
  registerWork(db,scope,{planId,id:'交付-'+planId,title:'独立汇总',postId:executor,requiresDeliveryPostId:delivery})
  registerLeadTask(db,scope,{taskId,title:'核对导出',planId,version,proposerId:lead,deliveryId:delivery,refusedWorkIds:[id]})
  return taskCards(db,scope).find(row=>row.taskId===taskId)!
}

/** 明确按用户选定的职责保存一份草稿，不把原联系回执中的姓名提交回服务。 */
function draft(target:TaskTarget,body:string,mode:TaskDraft['mode']='discuss'):TaskDraft {
  return {target,body,mode,revision:0}
}

test('主会话只汇总本机署名。换任后原任务、执行人、拒绝事实和交付联系目标保持不变',t=>{
  const db=setup(t),p=project(db)
  const old=record(db,p)
  const lead=taskRecipient(old,'lead')!,delivery=taskRecipient(old,'delivery')!
  saveTaskDraft(db,p.scope,draft(lead,'甲负责人草稿'))
  saveTaskDraft(db,p.scope,draft(delivery,'仅交付人可见','change'))
  // 甲乙同名工作不能互取联系人，卡片不能混入任何未发送文字或许可。
  const b=project(db,'乙')
  record(db,b)
  assert.equal(taskCards(db).length,2)
  assert.doesNotMatch(JSON.stringify(taskCards(db)),/甲负责人草稿|仅交付人可见|申请-/)
  assert.throws(()=>openTaskContact(db,b.scope,lead),/SCOPE_DENIED/)
  // 换任后原联系目标失效，但可继续找原交付人。拒绝的申请仍归原执行者。
  changeLead(db,p.scope,{postId:p.executor,leadRevision:1})
  const [next]=taskCards(db,p.scope)
  assert.equal(next.lead?.name,'资料 Bot')
  assert.equal(next.proposer,'小林')
  assert.deepEqual(next.delivery,old.delivery)
  // 关闭任务及复查均不能恢复步骤或更改申请者。
  assert.deepEqual(next.steps,old.steps)
  assert.equal(next.steps[0].applicant,'资料 Bot')
  assert.equal(next.steps[0].approval,'已拒绝')
  assert.equal(next.steps[0].status,'已暂停')
  // 旧任仍有普通任职也不能作为负责人接收。再度上任不承接前次任期的文字。
  assert.throws(()=>openTaskContact(db,p.scope,lead),/REVISION_CONFLICT/)
  assert.equal(openTaskContact(db,p.scope,delivery).body,'仅交付人可见')
  changeLead(db,p.scope,{postId:p.lead,leadRevision:2})
  const again=taskRecipient(taskCards(db,p.scope)[0],'lead')!
  assert.equal(openTaskContact(db,p.scope,again).body,'')
  assert.throws(()=>saveTaskDraft(db,p.scope,draft(lead,'旧窗口')),/REVISION_CONFLICT/)
})

test('三种用途均只写任务内原收件人草稿，冲突、同人其他任务和模拟改派不覆盖旧版',t=>{
  const db=setup(t),p=project(db)
  const one=record(db,p),two=record(db,p,1,'工作乙')
  const target=taskRecipient(one,'delivery')!
  const before=listWork(db,p.scope)
  // 只更换用户意图，保持同一收件人。所有用途均无调度、审批和变更版本行为。
  for (const mode of ['discuss','new','change'] as const) {
    const {revision}=openTaskContact(db,p.scope,target)
    const saved=saveTaskDraft(db,p.scope,{...draft(target,'原消息-'+mode,mode),revision})
    assert.equal(saved.revision,revision+1)
    assert.equal(saved.mode,mode)
  }
  // 两个任务、两类角色分别恢复。同一版本被另一窗口改写时不得覆盖。
  assert.deepEqual(listWork(db,p.scope),before)
  assert.deepEqual(taskCards(db,p.scope),[two,one])
  assert.throws(()=>saveTaskDraft(db,p.scope,draft(target,'旧稿')),/REVISION_CONFLICT/)
  assert.equal(openTaskContact(db,p.scope,taskRecipient(two,'delivery')!).body,'')
  assert.equal(openTaskContact(db,p.scope,taskRecipient(one,'lead')!).body,'')
  // 用第二份确认事实模拟改派。前后负责人兼任只合并展示身份，旧许可和草稿不能续用。
  const newer=record(db,{...p,delivery:p.lead},2)
  assert.equal(newer.lead?.postId,newer.delivery.postId)
  assert.equal(openTaskContact(db,p.scope,taskRecipient(newer,'delivery')!).body,'')
  assert.throws(()=>saveTaskDraft(db,p.scope,{...draft(target,'旧方案'),revision:3}),/REVISION_CONFLICT/)
  assert.equal(db.prepare('SELECT body FROM lead_task_drafts WHERE version=1').get()?.body,'原消息-change')
})

test('撤销交付人只暂停依赖其权限的步骤，保留署名。负责人空缺不能自动改投',t=>{
  const db=setup(t),p=project(db)
  const one=record(db,p)
  const target=taskRecipient(one,'delivery')!
  saveTaskDraft(db,p.scope,draft(target,'待核对'))
  // 权限修订失效阻止旧输入。撤销普通任职后必须同时拒绝打开和继续保存。
  db.prepare('UPDATE org_posts SET permission=permission+1 WHERE id=?').run(p.delivery)
  assert.throws(()=>openTaskContact(db,p.scope,target),/REVISION_CONFLICT/)
  impactWork(db,p.scope,{postId:p.delivery},true)
  revokePost(db,scopeOf(db,p.scope),p.delivery)
  const [next]=taskCards(db,p.scope)
  // 已有拒绝事实不改写，另一个原本可执行的步骤此时暂停。
  assert.equal(next.steps[0].approval,'已拒绝')
  assert.equal(next.steps[1].status,'已暂停')
  assert.equal(next.delivery.name,'研发 Bot')
  assert.equal(taskRecipient(next,'delivery'),undefined)
  assert.throws(()=>openTaskContact(db,p.scope,target),/SCOPE_DENIED/)
  // 负责人空缺时两种入口均不可用，保留原卡以供核对。
  revokePost(db,scopeOf(db,p.scope),p.lead)
  const [vacant]=taskCards(db,p.scope)
  assert.equal(vacant.lead,null)
  assert.equal(taskRecipient(vacant,'lead'),undefined)
  assert.throws(()=>saveTaskDraft(db,p.scope,draft(target,'禁止重新投递')),/SCOPE_DENIED/)
})

test('服务主会话直达指定任务，双击只保存一次，换任后旧回执不能恢复正文',t=>{
  const db=setup(t),p=project(db)
  const one=record(db,p)
  db.exec('COMMIT')
  const session=new OrganizationService(db)
  assert.deepEqual(session.handle({op:'hub',requestId:randomUUID()}).cards,[one])
  // 入口直接指定任务。伪造原版本和其他任职的组合不能获得任何正文。
  const {view}=session.handle({op:'open',targetId:p.scope,taskId:one.taskId,requestId:randomUUID()})
  assert.ok(view)
  const target=taskRecipient(one,'lead')!
  const base={scopeId:p.scope,revision:view.scope.revision,requestId:randomUUID()}
  const bad={...target,postId:p.delivery}
  assert.equal(session.handle({...base,op:'taskContact',target:bad}).error,'REVISION_CONFLICT')
  // 窗口禁止传入自报的许可或执行动作，与重复的合法意图分开处理。
  const action={...base,op:'taskDraft',draft:draft(target,'本地原稿')}
  assert.equal(session.handle({...action,approvalId:'伪造'}).error,'INVALID_REQUEST')
  assert.equal(session.handle(action).contact?.revision,1)
  assert.equal(session.handle(action).contact?.revision,1)
  assert.equal(session.handle({...action,draft:draft(target,'异文')}).error,'REQUEST_CONFLICT')
  // 另一个窗口完成换任后，只可核对新角色，不得读回旧联系回执的正文。
  db.exec('BEGIN')
  changeLead(db,p.scope,{postId:p.delivery,leadRevision:1})
  db.exec('COMMIT')
  const replay=session.handle(action)
  assert.equal(replay.error,'REVISION_CONFLICT')
  assert.equal(replay.contact,undefined)
})

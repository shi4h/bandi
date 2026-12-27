import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmdirSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {InboxService} from '../desktop/inboxService'
import {registerLeadTask} from '../desktop/leadTasks'
import {OrganizationService} from '../desktop/organization'
import {appoint,initializeOrg,scopeOf} from '../desktop/orgRecords'
import {registerWork} from '../desktop/orgWork'
import {atomic} from '../desktop/queueRecords'
import {Records} from '../desktop/records'
import type {InboxCommand,InboxRef} from '../shared/inbox'
import type {PlanCommand} from '../shared/plan'

type Session=ReturnType<typeof session>
type Project=ReturnType<typeof project>

/** 两个组织窗口共享本机事实，只允许主窗汇总。重挂主窗沿用原服务，重启服务另起通知现场。 */
function session(records:Records) {
  const inbox=new InboxService(records)
  const main=new OrganizationService(records.db,false,true,inbox)
  const secondary=new OrganizationService(records.db,true,true,inbox)
  /** 只允许原总览协议回传结果。重复定位显式传回同一个请求号，不以空结果代替已受理。 */
  function read(command:InboxCommand,requestId:string=randomUUID()) {
    const reply=main.handle({op:'inbox',command,requestId})
    assert.equal(reply.requestId,requestId)
    assert.equal(reply.error,undefined)
    assert.ok(reply.inbox)
    return reply.inbox
  }
  /** 变更决定走原分工入口，避免伪造总览自有的审批或草案状态。 */
  function plan(command:PlanCommand) {
    const reply=main.handle({op:'plan',command,requestId:randomUUID()})
    assert.equal(reply.error,undefined)
    assert.ok(reply.plan)
    assert.equal(reply.plan.problem,undefined)
    return reply.plan
  }
  return {db:records.db,inbox,main,secondary,read,plan}
}

/** 为每例建立单独临时库。重启只回到本例目录，回收前验证父目录与实际位置，不递归遍历。 */
function isolated(t:TestContext) {
  const parent=realpathSync(tmpdir()),dir=mkdtempSync(join(parent,'bandi-inbox-service-'))
  const open=()=>new Records(dir,{initialize:initializeOrg})
  let records=open()
  t.after(()=>{
    // Windows 清理前必须关闭重开后的最后一条连接。只允许删除本次产生的固定文件。
    if (records.db.isOpen) records.db.close()
    assert.equal(dirname(dir),parent)
    assert.equal(realpathSync(dir),dir)
    unlinkSync(join(dir,'bandi-p2.sqlite'))
    rmdirSync(dir)
  })
  /** 不拷贝窗口的待办列表。重启只应从原持久化表重新计算当前有效请求。 */
  function reopen() {
    records.db.close()
    records=open()
    return session(records)
  }
  return {...session(records),personal:records.identity().scopeId,reopen}
}

/** 项目名、任务标题、任务号和模拟审批号可跨范围重复。单项目内两个不同步骤各有自己的原决定。 */
function project({db}:Session,taskId:string,count:number) {
  const scope=randomUUID(),planId=randomUUID()
  return atomic(db,()=>{
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'同名商城','project')").run(scope)
    const current=scopeOf(db,scope)
    // 复用公共资料 Bot，验证按 Bot 过滤能跨项目显示本机用户有权查看的各自事项。
    const lead=appoint(db,current,{botId:'research',skills:['项目跟进'],engine:'Codex'},true)
    const posts=[lead,appoint(db,current,{botName:'小禾',skills:['项目跟进'],engine:'Codex'})]
    const steps=posts.slice(0,count).map((postId,i)=>{
      const id=randomUUID()
      registerWork(db,scope,{id,postId,planId,title:'核对结果',approvalId:'本机模拟申请'+i})
      return id
    })
    // 用该范围的任务卡绑定实际步骤，不能用伪造的待办列表或重复事件代替审批来源。
    registerLeadTask(db,scope,{taskId,planId,title:'核对清单',version:1,deliveryId:lead,proposerId:null})
    return {scope,steps,posts}
  })
}

/** 只传回列表签发的不透明引用，不能把卡片正文、任务号或原工作号注入定位命令。 */
function ref({key,stamp}:InboxRef) {return {key,stamp}}

/** 副窗使用原范围的撤任核对与确认入口，模拟主窗持有通知期间权限变化，不直接覆盖步骤状态。 */
function revoke({secondary}:Session,project:Project) {
  const home=secondary.handle({op:'open',requestId:randomUUID()}).view!.scope
  const selected=secondary.handle({op:'select',requestId:randomUUID(),scopeId:home.id,
    targetId:project.scope,revision:home.revision}).view!.scope
  const a={scopeId:selected.id,revision:selected.revision,target:{postId:project.posts[1]}}
  // 只撤销项目甲第二项的任职，另一范围的公共成员及甲的首项应保留。
  const preview=secondary.handle({op:'impact',requestId:randomUUID(),...a})
  assert.ok(preview.reviewId)
  assert.deepEqual(preview.impact?.map(row=>row.id),[project.steps[1]])
  const committed=secondary.handle({op:'remove',requestId:randomUUID(),...a,reviewId:preview.reviewId})
  assert.equal(committed.error,undefined)
}

test('主窗可按范围、成员和类型筛选，两个决定分别计数，同号定位与重复已读均不改变原任务',t=>{
  const ctx=isolated(t),taskId=randomUUID()
  const a=project(ctx,taskId,2),b=project(ctx,taskId,1)
  const {db,read}=ctx
  db.exec('PRAGMA query_only=ON')
  const first=read({kind:'list'}).view!
  assert.deepEqual([first.pending,first.total,first.notices.length],[3,3,3])
  assert.equal(new Set(first.items.map(row=>row.key)).size,3)
  assert.doesNotMatch(JSON.stringify(first),/本机模拟申请/)
  // 即使标题和任务号相同，也只能定位原范围原卡。筛选结果不改变全局待办数字。
  const filtered=read({kind:'list',filter:{scopeId:a.scope,group:'pending',kind:'approval'}}).view!
  assert.deepEqual([filtered.pending,filtered.total,filtered.counts.pending],[3,2,2])
  const common=read({kind:'list',filter:{botId:'research'}}).view!
  assert.deepEqual(common.items.map(r=>r.scopeId),[a.scope,b.scope])
  assert.equal(read({kind:'list',filter:{kind:'budget'}}).view?.total,0)
  // 同号定位只读原工作卡。即便已读同一提醒两次，也不能改变业务状态或使另一次申请消失。
  const selected=ref(first.items[1]),requestId=randomUUID()
  const command={kind:'locate',ref:selected} as const
  const located=read(command,requestId).location!
  assert.equal(located.state,'live')
  assert.deepEqual(located.target,{page:'work',taskId,stepId:a.steps[1]})
  assert.deepEqual(read(command,requestId).location,located)
  read({kind:'seen',refs:[selected,selected]})
  read({kind:'seen',refs:[selected]})
  const after=read({kind:'list'}).view!
  assert.deepEqual([after.pending,after.notices.length,after.sequence],[3,2,first.sequence])
  assert.ok(!after.notices.some(row=>row.key===selected.key))
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,0)
})

test('下一项重新核权，跳过副窗撤任项，旧通知只剩无正文历史，旧页游标作废',t=>{
  const ctx=isolated(t),taskId=randomUUID()
  const a=project(ctx,taskId,2),b=project(ctx,taskId,1)
  const {read,main,secondary}=ctx
  const page=read({kind:'list',limit:1}).view!
  assert.ok(page.cursor)
  const old=read({kind:'list',limit:1,cursor:page.cursor}).view!.items[0]
  const first=ref(page.items[0]),removed=ref(old)
  // 保存旧引用之前两项均可定位。副窗不能拿已知有效的引用读取主窗摘要、详情或标记已读。
  assert.equal(read({kind:'next',after:first}).location?.state,'live')
  for (const command of [{kind:'list'},{kind:'locate',ref:removed},{kind:'next'},{kind:'seen',refs:[removed]}])
    assert.equal(secondary.handle({op:'inbox',requestId:randomUUID(),command}).error,'SCOPE_DENIED')
  revoke(ctx,a)
  // 不先刷新列表就点击下一项也必须跳过先前可见的甲第二项，不能误用另一个项目的同名工作。
  const next=read({kind:'next',after:first}).location!
  assert.equal(next.state,'live')
  assert.equal(next.item.scopeId,b.scope)
  assert.deepEqual(next.target,{page:'work',taskId,stepId:b.steps[0]})
  const stale=read({kind:'locate',ref:removed}).location!
  assert.equal(stale.state,'expired')
  assert.deepEqual(Object.keys(stale).sort(),['reason','state'])
  // 已失效游标不得拼接两次快照。历史只保留类型和不透明引用，失权成员也应从筛选中移除。
  const denied=main.handle({op:'inbox',requestId:randomUUID(),command:{kind:'list',cursor:page.cursor,limit:1}})
  assert.equal(denied.error,'REVISION_CONFLICT')
  const latest=read({kind:'list'}).view!
  assert.equal(latest.pending,2)
  assert.deepEqual(latest.history,[{...removed,kind:'approval'}])
  assert.doesNotMatch(JSON.stringify(latest),/小禾|本机模拟申请/)
  assert.equal(read({kind:'next',filter:{botId:old.botId}}).location?.state,'empty')
})

test('草案保存后旧修订过期，取消后只读原结论，旧已读请求不能覆盖新修订',t=>{
  const ctx=isolated(t),{read,plan,personal:scopeId}=ctx
  const message='不应外显的草稿正文'
  const batch=plan({kind:'batch',message,items:[{scopeId,index:0}]})
  const draftId=batch.draftIds![0]
  const first=ref(read({kind:'list'}).view!.items[0])
  const draft=plan({kind:'open',scopeId,entry:'hub',draftId}).model!
  // 保存改变同一份决定的修订，不产生第二项任务；此时旧按钮不能自动替用户打开新版本。
  const command={kind:'edit' as const,scopeId,draftId,sessionId:draft.sessionId,revision:draft.revision,baseVersion:0}
  const saved=plan({...command,edit:{kind:'save',form:{...draft.form,acceptance:'核对清单'}}}).model!
  const changed=read({kind:'list'}).view!
  const current=ref(changed.items[0])
  assert.equal(current.key,first.key)
  assert.notEqual(current.stamp,first.stamp)
  read({kind:'seen',refs:[first]})
  assert.equal(read({kind:'list'}).view!.notices.length,1)
  assert.equal(read({kind:'locate',ref:first}).location?.state,'expired')
  // 伪造另一决定的键不能套用真实印记，失效提醒也不能读取原文或获得其他卡片的可操作目标。
  const fake={key:'0'.repeat(64),stamp:current.stamp}
  assert.equal(read({kind:'locate',ref:fake}).location?.state,'expired')
  plan({...command,revision:saved.revision,edit:{kind:'cancel',reason:'内部取消说明'}})
  ctx.db.exec('PRAGMA query_only=ON')
  const archived=read({kind:'locate',ref:current}).location!
  assert.equal(archived.state,'closed')
  assert.match(archived.reason,/已取消/)
  assert.doesNotMatch(JSON.stringify(archived),/草稿正文|内部取消说明/)
  assert.equal(read({kind:'next'}).location?.state,'empty')
  assert.equal(ctx.db.prepare('SELECT count(*) AS n FROM plan_versions').get()?.n,0)
})

test('另一窗口在定位后保存同一份草案，旧通知不能打开新修订，重新选择只读核对后才可编辑',t=>{
  const ctx=isolated(t),{personal:scopeId,main,secondary,read}=ctx
  const draftId=ctx.plan({kind:'batch',message:'核对一周的安排',items:[{scopeId,index:0}]}).draftIds![0]
  const first=ref(read({kind:'list'}).view!.items[0])
  assert.equal(read({kind:'locate',ref:first}).location?.state,'live')
  // 服务已给出原目标，但界面尚未进入。通过另一个真实窗口服务修改验收条件，保留相同草案号。
  assert.equal(secondary.handle({op:'open',requestId:randomUUID()}).view?.scope.id,scopeId)
  const request={op:'plan',requestId:randomUUID(),command:{kind:'open',scopeId,draftId,entry:'project'}}
  const model=secondary.handle(request).plan!.model!
  const {sessionId,revision,baseVersion}=model
  const edit={kind:'save',form:{...model.form,acceptance:'新修订只允许重新核对后查看'}}
  const saved=secondary.handle({op:'plan',requestId:randomUUID(),
    command:{kind:'edit',scopeId,draftId,sessionId,revision,baseVersion,edit}})
  assert.ok(saved.plan?.model)
  const visit={op:'visit',targetId:scopeId,origin:first,requestId:randomUUID()}
  assert.deepEqual(main.handle(visit),{requestId:visit.requestId,error:'REVISION_CONFLICT'})
  assert.equal(secondary.handle(visit).error,'SCOPE_DENIED')
  // 当前用户主动选择新修订才能收到内容。访问后仅建立当前窗口的查看现场，没有新增任务或执行记录。
  const current=ref(read({kind:'list'}).view!.items[0])
  const opened=main.handle({...visit,requestId:randomUUID(),origin:current})
  assert.equal(opened.plan?.model?.revision,saved.plan.model.revision)
  assert.equal(opened.plan?.model?.form.acceptance,edit.form.acceptance)
  assert.equal(opened.view?.scope.id,scopeId)
  assert.equal(read({kind:'list'}).view?.pending,1)
  assert.equal(ctx.db.prepare('SELECT count(*) AS n FROM plan_versions').get()?.n,0)
})

test('同号审批直达仍要核对原项目与原步骤，副窗撤权后旧跳转不能回传任务内容',t=>{
  const ctx=isolated(t),taskId=randomUUID()
  const a=project(ctx,taskId,2),b=project(ctx,taskId,1)
  const item=ctx.read({kind:'list',filter:{scopeId:a.scope}}).view!.items[1]
  const visit={op:'visit',requestId:randomUUID(),targetId:a.scope,origin:ref(item)}
  const result=ctx.main.handle(visit)
  assert.ok(result.view?.cards[0].steps.some(step=>step.id===a.steps[1]))
  assert.equal(result.view?.scope.id,a.scope)
  // 目标名称和任务号相同仍不得借另一份申请代开。用户撤销任职后原目标也失效，不自动回退到项目负责人。
  assert.equal(ctx.main.handle({...visit,targetId:b.scope}).error,'REVISION_CONFLICT')
  revoke(ctx,a)
  assert.deepEqual(ctx.main.handle(visit),{requestId:visit.requestId,error:'REVISION_CONFLICT'})
})

test('窗口重挂补齐期间新增决定，服务重启后仍由同一临时库重建待办',t=>{
  const ctx=isolated(t)
  project(ctx,randomUUID(),1)
  const first=ctx.read({kind:'list'}).view!
  ctx.read({kind:'seen',refs:[ref(first.items[0])]})
  // 未打开总览时另一处新增两项。重挂窗口沿用服务已读位置，不重新弹出上一条通知。
  project(ctx,randomUUID(),2)
  const mounted=new OrganizationService(ctx.db,false,true,ctx.inbox)
  const refreshed=mounted.handle({op:'inbox',requestId:randomUUID(),command:{kind:'list'}}).inbox!.view!
  assert.equal(refreshed.pending,3)
  assert.equal(refreshed.notices.length,2)
  assert.ok(refreshed.sequence>first.sequence)
  // 重启不继承内存里的操作权或前端列表，业务引用与计数则必须保持一致。
  const fresh=ctx.reopen()
  fresh.db.exec('PRAGMA query_only=ON')
  const restored=fresh.read({kind:'list'}).view!
  assert.deepEqual(restored.items,refreshed.items)
  assert.equal(restored.pending,3)
  assert.equal(fresh.db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,0)
})

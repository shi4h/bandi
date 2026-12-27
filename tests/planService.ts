import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {OrganizationService} from '../desktop/organization'
import {initializeOrg,appoint,scopeOf} from '../desktop/orgRecords'
import {listCandidates,scanDirectory} from '../desktop/projectIndex'
import {saveBindings} from '../desktop/orgFolders'
import {taskCards} from '../desktop/leadTasks'
import type {PlanCommand,PlanEdit,PlanModel} from '../shared/plan'
import type {OrgAnswer} from '../shared/org'

/** 两个项目复用资料 Bot 但任职独立，另设项目专属首任、仅在个人任职的总管。 */
function project(db:DatabaseSync,name:string){
  const scopeId=randomUUID()
  db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(scopeId,name)
  const scope=scopeOf(db,scopeId)
  const lead=appoint(db,scope,{botName:name+'首任',skills:['资料整理'],engine:'Codex'},true)
  const other=appoint(db,scope,{botId:'research',skills:['资料整理'],engine:'Antigravity'})
  return {scopeId,lead,other}
}

/** 每次从空内存库初始化。两个独立组织服务模拟共用本机工作服务的两个窗口。 */
function fixture(t:TestContext){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec("BEGIN; CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER); INSERT INTO bots VALUES('research','资料 Bot',1)")
  const personal=randomUUID()
  initializeOrg(db,personal)
  // 只建本轮虚构数据，既不打开磁盘业务库，也不注入客户端或执行器。
  const a=project(db,'商城甲'),b=project(db,'服务乙')
  db.exec('COMMIT')
  return {db,a,b,personal,one:new OrganizationService(db),two:new OrganizationService(db)}
}

/** 通过受限组织协议发出一次明确用户意图。仅模拟重送时复用请求编号。 */
function send(service:OrganizationService,command:PlanCommand,requestId:string=randomUUID()){
  const result=service.handle({op:'plan',requestId,command})
  assert.equal(result.requestId,requestId)
  // 单元测试直连本地服务时，直接编辑回执会误改服务持有的对象。模拟窗口进程收到的独立副本。
  return structuredClone(result)
}

/** 成功必须有业务回执，禁止把服务拒绝或权限错误当作空清单。 */
function accepted(result:OrgAnswer){
  assert.equal(result.error,undefined)
  assert.ok(result.plan)
  assert.equal(result.plan.problem,undefined)
  return result.plan
}

/** 冲突可带原稿与最新状态供核对，但不能同时签发新确认或报告已派发。 */
function refused(result:OrgAnswer){
  const reason=result.error||result.plan?.problem||result.plan?.model?.error
  assert.ok(reason,'失效的请求必须说明拒绝原因')
  assert.notEqual(reason,'UNAVAILABLE')
  assert.equal(result.plan?.version,undefined)
  return reason
}

/** 当前服务返回的窗口、范围和基线全部原样带回，保留旧模型可精确复现迟到决定。 */
function edit(model:PlanModel,edit:PlanEdit):PlanCommand{
  const {context,sessionId,draftId,revision,baseVersion}=model
  return {kind:'edit',scopeId:context.scope.id,sessionId,draftId,revision,baseVersion,edit}
}

/** 从主会话准备一个独立目标，手工补齐验收条件。仅准备不创建工作。 */
function prepare(service:OrganizationService,scopeId:string){
  const model=accepted(send(service,{kind:'new',entry:'hub',scopeId,body:'核对上线计划'})).model!
  assert.equal(model.form.acceptance,'')
  model.form.acceptance='列明两个未核实时间'
  return model
}

/** 预览签发当前窗口的一次性核对号，随后还需独立的确认决定。 */
function review(service:OrganizationService,model:PlanModel){
  const preview=accepted(send(service,edit(model,{kind:'review',form:model.form}))).model!
  assert.ok(preview.reviewId&&preview.review)
  return preview
}

/** 只传回核对号，不代入表单、运行参数或任何已知操作许可。 */
function confirmation(model:PlanModel){
  return edit(model,{kind:'confirm',reviewId:model.reviewId!})
}

test('PLAN-01 服务拒绝跨范围任职、伪造总管和非本窗项目，不保存非法草案',t=>{
  const {db,a,b,personal,one}=fixture(t)
  const request={kind:'new',entry:'hub',scopeId:a.scopeId,body:'仅商城甲'} as const
  refused(send(one,{...request,postId:b.other}))
  refused(send(one,{...request,postId:scopeOf(db,personal).leadId!}))
  refused(send(one,{...request,entry:'project'}))
  // 公共身份虽然相同，但乙的任职和纯个人总管均不得作为甲的提议人、交付人或执行人。
  for(const role of ['交付','执行','总管','负责人']){
    const model=prepare(one,a.scopeId)
    if(role==='交付')model.form.deliveryId=b.other
    if(role==='执行')model.form.steps[0].postId=b.other
    if(role==='总管')model.form.proposer={role:'chief',postId:a.other,leadRevision:0}
    if(role==='负责人')model.form.proposer={role:'lead',postId:a.other,leadRevision:1}
    const reply=send(one,edit(model,{kind:'save',form:model.form}))
    refused(reply)
    assert.doesNotMatch(JSON.stringify(reply),/服务乙/)
  }
  // 失权保存不能留下可重开草案，更不能登记步骤。
  assert.equal(db.prepare('SELECT count(*) n FROM plan_drafts').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM org_work').get()?.n,0)
})

test('PLAN-01 两窗编辑同一草案，迟到保存不能覆盖；核对号只在原窗口生效，重送只回查',t=>{
  const {db,a,b,one,two}=fixture(t)
  const model=prepare(one,a.scopeId)
  const saved=accepted(send(one,edit(model,{kind:'save',form:model.form}))).model!
  const open={kind:'open',entry:'hub',scopeId:a.scopeId,draftId:saved.draftId} as const
  refused(send(two,{...open,scopeId:b.scopeId}))
  const stale=accepted(send(two,open)).model!
  // 第一个窗口写入后，第二个窗口沿原修订保存应保留第一稿，不能因角色相同放宽检查。
  saved.form.basis='甲窗口核实的周报'
  stale.form.basis='乙窗口尚未核实的版本'
  const latest=accepted(send(one,edit(saved,{kind:'save',form:saved.form}))).model!
  refused(send(two,edit(stale,{kind:'save',form:stale.form})))
  const reopened=accepted(send(two,open)).model!
  assert.equal(reopened.form.basis,saved.form.basis)
  assert.equal(reopened.revision,latest.revision)
  // 无权窗口不能确认，即使取得整条窗口请求。核对本身不会写入工作表。
  const preview=review(one,latest)
  const confirmed=confirmation(preview)
  refused(send(two,confirmed))
  assert.equal(taskCards(db,a.scopeId).length,0)
  const requestId=randomUUID()
  const first=accepted(send(one,confirmed,requestId))
  // 同号重送保留任务和版本，同号异意图、换号复用旧决定都不能新增任何工作。
  assert.ok(first.taskId)
  assert.equal(first.version,1)
  assert.equal(accepted(send(one,confirmed,requestId)).taskId,first.taskId)
  refused(send(one,edit(preview,{kind:'confirm',reviewId:randomUUID()}),requestId))
  refused(send(one,confirmed))
  assert.equal(db.prepare('SELECT count(*) n FROM plan_versions').get()?.n,1)
  assert.equal(db.prepare('SELECT count(*) n FROM org_work').get()?.n,1)
})

test('PLAN-01 项目换任后旧负责人提议必须重新核对，原普通任职不自动丧失',t=>{
  const {a,db,one,two}=fixture(t)
  const draft=accepted(send(one,{kind:'new',entry:'hub',scopeId:a.scopeId,body:'确认周报资料',
    postId:a.lead,leadRevision:1})).model!
  draft.form.acceptance='列明事实依据'
  const saved=accepted(send(one,edit(draft,{kind:'save',form:draft.form}))).model!
  const checked=review(one,saved)
  // 第二个窗口按正常组织流程换任。仅更换现任，不撤销第一位成员的普通任职。
  const home=two.handle({op:'open',requestId:randomUUID()}).view!.scope
  const scope=two.handle({op:'select',requestId:randomUUID(),targetId:a.scopeId,scopeId:home.id,revision:home.revision}).view!.scope
  const choice={scopeId:a.scopeId,postId:a.other,leadRevision:scope.leadRevision,revision:scope.revision}
  const reviewId=two.handle({op:'leadReview',...choice,requestId:randomUUID()}).reviewId
  const changed=two.handle({op:'leadChange',...choice,reviewId,requestId:randomUUID()}).view!
  assert.equal(changed.scope.leadId,a.other)
  assert.ok(changed.posts.some(post=>post.id===a.lead))
  // 旧核对号不能越过任期变化，用户重开仍能看原署名和来源提示。
  refused(send(one,confirmation(checked)))
  assert.equal(taskCards(db,a.scopeId).length,0)
  const reopened=accepted(send(one,{kind:'open',entry:'hub',scopeId:a.scopeId,draftId:saved.draftId})).model!
  assert.match(reopened.warning!,/负责人|任期/)
  assert.equal(reopened.form.proposer.postId,a.lead)
  // 用户主动重选有效提议身份才允许核对，不能自动把任务交给新任负责人。
  const compared=accepted(send(one,edit(reopened,{kind:'rebase',form:reopened.form}))).model!
  compared.form.proposer={role:'member',postId:a.lead,leadRevision:0}
  const revised=review(one,compared)
  assert.equal(revised.review?.snapshot.form.deliveryId,a.lead)
  assert.equal(accepted(send(one,confirmation(revised))).version,1)
})

test('PLAN-01 追加后拒绝变更，保留原任务、暂停事实和当时依据，旧审批不恢复',t=>{
  const {a,b,db,one}=fixture(t)
  const first=prepare(one,a.scopeId)
  const key=first.form.steps[0].key
  const {taskId}=accepted(send(one,confirmation(review(one,first))))
  assert.ok(taskId)
  const append={kind:'append',entry:'hub',scopeId:a.scopeId,taskId,baseVersion:1,body:'增加签字检查'} as const
  refused(send(one,{...append,scopeId:b.scopeId}))
  const proposal=accepted(send(one,append)).model!
  // 仅准备追加时，工作仍在等待。明确记录后原待审批动作立即失效。
  db.prepare("UPDATE org_work SET approvalId='模拟旧许可' WHERE scope=?").run(a.scopeId)
  assert.equal(taskCards(db,a.scopeId)[0].steps[0].approval,'待授权')
  const recorded=accepted(send(one,edit(proposal,{kind:'record',body:append.body,affected:[key]}))).model!
  assert.equal(recorded.recorded,true)
  assert.equal(taskCards(db,a.scopeId)[0].steps[0].approval,'已失效')
  // 拒绝补充表示不改变原确认版本，不等于重新授权或恢复执行。
  accepted(send(one,edit(recorded,{kind:'cancel',reason:'保留原签字流程'})))
  const detail=accepted(send(one,{kind:'inspect',scopeId:a.scopeId,entry:'hub',taskId})).model!
  assert.equal(detail.readOnly,true)
  assert.deepEqual(detail.history.events.map(event=>event.label),['已确认','已记录，等待接收','已拒绝'])
  assert.equal(detail.history.versions.length,1)
  assert.equal(taskCards(db,a.scopeId)[0].steps[0].status,'已暂停')
  assert.equal(taskCards(db,a.scopeId)[0].steps[0].approval,'已失效')
  refused(send(one,edit(detail,{kind:'save',form:detail.form})))
})

test('PLAN-01 两窗同时从同一确认版改派与补充，过期决定须先比较并重验新版本',t=>{
  const {db,a,one,two}=fixture(t)
  const {taskId}=accepted(send(one,confirmation(review(one,prepare(one,a.scopeId)))))
  assert.ok(taskId)
  const inspect={kind:'inspect',entry:'hub',scopeId:a.scopeId,taskId} as const
  /** 查看原版与提议变更是两个动作。只读卡不得直接签发新的确认。 */
  function propose(service:OrganizationService){
    const current=accepted(send(service,inspect)).model!
    assert.equal(current.readOnly,true)
    const proposed=accepted(send(service,edit(current,{kind:'rebase'}))).model!
    assert.equal(proposed.readOnly,false)
    return proposed
  }
  const owner=propose(one),feedback=propose(two)
  owner.form.deliveryId=a.other
  feedback.form.feedback='补充全部签字依据'
  const first=review(one,owner),stale=review(two,feedback)
  // 确认前均不改变原任务。先提交改派，旧版意见不能覆盖新交付人或对旧工作重复登记。
  assert.equal(taskCards(db,a.scopeId)[0].delivery.postId,a.lead)
  assert.equal(accepted(send(one,confirmation(first))).version,2)
  const result=send(two,confirmation(stale))
  refused(result)
  assert.equal(taskCards(db,a.scopeId)[0].delivery.postId,a.other)
  // 冲突时保留本地编辑和最新版本。重设基线后只能拿新核对号，再次确认才产生第三版。
  const conflict=result.plan!.model!
  assert.equal(conflict.history.versions.length,2)
  assert.equal(conflict.form.feedback,feedback.form.feedback)
  assert.equal(conflict.reviewId,undefined)
  const rebased=accepted(send(two,edit(conflict,{kind:'rebase',form:conflict.form}))).model!
  assert.equal(rebased.baseVersion,2)
  assert.equal(rebased.form.deliveryId,a.other)
  assert.equal(rebased.form.feedback,feedback.form.feedback)
  const renewed=review(two,rebased)
  assert.notEqual(renewed.reviewId,stale.reviewId)
  assert.equal(accepted(send(two,confirmation(renewed))).version,3)
  // 历史按当时的署名、意见和任务编号回查，不能把新版文字倒灌进旧版。
  const {versions}=accepted(send(two,inspect)).model!.history
  assert.deepEqual(versions.map(row=>row.review.snapshot.form.deliveryId),[a.lead,a.other,a.other])
  assert.deepEqual(versions.map(row=>row.review.snapshot.form.feedback),['','',feedback.form.feedback])
})

for(const mutation of ['收回授权','原件更新'])test('PLAN-01 核对后'+mutation+'时拒绝确认，不以旧索引替代当前权限',t=>{
  const {db,a,one}=fixture(t)
  const parent=mkdtempSync(join(tmpdir(),'bandi-plan-')),path=join(parent,'虚构前端')
  mkdirSync(path)
  const file=join(path,'package.json')
  writeFileSync(file,'{}')
  // 使用真实索引与单成员授权，不把磁盘路径或目录正文交给窗口。
  const id=randomUUID(),index=scanDirectory(listCandidates(parent)[0])
  saveBindings(db,a.scopeId,[{id,alias:'前端',index}])
  db.prepare('INSERT INTO org_grants VALUES(?,?,?)').run(a.scopeId,a.lead,id)
  const draft=prepare(one,a.scopeId)
  draft.form.steps[0].resourceIds=[id]
  const preview=review(one,draft)
  assert.equal(preview.review!.snapshot.resources[0].version,index.version)
  // 故意不动范围修订，证明确认前确实重验实际授权和来源，不只检查旧窗口的版本号。
  if(mutation==='收回授权')db.prepare('DELETE FROM org_grants WHERE scope=? AND postId=? AND resource=?').run(a.scopeId,a.lead,id)
  else writeFileSync(file,'{"name":"虚构新版"}')
  refused(send(one,confirmation(preview)))
  assert.equal(taskCards(db,a.scopeId).length,0)
  assert.equal(db.prepare('SELECT count(*) n FROM org_work').get()?.n,0)
})

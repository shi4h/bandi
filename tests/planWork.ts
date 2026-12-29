import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {openTaskContact,taskCards} from '../desktop/leadTasks'
import {appoint,initializeOrg,scopeOf} from '../desktop/orgRecords'
import {impactWork,listWork,withdrawWork} from '../desktop/orgWork'
import {OrganizationService} from '../desktop/organization'
import {planContext,planList} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {observeSampleSignal,publishPlan,readPlanHistory,recordChange,rejectChange,
  verifySampleChange} from '../desktop/planWork'
import {taskRecipient} from '../shared/leadTasks'
import type {PlanCommand,PlanEdit,PlanModel} from '../shared/plan'
import type {PlanForm,PlanStep} from '../shared/planRules'

/** 各例独占新内存库。只登记虚构身份，没有外部目录、执行客户端或审批服务。 */
function setup(t:TestContext) {
  const db=new DatabaseSync(':memory:'),scope=randomUUID(),personal=randomUUID()
  t.after(()=>db.close())
  db.exec("BEGIN; CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER); INSERT INTO bots VALUES('research','资料 Bot',1)")
  initializeOrg(db,personal)
  // 任职能力和默认配置真实走本地投影，步骤 B 依赖 A，旁支 C 与二者均无依赖。
  db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'商城','project')").run(scope)
  const project=scopeOf(db,scope)
  const first=appoint(db,project,{botName:'原交付',skills:['项目跟进'],engine:'Codex'},true)
  const next=appoint(db,project,{botName:'新交付',skills:['项目跟进'],engine:'Antigravity'})
  const member=appoint(db,project,{botId:'research',skills:['项目跟进'],engine:'Codex'})
  /** 保留不同能力覆盖及依赖，引擎变化只能影响任务本次有效配置。 */
  function step(key:string,title:string):PlanStep {
    return {key,title,input:'仅核对测试样本',postId:member,skill:'项目跟进',override:key==='A'?'Antigravity':'',
      resourceIds:[],dependsOn:key==='B'?['A']:[],requiresDelivery:key==='A',independent:false}
  }
  const form:PlanForm={goal:'核对登录',basis:'公开需求',feedback:'',acceptance:'核对验证码时效',
    proposer:{role:'user',postId:'',leadRevision:0},deliveryId:first,deliverySkill:'项目跟进',
    steps:[step('A','核对验证码'),step('B','整理结果'),step('C','独立整理')]}
  // 每个用例都从完整确认流程所需的本地快照起步，测试不修改磁盘。
  const taskId=randomUUID(),context=planContext(db,scope,false),review=reviewPlan(context,form)
  publishPlan(db,scope,{taskId,baseVersion:0,draftId:randomUUID(),requestId:randomUUID(),review})
  const decision={taskId,baseVersion:1,draftId:randomUUID(),requestId:randomUUID()}
  const change={...decision,affected:['A'],entry:'hub' as const,body:'有效期改为五分钟，仅模拟'}
  // 第二版只更改交付人的责任。未授权调用，确认仅登记等待项。
  const steps=form.steps.map(step=>step.key==='A'?{...step,input:step.input+'\n'+change.body}:step)
  const publish={...decision,requestId:randomUUID(),review:reviewPlan(context,{...form,steps,deliveryId:next},review.snapshot)}
  return {db,scope,personal,taskId,first,next,change,publish,context,form}
}

/** 模拟外层业务拒绝后回滚，确保单项失败不会遗留待执行或归档记录。 */
function refused(db:DatabaseSync,write:()=>void,reason:RegExp) {
  db.exec('SAVEPOINT attempt')
  assert.throws(write,reason)
  db.exec('ROLLBACK TO attempt; RELEASE attempt')
}

test('改派冻结等待与下游，保留无关工作编号、状态和原版证据，不携带旧许可',t=>{
  const {db,scope,taskId,change,publish,next}=setup(t)
  const [a,b,c]=listWork(db,scope)
  db.prepare("UPDATE org_work SET approvalId='申请-'||id WHERE scope=? AND id IN (?,?)").run(scope,a.id,b.id)
  db.prepare("UPDATE org_work SET state='running' WHERE id=?").run(c.id)
  // 仅记录的补充不改派。原版和原交付人仍然可见，旧申请与后续申请一起失效。
  const [old]=taskCards(db,scope)
  recordChange(db,scope,change)
  assert.deepEqual(listWork(db,scope).map(row=>row.approvalExpired),[true,true,false])
  assert.deepEqual(taskCards(db,scope)[0].delivery,old.delivery)
  assert.deepEqual(listWork(db,scope).map(row=>row.status),['已暂停','已暂停','执行中'])
  // 确认改派只重建对应链条。归档的旧卡不能再撤回，不使用旧线程或旧许可。
  publishPlan(db,scope,publish)
  const [card]=taskCards(db,scope)
  assert.equal(card.delivery.postId,next)
  assert.deepEqual(card.steps.map(step=>step.title),old.steps.map(step=>step.title))
  assert.equal(card.steps.some(row=>row.applicant),false)
  assert.throws(()=>withdrawWork(db,scope,a.id),/SCOPE_DENIED/)
  // 旁支仍是同一条执行中的工作，既没有重复登记也没有释放占用。
  const current=listWork(db,scope)
  assert.equal(current.length,3)
  assert.equal(current.find(row=>row.id===c.id)?.status,'执行中')
  assert.equal(current.some(row=>[a.id,b.id].includes(row.id)),false)
  const history=readPlanHistory(db,scope,taskId)
  // 没有执行者接收过的等待项，用户直接确认不补造接收和验证回执。
  assert.deepEqual(history.events.map(row=>row.label),['已确认','已记录，等待接收','已纳入计划'])
  // 等待项直接纳入新版本，三个入口共享登记与纳入号，不能按确认动作补出接收或成果验证。
  const progress=planList(db,scope).tasks[0].progress
  assert.deepEqual(progress,{entry:'hub',version:1,started:false,stopped:false,included:2,rejected:false})
  assert.deepEqual(planList(db).tasks[0].progress,progress)
  assert.match(history.events[2].detail,/五分钟.*第 1 步 核对验证码.*第 2 步 整理结果/)
  assert.deepEqual(history.versions.map(row=>row.review.snapshot.delivery),['原交付','新交付'])
  assert.deepEqual(readPlanHistory(db,randomUUID(),taskId),{versions:[],events:[]})
  // 新版授权关系只依赖本次交付人，历史交付人没有继续控制权。
  assert.equal(impactWork(db,scope,{postId:old.delivery.postId},false).length,0)
  assert.equal(impactWork(db,scope,{postId:next},false).length,2)
})

test('T04/T05 同名改派后只重连下游依赖，保留无关执行及已换新的上游工作',t=>{
  const {db,scope,taskId,form,change,first}=setup(t)
  const replacement=appoint(db,scopeOf(db,scope),{botName:'原交付',skills:['项目跟进'],engine:'Codex'})
  const context=planContext(db,scope,false)
  const [a,b,c]=listWork(db,scope)
  db.prepare("UPDATE org_work SET state='running' WHERE id=?").run(c.id)
  const base=readPlanHistory(db,scope,taskId).versions[0].review.snapshot
  const reassigned={...form,deliveryId:replacement}
  const review=reviewPlan(context,reassigned,base)
  assert.deepEqual(review.affected,['A','B'])
  assert.equal(taskCards(db,scope)[0].delivery.postId,first)
  publishPlan(db,scope,{...change,review})
  assert.equal(taskCards(db,scope)[0].delivery.postId,replacement)
  const current=listWork(db,scope)
  assert.ok(current.every(row=>row.id!==a.id&&row.id!==b.id))
  const upstream=current.find(row=>row.title===a.title)
  const downstream=current.find(row=>row.title===b.title)
  assert.ok(upstream&&downstream)
  // 第二次仅将 B 的前序从 A 切至 C，两个前序自身都不应因连边发生变化而重建。
  const steps=form.steps.map(step=>step.key==='B'?{...step,dependsOn:['C']}:step)
  const rewire=reviewPlan(context,{...reassigned,steps},review.snapshot)
  assert.deepEqual(rewire.affected,['B'])
  publishPlan(db,scope,{taskId,baseVersion:2,draftId:randomUUID(),requestId:randomUUID(),review:rewire})
  const final=listWork(db,scope)
  assert.equal(final.length,3)
  assert.equal(final.find(row=>row.id===c.id)?.status,'执行中')
  assert.ok(final.some(row=>row.id===upstream.id))
  const replacementStep=final.find(row=>row.title===b.title)
  assert.ok(replacementStep&&replacementStep.id!==downstream.id)
  const parents=db.prepare('SELECT parent FROM org_work_edges WHERE scope=? AND child=?').all(scope,replacementStep.id)
  assert.deepEqual(parents.map(edge=>edge.parent),[c.id])
})

test('三入口提交到原任务，基线冲突后保留其他草案冻结，拒绝不复活旧许可',t=>{
  const {db,scope,taskId,change,publish,context,form}=setup(t)
  const project={...change,draftId:randomUUID(),requestId:randomUUID(),entry:'project' as const,body:'补充意见'}
  const detail={...project,draftId:randomUUID(),requestId:randomUUID(),entry:'detail' as const,affected:['C'],body:'追加核对'}
  db.exec("UPDATE org_work SET approvalId='待核实' WHERE title='独立整理'")
  // 三个入口都记录了独立意图。第一份确认后另一份关联相同步骤，不能自动让这些工作继续。
  for (const item of [change,project,detail]) recordChange(db,scope,item)
  publishPlan(db,scope,publish)
  refused(db,()=>publishPlan(db,scope,{...publish,draftId:project.draftId}),/REVISION_CONFLICT/)
  assert.ok(listWork(db,scope).every(item=>item.status==='已暂停'))
  // 取消独立旁支的要求，仍保留其暂停。另一份重新核对的草案对应原始补充。
  rejectChange(db,scope,{...detail,reason:'用户决定暂不修改',requestId:randomUUID()})
  const steps=publish.review.snapshot.form.steps.map(step=>step.key==='A'?{...step,input:step.input+'\n'+project.body}:step)
  const review=reviewPlan(context,{...form,steps,feedback:project.body},publish.review.snapshot)
  publishPlan(db,scope,{...project,baseVersion:2,review,requestId:randomUUID()})
  const history=readPlanHistory(db,scope,taskId)
  // 回查原入口、原文和新版号。新版本不改变无关的已失效许可。
  assert.deepEqual(history.events.slice(1,4).map(row=>row.detail.split(' · ')[0]),['主会话','项目会话','任务详情'])
  assert.match(history.events.at(-1)!.detail,/v3.*原补充 v1 补充意见/)
  assert.equal(listWork(db,scope).find(item=>item.title==='独立整理')?.approvalExpired,true)
  assert.equal(history.versions.length,3)
  // 最后登记的是任务详情提出的补充，其后另两份较早的要求被确认，不能混成同一进度或沿用确认号。
  assert.deepEqual(planList(db,scope).tasks[0].progress,{entry:'detail',version:1,started:false,stopped:false,rejected:true})
})

test('模拟接收、停止、用户确认和验证分别取证，拒绝迟到、错回合、错成果和缺项',t=>{
  const {db,scope,taskId,change,publish}=setup(t)
  const [a]=listWork(db,scope)
  const receipt={attemptId:randomUUID(),threadId:randomUUID(),turnId:randomUUID(),receiptId:randomUUID()}
  // 由独立样本端设置原尝试和运行事实，没有调用真实执行器或取得真实操作许可。
  db.prepare("UPDATE org_work SET state='running' WHERE scope=? AND id=?").run(scope,a.id)
  db.prepare('INSERT INTO plan_sample_attempts VALUES(?,?,?,?,?,?,?)')
    .run(scope,taskId,1,a.id,receipt.attemptId,receipt.threadId,receipt.turnId)
  recordChange(db,scope,change)
  assert.equal(listWork(db,scope)[0].status,'待核实')
  // 既没有接收也没有停止依据，不能靠用户确认覆盖未知项。错误回合也不能作为执行者确认。
  refused(db,()=>publishPlan(db,scope,publish),/OUTCOME_UNKNOWN/)
  const signal={...change,original:change.requestId,requestId:randomUUID(),kind:'received' as const,receipts:[receipt]}
  refused(db,()=>observeSampleSignal(db,scope,{...signal,receipts:[{...receipt,turnId:'其他'}]}),/REVISION_CONFLICT/)
  observeSampleSignal(db,scope,signal)
  // 接收凭据须明确标为模拟。此时没有核实停止，不能显示已纳入或已验证。
  assert.deepEqual(planList(db,scope).tasks[0].progress,
    {entry:'hub',version:1,started:true,received:'sample',stopped:false,rejected:false})
  // 已收到补充并不能说明停止。另验独立停止凭据后才允许发布。
  refused(db,()=>publishPlan(db,scope,publish),/OUTCOME_UNKNOWN/)
  refused(db,()=>observeSampleSignal(db,scope,{...signal,kind:'stopped',requestId:randomUUID()}),/INVALID_REQUEST/)
  observeSampleSignal(db,scope,{...signal,requestId:randomUUID(),kind:'stopped',receipts:[{...receipt,receiptId:randomUUID()}]})
  publishPlan(db,scope,publish)
  refused(db,()=>observeSampleSignal(db,scope,signal),/REVISION_CONFLICT/)
  // 成果号和版本独立于方案号，明确模拟测试，未向真实手机或服务发送信息。
  db.prepare('INSERT INTO plan_sample_artifacts VALUES(?,?,?,?,?,?)').run(scope,taskId,2,'成果',7,'模拟摘要')
  const result={...change,baseVersion:2,requestId:randomUUID(),artifactId:'成果',artifactVersion:7,changeRef:'模拟摘要',
    acceptance:publish.review.snapshot.form.acceptance,results:['A','B'].map(key=>({key,passed:true,evidence:'模拟依据'+key}))}
  refused(db,()=>verifySampleChange(db,scope,{...result,artifactVersion:2}),/REVISION_CONFLICT/)
  // 少一步证据即不能核实，失败不增加事件。验证后仍须由用户决定是否验收。
  refused(db,()=>verifySampleChange(db,scope,{...result,results:result.results.slice(1)}),/INVALID_REQUEST/)
  verifySampleChange(db,scope,result)
  assert.deepEqual(planList(db,scope).tasks[0].progress,
    {entry:'hub',version:1,started:true,received:'sample',stopped:true,included:2,verified:'sample',rejected:false})
  const {events}=readPlanHistory(db,scope,taskId)
  assert.deepEqual(events.map(e=>e.label),['已确认','已记录，等待接收','已接收','已核实停止','已纳入计划','已验证'])
  assert.match(events.at(-1)!.detail,/本机模拟.*未实发、未验收/)
})

test('跨版保留的执行项可按原尝试接收新补充，不接受过期尝试、版本错配或错回合',t=>{
  const {db,scope,taskId,publish,change,context}=setup(t)
  const c=listWork(db,scope)[2]
  const receipt={attemptId:randomUUID(),threadId:randomUUID(),turnId:randomUUID(),receiptId:randomUUID()}
  const earlier={...receipt,attemptId:randomUUID(),turnId:randomUUID()}
  db.prepare("UPDATE org_work SET state='running' WHERE id=?").run(c.id)
  // 首版先后有两个模拟尝试。新版仅调整 A 及其下游，独立 C 仍由首版最后一个尝试办理。
  const insert=db.prepare('INSERT INTO plan_sample_attempts VALUES(?,?,?,?,?,?,?)')
  for (const row of [earlier,receipt]) insert.run(scope,taskId,1,c.id,row.attemptId,row.threadId,row.turnId)
  publishPlan(db,scope,publish)
  assert.equal(listWork(db,scope).find(step=>step.id===c.id)?.status,'执行中')
  const supplement={...change,draftId:randomUUID(),baseVersion:2,body:'单独复核旁支',affected:['C']}
  recordChange(db,scope,supplement)
  // 记录基线是第二版，但原尝试必须指向第一版。错回合、旧尝试或原始尝试被错误标作新版都不算接收。
  const signal={...supplement,original:supplement.requestId,kind:'received' as const,requestId:randomUUID(),receipts:[receipt]}
  for (const row of [earlier,{...receipt,turnId:earlier.turnId}])
    refused(db,()=>observeSampleSignal(db,scope,{...signal,receipts:[row]}),/REVISION_CONFLICT/)
  refused(db,()=>{
    db.prepare('UPDATE plan_sample_attempts SET version=2 WHERE attemptId=?').run(receipt.attemptId)
    observeSampleSignal(db,scope,signal)
  },/REVISION_CONFLICT/)
  // 正确的跨版回执按第二版的补充留痕，安全停止另取证后才能确认第三版。
  observeSampleSignal(db,scope,signal)
  observeSampleSignal(db,scope,{...signal,requestId:randomUUID(),kind:'stopped',receipts:[{...receipt,receiptId:randomUUID()}]})
  const base=publish.review.snapshot
  const steps=base.form.steps.map(step=>step.key==='C'?{...step,input:supplement.body}:step)
  publishPlan(db,scope,{...supplement,requestId:randomUUID(),review:reviewPlan(context,{...base.form,steps},base)})
  const history=readPlanHistory(db,scope,taskId)
  assert.deepEqual(history.events.slice(-4).map(row=>[row.version,row.label]),
    [[2,'已记录，等待接收'],[2,'已接收'],[2,'已核实停止'],[3,'已纳入计划']])
  refused(db,()=>observeSampleSignal(db,scope,signal),/REVISION_CONFLICT/)
})

test('新版重建的同名步骤不能借用原版中不存在的工作号核实尝试',t=>{
  const {db,scope,taskId,publish,change}=setup(t)
  const [old]=listWork(db,scope)
  publishPlan(db,scope,publish)
  const step=listWork(db,scope).find(row=>row.title===old.title)!
  assert.notEqual(step.id,old.id)
  // 构造错归属样本。任务号和步骤号各自存在，但此工作在第一版尚未登记。
  const receipt={attemptId:randomUUID(),threadId:randomUUID(),turnId:randomUUID(),receiptId:randomUUID()}
  db.prepare("UPDATE org_work SET state='running' WHERE scope=? AND id=?").run(scope,step.id)
  db.prepare('INSERT INTO plan_sample_attempts VALUES(?,?,?,?,?,?,?)')
    .run(scope,taskId,1,step.id,receipt.attemptId,receipt.threadId,receipt.turnId)
  // 不得据错误映射推进接收或解除当前占用，即使回执本身的线程和回合吻合。
  const supplement={...change,baseVersion:2,draftId:randomUUID()}
  recordChange(db,scope,supplement)
  const signal={...supplement,original:supplement.requestId,requestId:randomUUID(),kind:'received' as const,receipts:[receipt]}
  refused(db,()=>observeSampleSignal(db,scope,signal),/REVISION_CONFLICT/)
  assert.equal(listWork(db,scope).find(row=>row.id===step.id)?.status,'待核实')
})

test('保留无关等待项时不能复用旧版申请，归档后只对新版应用撤权',t=>{
  const {db,scope,change,publish,taskId}=setup(t)
  const [a,,c]=listWork(db,scope)
  db.prepare('UPDATE org_work SET approvalId=? WHERE id=?').run('旧版许可',c.id)
  recordChange(db,scope,change)
  // 用户尚未确认新版，旁支仍使用原版。确认后保留等待进度，但旧申请不能审批新方案。
  assert.equal(listWork(db,scope)[2].approvalExpired,false)
  publishPlan(db,scope,publish)
  const branch=listWork(db,scope).find(item=>item.id===c.id)!
  assert.equal(branch.status,'等待中')
  assert.equal(branch.approvalExpired,true)
  assert.equal(taskCards(db,scope)[0].steps.find(step=>step.id===c.id)?.approval,'已失效')
  // 归档行只用于核对，撤销当前任职不会再次暂停同名的旧记录。
  const impact=impactWork(db,scope,{postId:c.postId},true)
  assert.equal(impact.length,3)
  assert.equal(impact.some(step=>step.id===a.id),false)
  assert.equal(readPlanHistory(db,scope,taskId).versions.length,2)
})

test('个人空间允许用户提议，只提供原交付人联系目标，和项目同号任务隔离',t=>{
  const {db,personal,taskId,form,scope}=setup(t)
  const context=planContext(db,personal,false)
  const chief=context.posts[0].id
  const review=reviewPlan(context,{...form,deliveryId:chief,steps:[{...form.steps[0],postId:chief}]})
  // 个人总管独立于项目，不能因总管兼任而建立一个隐含的项目负责人。
  publishPlan(db,personal,{taskId,draftId:randomUUID(),requestId:randomUUID(),baseVersion:0,review})
  const [card]=taskCards(db,personal)
  assert.equal(card.leadRevision,0)
  assert.equal(card.lead,null)
  assert.equal(card.proposer,'用户')
  // 交付人直达时再次核对范围，不可跨到同号项目。
  const target=taskRecipient(card,'delivery')!
  assert.equal(openTaskContact(db,personal,target).name,'AI 总管')
  assert.throws(()=>openTaskContact(db,scope,target),/SCOPE_DENIED/)
  assert.equal(taskCards(db).length,2)
})

/** 主窗修改交接意见，取得尚未确认的核对号。每个响应都复制，防止测试意外修改服务持有的模型。 */
function previewChange(db:DatabaseSync,scopeId:string,taskId:string) {
  const main=new OrganizationService(db)
  /** 通过受限入口申请和确认。冲突应返回可比较的最新模型，不能被通用服务故障替代。 */
  function request(command:PlanCommand) {
    const reply=main.handle({op:'plan',command,requestId:randomUUID()})
    assert.equal(reply.error,undefined)
    assert.ok(reply.plan)
    return structuredClone(reply.plan)
  }
  /** 核对与确认都使用当初拿到的原修订和原窗口号，不能在副窗撤回后替用户刷新。 */
  function edit(model:PlanModel,edit:PlanEdit) {
    const {draftId,sessionId,revision,baseVersion}=model
    return request({kind:'edit',scopeId,draftId,sessionId,revision,baseVersion,edit})
  }
  const current=request({kind:'inspect',entry:'hub',scopeId,taskId}).model!
  const proposal=edit(current,{kind:'rebase'}).model!
  // 交接意见影响 A 及下游 B。若旧核对有效，原先撤回的 A 就会被悄悄替换成等待项。
  const checked=edit(proposal,{kind:'review',form:{...proposal.form,feedback:'补核五分钟边界'}}).model!
  assert.ok(checked.reviewId)
  return ()=>edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
}

/** 真实经过另一个本机窗口的选项目、查修订和撤回流程，避免直接改表漏掉组织修订变化。 */
function withdrawInSecondWindow(db:DatabaseSync,scopeId:string,workId:string) {
  const second=new OrganizationService(db,true)
  const home=second.handle({op:'open',requestId:randomUUID()}).view!.scope
  const project=second.handle({op:'select',requestId:randomUUID(),targetId:scopeId,scopeId:home.id,revision:home.revision})
  // 副窗撤回应当已提交，不能用撤回失败制造主窗确认成功的假象。
  const answer=second.handle({op:'withdraw',requestId:randomUUID(),scopeId,revision:project.view!.scope.revision,workId})
  assert.equal(answer.view?.work.find(row=>row.id===workId)?.status,'已撤回')
}

for (const action of ['撤回','申请许可']) test('核对后本任务发生'+action+'，迟到确认不得改写工作',t=>{
  const {db,scope,taskId}=setup(t)
  db.exec('COMMIT')
  const [a]=listWork(db,scope)
  const confirm=previewChange(db,scope,taskId)
  // 审批服务未接入，只在虚构库放入待批编号。范围修订未变也必须识别本工作的新许可。
  if (action==='撤回') withdrawInSecondWindow(db,scope,a.id)
  else db.prepare('UPDATE org_work SET approvalId=? WHERE scope=? AND id=?').run('虚构待批',scope,a.id)
  const before=taskCards(db,scope)
  const result=confirm()
  // 冲突必须保留用户核对内容和副窗的最新决定，不能继续使用旧核对号。
  assert.ok(result.problem)
  assert.equal(result.model?.reviewId,undefined)
  assert.equal(result.model?.form.feedback,'补核五分钟边界')
  assert.deepEqual(taskCards(db,scope),before)
  assert.equal(readPlanHistory(db,scope,taskId).versions.length,1)
})

test('同一项目的另一任务撤回同名步骤，不使当前任务的核对失效',t=>{
  const {db,scope,taskId,form,context}=setup(t)
  const other=randomUUID()
  publishPlan(db,scope,{taskId:other,baseVersion:0,draftId:randomUUID(),requestId:randomUUID(),review:reviewPlan(context,form)})
  db.exec('COMMIT')
  // 两个方案同名且使用相同逻辑键。只能按实际任务对应的工作组识别核对依据。
  const target=taskCards(db,scope).find(card=>card.taskId===other)!.steps[0]
  const confirm=previewChange(db,scope,taskId)
  withdrawInSecondWindow(db,scope,target.id)
  assert.equal(confirm().version,2)
  assert.equal(readPlanHistory(db,scope,other).versions.length,1)
  assert.equal(listWork(db,scope).find(row=>row.id===target.id)?.status,'已撤回')
})

test('无关分支确认后撤回状态原样保留，新下游不能绕过被撤回的前序',t=>{
  const {db,scope,taskId,form,context,change}=setup(t)
  const [a,b]=listWork(db,scope)
  withdrawWork(db,scope,a.id)
  const base=readPlanHistory(db,scope,taskId).versions[0].review.snapshot
  // 只改独立旁支 C，另加依赖 A 的新项。原 A/B 不在影响清单内，必须保留其工作编号和事实。
  const steps=form.steps.map(s=>s.key==='C'?{...s,input:'仅核对独立材料'}:s)
  steps.push({...steps[1],key:'D',title:'新增核对'})
  const review=reviewPlan(context,{...form,steps},base)
  publishPlan(db,scope,{...change,review})
  // 已撤回不能充当已完成的前序，无关等待项可以照常登记。
  const work=listWork(db,scope)
  assert.equal(work.find(row=>row.id===a.id)?.status,'已撤回')
  assert.equal(work.find(row=>row.id===b.id)?.status,'已暂停')
  assert.equal(work.find(row=>row.title==='新增核对')?.status,'已暂停')
  assert.equal(work.find(row=>row.title==='独立整理')?.status,'等待中')
})

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {consume,initializeAuth,recoverAuth} from '../desktop/authRecords'
import {AuthService} from '../desktop/authService'
import {submitDocument} from '../desktop/document'
import {exitImpact,type ExitImpact} from '../desktop/exitImpact'
import {finishExport,reserveExport,type ExportChoice} from '../desktop/exportLedger'
import {projectSources} from '../desktop/inboxProjects'
import {members,revokePost,scopeOf,updatePost} from '../desktop/orgRecords'
import {directory} from '../desktop/projectIndex'
import {interrupt,sample as signal} from '../desktop/queueFacts'
import {setCapacity} from '../desktop/queueMeter'
import {atomic,enqueue,itemOf,items} from '../desktop/queueRecords'
import {claim,recoverQueue,startFact} from '../desktop/queueSchedule'
import {questionSource} from '../desktop/queueSource'
import {arm} from '../desktop/queueState'
import {Records} from '../desktop/records'
import {acceptDocument} from '../desktop/review'
import {initializeReview} from '../desktop/reviewRecords'
import {ReviewService} from '../desktop/reviewService'
import {simulateStep} from '../desktop/step'
import {cancelAuthChange,recordAuthChange,seedAuth} from './authFixture'
import {briefFixture,freshRecords} from './briefFixture'
import {finish,setup} from './documentFixture'
import {seedReview} from './reviewFixture'

const empty:ExitImpact={reserved:0,running:0,stopping:0,queued:0,paused:0,unknown:0,
  decisions:0,approvals:0,operations:0,unknownOperations:0,exports:0}

/** 模拟打开清单再取消一次。严格比较返回字段和总写入次数，不能用第二次查询清理第一次的副作用。 */
function expectImpact(records:Records,expected:Partial<ExitImpact>) {
  const changed=records.db.prepare('SELECT total_changes() AS n')
  const before=changed.get()!.n
  // 首次和再次查询都与同一基线比较。即使计数未变，也不能留下写入或未结束的事务。
  for (let i=0;i<2;i++) {
    assert.deepEqual(exitImpact(records),{...empty,...expected})
    assert.equal(records.db.isTransaction,false)
    assert.equal(changed.get()!.n,before)
  }
}

/** 只清理本例刚创建且身份未换的临时根，关闭所有连接后才能在 Windows 回收。 */
function cleanup(t:TestContext,root:string,records:Records,close?:()=>void) {
  const identity=directory(root).identity
  t.after(()=>{
    close?.()
    if (records.db.isOpen) records.db.close()
    // 同名目录可能已被替换。父目录和创建时记录的根身份都相符，才允许回收本例文件。
    assert.equal(realpathSync.native(dirname(root)),realpathSync.native(tmpdir()))
    assert.equal(directory(root).identity,identity)
    rmSync(root,{recursive:true,maxRetries:3})
  })
}

test('REC-01 个人任务按一份原决定计，确认导出但未收到回执只提示核实',async t=>{
  const data=setup(t),{records,address,root,confirmationId}=data
  cleanup(t,root,records)
  expectImpact(records,{queued:1})
  // 未开始的回执会让任务回到 ready。应回原决定核对，只有另一次显式领取才可真正重试。
  await simulateStep(records,address,data.claim,async ({attemptId,sessionId,turnId})=>({
    attemptId,sessionId,turnId,state:'not_started'
  }))
  expectImpact(records,{decisions:1})
  // 另签领取号执行一次模拟重试，后续验收仍沿用原任务的确认号。
  await finish({...data,claim:{...data.claim,claimId:randomUUID()}})
  const {version,deliveryId,digest}=submitDocument(records,address,confirmationId)
  // 此处调用模拟器只生成虚构任务的首版，待验收和文件导出各自需要用户决定。
  expectImpact(records,{decisions:1})
  const accepted=acceptDocument(records,address,confirmationId,{version,deliveryId,digest,requestId:randomUUID()})
  assert.ok(accepted.reviewId)
  expectImpact(records,{})
  // 只登记一次导出意图。未写目标文件，重看退出影响不得触发补写或误判成功。
  const choice:ExportChoice={op:'task.exportConfirm',...address,confirmationId,version,deliveryId,digest,
    requestId:randomUUID(),viewId:randomUUID(),revision:0,exportId:randomUUID()}
  const target={path:join(root,'仅登记.md'),parent:root,exists:false,size:0}
  atomic(records.db,()=>reserveExport(records,choice,accepted.reviewId!,target))
  expectImpact(records,{exports:1})
  // 用文件仍不存在证明查询没有补写。明确失败只结束导出待核实状态，不撤销此前的验收。
  assert.equal(existsSync(target.path),false)
  finishExport(records,choice,{state:'failed'})
  expectImpact(records,{})
})

test('REC-01 旧问答运行标记或定稿序号缺失均待核实，失权后不从旧任职取决定',t=>{
  const {records,root,input}=setup(t)
  cleanup(t,root,records)
  const {db}=records
  // 只在本次虚构库复现最后快照未保存及旧运行标记；不运行任何真实客户端。
  db.prepare('UPDATE chat_history SET requiredSeq=seq+1 WHERE attemptId=?').run(input.attemptId)
  expectImpact(records,{unknown:1,queued:1})
  db.prepare("UPDATE attempts SET state='running' WHERE id=?").run(input.attemptId)
  expectImpact(records,{unknown:1,queued:1})
  // 问答与派生任务共用原任职，撤权后两项都不能从历史关联重新计入。
  db.prepare("UPDATE posts SET active=0 WHERE bot='research'").run()
  expectImpact(records,{})
})

test('REC-01 同会话两条消息独立计数，启动预留、打断与重开待核实互斥',t=>{
  const records=freshRecords(t),{db}=records
  const scope=records.identity().scopeId,lane=randomUUID()
  expectImpact(records,{})
  // 两条虚构消息共用会话和唯一名额，第二条必须等待前序，不能与第一条合并成一项。
  const first=atomic(db,()=>{
    setCapacity(db,1,0)
    const item=enqueue(db,questionSource(db,scope,'虚构消息甲'),'虚构消息甲',lane)
    enqueue(db,questionSource(db,scope,'虚构消息乙'),'虚构消息乙',lane)
    arm(db,item)
    return item.id
  })
  // 只领取最早一项，第二条保持排队。队列占用、执行尝试、工作事件都不能增加回合数。
  expectImpact(records,{queued:2})
  const ticket=claim(db,itemOf(db,first))
  assert.ok(ticket)
  expectImpact(records,{reserved:1,queued:1})
  // 同一预留收到启动回执后只改变分类。若预留仍计入，会把首条消息算成两个回合。
  startFact(db,ticket,'started')
  expectImpact(records,{running:1,queued:1})
  // 请求打断没有结束凭证。恢复后仍保留原占用，未启动的同会话后续不得自动继续。
  atomic(db,()=>interrupt(db,itemOf(db,first)))
  expectImpact(records,{stopping:1,paused:1})
  recoverQueue(db)
  expectImpact(records,{unknown:1,paused:1})
  assert.equal(db.prepare("SELECT count(*) n FROM queue_calls WHERE state='started'").get()!.n,1)
})

test('REC-01 多范围同名任务按各自有效申请去重，不计外部等待与已保存的任期私稿',t=>{
  const {records,db,ids}=briefFixture(t)
  // 月度五项同任务申请加两个独立项目，一项验收，另有一个运行回合。
  expectImpact(records,{running:1,approvals:7,decisions:1})
  const scope=scopeOf(db,ids.audit)
  // 只撤掉月度任务的原任职，其他范围即使与它同名也应保留各自的申请。
  atomic(db,()=>revokePost(db,scope,scope.leadId!))
  expectImpact(records,{running:1,approvals:2,decisions:1})
})

/** 只在独立的新库内创建两份固定虚构原件。审批服务按原入口发起一次申请，调度回调只登记，不运行文件操作。 */
function sample(t:TestContext,review=false) {
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-exit-impact-'))
  const records=new Records(root,review?{delivery:true,initialize:initializeReview}:{approval:true,initialize:initializeAuth})
  const {db}=records,home=join(root,'虚构样本')
  let auth:AuthService|undefined
  cleanup(t,root,records,()=>auth?.close())
  // 两种包均不允许导出任务调用外部程序，复核场景只走登录内存用例。
  for (const name of ['前端','服务','小程序']) mkdirSync(join(home,name),{recursive:true})
  writeFileSync(join(home,'前端','导出模板.csv'),'姓名,电话,房间\n用户备注,保持,原样\n',{flag:'wx'})
  writeFileSync(join(home,'服务','字段约定.csv'),'姓名,房间,电话\n',{flag:'wx'})
  const target=review?seedReview(db,home):seedAuth(db,home)
  // 本次对照只验证审批与回执账本。即使已同意，也不让队列中的写入动作真正执行。
  const jobs:(()=>Promise<void>)[]=[]
  auth=new AuthService({db,home,owner:()=>target.scopeId,notify:()=>{},schedule:run=>jobs.push(run)})
  auth.seed(target)
  return {db,records,home,target,auth,jobs}
}

test('REC-01 同一回合单列待授权、待结果和未知操作，已领取无回执不能恢复旧授权',t=>{
  const {db,records,target,auth,jobs}=sample(t)
  expectImpact(records,{running:1,queued:1,approvals:1})
  const view=auth.handle({op:'read',target,requestId:randomUUID()}).desk!
  const approvalId=view.entries[0].approvalId
  // 按原项目、步骤和印记同意，检查本身不会代为决定或调用排队回调。
  const reply=auth.handle({op:'decide',target,requestId:randomUUID(),stamp:view.stamp,approvalId,allow:true,reason:''})
  assert.equal(reply.error,undefined)
  assert.equal(jobs.length,1)
  expectImpact(records,{running:1,queued:1,operations:1})
  // 独立登记领取后中断。缺结果只留一份待核实操作，不增加当前任务回合数。
  atomic(db,()=>consume(db,approvalId,new Date().toISOString()))
  expectImpact(records,{running:1,queued:1,operations:1})
  atomic(db,()=>recoverAuth(db))
  expectImpact(records,{running:1,queued:1,unknownOperations:1})
  // 即使损坏的终态标签改为成功，仍须有同一操作的完整独立回执。
  db.prepare("UPDATE auth_actions SET state='succeeded' WHERE id=?").run(approvalId)
  expectImpact(records,{running:1,queued:1,unknownOperations:1})
  assert.equal(jobs.length,1)
})

test('REC-01 记录一项补充冻结相关工作和下游，取消补充不复活已失效的许可',t=>{
  const {db,records,target}=sample(t)
  const draft=recordAuthChange(db,target)
  expectImpact(records,{unknown:1,paused:1,decisions:1})
  // 冻结后的停止回执只能结算旧尝试，仍只有原补充一项决定。审批和排队重试都不能因此重新出现。
  const running=items(db,target.scopeId).find(item=>item.step===target.stepId)!
  atomic(db,()=>signal(db,running,'stopped'))
  expectImpact(records,{paused:1,decisions:1})
  cancelAuthChange(db,target,draft)
  expectImpact(records,{paused:1})
})

/** 仅对本次模拟登录进行内存验证。按目标阶段逐步提交真实决定，保留同项目的独立导出申请作对照。 */
async function loginReview(t:TestContext,until:'submit'|'accept') {
  const {db,records,home,target:first}=sample(t,true)
  const scopeId=first.scopeId
  const row=db.prepare("SELECT taskId,planVersion FROM review_tasks WHERE scope=? AND kind='login'").get(scopeId)!
  const target={scopeId,taskId:String(row.taskId),version:Number(row.planVersion)}
  // 只调用本机内存登录测试及独立复核，真实 Git、短信或文件写入均不可用。
  const reviews=new ReviewService({db,home,git:'',owner:()=>scopeId,notify:()=>{}})
  t.after(()=>reviews.close())
  let view=(await reviews.handle({op:'read',target,requestId:randomUUID()})).desk!
  // 每次决定只用上一份回执上的最新印记，防止旧版操作被误当成本版提交或验收。
  for (const op of ['test','handoff','submit','accept'] as const) {
    const result=await reviews.handle({op,target,requestId:randomUUID(),stamp:view.stamp})
    assert.equal(result.error,undefined)
    view=result.desk!
    // 原版的停止记录属于历史，不能追加为新版决定。导出项目申请与登录验收互不替换。
    const counts=exitImpact(records)
    assert.equal(counts.approvals,1)
    assert.equal(counts.decisions,op==='submit'?1:0)
    if (op===until) break
  }
  /** 总览只取同项目、本任务的交付状态，不能拿另一个步骤的待批准提示替代。 */
  function pending() {
    return projectSources(db,scopeId).filter(row=>row.group==='pending'&&row.target.page==='work'&&
      row.target.taskId===target.taskId).map(row=>row.kind)
  }
  return {db,records,target,pending}
}

test('REC-01 登录复核仅在正式提交时增加一项决定，验收后仍保留导出原申请',async t=>{
  const {pending}=await loginReview(t,'accept')
  assert.deepEqual(pending(),[])
})

test('REC-01 复核者引擎改回原值不恢复原权限，退出和总览一起撤下本版验收',async t=>{
  const {db,records,target:{scopeId},pending}=await loginReview(t,'submit')
  assert.deepEqual(pending(),['accept'])
  const actor=members(db,scopeId).find(post=>post.name==='阿宁')!
  // 保留原任职、能力和目录，只经配置入口更换两次默认引擎。仅比较当前名字和引擎会漏掉失效的授权版本。
  assert.equal(actor.engine,'Antigravity')
  for (const engine of ['Codex',actor.engine] as const) {
    atomic(db,()=>updatePost(db,{op:'configure',scopeId,revision:scopeOf(db,scopeId).revision,requestId:randomUUID(),
      postId:actor.id,resources:actor.resources,skills:actor.skills,engine}))
  }
  // 同一项目的开发者仍有独立待批操作，不能因为验收失效就将整个项目清空。
  assert.equal(members(db,scopeId,actor.id)[0].permission,actor.permission+2)
  assert.deepEqual(pending(),[])
  expectImpact(records,{running:1,queued:1,approvals:1})
})

test('REC-01 已验收成果封存损坏，退出和总览都保留一项待核实，不重开验收',async t=>{
  const {db,records,target,pending}=await loginReview(t,'accept')
  // 只破坏本次虚构登录成果的原封存，保持原验收标签和步骤终态，以证明计数不能仅看阶段字段。
  const changed=db.prepare(`UPDATE review_versions SET seal='' WHERE scope=? AND taskId=? AND planVersion=?
    AND stage='accepted'`).run(target.scopeId,target.taskId,target.version)
  assert.equal(changed.changes,1)
  assert.deepEqual(pending(),['unknown'])
  expectImpact(records,{running:1,queued:1,approvals:1,decisions:1})
})

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {briefFacts} from '../desktop/briefFacts'
import {projectSources} from '../desktop/inboxProjects'
import {revokePost,scopeOf} from '../desktop/orgRecords'
import {atomic} from '../desktop/queueRecords'
import {freshEdition,handoff,testCurrent,verifyEvidence} from '../desktop/reviewEvidence'
import {runReviewStep} from '../desktop/reviewQueue'
import {binding,editions,saveEdition,type Evidence} from '../desktop/reviewRecords'
import {runReviewSession} from '../desktop/reviewSession'
import {reviewSummary} from '../desktop/reviewSummary'
import {plans,windowFor} from './authFixture'
import {loginSample as sample} from './reviewLoginHarness'

type Sample=ReturnType<typeof sample>

/** 测试真实领取开发和独立复核尝试并复查两份结果。只通过投影夹具存入阶段，不据此声明窗口中的提交操作通过。 */
function reviewed({db,target,source}:Sample){
  return atomic(db,()=>{
    const initial=editions(db,source).at(-1)!
    const {result:test,attemptId:testAttempt}=runReviewStep(db,target,'developer',()=>testCurrent(source,initial))
    const ready:Evidence={...initial,test,testAttempt,testStamp:initial.stamp,stage:'ready'}
    saveEdition(db,source,ready,initial)
    // 测试回执和独立复核由不同步骤各自产生，不能单凭步骤已完成将整项计为近期交付。
    const {result:session,attemptId}=runReviewStep(db,target,'reviewer',()=>runReviewSession(handoff(source,ready)))
    const next:Evidence={...ready,stage:'reviewed',session,attemptId}
    verifyEvidence(db,source,next)
    saveEdition(db,source,next,ready)
    return next
  })
}

/** 仅替代应用层提交和用户决定，按单一状态建立可复查投影。真实用户决定、双窗争用和交接由服务联测单独覆盖。 */
function stage({db,source}:Sample,prior:Evidence,next:Partial<Evidence>){
  const snapshot={...prior,...next}
  atomic(db,()=>saveEdition(db,source,snapshot,prior))
  return snapshot
}

/** 已复核的本轮样本进入待验收，但不推断本人已验收。 */
function submitted(test:Sample){
  return stage(test,reviewed(test),{stage:'submitted',submittedAt:new Date().toISOString()})
}

/** 在同一新库另建有独立草案的项目，用同名负责人检验定位和摘要隔离。既不绑定目录也不启动工作。 */
function siblingDraft({db}:Sample){
  const send=windowFor(db)
  const personal=send({op:'open'}).view!.scope
  const project=send({op:'project',scopeId:personal.id,revision:personal.revision,selection:[],
    name:'虚构仓储',botName:'小林',engine:'Codex',skills:['项目跟进']}).view!.scope
  // 确保另一项目确有可见待办，避免因空列表或未保存草案让跨项目检查无条件通过。
  const {submit,edit}=plans(send,project.id)
  const draft=submit({kind:'new',scopeId:project.id,entry:'project',body:'只在仓储项目核对箱数'}).model!
  const saved=edit(draft,{kind:'save',form:{...draft.form,acceptance:'仅核对虚构清单'}}).model!
  const rows=projectSources(db,project.id)
  assert.deepEqual(rows.map(row=>row.target),[{page:'plan',draftId:saved.draftId}])
  return {project,rows,draftId:saved.draftId}
}

for(const [label,raw] of [['记录截断','{'],['记录为空','null']] as const){
  for(const kind of ['绑定','成果'] as const){
    test('REVIEW-01 单项'+kind+label+'时隔离损坏范围，同项目审批及其他项目草案仍可查',t=>{
      const h=sample(t),{db,target,scopeId,inbox,source}=h
      const other=siblingDraft(h),current=submitted(h)
      const before=h.list(),prior=h.single('pending')
      assert.equal(prior.kind,'accept')
      // 只替换新库的一项正文，保留索引和旧印记。旧验收不可继续，其他决定的定位依据不应改变。
      const damaged=kind==='绑定'?
        db.prepare('UPDATE review_tasks SET binding=? WHERE scope=? AND taskId=? AND planVersion=?')
          .run(raw,scopeId,target.taskId,target.version):
        db.prepare('UPDATE review_versions SET record=? WHERE id=?').run(raw,current.id)
      assert.equal(damaged.changes,1)
      // 同一总览既有受影响的登录工作，也有有效的独立审批和异项目草案。解析异常不得打断整次读取。
      const unaffected=before.items.filter(item=>item.key!==prior.key)
      assert.equal(unaffected.length,2)
      const visible=h.list().items
      assert.deepEqual(visible.filter(item=>item.anchor?.id!==source.reviewer),unaffected)
      assert.deepEqual(projectSources(db,other.project.id),other.rows)
      // 持久记录损坏不会创建决定回执。旧通知不得复活，亦不能定位到另一任务或透出原始解析错误。
      const ref={key:prior.key,stamp:prior.stamp}
      assert.equal(inbox.handle({kind:'locate',ref}).location?.state,'expired')
      assert.throws(()=>inbox.destination(scopeId,ref),/REVISION_CONFLICT/)
      if(kind==='绑定'){
        // 身份无法确认时撤下整项，不能再以排队历史推断用户仍有权看到交付。
        assert.throws(()=>binding(db,target),{message:'SCOPE_DENIED'})
        assert.equal(reviewSummary(db,target),undefined)
        assert.deepEqual(visible,unaffected)
      }else{
        // 原任职与交付归属仍可确认，只保留本人的待核实入口，不能批准或补发。
        assert.throws(()=>editions(db,source),{message:'OUTCOME_UNKNOWN'})
        assert.equal(reviewSummary(db,target)?.stage,'unknown')
        assert.equal(h.single('pending').kind,'unknown')
      }
    })
  }
}

for(const loss of ['开发测试终态缺失','复核终态缺失','成果封存破坏'] as const){
  test('REVIEW-01 已提交后'+loss+'，旧验收入口失效，仅原项目保留待核实',t=>{
    const h=sample(t),{db,source,target,scopeId,inbox}=h
    const other=siblingDraft(h)
    const current=submitted(h),prior=h.single('pending')
    assert.ok(current.testAttempt&&current.attemptId&&current.session)
    assert.equal(prior.kind,'accept')
    assert.equal(reviewSummary(db,target)?.stage,'submitted')
    // 夹具保存已提交状态后只破坏一处凭据。保留步骤完成状态，验证不能据此补推缺失的执行事实。
    const attempt=loss==='开发测试终态缺失'?current.testAttempt:current.attemptId
    const fault=loss==='成果封存破坏'?
      db.prepare("UPDATE review_versions SET seal='' WHERE id=?").run(current.id):
      db.prepare("UPDATE queue_attempts SET endedAt=NULL WHERE id=? AND state='done'").run(attempt)
    assert.equal(fault.changes,1)
    // 同一取证号必须换成待核实。旧通知只能提示过期，既不能跳到新的决定也不能给出验收结果。
    const ref={key:prior.key,stamp:prior.stamp}
    assert.equal(inbox.handle({kind:'locate',ref}).location?.state,'expired')
    assert.throws(()=>inbox.destination(scopeId,ref),/REVISION_CONFLICT/)
    assert.equal(reviewSummary(db,target)?.stage,'unknown')
    const row=h.single('pending'),view=h.list()
    // 旧待验收和新待核实不并列；另有一份独立审批和仓储草案，连续刷新不增发通知。
    assert.deepEqual([row.kind,row.scopeId,view.pending],['unknown',scopeId,3])
    assert.match(row.reason,/证据不完整/)
    assert.notEqual(row.stamp,prior.stamp)
    assert.ok(!view.notices.some(item=>item.stamp===prior.stamp))
    assert.equal(view.notices.filter(item=>item.stamp===row.stamp).length,1)
    // 主会话有权汇总两个项目，但单项不能携带另一项目资料或原始回执，也不能借同名任职跨范围跳转。
    assert.deepEqual(inbox.destination(scopeId,row),{page:'work',taskId:target.taskId,stepId:source.reviewer})
    assert.throws(()=>inbox.destination(other.project.id,row),/REVISION_CONFLICT/)
    assert.deepEqual(projectSources(db,other.project.id),other.rows)
    const rendered=JSON.stringify(row)
    for(const value of [other.project.name,other.project.id,other.draftId,current.session.receiptId,current.testAttempt])
      assert.ok(!rendered.includes(value))
  })
}

test('REVIEW-01 从待测试到正式提交只在原步骤出现一次，首步另一份待批独立保留',t=>{
  const h=sample(t)
  const {scopeId,source,first,list,single,inbox,org,target}=h
  assert.equal(list().pending,1)
  assert.deepEqual(list().items.map(item=>item.anchor?.id),[first.stepId])
  assert.match(single('running').reason,/等待本版测试/)
  const evidence=reviewed(h)
  // 即便两步均已结束，提交前仍不接受整项验收，原队列不得并列给出近期交付。
  assert.match(single('running').reason,/尚未提交验收/)
  assert.equal(list('recent').total,0)
  const submitted=stage(h,evidence,{stage:'submitted',submittedAt:new Date().toISOString()})
  const row=single('pending'),view=list()
  assert.deepEqual([row.kind,view.pending,view.notices.length],['accept',2,2])
  assert.deepEqual(row.anchor,{kind:'work',id:source.reviewer,revision:target.version})
  // 同一条通知多次读取和已读不改变实际待办。重新进入原项目只定位，不再次确认版号或消费调用。
  const ref={key:row.key,stamp:row.stamp}
  assert.deepEqual(inbox.destination(scopeId,ref),{page:'work',taskId:target.taskId,stepId:source.reviewer})
  inbox.handle({kind:'seen',refs:[ref]})
  assert.deepEqual([list().pending,list().notices.length],[2,1])
  const open=org.handle({op:'visit',targetId:scopeId,requestId:randomUUID(),origin:ref})
  assert.equal(open.view?.cards.find(card=>card.taskId===target.taskId)?.review?.id,submitted.id)
  // 源任务、聊天和执行证据都只用于独立复核，列表没有回执、测试观察、输入或程序详情。
  const rendered=JSON.stringify(view)
  for(const secret of [evidence.session!.receiptId,evidence.session!.sessionId,evidence.test!.attemptId,
    '重发后旧码失效','用户备注','导出模板.csv','仅按当前要求'])assert.ok(!rendered.includes(secret))
  assert.equal(single('pending').stamp,row.stamp)
})

test('REVIEW-01 验收决定只进近期，原待办与下一项均不能重新指向已处理版本',t=>{
  const h=sample(t)
  const current=submitted(h)
  const old=h.single('pending')
  stage(h,current,{stage:'accepted',decidedAt:new Date().toISOString()})
  // 本人验收后仍能从近期找到原工作，不能用之前的待办按钮代为打开它。
  assert.equal(h.list().pending,1)
  const recent=h.single('recent')
  assert.equal(recent.kind,'recent')
  assert.notEqual(old.key,recent.key)
  assert.throws(()=>h.inbox.destination(h.scopeId,old),/REVISION_CONFLICT/)
  const next=h.inbox.handle({kind:'next',after:old}).location
  assert.ok(next?.state==='live'&&next.target.page==='work'&&next.target.stepId===h.first.stepId)
  assert.ok(!briefFacts(h.db,h.scopeId).facts.some(row=>row.taskId===h.target.taskId))
})

test('REVIEW-01 同版重取证据会撤下旧通知，不能按相同任务和成果版号继续打开',t=>{
  const h=sample(t)
  const current=submitted(h)
  const stale=stage(h,current,{stage:'stale',reason:'本轮虚构输入变化'})
  const prior=h.single('pending')
  // 仅模拟同版重新取证的记录，不运行另一轮检查。任务编号和版号相同，但取证身份必须独立。
  const next=freshEdition(h.source,stale.version)
  atomic(h.db,()=>saveEdition(h.db,h.source,next))
  assert.notEqual(stale.id,next.id)
  assert.equal(h.single('running').title,prior.title)
  assert.throws(()=>h.inbox.destination(h.scopeId,prior),/REVISION_CONFLICT/)
  assert.ok(!h.list().notices.some(note=>note.key===prior.key))
})

for(const [state,kind,label] of [['submitted','accept','已提交'],['returned','answer','已退回'],['stale','unknown','来源失效']] as const){
  test('REVIEW-01 '+label+'只有一份等本人处理的摘要，复核者失权后不回退到历史队列',t=>{
    const h=sample(t)
    const pending=submitted(h),prior=h.single('pending')
    if(state!=='submitted'){
      stage(h,pending,{stage:state,decidedAt:new Date().toISOString(),reason:'测试中的虚构意见'})
      assert.throws(()=>h.inbox.destination(h.scopeId,prior),/REVISION_CONFLICT/)
    }
    // 总览按整份任务授权查看，简报只取得等待方、类别和受控引用。拒绝理由不能进入摘要。
    const row=h.single('pending')
    assert.equal(row.kind,kind)
    assert.ok(!JSON.stringify(row).includes('测试中的虚构意见'))
    const facts=briefFacts(h.db,h.scopeId).facts.filter(row=>row.taskId===h.target.taskId)
    assert.deepEqual(facts.map(item=>[item.kind,item.waiter,item.blocker]),[[kind,'user',kind]])
    // 撤销真实任职后保留历史，旧定位和原队列均不得为用户签发同一任务的可见入口。
    atomic(h.db,()=>revokePost(h.db,scopeOf(h.db,h.scopeId),h.source.reviewerPost))
    assert.throws(()=>h.inbox.destination(h.scopeId,row),/REVISION_CONFLICT/)
    assert.ok(!projectSources(h.db,h.scopeId).some(item=>'taskId' in item.target&&item.target.taskId===h.target.taskId))
    assert.ok(!briefFacts(h.db,h.scopeId).facts.some(item=>item.taskId===h.target.taskId))
  })
}

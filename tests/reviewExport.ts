import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'
import {test} from 'node:test'
import {scopeOf} from '../desktop/orgRecords'
import {taskCards} from '../desktop/leadTasks'
import {meterView} from '../desktop/queueMeter'
import {exportExample} from '../desktop/reviewChecks'
import {binding,editions} from '../desktop/reviewRecords'
import type {ReviewAction,ReviewDesk} from '../shared/review'
import {after,decide,desk,prior} from './authHarness'
import {checked,command,exportHarness,options} from './reviewExportHarness'

type Harness=ReturnType<typeof exportHarness>

/** 只统计本次导出任务的实际尝试及当前占用。并列的登录样例不能给指定版本多补一次调用。 */
function usage(h:Harness) {
  const {scopeId,taskId}=h.target
  const {used,held,occupied}=meterView(h.db,scopeId,taskId)
  return [used,held,occupied]
}

/** 重发完全相同的请求只读原账本。执行后再从原服务查询，确认同一编号没有生成另一份回执或额外尝试。 */
async function once(h:Harness,view:ReviewDesk,op:ReviewAction,value?:string) {
  const cmd=command(view,op,value)
  const current=checked(await h.send(cmd))
  const used=usage(h)
  assert.deepEqual(checked(await h.send(cmd)),current)
  assert.deepEqual(usage(h),used)
  assert.equal(h.db.prepare('SELECT count(*) n FROM review_events WHERE requestId=?').get(cmd.requestId)?.n,1)
  return current
}

/** 即使使用真实版本和核对号也不能越过前序决定。每次拒绝后继续对照同一页，避免误把旧按钮当新请求。 */
async function blocked(h:Harness,view:ReviewDesk,ops:ReviewAction[]) {
  for (const op of ops) {
    const result=await h.send(command(view,op,op==='resolve'?'02':undefined))
    assert.equal(result.error,'REVISION_CONFLICT')
    assert.equal(result.desk,undefined)
  }
  assert.deepEqual(await h.read(),view)
}

/** 从前端写入、命令实际结果一路核对到独立首版交接。对照原 Git 基准与工作区，已有备注不归入复核正文。 */
async function submitFirst(h:Harness) {
  const {target,source}=h
  const auth=await h.approve()
  const [write,check]=auth.entries
  assert.equal(check.originalReceiptId,write.receiptId)
  assert.equal(check.version,write.resultVersion)
  assert.equal(readFileSync(h.file,'utf8'),after)
  assert.equal(readFileSync(h.other,'utf8'),'姓名,房间,电话\n')
  // 只有两份真实回执都落账，首版才可准备。完成开发占用不等于复核或整体验收。
  const initial=await h.read()
  assert.deepEqual(initial.available,['prepare'])
  const ready=await once(h,initial,'prepare')
  assert.deepEqual(usage(h),[1,0,0])
  const [first]=ready.versions
  assert.deepEqual([first.stage,first.test?.source,first.test?.attemptId],['ready','approved',check.receiptId])
  assert.deepEqual(first.test?.checks,[{title:'导出列顺序',passed:true,observed:check.output}])
  assert.deepEqual([first.test?.startedAt,first.test?.finishedAt],[check.startedAt,check.finishedAt])
  assert.deepEqual(first.files.map(item=>item.content),[write.patch,'姓名,房间,电话'])
  assert.deepEqual(first.files.map(item=>item.base),[h.front,h.service].map(root=>h.run(root,'rev-parse','HEAD').trim()))
  assert.ok(first.excluded.some(text=>text.includes('用户备注')))
  assert.equal(first.session,undefined)
  await blocked(h,ready,['submit','accept'])
  // 独立尝试收件仅有本版输入，不能代替用户接受。原列顺序检查没有执行第二版的空房间号用例。
  const reviewed=await once(h,ready,'handoff')
  const session=reviewed.versions[0].session!
  assert.ok(session.passed)
  assert.match(reviewed.versions[0].unverified.join(' '),/未运行空房间号/)
  assert.doesNotMatch(JSON.stringify([first.files,session]),/用户备注|保持,原样|空房间号用例\.csv|商城研发|模拟登录/)
  assert.notEqual(source.developerPost,source.reviewerPost)
  assert.deepEqual(usage(h),[2,0,0])
  const submitted=await once(h,reviewed,'submit')
  assert.deepEqual(submitted.target,target)
  assert.equal(submitted.versions[0].stage,'submitted')
  assert.equal(submitted.versions[0].decidedAt,undefined)
  return submitted
}

/** 只补用户提供的用例并准备第二版。核对已有反馈的编号和复核输入，缺少本版测试时不得关闭单项。 */
async function nextEdition(h:Harness,submitted:ReviewDesk) {
  const returned=await once(h,submitted,'return','请分别核对两项，原讨论内容不随交接发送。')
  assert.equal(returned.versions[0].stage,'returned')
  assert.match(returned.versions[0].reason!,/01.*电话.*02.*房间号/)
  assert.equal((await h.send(command(submitted,'accept'))).error,'REVISION_CONFLICT')
  writeFileSync(h.extra,exportExample,{flag:'wx'})
  const current=await once(h,returned,'prepare')
  const [old,next]=current.versions
  assert.deepEqual(old,returned.versions[0])
  assert.deepEqual([current.target,current.owner,current.reviewer],[submitted.target,submitted.owner,submitted.reviewer])
  assert.notEqual(next.stamp,old.stamp)
  assert.deepEqual([next.version,next.stage,next.test,next.session],[2,'testing',undefined,undefined])
  assert.deepEqual(next.files.map(file=>file.path),['导出模板.csv','空房间号用例.csv','字段约定.csv'])
  assert.equal(next.files[1].content,exportExample)
  assert.match(next.inputs.join(' '),/空房间号.*测试记录尚缺/)
  assert.match(next.excluded.join(' '),/原会话|开发会话/)
  assert.match(next.issues[1].reply,/未运行/)
  assert.deepEqual(next.issues.map(row=>[row.item,row.verified,row.resolvedAt]),[['01',false,undefined],['02',false,undefined]])
  // 第一版命令回执和复核仍可回看，却不能代替第二版缺失的测试，也不能直接核实或提交。
  await blocked(h,current,['handoff','resolve','submit','accept'])
  assert.deepEqual(usage(h),[2,0,0])
  return current
}

test('REVIEW-01 两次实际批准、首版退回、第二版补测与独立复核，一次只解决一项，最后本人单独验收',options,async t=>{
  const h=exportHarness(t)
  const pending=await nextEdition(h,await submitFirst(h))
  const tested=await once(h,pending,'test')
  const {test:run,issues}=tested.versions[1]
  assert.deepEqual(usage(h),[3,0,0])
  assert.equal(run?.source,'memory')
  assert.notEqual(run?.attemptId,pending.versions[0].test?.attemptId)
  assert.deepEqual(run?.checks.map(row=>[row.title,row.passed]),[['导出列顺序',true],['空房间号',true]])
  assert.match(run!.checks[1].observed,/空值.*第三列/)
  assert.ok(issues.every(issue=>!issue.verified&&!issue.resolvedAt))
  await blocked(h,tested,['resolve','submit','accept'])
  // 新复核使用新的会话、收件和调用证据。退回意见与原工作区已有内容均不在独立复核输入中。
  const reviewed=await once(h,tested,'handoff')
  const [old,next]=reviewed.versions
  assert.ok(next.session?.passed)
  assert.notEqual(next.session.sessionId,old.session?.sessionId)
  assert.notEqual(next.session.inputStamp,old.session?.inputStamp)
  assert.notEqual(next.session.receiptId,old.session?.receiptId)
  assert.match(next.session.seen.join(' '),/空房间号用例\.csv/)
  assert.doesNotMatch(JSON.stringify(next.session),/原讨论内容|保持,原样|商城研发|模拟登录/)
  assert.deepEqual(usage(h),[4,0,0])
  assert.ok(next.issues.every(issue=>issue.verified&&!issue.resolvedAt))
  // 逐项决定与提交、验收使用不同凭据。同一请求换成另一个意见编号必须拒绝。
  const decideOne=command(reviewed,'resolve','01')
  const one=checked(await h.send(decideOne))
  assert.deepEqual(checked(await h.send(decideOne)),one)
  assert.equal((await h.send({...decideOne,item:'02'})).error,'REQUEST_CONFLICT')
  assert.deepEqual(one.versions[1].issues.map(row=>!!row.resolvedAt),[true,false])
  assert.equal((await h.send(command(one,'resolve','01'))).error,'REVISION_CONFLICT')
  await blocked(h,one,['submit','accept'])
  const both=await once(h,one,'resolve','02')
  assert.deepEqual(both.available,['submit'])
  assert.ok(both.versions[1].issues.every(issue=>issue.resolvedAt))
  const submitted=await once(h,both,'submit')
  assert.equal(submitted.versions[1].decidedAt,undefined)
  const complete=await once(h,submitted,'accept')
  assert.equal(complete.versions[1].stage,'accepted')
  assert.ok(complete.versions[1].decidedAt)
  // 首版命令事实仍有入口，但不能在已接受的第二版旁提示用户尚未验收。
  const card=taskCards(h.db,h.target.scopeId).find(item=>item.taskId===h.target.taskId)!
  assert.equal(card.review?.stage,'accepted')
  assert.equal(card.steps[0].approval,'命令成功')
  assert.doesNotMatch(card.steps.map(step=>step.reason).join(' '),/尚未验收|仍需独立复核/)
  assert.deepEqual(complete.available,[])
  assert.deepEqual(complete.versions[0],old)
  // 跨版重查原请求只返回当前记录。独立收件和重送都不能新增任务、批准、调用或改派。
  assert.deepEqual(checked(await h.send(decideOne)),complete)
  assert.deepEqual(binding(h.db,h.target),h.source)
  assert.equal(editions(h.db,h.source).length,2)
  assert.equal(h.db.prepare('SELECT count(*) n FROM auth_results').get()?.n,2)
  assert.equal(h.db.prepare('SELECT count(*) n FROM review_events').get()?.n,11)
  assert.deepEqual(usage(h),[4,0,0])
  assert.equal(readFileSync(h.file,'utf8'),after)
})

test('REVIEW-01 未答复、拒绝写入或命令、待撤销及已经撤销都不能准备首版',options,async t=>{
  const h=exportHarness(t)
  await blocked(h,await h.read(),['prepare'])
  const rejected=desk(h.auth.handle(decide(h.approval(),false,'先保留原列')))
  assert.equal(rejected.entries[0].state,'denied')
  assert.equal(readFileSync(h.file,'utf8'),prior)
  await blocked(h,await h.read(),['prepare'])
  await h.execute(h.propose('write'))
  const denied=desk(h.auth.handle(decide(h.propose('command'),false,'尚未批准核对')))
  assert.equal(denied.entries.at(-1)?.state,'denied')
  assert.equal(readFileSync(h.file,'utf8'),after)
  await blocked(h,await h.read(),['prepare'])
  // 独立重提检查成功后暂时具备取证资格。另提撤销就必须使旧准备按钮失效，不能抢先结束原回合。
  await h.execute(h.propose('command'))
  const allowed=await h.read()
  assert.deepEqual(allowed.available,['prepare'])
  const undo=h.propose('undo')
  assert.equal((await h.send(command(allowed,'prepare'))).error,'REVISION_CONFLICT')
  await blocked(h,await h.read(),['prepare'])
  await h.execute(undo)
  assert.equal(readFileSync(h.file,'utf8'),prior)
  await blocked(h,await h.read(),['prepare'])
  assert.deepEqual(editions(h.db,h.source),[])
  assert.deepEqual(usage(h),[1,0,1])
})

for (const mode of ['移除','伪造'] as const) {
  test('REVIEW-01 本轮模拟'+mode+'命令回执后，已提交版本也不能凭旧成功标签验收',options,async t=>{
    const h=exportHarness(t),submitted=await h.v1()
    const receipt=submitted.versions[0].test!.attemptId
    // 仅破坏本轮新库中已获真实回执的那一行，其余申请和用户决定保留，模拟不完整证据。
    const fault=mode==='移除'?'DELETE FROM auth_results WHERE id=?':
      "UPDATE auth_results SET result=json_set(result,'$.exitCode',9) WHERE id=?"
    assert.equal(h.db.prepare(fault).run(receipt).changes,1)
    const reply=await h.send(command(submitted,'accept'))
    assert.equal(reply.error,'OUTCOME_UNKNOWN')
    assert.equal(reply.desk,undefined)
    assert.equal(editions(h.db,h.source)[0].stage,'submitted')
    assert.equal(h.db.prepare("SELECT count(*) n FROM review_events WHERE op='accept'").get()?.n,0)
    assert.deepEqual(usage(h),[2,0,0])
  })
}

for (const mode of ['离开原项目','撤销复核任职'] as const) {
  test('REVIEW-01 异步准备期间'+mode+'，不落入另一窗口也不提前结束开发',options,async t=>{
    const h=exportHarness(t)
    await h.approve()
    const {scopeId}=h.target
    const pending=h.send(command(await h.read(),'prepare'))
    // 已经启动第一次只读 Git 查询，在响应交回前改变窗口或组织事实，不依赖固定延迟。
    if (mode==='离开原项目') {
      assert.equal(h.auth.handle({op:'leave',scopeId,requestId:randomUUID()}).error,undefined)
    } else {
      const target={postId:h.source.reviewerPost}
      const common={scopeId,target,revision:scopeOf(h.db,scopeId).revision}
      const reviewId=h.windows[1].handle({...common,op:'impact',requestId:randomUUID()}).reviewId
      assert.ok(reviewId)
      assert.equal(h.windows[1].handle({...common,op:'remove',requestId:randomUUID(),reviewId}).error,undefined)
    }
    const result=await pending
    assert.equal(result.error,'SCOPE_DENIED')
    assert.equal(result.desk,undefined)
    assert.deepEqual(editions(h.db,h.source),[])
    assert.deepEqual(usage(h),[1,0,1])
  })
}

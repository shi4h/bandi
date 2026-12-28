import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {appendFileSync,readFileSync,utimesSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {meterView} from '../desktop/queueMeter'
import {exportExample} from '../desktop/reviewChecks'
import {binding,editions} from '../desktop/reviewRecords'
import {command,exportHarness,options,type checked} from './reviewExportHarness'

type Harness=ReturnType<typeof exportHarness>
type Page=ReturnType<typeof checked>

/** 核对原任务本身的用量，不把登录的历史尝试计入导出过程，双窗抢答也不能多占一次。 */
function used(h:Harness) {
  return meterView(h.db,h.target.scopeId,h.target.taskId).used
}

/** 每一次答复的前提由两个独立窗口各自从原任务取得。只允许一条落账，失败方不能留下操作副作用。 */
async function race(h:Harness,view:Page,op:'prepare'|'test'|'handoff'|'submit'|'accept') {
  const other=await h.read(true)
  assert.notEqual(other.stamp,view.stamp)
  const results=await Promise.all([h.send(command(view,op)),h.send(command(other,op),true)])
  const won=results.filter(item=>item.desk)
  assert.equal(won.length,1)
  assert.equal(results.find(item=>!item.desk)?.error,'REVISION_CONFLICT')
  return h.read()
}

test('REVIEW-01 取得真实命令回执后模板按原字节重存，不能凭旧依据准备首版或重复运行',options,async t=>{
  const h=exportHarness(t)
  await h.approve()
  const previous=await h.read(),same=readFileSync(h.file)
  assert.deepEqual(previous.available,['prepare'])
  // 仅触碰本轮新建的虚构文件。指定不同的修改时间，避免同一时钟刻度下重存导致结果偶然。
  writeFileSync(h.file,same)
  utimesSync(h.file,1700000000,1700000000)
  const current=await h.read()
  assert.deepEqual(current.available,[])
  assert.match(current.notice,/原件或测试条件已变化.*旧回执不能用于准备首版/)
  // 旧页已经收到过准备资格，故同时验证服务端拒绝，不能只靠界面隐藏按钮。
  assert.equal((await h.send(command(previous,'prepare'))).error,'REVISION_CONFLICT')
  assert.deepEqual(editions(h.db,h.source),[])
  assert.equal(h.db.prepare('SELECT count(*) n FROM auth_results').get()?.n,2)
  assert.deepEqual(readFileSync(h.file),same)
  assert.equal(used(h),1)
})

test('REVIEW-01 双窗同时组装和独立复核只产生一个版本及一次消费，重开不丢失原验收',options,async t=>{
  const h=exportHarness(t)
  await h.approve()
  const prepared=await race(h,await h.read(),'prepare')
  const reviewed=await race(h,prepared,'handoff')
  const submitted=await race(h,reviewed,'submit')
  const accepted=await race(h,submitted,'accept')
  assert.deepEqual(accepted.available,[])
  assert.equal(accepted.versions.length,1)
  assert.equal(used(h),2)
  // 重开绑定新的窗口，不能使用未送达的旧按钮再答复。后续文件变化也不改写已接受的历史版本。
  h.reopen()
  appendFileSync(h.file,'新一轮,用户,记录\n')
  const reopened=await h.read()
  assert.notEqual(reopened.stamp,accepted.stamp)
  assert.deepEqual(reopened.versions,accepted.versions)
  assert.equal((await h.send(command(submitted,'return','过期退回'))).error,'REVISION_CONFLICT')
  assert.equal(used(h),2)
})

test('REVIEW-01 服务端基线变化使待验收失效，重取后必须实测再交接，旧凭据仍可比较',options,async t=>{
  const h=exportHarness(t)
  const first=await h.v1()
  const original=first.versions[0]
  // 即使工作区字节完全不变，新基线也不能偷用旧的验收或测试结论。
  h.run(h.service,'commit','--allow-empty','-m','虚构服务约定基线修订')
  const late=await h.send(command(first,'accept'))
  assert.equal(late.error,'REVISION_CONFLICT')
  const stale=await h.read()
  assert.deepEqual(stale.available,['rebase'])
  assert.equal(stale.versions[0].stage,'stale')
  const next=await h.act('rebase')
  const [old,current]=next.versions
  assert.equal(old.session!.receiptId,original.session!.receiptId)
  assert.equal(current.version,1)
  assert.notEqual(current.id,old.id)
  assert.equal(current.test,undefined)
  assert.notEqual(current.files[1].base,old.files[1].base)
  assert.equal(current.files[0].version,old.files[0].version)
  // 重测在本机内存执行，外部命令次数不增加，验收和复核仍走两个独立的决定。
  const tested=await race(h,next,'test')
  assert.equal(tested.versions[1].test?.source,'memory')
  assert.match(next.notice,/请重新测试列顺序/)
  assert.equal(tested.notice,'')
  assert.match(tested.versions[1].summary,/重新取证原因.*服务基线或检出/)
  await h.act('handoff')
  await h.act('submit')
  assert.equal((await h.act('accept')).versions[1].stage,'accepted')
  assert.equal(used(h),4)
  assert.equal(h.db.prepare('SELECT count(*) n FROM auth_results').get()?.n,2)
})

test('REVIEW-01 第二版逐项核对后用例重新编辑，重开保留旧决定，新版不移植旧测试与核对',options,async t=>{
  const h=exportHarness(t)
  await h.v2()
  await h.act('test')
  await h.act('handoff')
  await h.act('resolve','01')
  const both=await h.act('resolve','02')
  // 文件编辑和复原都在虚构用户目录，复核服务没有权限替用户写回原内容。
  appendFileSync(h.extra,'未授权的新增行\n')
  h.review.sweep(h.target.scopeId)
  assert.equal((await h.send(command(both,'submit'))).error,'REVISION_CONFLICT')
  assert.equal((await h.send(command(await h.read(),'rebase'))).error,'SOURCE_CHANGED')
  assert.ok(readFileSync(h.extra,'utf8').endsWith('未授权的新增行\n'))
  writeFileSync(h.extra,exportExample)
  h.reopen()
  const refreshed=await h.act('rebase')
  const [v1,prior,current]=refreshed.versions
  assert.deepEqual([v1.stage,prior.stage,current.stage],['returned','stale','testing'])
  assert.ok(prior.issues.every(item=>item.resolvedAt))
  assert.ok(current.issues.every(item=>!item.resolvedAt&&!item.verified))
  assert.match(refreshed.notice,/空房间号用例/)
  assert.equal(current.test,undefined)
  assert.equal(current.session,undefined)
  // 新证据必须由新尝试产生；逐项通过之前伪造整版提交仍会失败。
  await h.act('test')
  const reviewed=await h.act('handoff')
  assert.equal(reviewed.notice,'')
  assert.match(reviewed.versions[2].summary,/重新取证原因.*空房间号用例/)
  assert.notEqual(reviewed.versions[2].session?.sessionId,prior.session?.sessionId)
  assert.equal((await h.send(command(reviewed,'submit'))).error,'REVISION_CONFLICT')
  await h.act('resolve','02')
  await h.act('resolve','01')
  await h.act('submit')
  const final=await h.act('accept')
  assert.equal(final.versions[2].version,2)
  assert.equal(used(h),6)
})

test('REVIEW-01 用户未选文件变化不作废当前交付，模板其他行变化则禁止复核和自动还原',options,async t=>{
  const h=exportHarness(t)
  const waiting=await h.v2()
  writeFileSync(join(h.front,'旁支说明.txt'),'旁支文字不得交接',{flag:'wx'})
  const view=await h.read()
  assert.equal(view.stamp,waiting.stamp)
  assert.doesNotMatch(JSON.stringify(view),/旁支文字|用户备注,保持,原样/)
  const ready=await h.act('test')
  appendFileSync(h.file,'其他,新增,事实\n')
  assert.equal((await h.send(command(ready,'handoff'))).error,'REVISION_CONFLICT')
  assert.deepEqual((await h.read()).available,['rebase'])
  assert.equal(used(h),3)
  assert.ok(readFileSync(h.file,'utf8').endsWith('其他,新增,事实\n'))
})

test('REVIEW-01 换窗或退回总览后旧印记不能决定，已经入账的复核重送不再另起尝试',options,async t=>{
  const h=exportHarness(t)
  const source=await h.v2()
  const message=command(source,'test')
  assert.equal((await h.send(message,true)).error,'REVISION_CONFLICT')
  const reply=h.auth.handle({op:'leave',scopeId:h.target.scopeId,requestId:randomUUID()})
  assert.equal(reply.error,undefined)
  assert.equal((await h.send(message)).error,'SCOPE_DENIED')
  const tested=await h.act('test',undefined,true)
  const post=command(tested,'handoff')
  const first=await h.send(post,true)
  assert.equal(first.desk?.versions[1].stage,'reviewed')
  // 模拟用户未看到第一次回执。跨启动重新查询不得形成另一份出账，异义请求号必须拒绝。
  h.reopen()
  const second=await h.send(post,true)
  assert.deepEqual(first.desk?.versions,second.desk?.versions)
  assert.equal((await h.send({...post,op:'submit'},true)).error,'REQUEST_CONFLICT')
  assert.equal(used(h),4)
})

test('REVIEW-01 提交回执保存失败整笔回滚，缺开发或复核计量时不得验收',options,async t=>{
  const h=exportHarness(t)
  await h.approve()
  await h.act('prepare')
  // 仅本例新库在最后的决定流水处注入失败。收件、会话、计量和成果必须同进同退。
  h.db.exec(`CREATE TEMP TRIGGER reject_decision BEFORE INSERT ON review_events WHEN NEW.op='handoff'
    BEGIN SELECT RAISE(ABORT,'本例登记中断'); END`)
  const pending=await h.read()
  assert.equal((await h.send(command(pending,'handoff'))).error,'OUTCOME_UNKNOWN')
  assert.equal((await h.read()).stamp,pending.stamp)
  assert.equal(used(h),1)
  h.db.exec('DROP TRIGGER temp.reject_decision')
  await h.act('handoff')
  const ready=await h.act('submit')
  const [item]=editions(h.db,binding(h.db,h.target))
  // 只给虚构尝试模拟凭证丢失，不能拿复核结果或界面快照为缺失的执行收尾。
  h.db.prepare('DELETE FROM queue_calls WHERE attemptId=?').run(item.attemptId!)
  assert.equal((await h.send(command(ready,'accept'))).error,'OUTCOME_UNKNOWN')
  assert.equal(h.db.prepare("SELECT count(*) n FROM review_events WHERE op='accept'").get()?.n,0)
})

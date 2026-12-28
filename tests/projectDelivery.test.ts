import {ProviderInstances} from '../desktop/providers/registry'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'
import {Socket} from 'node:net'
import {test} from 'node:test'
import {history} from '../desktop/authRecords'
import {projectReturn as deliveryReason} from '../shared/review'
import {meterView} from '../desktop/queueMeter'
import {items} from '../desktop/queueRecords'
import {isIsolatedProject,isolateProject} from '../desktop/queueState'
import {Records} from '../desktop/records'
import {exportExample} from '../desktop/reviewChecks'
import {editions,initializeReview} from '../desktop/reviewRecords'
import {ReviewService} from '../desktop/reviewService'
import {reviewSummary} from '../desktop/reviewSummary'
import {after,decide,desk,prior} from './authHarness'
import {deliveryProposal,firstDelivery,readyDelivery} from './projectDeliveryHarness'
import {projectReviewWire} from './projectReviewWire'
import {checked,command,exportHarness,options} from './reviewExportHarness'

type Harness=ReturnType<typeof exportHarness>

/** 按原任务核对调用与占用。拒绝后的复核步骤应暂停，其他场景保持排队；存在分工并不表示已经启动。 */
function usage(h:Harness,used:number,occupied=0,state:'queued'|'paused'='queued') {
  const {scopeId,taskId}=h.target
  assert.deepEqual(meterView(h.db,scopeId,taskId),{capacity:1,held:0,limit:3,revision:1,used,occupied})
  const reviewer=items(h.db,scopeId).filter(row=>row.step===h.source.reviewer)
  assert.equal(reviewer.length,1)
  assert.equal(reviewer[0].state,state)
  assert.equal(reviewer[0].attemptId,null)
}

for (const written of [false,true]) test('W17 双仓拒绝'+(written?'测试命令保留原写入':'写入保留原件')+'，不出首版或复核',options,async t=>{
  const h=deliveryProposal(t)
  if (written) await h.execute(h.approval())
  const pending=written?h.propose('command'):h.approval()
  const rejected=desk(h.auth.handle(decide(pending,false,'本轮不允许这项操作。')))
  assert.equal(rejected.entries.at(-1)?.state,'denied')
  // 明确拒绝只能结算原开发调用，不能产生操作回执、自动撤回已写内容或替另一任职开工。
  assert.equal(h.proposal!.finish(),'stopped')
  const log=history(h.db,h.key)
  assert.deepEqual(log.map(row=>row.state),written?['succeeded','denied']:['denied'])
  assert.equal(log.at(-1)?.receiptId,undefined)
  assert.equal(readFileSync(h.file,'utf8'),written?after:prior)
  // 两类否决均无准备资格；重开仍停在原步骤，保留旧决定，绝不补发另一笔调用。
  h.reopen()
  const blocked=await h.read()
  assert.deepEqual(blocked.available,[])
  assert.deepEqual(blocked.versions,[])
  assert.equal((await h.send(command(blocked,'prepare'))).error,'REVISION_CONFLICT')
  usage(h,1,0,'paused')
})

test('W17 双仓只接收原提议结算的两份操作回执，单有命令结果不能提前准备或模拟交接',options,async t=>{
  const h=deliveryProposal(t)
  assert.ok(isIsolatedProject(h.db))
  assert.throws(()=>isolateProject(h.db),/SCOPE_DENIED/)
  await h.approve()
  // 两项操作即使都已成功，开发端没有确认原回合终态之前，也不能代结算或占用独立复核。
  const early=await h.read()
  assert.equal((await h.send(command(early,'prepare'))).error,'REVISION_CONFLICT')
  usage(h,1,1)
  assert.equal(h.proposal!.finish(),'done')
  const first=await h.act('prepare')
  const [write,commandResult]=history(h.db,h.key)
  const [row]=editions(h.db,h.source)
  assert.deepEqual(row.approval,{write:write.receiptId,command:commandResult.receiptId})
  assert.equal(row.test?.attemptId,commandResult.receiptId)
  // 首版只完成本机检查。向模拟端发起交接或伪装为提交和验收均得不到回执。
  for (const op of ['handoff','submit','accept'] as const)
    assert.equal((await h.send(command(first,op))).error,'REVISION_CONFLICT')
  assert.equal(row.session,undefined)
  assert.equal(row.submittedAt,undefined)
  usage(h,1)
})

test('W17 两份本机回执已到但开发端结算前重开，断管不追认首版也不退还占用',options,async t=>{
  const h=deliveryProposal(t)
  await h.approve()
  h.reopen()
  assert.doesNotThrow(()=>h.proposal!.lost())
  assert.throws(()=>h.proposal!.finish(),/REVISION_CONFLICT/)
  // 重开服务保留原操作和额度。两项操作成功不代表原生提议已结算，更不能替用户准备成果。
  const view=await h.read()
  assert.deepEqual(view.available,[])
  assert.deepEqual(history(h.db,h.key).map(row=>row.state),['succeeded','succeeded'])
  assert.equal((await h.send(command(view,'prepare'))).error,'REVISION_CONFLICT')
  usage(h,1,1,'paused')
})

test('W17 本人按原首版明确退回补测，错意见、异窗、重送和过期操作不得增加决定',options,async t=>{
  const h=await firstDelivery(t),view=await h.read()
  const valid=command(view,'return',deliveryReason)
  for (const reason of ['',deliveryReason.slice(0,13),deliveryReason+'额外处理'])
    assert.equal((await h.send(command(view,'return',reason))).error,'REVISION_CONFLICT')
  assert.equal((await h.send(valid,true)).error,'REVISION_CONFLICT')
  // 复用原请求号只读取第一次结果，旧核对号换一个请求号则不再有效。
  const returned=checked(await h.send(valid))
  assert.deepEqual(checked(await h.send(valid)),returned)
  assert.equal((await h.send(command(view,'return',deliveryReason))).error,'REVISION_CONFLICT')
  const [first]=returned.versions
  assert.equal(first.stage,'returned')
  assert.equal(first.reason,deliveryReason)
  assert.ok(first.decidedAt&&!first.submittedAt&&!first.session)
  assert.equal('returnProof' in first,false)
  assert.deepEqual(h.db.prepare('SELECT op FROM review_events ORDER BY rowid').all().map(row=>row.op),['prepare','return'])
  usage(h,1)
})

test('W17 二版仅沿用原分工和本人退回，固定空列补测另计一次，重开和普通交接不能触发模拟复核',options,async t=>{
  const h=await readyDelivery(t),before=await h.read()
  assert.equal(before.versions.length,2)
  const [one,two]=before.versions
  assert.equal(one.stage,'returned')
  assert.equal(two.stage,'ready')
  // 原命令和本机两项补测分别记录。没有独立引擎回执，不能核销意见或接受整版。
  assert.notEqual(one.test?.attemptId,two.test?.attemptId)
  assert.deepEqual(two.test?.checks.map(row=>row.passed),[true,true])
  assert.ok(two.issues.every(row=>!row.verified&&!row.resolvedAt))
  assert.equal((await h.send(command(before,'handoff'))).error,'REVISION_CONFLICT')
  usage(h,2)
  // 重开后原任务和回执保持不变，旧核对号失效，新核对号同样不能借普通交接执行。
  h.reopen()
  const next=await h.read()
  assert.deepEqual(next.versions,before.versions)
  // 原来重开后仍显示可交接，点击才被拒绝。新连接只能查看已补测的二版，原动作和总览应同时受阻。
  assert.deepEqual(next.available,[])
  assert.match(next.notice,/独立复核通道已关闭/)
  assert.equal(reviewSummary(h.db,h.target)?.stage,'blocked')
  assert.equal((await h.send(command(next,'handoff'))).error,'REVISION_CONFLICT')
  assert.equal((await h.send(command(next,'resolve','01'))).error,'REVISION_CONFLICT')
  usage(h,2)
})

test('W17 待交接时断管，原页和总览同步受阻，副窗和旧核对号均不能发送',options,async t=>{
  // 只创建未连接的本机对象，使用生产通道的关闭事件。没有监听地址，不发起网络请求或调用客户端。
  const socket=new Socket()
  t.after(()=>socket.destroy())
  let wire:ReturnType<typeof projectReviewWire>,closed:Promise<void>,reads=0
  const h=await readyDelivery(t,current=>{
    const {db,home,auth,git,owner,review:reviews,target}=current
    wire=projectReviewWire({db,home,auth,providers:new ProviderInstances(),delivery:{git,owner,reviews}},socket,async()=>{
      reads++
      throw Error('本例禁止实际投递')
    })
    closed=wire.enable(target)
  })
  // 副窗可查看本版证据，交接仅能由主窗发起。查询可用性不能消费这次资格。
  const before=await h.read(),side=await h.read(true)
  assert.deepEqual(before.available,['handoff'])
  assert.equal(reviewSummary(h.db,h.target)?.stage,'ready')
  assert.deepEqual(side.available,[])
  assert.match(side.notice,/主窗口/)
  // 断管前取到的请求不能重新启用原通道，保留原件、补测和在先两次计量。
  const old=command(before,'handoff')
  socket.destroy()
  await closed!
  const next=await h.read()
  assert.deepEqual(next.versions,before.versions)
  assert.notEqual(next.stamp,before.stamp)
  assert.deepEqual(next.available,[])
  assert.match(next.notice,/独立复核通道已关闭/)
  assert.equal(reviewSummary(h.db,h.target)?.stage,'blocked')
  assert.equal((await wire!.run(old)).error,'SCOPE_DENIED')
  assert.equal(reads,0)
  usage(h,2)
})

test('W17 退回请求号、原决定摘要或结果丢失均不得准备二版',options,async t=>{
  const h=await firstDelivery(t),view=await h.act('return',deliveryReason)
  writeFileSync(h.extra,exportExample,{flag:'wx'})
  const {requestId,digest,result}=h.db.prepare("SELECT requestId,digest,result FROM review_events WHERE op='return'").get()!
  const edit=h.db.prepare("UPDATE review_events SET requestId=?,digest=?,result=? WHERE op='return'")
  // 每次只破坏一个字段，保留已退回标签和用户意见。原请求和核对依据都必须反查一致。
  for (const damage of [[requestId,digest,''],[requestId,'a'.repeat(64),result],[randomUUID(),digest,result]]) {
    edit.run(...damage)
    assert.equal((await h.send(command(view,'prepare'))).error,'OUTCOME_UNKNOWN')
  }
  assert.equal(editions(h.db,h.source).length,1)
  usage(h,1)
})

test('W17 原审批对应文件在退回后同内容重存，也不能拿新检出沿用首版回执',options,async t=>{
  const h=await firstDelivery(t),view=await h.act('return',deliveryReason)
  // 只改变新建样本中的原文件版本，保留全部字节和本轮补测用例，不能把同名文件视为原操作结果。
  writeFileSync(h.file,after)
  writeFileSync(h.extra,exportExample,{flag:'wx'})
  assert.equal((await h.send(command(view,'prepare'))).error,'SOURCE_CHANGED')
  assert.equal(editions(h.db,h.source).length,1)
  usage(h,1)
})

test('W17 二版已补测但首版命令回执损坏，不能凭当前结果继续交接',options,async t=>{
  const h=await readyDelivery(t),view=await h.read()
  const receipt=view.versions[0].test!.attemptId
  // 故意只破坏临时库原命令回执，二版两项内存观察和本人退回都不动，排除只验证最近测试的误放行。
  const damaged=h.db.prepare("UPDATE auth_results SET result=json_set(result,'$.exitCode',9) WHERE id=?").run(receipt)
  assert.equal(damaged.changes,1)
  assert.equal((await h.send(command(view,'handoff'))).error,'OUTCOME_UNKNOWN')
  assert.equal(editions(h.db,h.source).at(-1)?.stage,'ready')
  usage(h,2)
})

test('W17 二版用例变化撤下交接和重新取证入口，原复核预算不能自动改作再补测',options,async t=>{
  const h=await readyDelivery(t)
  writeFileSync(h.extra,exportExample+'\n')
  const stale=await h.read()
  assert.equal(stale.versions[1].stage,'stale')
  // 只关闭本次受控试验的过期入口。保留旧证据和原用户决定，不得创建替代测试或自动换版。
  assert.match(stale.notice,/新建隔离试验/)
  assert.deepEqual(stale.available,[])
  assert.equal((await h.send(command(stale,'rebase'))).error,'REVISION_CONFLICT')
  usage(h,2)
})

test('W17 首版失效不能改走原演练重新取证，已完成的写入和测试不自动恢复',options,async t=>{
  const h=await firstDelivery(t)
  writeFileSync(h.file,after)
  const stale=await h.read()
  assert.equal(stale.versions[0].stage,'stale')
  assert.deepEqual(stale.available,[])
  assert.equal((await h.send(command(stale,'rebase'))).error,'REVISION_CONFLICT')
  usage(h,1)
})

test('W17 封存来源不能替未登记的新连接恢复复核资格，包括原任务仍有二版时',options,async t=>{
  const h=await readyDelivery(t),view=await h.read()
  const other=new Records(h.base,{delivery:true,initialize:initializeReview})
  const service=new ReviewService({db:other.db,home:h.home,git:h.git,owner:h.owner,notify:()=>{}})
  try {
    // 第二连接共享本次虚构库和实际窗口身份，但从未作为受控包登记。不能取得原核对号或模拟交接。
    assert.equal((await service.handle({op:'read',requestId:randomUUID(),target:h.target})).error,'SCOPE_DENIED')
    assert.equal((await service.handle(command(view,'handoff'))).error,'SCOPE_DENIED')
  } finally {
    service.close()
    other.db.close()
  }
  usage(h,2)
})

test('W16 已绑定的普通演练库不能改登为 W17，原申请和任务不受影响',options,async t=>{
  const h=exportHarness(t)
  assert.throws(()=>isolateProject(h.db,'delivery'),/SCOPE_DENIED/)
  assert.equal(isIsolatedProject(h.db),false)
  assert.equal(h.approval().entries[0].state,'pending')
  assert.equal((await h.read()).versions.length,0)
})

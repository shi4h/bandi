import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {appendFileSync} from 'node:fs'
import {history} from '../desktop/authRecords'
import {itemOf} from '../desktop/queueRecords'
import {options} from '../desktop/queueState'
import {cancelAuthChange,confirmAuthChange,dispatchAuth,increaseAuthBudget,recordAuthChange} from './authFixture'
import {after,decide,desk,harness,prior} from './authHarness'

test('拒绝写入保留原件、用户改动及理由，不能跳到测试或代填回执',t=>{
  const h=harness(t),view=h.read(),first=view.entries[0]
  assert.equal(first.state,'pending')
  assert.equal(first.kind,'write')
  assert.ok(!first.patch.includes('用户备注'))
  const denied=desk(h.send(decide(view,false,'保留原顺序')))
  assert.equal(denied.entries[0].state,'denied')
  assert.equal(denied.entries[0].reason,'保留原顺序')
  assert.deepEqual(denied.available,['write'])
  assert.equal(h.contents(),prior)
  assert.equal(h.starts.length,0)
  assert.equal(h.db.prepare('SELECT count(*) n FROM auth_results').get()?.n,0)
  const original=history(h.db,h.key)[0].context
  assert.ok(!options(h.db,itemOf(h.db,original.itemId)).signals.includes('done'))
  assert.equal(h.send({op:'propose',kind:'command',target:h.key,stamp:denied.stamp,requestId:randomUUID()}).error,'REVISION_CONFLICT')
})

test('允许写入拒绝命令分别留痕，重提更换申请并重新批准，旧决定不借新编号生效',async t=>{
  const h=harness(t),written=await h.execute()
  assert.equal(h.contents(),after)
  assert.deepEqual(written.available,['command','undo'])
  const command=h.propose('command'),allow=decide(command)
  const denied=desk(h.send(decide(command,false,'暂不运行')))
  assert.deepEqual(denied.entries.map(row=>row.state),['succeeded','denied'])
  assert.equal(denied.entries[1].receiptId,undefined)
  assert.equal(h.starts.length,0)
  assert.equal(h.contents(),after)
  const next=h.propose('command')
  assert.notEqual(next.entries[2].approvalId,command.entries[1].approvalId)
  assert.equal(h.send(allow).error,'REVISION_CONFLICT')
  assert.equal(h.send({...allow,approvalId:next.entries[2].approvalId}).error,'REVISION_CONFLICT')
  assert.equal(h.starts.length,0)
  assert.equal((await h.execute(next)).entries[2].exitCode,0)
})

test('分别批准写入和固定测试，实际输入、输出和两份回执相符，不推断任务已验收',async t=>{
  const h=harness(t)
  await h.execute()
  const pending=h.propose('command')
  const [write,command]=pending.entries
  assert.equal(command.version,write.resultVersion)
  assert.equal(command.before,write.after)
  assert.equal(command.originalReceiptId,write.receiptId)
  assert.equal(command.cwd,write.cwd)
  assert.deepEqual(command.args.slice(0,3),['--permission','--input-type=commonjs','-e'])
  const result=await h.execute(pending)
  const checked=result.entries[1]
  assert.equal(checked.state,'succeeded')
  assert.equal(checked.output,'字段顺序正确')
  assert.equal(checked.exitCode,0)
  assert.notEqual(checked.receiptId,write.receiptId)
  assert.equal(checked.resultVersion,write.resultVersion)
  assert.deepEqual(result.available,['undo'])
  assert.equal(h.contents(),after)
  assert.equal(h.db.prepare("SELECT count(*) n FROM org_work WHERE state='done'").get()?.n,0)
  assert.equal(h.db.prepare('SELECT count(*) n FROM queue_calls').get()?.n,1)
})

test('反向差异单独核对有效期与原回执，第二次实际写入仅还原本次改动',async t=>{
  const h=harness(t),original=(await h.execute()).entries[0]
  const preview=h.propose('undo'),undo=preview.entries[1]
  assert.equal(h.contents(),after)
  assert.notEqual(undo.approvalId,original.approvalId)
  assert.ok(undo.patch.includes('-姓名,房间,电话\n+姓名,电话,房间'))
  assert.equal(undo.before,original.after)
  assert.equal(undo.after,original.before)
  assert.equal(undo.originalId,original.approvalId)
  const final=await h.execute(preview)
  assert.equal(h.contents(),prior)
  assert.deepEqual(final.available,[])
  for (const entry of final.entries) {
    assert.ok(entry.createdAt<=entry.decidedAt!&&entry.decidedAt!<=entry.consumedAt!&&entry.consumedAt!<entry.expiresAt)
    assert.ok(entry.startedAt!<=entry.finishedAt!)
    assert.equal(entry.state,'succeeded')
  }
  const reversed=final.entries[1]
  assert.notEqual(reversed.receiptId,original.receiptId)
  assert.equal(h.db.prepare('SELECT originalReceipt FROM auth_results WHERE id=?').get(reversed.receiptId!)?.originalReceipt,original.receiptId)
})

test('双窗同答、异窗冒用和通信重试至多只有一次领取与回执',async t=>{
  const h=harness(t),left=decide(h.read()),right=decide(h.read(true))
  assert.notEqual(left.stamp,right.stamp)
  assert.equal(h.send(left,true).error,'REVISION_CONFLICT')
  const approved=desk(h.send(right,true)).entries[0]
  assert.equal(approved.state,'approved')
  assert.ok(!approved.receiptId&&!approved.consumedAt)
  assert.equal(h.contents(),prior)
  assert.equal(h.send(left).error,'REVISION_CONFLICT')
  assert.equal(desk(h.send(right,true)).entries[0].state,'approved')
  assert.equal(h.send({...right,allow:false},true).error,'REQUEST_CONFLICT')
  assert.equal(h.starts.length,1)
  const consume=h.starts.shift()!
  await Promise.all([consume(),consume()])
  assert.equal(h.contents(),after)
  assert.equal(desk(h.send(right,true)).entries[0].state,'succeeded')
  assert.equal(h.starts.length,0)
  for (const name of ['auth_decisions','auth_results']) assert.equal(h.db.prepare('SELECT count(*) n FROM '+name).get()?.n,1)
  assert.ok(h.signals.every(row=>row.scope===h.key.scopeId&&Object.keys(row).length===2))
})

test('写入前修改其他行使原件失效，重新申请须展示新版本',t=>{
  const h=harness(t),first=h.read()
  appendFileSync(h.file,'用户新编辑\n')
  assert.equal(h.send(decide(first)).error,'REVISION_CONFLICT')
  assert.equal(h.read().entries[0].state,'expired')
  const next=h.propose('write')
  assert.notEqual(next.entries[1].version,first.entries[0].version)
  assert.equal(h.contents(),prior+'用户新编辑\n')
  assert.equal(h.starts.length,0)
})

for (const kind of ['undo','command'] as const) {
  test('领取前的其他行编辑阻止'+(kind==='undo'?'反向写入':'测试命令')+'并保留编辑',async t=>{
    const h=harness(t)
    await h.execute()
    desk(h.send(decide(h.propose(kind))))
    appendFileSync(h.file,'修改无关行\n')
    await h.starts.shift()!()
    const final=h.read()
    assert.equal(final.entries[1].state,'expired')
    assert.equal(final.entries[1].consumedAt,undefined)
    assert.deepEqual(final.available,[])
    assert.ok(final.notice.includes('后续编辑'))
    assert.equal(h.contents(),after+'修改无关行\n')
  })
}

test('撤回验证码补充不会恢复旧写入申请，旧窗口不能确认',t=>{
  const h=harness(t,'login'),old=decide(h.read())
  const draftId=recordAuthChange(h.db,h.key)
  cancelAuthChange(h.db,h.key,draftId)
  assert.equal(history(h.db,h.key)[0].state,'expired')
  assert.ok(h.send(old).error)
  assert.equal(h.contents(),prior)
  assert.equal(h.starts.length,0)
})

test('追加登录验证码要求使已批准未领取许可即时失效，模拟短信和增加额度均不生成许可',async t=>{
  const h=harness(t,'login')
  desk(h.send(decide(h.read())))
  const draft=recordAuthChange(h.db,h.key)
  assert.equal(history(h.db,h.key)[0].state,'expired')
  await h.starts.shift()!()
  const next=confirmAuthChange(h.db,h.key,draft)
  increaseAuthBudget(h.db,next)
  dispatchAuth(h.db,next)
  assert.equal(history(h.db,next).length,0)
  assert.equal(h.send({op:'read',target:next,requestId:randomUUID()}).error,'SCOPE_DENIED')
  assert.equal(h.db.prepare('SELECT count(*) n FROM auth_results').get()?.n,0)
  assert.equal(h.db.prepare('SELECT count(*) n FROM auth_actions').get()?.n,1)
  assert.equal(h.contents(),prior)
})

import assert from 'node:assert/strict'
import {appendFileSync,readFileSync} from 'node:fs'
import {test} from 'node:test'
import {queueView} from '../desktop/queueView'
import {after,decide,prior} from './authHarness'
import {deliveryProposal} from './projectDeliveryHarness'
import {options} from './reviewExportHarness'

/** 对本次专用提议验证唯一占用与阻止模拟回执。只核实当前双仓新库，不扫描任何用户历史。 */
function retained(h:ReturnType<typeof deliveryProposal>) {
  const view=queueView(h.db)
  assert.equal(view.simulated,false)
  assert.equal(view.occupied,1)
  const row=h.db.prepare("SELECT a.state,q.state item,c.state call FROM queue_attempts a "+
    "JOIN queue_items q ON q.attemptId=a.id AND a.itemId=q.id JOIN queue_calls c ON c.attemptId=a.id "+
    "WHERE a.id=? AND (SELECT count(*) FROM queue_attempts)=1 AND (SELECT count(*) FROM queue_calls)=1 "+
    "AND (SELECT count(*) FROM attempts)=0").get(h.proposal!.attemptId)
  assert.deepEqual({...row},{state:'unknown',item:'unknown',call:'started'})
}

for(const variant of ['重审','反向许可'])test('双仓 '+variant+' 不得误报已交付，失联后保留唯一占用',options,async t=>{
  const h=deliveryProposal(t),run=h.proposal!
  const first=h.approval(),edit='后续,使用者,编辑\n'
  if(variant==='重审'){
    appendFileSync(h.file,edit)
    assert.equal(h.auth.handle(decide(first)).error,'REVISION_CONFLICT')
    assert.equal(h.approval().entries.at(-1)!.state,'expired')
    await h.execute(h.propose('write'))
    const undo=h.propose('undo')
    // 后续编辑没有变动首行，仍必须拒绝旧反向申请，并完整保留两次新增。
    appendFileSync(h.file,edit)
    assert.equal(h.auth.handle(decide(undo)).error,'REVISION_CONFLICT')
    assert.equal(h.approval().entries.at(-1)!.state,'expired')
    assert.equal(readFileSync(h.file,'utf8'),after+edit+edit)
  }else{
    await h.execute(first)
    const undo=h.propose('undo')
    assert.equal(h.auth.handle(decide(first)).error,'REVISION_CONFLICT')
    await h.execute(undo)
    assert.equal(readFileSync(h.file,'utf8'),prior)
  }
  // 正常结算条件不完整。再次尝试结算既不能生成终态，也不能将旧预留退款后重复启动。
  assert.throws(()=>run.finish(),variant==='重审'?/REVISION_CONFLICT/:/SOURCE_CHANGED/)
  run.lost()
  retained(h)
  h.reopen()
  retained(h)
})

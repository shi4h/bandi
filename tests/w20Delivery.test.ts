import assert from 'node:assert/strict'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {Socket} from 'node:net'
import {test,type TestContext} from 'node:test'
import {ProviderInstances} from '../desktop/providers/registry'
import {meterView} from '../desktop/queueMeter'
import {fingerprint} from '../desktop/queueRecords'
import {reviewSummary} from '../desktop/reviewSummary'
import {exportExample} from '../desktop/reviewChecks'
import {editions} from '../desktop/reviewRecords'
import {projectReturn} from '../shared/review'
import {firstDelivery} from './projectDeliveryHarness'
import {projectReviewWire} from './projectReviewWire'
import {checked,command,options} from './reviewExportHarness'

type Subject=Awaited<ReturnType<typeof firstDelivery>>

/** 给本例全新库挂接同版交接器。套接字从未连接，只在内存注入对端帧；真实写入、命令、补测均由原业务执行。 */
function peer(t:TestContext,h:Subject,manual=true) {
  const {db,home,auth,git,owner,review:reviews,target}=h
  const socket=new Socket(),sent:string[]=[]
  const replies:Record<string,unknown>[]=[]
  t.after(()=>socket.destroy())
  // 手动路径无预置用例。只有服务先发出当次请求，外层才可独占建立本次虚构文件。
  t.mock.method(socket,'write',(line:string)=>{
    const row=JSON.parse(line)
    if(row.example) {
      assert.deepEqual(row,{example:true})
      sent.push('提供样本')
      writeFileSync(h.extra,exportExample,{flag:'wx'})
      replies.push({provided:true})
    } else if(row.review) {
      // 这里明确是离线替身，仅核实原生形状、服务许可和回执关系。不能作为真实引擎用量或通过证据。
      sent.push('独立复核')
      const {input,attemptId}=row.review
      assert.equal(input.version,2)
      assert.equal(input.test.checks.length,2)
      assert.equal(input.caseText,exportExample)
      assert.doesNotMatch(JSON.stringify(input),/用户备注|原讨论|商城研发/)
      const links={installation:'1'.repeat(64),session:'2'.repeat(64),turn:'3'.repeat(64)}
      replies.push({check:attemptId,sequence:1},{opinion:{attemptId,status:'candidate',columns:true,empty:true,links}})
    } else assert.deepEqual(row,{eligible:true,sequence:1})
    return true
  })
  // 确认服务端的完成状态后才允许后续人工核对，未处理的帧不能被当作已发送的命令。
  t.mock.method(socket,'end',(line:string)=>{assert.deepEqual(JSON.parse(line),{status:'reviewed'})})
  const wire=projectReviewWire({db,home,auth,providers:new ProviderInstances(),delivery:{git,owner,reviews}},socket,async()=>{
    const next=replies.shift()
    assert.ok(next)
    return next
  })
  const closed=wire.enable(target,manual)
  return {wire,sent,closed,socket}
}

/** 由退回后原页构造本人决定。未明确补样、跨窗、未测即核销或提交均须受阻。只交出重新取证的二版。 */
async function supplement(h:Subject) {
  const returned=await h.act('return',projectReturn)
  assert.ok(returned.manualUntil&&returned.manualUntil>Date.now())
  assert.equal(returned.versions[0].test?.checks.length,1)
  const prompt=command(returned,'prepare')
  assert.equal((await h.send(prompt)).error,'SCOPE_DENIED')
  assert.equal((await h.send({...prompt,provideExample:true},true)).error,'REVISION_CONFLICT')
  assert.equal(existsSync(h.extra),false)
  // 首次提供与同号重读只产生一份物理文件。旧版决定不能作用于补测版，必需用例也不能只靠文件存在。
  const chosen={...prompt,provideExample:true}
  const second=checked(await h.send(chosen))
  assert.deepEqual(checked(await h.send(chosen)),second)
  assert.equal(readFileSync(h.extra,'utf8'),exportExample)
  assert.deepEqual(second.available,['test'])
  assert.equal(second.versions[1].test,undefined)
  for(const op of ['submit','accept','resolve'] as const)
    assert.equal((await h.send(command(second,op,'01'))).error,'REVISION_CONFLICT')
  const ready=await h.act('test')
  assert.deepEqual(ready.versions[1].test?.checks.map(c=>c.passed),[true,true])
  assert.equal((await h.send(command(second,'test'))).error,'REVISION_CONFLICT')
  return ready
}

for(const drift of [false,true])test('W20 手动二版离线交接，单条核对后禁止提交，'+(drift?'原件改变拦截':'验收后同库重开'),options,async t=>{
  const h=await firstDelivery(t),link=peer(t,h)
  const ready=await supplement(h)
  const original=command(ready,'handoff')
  assert.equal((await link.wire.run(original)).error,'SCOPE_DENIED')
  assert.deepEqual(link.sent,['提供样本'])
  // 外部复核不能由普通交接按钮触发，也不能重复核销。两个意见编号与人工决策仍属于同一个负责人及原任务。
  const handoff={...original,manualReview:true as const}
  const reviewed=checked(await link.wire.run(handoff))
  await link.closed
  assert.equal((await link.wire.run(handoff)).error,'SCOPE_DENIED')
  assert.deepEqual(link.sent,['提供样本','独立复核'])
  assert.deepEqual(reviewed.versions[1].issues.map(item=>item.verified),[true,true])
  const first=await h.act('resolve','01')
  assert.deepEqual(first.versions[1].issues.map(item=>!!item.resolvedAt),[true,false])
  assert.equal((await h.send(command(first,'submit'))).error,'REVISION_CONFLICT')
  assert.equal((await h.send(command(first,'accept'))).error,'REVISION_CONFLICT')
  // 提交和验收分别独立落账。服务约定等长改写后，已核对项即使仍有历史时间，也不得对新文件生效。
  await h.act('resolve','02')
  const pending=await h.act('submit')
  assert.equal(pending.versions[1].decidedAt,undefined)
  if(drift)writeFileSync(h.other,'姓名,电话,房间\n')
  const result=await h.send(command(pending,'accept'))
  assert.equal(result.error,drift?'REVISION_CONFLICT':undefined)
  // 本次物理库重开不继承控制通道，不发生第二次写入、模型请求或核销，仍可核对原取证记录。
  h.reopen()
  const now=await h.read()
  assert.deepEqual(now.target,ready.target)
  assert.equal(now.owner,ready.owner)
  assert.deepEqual(now.versions[0],ready.versions[0])
  assert.equal(now.versions[1].stage,drift?'stale':'accepted')
  assert.deepEqual(now.available,[])
  assert.equal(now.manualUntil,undefined)
  assert.deepEqual(now.versions[1].session,pending.versions[1].session)
  assert.deepEqual(now.versions[1].issues.map(row=>row.verified),[!drift,!drift])
  const meter=meterView(h.db,h.target.scopeId,h.target.taskId)
  assert.deepEqual([meter.used,meter.occupied,meter.held],[3,0,0])
  assert.equal(editions(h.db,h.source).length,2)
})

test('W20 手动通道在补样前关闭，旧页和其他入口均不得补写',options,async t=>{
  const h=await firstDelivery(t),link=peer(t,h)
  const returned=await h.act('return',projectReturn)
  const seen={...command(returned,'prepare'),provideExample:true}
  link.socket.destroy()
  await link.closed
  assert.equal((await h.send(seen)).error,'REVISION_CONFLICT')
  assert.deepEqual((await h.read()).available,[])
  assert.deepEqual(link.sent,[])
  assert.equal(existsSync(h.extra),false)
})

test('原双仓自动交接不能使用 W20 补样和挑战的专门权限',options,async t=>{
  const h=await firstDelivery(t),link=peer(t,h,false)
  const returned=await h.act('return',projectReturn)
  assert.equal(returned.manualUntil,undefined)
  assert.equal((await h.send({...command(returned,'prepare'),provideExample:true})).error,'SCOPE_DENIED')
  assert.equal((await h.send({...command(returned,'prepare'),provideExample:true,compareColumns:true})).error,'SCOPE_DENIED')
  assert.deepEqual(link.sent,[])
  assert.equal(existsSync(h.extra),false)
})

/** 独立准备本轮二版。只在虚构双仓提供一次用例，未点击核对和补测时不得包含任一项办理记录。 */
async function prepareColumns(t:TestContext) {
  const h=await firstDelivery(t),link=peer(t,h)
  const returned=await h.act('return',projectReturn)
  const prompt=command(returned,'prepare')
  assert.equal((await h.send({...prompt,compareColumns:true})).error,'SCOPE_DENIED')
  assert.equal(existsSync(h.extra),false)
  // 对照必须来自两仓实测。只读结果允许展示，不能由客户端带入观察、独立结论或旧回执。
  const chosen={...prompt,provideExample:true,compareColumns:true}
  assert.equal((await h.send({...chosen,columnCheck:{front:'姓名,房间,电话'}})).error,'INVALID_REQUEST')
  const prepared=checked(await h.send(chosen))
  const [first,second]=prepared.versions
  assert.deepEqual(prepared.available,['resolve'])
  // 首版命令只有一项，二版核对时尚无测试。旧版列顺序正确也不应赋予本版任何提交资格。
  assert.equal(first.columnCheck,undefined)
  assert.deepEqual(second.columnCheck,{front:'姓名,房间,电话',agreement:'姓名,房间,电话'})
  assert.deepEqual([second.test,second.session,second.submittedAt],[undefined,undefined,undefined])
  assert.ok(second.issues.every(issue=>!issue.verified&&!issue.resolvedAt))
  return {h,link,prepared}
}

test('W20 本版核对 01 后仍须另行补测、独立复核、核对 02、提交和验收，重开不恢复调用',options,async t=>{
  const {h,link,prepared}=await prepareColumns(t)
  for(const op of ['resolve','test','submit','accept','handoff'] as const)
    assert.equal((await h.send(command(prepared,op,'02'))).error,'REVISION_CONFLICT')
  const chosen=command(prepared,'resolve','01')
  const columns=checked(await h.send(chosen))
  // 重看原决定没有新增执行；第一次核对与后续任务在相同交付版、职责和两仓快照上办理。
  assert.deepEqual(checked(await h.send(chosen)),columns)
  assert.deepEqual(columns.available,['test'])
  assert.equal(columns.versions[1].stamp,prepared.versions[1].stamp)
  assert.deepEqual(columns.versions[1].issues.map(issue=>!!issue.resolvedAt),[true,false])
  assert.equal(meterView(h.db,h.target.scopeId,h.target.taskId).used,1)
  // 旧页面不能补测。新页面即便已经核对第一条，也不能自行核销第二条或拿首版测试换取交接。
  assert.equal((await h.send(command(prepared,'test'))).error,'REVISION_CONFLICT')
  for(const op of ['resolve','handoff','submit','accept'] as const)
    assert.equal((await h.send(command(columns,op,'02'))).error,'REVISION_CONFLICT')
  assert.deepEqual(link.sent,['提供样本'])
  // 只能单独运行一次原补测，测试通过后也不能替代独立复核。此测试使用内存对端，无外发。
  const ready=await h.act('test')
  assert.deepEqual(ready.available,['handoff'])
  assert.deepEqual(ready.versions[1].test?.checks.map(item=>item.passed),[true,true])
  assert.ok(ready.versions[1].issues.every(item=>!item.verified))
  assert.equal(meterView(h.db,h.target.scopeId,h.target.taskId).used,2)
  // 独立收件和两项证据通过后，只能再核对未决的 02，不能跳过或覆盖此前 01 的决定。
  for(const op of ['resolve','test','submit','accept'] as const)
    assert.equal((await h.send(command(ready,op,'02'))).error,'REVISION_CONFLICT')
  // 先收窄到本次交接，禁止把手动授权位挪到其他类型的操作请求。
  const transfer=command(ready,'handoff')
  assert.ok(transfer.op==='handoff')
  const reviewed=checked(await link.wire.run({...transfer,manualReview:true}))
  assert.ok(reviewed.versions[1].issues.every(item=>item.verified))
  assert.equal(reviewed.versions[1].issues[0].resolvedAt,columns.versions[1].issues[0].resolvedAt)
  // 提交是独立事件，不允许把解决一项解释为对另一项或整版的签收。
  for(const op of ['resolve','submit','accept'] as const)
    assert.equal((await h.send(command(reviewed,op,'01'))).error,'REVISION_CONFLICT')
  const both=await h.act('resolve','02')
  assert.deepEqual(both.available,['submit'])
  assert.equal((await h.send(command(both,'accept'))).error,'REVISION_CONFLICT')
  // 以落账先后判定本人动作，时间相同也不能重排。原任务的三个尝试不因只读核对另计一次。
  await h.act('submit')
  const accepted=await h.act('accept')
  const order=h.db.prepare("SELECT op||coalesce(item,'') action FROM review_events ORDER BY rowid").all()
  assert.deepEqual(order.map(row=>row.action),['prepare','return','prepare','resolve01','test','handoff','resolve02','submit','accept'])
  h.reopen()
  assert.deepEqual((await h.read()).versions,accepted.versions)
  assert.deepEqual(link.sent,['提供样本','独立复核'])
  const meter=meterView(h.db,h.target.scopeId,h.target.taskId)
  assert.deepEqual([meter.used,meter.held,meter.occupied],[3,0,0])
})

for(const after of [false,true])test('W20 分段核对后'+(after?'补测回执':'补测前决定')+'损坏不再放行',options,async t=>{
  const {h,link}=await prepareColumns(t)
  const checkedColumns=await h.act('resolve','01')
  const current=after?await h.act('test'):checkedColumns
  const id=current.versions[1].id
  // 分别损坏单条决定的请求摘要或前后依据。每次只恢复本例字段，确认拒绝不依赖其他故障。
  const events=after?['prepare','resolve','test']:['prepare','resolve']
  for(const op of events)for(const key of ['digest','prior','result'] as const) {
    const event=h.db.prepare('SELECT * FROM review_events WHERE edition=? AND op=?').get(id,op)!
    const edit=h.db.prepare('UPDATE review_events SET '+key+'=? WHERE edition=? AND op=?')
    assert.equal(edit.run('0'.repeat(64),id,op).changes,1)
    // 直接提交旧按钮和只读摘要都要拒绝，不得再收费，不得自行补发。
    assert.equal((await h.send(command(current,'test'))).error,'OUTCOME_UNKNOWN')
    assert.equal(reviewSummary(h.db,h.target)?.stage,'unknown')
    edit.run(event[key],id,op)
    assert.deepEqual(await h.read(),current)
  }
  // 重新封存假列对照也不能通过原始快照与事件反查，避免单凭保存后的可读标记放行。
  const row=editions(h.db,h.source)[1]
  row.columns!.agreement='姓名,电话,房间'
  h.db.prepare('UPDATE review_versions SET record=?,seal=? WHERE id=?').run(JSON.stringify(row),fingerprint([h.source,row]),id)
  assert.equal((await h.send(command(current,'submit'))).error,'OUTCOME_UNKNOWN')
  assert.deepEqual(link.sent,['提供样本'])
  assert.equal(meterView(h.db,h.target.scopeId,h.target.taskId).used,after?2:1)
})

test('W20 列核对后服务约定原件改变撤销补测入口，首版回执和旧决定不得继续使用',options,async t=>{
  const {h,link}=await prepareColumns(t)
  const columns=await h.act('resolve','01')
  writeFileSync(h.other,'姓名,电话,房间\n')
  assert.equal((await h.send(command(columns,'test'))).error,'REVISION_CONFLICT')
  // 变动仅撤下资格，保留核对历史。不能自动重取、补发或占用余下两次执行额度。
  const stale=await h.read()
  assert.deepEqual(stale.available,[])
  assert.equal(stale.versions[1].stage,'stale')
  assert.equal(stale.versions[1].columnCheck,undefined)
  assert.deepEqual(stale.versions[1].issues.map(issue=>!!issue.resolvedAt),[true,false])
  assert.deepEqual(link.sent,['提供样本'])
  assert.equal(meterView(h.db,h.target.scopeId,h.target.taskId).used,1)
})

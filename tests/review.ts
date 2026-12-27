import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test,type TestContext} from 'node:test'
import {localDecision} from '../desktop/dispatch'
import {appendDocument,readDocument,submitDocument,type DocumentVersion} from '../desktop/document'
import {returnDocument} from '../desktop/feedback'
import {Records} from '../desktop/records'
import {redo,revise} from '../desktop/revision'
import {acceptDocument,reviewStatus} from '../desktop/review'
import {finish,pending,report,setup} from './documentFixture'

/** 只取所见成果的身份、版本和摘要。每次显式点击独立编号，重送原决定则由用例保留原对象。 */
function decision({version,deliveryId,digest}:DocumentVersion) {
  return {requestId:randomUUID(),deliveryId,version,digest}
}

/** 在独立虚构库生成可查看的周报。模拟执行、正式保存和用户验收是三个独立动作。 */
async function published(t:TestContext) {
  const data=setup(t,{allowance:2})
  await finish(data)
  const {records,address,confirmationId}=data
  const first=submitDocument(records,address,confirmationId)
  const view={...address,confirmationId,viewId:randomUUID(),revision:0}
  return {...data,first,view}
}

/** 提出一条必需、一条可保留的意见，重做只回应第一条。必须用户逐项核对后才能另行验收。 */
async function returned(t:TestContext) {
  const data=await published(t)
  const {records,view,address,confirmationId,paths,claim}=data
  const items=[{text:'单列日期仍未确定',required:true},{text:'补充负责人姓名',required:false}]
  revise(records,{...view,version:1,op:'task.return',requestId:randomUUID(),items})
  assert.equal(reviewStatus(records,address,confirmationId,1).canAccept,false)
  assert.throws(()=>acceptDocument(records,address,confirmationId,decision(data.first)),/REVISION_CONFLICT/)
  // 只用本地模拟器返回同一队列的明确完成回执，第四段可以证明“单列”这一要求。
  await redo(records,{...view,version:1,op:'task.redo',requestId:randomUUID()},paths,claim.target,
    async ({attemptId,sessionId,turnId})=>({attemptId,sessionId,turnId,state:'submitted',
      result:report.replace(pending,'待核实：请继续核对最终上线日期。'),
      responses:[{id:1,reply:'已单列待确认项',paragraph:4}]}))
  const second=readDocument(records,address,confirmationId)!
  assert.equal(second.version,2)
  return {...data,second}
}

test('DOC-03 旧卡片不能接受新版，逐条解决或明确保留后仍需用户单独验收',async t=>{
  const {records,address,confirmationId,view,first,second}=await returned(t)
  const status=()=>reviewStatus(records,address,confirmationId,2)
  assert.equal(reviewStatus(records,address,confirmationId,1).canAccept,false)
  assert.throws(()=>acceptDocument(records,address,confirmationId,decision(first)),/REVISION_CONFLICT/)
  // 模型给出回应也不能替用户决定。解决必需项后，剩下的可选意见仍需明确表态。
  const request=decision(second)
  assert.equal(status().canAccept,false)
  assert.throws(()=>acceptDocument(records,address,confirmationId,request),/REVISION_CONFLICT/)
  revise(records,{...view,version:2,op:'task.decide',requestId:randomUUID(),id:1,decision:'resolved'})
  assert.equal(status().canAccept,false)
  revise(records,{...view,version:2,op:'task.decide',requestId:randomUUID(),id:2,decision:'pending'})
  assert.deepEqual(status(),{accepted:false,canAccept:true})
  assert.equal(records.db.prepare('SELECT count(*) n FROM document_acceptances').get()?.n,0)
  // 早先被拒绝的编号没有消耗决定机会。只有确切接受本版后才有稳定决定编号和时间。
  const accepted=acceptDocument(records,address,confirmationId,request)
  assert.ok(accepted.accepted && !accepted.canAccept && accepted.reviewId && accepted.acceptedAt)
  assert.deepEqual(status(),accepted)
  assert.equal(reviewStatus(records,address,confirmationId,1).accepted,false)
})

test('DOC-03 人工改动原证据需重新核对，不能用先前已解决的意见验收第三版',async t=>{
  const {records,address,confirmationId,view,second}=await returned(t)
  const decide={...view,version:2,op:'task.decide' as const}
  revise(records,{...decide,id:1,decision:'resolved',requestId:randomUUID()})
  revise(records,{...decide,id:2,decision:'pending',requestId:randomUUID()})
  assert.ok(reviewStatus(records,address,confirmationId,2).canAccept)
  // 将回应所指第四段换成人工说明，原段落和依据不再相同，旧决定不能承接。
  revise(records,{...view,op:'task.edit',requestId:randomUUID(),version:2,body:second.body.replace(/待核实：.+/,'人工说明')})
  const latest=readDocument(records,address,confirmationId)!
  assert.equal(latest.version,3)
  assert.equal(reviewStatus(records,address,confirmationId,3).canAccept,false)
  assert.throws(()=>acceptDocument(records,address,confirmationId,decision(latest)),/REVISION_CONFLICT/)
  assert.throws(()=>acceptDocument(records,address,confirmationId,decision(second)),/REVISION_CONFLICT/)
})

test('DOC-03 双连接同版双决只有一次有效验收，重启不重复登记，拒绝同号异意图和跨业务重用',async t=>{
  const {records,address,confirmationId,root,first}=await published(t)
  const second=new Records(root)
  t.after(()=>second.db.close())
  const request=decision(first),another=decision(first)
  // 两个独立视图先各自读到可接受状态，写入时仍以库内首个已生效决定为准。
  for (const connection of [records,second]) {
    const status=localDecision(connection,false,()=>reviewStatus(connection,address,confirmationId,1))
    assert.deepEqual(status,{accepted:false,canAccept:true})
  }
  const accepted=acceptDocument(records,address,confirmationId,request)
  assert.deepEqual(acceptDocument(second,address,confirmationId,another),accepted)
  assert.deepEqual(acceptDocument(second,address,confirmationId,request),accepted)
  // 第一份决定不能改成其他正文或新版本。另一个请求号也不能借问答或任务确认的回执验收。
  for (const changed of [{version:2},{deliveryId:randomUUID()},{digest:'a'.repeat(64)}])
    assert.throws(()=>acceptDocument(second,address,confirmationId,{...request,...changed}),/REQUEST_CONFLICT/)
  assert.throws(()=>acceptDocument(second,address,confirmationId,{...request,requestId:confirmationId}),/REQUEST_CONFLICT/)
  records.db.close()
  const back=new Records(root)
  t.after(()=>back.db.close())
  assert.deepEqual(acceptDocument(back,address,confirmationId,another),accepted)
  // 仅回执可多对一，决定、原尝试计数和长期记忆状态保持稳定。
  const {db}=back
  assert.equal(db.prepare('SELECT count(*) n FROM document_acceptances').get()?.n,1)
  assert.equal(db.prepare('SELECT count(*) n FROM acceptance_requests').get()?.n,2)
  assert.equal(db.prepare('SELECT count(*) n FROM accepted_requests WHERE id IN (?,?)').get(request.requestId,another.requestId)?.n,2)
  assert.equal(db.prepare('SELECT count(*) n FROM task_runs').get()?.n,1)
  assert.equal(db.prepare('SELECT count(*) n FROM personal_memory').get()?.n,0)
})

test('DOC-03 已验收后底层直接追加版本或退回均被拒绝，旧视图不能绕过任务通道',async t=>{
  const {records,address,confirmationId,first}=await published(t)
  const accepted=acceptDocument(records,address,confirmationId,decision(first))
  // 模拟另一写入入口持有合法的父版及明确的意见，验收生效后连事务内接口也必须拦截。
  const change={parentVersion:first.version,body:first.body+'\n人工补充'}
  const items=[{text:'重新核对日期',required:true}]
  assert.throws(()=>localDecision(records,true,()=>appendDocument(records,address,confirmationId,change)),/REVISION_CONFLICT/)
  assert.throws(()=>localDecision(records,true,()=>returnDocument(records,address,confirmationId,first.version,items)),/REVISION_CONFLICT/)
  // 不能新增版本、遗留退回记录或改变用户已确认的决定。
  assert.deepEqual(readDocument(records,address,confirmationId),first)
  assert.equal(records.db.prepare('SELECT count(*) n FROM feedback_returns').get()?.n,0)
  assert.deepEqual(reviewStatus(records,address,confirmationId,first.version),accepted)
})

test('DOC-03 范围、任职、所见成果及摘要逐一复核，撤权后不泄露已有决定',async t=>{
  const {records,address,other,confirmationId,first}=await published(t)
  const request=decision(first)
  for (const changed of [{version:2},{deliveryId:randomUUID()},{digest:'b'.repeat(64)}])
    assert.throws(()=>acceptDocument(records,address,confirmationId,{...request,...changed}),/REVISION_CONFLICT/)
  assert.throws(()=>acceptDocument(records,address,confirmationId,{...request,digest:''}),/INVALID_REQUEST/)
  assert.equal(records.db.prepare('SELECT count(*) n FROM document_acceptances').get()?.n,0)
  const accepted=acceptDocument(records,address,confirmationId,request)
  assert.equal(accepted.accepted,true)
  // 即使知道受理编号，也不得从同范围另一聊天、其他范围或新任职取得用户决定。
  for (const target of [other,{...address,scopeId:randomUUID()},address]) {
    if (target===address) records.db.exec('UPDATE posts SET permission=permission+1')
    assert.throws(()=>reviewStatus(records,target,confirmationId,1),/SCOPE_DENIED/)
    assert.throws(()=>acceptDocument(records,target,confirmationId,request),/SCOPE_DENIED/)
  }
})

test('DOC-03 缺失正式版本、未领到可靠终态或原出处缺失，均不能接受',async t=>{
  const data=setup(t)
  const {records,address,confirmationId}=data
  await finish(data)
  assert.equal(reviewStatus(records,address,confirmationId,1).canAccept,false)
  const first=submitDocument(records,address,confirmationId)
  const request=decision(first)
  // 模拟一次重做仍在核实。即使原版完整、队列字段误保留提交状态，预留未知也要阻断。
  const {db}=records
  db.prepare("INSERT INTO task_runs VALUES(?,?,?,?,?,'unknown',NULL,?)")
    .run(randomUUID(),randomUUID(),data.accepted.queueId,randomUUID(),randomUUID(),Date.now())
  assert.equal(reviewStatus(records,address,confirmationId,1).canAccept,false)
  assert.throws(()=>acceptDocument(records,address,confirmationId,request),/REVISION_CONFLICT/)
  // 在独立临时库内构造损坏的第三条出处，不能凭完整正文或首两条有效依据通过。
  db.exec("UPDATE task_runs SET state='not_started' WHERE state='unknown'")
  assert.equal(reviewStatus(records,address,confirmationId,1).canAccept,true)
  db.exec('DELETE FROM document_sources WHERE number=3')
  assert.equal(reviewStatus(records,address,confirmationId,1).canAccept,false)
  assert.throws(()=>acceptDocument(records,address,confirmationId,request),/SOURCE_CHANGED/)
  assert.equal(db.prepare('SELECT count(*) n FROM document_acceptances').get()?.n,0)
})

test('DOC-03 验收回执写入失败时回滚决定和登记，恢复后可重送同一请求',async t=>{
  const {records,address,confirmationId,first}=await published(t)
  const request=decision(first)
  const {db}=records
  db.exec(`CREATE TEMP TRIGGER fail_receipt AFTER INSERT ON acceptance_requests
    BEGIN SELECT RAISE(ABORT,'模拟回执写入失败'); END`)
  assert.throws(()=>acceptDocument(records,address,confirmationId,request),/模拟回执写入失败/)
  // 最后一笔写入失败不能错误关闭验收入口，也不能破坏其他操作已登记的编号。
  assert.equal(db.prepare('SELECT count(*) n FROM document_acceptances').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM accepted_requests WHERE id=?').get(request.requestId)?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM accepted_requests WHERE id=?').get(confirmationId)?.n,1)
  assert.equal(reviewStatus(records,address,confirmationId,1).canAccept,true)
  db.exec('DROP TRIGGER fail_receipt')
  assert.equal(acceptDocument(records,address,confirmationId,request).accepted,true)
})

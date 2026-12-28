import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test,type TestContext} from 'node:test'
import {localDecision} from '../desktop/dispatch'
import {appendDocument,readDocument,submitDocument} from '../desktop/document'
import {decideFeedback,feedbackStatus,respondToFeedback,returnDocument} from '../desktop/feedback'
import {Records} from '../desktop/records'
import {reviewStatus} from '../desktop/review'
import {simulateStep} from '../desktop/step'
import {setup,finish,pending,report} from './documentFixture'

type Sample=ReturnType<typeof setup>
type Replies=Parameters<typeof respondToFeedback>[4]
const issues=[{text:'单列待确认项',required:true},{text:'注明最终拍板人的姓名',required:false}]
const revised=report.replace(pending,'待确认：两个日期仍有分歧，最终决定人未注明。')
const answer={id:1,reply:'已单列待确认的日期分歧',paragraph:4}

/** 只使用本次全新库内已提交的三来源虚构周报。预留额度供同一任务的后续模拟重做。 */
async function first(t:TestContext) {
  const data=setup(t,{allowance:4})
  await finish(data)
  const {records,address,confirmationId}=data
  assert.equal(submitDocument(records,address,confirmationId).version,1)
  return data
}

/** 所有决定均由调用方持有短事务，独立读操作始终指定同一确认号和所见版本。 */
function view({records,address,confirmationId}:Sample,version:number) {
  return feedbackStatus(records,address,confirmationId,version)
}

/** 只对用户看到的版本退回一组意见。模拟器在退回前没有资格更新该版本。 */
function sendBack({records,address,confirmationId}:Sample,version:number,items=issues) {
  return localDecision(records,true,()=>returnDocument(records,address,confirmationId,version,items))
}

/** 用户决定与模拟器交付分开提交，明确核对单条意见，不对成果执行验收。 */
function decide({records,address,confirmationId}:Sample,version:number,id:number,decision:'pending'|'resolved') {
  localDecision(records,true,()=>decideFeedback(records,address,confirmationId,version,{id,decision}))
}

/** 在已退回的任务上实际领取新尝试。这里只替换模型结果，来源摘要和父版本均用正常文档校验。 */
async function attempt(data:Sample,version:number) {
  const {records,address,confirmationId,claim}=data
  const repeat={
    /** 领取和回填时都须持有原版本的退回记录。 */
    reserve() {assert.ok(view(data,version).returned)},
    /** 提交时不占用核对操作，意见和正文由单独的同一事务一起保存。 */
    submitted() {assert.ok(view(data,version).returned)}
  }
  const result=await simulateStep(records,address,{...claim,confirmationId,claimId:randomUUID(),repeat},
    async ({attemptId,sessionId,turnId})=>({attemptId,sessionId,turnId,state:'submitted',result:revised}))
  assert.equal(result.state,'submitted')
  return String(result.attempts.at(-1)!.id)
}

/** 测试重做和人工版共用的原子写入。只有重做携带独立尝试，人工另存不接受模型新回应。 */
function append({records,address,confirmationId}:Sample,input:{parentVersion:number;body:string;attemptId?:string},
  responses:Replies=[]) {
  localDecision(records,true,()=>{
    const doc=appendDocument(records,address,confirmationId,input)
    respondToFeedback(records,address,confirmationId,doc.version,responses)
  })
}

test('DOC-02 退回两项只处理一项，隐式未处理、明确保留与逐项解决分别记录',async t=>{
  const data=await first(t)
  const {records,address,confirmationId}=data
  sendBack(data,1)
  const before=view(data,1)
  assert.ok(before.returned)
  assert.deepEqual(before.items.map(({id,text,required,raised})=>({id,text,required,raised})),
    issues.map((item,index)=>({...item,id:index+1,raised:1})))
  // 仅单列日期分歧；没有提供姓名的意见应保留原号和要求，不能因模型未提及而消失。
  const attemptId=await attempt(data,1)
  append(data,{parentVersion:1,body:revised,attemptId},[answer])
  const [one,two]=view(data,2).items
  assert.equal(one.reply,answer.reply)
  assert.deepEqual([one.paragraph,one.evidenceVersion,one.replyVersion],[4,2,2])
  assert.ok(one.raisedAt>0 && one.repliedAt!>=one.raisedAt)
  // 回应与核对是两个不同事实，模型给出依据后仍须用户明确决定。
  assert.ok(one.needsReview && two.needsReview)
  assert.deepEqual([one.decision,two.reply,two.paragraph,two.decision],[undefined,undefined,null,undefined])
  assert.throws(()=>decide(data,2,1,'pending'),/INVALID_REQUEST/)
  assert.throws(()=>decide(data,2,2,'resolved'),/SOURCE_CHANGED/)
  decide(data,2,1,'resolved')
  decide(data,2,2,'pending')
  const checked=view(data,2)
  assert.deepEqual(checked.items.map(item=>item.decision),['resolved','pending'])
  assert.ok(checked.items.every(item=>!item.needsReview && item.decisionVersion===2 && item.decidedAt!>=item.raisedAt))
  // 同一决定重复到达不改时间，不同决定不覆盖。重新打开后仍能看到每版的原始状态。
  decide(data,2,1,'resolved')
  assert.throws(()=>decide(data,2,1,'pending'),/REVISION_CONFLICT/)
  records.db.close()
  const reopened=new Records(data.root)
  try {
    assert.deepEqual(feedbackStatus(reopened,address,confirmationId,1),before)
    assert.deepEqual(feedbackStatus(reopened,address,confirmationId,2),checked)
  } finally {reopened.db.close()}
})

test('T10 另存后沿用日期依据，缺乏出处的拍板人须在新版再次明确保留',async t=>{
  const data=await first(t)
  const {records,address,confirmationId}=data
  sendBack(data,1)
  const attemptId=await attempt(data,1)
  append(data,{parentVersion:1,body:revised,attemptId},[answer])
  decide(data,2,1,'resolved')
  decide(data,2,2,'pending')
  assert.ok(reviewStatus(records,address,confirmationId,2).canAccept)
  // 第二条没有可定位的回应。仅添加说明也不能把上版的保留意见当成本版的确认。
  append(data,{parentVersion:2,body:revised+'\n人工补充：上线前再次核对。'})
  const [date,owner]=view(data,3).items
  assert.deepEqual([date.decision,date.decisionVersion,date.evidenceVersion],['resolved',2,3])
  assert.ok(owner.needsReview&&owner.decision===undefined)
  assert.equal(reviewStatus(records,address,confirmationId,3).canAccept,false)
  assert.throws(()=>decide(data,3,2,'resolved'),/SOURCE_CHANGED/)
  decide(data,3,2,'pending')
  assert.deepEqual(reviewStatus(records,address,confirmationId,3),{accepted:false,canAccept:true})
  assert.equal(view(data,2).items[1].decisionVersion,2)
  assert.equal(view(data,3).items[1].decisionVersion,3)
})

test('DOC-02 人工另存仅沿用未变的依据，修改或移除原段落需要重新核对',async t=>{
  const data=await first(t)
  sendBack(data,1)
  const attemptId=await attempt(data,1)
  append(data,{parentVersion:1,body:revised,attemptId},[answer,{id:2,reply:'原文只有角色没有姓名',paragraph:2}])
  decide(data,2,1,'resolved')
  decide(data,2,2,'pending')
  const original=view(data,2)
  // 在末尾补充人工说明，原来的第 2、4 段和出处不变，可以沿用原始决定及其真实时间。
  append(data,{parentVersion:2,body:revised+'\n人工补充：请周三跟进。'})
  assert.deepEqual(view(data,3).items,original.items.map(item=>({...item,evidenceVersion:3})))
  const changed=revised.replace('两个日期仍有分歧','日期需再次核对')
  append(data,{parentVersion:3,body:changed})
  const [firstChange,unchanged]=view(data,4).items
  assert.ok(firstChange.needsReview)
  assert.deepEqual([firstChange.paragraph,firstChange.reply,firstChange.decision],[null,undefined,undefined])
  assert.equal(unchanged.decision,'pending')
  assert.throws(()=>decide(data,4,1,'resolved'),/SOURCE_CHANGED/)
  // 删除带编号原文时，后续段落移到原位置，不能拿新段落为原意见背书。
  append(data,{parentVersion:4,body:changed.split('\n').filter((_,i)=>i!==1).join('\n')})
  assert.ok(view(data,5).items.every(item=>item.needsReview && !item.decision))
  assert.deepEqual(view(data,2),original)
  assert.equal(data.records.db.prepare('SELECT count(*) n FROM task_runs').get()?.n,2)
})

test('DOC-02 再次退回沿用编号，旧版不接受新判断，新执行回应不转移原决定',async t=>{
  const data=await first(t)
  sendBack(data,1)
  const firstRun=await attempt(data,1)
  append(data,{parentVersion:1,body:revised,attemptId:firstRun},[answer])
  decide(data,2,1,'resolved')
  // 第二次退回给第三条意见分配新号，第一版的历史清单不受影响。
  sendBack(data,2,[{text:'补充进度',required:true}])
  const previous=view(data,2)
  assert.deepEqual(previous.items.map(item=>[item.id,item.raised]),[[1,1],[2,1],[3,2]])
  assert.equal(view(data,1).items.length,2)
  assert.throws(()=>sendBack(data,2),/REVISION_CONFLICT/)
  assert.throws(()=>decide(data,2,2,'pending'),/REVISION_CONFLICT/)
  const secondRun=await attempt(data,2)
  append(data,{parentVersion:2,body:revised,attemptId:secondRun},[{id:3,reply:'全部已解决',paragraph:null}])
  assert.ok(view(data,3).items.every(item=>!item.decision && item.needsReview))
  // 明确宣称已解决也不能替代依据，更不能替代人工核对。
  assert.throws(()=>decide(data,3,3,'resolved'),/SOURCE_CHANGED/)
  assert.throws(()=>decide(data,3,3,'pending'),/INVALID_REQUEST/)
  assert.throws(()=>sendBack(data,1),/REVISION_CONFLICT/)
  assert.deepEqual(view(data,2),previous)
})

test('DOC-02 编号、证据或权限异常整批回滚，未提交的新版不能单独留下回应',async t=>{
  const data=await first(t)
  const {records,address,other,confirmationId}=data
  assert.throws(()=>returnDocument(records,address,confirmationId,1,issues),/INVALID_REQUEST/)
  assert.throws(()=>sendBack(data,1,[]),/INVALID_REQUEST/)
  assert.throws(()=>sendBack(data,1,[issues[0],{text:'  ',required:false}]),/INVALID_REQUEST/)
  assert.deepEqual(view(data,1),{returned:false,items:[]})
  // 另一个聊天不能看到或写入本任务意见，缺失版本也不能静默回退到最新版。
  assert.throws(()=>feedbackStatus(records,other,confirmationId,1),/SCOPE_DENIED/)
  assert.throws(()=>sendBack({...data,address:other},1),/SCOPE_DENIED/)
  assert.throws(()=>view(data,2),/REVISION_CONFLICT/)
  sendBack(data,1)
  const input={parentVersion:1,body:revised,attemptId:await attempt(data,1)}
  // 伪造用户决定、重复编号、无效段落都须回滚正文，允许同一尝试重新保存，不增加调用。
  const forged={...answer,decision:'resolved'}
  for (const row of [forged,{...answer,id:3},{...answer,paragraph:5},{...answer,reply:' '}]) {
    assert.throws(()=>append(data,input,[row]),/INVALID_REQUEST|SOURCE_CHANGED/)
    assert.equal(readDocument(records,address,confirmationId)?.version,1)
  }
  assert.throws(()=>append(data,input,[answer,answer]),/INVALID_REQUEST/)
  // 模拟第二条回应保存失败，检查首条和文档版本是否一起回滚。
  records.db.exec("CREATE TEMP TRIGGER deny_answer BEFORE INSERT ON feedback_answers WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'模拟存储失败'); END")
  assert.throws(()=>append(data,input,[answer]),/模拟存储失败/)
  assert.equal(records.db.prepare('SELECT count(*) n FROM feedback_answers').get()?.n,0)
  assert.equal(readDocument(records,address,confirmationId)?.version,1)
  records.db.exec('DROP TRIGGER deny_answer')
  append(data,input,[answer])
  assert.throws(()=>localDecision(records,true,()=>respondToFeedback(records,address,confirmationId,2,[answer])),/REVISION_CONFLICT/)
  assert.throws(()=>decide({...data,address:other},2,1,'resolved'),/SCOPE_DENIED/)
  // 旧任职失效后，历史意见和用户决定同样不得被另一任职读写。
  records.db.exec('UPDATE posts SET permission=permission+1')
  assert.throws(()=>view(data,2),/SCOPE_DENIED/)
  assert.throws(()=>decide(data,2,1,'resolved'),/SCOPE_DENIED/)
})

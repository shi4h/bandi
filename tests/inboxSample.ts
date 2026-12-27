import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lstatSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {confirmTask,localDecision,type Simulation} from '../desktop/dispatch'
import {submitDocument} from '../desktop/document'
import {beginHistory,finishHistory,recordEvent} from '../desktop/history'
import {personalSources} from '../desktop/inboxPersonal'
import {Records,type Address} from '../desktop/records'
import {acceptDocument} from '../desktop/review'
import {preview,resolveSelection} from '../desktop/sources'
import {simulateStep} from '../desktop/step'
import {prepareTask} from '../desktop/task'

// 仅由本轮已验证的自动实窗包注入。角色、回执和权限锚点不得来自窗口输入。
declare const __INBOX_SAMPLE_PROFILE__:string
const title='核对个人周报'
const marker=randomUUID().slice(0,8)
const question='请核对虚构周报的日期 · '+marker
const sentence='本周例会改到周四，等待最终确认。样本 '+marker
type Proof={address:Address,confirmationId:string,taskId:string,deliveryId:string,digest:string,version:number,permission:number}
let proof:Proof|undefined

/** 只打开本轮脚本已经核实的演练库。Records 自行复核库标识与版本，拒绝初始化缺失的数据库。 */
function connect() {
  const file=lstatSync(join(__INBOX_SAMPLE_PROFILE__,'bandi-p2.sqlite'))
  assert.ok(file.isFile()&&file.nlink===1)
  return new Records(__INBOX_SAMPLE_PROFILE__,{initialize:()=>{throw Error('不允许新建或修复资料库')}})
}

/** 仅为资料 Bot 聊天写入本轮虚构问答。无客户端、命令、文件动作或权限请求，调用次数保持零。 */
function questionRecord(records:Records,address:Address,source?:ReturnType<typeof resolveSelection>) {
  const owner={...address,attemptId:randomUUID(),requestId:randomUUID()}
  const {permission,botId,skill,skillRevision}=records.locate(address)
  localDecision(records,true,()=>{
    const {scopeId,chatId}=address
    records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
    // 第一问形成正式草案来源，第二问单列失联，两份问题不能共用回合或引用。
    beginHistory(records.db,owner,{...address,revision:0,botId,permission,skill,skillRevision,engine:'Codex',
      question:source?'整理虚构周报':question,sources:source?[source]:[]},
    {profileRef:'虚构',clientVersion:'虚构',model:'虚构',policyRevision:'1'})
  })
  if (source) assert.ok(finishHistory(records,owner,1,{...owner,output:[
    {type:'message',state:'completed',text:'本周例会有改期记录。',citations:[1]}]}))
  else assert.ok(recordEvent(records,{...owner,kind:'unknown',seq:1}))
  return owner.attemptId
}

/** 选入本档唯一新建的虚构原件。正式版本只由原任务接收方写入，回执回显原尝试、会话和回合。 */
async function publish(records:Records,address:Address) {
  const path=join(dirname(__INBOX_SAMPLE_PROFILE__),'周报样本-'+marker+'.md')
  writeFileSync(path,sentence,{flag:'wx'})
  const {id,version}=preview(path)
  const attemptId=questionRecord(records,address,resolveSelection({path,id,version,location:'第 1 段'}))
  // 模拟接收方只有本次明确选取的一段。草案、受理、模拟提交和文档发布仍走各自的原业务入口。
  const draft=prepareTask(records,address,{attemptId,revision:0,goal:title,criteria:'注明例会改期依据',
    owner:'research',engine:'Codex',indices:[0]})
  const target:Simulation={purpose:'task-simulation',scopeId:address.scopeId,engine:'Codex',
    profileRef:'本轮模拟',model:'本地接收方',policyRevision:'1'}
  const confirmationId=randomUUID()
  confirmTask(records,address,{requestId:confirmationId,revision:draft.revision,attemptId,allowance:1},target,[path])
  // 不连接执行器。回调只合成带原段落编号的虚构结果，不自行决定验收。
  const claim={confirmationId,target,paths:[path],claimId:randomUUID()}
  await simulateStep(records,address,claim,async ({attemptId,sessionId,turnId})=>
    ({attemptId,sessionId,turnId,state:'submitted',result:sentence+' [1]'}))
  const doc=submitDocument(records,address,confirmationId)
  const {taskId,deliveryId,digest}=doc
  return {address,confirmationId,taskId,deliveryId,digest,version:doc.version,permission:draft.permission}
}

/** 只接受个人业务表为空且原任职仍在的新样本。不会碰其他范围的任务、排队、额度或聊天。 */
export async function seed() {
  assert.ok(!proof)
  const records=connect()
  try {
    const {db}=records
    const {scopeId,chats}=records.locate()
    assert.equal(chats.length,2)
    assert.equal(chats[1].title,'资料 Bot')
    // 主会话可以已有本档 P2 分工，但个人问答和文档必须仍未开始。
    for (const table of ['attempts','local_tasks','documents','document_acceptances'])
      assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get()?.n,0)
    const address={scopeId,chatId:chats[1].chatId}
    proof=await publish(records,address)
    questionRecord(records,address)
    // 明确核对两个独立事项已经可以从 HOME-01 实际投影读出，原始凭据仅在本模块内存保存。
    assert.deepEqual(personalSources(records).map(row=>row.kind).sort(),['accept','unknown'])
    return {title,marker,question,version:proof.version}
  } finally {records.db.close()}
}

/** 用两次独立答复验证原版幂等。只返回验收次数，不返回原文或可继续使用的凭据。 */
export function accept() {
  assert.ok(proof)
  const {address,confirmationId,version,deliveryId,digest,taskId}=proof
  const records=connect()
  try {
    // 两个请求号必须各有受理记录，同时共享原始验收号和首次决定时间。
    const decisions=[0,1].map(()=>acceptDocument(records,address,confirmationId,{requestId:randomUUID(),deliveryId,version,digest}))
    assert.deepEqual(decisions[0],decisions[1])
    const result=records.db.prepare(`SELECT count(DISTINCT a.reviewId) AS decisions,count(r.requestId) AS receipts
      FROM document_acceptances a JOIN acceptance_requests r ON a.reviewId=r.reviewId WHERE a.taskId=?`).get(taskId)
    assert.deepEqual({...result},{decisions:1,receipts:2})
    return {...result,version,same:true}
  } finally {records.db.close()}
}

/** 只模拟本档资料 Bot 原权限版本作废，不动组织总管和项目任职。此操作应放在检查旧决定之后。 */
export function revoke() {
  assert.ok(proof)
  const {address,permission}=proof
  const records=connect()
  try {
    const owner=records.locate(address)
    assert.equal(owner.botId,'research')
    // 先核对当前仍为原权限，不能修改新的授权版本或另一个测试库。
    const result=records.db.prepare(`UPDATE posts SET permission=permission+1 WHERE scope=? AND bot='research'
      AND permission=? AND active=1 AND EXISTS (SELECT 1 FROM documents WHERE taskId=? AND digest=?)`)
      .run(address.scopeId,permission,proof.taskId,proof.digest)
    assert.equal(result.changes,1)
    assert.deepEqual(personalSources(records),[])
    return {visible:0}
  } finally {records.db.close()}
}

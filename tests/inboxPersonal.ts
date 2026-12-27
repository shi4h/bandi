import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {confirmTask,localDecision,type Simulation} from '../desktop/dispatch'
import {appendDocument,bindDocumentSources,submitDocument} from '../desktop/document'
import {finishExport,reserveExport} from '../desktop/exportLedger'
import {respondToFeedback} from '../desktop/feedback'
import {beginHistory,finishHistory,recordEvent} from '../desktop/history'
import {personalDetail,personalOutcome,personalSources} from '../desktop/inboxPersonal'
import {initializeOrg} from '../desktop/orgRecords'
import {Records} from '../desktop/records'
import {reviewStatus,acceptDocument} from '../desktop/review'
import {revise} from '../desktop/revision'
import {preview,resolveSelection} from '../desktop/sources'
import {cancelTask,prepareTask} from '../desktop/task'

const fact='虚构日期为 6 月 18 日。'
const body=fact+' [1]'
const goal='整理例会结论'

/** 每例只创建一个新的 P2 隔离库和一份虚构资料。问答仅登记本地受理事实，不提供运行器。 */
function sample(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'bandi-home-personal-'))
  const records=new Records(root,{initialize:initializeOrg})
  t.after(()=>records.db.close())
  const {scopeId,chatId,botId,permission,skill,skillRevision,chats}=records.locate()
  const path=join(root,'例会样本.md')
  writeFileSync(path,fact+'\n\n隐藏段落',{flag:'wx'})
  // 只冻结明确选中的第一段，不能在回查时重新读取文件内容。
  const {id,version}=preview(path)
  const source=resolveSelection({path,id,version,location:'第 1 段'})
  const address={scopeId,chatId},owner={...address,attemptId:randomUUID(),requestId:randomUUID()}
  localDecision(records,true,()=>{
    records.db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
    beginHistory(records.db,owner,{...address,revision:0,botId,permission,skill,skillRevision,engine:'Codex',
      question:'原始问题仅供定位',sources:[source]},{profileRef:'虚构',clientVersion:'虚构',model:'虚构',policyRevision:'1'})
  })
  return {records,owner,address,root,path,other:chats[1].chatId}
}

/** 确认前先登记已定稿的原问答。试验只使用临时虚构文件和模拟目标，绝不启动执行器。 */
function draft(t:TestContext) {
  const data=sample(t)
  const {records,owner,address}=data
  assert.ok(finishHistory(records,owner,1,{...owner,output:[
    {state:'completed',type:'message',text:'仅此聊天可见的原答复',citations:[1]}]}))
  const form={attemptId:owner.attemptId,revision:0,goal,criteria:'保留日期出处',owner:'research',engine:'Codex' as const,indices:[0]}
  const current=prepareTask(records,address,form)
  return {...data,form:{...form,revision:current.revision}}
}

/** 同一修订由两个请求确认，后续任务、交付和待办只能认一份实际决定。 */
function confirmed(t:TestContext) {
  const data=draft(t)
  const {records,address,path,form}=data
  const [before]=personalSources(records)
  const target:Simulation={purpose:'task-simulation',scopeId:address.scopeId,engine:'Codex',
    profileRef:'虚构任务',model:'模拟',policyRevision:'1'}
  const input={requestId:randomUUID(),attemptId:form.attemptId,revision:form.revision,allowance:1}
  const accepted=confirmTask(records,address,input,target,[path])
  confirmTask(records,address,{...input,requestId:randomUUID()},target,[path])
  // 不把第二次受理编号当成新任务，也不能通过旧草案获得当前正文。
  assert.match(personalOutcome(records,before)??'',/已确认派发/)
  assert.equal(personalDetail(records,before),undefined)
  assert.deepEqual(personalSources(records).map(row=>row.group),['running'])
  const view={...address,confirmationId:input.requestId,viewId:randomUUID(),revision:0}
  return {...data,accepted,view}
}

/** 只注入模拟回执，并按原任务冻结选区摘要。提交和文档保存分开，由各用例控制时序。 */
function receipt(data:ReturnType<typeof confirmed>,state:'unknown'|'failed'|'submitted') {
  const {records,accepted}=data
  const {db}=records,attemptId=randomUUID()
  localDecision(records,true,()=>{
    // 领取要求先冻结依据。直接写终态会被原服务拒绝，必须按原顺序先留待核实尝试，再补回执。
    db.prepare("INSERT INTO task_runs VALUES(?,?,?,?,?,'unknown',NULL,?)").run(attemptId,randomUUID(),accepted.queueId,
      randomUUID(),randomUUID(),Date.now())
    bindDocumentSources(records,attemptId,[{number:1,text:fact}])
    db.prepare('UPDATE task_runs SET state=?,result=? WHERE id=?').run(state,state==='submitted'?body:null,attemptId)
    db.prepare('UPDATE task_queue SET state=? WHERE id=?').run(state,accepted.queueId)
  })
  return attemptId
}

/** 首版正式发布才可验收。改写本例虚构原件，回查仍只允许使用已冻结的版本和证据。 */
function published(t:TestContext) {
  const data=confirmed(t)
  const {records,address,view,path}=data
  receipt(data,'submitted')
  assert.deepEqual(personalSources(records).map(row=>row.kind),['failure'])
  const doc=submitDocument(records,address,view.confirmationId)
  writeFileSync(path,'新版内容不应混入已保存文档')
  const [review]=personalSources(records)
  assert.equal(review.kind,'accept')
  assert.equal(review.version,1)
  return {...data,doc,review}
}

test('个人问答失联只待核实，失败后旧请求只读，任职权限变更立即隐藏',t=>{
  const {records,owner,other}=sample(t)
  const [prior]=personalSources(records)
  assert.equal(prior.kind,'unknown')
  assert.ok(!JSON.stringify(prior).includes('原始问题'))
  assert.equal(personalDetail(records,prior)?.body,'原始问题仅供定位')
  // 原问答不得因另一个真实存在的聊天具有同一任职而串到该聊天。
  assert.ok(prior.target.page==='chat')
  assert.equal(personalDetail(records,{...prior,target:{...prior.target,chatId:other}}),undefined)
  assert.ok(recordEvent(records,{...owner,kind:'finished',state:'failed',seq:1}))
  const [failed]=personalSources(records)
  assert.equal(failed.kind,'failure')
  assert.equal(failed.decision,prior.decision)
  assert.notEqual(failed.revision,prior.revision)
  assert.match(personalOutcome(records,prior)??'',/失败/)
  // 原请求失权后，连失败状态也不能从旧通知再次取得。
  records.db.exec('UPDATE posts SET permission=permission+1')
  assert.deepEqual(personalSources(records),[])
  assert.equal(personalOutcome(records,prior),undefined)
  assert.equal(personalDetail(records,failed),undefined)
})

test('个人草案只认当前修订，聊天编辑不影响原待办，取消后不可跳回正文',t=>{
  const {records,address,form}=draft(t)
  const [first]=personalSources(records)
  assert.equal(first.kind,'dispatch')
  records.db.exec("UPDATE chats SET revision=revision+1,body='其他编辑'")
  assert.deepEqual(personalSources(records),[first])
  prepareTask(records,address,{...form,goal:'密钥不应出现在列表'})
  // 新稿取回的标题须脱敏，旧稿没有被用户明确确认或取消。
  assert.equal(personalDetail(records,first),undefined)
  assert.equal(personalOutcome(records,first),undefined)
  const [second]=personalSources(records)
  assert.equal(second.title,'个人任务草案')
  cancelTask(records,address,{attemptId:form.attemptId,revision:2})
  assert.deepEqual(personalSources(records),[])
  assert.match(personalOutcome(records,second)??'',/已取消/)
})

test('同一任务多回执、未知结果和确切失败均按原尝试去重，不新建执行',t=>{
  const data=confirmed(t)
  const {records,accepted}=data
  const id=receipt(data,'unknown')
  const [unknown]=personalSources(records)
  assert.equal(unknown.kind,'unknown')
  // 模拟原尝试迟到的明确失败回执，核对旧结果不会重放业务。
  records.db.prepare("UPDATE task_runs SET state='failed' WHERE id=?").run(id)
  records.db.prepare("UPDATE task_queue SET state='failed' WHERE id=?").run(accepted.queueId)
  assert.match(personalOutcome(records,unknown)??'',/失败/)
  assert.deepEqual(personalSources(records).map(row=>row.kind),['failure'])
  assert.equal(records.db.prepare('SELECT count(*) n FROM task_runs').get()?.n,1)
})

test('只读快照定位具体版本，导出待核实不重新开放验收，原权限撤销后无正文与回执',t=>{
  const {records,doc,view,review,address,root}=published(t)
  const {deliveryId,version,digest}=doc
  const {confirmationId}=view
  const detail=localDecision(records,false,()=>personalDetail(records,review))
  assert.equal(detail?.body,body)
  assert.ok(detail?.evidence.some(line=>line.includes('第 1 段')))
  assert.doesNotMatch(JSON.stringify(detail),/隐藏段落|新版内容|原答复|原始问题/)
  // 两个受理号确认同一版本，原决定只有一个，近期交付也只有一项。
  for (let i=0;i<2;i++) acceptDocument(records,address,confirmationId,{requestId:randomUUID(),version,deliveryId,digest})
  assert.match(personalOutcome(records,review)??'',/v1 已验收/)
  assert.equal(personalDetail(records,review),undefined)
  const reviewId=reviewStatus(records,address,confirmationId,version).reviewId!
  const choice={...view,op:'task.exportConfirm' as const,requestId:randomUUID(),exportId:randomUUID(),version,deliveryId,digest}
  // 仅写演练库中的原核对号，不触碰实际导出目标。
  localDecision(records,true,()=>reserveExport(records,choice,reviewId,
    {path:join(root,'不应泄露的目标.md'),parent:root,exists:false,size:0}))
  const [recent,pending]=personalSources(records)
  assert.equal(recent.kind,'recent')
  assert.equal(pending.kind,'unknown')
  assert.doesNotMatch(JSON.stringify(personalDetail(records,pending)),/不应泄露的目标/)
  finishExport(records,choice,{state:'failed'})
  assert.match(personalOutcome(records,pending)??'',/导出失败/)
  assert.deepEqual(personalSources(records).map(row=>row.kind),['recent','failure'])
  // 新一次选择取消后，旧失败只能回看原结果，不能跳到新目标或显示已失效的旧正文。
  const failure=personalSources(records)[1]
  const next={...choice,op:'task.exportCancel' as const,requestId:randomUUID(),exportId:randomUUID()}
  localDecision(records,true,()=>reserveExport(records,next,reviewId,
    {path:join(root,'后一次选择.md'),parent:root,exists:false,size:0}))
  assert.equal(personalDetail(records,failure),undefined)
  assert.match(personalOutcome(records,failure)??'',/导出失败/)
  assert.deepEqual(personalSources(records).map(row=>row.kind),['recent'])
  // 组织总管仍在任，不能借该权限读取资料 Bot 的历史或旧验收。
  records.db.exec('UPDATE posts SET active=0')
  assert.deepEqual(personalSources(records),[])
  assert.equal(personalDetail(records,recent),undefined)
  assert.equal(personalOutcome(records,review),undefined)
})

test('退回按真实额度受阻，逐项核对与整版验收分开，缺少本版依据不可标为可解决',t=>{
  const data=published(t)
  const {records,address,view,review}=data
  const items=[{text:'核对日期',required:true},{text:'列出负责人',required:false},{text:'补上地点',required:true}]
  revise(records,{...view,version:1,op:'task.return',requestId:randomUUID(),items})
  const [budget]=personalSources(records)
  assert.equal(budget.kind,'budget')
  assert.match(personalOutcome(records,review)??'',/v1 已退回/)
  // 用户另行追加额度。尚未执行时仅显示重做等待，不能再弹出原验收。
  revise(records,{...view,version:1,op:'task.allow',requestId:randomUUID(),budgetRevision:1})
  assert.match(personalOutcome(records,budget)??'',/额度已追加/)
  assert.deepEqual(personalSources(records).map(row=>row.group),['running'])
  const attemptId=receipt(data,'submitted')
  localDecision(records,true,()=>{
    appendDocument(records,address,view.confirmationId,{attemptId,parentVersion:1,body})
    respondToFeedback(records,address,view.confirmationId,2,[{id:1,reply:'日期在首段',paragraph:1}])
  })
  // 有回应的必需项与可明确保留的可选项各一份，另一个必需项缺少证据。
  const rows=personalSources(records)
  assert.deepEqual(rows.map(row=>row.kind),['answer','answer','unknown'])
  assert.equal(new Set(rows.map(row=>row.decision)).size,3)
  assert.ok(personalDetail(records,rows[0])?.evidence.some(line=>line.includes('日期在首段')))
  assert.doesNotMatch(JSON.stringify(personalDetail(records,rows[0])),/列出负责人|补上地点/)
  // 不同意见只能回查自身的人工决定，已解决及明确保留都不再占用待办。
  const action={...view,version:2,op:'task.decide' as const}
  revise(records,{...action,id:1,requestId:randomUUID(),decision:'resolved'})
  revise(records,{...action,id:2,requestId:randomUUID(),decision:'pending'})
  assert.match(personalOutcome(records,rows[0])??'',/解决/)
  assert.match(personalOutcome(records,rows[1])??'',/保留/)
  assert.deepEqual(personalSources(records).map(row=>row.kind),['unknown'])
  assert.equal(personalDetail(records,review),undefined)
  assert.match(personalOutcome(records,review)??'',/v1 已退回/)
  assert.match(personalOutcome(records,budget)??'',/v1 的重做额度已追加/)
})

test('人工另存替换待验收版本，旧通知不跳新版且不能推断用户已接受',t=>{
  const {records,view,review}=published(t)
  revise(records,{...view,op:'task.edit',requestId:randomUUID(),version:1,body:body+'\n用户另加的说明'})
  const [next]=personalSources(records)
  assert.equal(next.kind,'accept')
  assert.equal(next.version,2)
  assert.notEqual(next.decision,review.decision)
  // 同一交付号不能当成同一决定。即便原件仍在，也不可拿新版本打开旧请求。
  assert.equal(personalDetail(records,review),undefined)
  assert.equal(personalOutcome(records,review),undefined)
  assert.match(personalDetail(records,next)?.body??'',/用户另加/)
  records.db.exec('UPDATE skills SET revision=revision+1')
  assert.deepEqual(personalSources(records),[])
  assert.equal(personalDetail(records,next),undefined)
})

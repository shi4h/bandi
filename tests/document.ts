import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {test} from 'node:test'
import {confirmTask,inspectTask,localDecision} from '../desktop/dispatch'
import {readDocument,submitDocument,verifyDocumentSource} from '../desktop/document'
import {Records} from '../desktop/records'
import {simulateStep} from '../desktop/step'
import {setup,finish,facts,locations,pending,report} from './documentFixture'

test('DOC-01 三条周报事实逐一回查，双回执和重启都只返回原首版，删除或替换文件不改写正文',async t=>{
  const data=setup(t)
  const {records,root,address,paths,claim,confirmationId,input,draft}=data
  const candidate=await finish(data)
  assert.equal(candidate.taskState,'waiting')
  assert.equal(readDocument(records,address,confirmationId),undefined)
  const doc=submitDocument(records,address,confirmationId)
  // 交付尝试不能借用来源回答的编号，文档展示的是原选区的实际顺序与位置。
  assert.notEqual(doc.attemptId,input.attemptId)
  assert.equal(doc.attemptId,candidate.attempts[0].id)
  assert.deepEqual(doc,{deliveryId:doc.deliveryId,taskId:candidate.taskId,attemptId:doc.attemptId,
    version:1,parentVersion:null,author:draft.owner,body:report,digest:createHash('sha256').update(report).digest('hex'),
    sources:draft.sources,paragraphs:[...facts.map((text,i)=>({text,source:i+1})),{text:pending,source:null}]})
  assert.equal(inspectTask(records,address,confirmationId).taskState,'review')
  for (const [index,path] of paths.entries()) {
    assert.equal(doc.sources[index].location,locations[index])
    assert.deepEqual(verifyDocumentSource(records,address,confirmationId,index,path),{available:true,text:facts[index]})
  }
  // 第二个确认回执指向同一任务，不产生另一版。读事务内复用同一快照，禁止嵌套开启事务。
  const another=randomUUID()
  confirmTask(records,address,{...input,requestId:another},claim.target,[])
  assert.deepEqual(submitDocument(records,address,another),doc)
  assert.deepEqual(localDecision(records,false,()=>readDocument(records,address,another)),doc)
  assert.throws(()=>records.db.exec("UPDATE documents SET body='覆盖'"),/REVISION_CONFLICT/)
  records.db.close()
  // 撤掉周一原件并替换周三同名文件。第三条仍可独立打开，不回显替换内容或无效路径。
  fs.unlinkSync(paths[0])
  fs.writeFileSync(paths[1],'无关替换版本')
  const back=new Records(root)
  t.after(()=>back.db.close())
  for (const index of [0,1]) assert.deepEqual(verifyDocumentSource(back,address,another,index,paths[index]),{available:false})
  assert.deepEqual(verifyDocumentSource(back,address,another,2,paths[2]),{available:true,text:facts[2]})
  assert.deepEqual(readDocument(back,address,confirmationId),doc)
  assert.deepEqual(submitDocument(back,address,confirmationId),doc)
  assert.equal(back.db.prepare('SELECT count(*) n FROM documents').get()?.n,1)
  assert.equal(inspectTask(back,address,confirmationId).started,1)
})

test('DOC-01 第三条出处保存失败回滚整版，原候选仍可重试且不重新领取任务',async t=>{
  const data=setup(t)
  const {records,address,confirmationId}=data
  const before=await finish(data)
  records.db.exec(`CREATE TEMP TRIGGER fail_source BEFORE INSERT ON document_sources
    WHEN NEW.number=3 BEGIN SELECT RAISE(ABORT,'模拟来源保存失败'); END`)
  assert.throws(()=>submitDocument(records,address,confirmationId),/模拟来源保存失败/)
  // 必须连正文及前两处引用一起回滚，待验收不能只由候选状态决定。
  assert.equal(readDocument(records,address,confirmationId),undefined)
  for (const table of ['documents','document_sources'])
    assert.equal(records.db.prepare('SELECT count(*) n FROM '+table).get()?.n,0)
  assert.deepEqual(inspectTask(records,address,confirmationId),before)
  records.db.exec('DROP TRIGGER fail_source')
  assert.equal(submitDocument(records,address,confirmationId).body,report)
  assert.equal(inspectTask(records,address,confirmationId).started,1)
})

test('DOC-01 不得发布未领取、失联、明确失败或没有出处的片段',async t=>{
  for (const failed of [true,false]) {
    const {records,address,confirmationId,claim}=setup(t)
    assert.throws(()=>submitDocument(records,address,confirmationId),/OUTCOME_UNKNOWN/)
    await simulateStep(records,address,claim,async ({attemptId,turnId,sessionId})=>{
      if (!failed) throw Error('模拟失联')
      return {attemptId,turnId,sessionId,state:'failed'}
    })
    // 不把失联或失败当作可供验收的空成果。
    assert.throws(()=>submitDocument(records,address,confirmationId),/OUTCOME_UNKNOWN/)
    assert.equal(readDocument(records,address,confirmationId),undefined)
  }
})

test('DOC-01 伪造编号、串用位置、改写原文及未标明待核实的断言都不能进入首版',async t=>{
  for (const text of [report.replace('[1]','[4]'),report.replace('[1]','[2]'),report.replace('[1]','[0]'),
    report.replace('建议改到','正式改到'),report.replace(' [2]',''),report.replace('待核实：',''),pending+' [9]']) {
    const data=setup(t)
    const {records,address,confirmationId}=data
    await finish(data,text)
    assert.throws(()=>submitDocument(records,address,confirmationId),/SOURCE_CHANGED/)
    assert.equal(readDocument(records,address,confirmationId),undefined)
    assert.equal(inspectTask(records,address,confirmationId).taskState,'waiting')
  }
})

test('DOC-01 仅按确认方案重编号，支持多行原文和无材料时明确标注待核实的结论',async t=>{
  const data=setup(t,{multiline:true,indices:[2,0]})
  const {records,address,confirmationId}=data
  const second=facts[0]+'\n下一行仍属周一原文。'
  await finish(data,facts[2]+' [1]\n\n'+second+' [2]')
  const doc=submitDocument(records,address,confirmationId)
  assert.deepEqual(doc.paragraphs,[{text:facts[2],source:1},{text:second,source:2}])
  assert.deepEqual(doc.sources.map(item=>item.location),[locations[2],locations[0]])
  // 仅复制回答时无资料编号，不允许从当初已删减的来源中补造引用。
  const empty=setup(t,{indices:[]})
  await finish(empty,pending)
  const waiting=submitDocument(empty.records,empty.address,empty.confirmationId)
  assert.deepEqual(waiting.paragraphs,[{text:pending,source:null}])
  assert.deepEqual(waiting.sources,[])
})

test('DOC-01 异域、异聊天、失效任职或非法下标均不能查询首版或读取原文',async t=>{
  const data=setup(t)
  const {records,address,other,confirmationId,paths}=data
  await finish(data)
  submitDocument(records,address,confirmationId)
  const probe=t.mock.method(fs,'openSync')
  for (const index of [-1,0.5,3])
    assert.throws(()=>verifyDocumentSource(records,address,confirmationId,index,paths[0]),/SCOPE_DENIED/)
  // 首版已保存也不能代替当前权限。检查顺序须先核实范围再读取宿主重选的文件。
  for (const target of [other,{...address,scopeId:randomUUID()},address]) {
    if (target===address) records.db.exec('UPDATE posts SET permission=permission+1')
    assert.throws(()=>submitDocument(records,target,confirmationId),/SCOPE_DENIED/)
    assert.throws(()=>readDocument(records,target,confirmationId),/SCOPE_DENIED/)
    assert.throws(()=>verifyDocumentSource(records,target,confirmationId,0,paths[0]),/SCOPE_DENIED/)
  }
  assert.equal(probe.mock.callCount(),0)
})

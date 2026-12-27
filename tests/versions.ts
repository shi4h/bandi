import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test,type TestContext} from 'node:test'
import {localDecision} from '../desktop/dispatch'
import {appendDocument,bindDocumentSources,compareDocuments,readDocument,submitDocument,verifyDocumentSource} from '../desktop/document'
import {Records} from '../desktop/records'
import {facts,finish,pending,report,setup} from './documentFixture'

type Fixture=ReturnType<typeof setup>
const revised=report.replace(pending,'待核实：产品负责人尚未确定最终日期。')

/** 使用独立临时库、三个真实解析的虚构选区和本地模拟终态准备首版，不借用其他套件的运行记录。 */
async function published(t:TestContext) {
  const data=setup(t,{allowance:3})
  await finish(data)
  const first=submitDocument(data.records,data.address,data.confirmationId)
  return {...data,first}
}

/** 只模拟外层服务登记的一次独立重做回执。领取和结果状态分开写，未完成或换原件时不得产生新版。 */
function retry(data:Fixture,body:string,options:{complete?:boolean;texts?:string[]}={}) {
  const {records,accepted}=data
  const attemptId=randomUUID()
  localDecision(records,true,()=>{
    records.db.prepare("INSERT INTO task_runs VALUES(?,?,?,?,?,'unknown',NULL,?)")
      .run(attemptId,randomUUID(),accepted.queueId,randomUUID(),randomUUID(),Date.now())
    // 逐项冻结模拟投递的片段，只在明确收到终态的样本内补上结果。
    const excerpts=(options.texts??facts).map((text,i)=>({number:i+1,text}))
    bindDocumentSources(records,attemptId,excerpts)
    if (options.complete!==false) records.db.prepare("UPDATE task_runs SET state='submitted',result=? WHERE id=?")
      .run(body,attemptId)
  })
  return attemptId
}

/** 模拟调用者已取得本地写锁。复用现有版本边界，不在服务内启用另一层事务。 */
function append(data:Fixture,parentVersion:number,body:string,attemptId?:string) {
  const {records,address,confirmationId}=data
  return localDecision(records,true,()=>appendDocument(records,address,confirmationId,{parentVersion,body,attemptId}))
}

test('DOC-02 原任务重做后另存人工版，三版同一成果、不同父版，重启和旧回执不覆盖首版',async t=>{
  const data=await published(t)
  const {records,root,address,confirmationId,first,paths}=data
  const attempt=retry(data,revised)
  const second=append(data,1,revised,attempt)
  const manual='人工补充请产品负责人复核'
  const body=manual+'\n'+revised.replace(facts[1]+' [2]\n','')
  const third=append(data,2,body)
  // 人工继承上一版证据，不生成新的执行尝试。只有被删除的出处发生使用变化。
  assert.notEqual(first.attemptId,attempt)
  assert.deepEqual([first,second,third].map(doc=>[doc.version,doc.parentVersion,doc.author,doc.attemptId]),
    [[1,null,'research',first.attemptId],[2,1,'research',attempt],[3,2,'user',attempt]])
  assert.deepEqual(third.paragraphs[0],{text:manual,source:null,manual:true})
  assert.deepEqual(compareDocuments(second,third),{removed:[facts[1]],added:[manual],removedSources:[2],addedSources:[]})
  assert.deepEqual(compareDocuments(first,second),{removed:[pending],added:['待核实：产品负责人尚未确定最终日期。'],
    removedSources:[],addedSources:[]})
  // 重开连接按所见版本逐一检查，首版发布重送不能回退最新版本。
  records.db.close()
  const back=new Records(root)
  t.after(()=>back.db.close())
  for (const doc of [first,second,third]) {
    assert.equal(doc.deliveryId,first.deliveryId)
    assert.equal(doc.taskId,first.taskId)
    assert.deepEqual(readDocument(back,address,confirmationId,doc.version),doc)
  }
  assert.deepEqual(submitDocument(back,address,confirmationId),first)
  assert.deepEqual(readDocument(back,address,confirmationId),third)
  assert.equal(readDocument(back,address,confirmationId,4),undefined)
  // 同一编号只允许在使用了它的版本上回查。旧版仍按其原文核验，不能套用新版的引用列表。
  assert.deepEqual(verifyDocumentSource(back,address,confirmationId,{version:2,index:1},paths[1]),
    {available:true,text:facts[1]})
  assert.throws(()=>verifyDocumentSource(back,address,confirmationId,{version:3,index:1},paths[1]),/SCOPE_DENIED/)
  assert.equal(back.db.prepare('SELECT count(*) n FROM task_runs').get()?.n,2)
  assert.equal(back.db.prepare('SELECT count(*) n FROM local_tasks').get()?.n,1)
})

test('DOC-02 人工移除及恢复原引用按使用情况比较，重复段落和多行摘录保持原意',async t=>{
  const data=setup(t,{indices:[0],multiline:true})
  const text=facts[0]+'\n下一行仍属周一原文。'
  const citation=text+' [1]'
  await finish(data,citation)
  const first=submitDocument(data.records,data.address,data.confirmationId)
  // 人工段落不能自动升级为引用。重新引用时完整摘录必须仍满足当次投递的摘要。
  const second=append(data,1,'复核说明\n复核说明')
  const third=append(data,2,'复核说明\n'+citation)
  assert.deepEqual(second.paragraphs.map(p=>p.manual),[true,true])
  assert.deepEqual(third.paragraphs,[{text:'复核说明',source:null,manual:true},{text,source:1}])
  assert.deepEqual(compareDocuments(first,second),{removed:[text],added:['复核说明','复核说明'],
    removedSources:[1],addedSources:[]})
  assert.deepEqual(compareDocuments(second,third),{removed:['复核说明'],added:[text],removedSources:[],addedSources:[1]})
  assert.equal(first.attemptId,third.attemptId)
})

test('DOC-02 旧父版、跨聊天、伪造引用及事务外提交均拒绝，失败不影响任一已提交版本',async t=>{
  const data=await published(t)
  const {records,address,other,confirmationId,first}=data
  const input={parentVersion:1,body:'请再次核实'}
  assert.throws(()=>appendDocument(records,address,confirmationId,input),/INVALID_REQUEST/)
  assert.throws(()=>append({...data,address:other},1,input.body),/SCOPE_DENIED/)
  assert.throws(()=>readDocument(records,address,confirmationId,0),/INVALID_REQUEST/)
  // 人工改写原文时必须撤掉原引用，不能借原位置或错误编号替新表述背书。
  for (const body of ['日期已确定 [1]',facts[0]+' [2]',facts[0]+' [0]',facts[0]+' [01]','前置[1]伪造'])
    assert.throws(()=>append(data,1,body),/SOURCE_CHANGED/)
  records.db.exec(`CREATE TEMP TRIGGER block_version BEFORE INSERT ON document_sources
    WHEN NEW.version=2 AND NEW.number=2 BEGIN SELECT RAISE(ABORT,'版本引用失败'); END`)
  assert.throws(()=>append(data,1,input.body),/版本引用失败/)
  assert.deepEqual(readDocument(records,address,confirmationId),first)
  records.db.exec('DROP TRIGGER block_version')
  // 另一连接先保存后，原编辑窗口只能比较，不得覆盖或悄悄改用新父版。
  const second=new Records(data.root)
  t.after(()=>second.db.close())
  const winner=append({...data,records:second},1,'另一窗口的修订')
  assert.throws(()=>append(data,1,input.body),/REVISION_CONFLICT/)
  assert.deepEqual(readDocument(records,address,confirmationId),winner)
  assert.deepEqual(readDocument(records,address,confirmationId,1),first)
})

test('DOC-02 重做拒绝未完成、替换内容、复用尝试和扩大原选区，人工身份不能伪造机器人交付',async t=>{
  const data=await published(t)
  const {first}=data
  assert.throws(()=>append(data,1,first.body,first.attemptId),/REVISION_CONFLICT/)
  assert.throws(()=>append(data,1,revised,randomUUID()),/REVISION_CONFLICT/)
  const unfinished=retry(data,revised,{complete:false})
  assert.throws(()=>append(data,1,revised,unfinished),/REVISION_CONFLICT/)
  // 有新的提交记录但原文已经替换，不能通过换一组摘要给不同内容背书。
  const replaced=retry(data,revised,{texts:[facts[0],facts[1],'替换工作表']})
  assert.throws(()=>append(data,1,revised,replaced),/SOURCE_CHANGED/)
  const valid=retry(data,revised)
  assert.throws(()=>append(data,1,report,valid),/REVISION_CONFLICT/)
  const next=append(data,1,revised,valid)
  assert.throws(()=>append(data,2,revised,valid),/REVISION_CONFLICT/)
  assert.throws(()=>compareDocuments(first,{...next,taskId:randomUUID()}),/SCOPE_DENIED/)
})

test('DOC-02 仅调整段落顺序也能与父版区分，新增标题不误报原文重排',async t=>{
  const data=await published(t)
  const lines=data.first.body.split('\n')
  const moved=append(data,1,[lines[1],lines[0],...lines.slice(2)].join('\n'))
  assert.deepEqual(compareDocuments(data.first,moved),{
    reordered:true,added:[],removed:[],addedSources:[],removedSources:[]
  })
  const titled=append(data,2,'本周进展\n'+moved.body)
  assert.deepEqual(compareDocuments(moved,titled),{
    added:['本周进展'],removed:[],addedSources:[],removedSources:[]
  })
})

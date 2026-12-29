import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {Channel} from '../desktop/channel'
import type {Simulation} from '../desktop/dispatch'
import {beginHistory,finishHistory} from '../desktop/history'
import {Records} from '../desktop/records'
import {preview,resolveSelection} from '../desktop/sources'
import type {TaskDraft,TaskInput} from '../desktop/task'
import type {TaskHarness} from '../desktop/taskDesk'
import {facts,locations,report} from './documentFixture'

const {samples}=require('../scripts/samples.mjs') as {samples:(root:string)=>string[]}
const quick={goal:'整理本周工作进展',criteria:'标明原计划和评审建议，最终日期保留待确认'}
const message='两个日期不一致，最终日期待确认。'

/** 仅为当次隔离库写入零调用定稿。问答时的文件顺序与定稿引用不同，快捷卡必须按后者给出下标。 */
function answer(records:Records,root:string,withSources:boolean) {
  const {scopeId,chatId,revision,botId,permission,skill,skillRevision}=records.locate()
  const paths=withSources?samples(root).slice(0,3):[]
  const selected=paths.map((path,i)=>{
    const {id,version}=preview(path)
    return resolveSelection({path,id,version,location:locations[i]})
  })
  // 初始输入让表格排在第一位，答复先列两份会议记录，再引用工作表。
  const sources=withSources?[selected[2],selected[0],selected[1]]:[]
  const owner={scopeId,chatId,requestId:randomUUID(),attemptId:randomUUID()}
  const {db}=records
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(db,owner,{scopeId,chatId,revision,botId,permission,skill,skillRevision,engine:'Codex',
    question:'两份记录对上线日期的说法一致吗？',sources},
    {profileRef:'虚构问答',policyRevision:'1',clientVersion:'模拟',model:'虚构问答'})
  // 消息仅含核对结果，任务目标必须来自显式注入的独立宿主。
  const output=[{type:'message',state:'completed',text:message,citations:withSources?[2,3,1]:[]}]
  assert.ok(finishHistory(records,owner,1,{...owner,output}))
  return {view:{scopeId,chatId,revision,viewId:randomUUID()},attemptId:owner.attemptId,botId,paths}
}

/** 构造无问答提供方的全新模拟窗口。独立记录每次任务投递，不加载客户端或外部模型。 */
function fixture(t:TestContext,withSources=true) {
  const root=mkdtempSync(join(realpathSync(tmpdir()),'bandi-quick-'))
  const records=new Records(root)
  const {view,attemptId,botId,paths}=answer(records,root,withSources)
  // 真实文档没有可注入的模拟器。模拟用例只从原离线协议取投递形状，防止混用真实凭据。
  const calls:Parameters<import('../desktop/step').Simulator>[0][]=[]
  const target:Simulation={scopeId:view.scopeId,purpose:'task-simulation',engine:'Codex',model:'演练',
    profileRef:'独立任务配置',policyRevision:'1'}
  const harness:TaskHarness={quick:{...quick},target:()=>target,simulate:async packet=>{
    const {attemptId,sessionId,turnId}=packet
    calls.push(packet)
    return {attemptId,sessionId,turnId,state:'submitted',result:report}
  }}
  // 订阅是独立的窗口动作。只读检查从完成订阅开始，排除最近查看位置的记录。
  const api=new Channel(records,undefined,harness)
  t.after(()=>{api.close();records.db.close()})
  const subscribe={...view,op:'view.subscribe',requestId:randomUUID()}
  assert.equal(api.handle(subscribe).viewId,view.viewId)
  const status=()=>api.handle({...view,op:'task.status',attemptId,requestId:randomUUID()})
  return {api,records,view,attemptId,botId,paths,calls,target,harness,status,subscribe}
}

/** 仅回传原有准备接口允许的字段。摘要正文、原件和权限均由服务重新读取。 */
function fields({attemptId,revision,goal,criteria,indices,owner,engine}:TaskDraft):TaskInput {
  return {attemptId,revision,goal,criteria,indices,owner,engine}
}

/** 快捷入口沿用完整草案的准备动作，所见内容只能增加一个修订号，不能直接得到派发票据。 */
function prepare({api,view,status,attemptId}:ReturnType<typeof fixture>) {
  const suggestion=status().status?.quick
  assert.ok(suggestion)
  const input=fields(suggestion)
  const request={...view,op:'task.prepare',requestId:randomUUID(),input}
  const saved=api.handle(request).status
  // 提议与已保存草案不可同时出现。原件选择前即使有目标说明也不能确认。
  assert.deepEqual(saved?.draft,{...suggestion,revision:1})
  assert.equal(saved.quick,undefined)
  assert.equal(saved.offer?.reviewId,undefined)
  const review={...view,op:'task.review',requestId:randomUUID(),input:{attemptId,revision:1}}
  return {request,review}
}

test('T10 快捷摘要仅查看无写入，按获准定稿引用顺序展示，窗口不能伪造摘要或直接确认',async t=>{
  const {records,status,api,view,attemptId,botId,calls}=fixture(t)
  const changes=()=>records.db.prepare('SELECT total_changes() AS n').get()?.n
  const before=changes()
  const first=status().status
  assert.deepEqual(status().status,first)
  assert.equal(changes(),before)
  // 仅展示当前定稿的完整来源元数据，保护宿主路径、运行配置和各段原文。
  const draft=first?.quick
  assert.ok(draft)
  assert.deepEqual(fields(draft),{attemptId,revision:0,...quick,owner:botId,engine:'Codex',indices:[0,1,2]})
  assert.deepEqual(draft.sources.map(part=>part.location),locations)
  assert.equal(draft.message,message)
  assert.deepEqual(first.offer,{model:'演练',allowance:1})
  assert.doesNotMatch(JSON.stringify(first),/独立任务配置|bandi-quick-|计划 6 月 18 日上线/)
  // 修订零仅供显示；页面也不能在状态请求中注入样例或将整个摘要作为可信提交内容。
  assert.equal(api.handle({...view,op:'task.status',requestId:randomUUID(),attemptId,quick}).error,'INVALID_REQUEST')
  assert.equal(api.handle({...view,op:'task.prepare',requestId:randomUUID(),input:draft}).error,'INVALID_REQUEST')
  const input={attemptId,revision:0,reviewId:randomUUID()}
  assert.equal((await api.receive({...view,op:'task.confirm',requestId:randomUUID(),input})).error,'INVALID_REQUEST')
  assert.equal(changes(),before)
  assert.equal(calls.length,0)
})

test('T10 普通窗口、条件不全、无出处、目标跨域或引擎不符时仅允许完整编辑',t=>{
  const {records,subscribe,view,attemptId,harness,target,status}=fixture(t)
  const plain=new Channel(records)
  t.after(()=>plain.close())
  plain.handle(subscribe)
  assert.deepEqual(plain.handle({...view,attemptId,op:'task.status',requestId:randomUUID()}).status,{revision:0})
  // 模拟配置存在不意味着有明确的目标和验收条件，缺失任一项均不推断。
  for (const value of [undefined,{...quick,goal:' '},{...quick,criteria:''},{...quick,goal:'题'.repeat(2001)}]) {
    harness.quick=value
    assert.deepEqual(status().status,{revision:0})
  }
  // 不改投其他引擎，也不能以其他范围或已知串用的配置预告可执行。
  harness.quick=quick
  for (const change of [{engine:'Antigravity' as const},{scopeId:randomUUID()},{profileRef:'shared-memory-on'}]) {
    harness.target=()=>({...target,...change})
    assert.deepEqual(status().status,{revision:0})
  }
  assert.deepEqual(fixture(t,false).status().status,{revision:0})
})

test('T10 快捷路径复用原件核对和单次确认，重查只返回原任务及三处依据',async t=>{
  const sample=fixture(t)
  const {api,view,paths,status,calls,records}=sample
  const {review}=prepare(sample)
  assert.equal(api.handle(review,[]).status?.offer?.reviewId,undefined)
  const checked=api.handle({...review,requestId:randomUUID()},[...paths].reverse()).status
  assert.ok(checked?.offer?.reviewId)
  // 取消过选框仍可重新核实；唯有明确确认才允许一次模拟启动。
  assert.equal(calls.length,0)
  assert.equal(records.db.prepare('SELECT count(*) n FROM local_tasks').get()?.n,0)
  const confirm={...view,op:'task.confirm',requestId:randomUUID(),input:{...review.input,reviewId:checked.offer.reviewId}}
  const result=(await api.receive(confirm)).status
  assert.equal(result?.work?.document?.body,report)
  assert.deepEqual(result.work.document.sources,checked.draft?.sources)
  // 视图重查和旧确认均不产生第二个任务。执行顺序以定稿出处为准，不受选框逆序影响。
  assert.deepEqual((await api.receive(confirm)).status,result)
  assert.equal((await api.receive({...confirm,requestId:randomUUID()})).error,'REVISION_CONFLICT')
  assert.deepEqual(status().status,result)
  assert.equal(result.quick,undefined)
  assert.equal(calls.length,1)
  assert.equal(calls[0].message,message)
  assert.deepEqual(calls[0].excerpts.map(part=>part.text),facts)
  assert.equal(records.db.prepare('SELECT count(*) n FROM task_runs').get()?.n,1)
})

test('T10 已取消或删减的草案不再出现快捷建议，迟到的首份准备不能恢复旧输入',t=>{
  const sample=fixture(t)
  const {api,view,status,calls}=sample
  const {request,review}=prepare(sample)
  const edit={...request.input,revision:1,indices:[1]}
  const changed=api.handle({...request,input:edit,requestId:randomUUID()}).status
  assert.deepEqual(changed?.draft?.indices,[1])
  assert.equal(status().status?.quick,undefined)
  // 旧准备和旧取消均不得越过用户的新决定，取消后只能从完整编辑重新开始。
  assert.equal(api.handle({...request,requestId:randomUUID()}).error,'REVISION_CONFLICT')
  const cancel={...view,op:'task.cancel',requestId:randomUUID(),input:{...review.input,revision:2}}
  assert.equal(api.handle({...cancel,requestId:randomUUID(),input:review.input}).error,'REVISION_CONFLICT')
  assert.equal(api.handle(cancel).error,undefined)
  assert.deepEqual(status().status,{revision:3})
  assert.equal(api.handle({...request,requestId:randomUUID()}).error,'REVISION_CONFLICT')
  assert.equal(calls.length,0)
})

test('T10 快捷摘要不替代原件和任职校验，核对后同名替换或失去权限均不能派发',async t=>{
  const sample=fixture(t)
  const {api,view,paths,records,calls,status}=sample
  const {review}=prepare(sample)
  const reviewId=api.handle(review,paths).status?.offer?.reviewId
  assert.ok(reviewId)
  // 修改只发生在刚创建的虚构文件。确认前置条件不成立时，用户还能重新编辑原草案。
  writeFileSync(paths[0],'已变化的例会记录')
  const input={...review.input,reviewId}
  assert.equal((await api.receive({...view,op:'task.confirm',requestId:randomUUID(),input})).error,'SOURCE_CHANGED')
  assert.equal(status().status?.draft?.revision,1)
  // 即使旧窗口知道回答标识，任职改变后也不能继续读取原文和摘要。
  records.db.exec('UPDATE posts SET permission=permission+1')
  assert.equal(status().error,'SCOPE_DENIED')
  assert.equal(calls.length,0)
  assert.equal(records.db.prepare('SELECT count(*) n FROM local_tasks').get()?.n,0)
})

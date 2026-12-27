import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Channel} from '../desktop/channel'
import {Records} from '../desktop/records'
import type {Provider} from '../desktop/question'

/** 每个用例都用独立新库。目标和回执均为本地合成数据，不接入网络、客户端或其他数据库。 */
function fixture(t:TestContext) {
  const root=mkdtempSync(join(tmpdir(),'bandi-send-'))
  const records=new Records(root)
  const {scopeId,chatId,revision,permission,skillRevision}=records.locate()
  const view={scopeId,chatId,viewId:randomUUID(),revision}
  // 选定虚构原件中的单段，用于检查服务与适配器之间的数据边界。
  const path=join(root,'记录.md')
  writeFileSync(path,'仅此片段\n\n未选择的片段')
  const [file]=records.sources.pick([path])
  records.sources.replace(view,records.sources.prepare(view,[{id:file.id,location:'第 1 段'}]))
  records.db.prepare("UPDATE chats SET body='请概括' WHERE id=?").run(chatId)
  // 同一批次的临时配置只供此次本地测试使用，不能交由页面指定。
  const current={engine:'Codex' as const,scopeId,clientVersion:'虚构版本',profileRef:'测试',accountRef:'私有标识',
    model:'本机模型',policyRevision:'1',permissionRevision:String(permission),toolsRevision:'1',
    isolatedContext:true,nativeMemory:false,threadReadOnly:true,turnReadOnly:true,
    nativeApprovalEnforced:true,hostActionsDisabled:true}
  const runId=randomUUID(),verifiedAt=Date.now()
  const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>[id,{result:'passed',runId,evidenceRef:id}]))
  const evidence={kind:'observed',profile:current,checks,runId,verifiedAt,expiresAt:verifiedAt+60000}
  // 只接收最终投影。测试可查看调用次数，回执不包含适配器私有字段。
  const calls:unknown[]=[]
  const route={current,evidence,recipient:'本地模拟接收方',notice:'仅供测试',
    transport:async(packet:unknown)=>{calls.push(packet);return {text:'本地结果',citations:[1]}}}
  const provider:Provider=()=>route
  const api=new Channel(records,provider)
  t.after(()=>{
    api.close()
    records.db.close()
    rmSync(root,{recursive:true,force:true})
  })
  api.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  const check={...view,op:'chat.check',requestId:randomUUID(),permission,skillRevision}
  const preview=api.handle(check)
  const send={...view,op:'chat.send',requestId:randomUUID(),reviewId:preview.review!.delivery!.id}
  return {records,view,api,check,send,calls,preview,route,path,root}
}

test('CHAT-02 只有本次核对可确认，旧视图、旧核对、夹带权限和伪造目标均不能发送',t=>{
  const {api,send,preview,check,calls,view,records}=fixture(t)
  assert.equal(preview.review?.delivery?.recipient,'本地模拟接收方')
  assert.ok(!JSON.stringify(preview).includes('私有标识'))
  for (const extra of [{current:{}},{evidence:{}},{recipient:'换人'},{body:'换题'},{paths:[]}]){
    assert.equal(api.handle({...send,...extra}).error,'INVALID_REQUEST')
  }
  // 同一视图重新核对会撤销旧编号，切换视图也不能把新编号拿走。
  const fresh=api.handle(check).review!.delivery!
  assert.equal(api.handle(send).error,'REQUEST_CONFLICT')
  const next={...view,viewId:randomUUID(),op:'view.subscribe',requestId:randomUUID()}
  api.handle(next)
  assert.equal(api.handle({...send,reviewId:fresh.id}).error,'SCOPE_DENIED')
  assert.equal(api.handle({...send,reviewId:fresh.id,viewId:next.viewId}).error,'REQUEST_CONFLICT')
  // 默认入口没有适配器，窗口即使知道上一轮编号也不能借用。
  const blocked=new Channel(records)
  blocked.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  assert.equal(blocked.handle(check).review?.delivery,undefined)
  assert.equal(blocked.handle(send).error,'REQUEST_CONFLICT')
  assert.equal(calls.length,0)
})

test('CHAT-02 换目标、换配置、过期、原件替换、失效权限和批次变动均保留草稿',t=>{
  const {api,send,route,calls,check,records,path}=fixture(t)
  const {current,evidence}=route
  for (const change of [
    ()=>{route.recipient+='乙'},()=>{current.accountRef=randomUUID()},
    ()=>{current.model+='新'},()=>{evidence.expiresAt=1},
    ()=>{current.permissionRevision='2'},()=>{current.nativeMemory=true},
    ()=>{const id=randomUUID();evidence.runId=id;for (const item of Object.values(evidence.checks)) item.runId=id},
    ()=>{writeFileSync(path,'冒充同名原件')}
  ]) {
    // 每次恢复为有效配置后再单独制造一个反例，避免依赖先前失败。
    const reviewId=api.handle(check).review!.delivery!.id
    const saved=structuredClone({current,evidence})
    change()
    const answer=api.handle({...send,reviewId})
    assert.ok(answer.reason&&!answer.accepted)
    assert.equal(answer.snapshot?.draft.body,'请概括')
    assert.equal(answer.snapshot?.references.length,1)
    Object.assign(current,saved.current)
    Object.assign(evidence,saved.evidence,{profile:current})
  }
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  assert.equal(calls.length,0)
})

test('CHAT-02 受理后只发送选区一次，重连不靠原配置重发，异内容拒绝',async t=>{
  const {api,send,view,records,calls,root}=fixture(t)
  const result=api.handle(send)
  assert.equal(result.accepted,1)
  assert.equal(result.snapshot?.draft.body,'')
  assert.equal(result.history?.items[0].state,'running')
  assert.equal(api.handle(send).accepted,1)
  // 等待本机微任务完成，核查原件仅暴露明确选择的一段。
  await new Promise<void>(resolve=>setImmediate(resolve))
  assert.equal(calls.length,1)
  assert.deepEqual((calls[0] as {excerpts:unknown}).excerpts,[{number:1,text:'仅此片段'}])
  assert.ok(!JSON.stringify(calls).includes(root))
  const page=api.handle({...view,op:'chat.history',revision:1,requestId:randomUUID()})
  assert.equal(page.snapshot?.pending,0)
  assert.equal(page.history?.items[0].state,'completed')
  assert.equal(page.history?.items[0].sources[0].location,'第 1 段')
  // 新服务没有提供方，旧提交仍可查回，不能通过替换核对标识伪造同一意图。
  const fresh=new Channel(records)
  fresh.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  assert.equal(fresh.handle(send).accepted,1)
  assert.equal(fresh.handle({...send,reviewId:randomUUID()}).error,'REQUEST_CONFLICT')
  assert.equal(calls.length,1)
})

test('CHAT-02 服务关闭后不再受理，换任后不能由重连查到旧问答回执',async t=>{
  const {api,send,view,records}=fixture(t)
  assert.equal(api.handle(send).accepted,1)
  await new Promise<void>(resolve=>setImmediate(resolve))
  const resume={...view,op:'view.subscribe',requestId:randomUUID(),lookup:send.requestId}
  assert.equal(api.handle(resume).accepted,1)
  // 任职标识不变而授权版本已经收紧时，正文与回执一起隐藏。
  records.db.exec('UPDATE posts SET permission=permission+1')
  assert.equal(api.handle(resume).accepted,undefined)
  assert.equal(api.handle(send).error,'SCOPE_DENIED')
  api.close()
  assert.equal(api.handle(resume).error,'OFFLINE')
})

test('CHAT-02 同一批次号内变更核验时刻或单项证据，须重新核对且无额外发送',t=>{
  for (const change of ['time','reference']) {
    const {api,send,route,calls,records}=fixture(t)
    const {evidence}=route
    // 两份证据都未过期且声明通过，变化的是用户核对时所依据的实测记录。
    if (change==='time') evidence.verifiedAt-=1
    else evidence.checks.E03.evidenceRef='另一次撤销检查'
    const answer=api.handle(send)
    assert.ok(answer.reason&&!answer.accepted)
    assert.equal(answer.snapshot?.draft.body,'请概括')
    assert.equal(answer.snapshot?.references.length,1)
    // 不得将核验记录的内部位置或未确认的问答带回窗口。
    assert.ok(!JSON.stringify(answer).includes('另一次撤销检查'))
    assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
    assert.equal(calls.length,0)
  }
})

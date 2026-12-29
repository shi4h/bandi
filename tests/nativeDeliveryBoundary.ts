import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {linkSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {nativeDeliveryFeedback} from '../desktop/nativeDelivery'
import {latestDelivery,saveDelivery} from '../desktop/nativeDeliveryRecords'
import {reviewDelivery} from '../desktop/nativeDeliveryReview'
import {reviewPassed} from '../desktop/nativeDeliveryVerdict'
import {NativeRuns} from '../desktop/nativeRuns'
import {OrganizationService} from '../desktop/organization'
import {appoint,grantResources,scopeOf} from '../desktop/orgRecords'
import {atomic,items} from '../desktop/queueRecords'
import {fixture,gitRequired,initial} from './nativeDeliveryFixture'

const doubled='export const twice = n => n * 2;\n'
const change='twice.mjs 改成加法形式。twice(-7)=-14，twice(0)=0，twice(8)=16。'

test('独立复核只认一份明确结论，不能用互斥标签或补充签收码提交',gitRequired,async t=>{
  const {develop,review,read,delivery,proof}=fixture(t)
  for(const body of ['[FAIL] 仍有问题','[UNKNOWN] 证据不足','[PASS] 重复','已接收补充-1234567890abcdef','。']) {
    assert.equal(reviewPassed('[PASS]\n'+body),false)
  }
  assert.equal(reviewPassed('[PASS]\r\n已接收补充-1234567890abcdef\r\n核实原件第二行。'),true)
  await develop(doubled)
  await assert.rejects(review('[PASS]\n[FAIL] 函数输出不应验收'),/独立复核未通过/)
  assert.equal(read().editions[0].stage,'rejected')
  assert.ok(delivery.handle({...proof(),op:'submit'}).error)
})

test('不允许把敏感退回意见借下一版传给开发者，历史异常材料也不能补入预览',gitRequired,async t=>{
  const {db,target,develop,read,decide,delivery,proof,publish,attempt}=fixture(t,'develop')
  const body='虚构记录 password=FICTIONONLY'
  await develop(doubled)
  const command={...proof(),op:'return' as const}
  assert.match(delivery.handle({...command,reasons:[body]}).error??'',/敏感/)
  assert.equal(read().editions[0].stage,'ready')
  decide({...command,reasons:['补充说明']})
  // 在此独享的新库模拟历史遗留原文，不接触任何用户数据。读入口和模型输入入口各自校验。
  const {scopeId,taskId}=target()
  const {edition,seal}=latestDelivery(db,scopeId,taskId)!
  edition.view.returned![0].body=body
  saveDelivery(db,edition,seal)
  assert.equal(nativeDeliveryFeedback(db,scopeId,taskId,1),'')
  publish(change)
  assert.throws(()=>attempt(0),/REVIEW_PRIVATE/)
})

test('带引号的源码、中文换行及多条意见原样进入开发和复核，但不能夹带本机路径',gitRequired,async t=>{
  const {develop,file,publish,read,review,decide,proof,delivery}=fixture(t)
  await develop(doubled)
  await review()
  const command={...proof(),op:'return' as const}
  for(const body of ['说明。\nC:\\虚构\\资料.txt','再核对 “\\虚构目录”','第一行。\n\\\\虚构服务器\\资料']) {
    assert.match(delivery.handle({...command,reasons:[body]}).error??'',/敏感/)
  }
  const reasons=['说明 "原顺序"。\n还要核对零项。','保留正常写法 a\\b。']
  decide({...command,reasons})
  // 已退回后，本人编辑本例原件并在新分工中重新确认。JS 引号及中文句号后的换行不能被误认作路径。
  const source=doubled.trimEnd()+' // 备注 "虚构说明"。\n'
  writeFileSync(file,source)
  publish(change)
  await develop('export const twice = n => n + n;\n')
  await review()
  const parts=read().editions.at(-1)!.parts!
  for(const {input} of parts) {
    assert.ok(input.includes(source))
    for(const body of reasons)assert.ok(input.includes(body))
  }
})

for(const written of [false,true])test('复核换任后原任失权，不从'+(written?'新版运行详情或材料':'历史版本或下一轮输入')+'透出旧意见',gitRequired,async t=>{
  const {db,steps,target,develop,review,proof,decide,publish,delivery,attempt}=fixture(t)
  await develop(doubled)
  await review()
  const feedback='新版需要额外边界'
  decide({...proof(),op:'return',reasons:[feedback]})
  const {scopeId,taskId}=target(),old=steps[1].postId
  // 新任取得同一路径和复核能力也不表示得到原任交接权限。原意见仍须沿原任务原身份查验。
  steps[1].postId=atomic(db,()=>{
    const user=appoint(db,scopeOf(db,scopeId),{botName:'新复核人',skills:['代码复核'],engine:'Antigravity'},false)
    grantResources(db,scopeId,user,steps[1].resourceIds)
    return user
  })
  publish(change)
  if(written)await develop('export const twice = n => n + n;\n')
  const itemId=items(db,scopeId).find(row=>row.source.version===2&&row.source.postId===steps[0].postId)!.id
  // 此处只读运行历史，刻意不给客户端或任何能投递的工具。
  const runs=new NativeRuns(db,{delivery,tools:undefined!,notify:()=>{}})
  const log={op:'read',itemId,scopeId,taskId,requestId:randomUUID()}
  if(written)assert.ok(runs.handle(log).runs?.[0].input.includes(feedback))
  db.prepare('UPDATE org_posts SET permission=permission+1,active=0 WHERE scope=? AND id=?').run(scopeId,old)
  const out=delivery.handle({...target(),op:'read',requestId:randomUUID()})
  assert.ok(!JSON.stringify(out).includes(feedback))
  assert.equal(nativeDeliveryFeedback(db,scopeId,taskId,1),'')
  if(written) {
    assert.ok(out.error)
    assert.ok(runs.handle(log).error)
    assert.throws(()=>attempt(1),/SCOPE_DENIED/)
  } else {
    assert.deepEqual(out.view?.editions,[])
    assert.throws(()=>attempt(0),/SCOPE_DENIED/)
  }
})

test('复核拒绝须先核实未投递，手动重试只回到队列，新尝试仍需许可',gitRequired,async t=>{
  const {db,develop,attempt,target,read,review}=fixture(t)
  await develop(doubled)
  const denied=attempt(1,async()=> '拒绝')
  let sent=0
  await assert.rejects(reviewDelivery(db,denied.input,async()=>{sent++;throw Error('禁止发送')}),/已拒绝/)
  assert.equal(sent,0)
  denied.end('notStarted')
  assert.equal(read().editions[0].review?.decision,'refused')
  // 通过正式队列动作恢复，不能直接把失败行改为已领取或自动启动复核。
  const service=new OrganizationService(db,false,true)
  const list=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'list'}})
  const row=list.queue?.view.groups.find(group=>group.taskId===target().taskId)?.rows.at(-1)
  assert.ok(row,list.error)
  const reply=service.handle({op:'queue',requestId:randomUUID(),
    command:{kind:'act',action:'retry',itemId:row.itemId,token:row.token}})
  assert.ok(!reply.error,reply.error)
  assert.equal(db.prepare('SELECT count(*) n FROM native_run_log WHERE item_id=?').get(row.itemId)?.n,1)
  assert.equal(sent,0)
  await review()
  const current=read()
  assert.notEqual(current.editions[0].review?.attemptId,denied.input.attemptId)
  assert.equal(current.editions[0].review?.decision,'approved')
  assert.ok(current.available.includes('submit'))
})

for(const gate of [1,2])test((gate===1?'写入':'命令')+'审批等待时另一参与任职撤权，本次许可立即失效',gitRequired,async t=>{
  const {db,target,file,steps,develop}=fixture(t)
  const {scopeId,taskId}=target()
  let count=0
  await assert.rejects(develop(doubled,async(_request,current)=>{
    assert.equal(current?.(),true)
    if(++count===gate) {
      db.prepare('UPDATE org_posts SET permission=permission+1 WHERE scope=? AND id=?').run(scopeId,steps[1].postId)
      assert.equal(current?.(),false)
    }
    return '允许一次'
  }),gate===1?/申请已失效/:/未获有效许可/)
  assert.equal(count,gate)
  const {view}=latestDelivery(db,scopeId,taskId)!.edition
  // 放行写入后若测试许可过期，原修改仍保留。不能自行回滚，也不能发起一份新命令。
  assert.equal(readFileSync(file,'utf8'),gate===1?initial:doubled)
  assert.equal(view.checks?.status,gate===1?undefined:'expired')
  assert.equal(view.checks?.exitCode,undefined)
})

test('命令批准前文件出现额外硬链接，即使内容相同也不启动测试',gitRequired,async t=>{
  const {db,target,develop,file,base}=fixture(t,'develop')
  let count=0
  const outside=join(base,'虚构第二名称.mjs')
  await assert.rejects(develop(doubled,async(_request,current)=>{
    if(++count===2) {
      linkSync(file,outside)
      assert.equal(current?.(),false)
    }
    return '允许一次'
  }),/未获有效许可/)
  assert.equal(readFileSync(outside,'utf8'),doubled)
  const {scopeId,taskId}=target()
  const {checks}=latestDelivery(db,scopeId,taskId)!.edition.view
  assert.equal(checks?.status,'expired')
  assert.equal(checks?.exitCode,undefined)
})

test('测试提交后本人再编辑，不认领为已核验文件，保留实际检查结果且禁用原撤销',gitRequired,async t=>{
  const {develop,read,file}=fixture(t,'develop')
  let count=0
  const changed='export const twice = n => 123;\n'
  await assert.rejects(develop(doubled,async()=>{
    // 同步确认后首次让出事件循环时子进程已经领取固定标准输入，用户此时替换的正文不能继承旧测试结果。
    if(++count===2)setImmediate(()=>writeFileSync(file,changed))
    return '允许一次'
  }),/SOURCE_CHANGED/)
  const page=read()
  assert.equal(page.editions[0].checks?.exitCode,0)
  assert.equal(page.editions[0].stage,'stale')
  assert.deepEqual(page.available,[])
  assert.equal(readFileSync(file,'utf8'),changed)
})

test('独立复核投递失联，没有终态时不得释放或再发同一项',gitRequired,async t=>{
  const {develop,attempt,read,db,target}=fixture(t)
  await develop(doubled)
  const live=attempt(1)
  await assert.rejects(reviewDelivery(db,live.input,async packet=>{
    assert.equal(await packet.beforeSend?.(),true)
    packet.submitted?.()
    packet.started?.()
    throw Error('虚构断线')
  }),/OUTCOME_UNKNOWN/)
  live.end('unknown')
  const page=read()
  assert.equal(page.editions[0].stage,'unknown')
  assert.deepEqual(page.available,[])
  assert.equal(items(db,target().scopeId).filter(row=>row.state==='unknown').length,1)
})

test('撤销票遇系统时钟回拨即作废，恢复时钟后不能重放',gitRequired,async t=>{
  const {develop,proof,decide,delivery,file}=fixture(t,'develop')
  await develop(doubled)
  const permit=decide({...proof(),op:'prepareUndo'}).undo!
  const command={...proof(),op:'undo' as const,ticket:permit.ticket}
  const current=Date.now
  try {
    Date.now=()=>permit.expiresAt-300001
    assert.ok(delivery.handle(command).error)
  } finally {Date.now=current}
  assert.ok(delivery.handle(command).error)
  assert.equal(readFileSync(file,'utf8'),doubled)
})

/** 用业务队列重新打开单个复核步骤。不能伪造预约或覆写先前的计量记录。 */
function reopenReview(scenario:ReturnType<typeof fixture>) {
  const {db,target}=scenario
  const service=new OrganizationService(db,false,true)
  const list=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'list'}})
  const row=list.queue?.view.groups.find(group=>group.taskId===target().taskId)?.rows.at(-1)
  assert.ok(row,list.error)
  const reply=service.handle({op:'queue',requestId:randomUUID(),
    command:{kind:'act',action:'retry',itemId:row.itemId,token:row.token}})
  assert.ok(!reply.error,reply.error)
  return row.itemId
}

test('客户端已终止但未给出可签收结论，补复核另领一次，保留原件和首次失败依据',gitRequired,async t=>{
  const task=fixture(t)
  const {db,develop,attempt,read,review}=task
  await develop(doubled)
  const live=attempt(1)
  await assert.rejects(reviewDelivery(db,live.input,async packet=>{
    assert.equal(await packet.beforeSend?.(),true)
    packet.submitted?.()
    packet.started?.()
    packet.ended?.('max_tokens')
    return {text:'[PASS]\n只是一段不完整的答复',citations:[]}
  }),/输出上限/)
  live.end('failed')
  const first=read().editions[0]
  assert.equal(first.stage,'rejected')
  assert.ok(!first.review?.text)
  const item=reopenReview(task)
  assert.equal(db.prepare('SELECT count(*) n FROM native_run_log WHERE item_id=?').get(item)?.n,1)
  // 获得全新的确认才开始第二次。首次失败不改变原开发、测试、文件和交付编号。
  await review()
  const final=read()
  assert.ok(final.available.includes('submit'))
  const current=final.editions[0]
  assert.equal(current.id,first.id)
  assert.equal(current.attemptId,first.attemptId)
  assert.deepEqual(current.checks,first.checks)
  assert.equal(current.previousReviews?.[0].attemptId,live.input.attemptId)
  assert.match(current.previousReviews?.[0].failure??'',/输出上限/)
  assert.notEqual(current.review?.attemptId,live.input.attemptId)
  assert.equal(db.prepare("SELECT count(*) n FROM queue_calls WHERE state='ended'").get()?.n,3)
})

for(const stage of ['reject','partial','meter','text'] as const)test('不允许复核绕过已知否决或缺损证据 '+stage,gitRequired,async t=>{
  const task=fixture(t)
  const {db,develop,attempt,review}=task
  await develop(doubled)
  if(stage==='reject')await assert.rejects(review('[FAIL]\n本版校验不符合要求。'),/未通过/)
  else {
    const live=attempt(1)
    await assert.rejects(reviewDelivery(db,live.input,async packet=>{
      packet.submitted?.()
      packet.started?.()
      packet.ended?.('refusal')
      throw Error('MODEL_FAILED')
    }),/拒绝完成/)
    live.end('failed')
    // 测试只在本夹具制造缺证。队列旧记录、实际回执、已签收结论和额度状态必须同时可信。
    const id=live.input.attemptId
    if(stage==='partial')db.prepare('UPDATE native_run_log SET ended_at=NULL WHERE attempt_id=?').run(id)
    if(stage==='meter')db.prepare("UPDATE queue_calls SET state='started' WHERE attemptId=?").run(id)
    if(stage==='text')db.prepare("UPDATE native_run_log SET answer='已保存答复' WHERE attempt_id=?").run(id)
  }
  // 队列复查目录时已要求本版有效的失败依据，缺证在预留和执行核对之前即被挡住。
  assert.throws(()=>reopenReview(task),/SOURCE_CHANGED|REVISION_CONFLICT|INVALID_REQUEST/)
  assert.equal(db.prepare('SELECT count(*) n FROM native_run_log').get()?.n,2)
})

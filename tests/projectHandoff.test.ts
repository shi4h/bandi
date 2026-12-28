import assert from 'node:assert/strict'
import {appendFileSync} from 'node:fs'
import {test} from 'node:test'
import {projectHandoff} from '../desktop/projectHandoff'
import type {ReviewPort} from '../desktop/providers/registry'
import {projectReview,type ProjectReviewHost} from '../desktop/projectReview'
import {meterView} from '../desktop/queueMeter'
import {atomic,fingerprint,items} from '../desktop/queueRecords'
import {handoff,verifyEvidence} from '../desktop/reviewEvidence'
import {editions} from '../desktop/reviewRecords'
import {reviewSummary} from '../desktop/reviewSummary'
import {runReviewSession} from '../desktop/reviewSession'
import {readyDelivery,reviewInstance} from './projectDeliveryHarness'
import {command,options} from './reviewExportHarness'

type Harness=Awaited<ReturnType<typeof readyDelivery>>

/** 由本例新窗口取实际核对号，发放一份可撤销的内存许可。传输由测试提供，始终不启动外部引擎。 */
async function request(h:Harness,send:ReviewPort,secondary=false) {
  const cmd=command(await h.read(secondary),'handoff')
  assert.ok(cmd.op==='handoff')
  let active=true
  const {providers,route}=reviewInstance(h.db,cmd.target,send)
  const grant={requestId:cmd.requestId,stamp:cmd.stamp,eligible:()=>active,route}
  const host:ProjectReviewHost={db:h.db,git:h.git,home:h.home,owner:id=>h.owner(id,false),
    authorization:id=>id===cmd.requestId?grant:undefined}
  return {host,cmd,providers,revoke:()=>{active=false},run:()=>projectHandoff(host,cmd)}
}

/** 三个不同的合成摘要只代表内存对端回包的形状。真实标识、配置及磁盘会话都不在本例范围。 */
function candidate(attemptId:string) {
  const links={session:'1'.repeat(64),turn:'2'.repeat(64),installation:'3'.repeat(64)}
  return {attemptId,status:'candidate',columns:true,empty:true,links}
}

/** 联查原任务的计量、复核条目、版本和持久交接事件，避免只按返回状态判断是否发出或签收。 */
function ledger(h:Harness) {
  const {db,source,target}=h
  const {used,held,occupied}=meterView(db,target.scopeId,target.taskId)
  const [reviewer]=items(db).filter(item=>item.step===source.reviewer)
  const row=editions(db,source).at(-1)!
  const count=db.prepare("SELECT count(*) AS n FROM review_events WHERE edition=? AND op='handoff'").get(row.id)
  return {used,held,occupied,reviewer,row,count:count?.n}
}

test('受控二版只允许原窗口交接一次，逐项核对后本人可以提交和验收，重开不重发',options,async t=>{
  const h=await readyDelivery(t),before=ledger(h)
  let calls=0,valid=false,late:(()=>boolean)|undefined
  const transport:ReviewPort=async(packet,current)=>{
    calls++
    const active=ledger(h)
    // 预留和实际发送不能共用长事务。对端只拿到三份指定材料与本版观察，不能得到用户行或原生会话。
    assert.equal(h.db.isTransaction,false)
    assert.deepEqual([active.used,active.held,active.occupied,active.reviewer.state],[2,1,1,'claimed'])
    assert.equal(packet.attemptId,active.reviewer.attemptId)
    assert.deepEqual(packet.input,handoff(h.source,before.row))
    assert.doesNotMatch(JSON.stringify(packet),/用户备注|商城研发|原讨论|sessionId|receiptId/)
    late=()=>current(packet)
    valid=late()
    return candidate(packet.attemptId)
  }
  const job=await request(h,transport),concurrent=await request(h,transport)
  // 只读候选、普通模拟交接和别的窗口均无权占用本次复核额度。
  assert.deepEqual(await projectReview(job.host,job.cmd),{status:'denied'})
  assert.ok((await h.send(job.cmd)).error)
  const otherWindow=await request(h,transport,true)
  assert.equal((await otherWindow.run()).status,'denied')
  assert.deepEqual(ledger(h),before)
  // 两次真实入口争同一版，只有一笔预留与交接。结束后旧回调与同号重送均失效。
  const [first,second,third]=await Promise.all([job.run(),job.run(),concurrent.run()])
  assert.deepEqual([first.status,second.status,third.status,calls,valid,late?.()],['reviewed','denied','denied',1,true,false])
  assert.equal((await job.run()).status,'denied')
  const {row,reviewer,count,used,held,occupied}=ledger(h)
  assert.deepEqual([row.stage,reviewer.state,count,used,held,occupied],['reviewed','done',1,3,0,0])
  // 对照队列和原生凭据。页面不应收到原始关联摘要，验收前必须本人逐条核对。
  assert.equal(row.attemptId,reviewer.attemptId)
  assert.deepEqual(row.session?.native,candidate(row.attemptId!))
  assert.doesNotMatch(JSON.stringify(await h.read()),/installation|"native"/)
  assert.deepEqual((await h.act('resolve','01')).available,['resolve'])
  assert.deepEqual((await h.act('resolve','02')).available,['submit'])
  assert.deepEqual((await h.act('submit')).available,['accept','return'])
  assert.equal((await h.act('accept')).versions.at(-1)?.stage,'accepted')
  h.reopen()
  assert.equal((await h.read()).versions.at(-1)?.stage,'accepted')
  assert.deepEqual([ledger(h).count,ledger(h).used,calls],[1,3,1])
})

test('交接实例被替换时不能借同引擎另一个账号领取预算或取得原件',options,async t=>{
  const h=await readyDelivery(t),before=ledger(h)
  let calls=0
  const send:ReviewPort=async packet=>{calls++;return candidate(packet.attemptId)}
  const {providers,run}=await request(h,send)
  const {scopeId}=h.target
  providers.register({scopeId,engine:'Antigravity',driverKind:'fixture',instanceId:'另一个账号',
    available:()=>true,ports:{review:send}})
  // 同一个按钮仍指向原收件。来回切换也不能使已失效的代次恢复资格。
  providers.select(scopeId,'另一个账号','review')
  assert.equal((await run()).status,'denied')
  providers.select(scopeId,'review','review')
  assert.equal((await run()).status,'denied')
  assert.deepEqual(ledger(h),before)
  assert.equal(calls,0)
})

test('无许可、已撤回、旧印记、首版退回登记丢失时不领取也不发送',options,async t=>{
  const h=await readyDelivery(t),before=ledger(h)
  let calls=0
  const job=await request(h,async()=>{calls++})
  assert.equal((await projectHandoff({...job.host,authorization:undefined},job.cmd)).status,'denied')
  assert.equal((await projectHandoff(job.host,{...job.cmd,stamp:'0'.repeat(64)})).status,'denied')
  job.revoke()
  assert.equal((await job.run()).status,'denied')
  // 用全新授权和同一份已核对的二版，单独破坏首版退回事件。不得凭版本标签补齐开发来源。
  const next=await request(h,async()=>{calls++})
  assert.equal(h.db.prepare("DELETE FROM review_events WHERE op='return'").run().changes,1)
  assert.equal((await next.run()).status,'denied')
  assert.deepEqual(ledger(h),before)
  assert.equal(calls,0)
})

test('模拟回执不能换进受控二版，替换真实交接事件也不能再解决意见',options,async t=>{
  const h=await readyDelivery(t)
  const job=await request(h,async({attemptId})=>candidate(attemptId))
  assert.equal((await job.run()).status,'reviewed')
  const {row}=ledger(h)
  const simulated=runReviewSession(handoff(h.source,row))
  assert.throws(()=>verifyEvidence(h.db,h.source,{...row,session:simulated}))
  // 交接事件须与按当前行还原的签收时状态完全吻合，不能给另一份意见背书。
  const prior=await h.read()
  const altered={...row,session:{...row.session!,conclusion:'虚构结论'}}
  assert.throws(()=>verifyEvidence(h.db,h.source,altered))
  atomic(h.db,()=>h.db.prepare("UPDATE review_events SET result=? WHERE edition=? AND op='handoff'")
    .run(fingerprint(altered),row.id))
  assert.ok((await h.send(command(prior,'resolve','01'))).error)
  assert.deepEqual(ledger(h).row.resolved,{})
})

test('原交接已签收但复核队列换引擎时，后续本人核对也须拒绝',options,async t=>{
  const h=await readyDelivery(t)
  const job=await request(h,async({attemptId})=>candidate(attemptId))
  assert.equal((await job.run()).status,'reviewed')
  const view=await h.read()
  // 只改已结束条目的来源，分工、输入、摘要和事件仍是原记录。不能让另一款引擎承接独立审者的终态。
  const query=h.db.prepare("UPDATE queue_items SET source=json_set(source,'$.engine','Codex') WHERE step=?")
  assert.equal(query.run(h.source.reviewer).changes,1)
  assert.ok((await h.send(command(view,'resolve','01'))).error)
  assert.deepEqual(ledger(h).row.resolved,{})
})

test('W17 核对顺序由本人选择，首项记录受损时不得继续核对，提交记录丢失不得签收',options,async t=>{
  const h=await readyDelivery(t)
  const job=await request(h,async({attemptId})=>candidate(attemptId))
  assert.equal((await job.run()).status,'reviewed')
  // 先核对第二条是合法操作。仅改变本例该项的结果摘要，不能凭交付版上保留的时间继续核销第一条。
  const partial=await h.act('resolve','02')
  const {db}=h,id=ledger(h).row.id
  const original=db.prepare("SELECT result FROM review_events WHERE edition=? AND op='resolve' AND item='02'").get(id)!
  const change=db.prepare("UPDATE review_events SET result=? WHERE edition=? AND op='resolve' AND item='02'")
  assert.equal(change.run('0'.repeat(64),id).changes,1)
  assert.equal((await h.send(command(partial,'resolve','01'))).error,'OUTCOME_UNKNOWN')
  assert.deepEqual(Object.keys(ledger(h).row.resolved),['02'])
  // 对照恢复本例原摘要后，原装配顺序须可继续。提交后只移除该版提交事件，封存版和两条核对都保留。
  assert.equal(change.run(original.result,id).changes,1)
  assert.deepEqual((await h.act('resolve','01')).available,['submit'])
  const pending=await h.act('submit')
  const before=ledger(h)
  assert.equal(db.prepare("DELETE FROM review_events WHERE edition=? AND op='submit'").run(id).changes,1)
  // 旧按钮和重开后的摘要都必须停止签收，不能重跑复核或改写仍保留的原始计量。
  assert.equal((await h.send(command(pending,'accept'))).error,'OUTCOME_UNKNOWN')
  h.reopen()
  assert.equal(reviewSummary(h.db,h.target)?.stage,'unknown')
  assert.deepEqual(ledger(h),before)
})

test('W17 待验收版不可用其他意见或交接的前后依据替代本人核对与提交事件',options,async t=>{
  const h=await readyDelivery(t)
  const job=await request(h,async({attemptId})=>candidate(attemptId))
  assert.equal((await job.run()).status,'reviewed')
  await h.act('resolve','01')
  await h.act('resolve','02')
  const view=await h.act('submit'),before=ledger(h)
  // 本例只破坏单行，其他事件及封存的提交时间保持原样。每次以新库本身的原行恢复，再验证下一个字段。
  const events=h.db.prepare(`SELECT requestId,item,prior,result FROM review_events
    WHERE edition=? AND op IN ('resolve','submit') ORDER BY rowid`).all(before.row.id)
  assert.equal(events.length,3)
  const update=h.db.prepare('UPDATE review_events SET item=?,prior=?,result=? WHERE requestId=?')
  for(const {requestId,item,prior,result} of events) {
    // 错意见号、前一版被替换、后一版被替换分别核对。提交本身不能挂在单条意见上。
    for(const changed of [['03',prior,result],[item,result,result],[item,prior,prior]]) {
      assert.equal(update.run(...changed,requestId).changes,1)
      assert.equal((await h.send(command(view,'accept'))).error,'OUTCOME_UNKNOWN')
      assert.equal(reviewSummary(h.db,h.target)?.stage,'unknown')
      assert.equal(update.run(item,prior,result,requestId).changes,1)
    }
  }
  // 拒绝没有吞掉预算、生成决定或替用户作废原任务。未损坏的本版仍可正常验收。
  assert.deepEqual(ledger(h),before)
  assert.equal((await h.act('accept')).versions.at(-1)?.stage,'accepted')
})

test('原复核仍在传输时重开服务，迟到的肯定意见不能补签或再次领取',options,async t=>{
  const h=await readyDelivery(t)
  let calls=0
  const job=await request(h,async(packet,current)=>{
    calls++
    h.reopen()
    assert.equal(current(packet),false)
    return candidate(packet.attemptId)
  })
  // 只重开本例新库。原预留保留，旧宿主不再有提交资格，新宿主也不能据未知状态重投。
  assert.equal((await job.run()).status,'unknown')
  const next=await request(h,async()=>{calls++})
  assert.equal((await next.run()).status,'denied')
  const {count,held,used,reviewer,row}=ledger(h)
  assert.deepEqual([calls,count,held,used,reviewer.state,row.stage],[1,0,1,2,'unknown','ready'])
})

// 下列异常均在真实二版的独立虚构库发生。错误后再试也不能触发第二次调用或借原审批推进验收。
for (const fault of ['撤权','原件变化','异号','缺关联','同摘要','额外字段','失联','未认证','否定意见'] as const) {
  test('独立复核拒绝'+fault+'，不重复发出或签收',options,async t=>{
    const h=await readyDelivery(t)
    let calls=0
    const job=await request(h,async(packet,current)=>{
      calls++
      const reply=candidate(packet.attemptId)
      if (fault==='撤权') h.db.prepare('UPDATE org_posts SET active=0 WHERE id=?').run(h.source.reviewerPost)
      if (fault==='原件变化') appendFileSync(h.extra,'虚构变化\n')
      // 在途撤权和文件漂移后，对端即使仍返回肯定意见也不能改变本版。其余反例故意损坏关联。
      if (fault==='撤权'||fault==='原件变化') assert.equal(current(packet),false)
      if (fault==='异号') return candidate(packet.input.test.attemptId)
      if (fault==='缺关联') return {attemptId:packet.attemptId,status:'candidate',columns:true,empty:true}
      if (fault==='同摘要') reply.links.turn=reply.links.session
      if (fault==='额外字段') return {...reply,approved:true}
      // 没收到回执不能推断没有发出。只有明确未认证并且尚未创建会话才允许退还名额。
      if (fault==='失联') throw Error('虚构原始诊断，不允许下发')
      if (fault==='未认证') return {attemptId:packet.attemptId,status:'authentication_required'}
      if (fault==='否定意见') reply.empty=false
      return reply
    })
    const answer=await job.run()
    const expected=fault==='否定意见'?'rejected':fault==='未认证'?'authentication_required':
      fault==='撤权'||fault==='原件变化'?'denied':'unknown'
    assert.deepEqual(answer,{status:expected})
    // 核实失败不会消耗第二次调用，也不会让待核实的占用被当作明确未启动。
    assert.equal((await job.run()).status,'denied')
    const {row,reviewer,count,used,held,occupied}=ledger(h)
    assert.deepEqual([row.stage,row.session,count,calls],['ready',undefined,0,1])
    const known=fault==='否定意见'||fault==='未认证'
    assert.deepEqual([reviewer.state,used,held,occupied],known?['failed',fault==='未认证'?2:3,0,0]:['unknown',2,1,1])
  })
}

import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {appendFileSync,mkdtempSync,writeFileSync} from 'node:fs'
import {isAbsolute,join} from 'node:path'
import {test} from 'node:test'
import type {ReviewPort} from '../desktop/providers/registry'
import {reviewInstance} from './projectDeliveryHarness'
import {projectReview,type ProjectReviewGrant,type ProjectReviewHost} from '../desktop/projectReview'
import {meterView} from '../desktop/queueMeter'
import {exportExample} from '../desktop/reviewChecks'
import {handoff} from '../desktop/reviewEvidence'
import {editions} from '../desktop/reviewRecords'
import type {ReviewCommand} from '../shared/review'
import {command,exportHarness,options} from './reviewExportHarness'

type Harness=ReturnType<typeof exportHarness>

/** 只在新建虚构双仓中代入受控的内存回调，实际引擎、授权签发和客户端身份均不在测试范围。 */
function isolated(h:Harness,cmd:ReviewCommand,send:ReviewPort) {
  if (cmd.op!=='handoff') throw Error('需要明确指定交接请求')
  let eligible=true,enabled=true
  const grant:ProjectReviewGrant={stamp:cmd.stamp,requestId:cmd.requestId,eligible:()=>eligible,
    route:reviewInstance(h.db,cmd.target,send).route}
  const host:ProjectReviewHost={db:h.db,git:h.input.git,home:h.home,owner:id=>h.windows[0].actionOwner(id,false),
    authorization:id=>enabled&&id===cmd.requestId?grant:undefined}
  return {host,grant,qualify:(value:boolean)=>{eligible=value},authorize:(value:boolean)=>{enabled=value}}
}

/** 检查调用前后的原始账本，确保候选结论没有伪造本机执行、队列计量、签收或本人决定。 */
function ledger(h:Harness) {
  const {scopeId,taskId}=h.target
  const calls=h.db.prepare('SELECT count(*) AS n FROM queue_attempts').get()!.n
  const decisions=h.db.prepare('SELECT count(*) AS n FROM review_events').get()!.n
  return {calls,decisions,meter:meterView(h.db,scopeId,taskId),rows:editions(h.db,h.source)}
}

test('DUAL-01 复核只投影已补测的本版证据，无授权、资格失效和重复调用均不占名额',options,async t=>{
  const h=exportHarness(t)
  const untested=command(await h.v2(),'handoff')
  let sends=0
  const missing=isolated(h,untested,async()=>{sends++})
  assert.deepEqual(await projectReview(missing.host,untested),{status:'denied'})
  // 通过原服务补测。只在这次真实存在于虚构库内的第二版上生成复核项目，不手工造输入或签收。
  const ready=await h.act('test'),cmd=command(ready,'handoff')
  const before=ledger(h),row=before.rows.at(-1)!
  let saved:(()=>boolean)|undefined
  const {host,qualify,authorize}=isolated(h,cmd,async(packet,current)=>{
    sends++
    assert.deepEqual(packet.input,handoff(h.source,row))
    assert.notEqual(packet.attemptId,row.test?.attemptId)
    assert.notEqual(packet.attemptId,row.testAttempt)
    assert.doesNotMatch(JSON.stringify(packet),/用户备注|商城研发|原讨论|reviewerName|sessionId|receiptId/)
    // 原收件才能在本次传输中继续，换任务或复用已经结束的许可均须失败。
    saved=()=>current(packet)
    assert.ok(saved())
    return {attemptId:packet.attemptId,status:'candidate',columns:true,empty:false}
  })
  authorize(false)
  assert.deepEqual(await projectReview(host,cmd),{status:'denied'})
  authorize(true)
  qualify(false)
  assert.deepEqual(await projectReview(host,cmd),{status:'denied'})
  qualify(true)
  assert.equal(sends,0)
  // 同一批明确授权只交给内存对端一次，候选含负面判断也绝不能变成正式签收。
  const answer=await projectReview(host,cmd)
  assert.equal(answer.status,'candidate')
  assert.deepEqual(answer,{status:'candidate',columns:true,empty:false})
  assert.equal(saved?.(),false)
  assert.deepEqual(await projectReview(host,cmd),{status:'denied'})
  assert.equal(sends,1)
  assert.deepEqual(ledger(h),before)
  assert.deepEqual((await h.read()).available,['handoff'])
})

test('DUAL-01 复核拒绝首版、其他窗口、队列换引擎、补测登记失真和撤销任职',options,async t=>{
  const h=exportHarness(t)
  await h.approve()
  const first=await h.act('prepare')
  let sends=0
  /** 即使模拟宿主返回显式许可，也必须由服务自行核对原版及其来源。 */
  async function denied(cmd:ReviewCommand) {
    const {host}=isolated(h,cmd,async()=>{sends++})
    assert.deepEqual(await projectReview(host,cmd),{status:'denied'})
    assert.equal(sends,0)
  }
  await denied(command(first,'handoff'))
  await h.act('handoff')
  await h.act('submit')
  await h.act('return','请补测。')
  // 首版实际提交与退回后，才由本例写入第二版虚构样本。错误窗口的核对号不得用于原项目入口。
  writeFileSync(h.extra,exportExample,{flag:'wx'})
  await h.act('prepare')
  const ready=await h.act('test'),cmd=command(ready,'handoff')
  await denied(command(await h.read(true),'handoff'))
  // 同名人员仍在原工作卡时，也必须按原登记项核对引擎，防止两步误用同一个客户端。
  const reviewer=h.source.reviewer,db=h.db
  const update=db.prepare("UPDATE queue_items SET source=json_set(source,'$.engine',?) WHERE step=?")
  assert.equal(update.run('Codex',reviewer).changes,1)
  await denied(cmd)
  update.run('Antigravity',reviewer)
  // 仅在本例专用库破坏补测事件，保持外层版本和终态不变，防止伪造的成功标签继续生效。
  const id=ready.versions.at(-1)!.id
  const saved=db.prepare("SELECT result FROM review_events WHERE edition=? AND op='test'").get(id)!
  const replace=db.prepare("UPDATE review_events SET result=? WHERE edition=? AND op='test'")
  assert.equal(replace.run('0'.repeat(64),id).changes,1)
  await denied(cmd)
  replace.run(saved.result,id)
  assert.equal(db.prepare('UPDATE org_posts SET active=0 WHERE id=?').run(h.source.reviewerPost).changes,1)
  await denied(cmd)
})

test('DUAL-01 在途撤权、文件漂移及迟到结果均不进入复核记录',options,async t=>{
  const h=exportHarness(t)
  await h.v2()
  const ready=await h.act('test'),cmd=command(ready,'handoff'),before=ledger(h)
  let sends=0,finish!:()=>void
  const waiting=new Promise<void>(resolve=>{finish=resolve})
  const first=isolated(h,cmd,async(packet,current)=>{
    sends++
    await waiting
    // 传输观察到撤销后，即便资格重新恢复也不能接收本次迟到结果。
    assert.equal(current(packet),false)
    first.authorize(true)
    return {attemptId:packet.attemptId,status:'candidate',columns:true,empty:true}
  })
  const pending=projectReview(first.host,cmd)
  assert.equal(sends,1)
  assert.deepEqual(await projectReview(first.host,cmd),{status:'denied'})
  first.authorize(false)
  finish()
  assert.deepEqual(await pending,{status:'denied'})
  // 对端即便回填了原尝试号，也不能把替换收件后构造的意见绑定到原始版本。
  const swapped=command(ready,'handoff')
  const changed=isolated(h,swapped,async packet=>{
    packet.input.scopeId=randomUUID()
    return {attemptId:packet.attemptId,status:'candidate',columns:true,empty:true}
  })
  assert.deepEqual(await projectReview(changed.host,swapped),{status:'denied'})
  // 用新的虚构请求独立验证服务仓变化。工作台不应把原内容的意见加在新现场上。
  const next=command(ready,'handoff')
  const second=isolated(h,next,async packet=>{
    sends++
    appendFileSync(h.other,'已变化\n')
    return {attemptId:packet.attemptId,status:'candidate',columns:true,empty:true}
  })
  assert.deepEqual(await projectReview(second.host,next),{status:'denied'})
  assert.equal(sends,2)
  assert.deepEqual(ledger(h),before)
})

const python=process.env.BANDI_TEST_PYTHON
const bridgeOptions={skip:options.skip||(!python&&'未指定隔离联测的本机 Python 绝对路径。')}

// 宿主刻意把复核回调异常折为 unknown。通过测试子进程的封闭退出码区分原件、启动、管道和收尾，
// 不打印异常、原始帧或路径。达到五秒仅说明观察到耗时，不能反推出是对端、调度还是回收导致。
const bridgeCode=[
  'import sys,json,time',
  'sys.path.insert(0,sys.argv[1])',
  'try: from scripts.test_project_agy import ReviewTests,COMPLETE',
  'except Exception: sys.exit(31)',
  'try: case=json.loads(sys.stdin.buffer.read())',
  'except Exception: sys.exit(32)',
  // 只走原来的单次虚构对端。沿用五秒共同时限和原适配器的半秒关闭检查，不再连接另一轮。
  'peer=ReviewTests()',
  'start=time.monotonic()',
  'try: reply,status=peer.run_peer(COMPLETE,case=case)',
  'except Exception: sys.exit(34 if hasattr(peer,"cwd") else 33)',
  'if status!=0: sys.exit(36 if time.monotonic()-start>=5 else 35)',
  'print(json.dumps(reply))'
].join('\n')

const failure=new Map([[31,'ACP_IMPORT'],[32,'ACP_INPUT'],[33,'ACP_NO_CHILD'],[34,'ACP_PEER_ASSERT'],
  [35,'ACP_CHILD_EXIT'],[36,'ACP_CHILD_EXIT_AFTER_LIMIT']])

/** 只用明确指定的解释器和仓内虚构对端。trace 归本次测试独占，只写固定阶段，不改变协议回执或服务状态。 */
function offlinePeer(home:string,packet:unknown,trace:{phase:string}) {
  trace.phase='ACP_RUNTIME'
  if (!python||!isAbsolute(python)||python.startsWith('\\\\')) throw Error('需要本机解释器绝对路径')
  trace.phase='ACP_NEW_ROOT'
  const cwd=mkdtempSync(join(home,'acp-'))
  // 禁用用户启动脚本、站点和字节码写入，不传递调用端环境、客户端路径、历史或凭据。
  trace.phase='ACP_SPAWN'
  const run=spawnSync(python,['-I','-S','-B','-X','utf8','-c',bridgeCode,process.cwd()],{
    cwd,windowsHide:true,encoding:'utf8',timeout:10000,maxBuffer:4096,input:JSON.stringify(packet),
    env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',TMP:cwd,TEMP:cwd,
      HOME:cwd,APPDATA:cwd,LOCALAPPDATA:cwd,USERPROFILE:cwd}
  })
  // 只有外层明确报告超时才给出超时短码。提前退出、未知错误或输出超限都不能被误诊为并发不足。
  if (run.error||run.status!==0) {
    const code=(run.error as NodeJS.ErrnoException|undefined)?.code
    trace.phase=code==='ETIMEDOUT'?'ACP_PYTHON_TIMEOUT':code==='ENOBUFS'?'ACP_LIMIT':
      failure.get(run.status??-1)??'ACP_PYTHON_EXIT'
    throw Error(trace.phase)
  }
  trace.phase='ACP_JSON'
  return JSON.parse(run.stdout)
}

test('DUAL-01 宿主二版证据经 Python 和独立虚构 ACP 往返，原任务仍待正式复核',bridgeOptions,async t=>{
  const h=exportHarness(t)
  await h.v2()
  const ready=await h.act('test'),cmd=command(ready,'handoff'),before=ledger(h)
  const trace={phase:'ACP_NO_CALLBACK',calls:0}
  const {host}=isolated(h,cmd,async(packet,current)=>{
    // 两侧使用相同的原收件；Python 对端另行逐字段比对实际出站文本，且只能获得两项意见。
    trace.phase='ACP_DUPLICATE'
    assert.equal(++trace.calls,1)
    trace.phase='ACP_ORIGINAL_BEFORE'
    assert.ok(current(packet))
    const reply=offlinePeer(h.base,packet,trace)
    // 回来后仍必须核对同一版原件。区分适配器拒绝、未知和宿主最终未认可，不把原候选透出。
    trace.phase='ACP_ORIGINAL_AFTER'
    assert.ok(current(packet))
    trace.phase=reply?.status==='unknown'?'ACP_ADAPTER_UNKNOWN':
      reply?.status==='denied'?'ACP_ADAPTER_DENIED':'ACP_HOST_CHECK'
    return reply
  })
  const actual=await projectReview(host,cmd)
  assert.equal(trace.calls,1,trace.phase)
  assert.deepEqual(actual,{status:'candidate',columns:true,empty:false},trace.phase)
  assert.deepEqual(ledger(h),before)
  assert.deepEqual(await h.read(),ready)
})

test('DUAL-01 对端不得返回正式通过、回执、外来尝试或原始诊断，异常也不重试',options,async t=>{
  const h=exportHarness(t)
  await h.v2()
  const ready=await h.act('test'),before=ledger(h)
  for (const extra of [{receiptId:randomUUID()},{status:'accepted'},{attemptId:randomUUID()},{columns:1},null]) {
    const cmd=command(ready,'handoff')
    let sends=0
    const {host}=isolated(h,cmd,async packet=>{
      sends++
      if (!extra) throw Error('错误详情不得透传')
      return {status:'candidate',attemptId:packet.attemptId,columns:true,empty:true,...extra}
    })
    // 即使回包看似有效，未知字段或超范围结果也只保留不确定状态。
    assert.deepEqual(await projectReview(host,cmd),{status:'unknown'})
    assert.deepEqual(await projectReview(host,cmd),{status:'denied'})
    assert.equal(sends,1)
  }
  assert.deepEqual(ledger(h),before)
})

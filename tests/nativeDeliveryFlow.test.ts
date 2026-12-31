import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readdirSync,readFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {setImmediate as tick,setTimeout as wait} from 'node:timers/promises'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {projectSources} from '../desktop/inboxProjects'
import {NativeDelivery} from '../desktop/nativeDelivery'
import {latestDelivery,saveDelivery} from '../desktop/nativeDeliveryRecords'
import {NativeRuns} from '../desktop/nativeRuns'
import {NativeDeliveryEvidence} from '../src/NativeDeliveryEvidence'
import type {DeliveryTarget} from '../shared/nativeDelivery'
import {fixture} from './nativeDeliveryFixture'
import {controls,ref,reopen} from './nativeQueueFixture'
import {attachTurns} from './nativeTurnFixture'

const pass='[PASS]\n核实加法实现和零值、负数用例。'
const fail='[FAIL]\n负数不符合要求。'
const marker=randomUUID().replaceAll('-','')
const sensitive=' api_key='+marker
const reasons=['改成加法实现','保留零值并复验负数']

/** 两版都经一次写入和另一次实测许可，独立合成仓中的检查器实际执行三条断言。 */
async function secondEdition(t:TestContext,budget?:number){
  const task=fixture(t,'review',budget)
  async function develop(expression:string){
    let approvals=0
    await task.develop('export const twice = n => '+expression+';\n',async(request,current)=>{
      assert.ok(current?.())
      assert.ok(request.detail.includes(approvals++===0?expression:'纯函数数值断言 3 项'))
      return '允许一次'
    })
    assert.equal(approvals,2)
    const entry=task.read().editions.at(-1)!
    assert.equal(entry.checks?.exitCode,0)
    assert.equal(entry.stage,'reviewing')
    return entry
  }
  await develop('n * 2')
  await task.review()
  task.decide({...task.proof(),op:'submit'})
  const first=task.proof()
  task.decide({...task.proof(),op:'return',reasons})
  task.publish('twice.mjs 改成加法形式。twice(-7)=-14，twice(0)=0，twice(8)=16。')
  const edition=await develop('n + n')
  assert.deepEqual(edition.issues.map(row=>row.body),reasons)
  await task.queue.close()
  return {task,edition,first}
}

/** 读回已结清尝试和页面可见材料。断言只输出布尔值，避免失败时打印被过滤的正文。 */
function inspect(db:DatabaseSync,base:string,target:DeliveryTarget,used:number){
  const {send,group}=controls(db)
  const {budget,rows}=group(target.taskId)
  const queue=send({kind:'list'}).view
  assert.deepEqual([budget.used,budget.held,queue.occupied],[used,0,0])
  const logs=db.prepare(`SELECT n.engine,n.state,n.submitted_at,n.started_at,n.ended_at,c.state meter,a.state actual
    FROM native_run_log n JOIN queue_attempts a ON a.id=n.attempt_id JOIN queue_calls c ON c.attemptId=a.id`).all()
  assert.equal(logs.length,used)
  assert.equal(logs.filter(row=>row.engine==='Codex').length,2)
  assert.ok(logs.every(row=>row.meter==='ended'&&row.state===row.actual&&row.submitted_at&&row.started_at&&row.ended_at))
  const delivery=new NativeDelivery(db,()=>{})
  const page=delivery.handle({...target,op:'read',requestId:randomUUID()}).view!
  const row=rows.at(-1)!
  const runs=new NativeRuns(db,{delivery,tools:undefined!,notify:()=>{}})
  const history=runs.handle({op:'read',itemId:row.itemId,scopeId:target.scopeId,taskId:target.taskId,requestId:randomUUID()})
  assert.ok(history.runs?.length)
  const html=renderToStaticMarkup(createElement(NativeDeliveryEvidence,{row:page.editions[1]}))
  assert.ok(!JSON.stringify([history,page,queue,html]).includes(marker))
  const files=readdirSync(base).filter(name=>name.includes('.sqlite'))
  assert.ok(files.includes('bandi-workspace.sqlite'))
  for(const file of files)assert.ok(!readFileSync(join(base,file)).includes(marker))
  return {page,row,html,history}
}

/** 只在两次研发结束后接管虚构 ACP 进程。走正式预览、确认、独立交接许可和同号回执。 */
type Scenario=Awaited<ReturnType<typeof secondEdition>>
type Reply=string|readonly string[]|{first:string;afterPreview:string}
function connect(t:TestContext,input:Scenario){
  const {task}=input
  const host=attachTurns(t,task.db,task.base)
  const {runs,peers,send,group,prepare,service}=host
  const {scopeId,taskId}=task.target()
  const row=()=>group(taskId).rows.at(-1)!
  async function review(body:Reply,reason='end_turn',prior?:{attemptId:string,decisionId:string,permit:string}){
    const itemId=row().itemId,index=peers.length,ticket=prepare(row())
    send(ticket)
    await t.waitFor(()=>assert.equal(runs.approvals,1),{timeout:15000})
    const target={scopeId,taskId,itemId}
    const trace=runs.handle({...target,op:'read',requestId:randomUUID()}).runs![0]
    const action=trace.actions[0]
    assert.ok(action.permit)
    const approval={attemptId:trace.attemptId,decisionId:action.id,permit:action.permit}
    const allow=(id:typeof approval)=>runs.handle({...target,...id,op:'answer',answer:'允许一次',requestId:randomUUID()})
    if(prior){
      assert.notEqual(prior.attemptId,approval.attemptId)
      assert.ok(prior.permit!==approval.permit&&allow(prior).pending)
    }
    assert.equal(peers.length,index)
    assert.equal(allow(approval).pending,false)
    await t.waitFor(()=>assert.equal(peers[index]?.prompts.length,1),{timeout:15000})
    const port=peers[index]
    assert.equal(port.engine,'Antigravity')
    function chunk(text:string){
      if(text)port.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}})
    }
    if(typeof body==='string')chunk(body)
    else if('afterPreview' in body){
      chunk(body.first)
      await t.waitFor(()=>assert.ok(runs.handle({...target,op:'read',requestId:randomUUID()}).runs?.[0].firstAt))
      // 先确认首响已落账，再跨过 50 ms 预览节流窗口，强制经过第二次预览检查。
      await wait(55)
      chunk(body.afterPreview)
    }else body.forEach(chunk)
    port.end(reason)
    await t.waitFor(()=>assert.equal(runs.busy,false),{timeout:15000})
    await tick()
    assert.equal(port.prompts.length,1)
    return {ticket,approval}
  }
  const retry=()=>service.handle({op:'queue',requestId:randomUUID(),command:{kind:'act',action:'retry',...ref(row())}})
  return {...input,review,retry,host}
}

async function flow(t:TestContext,expected:'rejected'|'accepted'|'unknown',work:(ctx:ReturnType<typeof connect>)=>Promise<number>,budget?:number){
  const ctx=connect(t,await secondEdition(t,budget)),{task,host}=ctx
  let used:number,seal:string
  const {scopeId,taskId}=task.target()
  try{
    used=await work(ctx)
    seal=latestDelivery(task.db,scopeId,taskId)!.seal
  }
  finally{
    try{await host.close()}finally{
      t.mock.restoreAll()
      syncBuiltinESMExports()
    }
  }
  await reopen(task.base,db=>{
    const {page,row}=inspect(db,task.base,task.target(),used)
    assert.equal(latestDelivery(db,scopeId,taskId)?.seal,seal)
    assert.deepEqual(page.editions.map(e=>e.stage),['returned',expected])
    const accepted=expected==='accepted'
    assert.equal(db.prepare("SELECT count(*) n FROM native_delivery_events WHERE action='accept'").get()?.n,accepted?1:0)
    if(!accepted){
      assert.ok(!page.available.includes('accept')&&!row.actions.includes('retry'))
      assert.ok(!projectSources(db,task.target().scopeId).some(item=>item.kind==='dispatch'||item.kind==='budget'))
      const denied=controls(db).service.handle({op:'queue',requestId:randomUUID(),command:{kind:'act',action:'retry',...ref(row)}})
      assert.ok(denied.error)
    }
  })
}

for(const sensitiveReply of [false,true])test('T09 明确否决阻止当场和重开后补核'+(sensitiveReply?'，含敏感字段':''),async t=>{
  await flow(t,'rejected',async({task,review,retry})=>{
    await review(fail+(sensitiveReply?sensitive:''))
    const {row,page,html}=inspect(task.db,task.base,task.target(),4)
    assert.equal(page.editions[1].stage,'rejected')
    for(const op of ['submit','accept'] as const)assert.ok(task.delivery.handle({...task.proof(),op}).error)
    assert.ok(retry().error,'同版否决被允许重试')
    assert.ok(!row.actions.includes('retry'))
    if(sensitiveReply)assert.ok(html.includes('否决')&&!page.editions[1].review?.text)
    return 4
  })
})

// 同一正文拆成两个合法帧。对照同步发送和首响后跨节流窗口才收到完整标签。
const oversized=[fail.padEnd(32000,'甲'),sensitive.padEnd(32001,'乙')]
for(const delayed of [false,true])test('T09 两片合计 64001 字的敏感否决，同号正常结束后不可补核'+(delayed?'，标签跨帧':''),async t=>{
  await flow(t,'rejected',async({task,review,retry})=>{
    const body=oversized.join('')
    await review(delayed?{first:body.slice(0,3),afterPreview:body.slice(3)}:oversized)
    const {row,page,history}=inspect(task.db,task.base,task.target(),4)
    const trace=history.runs![0],entry=page.editions[1].review!
    assert.ok(trace.firstAt&&trace.endedAt&&trace.attemptId===entry.attemptId&&!trace.answer&&!entry.text)
    assert.deepEqual([entry.filtered,row.actions.includes('retry'),!!retry().error],['denied',false,true])
    return 4
  })
})

test('T09 分片超长后取消，保留中断和用量，不从首片认定否决',async t=>{
  await flow(t,'rejected',async({task,review})=>{
    await review(oversized,'cancelled')
    const {page,history}=inspect(task.db,task.base,task.target(),4)
    const entry=page.editions[1].review!
    assert.ok(!entry.filtered&&!entry.text&&entry.failure?.includes('中断'))
    assert.equal(history.runs![0].stage,'已停止')
    return 4
  })
})

for(const [queued,budget,scenario] of [[false,12,''],[true,12,'，原已排队'],[true,4,'，原已排队且额度耗尽']] as const)
test('T09 旧版只留过滤提示，缺证不能补核或认定结论'+scenario,async t=>{
  await flow(t,'rejected',async({task,review,retry})=>{
    await review(pass+sensitive)
    const {db,base,target}=task,{scopeId,taskId}=target()
    const reminders=()=>projectSources(db,scopeId).filter(item=>item.target.page==='queue').map(item=>item.kind)
    if(queued){
      assert.ok(retry().queue)
      assert.deepEqual(reminders(),[budget===4?'budget':'dispatch'])
    }
    const {edition,seal}=latestDelivery(db,scopeId,taskId)!
    // 只在本例合成库按 98bfbde 的字段集合保存已过滤的回执。
    const {attemptId,reviewer,at,decision,materials,finishedAt}=edition.view.review!
    const failure='独立复核答复含疑似路径或敏感字段，未签收正文。'
    edition.view.review={attemptId,reviewer,at,decision,materials,finishedAt,failure}
    edition.view.reason=failure+'请在原队列核对失败记录。重试须重新授权，可能再次计费。'
    const prior=saveDelivery(db,edition,seal)
    const {row,html,history}=inspect(db,base,target(),4)
    assert.ok(retry().error&&!row.actions.includes('retry'))
    if(queued){
      assert.ok(row.native!=='preview'&&row.status==='待核实')
      assert.deepEqual(reminders(),['unknown'])
    }
    assert.ok(html.includes('无法核实')&&!html.includes('否决')&&!html.includes('重试须'))
    assert.ok(!history.runs?.[0].detail?.includes('重试须'))
    assert.equal(latestDelivery(db,scopeId,taskId)?.seal,prior)
    return 4
  },budget)
})

test('T09 旧过滤记录已进同版历史，后续补核已提交仍不能签收',async t=>{
  await flow(t,'unknown',async({task,review,retry,edition})=>{
    const {db,base,target,decide,proof,delivery}=task,{scopeId,taskId}=target()
    const {approval}=await review(pass+sensitive)
    assert.ok(retry().queue)
    await review(pass,'end_turn',approval)
    for(const issue of edition.issues)decide({...proof(),op:'resolve',issue:issue.id})
    decide({...proof(),op:'submit'})
    const saved=latestDelivery(db,scopeId,taskId)!
    // 旧版本允许补核，会把原先无法辨认的过滤原因转入历史。
    delete saved.edition.view.previousReviews![0].filtered
    const seal=saveDelivery(db,saved.edition,saved.seal)
    const {page,html}=inspect(db,base,target(),5)
    assert.ok(!page.available.includes('accept')&&html.includes('无法核实'))
    assert.ok(delivery.handle({...proof(),op:'accept'}).error)
    assert.equal(latestDelivery(db,scopeId,taskId)?.seal,seal)
    return 5
  })
})

for(const [name,body,terminal] of [
  ['正常两版',pass,'end_turn'],['空答','','end_turn'],['敏感通过',pass+sensitive,'end_turn'],
  ['截断否决',fail+sensitive,'max_tokens'],['超长截断',oversized,'max_tokens'],
  ['超长通过',[pass.padEnd(32000,'甲'),'乙'.repeat(32001)],'end_turn']
] as const)test('T09 '+name+'，逐项核实签收再重开',async t=>{
  await flow(t,'accepted',async({task,edition,first,review,retry,host})=>{
    const {read,decide,proof,delivery,db,base,target}=task
    const {ticket,approval}=await review(body,terminal)
    const prior=proof(),{page,row}=inspect(db,base,target(),4)
    const failed=page.editions[1].review!
    const repeat=name!=='正常两版'
    if(repeat){
      assert.ok(!failed.text&&failed.finishedAt&&failed.failure)
      if(terminal==='max_tokens')assert.ok(!failed.filtered&&failed.failure.includes('输出上限'))
      assert.ok(row.actions.includes('retry'))
      assert.ok(delivery.handle({...proof(),op:'submit'}).error)
      assert.ok(retry().queue)
      await tick()
      assert.equal(inspect(db,base,target(),4).row.native,'preview')
      assert.ok(host.service.handle({op:'queue',requestId:randomUUID(),command:ticket}).error)
      assert.equal(host.peers.length,1)
      const next=await review(pass,'end_turn',approval)
      const current=read().editions[1]
      assert.equal(current.id,edition.id)
      assert.equal(current.attemptId,edition.attemptId)
      assert.deepEqual(current.checks,edition.checks)
      assert.ok(current.review?.materials===failed.materials&&current.review?.attemptId===next.approval.attemptId)
      assert.equal(current.previousReviews?.[0].attemptId,approval.attemptId)
      assert.ok(current.parts?.some(p=>p.attemptId===next.approval.attemptId)&&!current.parts.some(p=>p.attemptId===approval.attemptId))
      assert.ok(delivery.handle({...prior,op:'resolve',issue:edition.issues[0].id}).error)
    }
    for(const issue of edition.issues){
      assert.ok(delivery.handle({...proof(),op:'submit'}).error)
      decide({...proof(),op:'resolve',issue:issue.id})
    }
    decide({...proof(),op:'submit'})
    assert.ok(delivery.handle({...first,op:'accept'}).error)
    assert.ok(delivery.handle({...prior,op:'accept'}).error)
    decide({...proof(),op:'accept'})
    return repeat?5:4
  })
})

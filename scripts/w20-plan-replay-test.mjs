import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {rememberSign,replayCases} from './w20-plan-replay.mjs'
import {runReplay} from './w20-plan-receipt.mjs'
import {replayProof,replayShots} from './w20-plan-replay-proof.mjs'

/** 只生成本机测试所需字段。没有窗口、业务库或外部执行器，不能作为实装回执。 */
function example(){
  const ids=[randomUUID(),randomUUID(),randomUUID()]
  const groups=['A 商城','B 订单','C 报表'].map((scope,i)=>({
    taskId:ids[i],scopeId:randomUUID(),scope,version:1,
    rows:[{itemId:randomUUID(),token:'f'.repeat(64),signals:i?[]:['received'],attempts:1}]
  }))
  const model={simulated:true,capacity:3,occupied:2,groups}
  const [project]=groups,[row]=project.rows
  return {ids,target:ids[0],model,step:{getAttribute:async key=>key==='data-queue-item'?row.itemId:null},
    page:{evaluate:async(_,req)=>({requestId:req.requestId,queue:{view:model}})}}
}

test('只记录当前能明确签收的首版模拟步骤，不凭同名、其他队列、错误核对号或旧行通过',async()=>{
  const work=example(),result=await rememberSign(work)
  const [first]=work.model.groups,[row]=first.rows
  assert.deepEqual(result,{scopeId:first.scopeId,command:{kind:'sample',signal:'received',token:row.token,itemId:row.itemId}})
  for(const change of [m=>m.simulated=false,m=>m.occupied=1,m=>m.groups[0].version=2,
    m=>m.groups[1].scopeId=m.groups[0].scopeId,m=>m.groups[0].rows[0].signals=[],
    m=>m.groups[0].rows[0].token='0',m=>m.groups[0].rows[0].attempts++,m=>m.groups.reverse().pop()]){
    const next=example()
    change(next.model)
    await assert.rejects(rememberSign(next))
  }
  const other=example()
  other.step=work.step
  await assert.rejects(rememberSign(other))
})

/** 模拟四次必要协议响应，只验证驱动发送的字段和停止条件。每次核对都必须先于下一动作。 */
async function prepare(){
  const work=example(),sign=await rememberSign(work)
  const decision={op:'plan',requestId:randomUUID(),command:{kind:'edit',scopeId:sign.scopeId,
    sessionId:randomUUID(),draftId:randomUUID(),revision:2,baseVersion:1,edit:{kind:'confirm',reviewId:randomUUID()}}}
  const first={taskId:work.target,changed:sign.scopeId,version:2}
  const state={calls:[],reads:0}
  const responses=[{plan:{...first}},{error:'REQUEST_CONFLICT'},{error:'SCOPE_DENIED'},{error:'SCOPE_DENIED'}]
  const page={evaluate:async(_,request)=>{
    assert.equal(state.reads,state.calls.length+1)
    state.calls.push(structuredClone(request))
    return {requestId:request.requestId,...responses[state.calls.length-1]}
  }}
  return {page,target:work.target,sign,decision,first,state,responses,check:async()=>{state.reads++;return '同一回执'}}
}

test('重送原确认，保留同号异意，另号调用过期核对和原签收，逐步复查全部关联项',async()=>{
  const work=await prepare()
  const result=await replayCases(work)
  const [same,changed,stale,late]=work.state.calls
  assert.deepEqual(same,work.decision)
  assert.equal(changed.requestId,same.requestId)
  assert.equal(changed.command.edit.kind,'cancel')
  assert.deepEqual(stale.command,same.command)
  assert.deepEqual(late.command,work.sign.command)
  assert.equal(late.op,'queue')
  assert.equal(new Set(work.state.calls.map(row=>row.requestId)).size,3)
  assert.equal(work.state.reads,5)
  assert.equal(result.迟到签收,'SCOPE_DENIED')
})

test('成功写错任务、业务拒绝缺失、错请求或核对间出现变化，立即中止后续操作',async()=>{
  for(const [i,patch] of [[0,{plan:{version:2}}],[0,{requestId:randomUUID()}],[1,{error:'SCOPE_DENIED'}],
    [2,{error:'REVISION_CONFLICT'}],[3,{error:'OUTCOME_UNKNOWN'}],[3,{queue:{view:{}}}]]){
    const work=await prepare()
    Object.assign(work.responses[i],patch)
    await assert.rejects(replayCases(work))
    assert.equal(work.state.calls.length,i+1)
  }
  // 核对到差异就停止，下一次读取恢复原值也不能弥补中间的误写或额外调度。
  for(let i=1;i<=4;i++){
    const work=await prepare()
    work.check=async()=>work.state.reads++===i?'出现分叉':'同一回执'
    await assert.rejects(replayCases(work))
    assert.equal(work.state.calls.length,i)
  }
})

/** 固定图名由控制台的原三个宽度产生。白名单和结果分别建样，避免修改实现时测试同步放宽。 */
function sample(){
  const 截图=['主会话登记待核实','停止后仍需签收','签收未纳入','重开原稿已签收','主会话已纳入未验证',
    '详情同一进度','项目同一进度','对照两项独立完成'].map((n,i)=>'T06-'+n+'-'+(i<3?1440:i<6?1280:1024)+'.png')
  return {操作:'脚本代点与原协议重交',来源:'本机模拟队列',外发:0,结果:{场景:'T05',原版:1,确认版:2,有效新版:1,
    原号确认次数:2,原号异意:'REQUEST_CONFLICT',异号旧确认:'SCOPE_DENIED',旧签收:'模拟已接收',迟到签收:'SCOPE_DENIED',
    尝试:3,对照模拟完成:2,对照任务未变:true,验证:'未验证',额外窗口:0,截图}}
}

test('归档拒绝混批、缺字段、伪造实际外发、迟到未拒或错序截图',()=>{
  const mode='w20-replay'
  replayProof(mode,sample())
  assert.deepEqual(replayShots[mode].split(' ').map(n=>n+'.png'),sample().结果.截图)
  assert.throws(()=>replayProof('w20-receipt',sample()))
  for(const field of Object.keys(sample().结果)){
    const current=sample()
    delete current.结果[field]
    assert.throws(()=>replayProof(mode,current))
  }
  for(const patch of [{有效新版:2},{原号确认次数:1},{迟到签收:'REVISION_CONFLICT'},{旧签收:'已接收'},
    {验证:'已验证'},{额外窗口:false},{额外字段:true},{截图:sample().结果.截图.reverse()}]){
    const current=sample()
    Object.assign(current.结果,patch)
    assert.throws(()=>replayProof(mode,current))
  }
  for(const patch of [{外发:1},{操作:'本人'},{来源:'真实第三方 Codex'},{额外字段:true}])
    assert.throws(()=>replayProof(mode,{...sample(),...patch}))
})

test('实传控制器不得进入本机模拟路径',()=>{
  let count=0
  assert.throws(()=>runReplay({launch:()=>count++,control:{}}))
  assert.equal(count,0)
})

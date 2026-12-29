import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {fixture} from './w20-archive-fixtures.mjs'
import {validate} from './w20-archive.mjs'
import {timeoutInstalled} from './w20-timeout.mjs'
import {timeoutFacts,timeoutProof,timeoutShots} from './w20-timeout-proof.mjs'
import {blockedIntent,loss,staleDenial,trackDeadline} from './w20-timeout-state.mjs'

/** 独立构造合成证明，时间是虚构观测值。无可用管道、执行器、窗口或数据库。 */
function sample(){
  const 结果={场景:'T07',原申请:1,发送前提示秒:100,原页提示秒:0,原申请有效毫秒:600000,
    跟踪毫秒:100151,失联毫秒:100148,失效毫秒:100148,静置面板:'仍可点允许',重读前申请:'已失效',
    失效原因:'步骤或授权已变化',自然到期:false,重开:0,提议待核实:true,开发结算:'未收到',旧入口:'已失效',
    旧拒绝意图:'REVISION_CONFLICT',外发意图:'INVALID_REQUEST',直接执行意图:'INVALID_REQUEST',
    未决尝试:1,保留占用:1,批准:0,拒绝:0,领取:0,回执:0,写入:0,命令:0,复核:0,补发:0}
  return {操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量:203,进度次数:2,
    请求字节:785,响应字节:2020,耗时毫秒:149,费用:null,额外窗口:0,结果,
    截图:['T07-发送前时限-1280.png','T07-原授权有效期-1280.png','T07-超时后原面板-1280.png',
      'T07-重读原申请-1280.png','T07-提议待核实-1280.png']}
}

test('原服务失联与申请失效独立计时，只有明确失效才能证明提前撤下',()=>{
  const data=sample().结果
  assert.deepEqual(timeoutFacts(data),data)
  for(const patch of [{原页提示秒:100,静置面板:'待批已锁定'},{静置面板:'已失效',重读前申请:'已失效'}])
    assert.deepEqual(timeoutFacts({...data,...patch}),{...data,...patch})
  // 控制器自身超时、未到 100 秒即断开、过十分钟、时钟矛盾与重开均不能进入正常对照。
  for(const patch of [{跟踪毫秒:99999},{跟踪毫秒:105000},{失联毫秒:99999},{失联毫秒:100202},{失效毫秒:100000},
    {失效毫秒:600000},{原申请有效毫秒:100000},{失效原因:'服务已重开'},{自然到期:true},{重开:1},{原页提示秒:101},
    {静置面板:'已失效',重读前申请:'待授权'},{失效毫秒:101118},{重读前申请:'已批准'},{开发结算:'已停止'},{旧拒绝意图:'OFFLINE'},{提议待核实:false}])
    assert.throws(()=>timeoutFacts({...data,...patch}))
})

test('第四候选留存原按钮失败，第五至第八候选须主动关闭决定入口并说明共用时限',t=>{
  // 同一份脱敏现场用各版固定登记验证。第四版证据用于复盘，不能证明后续改版通过。
  function trial(version,fields){
    const {result}=fixture(t,version)
    result.原件.starts=1
    const {profiles,starts,...pack}=result.原件
    const data=sample()
    Object.assign(data.结果,fields)
    return validate({...result,场景:'w20-timeout',结果:data},pack)
  }
  assert.ok(trial('r4',{}))
  // 只修复提示或只靠重读均不通过。新按钮和共用时限必须同时满足。
  for(const version of ['r5','r6','r7','r8']){
    assert.throws(()=>trial(version,{}))
    assert.throws(()=>trial(version,{静置面板:'已失效'}))
    assert.throws(()=>trial(version,{原页提示秒:100}))
    assert.throws(()=>trial(version,{原页提示秒:100,静置面板:'待批已锁定'}))
    assert.ok(trial(version,{原页提示秒:100,静置面板:'已失效'}))
  }
})

test('归档逐项拒收漏证、混入退出样本、额外执行及用量矛盾，不累加被拒批次',()=>{
  const mode='w20-timeout',rows=[],check=value=>rows.push(value)
  timeoutProof(mode,sample(),check)
  assert.deepEqual(sample().截图,timeoutShots[mode].split(' ').map(name=>name+'.png'))
  for(const key of Object.keys(sample().结果)){
    const row=sample()
    delete row.结果[key]
    assert.throws(()=>timeoutProof(mode,row,check))
  }
  // 每项单独造反例，避免被另一处错误遮蔽。
  for(const key of ['批准','拒绝','写入','命令','复核','补发','领取','回执','额外字段'])
    assert.throws(()=>timeoutProof(mode,{...sample(),结果:{...sample().结果,[key]:1}},check))
  for(const patch of [{截图:sample().截图.reverse()},{操作:'本人'},{请求:2},{额外窗口:1},{费用:0},{进度次数:true},
    {进度次数:33},{响应字节:1},{请求字节:65537},{耗时毫秒:148},{开发用量:0}])
    assert.throws(()=>timeoutProof(mode,{...sample(),...patch},check))
  assert.throws(()=>timeoutProof('w20-pending-exit',sample(),check))
  assert.deepEqual(rows,[{耗时毫秒:149,请求字节:785,响应字节:2020,实报Token:203,费用:null}])
})

test('只读反例不携带地址、命令参数或任何批准，只有已失效的同号旧页可提交拒绝意图',async()=>{
  const key={scopeId:randomUUID(),taskId:'虚构单',stepId:'虚构步骤',version:1}
  const original={approvalId:randomUUID(),stamp:'1'.repeat(64)},current={...original,stamp:'2'.repeat(64)}
  // 只将测试替身注入该回调的局部作用域，既无全局窗口也不会接触外部执行器。
  const seen=[],actionApproval=async row=>{
    seen.push(row)
    return row.op==='decide'?{requestId:row.requestId,error:'REVISION_CONFLICT'}:{requestId:'',error:'INVALID_REQUEST'}
  }
  const page={evaluate:async(fn,params)=>{
    const {runInNewContext}=await import('node:vm')
    return runInNewContext('('+fn.toString()+')(params)',{params,crypto:{randomUUID},window:{actionApproval}})
  }}
  for(const op of ['send','execute'])await blockedIntent(page,key,op)
  const input={key,original,current,expired:true}
  for(const patch of [{expired:false},{current:original},{current:{...current,approvalId:randomUUID()}}])
    await assert.rejects(staleDenial(page,{...input,...patch}))
  await assert.rejects(blockedIntent(page,key,'approve'))
  await staleDenial(page,input)
  // 断言真实回调生成的全部字段，防止添加可执行参数或备用地址。
  const {rows}=JSON.parse(JSON.stringify({rows:seen}))
  assert.deepEqual(rows,[{op:'send',engine:'Codex',target:key,requestId:rows[0].requestId},
    {op:'execute',engine:'Codex',target:key,requestId:rows[1].requestId},
    {op:'decide',requestId:rows[2].requestId,target:key,...original,allow:false,reason:''}])
  assert.equal(new Set(rows.map(row=>row.requestId)).size,3)
  await assert.rejects(staleDenial({evaluate:async()=>false},input))
})

test('同窗原件摘要与实际失效时点都不能漂移，未失效状态不允许被当成终态',async()=>{
  const row={mark:'原件',expired:false,loss:100128,end:null}
  const work={ui:{app:{evaluate:async()=>({...row})}},check:()=>{},origin:{},original:{},mark:'原件'}
  await loss(work)
  await assert.rejects(loss(work,true))
  Object.assign(row,{expired:true,end:100430})
  await loss(work,true)
  for(const patch of [{mark:'替换'},{loss:100129},{end:100431},{expired:false}]){
    work.ui.app.evaluate=async()=>({...row,...patch})
    await assert.rejects(loss(work,true))
  }
})

test('提前断管、控制器先超时或已有结算不算原服务待批失联，缺运行条件时不启动应用',async()=>{
  for(const run of [async()=>{throw Error('OUTCOME_UNKNOWN')},async()=>({settled:'done'})]){
    const track=trackDeadline({project:{run,offered:new Promise(()=>{})}})
    await assert.rejects(track.received())
    assert.equal(await track.closed,0)
  }
  let starts=0
  for(const stage of ['stage','installed',undefined])await assert.rejects(timeoutInstalled({stage,launch:()=>starts++}))
  assert.equal(starts,0)
})

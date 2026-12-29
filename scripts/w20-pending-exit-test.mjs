import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {PassThrough} from 'node:stream'
import {test} from 'node:test'
import {channel} from './project-channel.mjs'
import {pendingExit} from './w20-pending-exit.mjs'
import {pendingProof,pendingShots} from './w20-pending-exit-proof.mjs'
import {checkPrompt,endedWhilePending,pendingObserver} from './w20-pending-exit-state.mjs'

/** 纯内存的项目控制帧，只有测试断言能消费。没有通道、数据库、程序或有效投递资格。 */
function example(){
  const build='a'.repeat(64),id='W17-'+'c'.repeat(16),attemptId=randomUUID()
  const links={thread:'e'.repeat(64),turn:'a'.repeat(64),installation:'f'.repeat(64)}
  const base={case:id,attemptId}
  const inbound=[{case:id},{...base,links},{...base,progress:{seq:1,bytes:81}},{...base,progress:{seq:2,bytes:91}},
    {...base,links,answer:'仅供内存反例'}]
  const outbound=[{begin:true,build},{reserved:attemptId},{permitted:true},{seq:1,tracking:true},{seq:2,tracking:true}]
  const sent=[],copy=structuredClone(inbound)
  const observer=pendingObserver({read:async()=>inbound.shift(),write:row=>sent.push(row)},build)
  return {build,id,attemptId,sent,inbound,outbound,observer,copy}
}

/** 观察器必须逐帧原样转交，不能自填进度或在没有原服务确认时直接宣称收件。 */
async function exercise({outbound,observer,sent,id}){
  const observed=[]
  for(const row of outbound){
    observer.write(row)
    observed.push(await observer.read())
  }
  assert.deepEqual(sent,outbound)
  return {seen:observer.offered(id),observed}
}

test('保留累计进度，首次收件后不再接受第二题或额外投递',async()=>{
  const input=example()
  const {seen,observed}=await exercise(input)
  assert.deepEqual(seen,{attempt:input.attemptId,frames:2,bytes:91})
  assert.deepEqual(observed,input.copy)
  assert.throws(()=>input.observer.offered(input.id))
  await assert.rejects(input.observer.read())
  assert.throws(()=>input.observer.write({begin:true,build:input.build}))
})

test('不能拿提前收件、缺帧、异号、未经许可的输入、重发或中断当作退出',async()=>{
  for(const change of [e=>e.inbound[1].attemptId=randomUUID(),e=>e.inbound[0].case='无效',
    e=>e.inbound[2].progress.seq=2,e=>e.inbound[3].progress.bytes=80,e=>e.inbound[4].links=null,
    e=>e.inbound[4].answer=null,e=>e.outbound[1].reserved=randomUUID(),e=>e.outbound[3].tracking=false,
    e=>e.outbound[4].seq=3,e=>e.outbound[2].permitted=1,e=>e.outbound.splice(3,1)]){
    const input=example()
    assert.throws(()=>input.observer.offered(input.id))
    change(input)
    await assert.rejects(exercise(input))
  }
})

test('待批准时只能接受原双仓等待决定处读到末尾，超时、错通道和业务拒绝都不合格',async()=>{
  // 只关闭内存流，重用真实行读取器的错误形状。测试栈无原决定调用位置，应首先被拒绝。
  const stream=new PassThrough(),reader=channel(stream,stream)
  stream.end()
  const eof=await reader.read().catch(error=>error)
  assert.equal(endedWhilePending(eof),false)
  const append='\n    at async decision (w20-desk-project.mjs:54:17)'
  eof.stack+=append
  assert.equal(endedWhilePending(eof),true)
  for(const reason of [Error('OUTCOME_UNKNOWN'),Error('NO_OFFER'),{settled:'stopped'},null])
    assert.equal(endedWhilePending(reason),false)
  eof.message='另一个断言'
  assert.equal(endedWhilePending(eof),false)
})

test('取消退出须有一回合、一待批、原草稿未保存与退出风险，不能包含编辑正文',()=>{
  const detail=['回合 · 已预留 0，运行中 1，停止中 0，待核实 0','队列 · 排队 1，暂停 0',
    '操作 · 待授权 1，已批准待结果 0，待核实 0','主窗口未保存 · 项目草稿 1','关闭后未保存的文字可能丢失。',
    '退出会使未使用的许可失效。','退出后工作不保证继续。重开时请先核对待核实结果，不会自动重跑。']
  const prompt={message:'还有 1 个任务回合未结束或待核实，1 项操作待处理或待核实。',detail:detail.join('\n'),
    defaultId:0,cancelId:0,buttons:['取消','仍然退出']}
  checkPrompt(prompt,'虚构标记')
  for(const [i,line] of detail.entries()){
    if(i===1)continue
    assert.throws(()=>checkPrompt({...prompt,detail:prompt.detail.replace(line,'')},'虚构标记'))
  }
  for(const wrong of [{defaultId:1},{cancelId:1},{buttons:['继续退出']},{message:'未能核实'},{detail:prompt.detail+'\n虚构标记'}])
    assert.throws(()=>checkPrompt({...prompt,...wrong},'虚构标记'))
})

/** 归档证明按两图及各个独立结论造例，不依赖生成器内部的预期，拒绝回填缺证结论。 */
function sample(){
  return {操作:'脚本代点',来源:'真实第三方 Codex',范围:'虚构双仓固定表头',请求:1,开发用量:203,进度次数:2,
    请求字节:785,响应字节:2020,耗时毫秒:149,费用:null,额外窗口:0,截图:['T12-取消退出仍待批-1280.png','T12-重开原申请失效-1280.png'],
    结果:{场景:'T12',原申请:1,关闭面板后待批:1,取消退出:1,未保存提示:1,取消后原稿保留:true,明确退出:1,
      同库冷启:1,重开失效:1,自然过期:false,旧入口:'已失效',原印记更换:true,旧决定提交:0,开发结算:'未收到',
      未决尝试:1,保留占用:1,批准:0,拒绝:0,写入:0,命令:0,复核:0,重开新增投递:0}}
}

test('严格归档只计唯一真实投递，不把过期、缺占用、未决结算和旧决定提交混入结果',()=>{
  const mode='w20-pending-exit',rows=[],measure=value=>rows.push(value)
  pendingProof(mode,sample(),measure)
  assert.deepEqual(rows,[{耗时毫秒:149,实报Token:203,请求字节:785,响应字节:2020,费用:null}])
  assert.deepEqual(pendingShots[mode].split(' ').map(label=>label+'.png'),sample().截图)
  for(const key of Object.keys(sample().结果)){
    const data=sample()
    delete data.结果[key]
    assert.throws(()=>pendingProof(mode,data,measure))
  }
  for(const patch of [{旧决定提交:1},{开发结算:'已停止'},{重开失效:0},{保留占用:0},{重开新增投递:1},
    {自然过期:true},{原印记更换:1},{取消后原稿保留:1},{额外字段:true}])
    assert.throws(()=>pendingProof(mode,{...sample(),结果:{...sample().结果,...patch}},measure))
  for(const patch of [{截图:sample().截图.reverse()},{截图:[]},{操作:'本人'},{进度次数:0},{请求:2},{费用:0},
    {响应字节:1},{开发用量:true},{进度次数:33},{请求字节:65537},{耗时毫秒:148},{额外窗口:1}])
    assert.throws(()=>pendingProof(mode,{...sample(),...patch},measure))
  assert.throws(()=>pendingProof('w20-visit',sample(),measure))
  assert.equal(rows.length,1)
})

test('目录预检或无控制器不得启动普通实装路径',async()=>{
  let starts=0
  for(const stage of ['stage','installed',undefined])await assert.rejects(pendingExit({stage,launch:()=>starts++}))
  assert.equal(starts,0)
})

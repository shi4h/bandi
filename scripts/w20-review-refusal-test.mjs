import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import {projectReturn,reviewCommand} from '../shared/review.ts'
import {reviewRefusal} from './w20-review-refusal.mjs'

/** 两份纯内存交付视图，首版命令有效且只获准退回，二版只核 01。正反例由同一组明确的版号和证据派生。 */
function editions(){
  const target={scopeId:randomUUID(),taskId:randomUUID(),version:1}
  const ready={id:randomUUID(),version:1,stamp:'a'.repeat(64),stage:'ready',issues:[],
    test:{source:'approved',checks:[{passed:true}]}}
  const first={project:true,kind:'export',target,stamp:'b'.repeat(64),versions:[ready],available:['return']}
  // 首版已退回但原回执不变；二版补入用例后，还没有本版测试结果。
  const old={...ready,stage:'returned',reason:projectReturn,decidedAt:'首版决定'}
  const next={id:randomUUID(),version:2,stamp:'c'.repeat(64),stage:'testing',
    columnCheck:{front:'姓名,房间,电话',agreement:'姓名,房间,电话'},issues:[{item:'01',resolvedAt:'核对'},{item:'02'}]}
  const second={...first,stamp:'d'.repeat(64),versions:[old,next],available:['test']}
  return {first,second,target}
}

/** 用闭合内存桥模拟已归属的读和业务拒绝。调用真正请求契约，不能传步骤号、伪造回执或触发任一真实引擎。 */
function fixture(t){
  const {first,second,target}=editions()
  const record={分工版:1,负责人不变:true,独立任职:true,尝试总数:1,复核次数:0,未结束:0,
    决定:['准备','退回','准备','核对01'].map(动作=>({动作})),
    版本:[{阶段:'已退回',原操作:{原写入回执及后态一致:true},测试项:1},{阶段:'未测试',测试项:0,意见核对:['01']}]}
  // 每次读数都产生单独副本，不能共用引用使前后两次不符的账本看似相等。
  const state={desk:first,record,events:[],reads:0}
  const page={evaluate:(operation,input)=>operation(input)}
  const app={windows:()=>[page],evaluate:(operation,payload)=>typeof payload==='string'?
    operation({app:{isPackaged:true,getPath:()=>payload}},payload):{导出:structuredClone(record)}}
  const context={ui:{page,app,profile:'本例虚构目录',projectDelivery:true},target:{...target,stepId:randomUUID()},
    interactive:true,drift:true,preflight:false}
  // 本测试没有真实窗口。恢复原有两个分支开关，绝不加载其他环境字段或现存复核库。
  assert.ok(!globalThis.window)
  t.after(()=>{delete globalThis.window})
  for(const [name,value] of Object.entries({BANDI_WIN_ACCEPTANCE:'installed',BANDI_W20_CANDIDATE:'1'})){
    const old=process.env[name]
    t.after(()=>{if(old===undefined)delete process.env[name];else process.env[name]=old})
    process.env[name]=value
  }
  globalThis.window={reviewDelivery:row=>{
    const command=reviewCommand.parse(row),{requestId,op}=command
    assert.deepEqual(command.target,target)
    if(op==='read'){
      state.reads++
      return {requestId,desk:structuredClone(state.desk)}
    }
    // 只允许三次明确受阻请求。使用首版真实印记拒旧操作，另两次用二版印记，杜绝过期错误冒充缺证阻断。
    assert.ok(['return','submit','accept'].includes(op))
    assert.equal(command.stamp,op==='return'?first.stamp:second.stamp)
    if(op==='return')assert.equal(command.reason,projectReturn)
    state.events.push(command)
    return {requestId,error:'REVISION_CONFLICT'}
  }}
  /** 首次读取与下一次调用之间只改变虚构页面，不执行补样、测试、交付、复核或验收。 */
  async function prepare(){
    const check=await reviewRefusal(context)
    state.desk=second
    return check
  }
  return {first,second,state,context,prepare}
}

test('原任务三项拒绝分别核号，前后无新增决定与尝试，检查不可重入',async t=>{
  const {prepare,state}=fixture(t),check=await prepare()
  assert.deepEqual(await check(),{旧版决定拒绝:true,缺测试提交拒绝:true,缺测试验收拒绝:true,新增决定:0,新增尝试:0})
  assert.deepEqual(state.events.map(row=>row.op),['return','submit','accept'])
  assert.equal(new Set(state.events.map(row=>row.requestId)).size,3)
  assert.equal(state.reads,5)
  await assert.rejects(check,/REFUSAL_USED/)
  assert.equal(state.events.length,3)
})

test('正常签收或安装前预检不接入负例',async t=>{
  const {context,state}=fixture(t)
  await assert.rejects(reviewRefusal({...context,drift:false}),/REFUSAL_MODE/)
  await assert.rejects(reviewRefusal({...context,preflight:true}),/REFUSAL_MODE/)
  assert.equal(state.reads,0)
})

test('首版模拟测试不能作为真实回执',async t=>{
  const {first,prepare,state}=fixture(t)
  first.versions[0].test.source='memory'
  await assert.rejects(prepare,/REFUSAL_FIRST/)
  assert.deepEqual(state.events,[])
})

for(const kind of ['旧版替换','当前印记未变','二版已测','第二条已核','可提交'])test(kind+'均在发送决定前停止',async t=>{
  const {prepare,second,state,first}=fixture(t),check=await prepare()
  const [old,next]=second.versions
  if(kind==='旧版替换')old.id=randomUUID()
  if(kind==='当前印记未变')second.stamp=first.stamp
  // 报告声明的唯一时点是第一条核对以后、第一次本版测试以前。
  if(kind==='二版已测')next.test=old.test
  if(kind==='第二条已核')next.issues[1].resolvedAt='提前核对'
  if(kind==='可提交')second.available=['submit']
  await assert.rejects(check,/REFUSAL_(FIRST_LOST|SECOND)/)
  assert.deepEqual(state.events,[])
})

for(const [op,reason] of [['return','OLD'],['submit','SUBMIT'],['accept','ACCEPT']])test(op+' 未取得对应拒绝时不得继续',async t=>{
  const {prepare,state}=fixture(t),check=await prepare(),original=window.reviewDelivery
  window.reviewDelivery=cmd=>{
    const reply=original(cmd)
    if(cmd.op!==op)return reply
    // 分别检查同码错号、服务失联和明确放行三种失败，任何一种都不可输出同版通过。
    if(op==='return')return {...reply,requestId:randomUUID()}
    if(op==='submit')return {...reply,error:'OUTCOME_UNKNOWN'}
    return {requestId:reply.requestId,desk:state.desk}
  }
  await assert.rejects(check,new RegExp('REFUSAL_'+reason))
  assert.equal(state.events.at(-1).op,op)
  await assert.rejects(check,/REFUSAL_USED/)
})

test('首个拒绝后原窗状态变化立即中止，不把后续决定投到新版',async t=>{
  const {prepare,state}=fixture(t),check=await prepare(),original=window.reviewDelivery
  window.reviewDelivery=cmd=>{
    const reply=original(cmd)
    if(cmd.op==='return')state.desk.stamp='e'.repeat(64)
    return reply
  }
  await assert.rejects(check,/REFUSAL_OLD/)
  assert.equal(state.events.length,1)
})

test('页面声称拒绝但实账出现额外尝试，不能形成通过报告',async t=>{
  const {prepare,state}=fixture(t),check=await prepare(),original=window.reviewDelivery
  window.reviewDelivery=cmd=>{
    const reply=original(cmd)
    if(cmd.op==='accept')state.record.尝试总数++
    return reply
  }
  await assert.rejects(check,/REFUSAL_LOG/)
})

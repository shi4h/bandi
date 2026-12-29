import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {observer,ownership,snapshots} from './w20-ownership.mjs'
import {ownerProof,ownerShots} from './w20-ownership-proof.mjs'

/** 每例一个全新控制器和两组纯内存摘要。队列只提供当前动作的一帧，不读取配置、业务库或任何历史。 */
function fixture(){
  const developer=randomUUID(),attemptId=randomUUID(),question='W17-1234567890abcdef'
  const codex={thread:'a'.repeat(64),turn:'b'.repeat(64),installation:'c'.repeat(64)}
  const links={session:'d'.repeat(64),turn:'e'.repeat(64),installation:'f'.repeat(64)}
  const input={scopeId:randomUUID(),taskId:randomUUID(),developerId:randomUUID(),reviewerId:randomUUID(),
    planVersion:1,version:2,test:{attemptId:randomUUID()},sourceStamp:'1'.repeat(64),testStamp:'1'.repeat(64)}
  const claim={case:question,attemptId:developer,links:codex}
  const manualReview={attemptId,input},activity={reviewFrame:attemptId,links}
  const opinion={attemptId,links,status:'candidate',columns:true,empty:true}
  const queue=[],writes=[],observations=[]
  const pipe=observer({read:async()=>queue.shift(),write:row=>writes.push(row)},(stage,data)=>observations.push({stage,data}))
  /** 按调用次序逐条交付测试帧。特殊观察帧只在此管道消费，原通道收到的下一帧必须是新核权。 */
  async function read(...frames){
    queue.push(...frames)
    return pipe.read()
  }
  /** 模拟一笔独占开发预留，只有原收件人核权以后才能收到真实进度形状。 */
  async function permit(){
    await read({case:question})
    pipe.write({reserved:developer})
    await read(claim)
    pipe.write({permitted:true})
  }
  /** 开发收到完整候选后才发独立复核，两阶段均不替对方伪造审批。 */
  async function begin(){
    await permit()
    await read({case:question,attemptId:developer,progress:{seq:1,bytes:100}})
    await read({...claim,answer:{case:question}})
    pipe.write({manualReview})
    await read({check:attemptId,sequence:1})
    pipe.write({eligible:true,sequence:1})
  }
  return {developer,attemptId,question,claim,activity,opinion,pipe,read,observations,writes,permit,begin}
}

test('只允许显式实装分派，预检不启动工作区',async()=>{
  let starts=0
  await assert.rejects(ownership({stage:'stage',control:{},launch:()=>starts++}))
  assert.equal(starts,0)
})

test('在途观察不代替核权，普通工作区只收到原审批和交接帧',async()=>{
  const f=fixture()
  await f.begin()
  const second={check:f.attemptId,sequence:2}
  assert.deepEqual(await f.read(f.activity,second),second)
  assert.deepEqual(f.writes.at(-1),{observed:f.attemptId})
  f.pipe.write({eligible:true,sequence:2})
  // 首帧不等于终态，未看到原意见时不能进入冷启确认。
  const result={review:'reviewed',settled:'done',frames:1}
  await assert.rejects(f.pipe.settled(result))
  assert.deepEqual(await f.read({opinion:f.opinion}),{opinion:f.opinion})
  const scope=await f.pipe.settled(result)
  assert.equal(scope.developer,f.developer)
  assert.equal(scope.review.attemptId,f.attemptId)
  assert.deepEqual(f.observations.map(s=>s.stage),['proposal','active','reviewed'])
  assert.deepEqual(f.writes.filter(row=>row.eligible),[{eligible:true,sequence:1},{eligible:true,sequence:2}])
})

test('提议缺进度、错预留、错题和跨回合替换一律拒绝',async()=>{
  for(const change of [{attemptId:randomUUID()},{case:'W17-aaaaaaaaaaaaaaaa'},{progress:{seq:2,bytes:4}}]){
    const f=fixture()
    await f.permit()
    await assert.rejects(f.read({case:f.question,attemptId:f.developer,progress:{seq:1,bytes:1},...change}))
    assert.equal(f.observations.length,0)
  }
  const f=fixture()
  await f.permit()
  await assert.rejects(f.read({...f.claim,answer:{}}))
  const other=fixture()
  await other.permit()
  await other.read({case:other.question,attemptId:other.developer,progress:{seq:1,bytes:1}})
  await assert.rejects(other.read({...other.claim,answer:{},links:other.activity.links}))
})

test('挑战帧不能证明业务接收，错号、重入、伪装第三方摘要和跳过重核权均阻断',async()=>{
  for(const fault of ['无观察','错预留','重用开发','重复','摘要冒名','额外字段','错候选','跳号']){
    const f=fixture()
    await f.begin()
    const frame=structuredClone(f.activity),next={check:f.attemptId,sequence:2}
    if(fault==='错预留')frame.reviewFrame=f.developer
    if(fault==='重用开发')frame.links.turn=f.claim.links.thread
    if(fault==='摘要冒名')frame.links.session=frame.links.turn
    if(fault==='额外字段')frame.正文='虚构'
    if(fault==='跳号')next.sequence=3
    await assert.rejects(async()=>{
      if(fault==='无观察')return f.read({opinion:f.opinion})
      await f.read(frame,next)
      if(fault==='重复')return f.read(frame,next)
      if(fault==='错候选')return f.read({opinion:{...f.opinion,links:{...frame.links,turn:'9'.repeat(64)}}})
    },fault)
    assert.ok(f.writes.filter(row=>row.observed).length<=1)
  }
})

test('冷启只认同一原任务、同一尝试序列、同一二版及原生回执，不把首帧算作终态',()=>{
  const first={target:{version:1},task:'甲',attempts:['开发']}
  const pending={...first,attempts:['开发','本机补测','复核'],edition:'二版'}
  const complete={...pending,receipt:'原回执'}
  const compare=snapshots()
  compare('proposal',first)
  assert.throws(()=>compare('active',complete))
  compare('active',pending)
  assert.throws(()=>compare('accepted',complete))
  compare('reviewed',complete)
  compare('accepted',structuredClone(complete))
  for(const change of [{task:'乙'},{target:{version:2}},{attempts:['开发','本机补测','新复核']},
    {edition:'新版本'},{receipt:'其他回执'}])assert.throws(()=>compare('accepted',{...complete,...change}))
})

/** 仅核验补充归属部分，原审批与交付的完整字段由总归档的 handoff 先独立核实。 */
function data(){
  const 归属={开发在途绑定:true,开发候选同源:true,复核正文在途绑定:true,复核候选同源:true,
    本机尝试:3,同库冷启:1,原任务一致:true,原尝试一致:true,原复核回执一致:true,原交付已验收:true,
    冷启新增尝试:0,冷启新增投递:0,新增窗口:0,原生续接:null,原生停止:null}
  const 开发计量={状态:200,传输次数:1,请求字节:128,响应字节:2048,耗时毫秒:600,实报Token:160,费用:null}
  const 交接={开发用量:160,进度次数:3,响应字节:2048,复核用量:[51,62,103]}
  return {来源:'本机 Codex 与已选第三方及 Antigravity',场景:'T13',交接,开发计量,归属,截图:['T13-冷启原交付-1280.png']}
}

test('独立归档只接收真实开发与三笔复核用量，不能归档原生标识、估费或推断客户端恢复',()=>{
  const mode='w20-ownership',sample=data(),seen=[]
  assert.deepEqual(ownerShots,{[mode]:'T13-冷启原交付-1280'})
  ownerProof(mode,sample,row=>seen.push(row))
  assert.deepEqual(seen,[sample.开发计量])
  assert.throws(()=>ownerProof('w20-desk-accept',sample,()=>{}))
  for(const [select,values] of [
    [row=>row,{截图:[],额外标识:'虚构',来源:'环回',场景:'T12'}],
    [row=>row.开发计量,{状态:400,传输次数:2,实报Token:null,费用:0,请求字节:0,响应字节:2049,耗时毫秒:99}],
    [row=>row.归属,{原生续接:true,原生停止:true,冷启新增投递:1,原复核回执一致:1,复核正文在途绑定:false}],
    [row=>row.交接,{复核用量:[1,2,null],开发用量:161,进度次数:33,响应字节:2047}]]){
    for(const [key,value] of Object.entries(values)){
      const copy=data()
      select(copy)[key]=value
      assert.throws(()=>ownerProof(mode,copy,()=>{}))
    }
  }
})

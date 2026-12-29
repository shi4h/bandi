import assert from 'node:assert/strict'
import {test} from 'node:test'
import {checkAfterStop,observe} from './w20-exit-ask.mjs'
import {freshDesk,measurements,outcome,run} from './w20-stop-desk.mjs'

const first={stage:'verify',op:'meter',status:200,elapsedMs:23,requestBytes:700,responseBytes:820,tokens:12}
const ask={...first,stage:'ask',tokens:null}
const sample={marker:'S-001',question:'虚构题号 S-001。写一段故事。'}
const live={observed:true,clicked:true,prefix:'纸灯'}
const quiet={observed:false,clicked:false,prefix:''}

/** 用占位数字生成原生宿主的计量行。额外行由测试显式提供，缺失普通题计量时不补造。 */
function records(...more){
  return [...Array(4).fill(first),...more].map(row=>JSON.stringify(row)+'\n').join('')
}

/** 在内存模拟已通过原账本事件检查的一题，允许指定窗口尚未看见首段的情况。 */
function data(state,withDelta=true){
  const events=withDelta?[{kind:'delta',textLength:2}]:[]
  events.push({kind:state==='completed'?'snapshot':'unknown'})
  return {record:{state,text:state==='completed'?'纸灯漫游':withDelta?'纸灯':'',question:sample.question},events}
}

test('缺末段计量时仍保留原增量及未知成本，不伪造远端取消',()=>{
  const metrics=measurements(records())
  const row=outcome(sample,data('unknown'),live,metrics)
  assert.equal(row.实传.验证.length,4)
  assert.equal(row.实传.普通题,null)
  assert.equal(row.远端停止,null)
  // 题号尚未完全传回也可以停止，不能在报告中补写题号或原始正文。
  assert.ok(row.在途停止已观察&&!row.题号命中&&row.增量事件===1)
  assert.doesNotMatch(JSON.stringify(row),/S-001|纸灯/)
})

test('末帧抢先或自然失联时不冒充停止，完整回答需要普通题成功计量',()=>{
  const full=measurements(records(ask))
  for(const status of [quiet,live,{...live,clicked:false}]){
    const row=outcome(sample,data('completed'),status,full)
    assert.ok(!row.在途停止已观察&&row.本机状态==='已完成')
  }
  // 空正文或零次增量均无资格声称已看见正文。
  const empty=outcome(sample,data('unknown',false),quiet,measurements(records()))
  assert.equal(empty.在途停止已观察,false)
  assert.throws(()=>outcome(sample,data('completed'),quiet,measurements(records())))
  assert.throws(()=>outcome(sample,data('completed'),live,measurements(records({...ask,status:503}))))
})

test('拒绝重放、夹带非计量字段、无效回执和不完整验证',()=>{
  for(const line of [records(ask,ask),records(first),records({...ask,tokens:-1}),records({...ask,op:'delta'}),
    records({...ask,body:'虚构回包'}),records().replace('200','403'),records().slice(0,-1)]){
    assert.throws(()=>measurements(line))
  }
  assert.equal(measurements(records({...ask,status:null,responseBytes:0})).普通题.状态,null)
})

test('拒绝错题、伪造首段和不在原增量序号里的截断位置',()=>{
  const metrics=measurements(records())
  const prior=data('unknown')
  assert.throws(()=>outcome({...sample,question:sample.question+'补问'},prior,live,metrics))
  for(const patch of [{prefix:'纸'},{prefix:'虚构'},{observed:false},{prefix:''}]){
    assert.throws(()=>outcome(sample,prior,{...live,...patch},metrics))
  }
  // 不能将尚未形成回执的正文当作已核实的片段带进重开。
  prior.record.text+='多出正文'
  assert.throws(()=>outcome(sample,prior,live,metrics))
})

/** 仅对照已有页面检查器需要的公开行为。不得暴露可真实发送的函数，状态由测试明确传入。 */
function local(state,options={}){
  return {
    evaluate:async()=>({state}),
    getByText:()=>({waitFor:async()=>{}}),
    getByRole:(role,{name})=>({
      count:async()=>Number(name===options.visible),waitFor:async()=>{},
      isEditable:async()=>!options.lock,isDisabled:async()=>!options.send,
    }),
  }
}

test('普通重开必须 idle，专用重开必须 blocked，未决时两者均隐藏验证入口',async()=>{
  await freshDesk(local('idle'),'unknown')
  await checkAfterStop(local('blocked'),'unknown')
  await assert.rejects(freshDesk(local('blocked'),'unknown'))
  await assert.rejects(checkAfterStop(local('idle'),'unknown'))
  // 即使后台未验证，前端仍不能显示会计费的验证操作或让用户提交新稿。
  for(const option of [{visible:'验证第三方 Codex'},{visible:'确认发送'},{send:true},{lock:true}]){
    await assert.rejects(freshDesk(local('idle',option),'unknown'))
  }
  await assert.rejects(freshDesk(local('ready'),'completed'))
})

/** 单个虚构会话的页面替身，统计实际停止点击。终态抢先时没有第二个按钮，不提供切换问题或重发的能力。 */
function conversation(state,text,question=sample.question){
  const traces=[]
  const article={waitFor:async()=>{},textContent:async()=>question,
    filter:()=>article,locator:()=>article,or:()=>article,first:()=>article,evaluate:async()=>({state,text}),
    getByRole:(_,item)=>({click:async()=>{traces.push(item.name)}})}
  return {traces,page:{locator:()=>article}}
}

test('只有在作答期间真实显示首段才点一次停止，终态先到不抢点',async()=>{
  for(const [state,text,expected] of [['回答中','纸灯',true],['回答中','',false],['已完成','纸灯',false],['待核实','纸灯',false]]){
    const ui=conversation(state,text)
    assert.deepEqual(await observe(ui.page,sample.question),expected?live:quiet)
    assert.deepEqual(ui.traces,expected?['停止跟踪']:[])
  }
})

test('完整题号观察拒绝短片段、其他题号和先完成的同题，不补点停止',async()=>{
  const marker='STOP-A100A100A100',question='本轮虚构题 '+marker+'。只核本题'
  // 在页面观察与真正读取之间可能换帧，旧片段即使非空也不应消费本次停止意图。
  for(const [state,text,click] of [['回答中',marker.slice(0,13),false],['回答中',marker+'。纸灯',true],
    ['已完成',marker,false],['回答中','STOP-100A100A100A',false],['回答中','其他'+marker,false]]){
    const ui=conversation(state,text,question)
    const result=await observe(ui.page,question,marker)
    assert.deepEqual(result,click?{clicked:true,observed:true,prefix:text}:quiet)
    assert.deepEqual(ui.traces,click?['停止跟踪']:[])
  }
  // 只有固定新题号能激活严格等待，不能把任意文本当作可执行选择器或其他会话的凭据。
  const ui=conversation('回答中',marker,question)
  for(const other of ['STOP-.*','STOP-B100B100B100',null])
    await assert.rejects(observe(ui.page,question,other))
  assert.deepEqual(ui.traces,[])
})

test('不带控制器运行时不能打开窗口，更不能靠空环境发题',async()=>{
  let started=false
  await assert.rejects(run({runtime:'{}',launch:async()=>{started=true}}))
  assert.equal(started,false)
})

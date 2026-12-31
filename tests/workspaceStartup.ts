import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {publish} from './nativeQueueFixture'
import {fixture,settled} from './nativeTurnFixture'

const stages=new Map<string,string>([
  ['initialize','初始化'],['config/read','读取配置'],['thread/start','建会话'],['session/new','建会话'],
  ['session/set_model','选模'],['session/set_config_option','配置选模'],['turn/start','投递'],['session/prompt','投递']
])
type Call={stage:string,start:number,end?:number}

/** 每个替身一份。只保留固定类别和单调时刻，通知、请求号、参数及回包均不进入记录。 */
function observe(){
  const start=performance.now(),calls:Call[]=[]
  let created:number|undefined
  return {
    get handshake(){return calls[0]},
    created(){created=performance.now()},
    request(method:string){
      const at=performance.now()
      const stage=stages.get(method)
      assert.ok(stage,'未识别的启动请求')
      const call:Call={stage,start:at}
      calls.push(call)
      return ()=>{call.end=performance.now()}
    },
    report(expected:string[]){
      assert.ok(created!==undefined&&created>=start)
      assert.deepEqual(calls.map(row=>row.stage),expected)
      let previous=created
      const steps=new Map<string,number>()
      for(const call of calls){
        const gap=elapsed(previous,call.start)
        // 投递以管道收到请求为止。ACP 的同号应答是终态，不能把整个执行期算进启动。
        if(call.stage==='投递')steps.set('投递',gap)
        else{
          assert.ok(call.end!==undefined)
          previous=call.end
          steps.set(call.stage,elapsed(call.start,call.end))
        }
      }
      const stage=(name:string)=>({次数:calls.filter(row=>row.stage===name).length,毫秒:steps.get(name)??null})
      return {请求次数:calls.length,创建起至投递毫秒:elapsed(start,calls.at(-1)!.start),
        单调分段:{创建替身:{次数:1,毫秒:elapsed(start,created)},初始化:stage('初始化'),读取配置:stage('读取配置'),
          建会话:stage('建会话'),选模:stage(steps.has('配置选模')?'配置选模':'选模'),末次应答至投递:stage('投递')}}
    }
  }
}

function elapsed(a:number,b:number){
  assert.ok(Number.isFinite(b)&&b>=a)
  return Number((b-a).toFixed(4))
}

const models={currentModelId:'offline',availableModels:[{modelId:'offline'},{modelId:'other'}]}
const configOptions=[{category:'model',id:'model',type:'select',currentValue:'offline',options:[{value:'offline',name:'offline'}]}]
const other={...models,currentModelId:'other'}
const samples=[
  {count:0,name:'空闲'}, {count:1,name:'单路'},
  {count:4,name:'客户端默认',acpModel:''},
  {count:4,name:'无声明',selection:'选模'},
  {count:4,name:'模型同号',declaration:{models},selection:'选模'},
  {count:4,name:'配置同号',declaration:{configOptions},selection:'配置选模'},
  {count:4,name:'模型异号',declaration:{models:other},selection:'选模'},
  {count:4,name:'声明冲突',declaration:{models:other,configOptions},selection:'配置选模'},
  {count:4,name:'无声明双路握手',selection:'选模',paired:true}
]

for(const sample of samples)test('T06 离线 '+sample.name,async t=>{
  const {count,name,selection,acpModel,declaration,paired}=sample
  const traces:ReturnType<typeof observe>[]=[]
  const pending:(()=>void)[]=[],overlaps:number[]=[]
  const {db,peers,send,prepare,group}=fixture(t,'auto',{
    acpModel,declaration,holdInitialize:paired?reply=>pending.push(reply):undefined,
    observe(){
      const trace=observe()
      traces.push(trace)
      return trace
    }
  })
  const jobs=Array.from({length:count},(_,i)=>{
    const engine=count===4&&i<2?'Antigravity':'Codex'
    return {engine,taskId:publish(db,{engine}).taskId}
  })
  const start=performance.now(),initial=send({kind:'list'}).view
  const listMs=elapsed(start,performance.now())
  assert.equal(initial.occupied,0)
  assert.equal(initial.groups.length,count)
  // 每次只确认一项。重叠组扣住同一对的初始化应答，前两路完成投递后才确认后两路。
  for(const [i,job] of jobs.entries()){
    send(prepare(group(job.taskId).rows[0],count,1))
    await tick()
    const port=peers[i]
    assert.equal(port.engine,job.engine)
    if(paired){
      assert.equal(pending.length,i%2+1)
      if(i%2===0)continue
      const [first,next]=[traces[i-1].handshake,traces[i].handshake]
      assert.ok([first,next].every(call=>call.stage==='初始化'&&call.end===undefined))
      assert.ok(peers.slice(i-1).every(peer=>peer.prompts.length===0))
      // 交集截止于放行前。应答写回、解析的开销不算在两路同时等待的区间内。
      const release=performance.now()
      assert.ok(first.start<=next.start&&next.start<release)
      overlaps.push(elapsed(next.start,release))
      for(const reply of pending.splice(0))reply()
      assert.ok(first.end!==undefined&&next.end!==undefined)
      assert.ok(release<=first.end&&first.end<=next.end)
      await tick()
      assert.ok(peers.every(peer=>peer.prompts.length===1))
      assert.equal(db.prepare('SELECT count(*) n FROM native_run_log WHERE submitted_at IS NOT NULL').get()?.n,i+1)
      peers[i-1].text()
    }
    assert.equal(port.prompts.length,1)
    port.text()
    await tick()
  }
  if(paired)assert.equal(overlaps.length,2)
  assert.equal(send({kind:'list'}).view.occupied,count)
  assert.equal(db.prepare("SELECT count(*) n FROM queue_calls WHERE state='started'").get()?.n,count)
  for(const port of peers)port.end(port.engine==='Codex'?'completed':'end_turn')
  await tick()
  assert.equal(send({kind:'list'}).view.occupied,0)
  assert.equal(peers.length,count)
  assert.ok(peers.every(peer=>peer.prompts.length===1))
  assert.equal(traces.length,count)
  assert.equal(db.prepare('SELECT count(*) n FROM queue_attempts').get()?.n,count)
  const lanes=jobs.map(({taskId,engine},i)=>{
    const entry=settled(db,taskId,'done')
    assert.ok(entry.result)
    // 沿用 workspace-metrics-events / budget 原口径，不能与单调时刻相减。
    const reserved=Date.parse(String(entry.reservedAt)),started=Date.parse(String(entry.startedAt))
    const submitted=Date.parse(String(entry.submitted_at))
    assert.ok(reserved<=submitted&&submitted<=started)
    const acp=engine==='Antigravity'
    const expected=acp?['初始化','建会话',...(selection?[selection]:[]),'投递']:['初始化','读取配置','建会话','投递']
    const summary=traces[i].report(expected)
    assert.equal(summary.单调分段.选模.毫秒===null,!(acp&&selection))
    return {协议:acp?'ACP':'Codex',预留至启动毫秒:started-reserved,预留至投递毫秒:submitted-reserved,...summary}
  })
  const timing=paired?{启动方式:'两两重叠（含屏障等待，非真实时延）',握手重叠毫秒:overlaps}:{启动方式:'顺序启动'}
  t.diagnostic('T06 '+JSON.stringify({离线对照:name,...timing,路数:count,首次列表毫秒:listMs,各路:lanes}))
})

test('默认夹具关闭计时，拒绝记录未知方法',async t=>{
  const {begin,db}=fixture(t)
  const {port,taskId}=await begin('Antigravity')
  assert.equal(port.observer,undefined)
  port.text()
  port.end('end_turn')
  await tick()
  settled(db,taskId,'done')
  assert.throws(()=>observe().request('自定义方法'),{message:'未识别的启动请求'})
})

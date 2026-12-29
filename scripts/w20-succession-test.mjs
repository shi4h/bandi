import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {invitation,approvedText} from './w20-plan-live.mjs'
import {proposal} from './w20-proposals.mjs'
import {succession} from './w20-succession.mjs'
import {verifySuccession} from './w20-succession-records.mjs'
import {successionProof,successionShots} from './w20-succession-proof.mjs'

const stages=['首版','换任','撤权','讨论','拟稿','登记','核对','改派','重开']

/** 用不含身份、路径和业务内容的内存快照构造完整时间线。摘要只用于测试原件相等和替换关系。 */
function sample(){
  const group='1'.repeat(64)
  const old={group,record:'2'.repeat(64),identity:'3'.repeat(64),proposer:'小林',delivery:'资料 Bot',actor:'小林'}
  const next={group,record:'4'.repeat(64),identity:'5'.repeat(64),proposer:'用户',delivery:'小禾',actor:'小禾',
    state:'waiting',active:1}
  return stages.map((stage,i)=>{
    const revised=i>=7,versions=[{...old,state:i<2?'waiting':'paused',active:revised?0:1}]
    if(revised)versions.push({...next})
    return {term:i?2:1,revoked:i>1,stamp:'a'.repeat(64),versions,contacts:i<3?[]:i===3?['discuss']:['discuss','change'],
      events:i<5?['initial']:revised?['initial','recorded','included']:['initial','recorded']}
  })
}

test('按序核实当时的联系人和首版原件，重开不得覆盖中间失效事实',()=>{
  const chain=sample()
  for(const [i,phase] of stages.entries()){
    const observed=chain.slice(0,i+1)
    verifySuccession(observed,phase)
    assert.throws(()=>verifySuccession(observed,stages[(i+1)%stages.length]))
    assert.throws(()=>verifySuccession([...observed,observed[i]],phase))
  }
  assert.throws(()=>verifySuccession([],'首版'))
  assert.throws(()=>verifySuccession(chain.filter((_,i)=>i!==3),'重开'))
})

test('提议人与交付人混同、旧任职位仍有效、讨论误派、改派提前、接收伪造均失败',()=>{
  const edits=[
    c=>{c[0].versions[0].proposer='用户'},c=>{c[1].versions[0].delivery='小周'},
    c=>{c[1].versions[0].state='paused'},c=>{c[2].term=1},c=>{c[2].revoked=false},
    c=>{c[2].versions[0].state='waiting'},c=>{c[3].contacts=['change']},
    c=>{c[3].events.push('recorded')},c=>{c[4].events.push('received')},
    c=>{c[5].events=['initial']},c=>{c[6].versions=c[7].versions},c=>{c[6].contacts=[]},
    c=>{c[7].events=['initial','recorded','received','included']},c=>{c[7].versions[0].active=1},
    c=>{c[7].versions[1].actor='小林'},c=>{c[7].versions[1].state='done'},c=>{c[8].term=3}
  ]
  for(const change of edits){
    const chain=sample()
    change(chain)
    assert.throws(()=>verifySuccession(chain,'重开'))
  }
})

test('同名替身、另建任务、旧版输入复用、重开重建新队列均不能算作同一任务',()=>{
  for(const field of ['record','identity','group']){
    const drift=sample()
    drift[3].versions[0][field]='6'.repeat(64)
    assert.throws(()=>verifySuccession(drift,'重开'))
    // 逻辑组须相同，但版本和执行输入的物理身份都必须另起，不能通过旧证据冒充重建。
    const stolen=sample()
    for(const view of stolen.slice(7))
      view.versions[1][field]=field==='group'?'7'.repeat(64):view.versions[0][field]
    assert.throws(()=>verifySuccession(stolen,'重开'))
    const recreated=sample()
    recreated[8].versions[1][field]='8'.repeat(64)
    assert.throws(()=>verifySuccession(recreated,'重开'))
  }
  for(const index of [1,2,6,7,8]){
    const changed=sample()
    changed[index].stamp='9'.repeat(64)
    assert.throws(()=>verifySuccession(changed,'重开'))
  }
})

test('同案环回只允许四验一答，没有资料或续发资格',()=>{
  const item=invitation()
  item.answer=item.question.split('\n').slice(1).join('\n').replaceAll('某亭','青竹亭')
  const expected=approvedText({...item,...proposal(item)})
  // 只调用虚构接收器的纯内存入口。禁用套接字、配置和客户端，即使角色选错也不能访问其他服务。
  const code=String.raw`
import json, sys
from scripts.test_w20_loop import LoopTests, _message, loop
case = LoopTests()
case.setUp()
try:
    question, answer = json.load(sys.stdin)
    assert 'qsuccession' not in loop._ORDERS
    seq = loop._Cases('qsuccession-local')
    assert seq.order == 'PABRQ'
    case._verify(seq)
    with case.assertRaises(ValueError):
        seq.answer(_message(question, ['虚构片段']))
    assert seq.answer(_message(question, [])) == dict(text=answer, citations=[])
    with case.assertRaises(ValueError):
        seq.answer(_message(answer, []))
finally:
    case.doCleanups()
`
  const input=JSON.stringify([item.question,expected.first])
  const child=spawnSync('python',['-B','-X','utf8','-c',code],{input,encoding:'utf8',timeout:20000})
  assert.ok(child.status===0&&!child.error&&child.stdout==='')
})

const shots='T14-首版提议归属-1440 T14-换任撤权后暂停-1280 T14-改派接手范围-1280 T14-重开原案历史-1024'

/** 仅供归档函数在测试进程内判断结构，不写磁盘、不开窗口、不作为实装证据。 */
function report(){
  const 实传=Array.from({length:5},(_,i)=>({用途:i===4?'ask':'verify',请求字节:60+i,响应字节:120+i,实报Token:8+i,耗时毫秒:20+i,费用:null}))
  return {操作:'脚本代点',来源:'真实第三方 Codex',结果:{场景:'T14',项目:1,任务:1,封闭提议:1,提议人:'小林',
    现任:'小周',原交付:'资料 Bot',新交付:'小禾',换任未改派:true,原任期出处失效:true,旧任职撤销:true,
    暂停步骤:1,联系对象:2,仅讨论:1,拟原方案变更:1,记录补充:1,确认前交付不变:true,独立确认改派:1,
    私聊排除:true,旧步骤封存:true,重开版本:[1,2],操作审批:0,执行调用:0,重开新增计量:0,额外窗口:0,
    实传,截图:shots.split(' ').map(name=>name+'.png')}}
}

/** 任意不合格字段都必须在第一次公共计量以前拒绝，禁止附带异常值、用户标识或私人正文。 */
function reject(edit,mode='qsuccession'){
  const data=report(),seen=[]
  edit(data)
  assert.throws(()=>successionProof(mode,data,row=>seen.push(row)),{message:'换任与交付改派证据不符'})
  assert.equal(seen.length,0)
}

test('只认真实脚本的一条负责人提议，预检、真人判断、并单、缺阶段和私聊字段一律拒绝',()=>{
  const data=report(),seen=[]
  assert.deepEqual(successionShots,{qsuccession:shots})
  assert.ok(Object.isFrozen(successionShots))
  successionProof('qsuccession',data,row=>seen.push(row))
  assert.deepEqual(seen,data.结果.实传)
  for(const mode of ['qsuccession-local','qplan','qlead','constructor',['qsuccession']])reject(()=>{},mode)
  for(const level of [d=>d,d=>d.结果,d=>d.结果.实传[4]]){
    for(const key of Object.keys(level(data)))reject(d=>{delete level(d)[key]})
    reject(d=>{level(d).草稿='虚构拟稿'})
  }
  reject(d=>{d.操作='本人'})
  reject(d=>{d.来源='安装前本机原生客户端与合成回执'})
  reject(d=>{d.结果.截图[2]='../'+d.结果.截图[2]})
  reject(d=>{d.结果.截图.reverse()})
  reject(d=>{d.结果.重开版本.reverse()})
  for(const [key,value] of Object.entries(data.结果)){
    if(typeof value==='boolean')reject(d=>{d.结果[key]=false})
    if(typeof value==='number')reject(d=>{d.结果[key]++})
  }
})

test('计量中任何一笔错序、收件重复、字节数不合法或估算费用均不登记',()=>{
  reject(d=>d.结果.实传.pop())
  reject(d=>d.结果.实传.push({...d.结果.实传[4]}))
  for(let i=0;i<5;i++){
    reject(d=>{delete d.结果.实传[i]})
    reject(d=>{d.结果.实传[i].用途=i===4?'verify':'ask'})
    for(const [key,value] of Object.entries({请求字节:65537,响应字节:4194305,实报Token:null,费用:0,耗时毫秒:-1}))
      reject(d=>{d.结果.实传[i][key]=value})
  }
})

test('不接受错配模式，不能启动原生程序',async()=>{
  let starts=0
  for(const [mode,stage] of [['qsuccession','stage'],['qsuccession-local','installed'],['qlead','stage']])
    await assert.rejects(succession({mode,stage,launch:()=>{starts++}}))
  assert.equal(starts,0)
})

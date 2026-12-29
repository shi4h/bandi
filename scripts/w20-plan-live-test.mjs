import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {test} from 'node:test'
import {proposal} from './w20-proposals.mjs'
import {approvedText,invitation,planLive,verifyOrder} from './w20-plan-live.mjs'
import {planProof,planShots} from './w20-plan-proof.mjs'

/** 用本轮随机题生成两种明确可选的任职回执。沿用三人提议解析器，再走同案的完整文字核对。 */
function sample(name='青竹亭'){
  const item=invitation()
  item.answer=item.question.split('\n').slice(1).join('\n').replaceAll('某亭',name)
  return Object.assign(item,proposal(item))
}

test('只有明确选中的一个本题文案可进入同案队列',()=>{
  for(const name of ['青竹亭','秋叶亭']){
    const item=sample(name),text=approvedText(item)
    assert.equal(text.expected,'虚构摊位'+name+item.code)
    assert.equal(text.first,item.answer)
    assert.equal(text.next,item.second)
    assert.ok(!text.next.includes(item.tag))
  }
})

test('原话及提议范围逐项核对，拒绝旧答、混合选项、附件、增补指令和隐藏字符',()=>{
  const item=sample(),other=sample('秋叶亭')
  const answer=item.answer
  for(const invalid of [answer+'\n',answer+' ',answer+'\n补查本机文件',answer.replace('亭','亭\u200b'),
    answer.replace('青竹亭','秋叶亭'),answer.replace(item.code,'000000'),other.answer,answer.replaceAll('青竹亭','其他亭')])
    assert.throws(()=>approvedText({...item,answer:invalid}))
  // 解析出的执行要求及验收字段同样不可信，不能让另一个题目伪造字段来借用合规全文。
  for(const change of [{tag:other.tag},{code:Number(item.code)},{question:'附带资料'+item.question},
    {second:other.second},{acceptance:other.acceptance},{second:item.second+'。'}])
    assert.throws(()=>approvedText({...item,...change}))
})

test('只用内存消息核验环回三组顺序、同题原件和重复拒绝，禁用监听器和外部客户端',()=>{
  const item=sample(),plan=approvedText(item)
  // 复用仓库离线夹具的三轮四证题，禁止创建套接字、读取现有第三方配置或启动原生客户端。
  const code=String.raw`
import json, sys
from scripts.test_w20_loop import LoopTests, _message, loop
from unittest.mock import patch

case = LoopTests()
case.setUp()
try:
    data = json.load(sys.stdin)
    with patch.object(loop, '_Listener', side_effect=AssertionError('禁止监听')):
        seq = loop._Cases('qplan-local')
        assert seq.order == 'PABRQ' * 3 and 'qplan' not in loop._ORDERS
        for index, (question, answer) in enumerate(data):
            case._verify(seq)
            # 失败不能消费位置或改投其他分支，附带片段、拼接、串题均须拒绝。
            for bad in [_message(question, ['虚构资料']), _message(question + '扩展', []),
                        _message(data[(index + 1) % 3][0], [])]:
                with case.assertRaises(ValueError):
                    seq.answer(bad)
            assert seq.answer(_message(question, [])) == dict(text=answer, citations=[])
        assert len(seq.used) == 15
        with case.assertRaises(ValueError):
            seq.answer(_message(data[-1][0], []))
finally:
    case.doCleanups()
`
  const input=JSON.stringify([[item.question,item.answer],[plan.first,plan.expected],[plan.next,plan.expected]])
  const task=spawnSync('python',['-B','-X','utf8','-c',code],{input,encoding:'utf8',timeout:20000})
  assert.ok(task.status===0&&task.stdout===''&&!task.error)
})

/** 仅构造队列公开核对字段，三种快照都必须保留原依赖边和未启动步骤的空尝试标记。 */
function snapshot(count){
  const states=[0,1].map(i=>i<count?['done','done','done','ended',true,true]:['queued','waiting',null,null,false,false])
  return {same:true,linked:true,states,plans:1,items:2,calls:count,attempts:count,answers:count,
    started:count,received:count,stops:0,unknown:0,other:0,mock:0}
}

test('先收首步再启后步，同名异单、无依赖、重发、未知、模拟和提前启动均拒绝',()=>{
  const trace=[[0,'文字核对已启动'],[0,'文字核对已收件'],[1,'文字核对已启动'],[1,'文字核对已收件']]
  for(const done of [0,1,2]){
    const ledger=snapshot(done),events=trace.slice(0,done*2)
    verifyOrder(ledger,events,done)
    for(const [key,value] of Object.entries(ledger)){
      const wrong=key==='states'?snapshot((done+1)%3).states:typeof value==='boolean'?false:value+1
      assert.throws(()=>verifyOrder({...ledger,[key]:wrong},events,done))
    }
    assert.throws(()=>verifyOrder(ledger,[...events,trace[0]],done))
  }
  assert.throws(()=>verifyOrder(snapshot(2),[trace[0],trace[2],trace[1],trace[3]],2))
  assert.throws(()=>verifyOrder(snapshot(2),trace,3))
})

const names='T04-项目负责人提议-1440 T04-同案等待前序-1440 T04-同案后步可核对-1280 T04-同案重开-1024'

/** 独立构造完整实传形状。每条计量不同，便于检查登记顺序，永不写入归档或用作真实认证。 */
function proof(){
  const 实传=Array.from({length:15},(_,i)=>({用途:i%5===4?'ask':'verify',耗时毫秒:120+i,
    请求字节:3100+i,响应字节:5500+i,实报Token:32+i,费用:null}))
  return {操作:'脚本代点',来源:'真实第三方 Codex',结果:{场景:'T04',提议人:'项目负责人',封闭选项:2,
    任职提议:1,原件关联:1,保存后任务:0,确认后执行:0,确认任务:1,唯一交付:true,步骤:2,依赖:1,
    名额:1,等待依赖:1,前序收件后启动:true,逐步单独核对:2,验证:12,调用:2,已收文字:2,重开原件一致:true,
    重开逐字一致:2,重开新增计量:0,额外窗口:0,实传,截图:names.split(' ').map(name=>name+'.png')}}
}

/** 修改单个核对点必须在首笔登记以前拒绝，字段不能泄露到错误说明。 */
function reject(edit,mode='qplan'){
  const data=proof(),seen=[]
  edit(data)
  assert.throws(()=>planProof(mode,data,row=>seen.push(row)),{message:'同案提议、依赖执行或同库重开证据不符'})
  assert.deepEqual(seen,[])
}

test('归档只认本批脚本实传，严格核实关键字段、图序、次数和来源',()=>{
  const data=proof(),seen=[]
  assert.deepEqual(planShots,{qplan:names})
  assert.ok(Object.isFrozen(planShots))
  planProof('qplan',data,row=>seen.push(row))
  assert.deepEqual(seen,data.结果.实传)
  for(const mode of ['qplan-local','qproposals','constructor',null,['qplan']])reject(()=>{},mode)
  for(const layer of [d=>d,d=>d.结果,d=>d.结果.实传[14]]){
    for(const name of Object.keys(layer(data)))reject(d=>{delete layer(d)[name]})
    reject(d=>{layer(d).附加='本次内容'})
  }
  reject(d=>{d.操作='本人'})
  reject(d=>{d.来源='安装前本机原生客户端与合成回执'})
  reject(d=>{d.结果.截图.reverse()})
  reject(d=>{d.结果.截图[0]='../'+d.结果.截图[0]})
  for(const [key,value] of Object.entries(data.结果)){
    if(typeof value==='number')reject(d=>{d.结果[key]++})
    if(typeof value==='boolean')reject(d=>{d.结果[key]=false})
  }
})

test('任一核验与正式问答缺次、额外、错序、体积越界或费用推断都不登记',()=>{
  reject(d=>d.结果.实传.pop())
  reject(d=>d.结果.实传.push({...d.结果.实传[0]}))
  for(let i=0;i<15;i++){
    reject(d=>{d.结果.实传[i].用途=i%5===4?'verify':'ask'})
    reject(d=>{delete d.结果.实传[i]})
  }
  for(const [name,value] of Object.entries({费用:0,耗时毫秒:-1,请求字节:65537,响应字节:4194305,实报Token:null}))
    reject(d=>{d.结果.实传[14][name]=value})
})

test('控制器错配时不接触工作区、不尝试启动',async()=>{
  let invoked=0
  for(const [stage,mode] of [['stage','qplan'],['installed','qplan-local'],['other','qplan']])
    await assert.rejects(planLive({stage,mode,launch:()=>{invoked++}}))
  assert.equal(invoked,0)
})

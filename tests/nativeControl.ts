import assert from 'node:assert/strict'
import {test} from 'node:test'
import {codexActive,stopResult} from '../desktop/providers/nativeControl'

test('只能按本轮自建临时线程核对在途状态，不领取附带原文或另一个会话的快照',()=>{
  const owner={id:'本次',cwd:'虚构目录',modelProvider:'虚构客户端'}
  const data={...owner,ephemeral:true,status:{type:'active'},turns:[]}
  assert.equal(codexActive(data,owner),true)
  // 即使是相同工作目录也必须比对原号、临时标记、客户端和缺少历史，不能只凭“活动”签收。
  for(const changed of [{id:'另一轮'},{cwd:'其他目录'},{modelProvider:'其他客户端'},{ephemeral:false},
    {status:{type:'idle'}},{turns:[{id:'其他记录'}]},{turns:undefined}]){
    assert.equal(codexActive({...data,...changed},owner),false)
  }
  assert.equal(codexActive(null,owner),false)
})

test('停止控制的成功不替代原生中断终态，明确完成、未知和另一协议不混计',()=>{
  assert.equal(stopResult('Codex','interrupted'),'interrupted')
  assert.equal(stopResult('ACP','cancelled'),'cancelled')
  assert.equal(stopResult('Codex','completed'),'completed')
  assert.equal(stopResult('ACP','end_turn'),'completed')
  // 另一个协议也会提供语义相似的字符串，当前回合不能用它填补缺失回执。
  assert.equal(stopResult('Codex','cancelled'),'unknown')
  assert.equal(stopResult('ACP','interrupted'),'unknown')
  for(const missing of [undefined,{},true,'failed','closed','ok']){
    assert.equal(stopResult('ACP',missing),'unknown')
    assert.equal(stopResult('Codex',missing),'unknown')
  }
})

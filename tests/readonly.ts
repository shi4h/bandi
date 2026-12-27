import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import type {PreparedInput} from '../desktop/input'
import {textInput,verifyTextInput,readAnswer} from '../desktop/readonly'

// 只验证本地协议，样本不代表任何厂商回执，也不建立执行尝试。
const input:PreparedInput={
  scopeId:randomUUID(),chatId:randomUUID(),revision:1,botId:'research',permission:1,
  skill:'organize',skillRevision:1,engine:'Codex',question:'两份记录对上线日期的说法一致吗？',
  sources:['6 月 18 日','6 月 20 日'].map((text,i)=>({
    id:randomUUID(),name:'内部材料.md',version:String(i),location:'整个文件',
    parts:[{location:'第 1 段',text},{location:'第 2 段',text:'待确认'}]
  }))
}
const identity={scopeId:input.scopeId,chatId:input.chatId,requestId:randomUUID(),attemptId:randomUUID()}
const binding={...identity,input}
const message={type:'message',state:'completed',text:'虚构文本',citations:[1,3]}
const reply={...identity,output:[message]}

test('CHAT-02 离线 · 拒绝额外记忆、工具、目录、问题和片段变化',()=>{
  const packet=textInput(input)
  verifyTextInput(input,structuredClone(packet))
  assert.ok(!JSON.stringify(packet).includes('内部材料'))
  assert.deepEqual(packet.excerpts.map(p=>p.number),[1,2,3,4])
  // 测试用字段含摘要、历史消息、额外片段和改写后的顺序，均不能成为合格输入。
  for(const extra of [{memory:'其他项目'},{tools:[]},{cwd:'其他目录'},{messages:[]},{question:'另一问题'},
    {excerpts:packet.excerpts.slice(1)},{excerpts:[...packet.excerpts].reverse()},
    {excerpts:[...packet.excerpts,{number:5,text:'夹带'}]}])
    assert.throws(()=>verifyTextInput(input,{...packet,...extra}),/INPUT_MISMATCH/)
})

test('CHAT-02 离线 · 从已核实选区定位同名出处，拒绝错配尝试、伪造来源与空引用',()=>{
  const answer=readAnswer(binding,reply)
  assert.deepEqual(answer.sources.map(source=>source.id),input.sources.map(source=>source.id))
  for(const key of Object.keys(identity))
    assert.throws(()=>readAnswer(binding,{...reply,[key]:randomUUID()}),/SCOPE_DENIED/)
  // 只能返回本次片段的编号，不能修改路径或将附件替换成其他版本。
  for(const citations of [[],[5],[0],['1'],[{path:'虚构路径'}]])
    assert.throws(()=>readAnswer(binding,{...reply,output:[{...message,citations}]}))
})

test('CHAT-02 离线 · 拒收工具动作、额外消息、截断、重复终态和未知事件',()=>{
  const tools=['function_call','custom_tool_call','web_search_call','local_shell_call','mcp_call','computer_call','apply_patch_call']
  for(const type of tools) {
    const action={type}
    assert.throws(()=>readAnswer(binding,{...reply,output:[action]}),/INVALID_ANSWER/)
    assert.throws(()=>readAnswer(binding,{...reply,output:[message,action]}),/INVALID_ANSWER/)
  }
  // 模拟第九轮异常类别，仅检查本地规范化数据，不对真实事件类型作猜测。
  for(const output of [[],[message,message],[{...message,state:'incomplete'}],[{...message,tool:'附加动作'}]])
    assert.throws(()=>readAnswer(binding,{...reply,output}),/INVALID_ANSWER/)
  assert.throws(()=>readAnswer(binding,{...reply,type:'未知事件'}),/INVALID_ANSWER/)
})

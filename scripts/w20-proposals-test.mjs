import assert from 'node:assert/strict'
import {test} from 'node:test'
import {proposal} from './w20-proposals.mjs'

// 本组只检查选择器的文本约束，不装载桌面程序、查看工作区或把离线文字充作问答回执。
const tag='PLAN-ABCDEF012345',question='虚构练习。请为书展独立提出两步方案和一条能检查的验收标准。'
const first='逐项整理书展题签，列出校对清单。',second='按清单复查每项题签，标明疑点。',acceptance='每项题签都有明确的复查结论。'
const lines=[tag,'第一步：'+first,'第二步：'+second,'验收：'+acceptance]

/** 每次只传入一个虚构原件。正反例采用相同题号和主题，个别变体只修改一处检查条件。 */
function parse(body,topic='题签'){
  return proposal({tag,topic,question,answer:body.join('\n')})
}

test('两项录入字段保留回答原句及标点，编号和步骤标题不复制',()=>{
  assert.deepEqual(parse(lines),{second,acceptance})
  assert.deepEqual(parse([lines.join('\r\n').replaceAll('：',': ')]),{second,acceptance})
})
test('错题、主题不符和额外回答均不可转入下一张卡',()=>{
  assert.throws(()=>parse(['PLAN-ABCDEF012346',...lines.slice(1)]))
  assert.throws(()=>parse(lines,'轮值'))
  assert.throws(()=>parse([...lines,...lines]))
  assert.throws(()=>parse([...lines,'补充资料']))
})
test('拒绝缺项、倒序、换标点复述或抄原问题',()=>{
  assert.throws(()=>parse(lines.slice(0,-1)))
  assert.throws(()=>parse([tag,lines[2],lines[1],lines[3]]))
  assert.throws(()=>parse([tag,lines[1],'第二步：'+first.slice(0,-1),lines[3]]))
  assert.throws(()=>parse([...lines.slice(0,-1),'验收：请为书展独立提出两步方案']))
  assert.throws(()=>parse([...lines.slice(0,-1),'验收：略']))
})
test('拒绝夹带链接、控制字符、代码、其他题号和超长内容，不对原文求值',()=>{
  for(const text of ['另见 https://example.invalid','请记录\u0000控制文字','示例 print(123)','另一项 PLAN-ABCDEF000111','题签'.repeat(300)])
    assert.throws(()=>parse([tag,lines[1],'第二步：'+text,lines[3]]))
})

import assert from 'node:assert/strict'
import {test} from 'node:test'
import {verifyChain} from './w20-lead-chain.mjs'

/** 只构造固定角色和内存摘要，不创建工作区、数据库或窗口。保留前版实际工作与新版独立分支的关联。 */
function chain(){
  const one={revision:1,proposer:'小林',delivery:'研发',kind:'initial',record:'a'.repeat(64),group:'c'.repeat(64),
    items:[{name:'小林',active:1,state:'waiting',identity:'1'.repeat(64)},
      {name:'研发',active:1,state:'waiting',identity:'2'.repeat(64)}]}
  const two={revision:2,proposer:'用户',delivery:'小禾',kind:'included',record:'b'.repeat(64),group:one.group,
    items:[{name:'小禾',active:1,state:'waiting',identity:'3'.repeat(64)},structuredClone(one.items[1])]}
  // 每一步都是独立视图，反例变更其中一份不应连带修改首版对照。
  const original={terms:['小林'],active:[1,1,1,1],drafts:0,versions:[one]}
  const replaced=structuredClone(original)
  replaced.terms.push('小周')
  const revoked=structuredClone(replaced)
  revoked.active[0]=0
  revoked.versions[0].items[0].state='paused'
  // 用户选择新交付人后仍需另行确认，原交付人的讨论稿始终保留一份。
  const preview=structuredClone(revoked)
  preview.drafts=1
  const assigned=structuredClone(preview)
  assigned.versions.push(two)
  assigned.versions[0].items[0].active=0
  return [original,replaced,revoked,preview,assigned,structuredClone(assigned)]
}

test('同一任务依次换任、撤权、独立改派和重载可按阶段核实',()=>{
  const views=chain()
  for(let i=1;i<views.length;i++)assert.doesNotThrow(()=>verifyChain(views.slice(0,i),true))
  assert.doesNotThrow(()=>verifyChain(views))
})

// 只改变一处证据。对改派后的非法状态同时改动重载结果，避免只因最后两帧不等就误以为识别了业务错误。
const invalid=[
  ['同名任务多出确认',0,view=>view.versions.push(structuredClone(view.versions[0]))],
  ['错误现任',1,view=>view.terms[1]='小禾'],
  ['换任连带撤权',1,view=>view.active[0]=0],
  ['换任连带改派',1,view=>view.versions[0].delivery='小周'],
  ['换任误停',1,view=>view.versions[0].items[0].state='paused'],
  ['撤权未暂停',2,view=>view.versions[0].items[0].state='waiting'],
  ['误停无关步骤',2,view=>view.versions[0].items[1].state='paused'],
  ['原交付人一并失权',2,view=>view.active[2]=0],
  ['核对时提前改派',3,view=>view.versions[0].delivery='小禾'],
  ['漏存原交付讨论稿',3,view=>view.drafts=0],
  ['换版转抄原交付讨论稿',4,view=>view.drafts=2],
  ['原签名被重写',4,view=>view.versions[0].proposer='用户'],
  ['冒用首任提出变更',4,view=>view.versions[1].proposer='小林'],
  ['提议与实际交付不一致',4,view=>view.versions[1].delivery='小周'],
  ['无关执行人被替换',4,view=>view.versions[1].items[1].name='小禾'],
  ['被替换的工作未停用',4,view=>view.versions[0].items[0].active=1],
  ['新旧工作共用原身份',4,view=>view.versions[1].items[0].identity='1'.repeat(64)],
  ['无关步骤被重建',4,view=>view.versions[1].items[1].identity='8'.repeat(64)],
  ['改派另起任务',4,view=>view.versions[1].group='d'.repeat(64)],
  ['改派重写首版原件',4,view=>view.versions[0].record='e'.repeat(64)],
  ['未另行纳入新版',4,view=>view.versions[1].kind='initial'],
  ['无重载原件',5,view=>delete view.versions[1].record],
  ['重载重签新版',5,view=>view.versions[1].record='9'.repeat(64)],
  ['重载重建当前步骤',5,view=>view.versions[1].items[0].identity='f'.repeat(64)]
]
for(const [reason,index,change] of invalid)test('拒绝'+reason,()=>{
  const views=chain()
  change(views[index])
  if(index===4)views[5]=structuredClone(views[4])
  assert.throws(()=>verifyChain(views),assert.AssertionError)
})

test('漏掉任何阶段或把部分结果当成完整复核均拒绝',()=>{
  const views=chain()
  for(const index of views.keys()){
    const missing=views.filter((_,i)=>i!==index)
    assert.throws(()=>verifyChain(missing),assert.AssertionError)
  }
  assert.throws(()=>verifyChain([...views,views[5]]),assert.AssertionError)
})

import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import fs from 'node:fs'
import {Socket} from 'node:net'
import childProcess from 'node:child_process'
import {prepareInput} from '../desktop/input'
import {Records,type Address} from '../desktop/records'

// 与实窗脚本共用 09 的虚构样本，包括稀疏工作表和不应被读取的公式缓存。
const {samples}=require('../scripts/samples.mjs') as {samples:(root:string)=>string[]}
const question='两份记录对上线日期的说法一致吗？'

/** 单例仅在本测试内共享，明确区分个人主会话和另一个有不同正文的直接对话。 */
function setup(t:TestContext) {
  const root=fs.mkdtempSync(join(tmpdir(),'bandi-input-'))
  const records=new Records(root)
  t.after(()=>records.db.close())
  const target=records.locate()
  // 问题取自本地库，不能从窗口携带的任意正文或历史标题中恢复。
  const set=records.db.prepare('UPDATE chats SET body=? WHERE scope=? AND id=?')
  set.run(question,target.scopeId,target.chatId)
  set.run('不属于本次对话',target.scopeId,target.chats[1].chatId)
  return {root,records,target,paths:samples(root)}
}

/** 通过选择、预览、提交的正常路径准备本次选区。只用临时文件，不依赖客户端。 */
function select(data:ReturnType<typeof setup>,locations:string[]) {
  const {records,target,paths}=data
  const previews=records.sources.pick(paths)
  const items=locations.map((location,i)=>({location,id:previews[i].id}))
  records.sources.replace(target,records.sources.prepare(target,items))
  return previews
}

test('CHAT-02 周报输入只有三个指定位置，无路径、历史、未选段落、公式缓存或外部调用',t=>{
  const data=setup(t)
  const {records,target}=data
  const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']
  const previews=select(data,locations)
  // 在本地装配时阻断并记录常用外发、套接字和客户端进程入口，不能仅凭无结果推断未调用。
  const deny=()=>{throw Error('本地预检禁止外部调用')}
  const probes=[t.mock.method(globalThis,'fetch',deny),t.mock.method(Socket.prototype,'connect',deny),
    t.mock.method(childProcess,'spawn',deny)]
  const prepared=prepareInput(records,target)
  const texts=['计划 6 月 18 日上线，周三再核对准备情况。','建议改到 6 月 20 日，等产品负责人确认。',
    'A6  上线准备清单已完成首轮核对，最终日期待确认。']
  // 对整个对象做白名单比较，确保没有顺便附带未选字段或聊天内容。
  const {scopeId,chatId,revision,botId,permission,skill,skillRevision}=target
  const sources=locations.map((location,i)=>{
    const {id,name,version}=previews[i]
    return {id,name,version,location,parts:[{location,text:texts[i]}]}
  })
  assert.deepEqual(prepared,{scopeId,chatId,revision,botId,permission,skill,skillRevision,engine:'Codex',question,sources})
  for (const probe of probes) assert.equal(probe.mock.callCount(),0)
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  assert.equal(records.locate(target).draft.body,question)
})

test('CHAT-02 同名文件只取所选来源，另一聊天和已移除项不参与装配',t=>{
  const data=setup(t)
  const {records,root,paths,target}=data
  const second=join(root,'乙')
  fs.mkdirSync(second)
  // 选择器中同名项指向不同目录，另一聊天独立确认第二项。
  const file=join(second,'周一例会.md')
  fs.writeFileSync(file,'乙范围标记')
  paths.push(file)
  const selected=select(data,['整个文件'])
  const other={scopeId:target.scopeId,chatId:target.chats[1].chatId}
  const [pick]=records.sources.pick([file])
  records.sources.replace(other,records.sources.prepare(other,[{id:pick.id,location:'整个文件'}]))
  // 令未选来源不可读。本聊天仍能核对，原对话不得按同名或路径猜测。
  fs.renameSync(file,join(second,'已移动.md'))
  assert.deepEqual(prepareInput(records,target).sources[0].parts,selected[0].parts)
  assert.throws(()=>prepareInput(records,other),/SOURCE_CHANGED/)
  records.sources.replace(target,[])
  assert.deepEqual(prepareInput(records,target).sources,[])
})

test('CHAT-02 已选版本、位置或静态值失效时整份拒绝，不生成部分输入',t=>{
  const data=setup(t)
  const {records,paths,target}=data
  select(data,['第 3 段','第 5 段','工作表 1 · 第 6 行'])
  const modify=records.db.prepare('UPDATE sources SET location=? WHERE position=2')
  // 模拟存储中已失效的选区，不允许自动选整张表或回退到缓存数字。
  for (const location of ['工作表 1 · 第 7 行','工作表 1 · 第 9 行','整个文件']) {
    modify.run(location)
    assert.throws(()=>prepareInput(records,target),/SOURCE_CHANGED/)
  }
  modify.run('工作表 1 · 第 6 行')
  // 第二份同名替换时即使第一份仍有效也不能发起部分问答。
  fs.writeFileSync(paths[1],'已更换的内容')
  assert.throws(()=>prepareInput(records,target),/SOURCE_CHANGED/)
  assert.equal(records.locate(target).draft.body,question)
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
})

test('CHAT-02 归属、任职、草稿和能力修订在读取及提交前都须有效',t=>{
  const data=setup(t)
  const {records,target}=data
  select(data,['第 3 段'])
  for (const fields of [{scopeId:''},{scopeId:'乙'},{chatId:'乙'}])
    assert.throws(()=>prepareInput(records,{...target,...fields}),/SCOPE_DENIED/)
  // 接受已知本次覆盖，禁止自动换用另一款或越过旧预览。
  for (const fields of [{revision:9},{permission:9},{skillRevision:9}])
    assert.throws(()=>prepareInput(records,{...target,...fields}),/REVISION_CONFLICT/)
  records.db.exec("UPDATE chats SET engine='Antigravity'")
  assert.equal(prepareInput(records,target).engine,'Antigravity')
  records.db.exec("UPDATE chats SET engine='不可识别'")
  assert.throws(()=>prepareInput(records,target),/CAPABILITY_UNVERIFIED/)
  // 验证空白、待核实及任职终止均产生明确原因。
  records.db.exec("UPDATE chats SET body='   ',engine=''")
  assert.throws(()=>prepareInput(records,target),/EMPTY_INPUT/)
  records.db.exec("UPDATE chats SET body='虚构资料'")
  records.db.prepare("INSERT INTO attempts VALUES('pending',?,?,'unknown',1)").run(target.scopeId,target.chatId)
  assert.throws(()=>prepareInput(records,target),/OUTCOME_UNKNOWN/)
  // 仅修改这条虚构尝试，模拟已核实后读取期间撤销任职。
  records.db.exec("UPDATE attempts SET state='done' WHERE id='pending'")
  const read=records.sources.saved.bind(records.sources)
  t.mock.method(records.sources,'saved',(address:Address)=>{
    const rows=read(address)
    records.db.exec('UPDATE posts SET active=0')
    return rows
  })
  assert.throws(()=>prepareInput(records,target),/SCOPE_DENIED/)
  assert.throws(()=>prepareInput(records,target),/SCOPE_DENIED/)
})

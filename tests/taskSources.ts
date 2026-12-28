import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {beginHistory,finishHistory} from '../desktop/history'
import {Records} from '../desktop/records'
import {preview} from '../desktop/sources'
import {cancelTask,prepareTask,type TaskInput} from '../desktop/task'
import {verifyOriginals,verifyTaskSources} from '../desktop/taskSources'

// 实窗共用的虚构原件包含稀疏工作表、待核实公式及非法编码反例。
const {samples}=require('../scripts/samples.mjs') as {samples:(root:string)=>string[]}
const sheet='工作表 1 · 第 6 行'

/** 只用临时库登记一条零调用定稿。保留原件准确版本，位置可故意指向无效行，验证派发前不信任旧出处。 */
function fixture(t:TestContext,location=sheet) {
  const root=fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()),'bandi-task-sources-'))
  const records=new Records(root)
  t.after(()=>records.db.close())
  const [monday,wednesday,book]=samples(root)
  // 第二份同名文件必须按实际版本匹配，不能猜测选中顺序。
  const folder=join(root,'乙')
  fs.mkdirSync(folder)
  const same=join(folder,'周一例会.md')
  fs.writeFileSync(same,'乙的内容\n\n乙的未选邻段')
  const {scopeId,chatId,botId,permission,skill,skillRevision,chats}=records.locate()
  const address={scopeId,chatId},other={scopeId,chatId:chats[1].chatId}
  const owner={...address,attemptId:randomUUID(),requestId:randomUUID()}
  // 只登记本题的四个片段位置。历史不保留可用于打开原件的路径或正文。
  const sources=[monday,same,book].map((path,index)=>{
    const {id,name,version,error}=preview(path)
    assert.equal(error,undefined)
    const positions=[['第 1 段','第 3 段'],['第 1 段'],[location]][index]
    return {id,name,version,location:'整个文件',parts:positions.map(location=>({location,text:'临时占位'}))}
  })
  const {db}=records
  db.exec('BEGIN')
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(db,owner,{...address,botId,permission,skill,skillRevision,engine:'Codex',revision:0,
    question:'只属于原聊天的问题',sources},{profileRef:'模拟配置',policyRevision:'1',clientVersion:'模拟',model:'模拟'})
  db.exec('COMMIT')
  // 刻意让输入位置、草案勾选与宿主重选顺序不同。
  assert.ok(finishHistory(records,owner,1,{...owner,output:[
    {type:'message',state:'completed',text:'最终日期待确认',citations:[1,2,3,4]}]}))
  const input:TaskInput={attemptId:owner.attemptId,revision:0,owner:botId,engine:'Codex',
    goal:'整理日期',criteria:'标明冲突',indices:[3,1,2,0]}
  const draft=prepareTask(records,address,input)
  const version={attemptId:input.attemptId,revision:draft.revision}
  return {root,records,address,other,input,draft,version,monday,wednesday,same,book,paths:[same,book,monday]}
}

test('TASK-01 原件重选 · 同名不同版本、多段和稀疏工作表按草案顺序编号，保留普通聊天待选项',t=>{
  const {records,address,draft,version,paths,wednesday,root}=fixture(t)
  const [pending]=records.sources.pick([wednesday])
  const before=records.db.prepare('SELECT total_changes() n').get()?.n
  const verified=verifyTaskSources(records,address,version,paths)
  // 严格检查文本和顺序，不能把未选择的邻段、公式或路径混入引擎片段。
  assert.deepEqual(verified,{draft,excerpts:[
    {number:1,text:'A6  上线准备清单已完成首轮核对，最终日期待确认。'},
    {number:2,text:'计划 6 月 18 日上线，周三再核对准备情况。'},
    {number:3,text:'乙的内容'},{number:4,text:'例会记录'}]})
  assert.ok(!JSON.stringify(verified).includes(root))
  // 反转文件选择顺序结果不变，重复核实不登记新草案、尝试或文件权限。
  assert.deepEqual(verifyTaskSources(records,address,version,[...paths].reverse()),verified)
  assert.equal(records.db.prepare('SELECT total_changes() n').get()?.n,before)
  assert.deepEqual(records.sources.saved(address),[])
  assert.equal(records.sources.lookup(address,pending.id).path,wednesday)
})

test('TASK-01 原件重选 · 缺失、额外、重复、改名、同内容新文件、链接、修改和删除均拒绝且不回显路径',t=>{
  const {records,address,version,monday,same,book,wednesday,root,paths}=fixture(t)
  const reject=(files:string[])=>assert.throws(()=>verifyTaskSources(records,address,version,files),
    {message:'SOURCE_CHANGED'})
  for (const files of [[],[monday,book],[...paths,wednesday],[same,book,same],[monday,book,wednesday]]) reject(files)
  assert.throws(()=>verifyTaskSources(records,address,version,Array(9).fill(monday)),/SOURCE_LIMIT/)
  // 操作只涉及本例虚构目录。重命名保留原内容也不再符合原名，复制的新文件则没有原版本。
  const renamed=join(root,'改名.md')
  fs.renameSync(monday,renamed)
  fs.copyFileSync(renamed,monday)
  reject([same,book,renamed])
  reject(paths)
  // 目录联接与硬链接都指向真实同名原件，不能只靠文件名和摘要放行。
  const alias=join(root,'别名')
  fs.symlinkSync(join(root,'乙'),alias,'junction')
  fs.unlinkSync(monday)
  fs.renameSync(renamed,monday)
  reject([join(alias,'周一例会.md'),book,monday])
  fs.linkSync(same,join(root,'硬链接.md'))
  reject(paths)
  // 删除硬链接恢复唯一文件，随后验证唯一文件本身变化也要拒绝。
  fs.unlinkSync(join(root,'硬链接.md'))
  verifyTaskSources(records,address,version,paths)
  fs.writeFileSync(same,'替换后的不同内容')
  reject(paths)
  fs.unlinkSync(same)
  reject(paths)
})

test('资料预览拒绝非规范的 Mac 路径及检查后被替换的同名文件',t=>{
  const {root,monday,wednesday}=fixture(t)
  assert.ok(preview(monday).parts.length)
  if (process.platform==='darwin') {
    for (const path of ['/'+monday,root+'/乙/../周一例会.md',root+'/./周一例会.md']) {
      assert.ok(preview(path).error)
    }
  }
  // 选定位置校验通过后，在获得句柄之前换入另一份可读正文，连首次无版本预览也必须拒绝。
  const open=fs.openSync
  const probe=t.mock.method(fs,'openSync',(...args:Parameters<typeof open>)=>{
    if (args[0]===monday) {
      fs.renameSync(monday,join(root,'原稿.md'))
      fs.renameSync(wednesday,monday)
    }
    return open(...args)
  })
  const result=preview(monday)
  assert.equal(probe.mock.callCount(),1)
  assert.ok(result.error)
  assert.deepEqual(result.parts,[])
})

test('资料预览读取期间同名替换，旧句柄的正文不能作为当前位置的新预览',t=>{
  const {root,monday,wednesday}=fixture(t)
  const changed=preview(wednesday)
  assert.ok(changed.parts.length)
  const read=fs.readSync
  // 在首次读取后替换目录项，原句柄的内容和修改时间均不变。
  const probe=t.mock.method(fs,'readSync',(...args:Parameters<typeof read>)=>{
    const size=read(...args)
    fs.renameSync(monday,join(root,'已移走.md'))
    fs.renameSync(wednesday,monday)
    return size
  },{times:1})
  const result=preview(monday)
  assert.equal(probe.mock.callCount(),1)
  assert.deepEqual(result.parts,[])
  assert.ok(result.error)
  assert.deepEqual(preview(monday).parts,changed.parts)
})

test('TASK-02 执行重验 · 仅按确认方案保留的唯一引用取值，不能以不同编号重复同一位置',t=>{
  const {draft,monday}=fixture(t)
  const source=draft.sources[1]
  assert.deepEqual(verifyOriginals([],[]),[])
  assert.throws(()=>verifyOriginals([],[monday]),/SOURCE_CHANGED/)
  // 更换资源编号不能把同一位置重复交给引擎，过期版本和相邻段也不是当前输入。
  assert.throws(()=>verifyOriginals([source,{...source,id:randomUUID()}],[monday]),/SOURCE_CHANGED/)
  assert.throws(()=>verifyOriginals([{...source,version:'旧版本'}],[monday]),/SOURCE_CHANGED/)
  assert.deepEqual(verifyOriginals([source],[monday]),[{number:1,text:'计划 6 月 18 日上线，周三再核对准备情况。'}])
})

test('TASK-01 原件重选 · 不确定行、已删除位置或整份回退均不能作为确定引用',t=>{
  for (const position of ['工作表 1 · 第 9 行','工作表 1 · 第 7 行','整个文件']) {
    const {records,address,version,paths}=fixture(t,position)
    assert.throws(()=>verifyTaskSources(records,address,version,paths),/SOURCE_CHANGED/)
  }
})

test('TASK-01 原件重选 · 引用删减和取消使旧版失效，仅复制回答时拒绝一切额外路径',t=>{
  const {records,address,input,version,paths,monday}=fixture(t)
  const one=prepareTask(records,address,{...input,revision:1,indices:[1]})
  const current={...version,revision:one.revision}
  assert.throws(()=>verifyTaskSources(records,address,version,paths),/REVISION_CONFLICT/)
  assert.throws(()=>verifyTaskSources(records,address,current,paths),/SOURCE_CHANGED/)
  // 单文件内也仅投影留下的位置。移除全部引用后连文件本身都不再需要。
  assert.deepEqual(verifyTaskSources(records,address,current,[monday]).excerpts,
    [{number:1,text:'计划 6 月 18 日上线，周三再核对准备情况。'}])
  const empty=prepareTask(records,address,{...input,revision:2,indices:[]})
  const last={...version,revision:empty.revision}
  fs.unlinkSync(monday)
  assert.deepEqual(verifyTaskSources(records,address,last,[]),{draft:empty,excerpts:[]})
  assert.throws(()=>verifyTaskSources(records,address,last,[monday]),/SOURCE_CHANGED/)
  cancelTask(records,address,last)
  assert.throws(()=>verifyTaskSources(records,address,last,[]),/REVISION_CONFLICT/)
})

test('TASK-01 原件重选 · 越权、非定稿及外层事务先拒绝，不打开任何原件',t=>{
  const {records,address,other,version,paths}=fixture(t)
  const probe=t.mock.method(fs,'openSync')
  for (const target of [other,{...address,scopeId:randomUUID()}])
    assert.throws(()=>verifyTaskSources(records,target,version,paths),/SCOPE_DENIED/)
  // 不允许在派发事务内解析文件，也不能用标为完成但有事件缺口的回答。
  records.db.exec('BEGIN')
  assert.throws(()=>verifyTaskSources(records,address,version,paths),/INVALID_REQUEST/)
  records.db.exec('ROLLBACK')
  records.db.exec('UPDATE chat_history SET requiredSeq=2')
  assert.throws(()=>verifyTaskSources(records,address,version,paths),/SCOPE_DENIED/)
  records.db.exec('UPDATE chat_history SET requiredSeq=NULL; UPDATE posts SET active=0')
  assert.throws(()=>verifyTaskSources(records,address,version,paths),/SCOPE_DENIED/)
  assert.equal(probe.mock.callCount(),0)
})

test('TASK-01 原件重选 · 读取期间文件删除、撤权或草案取消均不能交付已读片段',t=>{
  const open=fs.openSync
  for (const mode of ['删除','撤权','取消']) {
    const {records,address,version,paths,book,same}=fixture(t)
    let observed=false
    // 在第二份原件打开时改变先前输入，核实文件访问从未占用数据库事务。
    const probe=t.mock.method(fs,'openSync',(...args:Parameters<typeof open>)=>{
      if (args[0]===book) {
        observed=!records.db.isTransaction
        if (mode==='删除') fs.unlinkSync(same)
        if (mode==='撤权') records.db.exec('UPDATE posts SET active=0')
        if (mode==='取消') cancelTask(records,address,version)
      }
      return open(...args)
    })
    // 不同拒绝原因区分原件变化、权限和修订，避免无条件失败也能通过本例。
    const reason=mode==='删除'?/SOURCE_CHANGED/:mode==='撤权'?/SCOPE_DENIED/:/REVISION_CONFLICT/
    assert.throws(()=>verifyTaskSources(records,address,version,paths),reason)
    assert.ok(observed)
    probe.mock.restore()
  }
})

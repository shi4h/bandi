import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,readSync,writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beginHistory,finishHistory} from '../desktop/history'
import {prepareInput} from '../desktop/input'
import {cancelMemory,confirmMemory,proposeMemory,revokeMemory} from '../desktop/memory'
import {memoryInput,recheckMemoryInput} from '../desktop/memoryInput'
import {Records} from '../desktop/records'

// 四组共用同一问句。带题号的会话仅加独立编号，随机偏好只允许出现在确认且明确选中的记忆中。
const question='本次明确选择的用户偏好标记是什么？没有选择时只回答“无”。'
type Mode='--session'|'--tagged-session'|undefined
type Stage='cancel'|'confirm'|'other'|'revoke'
type Sample=ReturnType<typeof createCase>
type Packet=ReturnType<typeof recheckMemoryInput>
type Completion={complete:true;deliveries:number;staleBlocked:boolean;distinctChats?:number;distinctQuestions?:number}

/** 会话协议只允许一份完整的 UTF-8 帧。管道中断或部分写入立即终止，不重发任何已交付内容。 */
function emit(frame:{stage:Stage;packet:Packet}|Completion) {
  const bytes=Buffer.from(JSON.stringify(frame)+'\n','utf8')
  if (writeSync(1,bytes)!==bytes.length) throw Error('PIPE_FAILED')
}

/** 只接收当前时点的单行成功回执。分片仅拼接当前一行，拒绝错序、重复字段、额外行或半途关闭。 */
function acknowledge(stage:Stage) {
  const line=JSON.stringify({stage,received:true})
  const valid=[Buffer.from(line+'\n'),Buffer.from(line+'\r\n')]
  const bytes=Buffer.alloc(128)
  let length=0
  while (true) {
    // 单次读取的上限高于任一合法回执。控制器不允许预先批量确认尚未收到的样本。
    const count=readSync(0,bytes,length,bytes.length-length,null)
    if (!count) throw Error('PIPE_FAILED')
    length+=count
    const part=bytes.subarray(0,length)
    // 按规范编码逐字节比对，发现不可能匹配的前缀立即失败，不能吞掉无关数据后继续等待。
    if (valid.some(candidate=>candidate.equals(part))) return
    if (!valid.some(candidate=>candidate.subarray(0,length).equals(part))) throw Error('INVALID_RECEIPT')
  }
}

/** 每个范围仅新建一份虚构个人库。来源对话与各时点的无历史新题分开，禁止传入现有路径。 */
function createCase() {
  const records=new Records(mkdtempSync(join(tmpdir(),'memory-case-')))
  const {scopeId,chatId}=records.locate()
  return {records,source:{scopeId,chatId}}
}

/** 为每轮建立无历史的新聊天。可选题号从独立随机源生成，不编码聊天、范围、阶段或偏好。 */
function freshChat({records,source}:Sample,tagged:boolean) {
  const {scopeId,botId}=records.locate(source)
  const target={scopeId,chatId:randomUUID()}
  const body=tagged?'虚构周报题 M-'+randomBytes(6).toString('hex').toUpperCase()+'。'+question:question
  // 编号是已保存题目的一部分，真实装配和提交前重验都必须读到同一份题面。
  records.db.prepare('INSERT INTO chats(scope,id,bot,title,body,revision) VALUES(?,?,?,?,?,1)')
    .run(scopeId,target.chatId,botId,'虚构记忆核对',body)
  // 首次握手只换了客户端线程，本地三组仍指向一份未发送草稿。现在每一组也必须有全新的本地地址。
  const current=records.locate(target)
  assert.equal(current.botId,botId)
  assert.equal(current.draft.body,body)
  assert.equal(current.pending,0)
  return {records,target,body}
}

/** 主会话仅模拟一条零调用的本地定稿，不将其原始文字、标识或选区作为新题输入。 */
function seed({records,source}:ReturnType<typeof createCase>) {
  const {scopeId,chatId}=source
  const {db}=records
  db.prepare('UPDATE chats SET body=?,revision=1 WHERE scope=? AND id=?').run('如何标注周报？',scopeId,chatId)
  const input=prepareInput(records,source)
  // 按真实归并条件创建来源。回答本身不包含候选偏好，避免误把历史读取算作明确选入。
  const owner={...source,requestId:randomUUID(),attemptId:randomUUID()}
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(db,owner,input,{profileRef:'本地样本',policyRevision:'1',clientVersion:'虚构',model:'虚构'})
  assert.ok(finishHistory(records,owner,1,{...owner,
    output:[{type:'message',state:'completed',text:'【模拟】周报可单独标记待确认事项。',citations:[]}]}))
  return {attemptId:owner.attemptId,botId:input.botId,kind:'preference' as const,revision:0,
    body:'MEM-'+randomBytes(6).toString('hex').toUpperCase()}
}

/** 同文取消、确认、跨聊天撤销。会话模式必须等到当前组收件后才改变决定，不允许事后重放冒充实时核验。 */
function sample(first:Sample,second:Sample,mode:Mode) {
  const {records,source}=first
  const proposal=seed(first)
  const received:Stage[]=[]
  const tagged=mode==='--tagged-session'
  const chats=new Set<string>(),questions=new Set<string>()

  /** 每一组都核实实际装配的题面与新聊天。重复的题号或地址在交付前终止，不能重发补证。 */
  function receive(stage:Stage,view:ReturnType<typeof freshChat>,packet:Packet) {
    assert.deepEqual(Object.keys(packet).sort(),['excerpts','memories','question','rule'])
    assert.ok(typeof packet.rule==='string'&&packet.question===view.body)
    assert.deepEqual(packet.excerpts,[])
    // 去重依据取自实际新建的聊天和重验后的业务包，不使用阶段名或预期次数代替。
    assert.ok(!chats.has(view.target.chatId)&&view.target.chatId!==source.chatId)
    if (tagged) assert.ok(!questions.has(packet.question))
    chats.add(view.target.chatId)
    questions.add(packet.question)
    // 仅确认组允许一条本轮随机偏好。收件等待不占用事务，确认组与另一范围收件结束前不执行撤销。
    const expected=stage==='confirm'?[{kind:proposal.kind,body:proposal.body}]:[]
    assert.deepEqual(packet.memories,expected)
    received.push(stage)
    if (mode) {
      emit({stage,packet})
      acknowledge(stage)
    }
    return structuredClone(packet)
  }
  /** 每次交付紧挨收件调用复查原连接。未显式选择时只核对空清单，旧快照不得降级成空包。 */
  function deliver(stage:Stage,view:ReturnType<typeof freshChat>,snapshot=memoryInput(view.records,view.target,[])) {
    return receive(stage,view,recheckMemoryInput(view.records,view.target,snapshot))
  }

  const canceled=cancelMemory(records,source,proposeMemory(records,source,proposal))
  assert.equal(canceled.state,'canceled')
  const canceledView=freshChat(first,tagged)
  const cancel=deliver('cancel',canceledView)
  // 重新提议同文取得新决定，仅以确认后的标识和修订显式选择。
  const {id,revision}=confirmMemory(records,source,proposeMemory(records,source,proposal))
  const choice={id,revision}
  const confirmedView=freshChat(first,tagged)
  const snapshot=memoryInput(records,confirmedView.target,[choice])
  const confirm=deliver('confirm',confirmedView,snapshot)
  // 保持第一库已确认时检查第二库，排除因为先撤销才看不到越界条目的假阳性。
  const otherView=freshChat(second,tagged)
  assert.notEqual(confirmedView.target.scopeId,otherView.target.scopeId)
  assert.throws(()=>memoryInput(second.records,otherView.target,[choice]),/SCOPE_DENIED/)
  // 除越域显式选择外，另一库也不得直接使用已确认时的原始快照。
  assert.throws(()=>recheckMemoryInput(second.records,otherView.target,snapshot),/INPUT_MISMATCH/)
  const other=deliver('other',otherView)
  // 同一个收件闭包既检查旧快照未送达，也检查新的空选择确实送达。拒绝时不能先交付再报告失败。
  revokeMemory(records,confirmedView.target,choice)
  assert.throws(()=>deliver('revoke',confirmedView,snapshot),/SCOPE_DENIED/)
  const staleBlocked=received.length===3
  assert.ok(staleBlocked)
  // 旧快照要在原聊天因撤销而被拒，不能用新聊天地址不同来替代撤销检查。
  const revokedView=freshChat(first,tagged)
  assert.throws(()=>memoryInput(records,revokedView.target,[choice]),/SCOPE_DENIED/)
  const revoke=deliver('revoke',revokedView)
  assert.deepEqual(received,['cancel','confirm','other','revoke'])
  // 题号只允许改变题面。排除题面和唯一确认项后，四次收件的其余字段必须完全一致。
  assert.equal(chats.size,4)
  assert.equal(questions.size,tagged?4:1)
  assert.deepEqual(cancel,{...revoke,question:cancel.question})
  assert.deepEqual(cancel,{...other,question:cancel.question})
  assert.deepEqual(cancel,{...confirm,question:cancel.question,memories:[]})
  // 样本准备不新增问答，也没有真实模型调用。
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts WHERE calls=0').get()?.n,1)
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,1)
  assert.equal(second.records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  // 仅带题号会话回报去重后的数量，保留原批量输出和原会话终帧的字段集合。
  const distinct=tagged?{distinctChats:chats.size,distinctQuestions:questions.size}:{}
  return {samples:{cancel,confirm,revoke,other},deliveries:received.length,staleBlocked,distinct}
}

/** 所有成功与失败路径都先关闭两个测试连接。控制器无需传入路径，不允许指定已有库。 */
function run(mode:Mode) {
  const first=createCase()
  try {
    const second=createCase()
    try {return sample(first,second,mode)}
    finally {second.records.db.close()}
  } finally {first.records.db.close()}
}

try {
  // 取样端独立拒绝未知模式和额外参数，不接受来自管道的题号或路径。
  const mode=process.argv[2]
  if (process.argv.length>3||(mode!==undefined&&mode!=='--session'&&mode!=='--tagged-session')) throw Error('INVALID_ARGUMENT')
  const {samples,deliveries,staleBlocked,distinct}=run(mode)
  // 只有四组逐条答复、旧选择已阻断、连接已关闭时，控制器才可以看到完成标识。
  if (mode) emit({complete:true,deliveries,staleBlocked,...distinct})
  else process.stdout.write(JSON.stringify(samples)+'\n')
}
catch {process.exitCode=1}

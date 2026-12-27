import {randomUUID} from 'node:crypto'
import {finalizedAnswer} from './history'
import {personalProposal,type PersonalProposal as Proposal} from './memoryRules'
import type {Address,Records} from './records'
import type {Action} from '../shared/local'

type Decision={id:string;revision:number}
export type MemoryItem=Proposal & Address & {
  id:string; source:string; state:'proposed'|'confirmed'|'canceled'; decidedAt:number|null
}

// 提议不自动生效。重复确认另一来源的完全相同内容时，仅保留指向已生效条目的决定。
export const memorySchema=`
  CREATE TABLE personal_memory(
    id TEXT PRIMARY KEY, attemptId TEXT NOT NULL REFERENCES chat_history(attemptId),
    revision INTEGER NOT NULL CHECK(revision>0), kind TEXT NOT NULL CHECK(kind IN ('preference','experience')),
    body TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('proposed','confirmed','canceled','merged','revoked')),
    decidedAt INTEGER, revokedAt INTEGER, duplicateOf TEXT REFERENCES personal_memory(id),
    UNIQUE(attemptId,revision)
  );
  CREATE INDEX confirmed_memory ON personal_memory(kind) WHERE state='confirmed';
  CREATE VIEW memory_origins AS
    SELECT h.scope scopeId,h.chat chatId,h.bot botId,h.attemptId,h.permission,
      substr(h.text,1,80)||CASE WHEN length(h.text)>80 THEN '…' ELSE '' END source
    FROM visible_history h JOIN attempts a ON a.id=h.attemptId
    WHERE ${finalizedAnswer};
  -- 从同一范围的所有历史开始查找会遍历无关回答。先过滤记忆，再按唯一尝试编号核实来源。
  CREATE VIEW visible_memory AS
    SELECT o.*,m.id,m.revision,m.kind,m.body,m.state,m.decidedAt,m.duplicateOf
    FROM personal_memory m CROSS JOIN memory_origins o ON m.attemptId=o.attemptId;
`

const fields='id,attemptId,revision,scopeId,chatId,botId,kind,body,state,source,decidedAt'

/** 单独调用时开启短事务。窗口卡片由受理层统一提交，业务写入不能抢先提交或脱离请求号回滚。 */
function change<T>(records:Records,address:Address,apply:(owner:ReturnType<Records['locate']>)=>T) {
  if (!address?.scopeId || !address.chatId) throw Error('SCOPE_DENIED')
  const {db}=records
  if (db.isTransaction) return apply(records.locate(address))
  db.exec('BEGIN IMMEDIATE')
  try {
    // 实际归属来自当前有效任职，不能从页面传入的对象推断。
    const result=apply(records.locate(address))
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

type MemoryAction=Extract<Action,{op:'memory.propose'|'memory.confirm'|'memory.cancel'|'memory.revoke'}>

/** 按原来源和唯一修订查询。已合并或撤销属于提议过期，不能误报整个工作区失权并清掉用户正在编辑的内容。 */
function replayProposal(records:Records,owner:ReturnType<Records['locate']>,input:Proposal,revision:number) {
  const {db}=records
  const row=db.prepare(`SELECT m.id,m.state FROM memory_origins o LEFT JOIN personal_memory m
    ON m.attemptId=o.attemptId AND m.revision=? WHERE o.attemptId=? AND o.scopeId=? AND o.chatId=?
    AND o.botId=? AND o.permission=?`).get(revision,input.attemptId,owner.scopeId,owner.chatId,owner.botId,owner.permission)
  // 源回答不可见与修订不再有效分开处理。只有当前未决定的同文候选可带回正文。
  if (!row||owner.botId!==input.botId) throw Error('SCOPE_DENIED')
  if (row.state!=='proposed') throw Error('REVISION_CONFLICT')
  const item=read(records,owner,String(row.id))
  if (item.kind!==input.kind||item.body!==input.body) throw Error('REVISION_CONFLICT')
  return item
}

/** 只回查本次受理的来源、修订与用户决定。提议另存、撤销后同文重提都不能让原回执指向新条目。 */
export function replayMemory(records:Records,action:MemoryAction,revision:number):MemoryItem|undefined {
  if (!records.db.isTransaction) throw Error('INVALID_REQUEST')
  const owner=records.locate(action)
  const {db}=records
  if (action.op==='memory.propose') return replayProposal(records,owner,action.input,revision)
  // 撤销允许从同范围其他聊天操作，确认与取消仍需核实原来源聊天，不能凭编号泄露旧内容。
  const {id}=action.input
  const origin=db.prepare(`SELECT chatId,state,revision,duplicateOf FROM visible_memory
    WHERE id=? AND scopeId=? AND botId=? AND permission=?`).get(id,owner.scopeId,owner.botId,owner.permission)
  if (!origin || (action.op!=='memory.revoke'&&origin.chatId!==owner.chatId)) throw Error('SCOPE_DENIED')
  if (origin.revision!==action.input.revision) throw Error('REVISION_CONFLICT')
  // 取消和撤销仅核实决定，不把曾经确认的正文交回页面。
  if (action.op!=='memory.confirm') {
    if (origin.state!==(action.op==='memory.cancel'?'canceled':'revoked')) throw Error('REVISION_CONFLICT')
    return
  }
  // 同文合并只认最初决定指向的条目。它一旦撤销，后续确认同文也不允许替代。
  if (origin.state!=='confirmed'&&origin.state!=='merged') throw Error('REVISION_CONFLICT')
  const target=origin.state==='merged'?String(origin.duplicateOf):id
  if (db.prepare('SELECT state FROM personal_memory WHERE id=?').get(target)?.state!=='confirmed')
    throw Error('REVISION_CONFLICT')
  // 目标也必须位于原来的可见范围，并且仍为受理时那一版。
  const item=read(records,owner,target)
  if (item.revision!==revision) throw Error('REVISION_CONFLICT')
  return item
}

/** 仅允许查回本范围、同 Bot 的有效记忆，来源摘要来自已完成回答，不信任调用方提供的正文。 */
function read(records:Records,owner:ReturnType<Records['locate']>,id:string):MemoryItem {
  const row=records.db.prepare(`SELECT ${fields} FROM visible_memory
    WHERE id=? AND scopeId=? AND botId=? AND permission=? AND state IN ('proposed','confirmed','canceled')`)
    .get(id,owner.scopeId,owner.botId,owner.permission)
  if (!row) throw Error('SCOPE_DENIED')
  return {...row} as MemoryItem
}

/** 首次传零，修改时传该来源返回的修订。每份回答独立递增，避免取消后旧卡再次作用于新候选。 */
export function proposeMemory(records:Records,address:Address,input:Proposal):MemoryItem {
  // 只取类别会漏掉伪装成偏好的任务要求。先拒绝额外归属字段，再按原对话核验来源。
  const {attemptId,botId,kind,revision,body}=personalProposal(input)
  return change(records,address,owner=>{
    const {db}=records
    // 明确指定原对话，不能使用另一聊天或过期任职下的回答提议。
    if (botId!==owner.botId || !db.prepare(`SELECT 1 FROM memory_origins
      WHERE scopeId=? AND chatId=? AND botId=? AND permission=? AND attemptId=?`)
      .get(owner.scopeId,owner.chatId,botId,owner.permission,attemptId)) throw Error('SCOPE_DENIED')
    // 仅同一来源、类别与完整内容相同的未决候选可复用，不按相似措辞合并冲突规则。
    const same=db.prepare(`SELECT id,revision FROM personal_memory
      WHERE attemptId=? AND kind=? AND body=? AND state='proposed'`).get(attemptId,kind,body)
    if (same && (!revision || same.revision===revision)) return read(records,owner,String(same.id))
    if (same) throw Error('REVISION_CONFLICT')
    const next=db.prepare('SELECT coalesce(max(revision),0)+1 n FROM personal_memory WHERE attemptId=?')
      .get(attemptId)!.n
    // 修改只能命中该来源仍未决定的一版，已确认与已取消的正文不可覆写。
    if (revision) {
      const edited=db.prepare(`UPDATE personal_memory SET body=?,kind=?,revision=?
        WHERE attemptId=? AND revision=? AND state='proposed' RETURNING id`).get(body,kind,next,attemptId,revision)
      if (!edited) throw Error('REVISION_CONFLICT')
      return read(records,owner,String(edited.id))
    }
    // 新建只写提议，关闭窗口不会赋予检索权限。
    const id=randomUUID()
    db.prepare(`INSERT INTO personal_memory(id,attemptId,revision,kind,body,state)
      VALUES(?,?,?,?,?,'proposed')`).run(id,attemptId,next,kind,body)
    return read(records,owner,id)
  })
}

/** 只处理原对话、原修订的人工决定。重复同一决定返回原结果，反向决定不得覆盖已完成的操作。 */
function decide(records:Records,address:Address,decision:Decision,action:'confirmed'|'canceled') {
  return change(records,address,owner=>{
    const {db}=records
    const {id,revision}=decision
    const row=db.prepare(`SELECT revision,state,kind,body,duplicateOf FROM visible_memory
      WHERE id=? AND scopeId=? AND chatId=? AND botId=? AND permission=?`)
      .get(id,owner.scopeId,owner.chatId,owner.botId,owner.permission)
    // 回查同样需要当前有效来源，失效时错误不返回原文。
    if (!row) throw Error('SCOPE_DENIED')
    if (row.revision!==revision) throw Error('REVISION_CONFLICT')
    if (row.state===action) return read(records,owner,id)
    if (row.state==='merged' && action==='confirmed') {
      // 同文合并的原条目可能已撤销，旧回执不能重新激活或改绑新确认的同文记忆。
      const duplicate=db.prepare("SELECT state FROM personal_memory WHERE id=?").get(row.duplicateOf)
      if (duplicate?.state!=='confirmed') throw Error('REVISION_CONFLICT')
      return read(records,owner,String(row.duplicateOf))
    }
    if (row.state!=='proposed') throw Error('REVISION_CONFLICT')
    // 完全相同的跨回答确认复用原条目，保留本次决定的来源和时间。不同类别或文字绝不覆盖。
    const same=action==='confirmed' && db.prepare(`SELECT id FROM visible_memory WHERE scopeId=? AND botId=?
      AND permission=? AND kind=? AND body=? AND state='confirmed'`)
      .get(owner.scopeId,owner.botId,owner.permission,row.kind,row.body)
    const duplicate=same?String(same.id):null
    db.prepare('UPDATE personal_memory SET state=?,decidedAt=?,duplicateOf=? WHERE id=?')
      .run(duplicate?'merged':action,Date.now(),duplicate,id)
    return read(records,owner,duplicate??id)
  })
}

/** 仅显式确认使指定版本进入本范围的可用列表，不隐含向任何客户端发送的授权。 */
export function confirmMemory(records:Records,address:Address,decision:Decision):MemoryItem {
  return decide(records,address,decision,'confirmed')
}

/** 取消只终止指定提议，不能撤销另一条内容相同的已确认记忆。 */
export function cancelMemory(records:Records,address:Address,decision:Decision):MemoryItem {
  return decide(records,address,decision,'canceled')
}

/** 按有效个人范围和 Bot 列出已确认项。允许从同范围其他聊天核对来源，原任职失效则自动不可见。 */
export function listMemories(records:Records,address:Address,botId:string):MemoryItem[] {
  if (!address?.scopeId || !address.chatId) throw Error('SCOPE_DENIED')
  const owner=records.locate(address)
  if (owner.botId!==botId) throw Error('SCOPE_DENIED')
  const rows=records.db.prepare(`SELECT ${fields} FROM visible_memory WHERE scopeId=? AND botId=?
    AND permission=? AND state='confirmed' ORDER BY decidedAt DESC,id`).all(owner.scopeId,botId,owner.permission)
  return rows.map(row=>({...row} as MemoryItem))
}

/** 从个人范围内任一同 Bot 对话撤销一条确认。保留原决定时间，不按正文删除，也不尝试追回外部数据。 */
export function revokeMemory(records:Records,address:Address,decision:Decision) {
  return change(records,address,owner=>{
    const {id,revision}=decision
    const row=records.db.prepare(`SELECT state,revision FROM visible_memory
      WHERE scopeId=? AND botId=? AND permission=? AND id=?`)
      .get(owner.scopeId,owner.botId,owner.permission,id)
    // 未决、已合并或修订变化的条目不能替代用户刚才查看的确认版本。
    if (!row) throw Error('SCOPE_DENIED')
    if (revision!==row.revision) throw Error('REVISION_CONFLICT')
    if (row.state==='revoked') return
    if (row.state!=='confirmed') throw Error('REVISION_CONFLICT')
    // 同一决定重复抵达不覆盖首次撤销时间，重开必须重新从有效记录读取。
    records.db.prepare("UPDATE personal_memory SET state='revoked',revokedAt=? WHERE id=?").run(Date.now(),id)
  })
}

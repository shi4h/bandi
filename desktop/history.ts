import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {mergeEvent,observeAttempt,type AttemptEvent,type AttemptView} from './events'
import type {PreparedInput} from './input'
import {readAnswer} from './readonly'
import type {Address,Records} from './records'

// 仅留本次配置的引用与版本。账号、原生线程和启动参数都不属于聊天历史。
export type Configuration={profileRef:string;policyRevision:string;clientVersion:string;model:string}
type Owner=Pick<AttemptView,'scopeId'|'chatId'|'attemptId'|'requestId'>
type Citation=ReturnType<typeof readAnswer>['sources'][number]
type Selection=Omit<Citation,'location'>&{parts:{location:string}[]}
export type HistoryItem={
  cursor:number; requestId:string; attemptId:string; question:string; text:string
  state:AttemptView['state']; seq:number; reason?:string
  engine:PreparedInput['engine']; requestedModel?:string; sources:Citation[]; projectFiles?:string[]
}

// 旧的来源入口只看完成标志，遇到序号缺口时可能把半条回答用作草案。所有引用入口都须同时确认正文与事件连续性。
// h、a 固定为服务端历史与尝试表别名，不接受窗口拼入列名或筛选条件。
export const finalizedAnswer="a.state='completed' AND h.seq>0 AND h.requiredSeq IS NULL AND length(trim(h.text))>0"

// 只在首次建库时创建。复合外键阻止同名聊天或另一范围的尝试被重复挂接。
export const historySchema=`
  CREATE UNIQUE INDEX attempt_owner ON attempts(id,scope,chat);
  CREATE TABLE chat_history(
    cursor INTEGER PRIMARY KEY, requestId TEXT NOT NULL UNIQUE, attemptId TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL, chat TEXT NOT NULL, bot TEXT NOT NULL, permission INTEGER NOT NULL,
    skill TEXT NOT NULL, skillRevision INTEGER NOT NULL, revision INTEGER NOT NULL,
    sessionId TEXT NOT NULL UNIQUE, turnId TEXT NOT NULL UNIQUE,
    profileRef TEXT NOT NULL, policyRevision TEXT NOT NULL, clientVersion TEXT NOT NULL, model TEXT NOT NULL,
    engine TEXT NOT NULL, question TEXT NOT NULL, selection TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '', sources TEXT NOT NULL DEFAULT '[]', reason TEXT,
    seq INTEGER NOT NULL DEFAULT 0, requiredSeq INTEGER,
    FOREIGN KEY(attemptId,scope,chat) REFERENCES attempts(id,scope,chat));
  CREATE INDEX history_page ON chat_history(scope,chat,cursor);
  CREATE VIEW visible_history AS SELECT h.* FROM chat_history h
    JOIN chats c ON c.scope=h.scope AND c.id=h.chat AND c.bot=h.bot
    JOIN posts p ON p.scope=h.scope AND p.bot=h.bot AND p.active=1 AND p.permission=h.permission
    JOIN bots b ON b.id=h.bot AND b.enabled=1;
  CREATE TABLE chat_events(
    attemptId TEXT REFERENCES chat_history(attemptId), seq INTEGER CHECK(seq>0),
    kind TEXT NOT NULL, state TEXT NOT NULL, textLength INTEGER NOT NULL,
    PRIMARY KEY(attemptId,seq)) WITHOUT ROWID;
`

// 受理方仅在本次调用持有原输入，弱键不会延长资料正文或数据库连接的生命周期。
type Ticket={sessionId:string;digest:string}
const tickets=new WeakMap<DatabaseSync,WeakMap<PreparedInput,Ticket>>()

/** 只在内存核对受理到调用之间的原输入，包括选区正文，摘要和资料都不额外落库。 */
function fingerprint(input:PreparedInput) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

/** 受理时冻结问题、配置引用和片段位置。未验证原生续接，每次使用新的本地会话与回合标识。 */
export function beginHistory(db:DatabaseSync,owner:Owner,input:PreparedInput,config:Configuration):void {
  const {requestId,scopeId,chatId,attemptId}=observeAttempt(owner)
  const sessionId=randomUUID()
  if (input.scopeId!==scopeId || input.chatId!==chatId) throw Error('SCOPE_DENIED')
  const selection=input.sources.map(({id,name,version,parts})=>({
    id,name,version,parts:parts.map(({location})=>({location}))
  }))
  // 只绑定本聊天已登记的运行记录，重复受理交由上层查询原回执。
  const result=db.prepare(`INSERT INTO chat_history(requestId,attemptId,scope,chat,bot,permission,
    skill,skillRevision,revision,engine,question,selection,sessionId,turnId,profileRef,policyRevision,clientVersion,model)
    SELECT ?,id,scope,chat,?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM attempts
    WHERE id=? AND scope=? AND chat=? AND state='running'`)
    .run(requestId,input.botId,input.permission,input.skill,input.skillRevision,input.revision,
      input.engine,input.question,JSON.stringify(selection),sessionId,randomUUID(),
      config.profileRef,config.policyRevision,config.clientVersion,config.model,attemptId,scopeId,chatId)
  if (!result.changes) throw Error('SCOPE_DENIED')
  // 回滚后即使用原编号重新登记也会换会话标识，旧凭据无法领取新记录。
  const pending=tickets.get(db)??new WeakMap<PreparedInput,Ticket>()
  pending.set(input,{sessionId,digest:fingerprint(input)})
  tickets.set(db,pending)
}

/** 仅原连接在受理提交后领取一次。expiresAt 为本批证据截止毫秒，过期只记未启动，不能消耗调用计数。 */
export function claimHistory(records:Records,owner:Owner,input:PreparedInput,expiresAt?:number):boolean {
  const {db}=records
  if (db.isTransaction) throw Error('OUTCOME_UNKNOWN')
  const {scopeId,chatId,requestId,attemptId}=owner
  if (scopeId!==input.scopeId || chatId!==input.chatId) throw Error('SCOPE_DENIED')
  // 摘要核对放在事务外，避免按选区大小延长持锁时间；重启无凭据也不能判定为过期失败。
  const pending=tickets.get(db)
  const ticket=pending?.get(input)
  if (ticket && ticket.digest!==fingerprint(input)) throw Error('INPUT_MISMATCH')
  let expired=false
  const claimed=change(records,owner,prior=>{
    if (prior.seq || prior.state!=='running' || !ticket) return false
    // 同一短事务复验归属、会话和调用计数。重复请求不能把正在运行的尝试改判为未启动。
    const fresh=db.prepare(`SELECT 1 FROM attempts a JOIN chat_history h ON h.attemptId=a.id
      WHERE a.id=? AND h.sessionId=? AND a.calls=0`).get(attemptId,ticket.sessionId)
    if (!fresh) return false
    // 受理提交和摘要计算期间可能恰好过期。此时尚未领取，失败事件与零次调用必须一致。
    if (expiresAt!==undefined && (!Number.isSafeInteger(expiresAt) || expiresAt<=Date.now())) {
      expired=save(db,prior,{scopeId,chatId,requestId,attemptId,seq:1,kind:'finished',
        state:'failed',reason:'问答验证已过期，未启动模型'},[])
      return false
    }
    // 完成事务后才能启动，不在数据库事务中等待适配器。
    return !!db.prepare("UPDATE attempts SET calls=1 WHERE id=? AND state='running' AND calls=0").run(attemptId).changes
  })
  if (claimed || expired) pending?.delete(input)
  return claimed
}

type Stored=AttemptView & {selection:string}

/** 加载原请求的连续快照并重验任职。跨域、已撤权和未登记尝试均不能写入正文。 */
function load(records:Records,owner:Owner):Stored {
  const current=records.locate(owner)
  const row=records.db.prepare(`SELECT h.seq,h.requiredSeq,h.text,h.selection,a.state
    FROM visible_history h JOIN attempts a ON a.id=h.attemptId
    WHERE h.scope=? AND h.chat=? AND h.requestId=? AND h.attemptId=?
    AND h.bot=? AND h.permission=? AND h.skill=? AND h.skillRevision=?`)
    .get(owner.scopeId,owner.chatId,owner.requestId,owner.attemptId,
      current.botId,current.permission,current.skill,current.skillRevision)
  if (!row) throw Error('SCOPE_DENIED')
  // 仅保留已核实的归属字段，避免把入参事件内同名状态误当持久化结果。
  return {...observeAttempt(owner),seq:Number(row.seq),text:String(row.text),selection:String(row.selection),
    state:row.state as AttemptView['state'],requiredSeq:row.requiredSeq===null?undefined:Number(row.requiredSeq)}
}

/** 原子保存事件边界、正文和尝试状态。缺口只记录待核实上界，不把缺失序号计作已接收。 */
function save(db:DatabaseSync,prior:Stored,event:AttemptEvent,sources:Citation[]) {
  const next=mergeEvent(prior,event)
  if (next===prior) return false
  const {seq,text,state,reason,requiredSeq,attemptId}=next
  const accepted=seq>prior.seq
  // 正文只存一份。每条已归并事件记录累计字符位置，重载时按快照游标继续。
  if (accepted) db.prepare('INSERT INTO chat_events VALUES(?,?,?,?,?)')
    .run(attemptId,seq,event.kind,state,text.length)
  db.prepare('UPDATE chat_history SET seq=?,text=?,requiredSeq=?,reason=?,sources=? WHERE attemptId=?')
    .run(seq,text,requiredSeq??null,reason??null,JSON.stringify(state==='completed'?sources:[]),attemptId)
  // 待核实继续占用原尝试，不增加真实调用次数。
  db.prepare('UPDATE attempts SET state=? WHERE id=?').run(state,attemptId)
  return accepted
}

/** 仅在本地核对并写入，不持锁等待客户端。终态之后的回报不再产生任何事件。 */
function change(records:Records,owner:Owner,apply:(prior:Stored)=>boolean) {
  const db=records.db
  db.exec('BEGIN')
  try {
    const prior=load(records,owner)
    const result=(prior.state==='running'||prior.state==='unknown') && apply(prior)
    db.exec('COMMIT')
    return result
  } catch (error) {
    // 即使最后一次状态写入失败，也不能留下孤立事件或重复的片段。
    db.exec('ROLLBACK')
    throw error
  }
}

/** 归并已确认归属的服务事件。完成只能由已核实的最终答复产生，普通快照不可绕过来源检查。 */
export function recordEvent(records:Records,event:AttemptEvent):boolean {
  if ((event.kind==='finished'||event.kind==='snapshot') && event.state==='completed') return false
  return change(records,event,prior=>save(records.db,prior,event,[]))
}

/** 核对规范化回执与原资料编号。只有连续正文一致且通过引用检查，才能写入最终状态。 */
export function finishHistory(records:Records,owner:Owner,seq:number,raw:unknown):boolean {
  return change(records,owner,prior=>{
    if (!Number.isSafeInteger(seq)||seq<=prior.seq) return false
    const input={scopeId:owner.scopeId,chatId:owner.chatId,sources:JSON.parse(prior.selection) as Selection[]}
    const answer=readAnswer({requestId:owner.requestId,attemptId:owner.attemptId,input},raw)
    // 完整回执可补齐已发现的缺口，但不能让片段前缀冲突的回答覆盖原文。
    const {requestId,scopeId,chatId,attemptId}=owner
    return save(records.db,prior,{requestId,scopeId,chatId,attemptId,seq,
      kind:'snapshot',state:'completed',text:answer.text},answer.sources)
  })
}

/** 调用方通过 locate 核验范围，视图另验原任职版本，避免换任后旧记录混入。每次向前取 20 条并按时间正序展示，不凭旧 running 推断仍在运行。 */
export function historyPage(db:DatabaseSync,address:Address,before?:number,active?:{has(id:string):boolean}):{items:HistoryItem[];before?:number} {
  if (!address.scopeId||!address.chatId) throw Error('SCOPE_DENIED')
  if (before!==undefined && (!Number.isSafeInteger(before)||before<=0)) throw Error('INVALID_REQUEST')
  const rows=db.prepare(`SELECT h.cursor,h.requestId,h.attemptId,h.question,h.text,h.reason,h.seq,h.engine,
    CASE WHEN h.policyRevision='mac-cli-1' AND h.profileRef='cli-'||h.engine AND h.model<>'客户端默认'
      THEN h.model END requestedModel,
    CASE WHEN ${finalizedAnswer} THEN h.sources ELSE '[]' END sources,
    CASE WHEN a.state='completed' AND NOT (${finalizedAnswer}) THEN 'unknown' ELSE a.state END state
    FROM visible_history h JOIN attempts a ON h.attemptId=a.id
    WHERE h.scope=? AND h.chat=? AND h.cursor<? ORDER BY h.cursor DESC LIMIT 21`)
    .all(address.scopeId,address.chatId,before??Number.MAX_SAFE_INTEGER)
  // 额外一行仅用于确定是否还有旧页，明确投影避免将内部输入快照交给页面。
  const items=rows.slice(0,20).reverse().map(row=>({
    cursor:Number(row.cursor),requestId:String(row.requestId),attemptId:String(row.attemptId),
    question:String(row.question),text:String(row.text),seq:Number(row.seq),
    ...(row.requestedModel?{requestedModel:String(row.requestedModel)}:{}),
    engine:row.engine as HistoryItem['engine'],sources:JSON.parse(String(row.sources)) as Citation[],
    reason:row.reason===null?undefined:String(row.reason),
    // 只有持有本次投递的服务能证明仍在处理，重启和其他连接一律待核实。
    state:(row.state==='running'&&!active?.has(String(row.attemptId))?'unknown':row.state) as HistoryItem['state']
  }))
  return rows.length>20?{items,before:items[0].cursor}:{items}
}

/** 按当前有权查看的聊天回查已完成答复的第 index 条引用（从 0 开始），不授予任何路径权限。 */
export function historySource(db:DatabaseSync,address:Address,attemptId:string,index:number):Citation {
  if (!address.scopeId||!address.chatId||!attemptId||!Number.isSafeInteger(index)||index<0)
    throw Error('SCOPE_DENIED')
  const row=db.prepare(`SELECT h.sources FROM visible_history h JOIN attempts a ON a.id=h.attemptId
    WHERE h.scope=? AND h.chat=? AND h.attemptId=? AND ${finalizedAnswer}`)
    .get(address.scopeId,address.chatId,attemptId)
  // 只认当时经确认的引用顺序，不能从输入资料列表或当前草稿补推。
  const source=row && (JSON.parse(String(row.sources)) as Citation[])[index]
  if (!source) throw Error('SCOPE_DENIED')
  return source
}

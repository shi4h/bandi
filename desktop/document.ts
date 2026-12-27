import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {localDecision,taskRecord} from './dispatch'
import type {Address,Records} from './records'
import {confirmedInput,type TaskDraft} from './task'
import {verifyOriginals} from './taskSources'

type Paragraph={text:string;source:number|null;manual?:true}
type Binding={hash:string;lines:number}
type Revision={parentVersion:number;body:string;attemptId?:string}
type Plan=ReturnType<typeof taskRecord>
export type DocumentVersion={
  deliveryId:string;taskId:string;attemptId:string;version:number;parentVersion:number|null
  author:string;digest:string;body:string;paragraphs:Paragraph[];sources:TaskDraft['sources']
}

// 领取时只冻结逐段摘要。成果按任务和版本唯一，出处按原选区编号独立保存，原件撤回不删除已交付版本。
export const documentSchema=`
  CREATE TABLE document_inputs(
    attemptId TEXT PRIMARY KEY REFERENCES task_runs(id), digests TEXT NOT NULL);
  CREATE TABLE documents(
    deliveryId TEXT NOT NULL, taskId TEXT NOT NULL REFERENCES local_tasks(id),
    attemptId TEXT NOT NULL REFERENCES document_inputs(attemptId),
    version INTEGER NOT NULL CHECK(version>0), parentVersion INTEGER,
    author TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL CHECK(length(trim(body))>0),
    PRIMARY KEY(deliveryId,version), UNIQUE(taskId,version),
    CHECK((version=1 AND parentVersion IS NULL) OR (version>1 AND parentVersion IS NOT NULL AND parentVersion=version-1)),
    FOREIGN KEY(deliveryId,parentVersion) REFERENCES documents(deliveryId,version));
  -- 人工版沿用前一版的证据，不产生模型尝试。每个实际执行尝试只能生成一版机器人交付。
  CREATE UNIQUE INDEX document_attempt ON documents(attemptId) WHERE author<>'user';
  CREATE TABLE document_sources(
    deliveryId TEXT NOT NULL, version INTEGER NOT NULL, number INTEGER NOT NULL CHECK(number>0),
    sourceId TEXT NOT NULL, name TEXT NOT NULL, sourceVersion TEXT NOT NULL, location TEXT NOT NULL,
    PRIMARY KEY(deliveryId,version,number), FOREIGN KEY(deliveryId,version) REFERENCES documents(deliveryId,version));
  CREATE TRIGGER immutable_document BEFORE UPDATE ON documents BEGIN
    SELECT RAISE(ABORT,'REVISION_CONFLICT');
  END;
  CREATE TRIGGER immutable_source BEFORE UPDATE ON document_sources BEGIN
    SELECT RAISE(ABORT,'REVISION_CONFLICT');
  END;
  CREATE TRIGGER immutable_binding BEFORE UPDATE ON document_inputs BEGIN
    SELECT RAISE(ABORT,'REVISION_CONFLICT');
  END;
`

/** 正文摘要按原始 UTF-8 字节生成，来源核实时不通过长度或文件名猜测内容是否相同。 */
function digest(text:string) {
  return createHash('sha256').update(text,'utf8').digest('hex')
}

/** 仅统一换行及摘录外侧空白，保留段内所有用词、单元格标识和顺序，不允许模型替换数字。 */
function excerptDigest(text:string) {
  if (!text.trim()) throw Error('SOURCE_CHANGED')
  return digest(text.trim().replace(/\r\n/g,'\n'))
}

/** 仅领取事务内调用，以实际投递的片段建立编号对应关系。行数用于分隔人工段落与多行原文，不复制资料或路径。 */
export function bindDocumentSources(records:Records,attemptId:string,excerpts:{number:number;text:string}[]):void {
  const {db}=records
  if (!db.isTransaction) throw Error('INVALID_REQUEST')
  const digests=excerpts.map((part,index)=>{
    if (part.number!==index+1) throw Error('SOURCE_CHANGED')
    return {hash:excerptDigest(part.text),lines:part.text.trim().split('\n').length}
  })
  // 必须是刚领取、尚无终态的独立任务尝试，不能在看到候选结果后补录依据。
  const saved=db.prepare(`INSERT INTO document_inputs(attemptId,digests)
    SELECT id,? FROM task_runs WHERE id=? AND state='unknown'`).run(JSON.stringify(digests),attemptId)
  if (!saved.changes) throw Error('SCOPE_DENIED')
}

/** 未编号行必须与引用区分。人工补充保留原文并标明来源，模型只能添加明确待核实的单独结论。 */
function uncited(lines:string[],manual:boolean,result:Paragraph[]) {
  for (const line of lines) {
    const text=line.trim()
    if (!text) continue
    // 伪造或残缺的出处不得靠移到句中或更换括号混入人工说明。
    if (/[\[\]［］]/.test(text)) throw Error('SOURCE_CHANGED')
    if (manual) result.push({text,source:null,manual:true})
    else if (/^(?:待核实|待确认)[：:]\s*\S/.test(text)) result.push({text,source:null})
    else throw Error('SOURCE_CHANGED')
  }
}

/** 以末尾的 [n] 和对应原文行数定位整条摘录。人工修改也必须逐条核对，不能以作者身份替代实际出处。 */
function paragraphs(body:string,digests:Binding[],manual=false):Paragraph[] {
  const result:Paragraph[]=[],lines:string[]=[]
  for (const line of body.split(/\r?\n/)) {
    const citation=/\[([1-9]\d*)\]\s*$/.exec(line)
    if (!citation) {lines.push(line);continue}
    // 多行原文之前可能刚好是人工新增的小标题，不能连同标题一起计算原文摘要。
    const source=Number(citation[1])
    const binding=digests[source-1]
    if (!Number.isSafeInteger(source)||!binding||binding.lines>lines.length+1) throw Error('SOURCE_CHANGED')
    lines.push(line.slice(0,citation.index))
    const text=lines.splice(lines.length-binding.lines).join('\n').trim()
    // 数字、内容或编号不匹配时拒绝整版，不把无效引用静默改成人工陈述。
    if (binding.hash!==excerptDigest(text)) throw Error('SOURCE_CHANGED')
    uncited(lines,manual,result)
    result.push({text,source})
    lines.length=0
  }
  // 机器人有材料时至少交付一条有依据的事实。人工可移除全部引用，剩余内容均标为人工。
  uncited(lines,manual,result)
  if (!result.length || (!manual&&digests.length&&!result.some(p=>p.source!==null))) throw Error('SOURCE_CHANGED')
  return result
}

/** 仅从任务对应的领取快照找依据。摘要条数必须与当时方案的完整位置清单一致。 */
function bindings(records:Records,attemptId:string,count:number) {
  const input=records.db.prepare('SELECT digests FROM document_inputs WHERE attemptId=?').get(attemptId)
  if (!input) throw Error('SOURCE_CHANGED')
  const digests=JSON.parse(String(input.digests))
  if (!Array.isArray(digests)||digests.length!==count ||
      digests.some(part=>!Number.isSafeInteger(part?.lines)||part.lines<1||!/^[a-f0-9]{64}$/.test(part.hash)))
    throw Error('SOURCE_CHANGED')
  return digests as Binding[]
}

/** 只读已提交版本，不再依赖草稿或原件路径。即使来源撤掉，旧正文和对应版本位置仍可回看。 */
function saved(records:Records,taskId:string,version?:number):DocumentVersion|undefined {
  if (version!==undefined && (!Number.isSafeInteger(version)||version<1)) throw Error('INVALID_REQUEST')
  const row=records.db.prepare(`SELECT deliveryId,taskId,attemptId,version,parentVersion,author,digest,body
    FROM documents WHERE taskId=? AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1`)
    .get(taskId,version??null,version??null) as Omit<DocumentVersion,'paragraphs'|'sources'>|undefined
  if (!row) return
  if (row.digest!==digest(row.body)) throw Error('SOURCE_CHANGED')
  // 表中来源次序要与原投递一致，缺项不能用当前聊天重新补齐。
  const rows=records.db.prepare(`SELECT number,sourceId id,name,sourceVersion version,location FROM document_sources
    WHERE deliveryId=? AND version=? ORDER BY number`).all(row.deliveryId,row.version)
  const sources=rows.map(({number,id,name,version,location},index)=>{
    if (number!==index+1) throw Error('SOURCE_CHANGED')
    return {id:String(id),name:String(name),version:String(version),location:String(location)}
  })
  const digests=bindings(records,row.attemptId,sources.length)
  return {...row,sources,paragraphs:paragraphs(row.body,digests,row.author==='user')}
}

/** 在同一短事务内复查确认方案和唯一已提交任务尝试。未知、失败及尚无结果的任务不能变成成果。 */
function candidate(records:Records,address:Address,plan:Plan):Omit<DocumentVersion,'deliveryId'> {
  if (plan.state!=='submitted'||plan.pending||plan.started!==1) throw Error('OUTCOME_UNKNOWN')
  const row=records.db.prepare("SELECT id,result FROM task_runs WHERE queue=? AND state='submitted'").get(plan.queueId)
  if (!row || typeof row.result!=='string' || !row.result.trim()) throw Error('OUTCOME_UNKNOWN')
  // 方案中只预存编辑字段与已选位置，使用原定稿核对当时作者、能力和来源，拒绝后续替换。
  const draft=confirmedInput(records,address,plan)
  if (draft.skillRevision!==plan.skillRevision || !isDeepStrictEqual(draft.sources,JSON.parse(plan.sources)))
    throw Error('SOURCE_CHANGED')
  const attemptId=String(row.id),body=row.result
  const digests=bindings(records,attemptId,draft.sources.length)
  return {taskId:plan.taskId,attemptId,version:1,parentVersion:null,
    author:draft.owner,digest:digest(body),body,paragraphs:paragraphs(body,digests),sources:draft.sources}
}

/** 只读重验未保存的候选。重开后仍区分出处不符与临时落库故障，不能盲目重复保存无法核实的正文。 */
export function documentIssue(records:Records,address:Address,confirmationId:string) {
  return localDecision(records,false,()=>{
    const plan=taskRecord(records,address,confirmationId)
    try {candidate(records,address,plan)}
    catch (error) {
      // 只报告可由正文或版本核对确定的错误。失去权限时须由上层撤下旧内容。
      if (error instanceof Error && ['SOURCE_CHANGED','REVISION_CONFLICT'].includes(error.message))
        return '候选与确认的出处或版本不符，无法保存首版。'
      throw error
    }
  })
}

/** 每个版本独立保存位置清单，原有编号不因本版删减或恢复引用而变化。由调用方统一提交正文和后续业务决定。 */
function insertDocument(records:Records,document:DocumentVersion) {
  const {deliveryId,taskId,attemptId,version,parentVersion,author,digest,body,sources}=document
  records.db.prepare(`INSERT INTO documents(deliveryId,taskId,attemptId,version,parentVersion,author,digest,body)
    VALUES(?,?,?,?,?,?,?,?)`).run(deliveryId,taskId,attemptId,version,parentVersion,author,digest,body)
  // 任一出处失败，外层事务回滚后仍只有先前的完整版本。
  const insert=records.db.prepare('INSERT INTO document_sources VALUES(?,?,?,?,?,?,?)')
  sources.forEach((source,i)=>insert.run(deliveryId,version,i+1,source.id,source.name,source.version,source.location))
  return document
}

/** 只按本地已核实的确认号发布首版。两个回执对应同一任务时共享原版，不因后续修订改为返回最新版。 */
export function submitDocument(records:Records,address:Address,confirmationId:string):DocumentVersion {
  return localDecision(records,true,()=>{
    const plan=taskRecord(records,address,confirmationId)
    const prior=saved(records,plan.taskId,1)
    if (prior) return prior
    const document={...candidate(records,address,plan),deliveryId:randomUUID()}
    return insertDocument(records,document)
  })
}

/** 重做只能消费同一队列中晚于父版的新提交。调用者传来的文字必须与该次实际结果完全相同。 */
function revisionAuthor(records:Records,address:Address,plan:Plan,parent:DocumentVersion,input:Revision) {
  if (input.attemptId===undefined) return 'user'
  const row=records.db.prepare(`SELECT r.result FROM task_runs r JOIN task_runs prior ON prior.queue=r.queue
    WHERE prior.id=? AND r.id=? AND r.queue=? AND r.rowid>prior.rowid AND r.state='submitted'
    AND NOT EXISTS(SELECT 1 FROM documents WHERE attemptId=r.id)`)
    .get(parent.attemptId,input.attemptId,plan.queueId)
  if (!row || row.result!==input.body) throw Error('REVISION_CONFLICT')
  // 退回并不授权改派、改变能力或增加资料。新交付的原文摘要必须仍与父版逐项一致。
  const draft=confirmedInput(records,address,plan)
  if (draft.skillRevision!==plan.skillRevision || !isDeepStrictEqual(draft.sources,parent.sources) ||
      !isDeepStrictEqual(draft.sources,JSON.parse(plan.sources))) throw Error('SOURCE_CHANGED')
  return draft.owner
}

/** 写事务内锁定已验收成果。另一个窗口可能刚完成验收，不能依赖页面上仍显示的旧按钮。 */
export function requireEditable(records:Records,taskId:string) {
  if (!records.db.isTransaction) throw Error('INVALID_REQUEST')
  if (records.db.prepare('SELECT 1 FROM document_acceptances WHERE taskId=?').get(taskId))
    throw Error('REVISION_CONFLICT')
}

/** 只在外层写事务内追加。调用方负责意见和决定，当前服务按最新父版把本次修改、作者与原尝试证据一起保存。 */
export function appendDocument(records:Records,address:Address,confirmationId:string,input:Revision):DocumentVersion {
  if (!records.db.isTransaction || !input || !Number.isSafeInteger(input.parentVersion) ||
      input.parentVersion<1 || typeof input.body!=='string' || !input.body.trim() || input.body.includes('\0') ||
      (input.attemptId!==undefined && typeof input.attemptId!=='string')) throw Error('INVALID_REQUEST')
  const plan=taskRecord(records,address,confirmationId)
  requireEditable(records,plan.taskId)
  const parent=saved(records,plan.taskId)
  if (!parent || parent.version!==input.parentVersion) throw Error('REVISION_CONFLICT')
  // 人工修订不产生执行尝试。即使父版也是人工修订，仍追溯到最近一次真实登记的任务尝试。
  const author=revisionAuthor(records,address,plan,parent,input)
  const {deliveryId,taskId,sources}=parent
  const {body,parentVersion,attemptId=parent.attemptId}=input
  const digests=bindings(records,attemptId,sources.length)
  if (attemptId!==parent.attemptId && !isDeepStrictEqual(digests,bindings(records,parent.attemptId,sources.length)))
    throw Error('SOURCE_CHANGED')
  // 所有带编号的事实重新对照冻结的原件片段，不将新编写的事实默认为原文。
  return insertDocument(records,{deliveryId,taskId,sources,attemptId,version:parentVersion+1,parentVersion,author,
    body,digest:digest(body),paragraphs:paragraphs(body,digests,author==='user')})
}

/** 按段落出现次数计算未匹配文字，保留原显示顺序；删除相同段落中的一份也须显示一次。 */
function matchParagraphs(items:Paragraph[],other:Paragraph[]) {
  const counts=new Map<string,number>()
  for (const {text} of other) counts.set(text,(counts.get(text)??0)+1)
  const changes:string[]=[],retained:string[]=[]
  for (const {text} of items) {
    // 每个匹配只抵消一次，引用编号的差异另按实际使用情况统计。
    const count=counts.get(text)??0
    if (count) {
      counts.set(text,count-1)
      retained.push(text)
    } else changes.push(text)
  }
  return {changes,retained}
}

/** 对照同一成果的两版。引用清单是不可扩大的原始编号表，变化取自正文实际使用的编号，并按一基升序列出。 */
export function compareDocuments(before:DocumentVersion,after:DocumentVersion) {
  if (before.taskId!==after.taskId || before.deliveryId!==after.deliveryId) throw Error('SCOPE_DENIED')
  if (!isDeepStrictEqual(before.sources,after.sources)) throw Error('SOURCE_CHANGED')
  const left=new Set(before.paragraphs.map(p=>p.source))
  const right=new Set(after.paragraphs.map(p=>p.source))
  // 同一来源在一版中被引用多次，直到最后一处移除才计为删除。
  const numbers=before.sources.map((_,index)=>index+1)
  const prior=matchParagraphs(before.paragraphs,after.paragraphs)
  const next=matchParagraphs(after.paragraphs,before.paragraphs)
  // 单纯按内容抵消会把只调换顺序的修订误报为无变化。只比较仍保留的段落，新增标题不会触发误报。
  const order=isDeepStrictEqual(prior.retained,next.retained)?{}:{reordered:true}
  return {...order,removed:prior.changes,added:next.changes,
    removedSources:numbers.filter(n=>left.has(n)&&!right.has(n)),addedSources:numbers.filter(n=>!left.has(n)&&right.has(n))}
}

/** 按当前可见的确认号和指定版本读取，不传版本才查最新。复用现有事务，未发布的候选不能代替提交版本。 */
export function readDocument(records:Records,address:Address,confirmationId:string,version?:number):DocumentVersion|undefined {
  const read=()=>saved(records,taskRecord(records,address,confirmationId).taskId,version)
  return records.db.isTransaction?read():localDecision(records,false,read)
}

/** index 为从零开始的原始出处下标。完整定位时只核实用户所见版本，原单下标调用沿用最新版本。 */
export function verifyDocumentSource(records:Records,address:Address,confirmationId:string,selection:number|{index:number;version:number},path:string):
  {available:boolean;text?:string} {
  if (records.db.isTransaction) throw Error('INVALID_REQUEST')
  const {index,version}=typeof selection==='number'?{index:selection,version:undefined}:selection
  const doc=readDocument(records,address,confirmationId,version)
  if (!doc || !Number.isSafeInteger(index) || index<0 || !doc.sources[index]) throw Error('SCOPE_DENIED')
  // 固定清单不等于每版都在使用这些原件。本版删掉的引用不能继续授予读取权。
  if (!doc.paragraphs.some(p=>p.source===index+1)) throw Error('SCOPE_DENIED')
  let text:string
  try {
    // 工作表和普通段落均使用与领取时相同的解析器，公式缓存、变更或删除统一标记不可用。
    text=verifyOriginals([doc.sources[index]],[path])[0].text
  } catch {
    return {available:false}
  }
  // 文件读取期间不得持锁；返回原文前须复验任职、版本和领取时的实际片段。
  const latest=readDocument(records,address,confirmationId,version)
  if (!isDeepStrictEqual(doc,latest)) throw Error('REVISION_CONFLICT')
  const expected=bindings(records,doc.attemptId,doc.sources.length)
  return expected[index].hash===excerptDigest(text)?{available:true,text}:{available:false}
}

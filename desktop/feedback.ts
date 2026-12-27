import {isDeepStrictEqual} from 'node:util'
import {z} from 'zod'
import {localDecision} from './dispatch'
import {readDocument,requireEditable,type DocumentVersion} from './document'
import type {Address,Records} from './records'

const positive=z.int().positive()
const text=z.string().trim().min(1)
const issue=z.strictObject({text:text.max(2000),required:z.boolean()})
const response=z.strictObject({id:positive,reply:text,paragraph:positive.nullable()})
const choice=z.strictObject({id:positive,decision:z.enum(['resolved','pending'])})
type Response=z.infer<typeof response>
type Decision=z.infer<typeof choice>
export type FeedbackItem={
  id:number;text:string;required:boolean;raised:number;raisedAt:number;needsReview:boolean
  reply?:string;replyVersion?:number;repliedAt?:number;paragraph?:number|null;evidenceVersion?:number
  decision?:Decision['decision'];decisionVersion?:number;decidedAt?:number
}

// 一版最多退回一次，编号在同一成果下连续递增。各版本回应与人工判断分表，执行器不能提交核对决定。
export const feedbackSchema = `
  CREATE TABLE feedback_returns(
    taskId TEXT NOT NULL,deliveryId TEXT NOT NULL,version INTEGER NOT NULL,created INTEGER NOT NULL,
    PRIMARY KEY(deliveryId,version),UNIQUE(taskId,version),
    FOREIGN KEY(deliveryId,version) REFERENCES documents(deliveryId,version),
    FOREIGN KEY(taskId,version) REFERENCES documents(taskId,version));
  CREATE TABLE feedback_items(
    deliveryId TEXT NOT NULL,id INTEGER NOT NULL CHECK(id>0),raised INTEGER NOT NULL,
    text TEXT NOT NULL CHECK(length(trim(text))>0),required INTEGER NOT NULL CHECK(required IN (0,1)),
    PRIMARY KEY(deliveryId,id),FOREIGN KEY(deliveryId,raised) REFERENCES feedback_returns(deliveryId,version));
  CREATE TABLE feedback_answers(
    deliveryId TEXT NOT NULL,version INTEGER NOT NULL,id INTEGER NOT NULL,
    reply TEXT,replyVersion INTEGER,repliedAt INTEGER,paragraph INTEGER CHECK(paragraph>0),
    PRIMARY KEY(deliveryId,version,id),
    FOREIGN KEY(deliveryId,id) REFERENCES feedback_items(deliveryId,id),
    FOREIGN KEY(deliveryId,version) REFERENCES documents(deliveryId,version),
    CHECK((reply IS NULL AND replyVersion IS NULL AND repliedAt IS NULL AND paragraph IS NULL)
       OR (reply IS NOT NULL AND length(trim(reply))>0 AND replyVersion IS NOT NULL
           AND replyVersion BETWEEN 1 AND version AND repliedAt IS NOT NULL)));
  CREATE TABLE feedback_decisions(
    deliveryId TEXT NOT NULL,version INTEGER NOT NULL,id INTEGER NOT NULL,
    decision TEXT NOT NULL CHECK(decision IN ('resolved','pending')),
    decisionVersion INTEGER NOT NULL CHECK(decisionVersion BETWEEN 1 AND version),decidedAt INTEGER NOT NULL,
    PRIMARY KEY(deliveryId,version,id),
    FOREIGN KEY(deliveryId,version,id) REFERENCES feedback_answers(deliveryId,version,id));
`

/** 写入由外层命令持有短事务。只使用该范围与任职可读的最新版本，旧版和已退回版本只供回看。 */
function writable(records:Records,address:Address,confirmationId:string,version:number) {
  if (!records.db.isTransaction || !positive.safeParse(version).success) throw Error('INVALID_REQUEST')
  const doc=readDocument(records,address,confirmationId)
  if (!doc || doc.version!==version || returned(records,doc)) throw Error('REVISION_CONFLICT')
  // 验收与退回互斥，既有决定和回应也不能在验收后由迟到的旧窗口补写。
  requireEditable(records,doc.taskId)
  return doc
}

/** 以同一任务、成果及具体版本查阅退回决定，下一版不会因前版退回而失去核对资格。 */
function returned(records:Records,doc:DocumentVersion) {
  return !!records.db.prepare('SELECT 1 FROM feedback_returns WHERE taskId=? AND deliveryId=? AND version=?')
    .get(doc.taskId,doc.deliveryId,doc.version)
}

/** 仅拼接截至所查版本已有的意见及该版独立的回应、核对，不用今天的结果反写历史。 */
function items(records:Records,doc:DocumentVersion):FeedbackItem[] {
  const rows=records.db.prepare(`SELECT i.id,i.text,i.required,i.raised,r.created AS raisedAt,
    a.reply,a.replyVersion,a.repliedAt,a.paragraph,d.decision,d.decisionVersion,d.decidedAt
    FROM feedback_items i JOIN feedback_returns r ON r.deliveryId=i.deliveryId AND r.version=i.raised
    LEFT JOIN feedback_answers a ON a.deliveryId=i.deliveryId AND a.id=i.id AND a.version=?
    LEFT JOIN feedback_decisions d ON d.deliveryId=a.deliveryId AND d.id=a.id AND d.version=a.version
    WHERE r.taskId=? AND i.deliveryId=? AND i.raised<=? ORDER BY i.id`)
    .all(doc.version,doc.taskId,doc.deliveryId,doc.version)
  return rows.map(row=>{
    const item:FeedbackItem={id:Number(row.id),text:String(row.text),required:!!row.required,
      raised:Number(row.raised),raisedAt:Number(row.raisedAt),needsReview:!row.decision}
    // 空回应行只表示此版没有处理该项，不能冒充执行者已回应，也不能推断用户同意待确认。
    if (row.reply!==null) {
      item.reply=String(row.reply)
      item.replyVersion=Number(row.replyVersion)
      item.repliedAt=Number(row.repliedAt)
    }
    // 依据仅在该版正文中定位，原始回应和人工决定保留各自实际发生的时间和版本。
    if (item.raised<doc.version) item.paragraph=row.paragraph===null?null:Number(row.paragraph)
    if (item.paragraph) item.evidenceVersion=doc.version
    if (row.decision) {
      item.decision=row.decision as Decision['decision']
      item.decisionVersion=Number(row.decisionVersion)
      item.decidedAt=Number(row.decidedAt)
    }
    return item
  })
}

/** 反馈只在同一版本快照内读取。可供命令事务内复查，也可独立查询有权访问的旧版本。 */
export function feedbackStatus(records:Records,address:Address,confirmationId:string,version:number) {
  if (!positive.safeParse(version).success) throw Error('INVALID_REQUEST')
  const read=()=>{
    const doc=readDocument(records,address,confirmationId,version)
    if (!doc || doc.version!==version) throw Error('REVISION_CONFLICT')
    return {returned:returned(records,doc),items:items(records,doc)}
  }
  return records.db.isTransaction?read():localDecision(records,false,read)
}

/** 一次退回至少有一条明确要求。服务分配稳定编号和时间，后续退回不能重排或覆盖旧意见。 */
export function returnDocument(records:Records,address:Address,confirmationId:string,version:number,
  requirements:z.infer<typeof issue>[]) {
  const doc=writable(records,address,confirmationId,version)
  const parsed=z.array(issue).min(1).safeParse(requirements)
  if (!parsed.success) throw Error('INVALID_REQUEST')
  const {db}=records
  // 编号在同一成果的整个修订链中递增，不能因某版缺少回应而复用旧号。
  const prior=db.prepare('SELECT max(id) AS last FROM feedback_items WHERE deliveryId=?').get(doc.deliveryId)
  let id=Number(prior?.last??0)
  db.prepare('INSERT INTO feedback_returns(taskId,deliveryId,version,created) VALUES(?,?,?,?)')
    .run(doc.taskId,doc.deliveryId,version,Date.now())
  const save=db.prepare('INSERT INTO feedback_items(deliveryId,id,raised,text,required) VALUES(?,?,?,?,?)')
  for (const value of parsed.data) save.run(doc.deliveryId,++id,version,value.text,Number(value.required))
}

/** 人工另存时，只有原位置、正文与实际来源均未改变的证据才可沿用，缺少依据的旧判断须重新核对。 */
function unchanged(parent:DocumentVersion,doc:DocumentVersion,item:FeedbackItem) {
  if (!item.paragraph) return false
  const index=item.paragraph-1
  const part=parent.paragraphs[index]
  const current=doc.paragraphs[index]
  // 另存时无编号段会附上人工标识。仅作者标签改变不表示原文或依据有变。
  if (!part || !current || part.text!==current.text || part.source!==current.source) return false
  // 待核实段落可证明“单列待确认项”等形式变化；有编号的事实还要核实资料版本和原位置。
  return part.source===null || isDeepStrictEqual(parent.sources[part.source-1],doc.sources[part.source-1])
}

/** 校验实际回应的编号和当前正文位置。不能在同一版多次回应，也不能以执行器声明替代用户决定。 */
function responsesFor(doc:DocumentVersion,prior:FeedbackItem[],responses:Response[]) {
  const parsed=z.array(response).safeParse(responses)
  if (!parsed.success || (doc.author==='user' && parsed.data.length)) throw Error('INVALID_REQUEST')
  const valid=new Set(prior.map(item=>item.id))
  const result=new Map<number,Response>()
  for (const value of parsed.data) {
    // 数字在不同任务下可以相同，只能匹配当前可读成果的父版本意见。
    if (!valid.has(value.id) || result.has(value.id)) throw Error('INVALID_REQUEST')
    if (value.paragraph!==null && !doc.paragraphs[value.paragraph-1]) throw Error('SOURCE_CHANGED')
    result.set(value.id,value)
  }
  return result
}

/** 新版正文落地后同事务保存实际回应。未处理项也占一行，避免后续迟到的回执补写已提交版本。 */
export function respondToFeedback(records:Records,address:Address,confirmationId:string,version:number,responses:Response[]) {
  const doc=writable(records,address,confirmationId,version)
  if (!doc.parentVersion) throw Error('REVISION_CONFLICT')
  const parent=readDocument(records,address,confirmationId,doc.parentVersion)
  if (!parent || parent.deliveryId!==doc.deliveryId || parent.version!==version-1) throw Error('REVISION_CONFLICT')
  // 模拟执行只能回应上次退回，人工另存则从直接父版本核对受影响的项。
  if (doc.author!=='user' && !returned(records,parent)) throw Error('REVISION_CONFLICT')
  const prior=items(records,parent)
  const answers=responsesFor(doc,prior,responses)
  const {db}=records
  if (db.prepare('SELECT 1 FROM feedback_answers WHERE deliveryId=? AND version=?').get(doc.deliveryId,version))
    throw Error('REVISION_CONFLICT')
  const save=db.prepare(`INSERT INTO feedback_answers(deliveryId,version,id,reply,replyVersion,repliedAt,paragraph)
    VALUES(?,?,?,?,?,?,?)`)
  const now=Date.now()
  for (const item of prior) {
    // 人工修订只延续有确切依据的记录，沿用原时间；改动过的段落与未回应项保持待核对。
    const keep=doc.author==='user' && unchanged(parent,doc,item)
    const answer=answers.get(item.id)
    const values=keep?item:answer?{...answer,replyVersion:version,repliedAt:now}:undefined
    save.run(doc.deliveryId,version,item.id,values?.reply??null,values?.replyVersion??null,
      values?.repliedAt??null,values?.paragraph??null)
    // 仅复制原来由用户明确作出的决定，任何新的执行器回应都从未核对开始。
    if (keep && item.decision) saveDecision(records,doc,{id:item.id,decision:item.decision},
      {version:item.decisionVersion!,at:item.decidedAt!})
  }
}

/** 保存用户决定的来源版本和时间。主键保证同一意见在同一版上不能被另一窗口改写。 */
function saveDecision(records:Records,doc:DocumentVersion,input:Decision,origin:{version:number;at:number}) {
  records.db.prepare(`INSERT INTO feedback_decisions(deliveryId,version,id,decision,decisionVersion,decidedAt)
    VALUES(?,?,?,?,?,?)`).run(doc.deliveryId,doc.version,input.id,input.decision,origin.version,origin.at)
}

/** 用户只能核对新版逐项回应，必需项不得保留待确认。单项解决不代表整个成果已验收。 */
export function decideFeedback(records:Records,address:Address,confirmationId:string,version:number,input:Decision) {
  const doc=writable(records,address,confirmationId,version)
  const parsed=choice.safeParse(input)
  if (!parsed.success) throw Error('INVALID_REQUEST')
  const {id,decision}=parsed.data
  const item=items(records,doc).find(entry=>entry.id===id)
  // 当版提出的意见须等到下一次交付。相同决定不改变时间，不同决定不能覆盖已有核对记录。
  if (!item || item.raised>=version) throw Error('INVALID_REQUEST')
  if (item.decision===decision) return
  if (item.decision) throw Error('REVISION_CONFLICT')
  // 必需项必须给出可查依据，不能通过“明确保留”绕过后续验收检查。
  if (decision==='pending' && item.required) throw Error('INVALID_REQUEST')
  // 仅有“已修复”字样没有可定位的依据，不足以让用户把意见记作已解决。
  if (decision==='resolved' && (!item.reply || !item.paragraph || !doc.paragraphs[item.paragraph-1]))
    throw Error('SOURCE_CHANGED')
  saveDecision(records,doc,parsed.data,{version,at:Date.now()})
}

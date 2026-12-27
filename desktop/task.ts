import {createHash} from 'node:crypto'
import {z} from 'zod'
import type {Address,Records} from './records'
import {finalizedAnswer,type HistoryItem} from './history'

// 仅记录可编辑字段和原始消息摘要。取消保留递增修订号，阻止旧窗口的延迟提交重新激活草案。
export const taskSchema=`
  CREATE TABLE task_drafts(
    scope TEXT NOT NULL, chat TEXT NOT NULL, attemptId TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>0), payload TEXT, digest TEXT,
    PRIMARY KEY(scope,chat,attemptId),
    FOREIGN KEY(attemptId,scope,chat) REFERENCES attempts(id,scope,chat)
  ) WITHOUT ROWID;
`

const target=z.strictObject({attemptId:z.uuid(),revision:z.int().nonnegative()})
const content=z.string().trim().min(1)
const form=target.extend({
  goal:content.max(2000),criteria:content.max(2000),owner:content,engine:z.enum(['Codex','Antigravity']),
  indices:z.array(z.int().nonnegative()).max(8000).refine(values=>new Set(values).size===values.length)
})
// 来源名称和工作表位置按原样保存。合法的前导空格不能因表单去空白而指向另一份资料。
const exact=z.string().min(1)
const citations=z.array(z.strictObject({id:exact,name:exact,version:exact,location:exact}))

export type TaskInput=z.infer<typeof form>
export type TaskDraft=TaskInput & {
  message:string; sources:HistoryItem['sources']; permission:number; skillRevision:number
}
// 仅允许宿主给出明确目标与验收条件，不能由样例配置替换当前答复、交付人或引擎。
const suggestion=form.pick({goal:true,criteria:true})
export type QuickSuggestion=z.infer<typeof suggestion>
export type TaskSummary={revision:number;draft?:TaskDraft;quick?:TaskDraft}
type Version=z.infer<typeof target>
type Context=ReturnType<typeof load>

/** 同一数据库快照内校验任职、答复和草案，避免读到撤权前的正文与撤权后的修订。无文件和模型操作。 */
function locally<T>(records:Records,operation:()=>T):T {
  const {db}=records
  if (db.isTransaction) return operation()
  db.exec('BEGIN')
  try {
    const value=operation()
    db.exec('COMMIT')
    return value
  } catch (error) {
    // 冲突时保持原草案和用户的当前聊天不变。
    db.exec('ROLLBACK')
    throw error
  }
}

/** 仅按已授权范围、聊天和尝试读取一条定稿答复。不复制提问、其他消息和原文件正文。 */
function load(records:Records,address:Address,attemptId:string) {
  if (!address?.scopeId||!address.chatId) throw Error('SCOPE_DENIED')
  const {scopeId,chatId,permission,botId,skill,skillRevision}=records.locate(address)
  // 缺口未补齐的回答不能只凭 completed 转成草案，和记忆来源共用定稿检查。
  const row=records.db.prepare(`SELECT h.text,h.sources,h.skillRevision,h.engine,d.revision,d.payload,d.digest
    FROM visible_history h JOIN attempts a ON a.id=h.attemptId
    LEFT JOIN task_drafts d ON d.scope=h.scope AND d.chat=h.chat AND d.attemptId=h.attemptId
    WHERE h.scope=? AND h.chat=? AND h.attemptId=? AND h.bot=? AND h.skill=? AND ${finalizedAnswer}`)
    .get(scopeId,chatId,attemptId,botId,skill)
  // 旧能力的问答不可默认为当前能力已核对。失去原任职也不能只按 Bot 名称恢复。
  if (!row || skill!=='organize') throw Error('SCOPE_DENIED')
  if (row.skillRevision!==skillRevision) throw Error('REVISION_CONFLICT')
  if (typeof row.text!=='string'||!row.text.trim()) throw Error('SOURCE_CHANGED')
  const checked=citations.safeParse(JSON.parse(String(row.sources)))
  if (!checked.success) throw Error('SOURCE_CHANGED')
  return {scopeId,chatId,permission,botId,skillRevision,message:row.text,citations:checked.data,engine:row.engine,
    revision:Number(row.revision??0),payload:row.payload,digest:row.digest}
}

/** 仅按回答中的零基下标解析所选出处。这些元数据只供展示，实际派发必须重新取得文件并核对版本。 */
function resolve(context:Context,input:TaskInput):TaskDraft {
  if (input.owner!==context.botId) throw Error('SCOPE_DENIED')
  const sources=input.indices.map(index=>{
    const citation=context.citations[index]
    if (!citation) throw Error('SOURCE_CHANGED')
    return citation
  })
  const {message,permission,skillRevision}=context
  return {...input,message,permission,skillRevision,sources}
}

/** 校验完整草案摘要，避免历史答复或同一下标的出处被更换后静默沿用原版本。 */
function digest(draft:TaskDraft) {
  return createHash('sha256').update(JSON.stringify(draft)).digest('hex')
}

/** 按确认时保存的编辑字段与摘要恢复方案。来源答复仍需定稿，不能因后续新建草案覆盖旧任务。 */
export function confirmedInput(records:Records,address:Address,plan:{payload:string;digest:string}):TaskDraft {
  const parsed=form.safeParse(JSON.parse(plan.payload))
  if (!parsed.success) throw Error('SOURCE_CHANGED')
  // 原消息和出处仅从可见历史恢复，摘要覆盖版本、正文、权限和用户删减后的引用顺序。
  const draft=resolve(load(records,address,parsed.data.attemptId),parsed.data)
  if (digest(draft)!==plan.digest) throw Error('SOURCE_CHANGED')
  return draft
}

/** 根据原始已完成答复重新构造当前草案，取消记录只提供下次编辑用的修订号。 */
function restore(context:Context):TaskDraft|undefined {
  if (context.payload===null) return
  const saved=form.safeParse(JSON.parse(String(context.payload)))
  if (!saved.success || saved.data.revision!==context.revision) throw Error('REVISION_CONFLICT')
  const draft=resolve(context,saved.data)
  if (digest(draft)!==context.digest) throw Error('SOURCE_CHANGED')
  return draft
}

/** 用原答复的全部已引用位置生成只读摘要。未引用的选区或空白条件不能进入快捷路径。 */
function quickDraft(context:Context,attemptId:string,proposal:QuickSuggestion) {
  const checked=suggestion.safeParse(proposal)
  if (!checked.success || !context.citations.length) return
  // 下标以定稿显示顺序为准，与问答时选择文件的先后无关。与完整编辑共用同一份输入校验。
  const fields=form.safeParse({...checked.data,attemptId,revision:0,owner:context.botId,engine:context.engine,
    indices:context.citations.map((_,index)=>index)})
  if (fields.success) return resolve(context,fields.data)
}

/** 按回答恢复本地编辑位置。仅从未创建过草案时允许宿主建议，取消后不能恢复曾被用户删减的出处。 */
export function taskStatus(records:Records,address:Address,attemptId:string,proposal?:QuickSuggestion):TaskSummary {
  if (!z.uuid().safeParse(attemptId).success) throw Error('INVALID_REQUEST')
  return locally(records,()=>{
    const context=load(records,address,attemptId)
    const draft=restore(context)
    if (draft) return {revision:context.revision,draft}
    // 只在读取本次授权答复的同一快照中装配。查看无写入，不产生可供确认的修订号。
    const quick=proposal && context.revision===0 && quickDraft(context,attemptId,proposal)
    return quick?{revision:0,quick}:{revision:context.revision}
  })
}

/** 核对或编辑本地草案，重复提交同一份内容不增加修订。准备不创建正式任务、执行会话或授权。 */
export function prepareTask(records:Records,address:Address,input:TaskInput):TaskDraft {
  const parsed=form.safeParse(input)
  if (!parsed.success) throw Error('INVALID_REQUEST')
  const fields=parsed.data
  return locally(records,()=>{
    const context=load(records,address,fields.attemptId)
    const {scopeId,chatId,revision}=context
    const current=restore(context)
    // 仅允许刚才提交的同一版本因回执丢失而重查。旧版本不能回退后续删减或跨过取消边界。
    if (current && [revision,revision-1].includes(fields.revision) &&
        JSON.stringify({...fields,revision})===context.payload) return current
    if (fields.revision!==revision) throw Error('REVISION_CONFLICT')
    const saved={...fields,revision:revision+1}
    const draft=resolve(context,saved)
    // 主键和修订条件共同保护同一答复的唯一草案。数据库不缓存回答或完整来源。
    const result=records.db.prepare(`INSERT INTO task_drafts(scope,chat,attemptId,revision,payload,digest)
      VALUES(?,?,?,?,?,?) ON CONFLICT(scope,chat,attemptId) DO UPDATE SET
      revision=excluded.revision,payload=excluded.payload,digest=excluded.digest
      WHERE task_drafts.revision=?`)
      .run(scopeId,chatId,fields.attemptId,saved.revision,JSON.stringify(saved),digest(draft),revision)
    if (!result.changes) throw Error('REVISION_CONFLICT')
    return draft
  })
}

/** 快捷摘要与完整草案共用这一版本核对，仅返回本地内容，不表示已具备派发权限。 */
export function checkTask(records:Records,address:Address,version:Version):TaskDraft {
  if (!target.safeParse(version).success) throw Error('INVALID_REQUEST')
  const {draft}=taskStatus(records,address,version.attemptId)
  if (!draft || draft.revision!==version.revision) throw Error('REVISION_CONFLICT')
  return draft
}

/** 仅取消原范围内指定版本的草案。清空编辑内容后保留新版本，重复取消不影响已重建的草案。 */
export function cancelTask(records:Records,address:Address,version:Version):Version {
  if (!target.safeParse(version).success || !version.revision) throw Error('INVALID_REQUEST')
  const {attemptId,revision}=version
  return locally(records,()=>{
    const context=load(records,address,attemptId)
    const canceled={attemptId,revision:revision+1}
    if (context.payload===null && context.revision===canceled.revision) {
      // 确认与取消都会消费原修订。另一窗口已确认时，迟到取消不能误报任务已撤销。
      const accepted=records.db.prepare(`SELECT 1 FROM local_tasks WHERE scope=? AND chat=? AND sourceAttempt=? AND revision=?`)
        .get(context.scopeId,context.chatId,attemptId,revision)
      if (accepted) throw Error('REVISION_CONFLICT')
      return canceled
    }
    // 旧取消迟到时不允许清空新的目标或重新授权已经移除的出处。
    const result=records.db.prepare(`UPDATE task_drafts SET revision=revision+1,payload=NULL,digest=NULL
      WHERE scope=? AND chat=? AND attemptId=? AND revision=? AND payload IS NOT NULL`)
      .run(context.scopeId,context.chatId,attemptId,revision)
    if (!result.changes) throw Error('REVISION_CONFLICT')
    return canceled
  })
}

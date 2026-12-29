import {z} from 'zod'
import type {OrgInput} from '../shared/org'
import type {OrganizationQuestionAddress as Address,OrganizationQuestionResult as Result} from '../shared/organizationQuestion'
import type {Records} from './records'
import type {DatabaseSync} from 'node:sqlite'

type Identity={input:OrgInput;address:Address}
type Round=Identity&{key:string;ticket:string}
type Completed=Extract<Result,{state:'completed'}>
const enabled=new WeakSet<Records>()
const sources=new WeakSet<DatabaseSync>()

// 独立于个人会话、任务和记忆。未知结果原样保留，不凭重开推定失败或释放旧题，完成后仅允许全新核对。
const schema=`CREATE TABLE organization_answers(
  cursor INTEGER PRIMARY KEY,attempt TEXT UNIQUE NOT NULL,topic TEXT NOT NULL,
  scope TEXT NOT NULL,postId TEXT NOT NULL,botId TEXT NOT NULL,permission INTEGER NOT NULL,
  termId TEXT NOT NULL,question TEXT NOT NULL,answer TEXT,FOREIGN KEY(scope,postId) REFERENCES org_posts(scope,id));
  CREATE UNIQUE INDEX pending_organization_answer ON organization_answers(topic) WHERE answer IS NULL;
  CREATE INDEX organization_answer_history ON organization_answers(scope,postId,permission,termId,cursor);
  -- 转入只保留可复查的原件指针和决定时的摘要，不另存私聊、规则、题面或授权。
  CREATE TABLE organization_plan_sources(
    draftId TEXT PRIMARY KEY REFERENCES plan_drafts(draftId),
    cursor INTEGER NOT NULL REFERENCES organization_answers(cursor),stamp TEXT NOT NULL);`
const completed=z.strictObject({state:z.literal('completed'),text:z.string().min(1).max(64000),
  citations:z.array(z.int().positive()).max(12),excerpts:z.array(z.string().min(1).max(500)).max(12)})

/** 跟随新工作区一次性建库。任何一个业务表建表失败都回滚，避免重开得到只有项目、没有问答的半成品。 */
export function initializeOrganizationQuestions(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  db.exec(schema)
}

/** 仅在原身份、任期与权限修订范围回查。读取时重验回执，缺字段或引用越界不返回部分正文。 */
export function receipt(raw:unknown):Completed|{state:'unknown'} {
  if (raw===null) return {state:'unknown'}
  const result=completed.parse(JSON.parse(String(raw)))
  if (result.citations.some(index=>index>result.excerpts.length)||!!result.citations.length!==!!result.excerpts.length)
    throw Error('OUTCOME_UNKNOWN')
  return result
}

/** 仅本轮启用过任职问答且已有出处表的连接可转入。重开缺表时保留原历史能力，不探查或补写其他库。 */
export function hasPlanSources(db:DatabaseSync) {
  return sources.has(db)
}

/** 退出核对只汇总本连接中仍有权查看的未决任职问答。未启用的旧库不探表，也不把失联理解为已取消。 */
export function pendingOrganizationQuestions(records:Records) {
  if (!enabled.has(records)) return 0
  // 成员私聊按在任权限，负责人对话另验当前任期，避免向继任者暴露原任期是否有未决提问。
  const row=records.db.prepare(`SELECT count(*) n FROM organization_answers a
    JOIN org_posts p ON p.scope=a.scope AND p.id=a.postId AND p.botId=a.botId AND p.active=1 AND p.permission=a.permission
    JOIN org_scopes s ON s.id=a.scope AND s.kind IN ('project','team')
    WHERE a.answer IS NULL AND (a.termId='' OR EXISTS (
      SELECT 1 FROM org_lead_terms t WHERE t.scope=a.scope AND t.postId=a.postId AND t.termId=a.termId
        AND t.leadRevision=s.leadRevision AND s.leadId=t.postId AND t.endedAt IS NULL))`).get()!
  return Number(row.n)
}

/** 复用组织原库，禁止在既有数据库补表。只对经宿主明确授权的新库创建一次；无此表时全部功能停用。 */
export class OrganizationQuestionStore {
  readonly available:boolean
  constructor(private records:Records,created:boolean) {
    const {db}=records
    if (db.isTransaction) throw Error('INVALID_REQUEST')
    if (created) {
      db.exec('BEGIN')
      try {db.exec(schema);db.exec('COMMIT')}
      catch(error) {db.exec('ROLLBACK');throw error}
    }
    this.available=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='organization_answers'").get()
    // 只沿用本服务实际打开账本的结论，不能由窗口参数或其他库同名表开启退出检查。
    if (this.available) enabled.add(records)
    if (this.available&&db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='organization_plan_sources'").get())
      sources.add(db)
  }

  /** 在原生管道前持久登记本题，默认待核实。无有效任职或修订变动不得占用，页面没有自报尝试或远端标识的入口。 */
  reserve({address,input,key,ticket}:Round) {
    const {db}=this.records
    if (db.isTransaction) throw Error('INVALID_REQUEST')
    const saved=db.prepare(`INSERT INTO organization_answers(attempt,topic,scope,postId,botId,permission,termId,question)
      SELECT ?,?,p.scope,p.id,p.botId,p.permission,?,? FROM org_posts p JOIN org_scopes s ON s.id=p.scope
      WHERE p.scope=? AND p.id=? AND p.botId=? AND p.active=1 AND p.permission=? AND s.revision=?`)
      .run(ticket,key,address.termId??'',input.draft,input.scopeId,input.postId,input.botId,input.permission,address.revision)
    if (!saved.changes) throw Error('SCOPE_DENIED')
  }

  /** 只原子完成已登记的一次受理。引用是当时用户确认的文字快照，不从当前规则补取，迟到结果不得覆盖。 */
  complete({address,input,key,ticket}:Round,answer:Completed) {
    const {db}=this.records
    if (db.isTransaction) throw Error('INVALID_REQUEST')
    const value=JSON.stringify(completed.parse(answer))
    const saved=db.prepare(`UPDATE organization_answers SET answer=? WHERE attempt=? AND topic=? AND answer IS NULL
      AND EXISTS(SELECT 1 FROM org_posts p JOIN org_scopes s ON s.id=p.scope WHERE p.scope=? AND p.id=?
      AND p.active=1 AND p.botId=? AND p.permission=? AND s.revision=?)`)
      .run(value,ticket,key,input.scopeId,input.postId,input.botId,input.permission,address.revision)
    if (!saved.changes) throw Error('OUTCOME_UNKNOWN')
  }

  /** 只读当前同题最后一次决定。重启缺管道时返回待核实，绝不把恢复界面当作本人决定再次提问。 */
  latest({address,input,key}:Identity&{key:string}) {
    const row=this.records.db.prepare(`SELECT answer FROM organization_answers
      WHERE topic=? AND scope=? AND postId=? AND botId=? AND permission=? AND termId=? ORDER BY cursor DESC LIMIT 1`)
      .get(key,input.scopeId,input.postId,input.botId,input.permission,address.termId??'')
    if (row) return receipt(row.answer)
  }

  /** 本人按原任期与权限逐页浏览。可选签发函数仅绑定本页已完成原件，不向页面暴露数据库编号或原生尝试号。 */
  history({address,input}:Identity,before?:number,offer?:(cursor:number,attempt:string,answer:string)=>string):Result {
    const rows=this.records.db.prepare(`SELECT cursor,attempt,question,answer FROM organization_answers
      WHERE scope=? AND postId=? AND botId=? AND permission=? AND termId=? AND cursor<? ORDER BY cursor DESC LIMIT 11`)
      .all(input.scopeId,input.postId,input.botId,input.permission,address.termId??'',before??Number.MAX_SAFE_INTEGER)
    const items=rows.slice(0,10).map(row=>({question:String(row.question),...receipt(row.answer)}))
    // 方案输入最多 8000 字。历史原文继续完整显示，不能静默截断较长答复或让待核实记录进入方案。
    const choices=offer&&items.map((item,i)=>item.state==='completed'&&item.text.trim()&&item.text.length<=8000?
      offer(Number(rows[i].cursor),String(rows[i].attempt),String(rows[i].answer)):null)
    return {state:'history',items,before:rows.length>10?Number(rows[9].cursor):undefined,...(choices?{choices}:{})}
  }
}

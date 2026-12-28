import type {DatabaseSync} from 'node:sqlite'
import {briefLevels,type BriefDue,type BriefImpact,type BriefLevel} from '../shared/brief'
import {deadlineTime} from '../shared/briefOrder'
import type {TaskCard} from '../shared/leadTasks'

// 单项目的原任务事实独立存证。卡片、项目清单、手动顺序与本次查看权一律不入库。
export const briefSchema=`
  CREATE TABLE task_marks(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,
    field TEXT NOT NULL CHECK(field IN ('due','impact')),revision INTEGER NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('user','suggested','confirmed')),
    value TEXT,at TEXT NOT NULL,PRIMARY KEY(scope,taskId,version,field,revision),
    FOREIGN KEY(scope,taskId,version) REFERENCES lead_tasks(scope,taskId,version));
  CREATE TABLE task_waits(
    scope TEXT NOT NULL,taskId TEXT NOT NULL,version INTEGER NOT NULL,step TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('approval','external','accept')),since TEXT NOT NULL,endedAt TEXT,
    PRIMARY KEY(scope,taskId,version,step,since),
    FOREIGN KEY(scope,taskId,version) REFERENCES lead_tasks(scope,taskId,version),
    FOREIGN KEY(scope,step) REFERENCES org_work(scope,id));
  CREATE UNIQUE INDEX active_wait ON task_waits(scope,step) WHERE endedAt IS NULL;
  -- 确认新版时可能沿用原步骤号。旧版依据不能自动带到新任务，也不能阻止新版记录自己的起点。
  CREATE TRIGGER replace_wait AFTER INSERT ON lead_tasks WHEN NEW.version>1
    BEGIN UPDATE task_waits SET endedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE scope=NEW.scope AND taskId=NEW.taskId AND version<NEW.version AND endedAt IS NULL; END;
  -- 许可被替换或步骤离开等待后，哪怕稍后恢复同一状态也要有新的起点。
  CREATE TRIGGER close_wait AFTER UPDATE OF state,active,expired,approvalId ON org_work
    WHEN NEW.state<>'waiting' OR NEW.active=0 OR NEW.expired=1 OR NEW.approvalId IS NOT OLD.approvalId
    BEGIN UPDATE task_waits SET endedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE scope=OLD.scope AND step=OLD.id AND endedAt IS NULL; END;
`

export type TaskKey={scopeId:string,taskId:string,version:number}
type Wait=TaskKey&{stepId:string,kind:'approval'|'external'|'accept',since:string}
type Mark={revision:number,value:string|null,source:'user'|'suggested'|'confirmed',at:string}
type Field='due'|'impact'

/** 在原项目内从首版登记次序取任务编号。改派只改变版本，不能把相同标题或另一个项目的登记号当成目标。 */
export function taskNumber(db:DatabaseSync,key:TaskKey) {
  const {scopeId,taskId,version}=key
  const row=db.prepare(`SELECT first.rowid AS initial,max(cur.version) AS version FROM lead_tasks first
    JOIN lead_tasks cur ON cur.scope=first.scope AND cur.taskId=first.taskId
    WHERE first.scope=? AND first.taskId=? AND first.version=1`).get(scopeId,taskId)
  if (!row||row.version!==version) throw Error('REVISION_CONFLICT')
  // 限本范围计数，不采用全库行号，避免显示其他项目的任务量。
  return Number(db.prepare('SELECT count(*) AS n FROM lead_tasks WHERE scope=? AND version=1 AND rowid<=?')
    .get(scopeId,row.initial)?.n)
}

/** 仅供已核实的本地交接来源在原事务中登记。申请必须已存在，待验收和外部依赖不能冒充队列自动完成。 */
export function recordWait(db:DatabaseSync,input:Wait) {
  const {scopeId,taskId,version,stepId,kind,since}=input
  const time=deadlineTime({state:'known',at:since})
  if (!db.isTransaction||time===undefined||time>Date.now()) throw Error('INVALID_REQUEST')
  taskNumber(db,input)
  // 步骤必须在原方案当版并处于等待；任意项目号、旧版本或执行中的步骤都不能充当交接事实。
  const row=db.prepare(`SELECT w.approvalId,EXISTS(SELECT 1 FROM queue_items q
    WHERE q.scope=w.scope AND q.step=w.id) AS queued FROM lead_tasks t
    JOIN lead_task_steps s ON s.scope=t.scope AND s.plan=t.plan
    JOIN org_work w ON w.scope=s.scope AND w.plan=s.workGroup AND w.id=s.step
    WHERE t.scope=? AND t.taskId=? AND t.version=? AND s.step=? AND w.active=1 AND w.expired=0 AND w.state='waiting'`)
    .get(scopeId,taskId,version,stepId)
  if (!row||!!row.approvalId!==(kind==='approval')||kind!=='approval'&&row.queued) throw Error('REVISION_CONFLICT')
  db.prepare('INSERT INTO task_waits(scope,taskId,version,step,kind,since) VALUES(?,?,?,?,?,?)')
    .run(scopeId,taskId,version,stepId,kind,since)
}

/** 只取本版原字段。后来的 Bot 建议不覆盖用户决定，旧任务版本的决定也不自动沿用。 */
function mark(db:DatabaseSync,key:TaskKey,field:Field) {
  return db.prepare(`SELECT revision,value,source,at FROM task_marks
    WHERE scope=? AND taskId=? AND version=? AND field=?
    ORDER BY source='suggested',revision DESC LIMIT 1`).get(key.scopeId,key.taskId,key.version,field) as Mark|undefined
}

/** 保留明确时区，缺少字段与损坏记录分开。原始无效字符串不得透过期限字段传给窗口。 */
function deadline(item?:Mark):{due:BriefDue,revision:number} {
  if (!item||item.value===null) return {due:{state:'unset'},revision:item?.revision??0}
  const due:BriefDue={state:'known',at:item.value}
  const valid=item.source==='user'&&deadlineTime(due)!==undefined
  return {due:valid?due:{state:'unknown'},revision:item.revision}
}

/** 简报仅对所选范围的整项授权任务读取原期限。此处不枚举原任务列表，也不自动携带影响。 */
export function taskDue(db:DatabaseSync,key:TaskKey) {
  return deadline(mark(db,key,'due'))
}

/** 原项目现场已由用户打开。批量核对本范围的任务首版顺序和当版期限，避免每张卡反复计算登记次序。 */
export function localSchedules(db:DatabaseSync,scopeId:string,cards:TaskCard[]) {
  if (!cards.length) return
  const rows=db.prepare(`WITH numbered AS (
      SELECT taskId,row_number() OVER (ORDER BY rowid) AS number FROM lead_tasks WHERE scope=? AND version=1
    ), current AS (
      SELECT taskId,max(version) AS version FROM lead_tasks WHERE scope=? GROUP BY taskId
    )
    SELECT n.taskId,n.number,c.version,m.revision,m.value,m.source,m.at FROM numbered n
    JOIN current c ON c.taskId=n.taskId
    LEFT JOIN task_marks m ON m.scope=? AND m.taskId=n.taskId AND m.version=c.version AND m.field='due'
      AND m.revision=(SELECT max(revision) FROM task_marks WHERE scope=m.scope AND taskId=m.taskId
        AND version=m.version AND field='due')`).all(scopeId,scopeId,scopeId) as (Mark&{taskId:string,number:number,version:number})[]
  const index=new Map(rows.map(row=>[row.taskId,row]))
  // 明确交接需要在原现场核对。不能让用户从“待验收”进入后只看到泛称的“等待中”。
  const waits=db.prepare(`SELECT taskId,version,step,kind FROM task_waits WHERE scope=?
    AND kind IN ('accept','external') AND endedAt IS NULL`).all(scopeId)
  const byStep=new Map(waits.map(row=>[row.step,row]))
  for (const card of cards) {
    const row=index.get(card.taskId)
    if (card.scopeId!==scopeId||row?.version!==card.version) throw Error('REVISION_CONFLICT')
    card.schedule={number:row.number,...deadline(row.revision?row:undefined)}
    // 只标当前版仍有效的原步骤。撤回、冻结、已结束或仅模拟完成的工作均不新增交接。
    for (const step of card.steps) {
      const wait=byStep.get(step.id)
      if (wait?.taskId!==card.taskId||wait.version!==card.version||step.status!=='等待中'||step.applicant) continue
      step.reason=wait.kind==='external'?'已记录外部依赖，等待外部确认。':'已记录原步骤交接，待验收。'
    }
  }
}

/** 仅从可核对的等级和来源生成影响。未确认的建议保持原身份，不能借展示把它转成用户决定。 */
export function taskImpact(db:DatabaseSync,key:TaskKey):{impact:BriefImpact,revision:number} {
  const item=mark(db,key,'impact')
  if (!item) return {impact:{source:'unset'},revision:0}
  const {value,source,revision}=item
  if (!value||!Object.hasOwn(briefLevels,value)) return {impact:{source:'unknown'},revision}
  return {impact:{source,level:value as BriefLevel},revision}
}

type Input={field:'due',value:string|null,source:'user'}|{field:'impact',value:BriefLevel,source:Mark['source']}

/** 调用方须在核权事务内核对查看或字段修订。按字段追加来源和时间，原任务版本、审批、调度与其他项目不变。 */
export function recordMark(db:DatabaseSync,key:TaskKey,input:Input) {
  const {scopeId,taskId,version}=key
  const {field,value,source}=input
  if (!db.isTransaction) throw Error('INVALID_REQUEST')
  taskNumber(db,key)
  // 清除期限也是用户明确决定。确认建议必须与当前建议一致，选了另一等级应归为用户指定。
  if (field==='due'&&value!==null&&deadlineTime({state:'known',at:value})===undefined) throw Error('INVALID_REQUEST')
  if (field==='impact'&&!Object.hasOwn(briefLevels,value!)) throw Error('INVALID_REQUEST')
  if (source==='confirmed') {
    const prior=mark(db,key,'impact')
    if (prior?.source!=='suggested'||prior.value!==value) throw Error('REVISION_CONFLICT')
  }
  // 建议和决定保留各自修订。即使新建议未覆盖用户选择，也不能复用已有编号。
  db.prepare(`INSERT INTO task_marks(scope,taskId,version,field,revision,source,value,at)
    SELECT ?,?,?,?,coalesce(max(revision),0)+1,?,?,? FROM task_marks
    WHERE scope=? AND taskId=? AND version=? AND field=?`)
    .run(scopeId,taskId,version,field,source,value,new Date().toISOString(),scopeId,taskId,version,field)
}

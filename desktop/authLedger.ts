import type {DatabaseSync} from 'node:sqlite'
import type {Job} from '../shared/agent'
import {redactSecrets} from './redaction'
import {applyAuthorization,authorizationRuleVersion,authorizationEvent,authorizationFrom,authorizations,type Action,type AuthorizationEvent,type Quotes} from '../shared/authorization'

type Target={project:string;taskId:string}

/** 在已附加的 db（DatabaseSync）建立只追加的用户事件表。序号在并发事务间提供全序。 */
export function ensureAuthLedger(db:DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_projects.authorization_events(
    seq INTEGER PRIMARY KEY,scope TEXT NOT NULL,project TEXT NOT NULL,task TEXT NOT NULL,event TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS local_projects.authorization_task ON authorization_events(scope,project,task,seq)`)
}

/** 在受理事务中向 db（DatabaseSync）追加 scope（空间编号）内 target（项目与任务）的 event，返回新版本号。 */
export function appendAuthorization(db:DatabaseSync,scope:string,target:Target,event:AuthorizationEvent) {
  return Number(db.prepare('INSERT INTO local_projects.authorization_events(scope,project,task,event) VALUES(?,?,?,?)')
    .run(scope,target.project,target.taskId,JSON.stringify(event)).lastInsertRowid)
}

/** 将 event（用户事件）折入 job（已有回合）的权限上限，返回可持久化的授权字段。reserved 为前序未完成回合已保留的动作集合。 */
export function restrictJob(job:Job,event:AuthorizationEvent,reserved?:ReadonlySet<Action>) {
  const quotes:Quotes={...job.authorizationQuotes}
  const prior=job.authorization
  let changed=false
  for(const key of authorizations) {
    if(!prior?.[key]){delete quotes[key];continue}
    quotes[key]??=prior.quote
    if(event.kind==='cancel'||event.kind==='revoke'&&event.actions.includes(key)||event.kind==='limit'&&!event.actions.includes(key)) {
      delete quotes[key]
      changed=true
    }
  }
  // 同任务按受理顺序串行领取。前序仍保留动作时，其后的排队或暂停项尚未启动；恢复标记只表示用户要求继续。
  // 仅在本轮确有撤销时扣除前序保留的动作，前序只检查时保留本轮其余授权。
  if(changed&&reserved&&(job.state==='queued'||job.state==='paused')) {
    for(const key of reserved)delete quotes[key]
  }
  return {authorizationQuotes:quotes,authorization:authorizationFrom(quotes),
    deliveryUnclear:job.deliveryUnclear||changed&&event.kind==='cancel'}
}

/** 从 db（DatabaseSync）读取 scope（空间编号）中 job 上次核对后的事件，与已保存上限逐项取交集。reserved 为同任务前序待交付动作，原地更新回合。 */
export function refreshAuthorization(db:DatabaseSync,scope:string,job:Job,reserved?:ReadonlySet<Action>) {
  if(!job.taskId)return
  const rows=db.prepare(`SELECT seq,event FROM local_projects.authorization_events
    WHERE scope=? AND project=? AND task=? AND seq>? ORDER BY seq`).all(scope,job.project,job.taskId,job.authorizationVersion??0)
  for(const row of rows) {
    const event=authorizationEvent.parse(JSON.parse(String(row.event)))
    Object.assign(job,restrictJob(job,event,reserved))
    job.authorizationVersion=Number(row.seq)
  }
}

/** 由 db（DatabaseSync）按 scope（空间编号）和 job（旧派发回合）找回已确认方案的用户原话，缺失时返回 undefined。 */
function confirmedQuestion(db:DatabaseSync,scope:string,job:Job):string|undefined {
  const row=db.prepare(`SELECT json_extract(j.body,'$.sourceQuestion') question
    FROM local_projects.jobs j, json_each(j.body,'$.assignments') a
    WHERE j.scope=? AND j.project=? AND json_extract(j.body,'$.manager')=1
      AND json_extract(j.body,'$.source')='user' AND json_extract(j.body,'$.state')='ended'
      AND json_extract(a.value,'$.started')=1 AND json_extract(a.value,'$.id')=? AND json_extract(a.value,'$.project')=?`)
    .get(scope,job.origin,job.id,job.project)
  return typeof row?.question==='string'?row.question:undefined
}

/** 领取、恢复或重试时，按 task（未加恢复前缀的原始规格正文）重算 job（回合）的授权上限。
 * db（DatabaseSync）、scope（空间编号）用于核对派发来源与后续账本。只更新本次回合，不写入新的授权事件。 */
export function recheckAuthorization(db:DatabaseSync,scope:string,job:Job,task:string) {
  if(job.source==='assignment'&&!job.sourceQuestion)job.sourceQuestion=confirmedQuestion(db,scope,job)
  const original=job.source==='user'?task:job.source==='assignment'?job.sourceQuestion:undefined
  const basis=applyAuthorization(redactSecrets(original??''))
  // 引句是旧解析结果。即使新版识别出更多动作，也只能保留受理时已获准且尚未撤销的部分。
  for(const key of authorizations)if(!job.authorization?.[key])delete basis.quotes[key]
  job.authorizationQuotes=basis.quotes
  job.authorization=authorizationFrom(basis.quotes)
  job.authorizationRuleVersion=authorizationRuleVersion
  job.deliveryUnclear||=basis.deliveryUnclear
  refreshAuthorization(db,scope,job)
}

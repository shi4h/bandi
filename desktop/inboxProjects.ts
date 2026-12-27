import type {DatabaseSync} from 'node:sqlite'
import type {InboxSource} from './inboxSource'
import {planOutcome,planSources,projectArea} from './inboxPlan'
import {queueOutcome,queueSources} from './inboxQueue'

/** 与调用方共享只读快照，独立读取时自行结束。避免同一列表混用撤权前的许可和撤权后的工作。 */
function reading<T>(db:DatabaseSync,read:()=>T) {
  if (db.isTransaction) return read()
  db.exec('BEGIN')
  try {return read()}
  finally {db.exec('ROLLBACK')}
}

/** 省略范围只供主会话汇总。指定范围时先筛选，团队不能借项目任职取得方案、任务或队列。 */
export function projectSources(db:DatabaseSync,scopeId?:string):InboxSource[] {
  return reading(db,()=>{
    const scopes=db.prepare(`SELECT id FROM org_scopes WHERE kind IN ('personal','project')
      AND (? IS NULL OR id=?) ORDER BY rowid`).all(scopeId??null,scopeId??null)
    if (scopeId!==undefined&&!scopes.length) throw Error('SCOPE_DENIED')
    // 每份投影有自己的任职清单，同名项目与重复 Bot 不能共用任务或审批依据。
    return scopes.flatMap(row=>{
      const area=projectArea(db,String(row.id))
      return [...planSources(db,area),...queueSources(db,area)]
    })
  })
}

/** 仅回查原范围已经查实的结果，不为旧通知签发行动凭据。模拟申请没有正式决定表，不能猜测审批结果。 */
export function projectOutcome(db:DatabaseSync,prior:InboxSource):string|undefined {
  return reading(db,()=>{
    const active=db.prepare("SELECT 1 FROM org_scopes WHERE id=? AND kind IN ('personal','project')").get(prior.scopeId)
    if (!active) return
    const area=projectArea(db,prior.scopeId)
    if (prior.target.page==='plan') return planOutcome(db,area,prior)
    if (prior.target.page==='queue') return queueOutcome(db,area,prior)
  })
}

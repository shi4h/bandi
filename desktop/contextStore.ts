import type {DatabaseSync} from 'node:sqlite'
import {initialContext,parseContext,taskContext,type TaskContext} from '../shared/context'

type ContextRow={project:string;task:string;tree?:string}

/** 为 db（已挂载 local_projects 的 DatabaseSync）幂等建表，按个人范围及任务隔离。 */
export function ensureContextTable(db:DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS local_projects.task_context(
    scope TEXT NOT NULL,project TEXT NOT NULL,task TEXT NOT NULL,tree TEXT NOT NULL DEFAULT '',
    updated INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,task))`)
}

/** 解码 body（unknown 数据库字段），返回有效 TaskContext，历史坏 JSON 视为缺失。 */
export function decodeContext(body:unknown):TaskContext|undefined {
  if(typeof body!=='string')return
  try {return parseContext(JSON.parse(body))}catch {return undefined}
}

/** 从 db（DatabaseSync）按 scope 和 task（string 范围及任务编号）读取 TaskContext，缺失返回 undefined。 */
export function readContext(db:DatabaseSync,scope:string,task:string) {
  return decodeContext(db.prepare('SELECT body FROM local_projects.task_context WHERE scope=? AND task=?').get(scope,task)?.body)
}

/** 将 packet（TaskContext）校验后写入 db（DatabaseSync），由 scope（string）与 row（ContextRow 宿主归属）定位。 */
export function writeContext(db:DatabaseSync,scope:string,row:ContextRow,packet:TaskContext) {
  const body=taskContext.parse(packet)
  db.prepare(`INSERT INTO local_projects.task_context(scope,project,task,tree,updated,body) VALUES(?,?,?,?,?,?)
    ON CONFLICT(scope,task) DO UPDATE SET tree=excluded.tree,updated=excluded.updated,body=excluded.body`)
    .run(scope,row.project,row.task,row.tree??'',body.updated,JSON.stringify(body))
}

/** 读取 db（DatabaseSync）中 scope（string）下 row（ContextRow）的 TaskContext。
 * 仅缺失或损坏时按 goal（string 目标）、at（可选 number 时间戳）补建并返回。 */
export function ensureContext(db:DatabaseSync,scope:string,row:ContextRow,goal:string,at?:number):TaskContext {
  const existing=readContext(db,scope,row.task)
  if(existing)return existing
  const packet=initialContext({goal,at})
  writeContext(db,scope,row,packet)
  return packet
}

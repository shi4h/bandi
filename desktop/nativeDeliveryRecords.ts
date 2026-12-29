import type {DatabaseSync} from 'node:sqlite'
import type {DeliveryEdition,DeliveryTarget} from '../shared/nativeDelivery'
import {digest} from './checkoutGitScope'

// 仅保存本次可验收的原件和执行依据。绝对路径从原项目授权重新取得，不把完整聊天、令牌或执行线程存成交付附件。
export type Edition={
  target:DeliveryTarget;view:DeliveryEdition;developer:string;reviewer?:string
  rootId:string;path:string;priorText:string;nextText:string;priorStamp:string;nextStamp?:string;itemId:string
  inventory:string;catalog?:string;git:string;reviewRequired:boolean
}
export type SealedEdition={edition:Edition;seal:string}

/** 只在新库初始化事务内建表。原任务、步骤和实际尝试须已存在，旧演练交付不能据标题补为真实回执。 */
export function initializeNativeDelivery(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  db.exec(`
    CREATE TABLE native_deliveries(
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, scope TEXT NOT NULL, taskId TEXT NOT NULL,
      planVersion INTEGER NOT NULL, number INTEGER NOT NULL, attemptId TEXT NOT NULL UNIQUE REFERENCES queue_attempts(id),
      stage TEXT NOT NULL, body TEXT NOT NULL, seal TEXT NOT NULL,
      FOREIGN KEY(scope,taskId,planVersion) REFERENCES plan_versions(scope,taskId,version),
      UNIQUE(scope,taskId,number));
    CREATE INDEX native_delivery_task ON native_deliveries(scope,taskId,planVersion,seq);
    CREATE TABLE native_delivery_events(
      requestId TEXT PRIMARY KEY, edition TEXT NOT NULL REFERENCES native_deliveries(id),
      action TEXT NOT NULL, digest TEXT NOT NULL, at TEXT NOT NULL, prior TEXT NOT NULL, result TEXT NOT NULL);
  `)
}

/** 索引只用来定位，材料和任务归属必须一起通过封存检查，损坏或串版不降级为一份未提交的新材料。 */
function unpack(row:Record<string,unknown>):SealedEdition {
  const body=String(row.body),seal=String(row.seal)
  if(digest(body)!==seal)throw Error('OUTCOME_UNKNOWN')
  const edition:Edition=JSON.parse(body),{target,view}=edition
  if(target.scopeId!==row.scope||target.taskId!==row.taskId||target.version!==row.planVersion||
    view.version!==target.version||view.id!==row.id||view.number!==row.number||
    view.stage!==row.stage||view.attemptId!==row.attemptId)throw Error('OUTCOME_UNKNOWN')
  return {edition,seal}
}

/** 按本范围与任务读最近一份证据。版本过滤由调用方显式校验，防止用户改派后误把上一版当成本版。 */
export function latestDelivery(db:DatabaseSync,scope:string,taskId:string) {
  const row=db.prepare('SELECT * FROM native_deliveries WHERE scope=? AND taskId=? ORDER BY seq DESC LIMIT 1').get(scope,taskId)
  return row?unpack(row):undefined
}

/** 只供服务端逐版核权，不能直接交给窗口。先验证封存，损坏的版本不能作为新意见的来源。 */
export function deliveryVersions(db:DatabaseSync,target:DeliveryTarget) {
  return db.prepare(`SELECT * FROM native_deliveries WHERE scope=? AND taskId=? AND planVersion<=? ORDER BY seq`)
    .all(target.scopeId,target.taskId,target.version).map(row=>unpack(row).edition)
}

/** 核实页面读取的原件封存号，短事务内只写一版决定。没有旧号时只允许首提，任何尝试最多建一份记录。 */
export function saveDelivery(db:DatabaseSync,edition:Edition,prior?:string) {
  const {target,view}=edition,body=JSON.stringify(edition),seal=digest(body)
  if(prior) {
    const result=db.prepare(`UPDATE native_deliveries SET stage=?,body=?,seal=? WHERE id=? AND scope=?
      AND taskId=? AND planVersion=? AND number=? AND attemptId=? AND seal=?`)
      .run(view.stage,body,seal,view.id,target.scopeId,target.taskId,target.version,view.number,view.attemptId,prior)
    if(result.changes!==1)throw Error('REVISION_CONFLICT')
  } else {
    // 保留每次真实写入及后续退回，不能用同一开发尝试重建证据来绕开一次确认。
    db.prepare(`INSERT INTO native_deliveries(id,scope,taskId,planVersion,number,attemptId,stage,body,seal)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(view.id,target.scopeId,target.taskId,target.version,view.number,view.attemptId,view.stage,body,seal)
  }
  return seal
}

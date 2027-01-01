import {z} from 'zod'

// 只记录本机目录身份、仓库相对名称和对象指纹。其他任务原有的改动只保留路径摘要。
const identity=z.string().regex(/^[a-f0-9]{64}$/)
const objectId=z.string().regex(/^[a-f0-9]{40}$/)
const repository=z.strictObject({repository:z.string().min(1).max(255),identity,branch:z.string().min(1).max(1024),head:objectId})
const snapshot=z.strictObject({root:identity,reason:z.string().max(300).optional()})
export const deliveryBaseline=snapshot.extend({repositories:z.array(repository.extend({dirty:z.array(identity).max(512)})).max(12)})
export type DeliveryBaseline=z.infer<typeof deliveryBaseline>

// 空字符串表示文件不存在，其余值由文件模式和完整 Git 对象号组成。base 可指向已核验的快进基线。
const fingerprint=z.string().regex(/^(?:100(?:644|755) [a-f0-9]{40})?$/)
// 返修的增量补丁从前一版开始，实际 Git 提交仍从已核实的 HEAD 开始。
const change=z.strictObject({path:z.string().min(1).max(4096),before:fingerprint,headBefore:fingerprint.optional(),after:fingerprint,working:fingerprint.optional()})
export const deliveryEvidence=snapshot.extend({repositories:z.array(repository.extend({base:objectId,
  files:z.array(change).min(1).max(80)})).max(12)})
export type DeliveryEvidence=z.infer<typeof deliveryEvidence>

export type RepositoryAudit={repository:string;branch:string;base:string;commit?:string;dirty?:boolean;reason?:string}
/** remaining 仅列出可以继续核验的未完成仓库。任一仓库证据异常时清空，防止自动重放。 */
export type DeliveryAudit={state:'verified'|'partial'|'pending'|'unknown';checkedAt:number;push:'unknown';reason?:string;
  repositories:RepositoryAudit[];remaining:string[]}

/** 核对 audit（可选本机交付证据）是否满足 request（用户原文解析的交付要求），返回 boolean。
 * 只核销指定分支上的纯提交。其他分支的提交和本机证据都不能替代推送回执。 */
export function confirmedLocalCommit(audit?:DeliveryAudit,request?:import('./authorization').DeliveryRequest) {
  return !!request?.commit&&!request.push&&audit?.state==='verified'&&audit.repositories.length>0&&
    audit.repositories.every(repo=>!!repo.commit&&(!request.branch||repo.branch===request.branch))
}

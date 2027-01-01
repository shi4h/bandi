import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import type {GitCommitRepoResult,Job} from '../shared/agent'
import {deliveryEvidence,type DeliveryAudit,type DeliveryEvidence} from '../shared/deliveryEvidence'
import type {Candidate} from '../shared/projectIndex'
import {reconcileDelivery} from './deliveryEvidence'
import {atomic} from './queueRecords'

/** 仅存在宿主的提交意图。操作编号写入本机 reflog，不进入提交正文或推送内容。 */
export type CommitIntent={action:string;parent:string;material:string;objects:[string,string][];push:boolean;permit?:string;
  state:'prepared'|'committing'|'failed'|'verified';commit?:string;ownerPid?:number;upstreamHead?:string;history?:string}
type QuickReceipt={identity:string;result:GitCommitRepoResult;paths:string[];intent?:CommitIntent}

/** 新签收只替换已结清的历史。准备中断仍需原回合凭据，旧表缺回执按未知处理。 */
export function pendingDelivery({intent,result}:QuickReceipt) {
  if(!intent)return !result.pushed&&(!result.commit||!!result.warning)
  if(intent.state==='failed')return false
  return intent.state!=='verified'||(intent.push&&!result.pushed)
}

/** 只在宿主保存对象指纹。按来源回合关联，清除对话时一并清理，界面仅获得脱敏核验结果。 */
export class DeliveryJournal {
  /** db（DatabaseSync）为本机附加库，scope（string）是当前空间编号。旧回合没有指纹时不推测交付结果。 */
  constructor(private db:DatabaseSync,private scope:string) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.delivery_evidence(
      job TEXT PRIMARY KEY, identity TEXT NOT NULL, evidence TEXT, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_projects.quick_receipts(
        job TEXT NOT NULL,root TEXT NOT NULL,repo TEXT NOT NULL,identity TEXT NOT NULL,result TEXT NOT NULL,paths TEXT NOT NULL,
        intent TEXT,PRIMARY KEY(job,root,repo));
      CREATE TRIGGER IF NOT EXISTS local_projects.delete_quick_receipts AFTER DELETE ON jobs BEGIN
        DELETE FROM quick_receipts WHERE job=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS local_projects.delete_delivery_evidence AFTER DELETE ON jobs BEGIN
        DELETE FROM delivery_evidence WHERE job=OLD.id;
      END;`)
    if(!db.prepare('PRAGMA local_projects.table_info(quick_receipts)').all().some(row=>row.name==='intent'))
      db.exec('ALTER TABLE local_projects.quick_receipts ADD COLUMN intent TEXT')
  }

  /** 同任务续聊沿用逐仓最近回执。新提交关联当前回合，核实和补推写回原提交回合。 */
  quick(job:string,root:Candidate,editionId?:string) {
    const query=this.db.prepare(`SELECT r.job,r.repo,r.identity,r.result,r.paths,r.intent FROM local_projects.quick_receipts r
      JOIN local_projects.jobs j ON j.id=r.job
      JOIN local_projects.jobs current ON current.scope=j.scope AND current.project=j.project AND j.seq<=current.seq
      WHERE current.id=? AND r.root=? AND j.scope=? AND (? IS NULL OR r.repo=?)
        AND json_extract(j.body,'$.taskId')=json_extract(current.body,'$.taskId')
        AND json_extract(j.body,'$.tree') IS json_extract(current.body,'$.tree')
      ORDER BY j.seq,r.rowid`)
    const read=(repo:string|null=null)=>{
      const entries=new Map<string,QuickReceipt>()
      for(const row of query.all(job,root.identity,this.scope,repo,repo)) {
        const result=JSON.parse(String(row.result)) as GitCommitRepoResult
        result.sourceJob??=String(row.job) // A05 旧记录以原表主键为准
        if(result.sourceJob!==row.job||result.repo!==row.repo)throw Error('交付回执与来源回合或仓库不符，请核对。')
        if(editionId&&result.sourceJob===job&&result.editionId!==editionId)throw Error('交付回执与签收版本不符，请核对。')
        const intent=row.intent?JSON.parse(String(row.intent)) as CommitIntent:undefined
        entries.set(result.repo,{identity:String(row.identity),result,paths:JSON.parse(String(row.paths)),intent})
      }
      // 先取逐仓最后一笔，避免错误地恢复曾被后续明确结果取代的旧意图。
      if(editionId)for(const [name,entry] of entries) {
        if(entry.result.sourceJob!==job&&!pendingDelivery(entry))entries.delete(name)
      }
      return entries
    }
    const receipts=read()
    const verify=(repo:string)=>{
      if(!isDeepStrictEqual(read(repo).get(repo),receipts.get(repo)))throw Error('交付回执已变化，请重新扫描。')
    }
    const save=(identity:string,result:GitCommitRepoResult,paths:string[],intent?:CommitIntent)=>{
      atomic(this.db,()=>{
        verify(result.repo)
        this.db.prepare(`INSERT INTO local_projects.quick_receipts(job,root,repo,identity,result,paths,intent) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(job,root,repo) DO UPDATE SET identity=excluded.identity,result=excluded.result,paths=excluded.paths,intent=excluded.intent`)
          .run(result.sourceJob??job,root.identity,result.repo,identity,JSON.stringify(result),JSON.stringify(paths),intent?JSON.stringify(intent):null)
      })
      receipts.set(result.repo,{identity,result,paths,intent})
    }
    return {job,receipts,save,verify}
  }

  /** 用 job（任务回合）、root（已验证目录）、evidence（可选核验证据）、snapshot（原始脱敏补丁）记录一次变更边界。
   * 写入前先登记空边界。若执行被中断，旧任务的成功记录无法冒充新改动。 */
  save(job:Job,root:Candidate,evidence?:DeliveryEvidence,snapshot='') {
    if(!job.taskId||job.usedReference)return
    const valid=deliveryEvidence.safeParse(evidence)
    const body=valid.success&&valid.data.root===root.identity?JSON.stringify(valid.data):null
    this.db.prepare('INSERT OR REPLACE INTO local_projects.delivery_evidence(job,identity,evidence,snapshot) VALUES(?,?,?,?)')
      .run(job.id,root.identity,body,body?snapshot:'')
  }

  /** 在 job（目标回合）之前或当轮查找同任务、目录、工作树的最近变更。root（Candidate）身份变更时返回空结果。 */
  source(job:Job,root:Candidate) {
    if(!job.taskId||job.usedReference)return
    const row=this.db.prepare(`SELECT e.*, j.body FROM local_projects.jobs j JOIN local_projects.delivery_evidence e ON e.job=j.id
      WHERE j.scope=? AND j.project=? AND json_extract(j.body,'$.taskId')=?
        AND j.seq<=(SELECT seq FROM local_projects.jobs WHERE id=? AND scope=?)
      ORDER BY j.seq DESC LIMIT 1`).get(this.scope,job.project,job.taskId,job.id,this.scope)
    if(!row||row.identity!==root.identity)return
    const prior:Job=JSON.parse(String(row.body))
    if(prior.tree!==job.tree||prior.origin!==job.origin||prior.cwd!==root.path||prior.usedReference)return
    const parsed=deliveryEvidence.safeParse(JSON.parse(String(row.evidence)))
    return {job:prior,evidence:parsed.success?parsed.data:undefined,snapshot:String(row.snapshot)}
  }

  /** 为 job（任务回合）在 root（实际检出目录）核实提交，main 是工作树所属的可选主仓 Candidate。
   * 返回 Promise<DeliveryAudit>。所有失败只报告证据不足，禁止根据客户端口头回报补写提交号。 */
  async inspect(job:Job,root:Candidate,main?:Candidate):Promise<DeliveryAudit> {
    const source=this.source(job,root)
    return reconcileDelivery(root,source?.evidence,main)
  }
}

/** 将 next（已重新核验的候选）与 prior（可选旧指纹）按 audit（可选本地核验结果）合并，返回完整 DeliveryEvidence。
 * 部分提交时仅允许替换所有剩余仓库；保留已完成仓库的原始基线。 */
export function mergeDeliveryEvidence(next:DeliveryEvidence,prior?:DeliveryEvidence,audit?:DeliveryAudit):DeliveryEvidence {
  if(audit?.state!=='partial')return next
  const remaining=new Set(audit.remaining)
  if(!remaining.size||!prior||prior.root!==next.root||prior.reason||next.reason||next.repositories.length!==remaining.size||
    next.repositories.some(row=>!remaining.delete(row.repository)))throw Error('剩余仓库范围已变化，请核实交付记录。')
  const done=prior.repositories.filter(row=>!audit.remaining.includes(row.repository))
  return deliveryEvidence.parse({...next,repositories:[...done,...next.repositories]})
}

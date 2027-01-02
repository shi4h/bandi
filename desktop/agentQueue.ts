import type {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {authorizations} from '../shared/authorization'
import {atomic,fingerprint} from './queueRecords'
import {pendingOutcome,retryableStates,type AgentStart,type CallTrace,type Job,type TurnChoice,type agentRoles} from '../shared/agent'
export {retryableStates} from '../shared/agent'

export type RunSpec={assignees?:Job['assignees'];verification?:Job['verification'];cmd:AgentStart;task:string;choice?:TurnChoice;role:keyof typeof agentRoles;
  identity:string;delegation?:Job['delegation'];projectRevision?:number;settings?:string;policySnapshot?:Job['policySnapshot'];proposalFingerprint?:string}
export type QueueEntry={job:Job;spec:RunSpec}

/** 进度、阶段回执和最终结算使用同一归属。无方案的只读任务和独立会话按空值匹配。 */
export const attemptBinding=`json_extract(body,'$.attempt')=? AND json_extract(body,'$.taskId') IS ?
  AND json_extract(body,'$.confirmedPlan.job') IS ? AND json_extract(body,'$.confirmedPlan.version') IS ?
  AND json_extract(body,'$.confirmedPlan.execution') IS ?
  AND json_extract(body,'$.attemptActor.configuration') IS ?`

export function attemptValues(job:Job) {
  const plan=job.confirmedPlan
  return [job.attempt??null,job.taskId??null,plan?.job??null,plan?.version??null,plan?.execution??null,job.attemptActor?.configuration??null]
}

/** 内置客户端在 dispose 等到原进程 close 后仍会保留的失联原因。 */
export function closedCallReason(reason:unknown):reason is string {
  return typeof reason==='string'&&['pipe','protocol','rejected','stop','timeout'].includes(reason)
}

// 控制和领取核对同一组持久绑定。等待答复时正文允许为 attention，运行位仍属原回合。
const runBinding=`r.seq=j.seq AND r.scope=j.scope AND r.project=j.project
  AND json_extract(j.body,'$.id')=j.id AND json_extract(j.body,'$.taskId')=r.task
  AND json_extract(j.body,'$.project')=r.project AND json_extract(r.spec,'$.cmd.project')=r.project
  AND r.state=CASE WHEN j.running=1 THEN 'running' ELSE json_extract(j.body,'$.state') END`

// 只投影已登记目录。排队、已领取待启动、运行及失联共享同一份路径清单。
const treePaths=`CASE WHEN json_type(j.body,'$.flow')='array' THEN
  (SELECT json_group_array(json_extract(step.value,'$.checkout.path')) FROM json_each(j.body,'$.flow') step
    WHERE json_type(step.value,'$.checkout.path')='text') END trees`

/** 任务下的每轮工作只使用一个持久编号。排队项仅存宿主已核验的参数，原生会话、许可和进程均在领取后重新建立。 */
export class AgentQueue {
  /** db（已挂载项目索引的 DatabaseSync），scope（个人范围 UUID）。首次打开时为已有任务补充队列能力。 */
  constructor(private db:DatabaseSync,private scope:string) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.agent_runs(
        seq INTEGER PRIMARY KEY,scope TEXT NOT NULL,project TEXT NOT NULL,task TEXT NOT NULL,
        spec TEXT NOT NULL,state TEXT NOT NULL,priority INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS local_projects.run_order ON agent_runs(scope,state,priority,seq);
      CREATE INDEX IF NOT EXISTS local_projects.run_task ON agent_runs(task,seq);
      CREATE TABLE IF NOT EXISTS local_projects.agent_controls(
        scope TEXT NOT NULL,request TEXT NOT NULL,job TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        action TEXT NOT NULL,PRIMARY KEY(scope,request));
      CREATE INDEX IF NOT EXISTS local_projects.running_jobs ON jobs(scope) WHERE running=1;
      CREATE INDEX IF NOT EXISTS local_projects.unresolved_jobs ON jobs(scope,project)
        WHERE json_extract(body,'$.state')='interrupted';
      CREATE TRIGGER IF NOT EXISTS local_projects.run_verification AFTER UPDATE OF body ON jobs
        WHEN json_extract(NEW.body,'$.verification') IS NOT json_extract(OLD.body,'$.verification') BEGIN
          UPDATE agent_runs SET spec=json_set(spec,'$.verification',json_extract(NEW.body,'$.verification')) WHERE seq=NEW.seq;
        END;
      CREATE TRIGGER IF NOT EXISTS local_projects.run_changed AFTER UPDATE OF running ON jobs
        WHEN NEW.running<>OLD.running OR NEW.running=0 BEGIN
          UPDATE agent_runs SET state=json_extract(NEW.body,'$.state') WHERE seq=NEW.seq;
          UPDATE agent_tasks SET state=json_extract(NEW.body,'$.state') WHERE latest=NEW.seq AND id=json_extract(NEW.body,'$.taskId');
        END;`)
  }

  /** 运行位只表示本服务可控制的执行。失联的原回合保留在 jobs，独立会话也占用名额。 */
  recover() {
    atomic(this.db,()=>{
      this.db.prepare(`UPDATE local_projects.jobs SET running=0,body=json_set(
        json_remove(body,'$.runningSince','$.activity','$.finished'),'$.state','interrupted',
        '$.phase','上次连接中断，结果待核实','$.approvals',json('[]'),'$.error',?,
        '$.hasTrace',json(CASE WHEN EXISTS(SELECT 1 FROM local_projects.agent_traces t WHERE t.job=jobs.id)
          THEN 'true' ELSE 'false' END))
        WHERE running=1 AND scope=?`).run(pendingOutcome,this.scope)
      this.pauseDependents()
    })
  }

  /** 领取后只有仍持有原回合的执行者可回写。恢复事务撤下运行位，旧调用随即失效。 */
  owns(job:Job) {
    return !!this.db.prepare(`SELECT 1 FROM local_projects.jobs WHERE scope=? AND project=? AND id=? AND running=1
      AND ${attemptBinding}`).get(this.scope,job.project,job.id,...attemptValues(job))
  }

  /** 只结算本次调用的原始空档案。重复终态沿用首份落库时间，异义或失去所有权均不得覆盖。 */
  settleTrace(job:Job,initial:string,trace:CallTrace) {
    return atomic(this.db,()=>{
      if(!this.owns(job)||trace.attempt!==job.attempt)return false
      const saved=this.db.prepare('UPDATE local_projects.agent_traces SET body=? WHERE job=? AND id=? AND body=?')
        .run(JSON.stringify(trace),job.id,trace.id,initial)
      if(saved.changes)return true
      const prior=this.db.prepare('SELECT body FROM local_projects.agent_traces WHERE job=? AND id=?').get(job.id,trace.id)
      if(!prior)return false
      const original:CallTrace=JSON.parse(String(prior.body))
      return !!original.finished&&!!trace.finished&&isDeepStrictEqual(original,JSON.parse(JSON.stringify({...trace,finished:original.finished})))
    })
  }

  /** 与原回合失联在同一事务暂停后续工作，触发器同步队列和任务索引。 */
  pauseDependents() {
    this.db.prepare(`UPDATE local_projects.jobs SET running=0,body=json_set(body,
      '$.state','paused','$.phase','前序结果待核实','$.error',?)
      WHERE scope=? AND seq IN (SELECT r.seq FROM local_projects.agent_runs r
        JOIN local_projects.jobs prior ON prior.scope=r.scope AND prior.project=r.project
          AND json_extract(prior.body,'$.taskId')=r.task AND prior.seq<r.seq
        WHERE r.scope=? AND r.state='queued' AND json_extract(prior.body,'$.state')='interrupted')`)
      .run(pendingOutcome,this.scope,this.scope)
  }

  /** 同一份占用投影包含路由、独立回合和子仓。事务已提交但尚未进入 active 的预留也参与竞争。 */
  occupied(running:boolean) {
    const where=running?'j.running=1':"j.running=0 AND json_extract(j.body,'$.state')='interrupted'"
    // 审核、测试等阶段可能已换引擎。重开后只读原尝试未结束的档案，旧库无档案时沿用回合记录。
    return this.db.prepare(`SELECT j.id,j.project,json_extract(j.body,'$.taskId') task,json_extract(j.body,'$.cwd') cwd,
      ${treePaths},
      CASE WHEN j.running=0 AND json_type(j.body,'$.flow[0].unit')='object' THEN
        (SELECT json_group_array(json_array(json_extract(a.body,'$.engine'),json_extract(a.body,'$.model')))
          FROM local_projects.agent_traces a JOIN json_each(j.body,'$.flow') step ON json_extract(step.value,'$.id')=json_extract(a.body,'$.unit')
          WHERE a.job=j.id AND json_extract(a.body,'$.attempt')=json_extract(j.body,'$.attempt') AND json_extract(a.body,'$.finished') IS NULL
          AND json_extract(step.value,'$.status') IN ('running','interrupted')) END lanes,
      coalesce(json_extract(t.body,'$.engine'),json_extract(j.body,'$.engine')) engine,
      coalesce(json_extract(t.body,'$.model'),json_extract(j.body,'$.model')) model,
      max(1,(SELECT count(*) FROM json_each(j.body,'$.flow') step
        WHERE json_extract(step.value,'$.status') IN ('running','interrupted'))) slots
      FROM local_projects.jobs j LEFT JOIN local_projects.agent_traces t ON t.rowid=(
        SELECT a.rowid FROM local_projects.agent_traces a WHERE a.job=j.id AND j.running=0
          AND json_extract(a.body,'$.attempt')=json_extract(j.body,'$.attempt') AND json_extract(a.body,'$.finished') IS NULL
        ORDER BY a.rowid DESC LIMIT 1)
      WHERE j.scope=? AND ${where}`).all(this.scope)
  }

  /** 读当前个人范围内尚未核实终态的实际占用，兼容旧库和没有 agent_runs 的独立回合。 */
  unresolved() {
    return this.occupied(false)
  }

  /** 只签发本尝试所有失联调用均已关闭的核对快照。缺失的档案、旧尝试及未完子步骤均保占。 */
  stopReview(job:Job):Job['stopReview'] {
    if(job.state!=='interrupted'||!job.attempt||!Array.isArray(job.lostCalls)||!job.lostCalls.length)return
    const rows=this.db.prepare(`SELECT t.id,t.body FROM local_projects.agent_traces t
      JOIN local_projects.jobs j ON j.id=t.job WHERE j.scope=? AND j.project=? AND j.id=? AND j.running=0
        AND json_extract(j.body,'$.attempt')=? AND json_extract(t.body,'$.attempt')=?
        AND json_extract(t.body,'$.finished') IS NULL ORDER BY t.rowid`)
      .all(this.scope,job.project,job.id,job.attempt,job.attempt)
    const outstanding=job.flow?.filter(step=>step.status==='interrupted'||step.status==='running').length??0
    if(rows.length!==job.lostCalls.length||rows.length!==Math.max(1,outstanding))return
    const calls=[]
    for(const row of rows) {
      const trace:CallTrace=JSON.parse(String(row.body))
      if(!trace.id||trace.id!==row.id||!job.lostCalls.includes(trace.id)||!closedCallReason(trace.closeReason))return
      if(!Number.isSafeInteger(trace.created)||!trace.closedAt||!Number.isSafeInteger(trace.closedAt)||
        trace.closedAt<trace.created||trace.closedAt>Date.now())return
      calls.push({id:trace.id,stage:trace.stage,closedAt:trace.closedAt})
    }
    const digest=fingerprint([this.scope,job.project,job.taskId,job.id,job.attempt,rows,job.cwd,job.diff,job.git,job.steps,job.flow,job.deliveryRequest])
    return {digest,calls}
  }

  /** 最后一项占用核实后仍保持暂停，后继须由用户明确恢复，再由领取入口复验前序。 */
  reviewDependents(job:Job) {
    if(!job.taskId||this.unresolved().some(row=>row.task===job.taskId))return
    this.db.prepare(`UPDATE local_projects.jobs SET body=json_set(body,
      '$.phase','已暂停','$.error','上一轮需要核实，请检查后继续。',
      '$.predecessorAttempt',?,'$.predecessor',json_object('id',?,'state','stopped','confirmed',json('false')))
      WHERE seq IN (SELECT j.seq FROM local_projects.agent_runs r JOIN local_projects.jobs j ON ${runBinding}
        WHERE r.scope=? AND r.project=? AND r.task=? AND r.state='paused' AND j.running=0
          AND json_extract(j.body,'$.error')=?)`).run(job.attempt??null,job.id,this.scope,job.project,job.taskId,pendingOutcome)
  }

  /** 保存 job（Job）的 spec（RunSpec），seq（SQLite 插入序号）与草稿消费在同一事务内。 */
  add(seq:number|bigint,job:Job,spec:RunSpec) {
    this.db.prepare('INSERT INTO local_projects.agent_runs(seq,scope,project,task,spec,state) VALUES(?,?,?,?,?,?)')
      .run(seq,this.scope,job.project,job.taskId!,JSON.stringify({...spec,verification:job.verification}),job.state)
  }

  /** 启动及重试的请求号就是回合号。同号查收只读原记录，调用方仍需核对原始意图与归属。 */
  receipt(id:string):Job|undefined {
    const row=this.db.prepare('SELECT body FROM local_projects.jobs WHERE scope=? AND id=?').get(this.scope,id)
    if(row)return JSON.parse(String(row.body))
  }

  /** 暂停、继续等操作沿用回合号，按请求保留决定，防止旧窗口重发时控制下一次执行。 */
  controlOnce(request:string,job:string,action:string,apply:()=>undefined|(()=>void)) {
    const after=atomic(this.db,()=>{
      const prior=this.db.prepare('SELECT job,action FROM local_projects.agent_controls WHERE scope=? AND request=?').get(this.scope,request)
      if(prior) {
        if(prior.job!==job||prior.action!==action)throw Error('请求编号已用于其他工作。')
        return
      }
      this.db.prepare('INSERT INTO local_projects.agent_controls(scope,request,job,action) VALUES(?,?,?,?)')
        .run(this.scope,request,job,action)
      return apply()
    })
    after?.()
  }

  /** 按 id（回合 UUID）返回可操作的 QueueEntry，限定在当前个人空间和仍然关联的项目内。 */
  get(id:string):QueueEntry {
    const row=this.db.prepare(`SELECT j.body,r.spec FROM local_projects.jobs j JOIN local_projects.agent_runs r ON ${runBinding}
      JOIN local_projects.folders f ON f.chat=r.project AND f.scope=r.scope WHERE j.scope=? AND j.id=? AND f.path IS NOT NULL`).get(this.scope,id)
    if(!row)throw Error('任务已失效，请刷新任务中心。')
    return {job:JSON.parse(String(row.body)),spec:JSON.parse(String(row.spec))}
  }

  pendingAny() {
    return !!this.db.prepare("SELECT 1 FROM local_projects.agent_runs WHERE scope=? AND state='queued' LIMIT 1").get(this.scope)
  }

  /** 核对 project（项目 UUID）或 task（可选任务 UUID）是否有待派发工作，返回 boolean。 */
  pending(project:string,task?:string) {
    return !!this.db.prepare(`SELECT 1 FROM local_projects.agent_runs WHERE scope=? AND project=? AND (? IS NULL OR task=?)
      AND state IN ('queued','paused') LIMIT 1`).get(this.scope,project,task??null,task??null)
  }

  /** 返回 project（项目 UUID）中仍有交付权限的未执行或可重试任务编号集合 Set<string>。
   * 队列检查所有位置，重试只认未关闭任务的最后一轮，与 control 的资格检查一致。 */
  revocable(project:string) {
    const rows=this.db.prepare(`SELECT DISTINCT r.task FROM local_projects.agent_runs r
      JOIN local_projects.agent_tasks t ON t.id=r.task AND t.scope=r.scope AND t.project=r.project
      JOIN local_projects.jobs j ON j.seq=r.seq AND j.scope=r.scope AND j.project=r.project
      WHERE r.scope=? AND r.project=? AND t.closed=0 AND json_extract(j.body,'$.taskId')=r.task
        AND (r.state IN ('paused','queued','interrupted') OR (t.latest=r.seq AND r.state IN (SELECT value FROM json_each(?))))
        AND EXISTS(SELECT 1 FROM json_each(j.body,'$.authorization') a
          WHERE a.key IN (SELECT value FROM json_each(?)) AND a.type='true')`)
      .all(this.scope,project,JSON.stringify(retryableStates),JSON.stringify(authorizations))
    return new Set(rows.map(row=>String(row.task)))
  }

  /** 按优先级返回队首回合及其直接前序的 UUID 和状态。核对凭据只对同一任务内的这一次结果有效。 */
  ready(id?:string) {
    return this.db.prepare(`SELECT j.id,r.project,r.task,prior.id previousId,p.state previous,
      json_extract(prior.body,'$.attempt') previousAttempt,f.identity,f.path,c.revision projectRevision,
      (p.seq IS NOT (SELECT max(b.seq) FROM local_projects.jobs b WHERE b.scope=r.scope AND b.project=r.project
        AND json_extract(b.body,'$.taskId')=r.task AND b.seq<r.seq AND json_extract(b.body,'$.question') IS NOT '/compact'
        AND (json_extract(b.body,'$.replayable')=1 OR json_type(b.body,'$.proposal')='object' OR b.seq=p.seq))) missingPrevious,
      json_extract(j.body,'$.engine') engine,json_extract(j.body,'$.model') model,
      json_extract(j.body,'$.cwd') cwd,
      (json_extract(r.spec,'$.cmd.worktree') AND json_extract(j.body,'$.tree') IS NULL) worktree,${treePaths},
      (json_type(j.body,'$.predecessor.confirmed')='true' AND json_extract(j.body,'$.predecessor.id')=prior.id
        AND json_extract(j.body,'$.predecessorAttempt') IS json_extract(prior.body,'$.attempt')
        AND json_extract(j.body,'$.predecessor.state')=p.state) confirmed
      FROM local_projects.agent_runs r JOIN local_projects.jobs j ON ${runBinding}
      JOIN local_projects.folders f ON f.chat=r.project AND f.scope=r.scope AND f.path IS NOT NULL
      JOIN chats c ON c.scope=r.scope AND c.id=r.project
      JOIN local_projects.agent_tasks t ON t.scope=r.scope AND t.project=r.project AND t.id=r.task AND t.closed=0 AND t.latest>=r.seq
      LEFT JOIN local_projects.agent_runs p ON p.seq=(SELECT max(a.seq) FROM local_projects.agent_runs a
        WHERE a.scope=r.scope AND a.project=r.project AND a.task=r.task AND a.seq<r.seq)
      LEFT JOIN local_projects.jobs prior ON prior.seq=p.seq AND prior.scope=r.scope AND prior.project=r.project
      WHERE r.scope=? AND r.state='queued' AND j.running=0 ${id?'AND j.id=?':''}
        AND (p.seq IS NULL OR (prior.running=0 AND json_extract(prior.body,'$.taskId')=r.task
          AND json_extract(prior.body,'$.state')=p.state AND json_extract(prior.body,'$.id')=prior.id))
        AND NOT EXISTS(SELECT 1 FROM local_projects.agent_runs earlier
        WHERE earlier.scope=r.scope AND earlier.project=r.project AND earlier.task=r.task
          AND earlier.seq<r.seq AND earlier.state IN ('running','queued','paused','interrupted'))
      ORDER BY r.priority DESC,r.seq`).all(this.scope,...(id?[id]:[]))
  }

  /** 变更 job（已核权 Job）的 priority（boolean，加急）。仅排队中生效。 */
  prioritize(job:Job,priority:boolean) {
    const result=this.db.prepare(`UPDATE local_projects.agent_runs SET priority=? WHERE scope=? AND state='queued'
      AND seq=(SELECT seq FROM local_projects.jobs WHERE id=?)`).run(Number(priority),this.scope,job.id)
    if(!result.changes)throw Error('仅排队中的工作可调整优先级。')
  }

  /** 返回 scope 内尚未执行的工作量和队首状态，按任务编号索引。 */
  counts() {
    const rows=this.db.prepare(`SELECT j.id,r.task,q.n,q.urgent,r.state,json_extract(j.body,'$.phase') phase,
      json_extract(j.body,'$.actor') actor,json_extract(j.body,'$.role') role
      FROM local_projects.agent_runs r JOIN local_projects.jobs j ON j.seq=r.seq JOIN
      (SELECT task,count(*) n,max(priority) urgent,min(seq) first FROM local_projects.agent_runs
      WHERE scope=? AND state IN ('queued','paused') GROUP BY task) q ON r.seq=q.first`).all(this.scope)
    return new Map(rows.map(row=>[String(row.task),{id:String(row.id),pending:Number(row.n),priority:!!row.urgent,head:String(row.state),phase:String(row.phase),
      actor:row.actor?JSON.parse(String(row.actor)) as Job['actor']:undefined,role:row.role?String(row.role):undefined}]))
  }
}

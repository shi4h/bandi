import type {DatabaseSync} from 'node:sqlite'
import {authorizations} from '../shared/authorization'
import type {AgentStart,Job,TurnChoice,agentRoles} from '../shared/agent'

export const retryableStates=['failed','interrupted','stopped','attention','cancelled']

export type RunSpec={verification?:Job['verification'];cmd:AgentStart;task:string;choice?:TurnChoice;role:keyof typeof agentRoles;identity:string;settings?:string;policySnapshot?:Job['policySnapshot']}
export type QueueEntry={job:Job;spec:RunSpec}

/** 任务下的每轮工作只使用一个持久编号。排队项仅存宿主已核验的参数，原生会话、许可和进程均在领取后重新建立。 */
export class AgentQueue {
  /** db（已挂载项目索引的 DatabaseSync），scope（个人范围 UUID）。首次打开时为已有任务补充队列能力。 */
  constructor(private db:DatabaseSync,private scope:string) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.agent_runs(
        seq INTEGER PRIMARY KEY,scope TEXT NOT NULL,project TEXT NOT NULL,task TEXT NOT NULL,
        spec TEXT NOT NULL,state TEXT NOT NULL,priority INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS local_projects.run_order ON agent_runs(scope,state,priority,seq);
      CREATE INDEX IF NOT EXISTS local_projects.run_task ON agent_runs(task,seq);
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

  /** 保存 job（Job）的 spec（RunSpec），seq（SQLite 插入序号）与草稿消费在同一事务内。 */
  add(seq:number|bigint,job:Job,spec:RunSpec) {
    this.db.prepare('INSERT INTO local_projects.agent_runs(seq,scope,project,task,spec,state) VALUES(?,?,?,?,?,?)')
      .run(seq,this.scope,job.project,job.taskId!,JSON.stringify({...spec,verification:job.verification}),job.state)
  }

  /** 按 id（回合 UUID）返回可操作的 QueueEntry，限定在当前个人空间和仍然关联的项目内。 */
  get(id:string):QueueEntry {
    const row=this.db.prepare(`SELECT j.body,r.spec FROM local_projects.jobs j JOIN local_projects.agent_runs r ON r.seq=j.seq
      JOIN local_projects.folders f ON f.chat=r.project AND f.scope=r.scope WHERE j.scope=? AND j.id=? AND f.path IS NOT NULL`).get(this.scope,id)
    if(!row)throw Error('任务已失效，请刷新任务中心。')
    return {job:JSON.parse(String(row.body)),spec:JSON.parse(String(row.spec))}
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
        AND (r.state IN ('paused','queued') OR (t.latest=r.seq AND r.state IN (SELECT value FROM json_each(?))))
        AND EXISTS(SELECT 1 FROM json_each(j.body,'$.authorization') a
          WHERE a.key IN (SELECT value FROM json_each(?)) AND a.type='true')`)
      .all(this.scope,project,JSON.stringify(retryableStates),JSON.stringify(authorizations))
    return new Set(rows.map(row=>String(row.task)))
  }

  /** 按优先级返回队首回合及其直接前序的 UUID 和状态。核对凭据只对同一任务内的这一次结果有效。 */
  ready() {
    return this.db.prepare(`SELECT j.id,r.project,r.task,prior.id previousId,p.state previous
      FROM local_projects.agent_runs r JOIN local_projects.jobs j ON j.seq=r.seq
      LEFT JOIN local_projects.agent_runs p ON p.seq=(SELECT max(a.seq) FROM local_projects.agent_runs a
        WHERE a.scope=r.scope AND a.project=r.project AND a.task=r.task AND a.seq<r.seq)
      LEFT JOIN local_projects.jobs prior ON prior.seq=p.seq AND prior.scope=r.scope AND prior.project=r.project
      WHERE r.scope=? AND r.state='queued' AND NOT EXISTS(SELECT 1 FROM local_projects.agent_runs earlier
        WHERE earlier.task=r.task AND earlier.seq<r.seq AND earlier.state IN ('running','queued','paused'))
      ORDER BY r.priority DESC,r.seq`).all(this.scope)
  }

  /** 变更 job（已核权 Job）的 priority（boolean，加急）。仅排队中生效。 */
  prioritize(job:Job,priority:boolean) {
    const result=this.db.prepare(`UPDATE local_projects.agent_runs SET priority=? WHERE scope=? AND state='queued'
      AND seq=(SELECT seq FROM local_projects.jobs WHERE id=?)`).run(Number(priority),this.scope,job.id)
    if(!result.changes)throw Error('仅排队中的工作可调整优先级。')
  }

  /** 返回 scope 内尚未执行的工作量和队首状态，按任务编号索引。 */
  counts() {
    const rows=this.db.prepare(`SELECT r.task,q.n,q.urgent,r.state,json_extract(j.body,'$.phase') phase FROM local_projects.agent_runs r JOIN local_projects.jobs j ON j.seq=r.seq JOIN
      (SELECT task,count(*) n,max(priority) urgent,min(seq) first FROM local_projects.agent_runs
      WHERE scope=? AND state IN ('queued','paused') GROUP BY task) q ON r.seq=q.first`).all(this.scope)
    return new Map(rows.map(row=>[String(row.task),{pending:Number(row.n),priority:!!row.urgent,head:String(row.state),phase:String(row.phase)}]))
  }
}

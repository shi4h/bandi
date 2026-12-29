import type {DatabaseSync} from 'node:sqlite'
import type {AgentStart,Job,TurnChoice,agentRoles} from '../shared/agent'

export type RunSpec={cmd:AgentStart;task:string;choice?:TurnChoice;role:keyof typeof agentRoles;identity:string;settings:string}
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
      CREATE TRIGGER IF NOT EXISTS local_projects.run_changed AFTER UPDATE OF running ON jobs
        WHEN NEW.running<>OLD.running OR NEW.running=0 BEGIN
          UPDATE agent_runs SET state=json_extract(NEW.body,'$.state') WHERE seq=NEW.seq;
          UPDATE agent_tasks SET state=json_extract(NEW.body,'$.state') WHERE latest=NEW.seq AND id=json_extract(NEW.body,'$.taskId');
        END;`)
  }

  /** 保存 job（Job）的 spec（RunSpec），seq（SQLite 插入序号）与草稿消费在同一事务内。 */
  add(seq:number|bigint,job:Job,spec:RunSpec) {
    this.db.prepare('INSERT INTO local_projects.agent_runs(seq,scope,project,task,spec,state) VALUES(?,?,?,?,?,?)')
      .run(seq,this.scope,job.project,job.taskId!,JSON.stringify(spec),job.state)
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

  /** 按优先级返回各任务队首的回合 UUID 和前序状态。暂停及尚在执行的前序禁止被补充需求越过。 */
  ready() {
    return this.db.prepare(`SELECT j.id,r.project,r.task,
      (SELECT p.state FROM local_projects.agent_runs p WHERE p.task=r.task AND p.seq<r.seq ORDER BY p.seq DESC LIMIT 1) previous
      FROM local_projects.agent_runs r JOIN local_projects.jobs j ON j.seq=r.seq
      WHERE r.scope=? AND r.state='queued' AND NOT EXISTS(SELECT 1 FROM local_projects.agent_runs p
        WHERE p.task=r.task AND p.seq<r.seq AND p.state IN ('running','queued','paused'))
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
    const rows=this.db.prepare(`SELECT r.task,q.n,q.urgent,r.state FROM local_projects.agent_runs r JOIN
      (SELECT task,count(*) n,max(priority) urgent,min(seq) first FROM local_projects.agent_runs
      WHERE scope=? AND state IN ('queued','paused') GROUP BY task) q ON r.seq=q.first`).all(this.scope)
    return new Map(rows.map(row=>[String(row.task),{pending:Number(row.n),priority:!!row.urgent,head:String(row.state)}]))
  }
}

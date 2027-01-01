import type {DatabaseSync} from 'node:sqlite'
import type {AgentCommand,CallBudget,Job} from '../shared/agent'
import {atomic} from './queueRecords'

const noCalls='调用预算已用尽，请追加额度后核对原任务。'
const exhausted=()=>Object.assign(Error(noCalls),{code:'CLI_START'})

// 同一总管目标可包含多个任务。预留按调用档案编号，不能以外层回合或并发席位代替。
const totals=`SELECT m.member,m.permission,b.id,b.revision,b.ceiling AS 'limit',
  (SELECT count(*) FROM local_projects.agent_calls c WHERE c.goal=b.id AND c.state='used') used,
  (SELECT count(*) FROM local_projects.agent_calls c WHERE c.goal=b.id AND c.state='held') held
  FROM local_projects.agent_goals m JOIN local_projects.agent_budgets b ON b.id=m.goal
  AND b.revision=(SELECT max(revision) FROM local_projects.agent_budgets WHERE id=m.goal)
  WHERE m.scope=?`

export class ManagerBudget {
  constructor(private db:DatabaseSync,private scope:string) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.agent_budgets(
      id TEXT NOT NULL,revision INTEGER NOT NULL,ceiling INTEGER NOT NULL CHECK(ceiling>0),PRIMARY KEY(id,revision));
      CREATE TABLE IF NOT EXISTS local_projects.agent_goals(
        scope TEXT NOT NULL,member TEXT NOT NULL,goal TEXT NOT NULL,permission TEXT NOT NULL,PRIMARY KEY(scope,member));
      CREATE TABLE IF NOT EXISTS local_projects.agent_calls(
        trace TEXT PRIMARY KEY,goal TEXT NOT NULL,revision INTEGER NOT NULL,job TEXT NOT NULL,attempt TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('held','used','released')),
        FOREIGN KEY(goal,revision) REFERENCES agent_budgets(id,revision));
      CREATE INDEX IF NOT EXISTS local_projects.agent_call_counts ON agent_calls(goal,state)`)
  }

  /** 与任务受理共用事务。缺省沿用旧工作台行为，已有上限只允许单独追加。 */
  bind(member:string,limit:number,permission:CallBudget['permission']) {
    if(!Number.isSafeInteger(limit)||limit<1)throw Error('请输入有效的正整数调用上限。')
    if(this.get(member))throw Error('已有调用预算，请从原任务追加。')
    this.db.prepare('INSERT INTO local_projects.agent_budgets VALUES(?,1,?)').run(member,limit)
    this.db.prepare('INSERT INTO local_projects.agent_goals VALUES(?,?,?,?)').run(this.scope,member,member,permission)
  }

  /** 已有独立上限不能被另一目标覆盖。 */
  inherit(parent:string,member:string,permission:CallBudget['permission']) {
    const shared=this.check(parent)
    if(!shared)return
    const prior=this.get(member)
    if(prior&&prior.id!==shared.id)throw Error('该任务已有独立调用预算，请回到原卡继续。')
    if(!prior)this.db.prepare('INSERT INTO local_projects.agent_goals VALUES(?,?,?,?)').run(this.scope,member,shared.id,permission)
  }

  list(member?:string) {
    const rows=this.db.prepare(totals+(member?' AND m.member=?':''))
      .all(this.scope,...(member?[member]:[])) as (CallBudget&{member:string})[]
    return new Map(rows.map(({member,...budget})=>[member,{...budget,remaining:budget.limit-budget.used-budget.held}]))
  }

  get(member:string) {return this.list(member).get(member)}

  /** 翻到早期总管卡后仍随列表刷新，仅投影本主会话的目标。 */
  managers(chat:string,budgets:Map<string,CallBudget>) {
    const rows=this.db.prepare(`SELECT m.goal FROM local_projects.agent_goals m
      JOIN local_projects.jobs j ON j.scope=m.scope AND j.id=m.goal AND j.project=?
      WHERE m.scope=? AND m.member=m.goal AND json_extract(j.body,'$.manager')=1`).all(chat,this.scope)
    return Object.fromEntries(rows.map(row=>[row.goal,budgets.get(String(row.goal))!]))
  }

  /** 与 AgentQueue.pauseDependents 一样，通过 run_changed 同步任务状态，席位满时也立即停止后续派发。 */
  private pauseQueued(goal:string) {
    this.db.prepare(`UPDATE local_projects.jobs SET running=0,body=json_set(body,
      '$.state','paused','$.phase','已暂停','$.error',?)
      WHERE scope=? AND running=0 AND seq IN (SELECT r.seq FROM local_projects.agent_runs r
        JOIN local_projects.agent_goals m ON m.scope=r.scope AND m.member=r.task
        WHERE r.scope=? AND r.state='queued' AND m.goal=?)`).run(noCalls,this.scope,this.scope,goal)
  }

  /** 比较用户看到的回合与额度修订。预留耗尽期间追加也不能代替手动恢复。 */
  add({project,taskId,latest,revision,amount}:Extract<AgentCommand,{kind:'budget'}>) {
    if(!Number.isSafeInteger(amount)||amount<1)throw Error('请输入有效的正整数追加次数。')
    return atomic(this.db,()=>{
      const current=this.db.prepare(`SELECT json_extract(r.spec,'$.cmd.permission') permission FROM local_projects.agent_tasks t
        JOIN local_projects.jobs j ON j.seq=t.latest LEFT JOIN local_projects.agent_runs r ON r.seq=j.seq
        WHERE t.scope=? AND t.project=? AND t.id=? AND t.closed=0 AND j.id=? AND j.scope=t.scope AND j.project=t.project`)
        .get(this.scope,project,taskId,latest)
      const manager=taskId===latest&&this.db.prepare(`SELECT 1 FROM local_projects.jobs WHERE scope=? AND project=? AND id=?
        AND json_extract(body,'$.manager')=1 AND json_extract(body,'$.origin')=?`).get(this.scope,project,latest,project)
      const budget=this.get(taskId)
      if(current&&!budget&&revision===0) {
        const permission=current.permission==='ask'||current.permission==='edit'?current.permission:'read'
        this.bind(taskId,amount,permission)
        return
      }
      if(!(current||manager)||!budget||budget.revision!==revision)throw Error('任务或调用预算已变化，请刷新后核对。')
      const ceiling=budget.limit+amount
      if(!Number.isSafeInteger(ceiling))throw Error('调用预算超出可计数范围。')
      if(!budget.remaining)this.pauseQueued(budget.id)
      this.db.prepare('INSERT INTO local_projects.agent_budgets VALUES(?,?,?)').run(budget.id,revision+1,ceiling)
      // 在途调用保留原许可，尚未取得下一阶段席位的调用与排队项一样需要重新确认。
      if(!budget.remaining)return {goal:budget.id,error:exhausted()}
    })
  }

  check(member:string) {
    const budget=this.get(member)
    if(budget&&budget.remaining<=0)throw exhausted()
    return budget
  }

  /** 与调用档案一起提交，客户端只能在事务成功后启动。 */
  reserve(job:Job,trace:string,member=job.taskId??job.id) {
    const budget=this.check(member)
    if(!budget)return
    this.db.prepare("INSERT INTO local_projects.agent_calls VALUES(?,?,?,?,?,'held')")
      .run(trace,budget.id,budget.revision,job.id,job.attempt!)
    let settled=false
    return (state:'used'|'released')=>{
      if(settled)return
      atomic(this.db,()=>{
        const result=this.db.prepare("UPDATE local_projects.agent_calls SET state=? WHERE trace=? AND job=? AND attempt=? AND state='held'")
          .run(state,trace,job.id,job.attempt!)
        if(result.changes&&state==='used'&&this.get(member)?.remaining===0)this.pauseQueued(budget.id)
      })
      settled=true
    }
  }
}

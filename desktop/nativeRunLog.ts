import type {DatabaseSync} from 'node:sqlite'
import type {Approval,Step,StopReceipt} from '../shared/agent'
import type {NativeDecision,NativeTrace} from '../shared/nativeRun'
import type {NativeQueueResult,NativeQueueRun} from './nativeQueue'

// 本表只有投递与执行证据。排队、额度、停止及任务状态完全由 queue_attempts 和 org_work 负责。
export function initializeNativeRuns(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  db.exec(`CREATE TABLE native_run_log(
    attempt_id TEXT PRIMARY KEY REFERENCES queue_attempts(id),item_id TEXT NOT NULL REFERENCES queue_items(id),
    scope_id TEXT NOT NULL,task_id TEXT NOT NULL,version INTEGER NOT NULL,step TEXT NOT NULL,
    engine TEXT NOT NULL,model TEXT NOT NULL,input TEXT NOT NULL,answer TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'unknown',submitted_at TEXT,started_at TEXT,first_at TEXT,ended_at TEXT,
    tokens INTEGER,detail TEXT,receipt TEXT,actions TEXT NOT NULL DEFAULT '[]',steps TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY(scope_id,step) REFERENCES org_work(scope,id));
    CREATE INDEX native_run_items ON native_run_log(item_id);
    CREATE INDEX native_task_history ON native_run_log(scope_id,task_id,version,step);`)
}

type Entry={
  attempt_id:string,version:number,engine:string,model:string,input:string,answer:string,state:string,
  submitted_at:string|null,started_at:string|null,first_at:string|null,ended_at:string|null,
  tokens:number|null,detail:string|null,actions:string,steps:string,receipt:string|null,actual:string
}
const stages:Record<string,string>={done:'本步完成',failed:'本步未完成',unknown:'待核实',stopped:'已停止',
  notStarted:'未投递',running:'执行中',claimed:'已领取',stopping:'正在核实停止结果'}

/** 仅按实际尝试回查。意外退出后未完成的决定失效，不能从表中恢复许可或把尚未结算的输出算作交付。 */
export function runHistory(db:DatabaseSync,itemId:string,live?:NativeTrace):NativeTrace[]{
  const rows=db.prepare(`SELECT n.*,a.state actual FROM native_run_log n JOIN queue_attempts a
    ON a.id=n.attempt_id AND a.itemId=n.item_id WHERE n.item_id=? ORDER BY n.rowid DESC`).all(itemId) as Entry[]
  return rows.map(row=>{
    if(live?.attemptId===row.attempt_id)return structuredClone(live)
    const actions=JSON.parse(row.actions) as NativeDecision[]
    for(const action of actions)if(!action.answer)action.answer='已失效，未授予权限'
    // 丢失结算回执时保留原输出，但不能将展示的文字视作引擎已完成的依据。
    const stage=stages[row.actual]??stages.unknown
    return {attemptId:row.attempt_id,engine:row.engine,model:row.model,version:row.version,
      input:row.input,answer:row.answer,stage,detail:row.detail??undefined,tokens:row.tokens??undefined,
      submittedAt:row.submitted_at??undefined,startedAt:row.started_at??undefined,
      firstAt:row.first_at??undefined,endedAt:row.ended_at??undefined,actions,steps:JSON.parse(row.steps),
      receipt:row.receipt?JSON.parse(row.receipt):undefined}
  })
}

/** 一个实例只对应已经预留的原尝试。先记账再投递，只有回调能填开始、首响和真实用量。 */
export class RunLog {
  readonly data:NativeTrace
  private last=0
  private sealed=false
  constructor(private db:DatabaseSync,ctx:NativeQueueRun) {
    const {item,preview,ticket}=ctx
    const {version,engine}=item.source
    this.data={attemptId:ticket.id,engine,model:preview.model,input:preview.input,version,
      answer:'',stage:'已领取，核对客户端',actions:[],steps:[]}
    db.prepare(`INSERT INTO native_run_log(attempt_id,item_id,scope_id,task_id,version,step,engine,model,input)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(ticket.id,item.id,item.scope,item.taskId,version,item.step,engine,preview.model,preview.input)
  }

  /** 每次决定与状态变化都同步落账。正常输出合并写入，避免流式分片过多拖慢其他正在排队的工作。 */
  save(state:NativeQueueResult='unknown') {
    if(this.sealed)return
    const d=this.data
    const actions=d.actions.map(({permit:_,...row})=>row)
    this.db.prepare(`UPDATE native_run_log SET answer=?,state=?,submitted_at=?,started_at=?,first_at=?,ended_at=?,
      tokens=?,detail=?,receipt=?,actions=?,steps=? WHERE attempt_id=?`).run(d.answer,state,d.submittedAt??null,
      d.startedAt??null,d.firstAt??null,d.endedAt??null,d.tokens??null,d.detail??null,
      d.receipt?JSON.stringify(d.receipt):null,JSON.stringify(actions),JSON.stringify(d.steps),d.attemptId)
    this.last=performance.now()
  }

  /** 原生回合提交与真正启动分列，永不根据经过时间、工具文字或进程结束猜测启动。 */
  mark(which:'submittedAt'|'startedAt') {
    if(this.data[which]||this.sealed)return
    this.data[which]=new Date().toISOString()
    this.data.stage=which==='submittedAt'?'已投递，等待启动回执':'正在执行'
    this.save()
  }

  /** 客户端给的是累计文本，保留首个有效片段的时间。超长或不完整回报不能提交验收。 */
  text(body:string) {
    if(this.sealed)return
    if(body.length>256000)throw Error('SOURCE_LIMIT')
    // 终态后由宿主整理的说明或经过复查的整段答复不是首个客户端片段，缺失时保留未知。
    const first=!this.data.firstAt&&!this.data.endedAt&&body.trim()
    if(first)this.data.firstAt=new Date().toISOString()
    this.data.answer=body
    if(first||performance.now()-this.last>400)this.save()
  }

  /** 保留原工具标识的最新状态。回报属于记录，不能通过工具事件触发命令、写入或权限决定。 */
  step(change:Step) {
    const steps=this.data.steps
    const pos=steps.findIndex(step=>step.id===change.id)
    if(pos>=0)steps[pos]=change
    else if(steps.length<100)steps.push(change)
    if(performance.now()-this.last>400)this.save()
  }

  /** 部分客户端只能提供停止终态。独立保留其真实查询能力，不将单向取消通知当作回执。 */
  receipt(change:Partial<StopReceipt>) {
    this.data.receipt={...this.data.receipt,...change}
    this.save()
  }

  /** 持久化本次收到的差异或命令原文。决定许可仅在内存里流转，不随重开恢复。 */
  request(value:Omit<Approval,'id'>,id:string,expiresAt:number) {
    const action:NativeDecision={...value,id,requestedAt:new Date().toISOString(),expiresAt}
    this.data.actions.push(action)
    this.data.stage=value.input?'等待用户补充':'等待本人授权'
    this.save()
    return action
  }

  /** 仅按真实终态收尾，投递结果未知时不写客户端结束时间。队列最终归属仍由原尝试的状态裁决。 */
  finish(state:NativeQueueResult,detail?:string) {
    this.data.detail=detail
    this.data.stage=stages[state]
    this.save(state)
    this.sealed=true
  }
}

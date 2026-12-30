import type {DatabaseSync} from 'node:sqlite'
import {agentRoles,verificationStepPrefix,type AgentPolicy,type CallTrace,type Job} from '../shared/agent'
import type {CliEngine,RoleSettings} from '../shared/local'
import {adviceMinimum,adviceWindow,type ScheduleAdvice} from '../shared/schedulingAdvice'
import {verificationState} from '../shared/verification'

type Engines={personalDefault?:CliEngine;personalRoles?:RoleSettings}
type Check='test'|'review'
type Route={engine:CliEngine;model:string}
type Trace=Pick<CallTrace,'role'|'engine'|'model'|'stage'|'finished'|'failed'|'truncated'>
type Counts=Omit<ScheduleAdvice,'reason'|'check'>&Record<Check,number>
const writers=['development','docs','test'] as const
const checks=['test','review'] as const

/** 按 role（主执行或核验职责）、policy（AgentPolicy）和 engines（本机 Engines）返回当前默认 Route。
 * 顺序与 AgentManager.target 的未点名分支一致，手动指定过的其他客户端不计入当前组合。 */
function route(role:ScheduleAdvice['role']|Check,policy:AgentPolicy,engines:Engines):Route|undefined {
  const local=policy.roles?.[role]
  const selected=local?.engine?local:engines.personalRoles?.[role]
  const engine=selected?.engine||engines.personalDefault
  if(engine)return {engine,model:selected?.engine===engine?selected.model:''}
}

/** 按 job（Job）的最终核验、traces（Trace[]，最近调用在前）、policy（AgentPolicy）和 engines（Engines）
 * 返回单回合计数或 undefined。失败依据是宿主采信的未通过报告，调用异常、截断、待核实与跳过均不能充当结论。 */
function sample(job:Job,traces:Trace[],policy:AgentPolicy,engines:Engines):Counts|undefined {
  const role=writers.find(key=>agentRoles[key]===job.role)
  if(!role||!job.finished||job.usedReference||job.manager||job.proposal||job.consultation||job.question==='/compact')return
  const writer=route(role,policy,engines)
  if(!writer||job.engine!==writer.engine||job.model!==writer.model)return
  const state=verificationState.safeParse(job.verification).data
  if(!state?.assessment||state.repairing||!Array.isArray(job.steps))return
  const outcomes=Object.values(state.checks)
  const failed=outcomes.includes('fail')
  if(outcomes.includes('unknown')||role==='test'&&!['pass','fail'].includes(state.checks.test))return
  // 交付预检在测试明确失败后可直接停止，审核尚未安排也应保留该失败样本。
  if(failed) {
    if(state.verified)return
  }else if(!state.verified||job.state!=='ended'||!outcomes.includes('pass')||outcomes.includes('pending'))return
  const reports=job.steps.filter(step=>typeof step?.id==='string'&&step.id.startsWith(verificationStepPrefix)).reverse()
  // 返修、补审和交付可能形成多条调用。只看最终核验对应的执行阶段，交付动作不计入主执行表现。
  for(const key of new Set([role,...checks])) {
    const verdict=key==='test'||key==='review'?state.checks[key]:undefined
    if(verdict==='off'||verdict==='pending')continue
    const target=route(key,policy,engines)
    const trace=traces.find(item=>item.role===agentRoles[key]&&item.stage!=='执行交付')
    if(!target||!trace?.finished||trace.failed||trace.truncated||trace.engine!==target.engine||trace.model!==target.model)return
    if(verdict) {
      const report=reports.find(step=>typeof step.title==='string'&&step.title.startsWith(agentRoles[key]+' · '))
      const title=agentRoles[key]+(verdict==='pass'?' · 通过':' · 未通过')
      if(report?.title!==title||report.state!==(verdict==='pass'?'done':'failed'))return
    }
  }
  const kind=job.confirmedPlan?.delivery?'delivery':job.repair?'repair':role
  return {kind,role,...writer,passed:Number(!failed),failed:Number(failed),
    test:Number(state.checks.test==='fail'),review:Number(state.checks.review==='fail')}
}

/** 将 counts（Counts，同类任务、当前角色路由的回合计数）转为 ScheduleAdvice。
 * 失败至少两次且占一半才建议独立核查。优先核查问题较多的环节，主测任务交由另一职责复核。 */
function explain(counts:Counts):ScheduleAdvice {
  const {test,review,...totals}=counts
  const {passed,failed,role}=totals
  if(failed<2||failed<passed)return {...totals,reason:'建议沿用常规分工。'}
  const check=role==='test'||review>test?'review':'test'
  const reason='测试未通过 '+test+' 次，审核未通过 '+review+' 次。建议优先安排'+agentRoles[check]+'独立核查。'
  return {...totals,check,reason}
}

/** 从宿主回合和调用账本派生项目内建议。仅清除水位持久化，建议本身不写入任务、模型设置或记忆。 */
export class SchedulingAdvice {
  /** 在 db（已挂载项目库的 DatabaseSync）中增量建表，scope（string）取当前本机个人空间。 */
  constructor(private db:DatabaseSync,private scope:string) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.schedule_watermarks(
      scope TEXT NOT NULL,project TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(scope,project))`)
  }

  /** 读取 project（项目编号 string）最近的核验结果，按 policy（AgentPolicy）和 engines（Engines）
   * 过滤失效路由，返回 ScheduleAdvice[]。限制扫描范围以便负责人面板轮询，调用正文不进入聚合。 */
  read(project:string,policy:AgentPolicy,engines:Engines):ScheduleAdvice[] {
    const rows=this.db.prepare(`SELECT j.id,j.body,(
      SELECT json_group_array(json_object('role',json_extract(t.body,'$.role'),'engine',json_extract(t.body,'$.engine'),
        'model',json_extract(t.body,'$.model'),'stage',json_extract(t.body,'$.stage'),'finished',json_extract(t.body,'$.finished'),
        'failed',json_extract(t.body,'$.failed'),'truncated',json_extract(t.body,'$.truncated')) ORDER BY t.rowid DESC)
      FROM local_projects.agent_traces t WHERE t.job=j.id AND json_valid(t.body) AND json_extract(t.body,'$.id')=t.id
    ) traces FROM local_projects.jobs j WHERE j.scope=? AND j.project=? AND j.running=0
      AND j.seq>coalesce((SELECT seq FROM local_projects.schedule_watermarks WHERE scope=? AND project=?),0)
      AND json_valid(j.body) AND json_extract(j.body,'$.state') IN ('ended','attention','failed')
      AND json_extract(j.body,'$.verification.assessment')=1 ORDER BY j.seq DESC LIMIT ?`)
    const groups=new Map<ScheduleAdvice['kind'],Counts>()
    for(const row of rows.iterate(this.scope,project,this.scope,project,adviceWindow)) {
      const job:Job=JSON.parse(String(row.body))
      if(job.project!==project||job.id!==row.id)continue
      const result=sample(job,JSON.parse(String(row.traces)),policy,engines)
      if(!result)continue
      const group=groups.get(result.kind)
      if(!group)groups.set(result.kind,result)
      else {
        group.passed+=result.passed
        group.failed+=result.failed
        group.test+=result.test
        group.review+=result.review
      }
    }
    return [...groups.values()].filter(group=>group.passed+group.failed>=adviceMinimum).map(explain)
  }

  /** 清除 project（项目编号 string）现有建议，单条语句记录本项目当前受理序号，重复操作幂等。 */
  clear(project:string):void {
    this.db.prepare(`INSERT INTO local_projects.schedule_watermarks(scope,project,seq)
      SELECT ?,?,coalesce(max(seq),0) FROM local_projects.jobs WHERE scope=? AND project=?
      ON CONFLICT(scope,project) DO UPDATE SET seq=max(seq,excluded.seq)`).run(this.scope,project,this.scope,project)
  }
}

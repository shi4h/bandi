import {useState} from 'react'
import {actorLabel,allowsGoal,agentRoles,permissions,type AgentCommand,type Job} from '../shared/agent'
import {renderAuthorization} from '../shared/authorization'
import {planCriteria} from '../shared/planCriteria'

/** 展示 job（Job）保存的方案。perform（AgentCommand 异步回调）仅接收宿主编号和版本，
 * revise（无参回调）在看板打开原任务，在会话定位输入框。返回当前方案卡或 null。 */
export function Proposal({job,perform,revise,onBoard=false}:{job:Job;perform:(cmd:AgentCommand)=>Promise<boolean>;revise:()=>void;onBoard?:boolean}) {
  const [busy,setBusy]=useState(false)
  const {proposal,taskId,flow}=job
  if(!proposal||!taskId)return null
  const {version,status,body,delivery}=proposal
  const assignee=job.assignees?.[proposal.role]
  const assignment=assignee&&<>
    {job.deliveryOwner&&<p><b>交付人　</b>{actorLabel(job.deliveryOwner)}</p>}
    {(['docs','test','review'] as const).map(role=>{
      const member=job.assignees?.[role]
      return member&&member!==assignee?<p key={role}><b>{agentRoles[role]}　</b>{actorLabel(member)} · {member.engine}</p>:null
    })}
    <p><b>执行成员　</b>{actorLabel(assignee)} · {[assignee.engine,assignee.model].filter(Boolean).join(' / ')}</p></>
  const authorization=job.authorization&&renderAuthorization(job.authorization)
  const pending=status==='pending'&&job.state==='attention'&&allowsGoal(job,'cancel')
  const label={drafting:'拟定中',pending:'待确认',confirmed:proposal.automatic?'自主派发':'已确认',superseded:'已被新版替代',cancelled:'已取消'}[status]
  /** 使用 action（确认或取消枚举）提交当前版本，返回 Promise<void>，请求失败可重试。 */
  async function decide(action:'confirm'|'cancel') {
    if(!taskId||busy||!pending)return
    setBusy(true)
    try {await perform({kind:'proposal',action,project:job.project,taskId,job:job.id,version})}
    finally {setBusy(false)}
  }
  if(delivery) {
    // 原话与分支保留作核对依据；动作以当前仍获准的范围为准，撤销后不能按旧卡扩大授权。
    const actions=[delivery.commit&&job.authorization?.commit&&'提交',delivery.push&&job.authorization?.push&&'推送']
      .filter(Boolean).join('并')
    const branch=delivery.branch??'当前分支'
    const title='交付确认 v'+version
    const fields=<>
      <p><b>原文　</b>{job.question}</p>
      <p><b>范围　</b>{body?.scope??job.name}</p>
      <p><b>分支　</b><code>{branch}</code></p>
      {assignment}
      <p><b>动作　</b>{actions||'授权已撤销'}</p>
      {!body?.scope.includes(job.cwd)&&<small>目录　{job.cwd}</small>}
    </>
    if(status==='confirmed')return <details className="detailCard assignment" aria-label={title}>
      <summary>{label} · {actions} · {branch}</summary>{fields}
    </details>
    return <section className="detailCard assignment" aria-label={title}>
      <div className="spread"><b>{title}</b><span>{label}</span></div>
      {fields}
      {pending&&!job.decision&&job.error&&<p role="alert" className="warm">{job.error}</p>}
      {pending&&<div className="row">
        <button className="btn primary" disabled={busy||!actions||!allowsGoal(job,'confirm')} onClick={()=>decide('confirm')}>确认交付</button>
        {onBoard&&<button className="link" disabled={busy||!allowsGoal(job,'revise')} onClick={revise}>查看详情 / 修订</button>}
        <button className="link" disabled={busy} onClick={()=>decide('cancel')}>取消交付</button>
      </div>}
    </section>
  }
  if(!body)return null
  const title='需求方案 v'+version
  const base=flow?.at(-1)?.base
  const fields=<>
    <p><b>需求原文　</b>{job.question}</p>
    <p><b>目标　</b>{body.goal}</p>
    <p><b>主要流程　</b>{body.logic}</p>
    <p><b>范围　</b>{body.scope}</p>
    <div><b>验收条件</b>{planCriteria(proposal).map(item=>
      <p key={item.id}><small>{item.id}　</small>{item.text}</p>)}</div>
    <p><b>{proposal.worktree?'源目录':'执行目录'}　</b>{job.cwd}</p>
    {base?<p><b>并行工作树基点　</b>{base.branch} · <code>{base.head}</code>。各模块仅在各自工作树的指定目录开发，另建一棵联测树。建树和整合分别申请许可。</p>
      :proposal.worktree&&<p><b>独立工作树基点　</b>从创建时的 HEAD 新建独立工作树。</p>}
    {flow&&<div><b>分工</b>{flow.map(step=><p key={step.id}>
      {step.label}{step.folder&&'（'+step.folder+'）'} · {agentRoles[step.role]} · {step.after.length
        ?'依赖 '+step.after.map(n=>flow[n-1]?.label??'步骤 '+n).join('、'):'无前置依赖'}
      {step.unit&&<><br/>{step.unit.objective} · {step.unit.criteria.join('、')}<br/>
        写入 {step.folder} · 只读 {step.unit.reads.map(r=>r.folder).join('、')||'无附加目录'}<br/>
        {step.unit.conflicts.length?'读写冲突，串行等待 '+step.unit.conflicts.join('、'):step.after.length?'等待上游':'范围独立，可并行'} · {step.unit.reason}</>}
      {step.initial&&<small>　基线指纹 <code>{step.initial}</code></small>}
    </p>)}</div>}
    {assignment}
    <p><b>执行权限　</b>{agentRoles[proposal.role]} · {permissions[proposal.permission]}
      {base&&'。模块开发和联测按需确认，联测禁止修改文件。'}</p>
    <p><b>本轮交付授权　</b>{job.deliveryUnclear?'交付结果待核实，暂停自动交付':authorization||'不会自动提交、推送、发布或删除'}</p>
  </>
  if(!pending&&status!=='drafting')return <details className="detailCard assignment" aria-label={title}>
    <summary>{title} · {label}</summary>{fields}
  </details>
  return <section className="detailCard assignment" aria-label={title}>
    <div className="spread"><b>{title}</b><span>{label}</span></div>
    {fields}
    {pending&&!job.decision&&job.error&&<p role="alert" className="warm">{job.error}</p>}
    {pending&&<div className="row">
      <button className="btn primary" disabled={busy||!allowsGoal(job,'confirm')} onClick={()=>decide('confirm')}>{job.delegation?.mode==='batch'?'确认整版并派发':'确认执行'}</button>
      <button className="link" disabled={busy||!allowsGoal(job,'revise')} onClick={revise}>{onBoard?'查看详情 / 修订':'修订方案'}</button>
      <button className="link" disabled={busy} onClick={()=>decide('cancel')}>取消方案</button>
    </div>}
  </section>
}

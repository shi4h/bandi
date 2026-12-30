import {useState} from 'react'
import {agentRoles,permissions,type AgentCommand,type Job} from '../shared/agent'
import {renderAuthorization} from '../shared/authorization'

/** 展示 job（Job）保存的方案。perform（AgentCommand 异步回调）仅接收宿主编号和版本，
 * revise（无参回调）定位原任务输入框，返回当前方案卡或 null。 */
export function Proposal({job,perform,revise}:{job:Job;perform:(cmd:AgentCommand)=>Promise<boolean>;revise:()=>void}) {
  const [busy,setBusy]=useState(false)
  const {proposal,taskId}=job
  if(!proposal?.body||!taskId)return null
  const {version,status,body}=proposal
  const delivery=job.authorization&&renderAuthorization(job.authorization)
  const pending=status==='pending'&&job.state==='attention'
  const label={drafting:'拟定中',pending:'待确认',confirmed:'已确认',superseded:'已被新版替代',cancelled:'已取消'}[status]
  /** 使用 action（确认或取消枚举）提交当前版本，返回 Promise<void>，请求失败可重试。 */
  async function decide(action:'confirm'|'cancel') {
    if(!taskId||busy||!pending)return
    setBusy(true)
    try {await perform({kind:'proposal',action,project:job.project,taskId,job:job.id,version})}
    finally {setBusy(false)}
  }
  return <section className="detailCard assignment" style={{overflowWrap:'anywhere',whiteSpace:'pre-wrap'}} aria-label={'需求方案 v'+version}>
    <div className="spread"><b>需求方案 v{version}</b><span>{label}</span></div>
    <p><b>目标　</b>{body.goal}</p>
    <p><b>主要流程　</b>{body.logic}</p>
    <p><b>范围　</b>{body.scope}</p>
    <p><b>验收方法　</b>{body.acceptance}</p>
    {pending&&<>
      <small>{agentRoles[proposal.role]} · {permissions[proposal.permission]} · {proposal.worktree?'新建独立工作树':job.cwd}</small>
      <small>{delivery?'本轮授权交付 · '+delivery:'不会自动提交、推送、发布或删除'}</small>
      <div className="row">
        <button className="btn" disabled={busy} onClick={()=>decide('confirm')}>确认执行</button>
        <button className="link" disabled={busy} onClick={revise}>修订方案</button>
        <button className="link" disabled={busy} onClick={()=>decide('cancel')}>取消方案</button>
      </div>
    </>}
  </section>
}

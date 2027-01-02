import {useState} from 'react'
import {callAmount,permissions,type AgentCommand,type AssignmentEvidence,type CallBudget} from '../shared/agent'
import {editionStatus} from '../shared/workbenchDelivery'

type Props={project:string;taskId:string;latest:string;budget?:CallBudget;perform:(command:AgentCommand)=>Promise<boolean>}

/** 追加只提交次数和用户看到的版本，恢复、重试和签收各走原入口。 */
export function BudgetForm({project,taskId,latest,budget,perform}:Props) {
  const [saving,setSaving]=useState(false)
  const [failed,setFailed]=useState(false)
  const revision=budget?.revision??0
  return <details className="detailCard" open={budget?.remaining===0||undefined}>
    <summary>{budget?<>{budget.id===taskId?'调用预算':'总管共享预算'} · 已用 {budget.used} · 预留 {budget.held} · 剩余 {budget.remaining} / {budget.limit}</>:'设置任务调用预算'}</summary>
    {budget&&<p>权限上限　{permissions[budget.permission]}{budget.remaining===0&&' · 暂停新增调用'}</p>}
    <small>{budget?'追加只增加次数。请另行确认方案、授权操作或恢复任务。':'从设置后开始累计，含后续分工、验证和重试。'}</small>
    <form className="row" key={revision} onSubmit={async event=>{
      event.preventDefault()
      const amount=Number(new FormData(event.currentTarget).get('amount'))
      if(saving||!callAmount.safeParse(amount).success)return
      setSaving(true)
      try {setFailed(!await perform({kind:'budget',project,taskId,latest,revision,amount}))}
      finally {setSaving(false)}
    }}>
      <label>{budget?'追加次数':'调用上限'} <input name="amount" type="number" required min={1} max={Number.MAX_SAFE_INTEGER-(budget?.limit??0)} style={{width:84}}/></label>
      <button className="btn" disabled={saving}>{budget?'追加额度':'设置预算'}</button>
    </form>
    {failed&&<p role="alert">预算未更新，请核对最新任务和额度。</p>}
  </details>
}

export function GoalEvidence({value,open}:{value:AssignmentEvidence;open:()=>void}) {
  const {edition}=value
  const status={drafting:'拟定中',pending:'待确认',confirmed:'已确认',superseded:'已被新版替代',cancelled:'已取消'}[value.status]
  return <details>
    <summary>方案 v{value.version} · {status} · {permissions[value.permission]}</summary>
    <p>目标　{value.goal}</p><p>范围　{value.scope}</p>
    <b>验收条件</b>{value.criteria.map(item=><p key={item.id}>{item.id}　{item.text}</p>)}
    {value.followUp&&<p>跟进记录　{value.followUp.action} · {value.followUp.reason}</p>}
    {edition&&<>
      <p>成果 v{edition.version} · {editionStatus[edition.stage]} · {edition.files} 个文件
        {edition.unresolved!==undefined&&<> · {edition.unresolved} 项待核销</>}</p>
      <p>本版回执　开发 {edition.execution?.slice(0,8)??'缺失'} · 测试 {edition.test?.slice(0,8)??'缺失'} · 独审 {edition.review?.slice(0,8)??'缺失'}</p>
      {edition.command&&<p>测试命令　<code>{edition.command}</code></p>}
      {edition.reason&&<p>{edition.reason}</p>}
    </>}
    <button className="link" onClick={open}>查看原任务与验收依据</button>
  </details>
}

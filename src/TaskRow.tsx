import {useEffect,useId,useRef,useState} from 'react'
import {Check,Ellipsis,History,Square} from 'lucide-react'
import {parseDeliveryRequest} from '../shared/authorization'
import {policyPending} from '../shared/policy'
import {reviewBlocked} from '../shared/workbenchDelivery'
import {actorLabel,allowsGoal,type GoalDecision,agentRoles,pendingOutcome,retryableStates,type AgentCommand,type AgentTask,type Approval,type Job} from '../shared/agent'
import {projectLabel,type projectChoices} from './CommandPalette'
import {CodeBlock,MessageBody} from './MessageBody'
import {formatElapsed,stageOwner} from './boardTasks'
import {RoleAvatar} from './RoleAvatar'
import {Proposal} from './Proposal'
import {TaskReport,deliveryStopped,DeliveryFacts} from './TaskReport'
import {TaskMemory} from './ProjectMemory'
import {BudgetForm,GoalEvidence} from './ManagerBudget'

export const jobStates={queued:'排队中',paused:'已暂停',cancelled:'已取消',running:'执行中',ended:'回合结束',failed:'执行异常',attention:'待处理',stopped:'已停止',interrupted:'待核实'}
export type JobControl=Extract<AgentCommand,{kind:'control'}>['action']

/** 精简审批说明：把长绝对路径与原始 diff 分离为易懂摘要 + 可折叠代码细节，减轻普通用户阅读负担。 */
export function summarizeApproval(approval:Approval,cwd?:string):{summary?:string;files?:string[];extra?:string} {
  const raw=(approval.detail??'').trim()
  if(!raw)return {}
  const lines=raw.split('\n')
  const isFile=(approval.title??'').includes('修改文件')||lines.some(line=>line.startsWith('修改 '))
  const shorten=(path:string)=>{
    const clean=path.trim()
    if(cwd&&clean.startsWith(cwd+'/'))return clean.slice(cwd.length+1)
    if(clean.startsWith('/')) {
      const parts=clean.split('/').filter(Boolean)
      return parts.length>3?parts.slice(-3).join('/'):clean
    }
    return clean
  }
  if(isFile) {
    const idx=lines.findIndex(line=>line.startsWith('修改 '))
    if(idx>=0) {
      const rawList=lines[idx].slice(3).trim()
      const files=rawList.split(/[、,]\s*/).map(shorten).filter(Boolean)
      const before=lines.slice(0,idx).filter(line=>line.trim()&&line.trim()!==cwd).join('\n')
      const after=lines.slice(idx+1).join('\n').trim()
      return {summary:before||undefined,files:files.length?files:undefined,extra:after||undefined}
    }
  }
  const filtered=lines.filter(line=>line.trim()!==cwd).map(line=>{
    const trimmed=line.trim()
    if(cwd&&trimmed.startsWith(cwd+'/'))return '目录：'+trimmed.slice(cwd.length+1)
    return line
  })
  const text=filtered.join('\n').trim()||raw
  const bodyLines=text.split('\n')
  if(bodyLines.length>4||text.length>220) {
    return {summary:bodyLines.slice(0,2).join('\n'),extra:raw}
  }
  return {summary:text}
}

/** 为 job（string 回合编号）的 approval（Approval 当前请求）渲染表单。answer 将用户选择交回宿主核验。 */
export function ApprovalForm({job,cwd,approval,answer}:{job:string;cwd?:string;approval:Approval;answer:(value:string)=>void}) {
  const [value,setValue]=useState('')
  const parsed=summarizeApproval(approval,cwd)
  const hasAlways=approval.options.some(option=>option.includes('始终'))
  return <div id={'approval-'+job+'-'+approval.id} className="permissionBox">
    <div className="spread permissionHead">
      <b>{approval.title}</b>{approval.actor&&<small>{actorLabel(approval.actor)}</small>}
      {parsed.files&&<small className="permissionCount">涉及 {parsed.files.length} 个文件</small>}
    </div>
    {parsed.summary&&<p className="permissionSummary">{parsed.summary}</p>}
    {parsed.files&&<ul className="permissionFiles" aria-label="涉及修改的文件">
      {parsed.files.slice(0,6).map(file=><li key={file} title={file}>{file}</li>)}
      {parsed.files.length>6&&<li className="moreFiles">等共 {parsed.files.length} 个文件</li>}
    </ul>}
    {parsed.extra&&<details className="permissionDiff">
      <summary>{parsed.files?'查看具体代码改动':'查看详细说明'}</summary>
      <pre>{parsed.extra}</pre>
    </details>}
    <div className="row">{approval.options.map(option=>{
      const primary=hasAlways?option.includes('始终'):(option.includes('允许')||option==='继续')
      return <button className={'btn'+(primary?' primary':'')} key={option} onClick={()=>answer(option)}>{option}</button>
    })}
      {approval.fileScope&&<small>点「始终允许」后，本{approval.fileScope==='task'?'任务':'回合'}当前目录内的普通文件修改将自动放行，可随时恢复逐次确认。</small>}
      {approval.command&&<small>仅允许本次执行。再次运行同一命令也需确认。</small>}
    </div>
    {approval.input&&<form className="row" onSubmit={event=>{event.preventDefault();if(value.trim())answer(value)}}>
      <input className="flex" value={value} aria-label="补充信息" onChange={event=>setValue(event.target.value)}/>
      <button className="btn primary" disabled={!value.trim()}>答复</button></form>}
  </div>
}

/** 根据 job（运行中的 Job）推断阶段流水线节点与当前索引，用于可视化阶段进度条。 */
function runStages(job:Job):{labels:string[];current:number} {
  if(job.flow&&job.flow.length>0) {
    const runningIndex=job.flow.findIndex(step=>step.status==='running')
    const firstPending=job.flow.findIndex(step=>step.status==='pending'||step.status==='blocked')
    const current=runningIndex>=0?runningIndex:firstPending>=0?firstPending:job.flow.length-1
    return {labels:job.flow.map(step=>step.label),current}
  }
  if(job.proposal?.status==='drafting')return {labels:['需求分析','方案拟定'],current:1}
  if(job.confirmedPlan?.delivery)return {labels:['交付预检','执行交付','提交核验'],current:job.deliveryRequest?1:0}
  const labels=job.confirmedPlan?['方案确认','开发实现','测试验证','代码审核']:['理解需求','执行处理','结果核验']
  const text=(job.activity?.stage??job.phase??'')+' '+(job.role??'')
  if(/审核|审查|复核|review/i.test(text))return {labels,current:labels.length-1}
  if(/测试|验证|test/i.test(text))return {labels,current:Math.min(2,labels.length-1)}
  if(/开发|修复|实现|编写|执行/.test(text))return {labels,current:1}
  return {labels,current:job.confirmedPlan?1:0}
}

/** 显示 job（运行中的 Job）当前阶段的实际回调、阶段进度条与静默时长，返回进度行。等待审批时由审批表单接管。 */
export function RunActivity({job}:{job:Job}) {
  const [now,tick]=useState(Date.now)
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000)
    return ()=>clearInterval(timer)
  },[])
  const activity=job.activity
  const elapsed=(job.elapsedMs??0)+Math.max(0,now-(job.runningSince??job.created))
  const idle=Math.max(0,now-(activity?.updated??activity?.since??job.runningSince??job.created))
  const stage=activity?.stage??job.phase
  const waiting=idle>=10000
  const action=activity?.action
  const label=waiting?'等待'+stage+'返回':activity?.writing?stage+' · 正在输出回复':action?stage+' · 最新操作':stage
  const pipeline=runStages(job)
  return <div className="runActivity" aria-label="实时进展">
    <ol className="runPipeline row" aria-label="执行阶段进度">
      {pipeline.labels.map((name,i)=>{
        const state=i<pipeline.current?'done':i===pipeline.current?'active':'todo'
        return <li key={name+':'+i} className={'runStage row '+state} aria-current={state==='active'?'step':undefined}>
          <span className="stageDot" aria-hidden="true">{state==='done'?<Check size={10}/>:i+1}</span>
          <span>{name}</span>
        </li>
      })}
    </ol>
    <div className="row"><b>{label}</b>{!!activity?.operations&&<span>本阶段 {activity.operations} 项操作</span>}
      <span>已运行 {formatElapsed(elapsed)}</span>
      {waiting&&<span>{activity?.updated?'上次更新于 '+formatElapsed(idle)+'前':'本阶段已等待 '+formatElapsed(idle)}</span>}
    </div>
    {action&&<div className="runAction" title={action}>{action}</div>}
  </div>
}

type TaskRowProps={
  budget?:AgentTask['budget'];budgetTarget?:string
  repair?:()=>void;edition?:AgentTask['edition'];inspectEdition?:()=>void
  job:Job;latest:boolean;historical?:boolean;fileGrant?:string;names:ReturnType<typeof projectChoices>
  file:(path:string)=>void;answer:(id:string,value:string)=>void;dispatch:(id:string)=>void;control:(action:JobControl)=>void;history:()=>void
  perform:(command:AgentCommand)=>Promise<boolean>;manage:(project:string,job?:string)=>void;openSource:(project:string,task:string)=>void
  stop:()=>void;retry:()=>void;resume:()=>void;inspectDiff?:()=>void;commit?:()=>void;finish?:()=>Promise<void>|void
}

/** 为已确认方案或快捷交付的回合生成通俗易懂的用户气泡文案，避免暴露内部版本号（如「重试 v5」）。 */
function confirmedLabel(job:Job) {
  const plan=job.confirmedPlan
  if(!plan)return job.question
  if(plan.delivery) {
    const actions=[plan.delivery.commit&&'提交',plan.delivery.push&&'推送'].filter(Boolean).join('并')||'交付'
    const branch=plan.delivery.branch?`（${plan.delivery.branch}）`:''
    return (job.retryOf?`重新检查并${actions}`:`${actions}代码`)+branch
  }
  if(plan.automatic&&!job.retryOf)return '自主派发方案 v'+plan.version
  return job.retryOf?'重新执行方案':'确认执行方案'
}

/** 仅呈现宿主当前决策。历史跟进和成员原文保留在明细中。 */
function GoalStatus({value}:{value:GoalDecision}) {
  if(value.stage==='history')return null
  return <p aria-label="目标进展">
    {value.willContinue&&<b>自动跟进 · </b>}{value.next}
    {value.remainingFixes!==undefined&&<small> · 本轮剩余返修 {value.remainingFixes} 次</small>}
    {value.blocker&&<><br/><span className="warm">{value.blocker}</span></>}
  </p>
}

/** 展示 job（Job），采用三层降噪：精简抬头、核心结论/决策卡、折叠技术明细。 */
export function TaskRow({job,latest,historical,budget,budgetTarget,fileGrant,names,file,answer,stop,retry,resume,dispatch,control,history,perform,manage,openSource,inspectDiff,commit,finish,edition,inspectEdition,repair}:TaskRowProps) {
  const menuId=useId()
  const menuRef=useRef<HTMLDivElement>(null)
  const project=names.get(job.project)
  const label=project?.duplicate?projectLabel(project):undefined
  const unresolved=job.state==='interrupted'||job.state==='paused'&&job.error===pendingOutcome
  const running=job.state==='running'||job.approvals.length>0
  const writeDenied=job.state==='ended'&&(job.commandWriteDenied===true||job.steps.some(step=>step.source==='tool'&&step.commandWriteDenied))
  const oldDelivery=job.state==='failed'&&!job.deliveryRequest&&!job.confirmedPlan?.delivery&&!!parseDeliveryRequest(job.question)
  const canReplay=!!job.replayable&&(!job.proposal||job.proposal.status==='drafting')
  const failure=job.decision?.failure
  const resultLabel=job.decision?.stage==='history'?'历史回合':failure?'验收未通过':job.decision?.outcome
  const stage=stageOwner(job)
  const actions=job.decision?.actions
  const showPause=actions?.includes('pause')??(canReplay&&(running||job.state==='queued'))
  const showRaise=actions?.includes('prioritize')??(canReplay&&job.state==='queued')
  const showCancel=job.proposal?.status!=='pending'&&(actions?.includes('cancel')??(canReplay&&['paused','queued'].includes(job.state)))
  const showRetry=!deliveryStopped(job)&&!oldDelivery&&(actions?actions.includes('retry')&&!job.deliveryRequest:
    canReplay&&edition!=='returned'&&!reviewBlocked(job,edition)&&!running&&(!job.confirmedPlan?.delivery||latest&&!job.deliveryRequest)&&
    retryableStates.includes(job.state))
  const hasSecondary=showPause||showRaise||(showCancel&&job.phase!==policyPending)
  // 已确认的纯交付占位卡不含执行正文和步骤，收敛成极简一行避免占据整屏对话空间。
  if(job.proposal?.delivery&&job.proposal.status==='confirmed'&&!job.output&&!job.steps.length&&!job.error&&!job.approvals.length) {
    const actions=[job.proposal.delivery.commit&&'提交',job.proposal.delivery.push&&'推送'].filter(Boolean).join('并')
    return <article id={'job-'+job.id} className="agentJob compactDeliveryNote row" aria-label={label}>
      <span className="pill ended">已发起{actions||'交付'}</span>
      <span>{job.proposal.delivery.branch??'当前分支'}</span>
      <small>{new Date(job.created).toLocaleTimeString()}</small>
    </article>
  }
  /** 执行次要菜单动作前先关闭弹层。 */
  function pickMenu(action:()=>void) {
    menuRef.current?.hidePopover()
    action()
  }
  return <article id={'job-'+job.id} className="agentJob" aria-label={label}>
    <div className="row userRow outgoing"><span className="userBadge">{job.source==='assignment'||job.confirmedPlan?.automatic&&!job.retryOf?'总管':job.scheduled?'定时':job.source==='user'?'我':'历史'}</span><div className="flex"><div className="user">{confirmedLabel(job)}</div></div></div>
    <div className="row agent"><RoleAvatar role={stage.role} size={running?40:32} working={running&&!job.approvals.length}/><div className="flex">
      <div className="row agentMeta"><b>{stage.actor?actorLabel(stage.actor):'OnCue'}</b>{job.deliveryOwner&&<small>交付人 · {actorLabel(job.deliveryOwner)}</small>}{!job.manager&&<span>{label??job.name}</span>}<span>{running?job.phase:job.role+' · '+job.engine}</span>
        {job.scheduled&&<small>定时检查</small>}{job.tree&&!unresolved&&allowsGoal(job,'revise')&&<button className="link" title={job.cwd} onClick={resume}>继续此工作树</button>}
        <span className={'pill '+job.state}>{job.approvals.length?job.approvals[0].input?'待答复':'待审批':resultLabel??(job.proposal?.status==='pending'||job.batch?.version&&job.batch.state==='pending'?'待确认':job.phase===policyPending?policyPending:jobStates[job.state])}</span>
        {unresolved?<button className="link" onClick={history}>核对原回合</button>:
          <button className="link center" aria-label="查看调用详情与对话记录" title="查看调用详情与对话记录" onClick={history}><History size={15}/></button>}
        {fileGrant&&<button className="link" title="已允许当前目录内的普通文件新增和修改"
          onClick={()=>void perform({kind:'revokeFileGrant',task:job.taskId??job.id,approval:fileGrant})}>恢复逐次确认</button>}
        {running&&allowsGoal(job,'stop')&&<button className="link row" onClick={stop}><Square/>停止</button>}
        {allowsGoal(job,'resume')&&canReplay&&!unresolved&&job.state==='paused'&&<button className="link" onClick={()=>control('resume')}>恢复执行</button>}
        {showCancel&&job.phase===policyPending&&<button className="link" onClick={()=>control('cancel')}>取消执行</button>}
        {showRetry&&<button className="link" onClick={()=>control('retry')}>重试</button>}
        {hasSecondary&&<>
          <button className="link center row" aria-label="更多回合操作" title="更多操作" popoverTarget={menuId}><Ellipsis size={15}/></button>
          <div id={menuId} ref={menuRef} popover="auto" role="menu" className="jobMoreMenu">
            {showPause&&<button role="menuitem" onClick={()=>pickMenu(()=>control('pause'))}>暂停</button>}
            {showRaise&&<button role="menuitem" onClick={()=>pickMenu(()=>control(job.priority?'normal':'raise'))}>{job.priority?'取消加急':'加急'}</button>}
            {showCancel&&job.phase!==policyPending&&<button role="menuitem" onClick={()=>pickMenu(()=>control('cancel'))}>取消执行</button>}
          </div>
        </>}
      </div>
      {!unresolved&&!job.batch?.version&&!failure&&job.decision&&<GoalStatus value={job.decision}/>}
      {unresolved&&<p className="warm" role="alert">{pendingOutcome}</p>}
      {(budgetTarget||budget)&&<BudgetForm project={job.project} taskId={budgetTarget??job.id} latest={job.id} budget={budget} perform={perform}/>}
      {allowsGoal(job,'confirmStopped')&&job.state==='interrupted'&&<StopCheck key={job.stopReview?.digest??job.id} job={job} perform={perform}/>}
      {!unresolved&&job.proposal&&<Proposal job={job} perform={perform} revise={resume}/>}
      {job.advice&&<small className="adviceLine">{job.advice.reason}</small>}
      {job.batch?.version&&job.state==='ended'&&<BatchControls job={job} perform={perform}/>}
      {!!job.followUps?.length&&<details className="detailCard" open={job.state==='attention'||job.state==='failed'||undefined}>
        <summary>总管跟进{job.decision?'记录':' · '+job.followUps.at(-1)?.action}</summary>
        {job.followUps.map((entry,i)=><p key={i}><b>{entry.action}</b>　{entry.reason}
          {entry.remaining!==undefined&&<small> · 当时剩余 {entry.remaining} 次</small>}</p>)}
      </details>}
      {job.flow&&job.confirmedPlan&&<section className="detailCard" aria-label="执行分工">
        {job.flow.map(step=><details key={step.id} className="jobSteps">
          <summary>{step.label} · {({pending:'待执行',running:unresolved?'待核实':'执行中',interrupted:'待核实',done:'已完成',failed:'未通过',paused:'暂停',blocked:'等待上游'})[step.status]}</summary>
          {step.unit&&<p>{step.unit.objective} · {step.unit.criteria.join('、')}<br/>{step.unit.reason}
            {!!step.unit.conflicts.length&&' · 读写冲突，须串行'}</p>}
          {step.after.length>0&&<p>依赖　{step.after.map(n=>job.flow![n-1].label).join('、')}</p>}
          {step.checkout&&<p>工作树　{step.checkout.branch} · {step.checkout.path}
            {step.version&&<><br/>产物　<code title={step.version}>{step.version.slice(0,12)}</code> · {step.checkout.files?.join('、')}</>}</p>}
          <p>{step.failure||step.output||agentRoles[step.role]}</p>
        </details>)}
      </section>}
      {!running&&job.state!=='queued'&&job.audit&&!(job.audit.state==='unknown'&&(!job.deliveryRequest||deliveryStopped(job)))&&<DeliveryFacts job={job}/>}
      {writeDenied&&<p className="warm" role="alert">回合结束，但 Antigravity 命令写入被拒。请检查产物。需要编辑文件时，可另行明确申请项目内文件工具。</p>}
      {!unresolved&&(job.confirmedPlan||job.repair||failure)&&job.finished?<TaskReport job={job} repair={repair} edition={edition} inspectEdition={inspectEdition} file={file} resume={resume} writeDenied={writeDenied}
        inspectDiff={job.diff?inspectDiff:undefined} commit={commit} finish={finish}
        retry={allowsGoal(job,'retry')&&latest&&job.replayable?()=>perform({kind:'control',job:job.id,action:'retry'}):undefined}/>:
        job.output&&!job.proposal?.body&&<MessageBody text={job.output} file={job.manager?undefined:file}/>}
      {running&&!job.approvals.length&&<RunActivity job={job}/>}
      {!unresolved&&job.assignments?.map(task=>{
        const target=names.get(task.project)
        const action=task.started?'已派发':'派发任务'
        const suffix=target&&task.name.startsWith(target.title+' · ')?task.name.slice(target.title.length):''
        const name=target?.duplicate?projectLabel(target)+suffix:task.name
        return <section className="detailCard assignment" key={task.id} aria-label={target?.duplicate?name:undefined}>
          <div className="spread"><b>{name}</b>{job.batch?<small>{task.started?'已派发':'未派发'}</small>:<button className="btn primary" disabled={task.started}
            aria-label={target?.duplicate?action+' · '+name:undefined} onClick={()=>dispatch(task.id)}>{action}</button>}</div>
          <p>{task.request}</p>
          <small>{task.delivery&&task.delivery!=='不会自动交付'?'确认派发时授权：'+task.delivery:'不会自动交付'}</small>
          {historical&&task.started?
            <button className="link" onClick={()=>openSource(task.project,task.taskId??task.id)}>到原任务核对最新验收依据</button>:
            <>
              {task.decision?<GoalStatus value={task.decision}/>:task.phase&&<small>{task.phase}{task.result?' · '+task.result:''}</small>}
              {task.evidence&&<GoalEvidence value={task.evidence} open={()=>openSource(task.project,task.evidence!.taskId)}/>}
            </>}
        </section>
      })}
      {allowsGoal(job,'answer')&&job.approvals.map(a=><ApprovalForm key={a.id} job={job.id} cwd={job.cwd} approval={a} answer={value=>answer(a.id,value)}/>)}
      {job.error&&(!job.decision||job.decision.stage==='history')&&job.proposal?.status!=='pending'&&job.error!==pendingOutcome&&!((job.confirmedPlan||job.repair)&&job.finished)&&<p role="alert" className="warm">{job.error==='ACP 回合未正常结束，请检查客户端。'?
        '这次 ACP 调用未完成，旧记录未保存具体原因。':job.error}</p>}
      <div className="jobDetailsGroup">
        {job.coordination?.source==='owner'&&<details className="jobSteps jobPlan">
          <summary>项目负责人 · {job.coordination.role==='owner'?'直接处理':agentRoles[job.coordination.role]}</summary>
          <p>{job.coordination.reason}</p>
          {job.hasTrace&&<button className="link" onClick={history}>查看实际调用</button>}
        </details>}
        {(()=>{
          const memCount=job.memoryUse?.notes.length??0
          const hasTech=!!job.steps.length||!!job.diff||!!job.git||memCount>0||job.coordination?.source==='rule'
          if(!hasTech)return null
          const parts:string[]=[]
          if(job.steps.length)parts.push(`${job.steps.length>=150?'最近 ':''}${job.steps.length} 项操作`)
          if(job.diff&&(job.added!==undefined||job.removed!==undefined))parts.push(`+${job.added??0} −${job.removed??0}`)
          else if(job.diff)parts.push('含代码差异')
          if(memCount>0)parts.push(`引用 ${memCount} 条记忆`)
          return <details className="jobSteps jobSummaryDetails">
            <summary>执行详情{parts.length?'（'+parts.join(' · ')+'）':''}</summary>
            {job.coordination?.source==='rule'&&<details className="jobSteps jobPlan">
              <summary>自动分工 · {job.coordination.role==='owner'?'直接处理':agentRoles[job.coordination.role]}</summary>
              <p>{job.coordination.reason}</p>
              {job.hasTrace&&<button className="link" onClick={history}>查看实际调用</button>}
            </details>}
            {!!job.steps.length&&<details className="jobSteps"><summary>{job.steps.length>=150?'最近 ':''}{job.steps.length} 项操作{!running&&' · '+job.steps.at(-1)?.title}</summary>
              {job.steps.map(step=><details key={step.id}><summary>{({active:'执行中',done:'完成',failed:'失败',pending:'待核实'})[step.state]} · {step.title}</summary>
                {step.detail&&<pre>{step.detail}</pre>}</details>)}</details>}
            {!job.manager&&!job.proposal&&<TaskMemory job={job} manage={manage} openTask={openSource}/>}
            {job.diff&&<details className="jobSteps"><summary>查看本轮差异{job.added!==undefined||job.removed!==undefined?` (+${job.added??0} −${job.removed??0})`:''}</summary><CodeBlock source={job.diff} lang="diff"/></details>}
            {job.git&&<details className="jobSteps"><summary>Git 状态 · {job.git.split('\n')[0]}</summary><pre>{job.cwd+'\n'+job.git}</pre></details>}
          </details>
        })()}
      </div>
      {!running&&<div className="row jobFoot"><small>{new Date(job.created).toLocaleString()}{job.tokens>0?' · 本轮合计 '+job.tokens.toLocaleString()+' tokens':''}{job.finished?' · 耗时 '+formatElapsed(job.elapsedMs??job.finished-job.created):''}</small>
        {allowsGoal(job,'revise')&&!unresolved&&!job.manager&&!job.tree&&<button className="link" onClick={resume}>{job.consultation?'继续咨询':job.taskId?'继续任务':'在此项目继续'}</button>}
        {allowsGoal(job,'revise')&&!unresolved&&!job.proposal&&<button className="link" onClick={retry}>{oldDelivery?'重新填写交付要求':'重新编辑'}</button>}</div>}
    </div></div>
  </article>
}

/** 原始调用保留在只读记录中。人工核实只处理本次占用，重试仍须另行发起。 */
function StopCheck({job,perform}:Pick<TaskRowProps,'job'|'perform'>) {
  const [checked,setChecked]=useState(false)
  const [saving,setSaving]=useState(false)
  const {attempt,stopReview}=job
  if(!attempt||!stopReview)return <p>缺少原执行尝试的完整退出记录，暂时无法核停。</p>
  return <details className="jobSteps" onToggle={event=>{if(!event.currentTarget.open)setChecked(false)}}>
    <summary>人工核实停止</summary>
    <p>{job.engine} · {job.cwd} · {new Date(job.created).toLocaleString()}</p>
    <p>执行尝试 {attempt}</p>
    {stopReview.calls.map(call=><p key={call.id}>{call.stage} · 进程已关闭 · {new Date(call.closedAt).toLocaleString()}<br/>调用 {call.id}</p>)}
    <p>原调用缺少结果回执。请核对已执行的操作和文件改动，避免重复执行。</p>
    {job.diff?<CodeBlock source={job.diff} lang="diff"/>:<p>未记录本轮差异，请核对实际工作目录。</p>}
    {job.git&&<pre>{job.git}</pre>}
    <label><input type="checkbox" checked={checked} onChange={event=>setChecked(event.target.checked)}/>
      已核对原调用、文件差异和已执行的操作</label>
    <button className="btn" disabled={!checked||saving} onClick={async()=>{
      setSaving(true)
      try {await perform({kind:'confirmStopped',job:job.id,project:job.project,attempt,review:stopReview.digest})}
      finally {setChecked(false);setSaving(false)}
    }}>确认已停止并释放占用</button>
  </details>
}
function BatchControls({job,perform}:Pick<TaskRowProps,'job'|'perform'>) {
  const [saving,setSaving]=useState(false)
  const {state,revision,version,mode}=job.batch!
  const accepted=job.decision?.stage==='accepted'
  const apply=async(action:Extract<AgentCommand,{kind:'batch'}>['action'])=>{
    setSaving(true)
    try {await perform({kind:'batch',job:job.id,version,revision,action})}
    finally {setSaving(false)}
  }
  return <section className="detailCard assignment" aria-label="总管分工">
    <b>{mode==='auto'?'自主':'半自动'} · 分工版本 {version.slice(0,8)}</b>
    {job.decision&&<GoalStatus value={job.decision}/>}
    <p>{!job.decision&&job.phase+' · '}{job.assignments?.length} 项 · {job.planPermission==='read'?'只读':'按需确认'}</p>
    {!accepted&&<div className="row">
      {state==='pending'&&allowsGoal(job,'confirm')&&<button disabled={saving} className="btn primary" onClick={()=>apply('confirm')}>确认整版并派发</button>}
      {state==='active'&&allowsGoal(job,'pause')&&<button disabled={saving} className="btn" onClick={()=>apply('pause')}>暂停全部子任务</button>}
      {state==='paused'&&allowsGoal(job,'resume')&&<button disabled={saving} className="btn" onClick={()=>apply('resume')}>恢复本批任务</button>}
      {state!=='stopped'&&allowsGoal(job,'stop')&&<button disabled={saving} className="link" onClick={()=>apply('stop')}>停止本批任务</button>}
    </div>}
  </section>
}

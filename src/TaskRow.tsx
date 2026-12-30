import {useEffect,useId,useRef,useState} from 'react'
import {Ellipsis,History,Square} from 'lucide-react'
import {parseDeliveryRequest} from '../shared/authorization'
import {policyPending} from '../shared/policy'
import {agentRoles,type AgentCommand,type Approval,type Job} from '../shared/agent'
import {projectLabel,type projectChoices} from './CommandPalette'
import {CodeBlock,MessageBody} from './MessageBody'
import {formatElapsed,stageOwner} from './boardTasks'
import {RoleAvatar} from './RoleAvatar'
import {Proposal} from './Proposal'
import {TaskReport,deliveryStopped,DeliveryFacts} from './TaskReport'
import {TaskMemory} from './ProjectMemory'

export const jobStates={queued:'排队中',paused:'已暂停',cancelled:'已取消',running:'执行中',ended:'回合结束',failed:'执行异常',attention:'待处理',stopped:'已停止',interrupted:'待核实'}
export type JobControl=Extract<AgentCommand,{kind:'control'}>['action']

/** 为 job（string 回合编号）的 approval（Approval 当前请求）渲染表单。answer 将用户选择交回宿主核验。 */
export function ApprovalForm({job,approval,answer}:{job:string;approval:Approval;answer:(value:string)=>void}) {
  const [value,setValue]=useState('')
  return <div id={'approval-'+job+'-'+approval.id} className="permissionBox">
    <b>{approval.title}</b><pre>{approval.detail}</pre>
    <div className="row">{approval.options.map(option=><button className={'btn'+(option.includes('允许')||option==='继续'?' primary':'')} key={option} onClick={()=>answer(option)}>{option}</button>)}
      {approval.fileScope&&<small>始终允许仅限本{approval.fileScope==='task'?'任务':'回合'}当前目录内的普通文件新增和修改，可随时撤销。</small>}
    </div>
    {approval.input&&<form className="row" onSubmit={event=>{event.preventDefault();if(value.trim())answer(value)}}>
      <input className="flex" value={value} aria-label="补充信息" onChange={event=>setValue(event.target.value)}/>
      <button className="btn primary" disabled={!value.trim()}>答复</button></form>}
  </div>
}

/** 显示 job（运行中的 Job）当前阶段的实际回调与静默时长，返回进度行。等待审批时由审批表单接管。 */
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
  return <div className="runActivity" aria-label="实时进展">
    <div className="row"><b>{label}</b>{!!activity?.operations&&<span>本阶段 {activity.operations} 项操作</span>}
      <span>已运行 {formatElapsed(elapsed)}</span>
      {waiting&&<span>{activity?.updated?'上次更新于 '+formatElapsed(idle)+'前':'本阶段已等待 '+formatElapsed(idle)}</span>}
    </div>
    {action&&<div className="runAction" title={action}>{action}</div>}
  </div>
}

type TaskRowProps={
  job:Job;latest:boolean;fileGrant?:string;names:ReturnType<typeof projectChoices>
  file:(path:string)=>void;answer:(id:string,value:string)=>void;dispatch:(id:string)=>void;control:(action:JobControl)=>void;history:()=>void
  perform:(command:AgentCommand)=>Promise<boolean>;manage:(project:string,job?:string)=>void;openSource:(project:string,task:string)=>void
  stop:()=>void;retry:()=>void;resume:()=>void;inspectDiff?:()=>void;commit?:()=>void;finish?:()=>Promise<void>|void
}

/** 展示 job（Job），采用三层降噪：精简抬头、核心结论/决策卡、折叠技术明细。 */
export function TaskRow({job,latest,fileGrant,names,file,answer,stop,retry,resume,dispatch,control,history,perform,manage,openSource,inspectDiff,commit,finish}:TaskRowProps) {
  const menuId=useId()
  const menuRef=useRef<HTMLDivElement>(null)
  const project=names.get(job.project)
  const label=project?.duplicate?projectLabel(project):undefined
  const running=job.state==='running'||job.approvals.length>0
  const oldDelivery=job.state==='failed'&&!job.deliveryRequest&&!job.confirmedPlan?.delivery&&!!parseDeliveryRequest(job.question)
  const canReplay=!!job.replayable&&(!job.proposal||job.proposal.status==='drafting')
  const showPause=canReplay&&(running||job.state==='queued')
  const showRaise=canReplay&&job.state==='queued'
  const showCancel=canReplay&&['paused','queued'].includes(job.state)
  const showRetry=canReplay&&!running&&!oldDelivery&&!deliveryStopped(job)&&(!job.confirmedPlan?.delivery||latest&&!job.deliveryRequest)&&
    ['attention','failed','interrupted','stopped','cancelled'].includes(job.state)
  const hasSecondary=showPause||showRaise||(showCancel&&job.phase!==policyPending)
  /** 执行次要菜单动作前先关闭弹层。 */
  function pickMenu(action:()=>void) {
    menuRef.current?.hidePopover()
    action()
  }
  return <article id={'job-'+job.id} className="agentJob" aria-label={label}>
    <div className="row userRow outgoing"><span className="userBadge">{job.source==='assignment'?'总管':job.scheduled?'定时':job.source==='user'?'我':'历史'}</span><div className="flex"><div className="user">{job.confirmedPlan?(job.retryOf?'重试':job.confirmedPlan.delivery?'确认交付':'确认执行方案')+' v'+job.confirmedPlan.version:job.question}</div></div></div>
    <div className="row agent"><RoleAvatar role={stageOwner(job).role} size={running?40:32} working={running&&!job.approvals.length}/><div className="flex">
      <div className="row agentMeta"><b>OnCue</b>{!job.manager&&<span>{label??job.name}</span>}<span>{running?job.phase:job.role+' · '+job.engine}</span>
        {job.scheduled&&<small>定时检查</small>}{job.tree&&<button className="link" title={job.cwd} onClick={resume}>继续此工作树</button>}
        <span className={'pill '+job.state}>{job.approvals.length||job.proposal?.status==='pending'?'待确认':job.phase===policyPending?policyPending:jobStates[job.state]}</span>
        <button className="link center" aria-label="查看调用详情与对话记录" title="查看调用详情与对话记录" onClick={history}><History size={15}/></button>
        {fileGrant&&<button className="link" title="已允许当前目录内的普通文件新增和修改"
          onClick={()=>void perform({kind:'revokeFileGrant',task:job.taskId??job.id,approval:fileGrant})}>恢复逐次确认</button>}
        {running&&<button className="link row" onClick={stop}><Square/>停止</button>}
        {canReplay&&job.state==='paused'&&<button className="link" onClick={()=>control('resume')}>恢复执行</button>}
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
      {job.proposal&&<Proposal job={job} perform={perform} revise={resume}/>}
      {job.advice&&<small className="adviceLine">{job.advice.reason}</small>}
      {job.flow&&job.confirmedPlan&&<section className="detailCard" aria-label="执行分工">
        {job.flow.map(step=><details key={step.id} className="jobSteps">
          <summary>{step.label} · {({pending:'待执行',running:'执行中',done:'已完成',failed:'未通过',paused:'暂停',blocked:'等待上游'})[step.status]}</summary>
          {step.after.length>0&&<p>依赖　{step.after.map(n=>job.flow![n-1].label).join('、')}</p>}
          <p>{step.failure||step.output||agentRoles[step.role]}</p>
        </details>)}
      </section>}
      {job.audit&&<DeliveryFacts job={job}/>}
      {(job.confirmedPlan||job.repair)&&job.finished?<TaskReport job={job} file={file} resume={resume}
        inspectDiff={job.diff?inspectDiff:undefined} commit={commit} finish={finish}
        retry={latest&&job.replayable?()=>perform({kind:'control',job:job.id,action:'retry'}):undefined}/>:
        job.output&&!job.proposal?.body&&<MessageBody text={job.output} file={job.manager?undefined:file}/>}
      {running&&!job.approvals.length&&<RunActivity job={job}/>}
      {job.assignments?.map(task=>{
        const target=names.get(task.project)
        const action=task.started?'已派发':'派发任务'
        const suffix=target&&task.name.startsWith(target.title+' · ')?task.name.slice(target.title.length):''
        const name=target?.duplicate?projectLabel(target)+suffix:task.name
        return <section className="detailCard assignment" key={task.id} aria-label={target?.duplicate?name:undefined}>
          <div className="spread"><b>{name}</b><button className="btn primary" disabled={task.started}
            aria-label={target?.duplicate?action+' · '+name:undefined} onClick={()=>dispatch(task.id)}>{action}</button></div>
          <p>{task.request}</p>
          <small>{task.delivery&&task.delivery!=='不会自动交付'?'确认派发时授权：'+task.delivery:'不会自动交付'}</small>
          {task.phase&&<small>{task.phase}{task.result?' · '+task.result:''}</small>}
        </section>
      })}
      {job.approvals.map(a=><ApprovalForm key={a.id} job={job.id} approval={a} answer={value=>answer(a.id,value)}/>)}
      {job.error&&!((job.confirmedPlan||job.repair)&&job.finished)&&<p role="alert" className="warm">{job.error==='ACP 回合未正常结束，请检查客户端。'?
        '这次 ACP 调用未完成，旧记录未保存具体原因。':job.error}</p>}
      <div className="jobDetailsGroup">
        {job.coordination&&<details className="jobSteps jobPlan">
          <summary>{job.coordination.source==='owner'?'项目负责人':'规则分工'} · {job.coordination.role==='owner'?'直接处理':agentRoles[job.coordination.role]}</summary>
          <p>{job.coordination.reason}</p>
          {job.hasTrace&&<button className="link" onClick={history}>查看实际调用</button>}
        </details>}
        {!!job.steps.length&&<details className="jobSteps"><summary>{job.steps.length>=150?'最近 ':''}{job.steps.length} 项操作{!running&&' · '+job.steps.at(-1)?.title}</summary>
          {job.steps.map(step=><details key={step.id}><summary>{({active:'执行中',done:'完成',failed:'失败',pending:'待核实'})[step.state]} · {step.title}</summary>
            {step.detail&&<pre>{step.detail}</pre>}</details>)}</details>}
        {!job.manager&&!job.proposal&&<TaskMemory job={job} manage={manage} openTask={openSource}/>}
        {job.diff&&<details className="jobSteps"><summary>查看本轮差异{job.added!==undefined||job.removed!==undefined?` (+${job.added??0} −${job.removed??0})`:''}</summary><CodeBlock source={job.diff} lang="diff"/></details>}
        {job.git&&<details className="jobSteps"><summary>Git 状态 · {job.git.split('\n')[0]}</summary><pre>{job.cwd+'\n'+job.git}</pre></details>}
      </div>
      {!running&&<div className="row jobFoot"><small>{new Date(job.created).toLocaleString()}{job.tokens>0?' · 本轮合计 '+job.tokens.toLocaleString()+' tokens':''}{job.finished?' · 耗时 '+formatElapsed(job.elapsedMs??job.finished-job.created):''}</small>
        {!job.manager&&!job.tree&&<button className="link" onClick={resume}>{job.consultation?'继续咨询':job.taskId?'继续任务':'在此项目继续'}</button>}
        {!job.proposal&&<button className="link" onClick={retry}>{oldDelivery?'重新填写交付要求':'重新编辑'}</button>}</div>}
    </div></div>
  </article>
}

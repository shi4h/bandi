import {failedRound,needsCriteria,pendingOutcome,retryableStates,type GoalAction,type GoalDecision,type Job} from '../shared/agent'
import {confirmedLocalCommit} from '../shared/deliveryEvidence'
import {reviewBlocked,type WorkbenchEdition} from '../shared/workbenchDelivery'
import {noCalls} from './managerBudget'
import {display} from './redaction'

export type GoalFacts={latest:string;remainingCalls?:number;edition?:WorkbenchEdition;canReview?:boolean;reviewBlock?:string;
  invalid?:string;permissionBlock?:string;repairBlock?:string;closed?:boolean;held?:boolean;running?:boolean;stopping?:boolean;
  queue?:string;queueBlock?:string;group?:'paused'|'stopped';canConfirmStop?:boolean}

/** 本次读取的宿主事实只用于展示和收窄操作。不会预占调用，不能作为领取、续修或交付凭证。 */
export function goalDecision(job:Job,facts:GoalFacts):GoalDecision {
  const {latest,remainingCalls,permissionBlock,edition}=facts
  const check=job.verification
  const current=edition?.job===job.id&&edition.attempt===job.attempt?edition:undefined
  const base={taskId:job.taskId??job.id,latest,job:job.id,attempt:job.attempt,version:job.confirmedPlan?.version??job.proposal?.version,
    batchVersion:job.delegation?.version,editionVersion:current?.version,remainingCalls,
    remainingFixes:check?.assessment?Math.max(0,check.maxFixes-check.attempt):undefined}
  const unknown=check?.checks.test==='unknown'||check?.checks.review==='unknown'
  const verified=check?.verified&&check.checks.test==='pass'&&check.checks.review==='pass'&&!job.commandWriteDenied&&
    !job.steps.some(step=>step.commandWriteDenied)
  const outcome:GoalDecision['outcome']=facts.invalid||unknown?'需核实':verified&&job.state==='ended'&&
    (!current||current.stage==='ready'||current.stage==='pending')?'验证通过':undefined
  const result=(stage:GoalDecision['stage'],next:string,actions:GoalAction[]=[],blocker?:string,willContinue=false):GoalDecision=>
    ({...base,stage,next,actions,outcome:job.finished&&!facts.closed?outcome:undefined,blocker:blocker&&display(blocker,240),willContinue})
  const limit=remainingCalls!==undefined&&remainingCalls<=0?noCalls:undefined
  const blocked=permissionBlock||limit
  const replay=!!job.replayable&&!job.usedReference&&(!job.proposal||job.proposal.status==='drafting')
  if(facts.held||job.state==='interrupted')return result('interrupted','核对原回合',facts.canConfirmStop?['confirmStopped']:[],pendingOutcome)
  if(facts.stopping)return result('stopped','等待原调用退出',[],'正在停止，目标待核实')
  if(facts.invalid)return result('blocked','核对原任务',[],facts.invalid)
  if(facts.running) {
    const actions:GoalAction[]=replay?['pause','stop']:['stop']
    if(job.approvals.length)return result('approval','等待本人确认',['answer',...actions],job.approvals[0].title)
    const stage=job.verification?.repairing?'repairing':'running'
    return result(stage,stage==='repairing'?'执行本版返修':job.phase,actions,blocked,!blocked)
  }
  if(job.manager&&job.batch)return result(job.state==='stopped'||job.state==='cancelled'?'stopped':'blocked',
    '核对本次总管分工',[],job.error||blocked||'缺少可派发的分工版本')
  if(current?.stage==='accepted')return result('accepted','本人已签收，Git 交付另行确认',['inspectGit'])
  if(facts.group)return facts.group==='paused'?result('paused','在总管恢复本批任务',[],'整批已暂停'):
    result('stopped','回到总管核对剩余目标',[],'整批已停止')
  if(job.state==='queued'&&facts.queue) {
    const reason=blocked||facts.queueBlock
    return result('queued',facts.queue,replay?['pause','prioritize','cancel']:[],reason,!reason)
  }
  if(job.state==='paused')return result('paused',blocked?'核对暂停原因':'核对后恢复原回合',
    replay&&!blocked?['resume','cancel']:['cancel'],blocked||(job.error===noCalls?undefined:job.error))
  if(job.id!==latest||job.state==='running'||job.state==='queued')
    return result('blocked','核对原任务',[],'无法核实本轮占用')
  if(facts.closed)return result('history','已归档')
  if(job.proposal?.status==='pending')return result('proposal',job.proposal.delivery?'核对交付授权':'核对本版方案',
    blocked?['revise','cancel']:['confirm','revise','cancel'],blocked||(job.error===noCalls?undefined:job.error))
  if(job.confirmedPlan?.delivery||job.deliveryRequest) {
    const committed=confirmedLocalCommit(job.audit,job.confirmedPlan?.delivery)
    const partial=job.audit?.state==='partial'&&job.confirmedPlan?.delivery?.commit&&!job.confirmedPlan.delivery.push&&job.audit.remaining.length
    const target=job.confirmedPlan?.delivery
    const authorized=target?.commit&&job.authorization?.commit||target?.push&&job.authorization?.push
    const actions:GoalAction[]=['revise']
    if(committed)actions.push('finish')
    if(authorized&&replay&&!blocked&&!job.deliveryUnclear&&job.deliveryIssue?.kind!=='revoked'&&
      retryableStates.includes(job.state)&&(!job.deliveryRequest||partial))actions.push('retry')
    if(target?.commit&&job.authorization?.commit&&!target.branch&&!job.deliveryUnclear&&job.deliveryIssue?.kind==='scope'&&
      job.deliveryIssue.reason.startsWith('冲突需要确定业务逻辑'))actions.push('inspectGit')
    return result('delivery',committed?'本地提交已核实':'核对 Git 交付回执',actions,
      committed?undefined:blocked||job.deliveryIssue?.reason||job.audit?.reason||job.error)
  }
  if(current?.stage==='ready') {
    const unresolved=current.issues.some(issue=>!issue.resolution)
    return result('ready',unresolved?'逐条核销退回意见':'核对本版并提交验收',[unresolved?'resolve':'submit','return'])
  }
  if(current?.stage==='pending')return result('pending','等待本人签收',['accept','return'])
  const failure=failedRound(job)
  if(failure||current) {
    const returned=current?.stage==='returned'
    const repairBlock=blocked||facts.repairBlock
    const actions:GoalAction[]=[]
    const exhausted=failure?.remaining===0
    if(current&&!returned) {
      if(job.flow?.at(-1)?.pendingIntegration&&current.stage==='blocked'&&!current.denied&&!failure&&
        replay&&!blocked&&!reviewBlocked(job,current.stage)&&retryableStates.includes(job.state))actions.push('retry')
      actions.push('return')
      if(facts.canReview&&!current.denied&&!blocked&&!failure)actions.push('review')
    } else if(!repairBlock&&(!edition||returned)&&(failure?failure.canRepair:returned))actions.push('repairPlan')
    const next=actions.includes('retry')?'核对后重新申请整合':actions.includes('review')?'核对后仅补独审':actions.includes('return')?'核对交付版本并退回原卡':
      actions.includes('repairPlan')?'在原卡拟定返修方案':'核对原任务'
    const reason=job.error===noCalls?undefined:job.error
    const blocker=returned?repairBlock:blocked||(current?undefined:repairBlock)||reason||current?.reason||facts.reviewBlock||failure?.reasons[0]
    const decision=result(returned?'returned':exhausted?'exhausted':'blocked',next,actions,blocker)
    if(failure)decision.failure={...failure,canRepair:failure.canRepair&&(actions.includes('return')||actions.includes('repairPlan'))}
    return decision
  }
  if(job.state==='ended'&&!needsCriteria(job)&&!unknown)
    return result('ready','核对执行结果',job.diff?['inspectGit','revise']:['finish','revise'])
  const stopped=job.state==='cancelled'||job.state==='stopped'
  const retry=replay&&!blocked&&retryableStates.includes(job.state)
  return result(stopped?'stopped':'blocked',stopped?'目标未完成，核对原任务':'核对未完成项',retry?['retry','revise']:['revise'],blocked||job.error||job.phase)
}

/** 批次本身结束的只是分析。所有受托目标都取得本版签收才汇总为已签收。 */
export function batchDecision(job:Job,remainingCalls?:number,invalid?:string):GoalDecision {
  const {version,state}=job.batch!
  const children=job.assignments?.map(item=>item.decision)??[]
  const base={taskId:job.id,latest:job.id,job:job.id,attempt:job.attempt,batchVersion:version,remainingCalls}
  const result=(stage:GoalDecision['stage'],next:string,actions:GoalAction[],blocker?:string,willContinue=false):GoalDecision=>
    ({...base,stage,next,actions,blocker,willContinue})
  const blocked=invalid||(remainingCalls===0?noCalls:undefined)
  if(state==='pending')return result('proposal','等待确认整版分工',blocked?['stop']:['confirm','stop'],blocked)
  if(state==='stopped')return result('stopped','本批已停止，请核对各项目结果',[])
  if(state==='paused')return result('paused','本批已暂停',blocked?['stop']:['resume','stop'],blocked)
  if(children.length&&children.every(child=>child?.stage==='accepted'))return result('accepted','全部已签收',[])
  if(children.some(child=>!child))return result('blocked','核对各项目原任务',['pause','stop'],'缺少当前任务依据',children.some(child=>child?.willContinue))
  const active=children.find(child=>child?.willContinue)
  const attention=children.find(child=>child&&!child.willContinue&&child.stage!=='accepted')
  const focus=active??attention
  return result(focus?.stage??'blocked',focus?.next??'核对各项目原任务',['pause','stop'],attention?.blocker,!!active)
}

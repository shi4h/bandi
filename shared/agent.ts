import {contextBoardCommand,type BoardEntry,type BoardGrant,type ContextBoardView} from './contextBoard'
import {editionCommand,type EditionView,type WorkbenchEdition} from './workbenchDelivery'
import type {ScheduleAdvice} from './schedulingAdvice'
import type {Adjustment,FlowStep} from './ownerFlow'
import type {PlanCriterion} from './planCriteria'
import type {DeliveryAudit,DeliveryBaseline} from './deliveryEvidence'
import type {PolicySnapshot} from './policy'
import type {Bot,BotProfile,Post} from './org'
import {memoryCommand,type MemoryView,type MemoryUse} from './projectMemory'
import type {VerificationState} from './verification'
import type {Action,Authorization,DeliveryRequest,Quotes} from './authorization'
import {z} from 'zod'

export const cliEngines=['Codex','Antigravity','Gemini'] as const
export const permissions={read:'分析',ask:'开发 · 按需确认',edit:'自主 · 工作区可写'}
export const agentRoles={lead:'总管',owner:'项目负责人',analysis:'需求分析',development:'主力开发',architect:'架构设计',release:'发布核查',review:'代码审核',test:'测试验证',docs:'文档整理'}
export const dispatchRoles=['analysis','development','architect','release','review','test','docs'] as const
export const modelRoute=z.strictObject({engine:z.enum(['',...cliEngines]),
  model:z.string().trim().max(100).regex(/^(?:[A-Za-z0-9][A-Za-z0-9_.:-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]*)*)?$/)})
  .refine(route=>!!route.engine||!route.model)
export type ModelRoute=z.infer<typeof modelRoute>
export const agentPolicy=z.strictObject({
  roles:z.partialRecord(z.enum(Object.keys(agentRoles) as (keyof typeof agentRoles)[]),modelRoute).optional(),
  permission:z.enum(['read','ask','edit']),memory:z.string().max(6000),review:z.boolean(),test:z.boolean(),
  fixes:z.int().min(0).max(2),interval:z.enum(['off','hourly','daily']),schedule:z.string().trim().max(2000),
  skill:z.string().max(2000),mcp:z.boolean(),compact:z.boolean().optional(),parallel:z.boolean().optional(),handoff:z.boolean().optional()
})
export type AgentPolicy=z.infer<typeof agentPolicy>
export const defaultPolicy:AgentPolicy={permission:'ask',memory:'',review:true,test:true,fixes:1,interval:'off',schedule:'',skill:'',mcp:false,compact:true,parallel:true,handoff:true}
const project=z.uuid(),job=z.uuid()
// 本轮用户勾选的本地项目。按编号和原关联修订核对，执行目录、参考项目及上轮选择都不能代替。
const managerScope=z.strictObject({
  projects:z.array(z.strictObject({project,revision:z.int().nonnegative()})).min(1)
    .refine(rows=>new Set(rows.map(row=>row.project)).size===rows.length),
  results:z.boolean()
})
// 只接受四项可读建议。执行范围、角色、授权和版本均由宿主另行绑定。
const advice=z.string().trim().min(1).max(1200)
export const proposalBody=z.strictObject({goal:advice,logic:advice,scope:advice,acceptance:advice})
export type ProposalBody=z.infer<typeof proposalBody>
export type ProposalRecord={version:number;automatic?:true;scopeReview?:true;status:'drafting'|'pending'|'confirmed'|'superseded'|'cancelled';
  criteria?:PlanCriterion[];
  role:'development'|'docs'|'test';permission:AgentPolicy['permission'];worktree:boolean;body?:ProposalBody;execution?:string;delivery?:DeliveryRequest;coordinate?:boolean}
export const concurrencyLimit=z.int().min(1).max(64)
export const callAmount=z.int().positive()
export type CallBudget={id:string;revision:number;limit:number;used:number;held:number;remaining:number;permission:AgentPolicy['permission']}
export const delegation=z.strictObject({mode:z.enum(['batch','auto']),projectRevision:z.int().nonnegative().optional()})
export type Delegation=z.infer<typeof delegation>
export type LeadBatch={mode:Delegation['mode'];version:string;revision:number;state:'pending'|'active'|'paused'|'stopped';
  projects:{project:string;revision:number;policy:string}[]}
export type FollowUp={action:string;reason:string;attempt:string;remaining?:number}
const memberRole=z.enum(Object.keys(agentRoles) as (keyof typeof agentRoles)[])
const memberIdentity={botId:z.union([z.uuid(),z.literal('research')]).optional(),postId:z.uuid().optional(),
  permissionVersion:z.int().positive().optional()}
export type MemberRole=z.infer<typeof memberRole>
const person=z.string().trim().min(1).max(60).regex(/^[^\r\n@＠#]+$/)
const postId=z.uuid(),note=z.string().trim().min(1).max(500)
const memberChange=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('appoint'),role:memberRole,name:person.optional(),botId:memberIdentity.botId,exclusive:z.boolean()}),
  z.strictObject({op:z.literal('assign'),postId,role:memberRole,enabled:z.boolean()}),
  z.strictObject({op:z.literal('default'),role:memberRole,postId:postId.nullable()}),
  z.strictObject({op:z.literal('retire'),postId}),
  z.strictObject({op:z.literal('profile'),postId,name:person,avatar:z.string().trim().max(12),persona:z.string().trim().max(1200),route:modelRoute}),
  z.strictObject({op:z.literal('restore'),postId,version:z.int().positive()}),
  z.strictObject({op:z.literal('remember'),postId,body:note}),
  z.strictObject({op:z.literal('forget'),postId,id:z.uuid()}),
  z.strictObject({op:z.literal('suggest'),postId,body:note}),
  z.strictObject({op:z.literal('confirm'),postId,id:z.uuid(),body:note}),
  z.strictObject({op:z.literal('withdraw'),postId,id:z.uuid()})
])
export type MemberChange=z.infer<typeof memberChange>
export type Member=BotProfile&Pick<Post,'botId'|'exclusive'>&{postId:Post['id'];roles:MemberRole[];defaults:MemberRole[];
  permissionVersion:Post['permission']}
export type MemberDetails=Member&{versions:{version:number;persona:string}[];rules:Post['memories'];
  experience:{id:string;body:string;confirmed:boolean;source?:string}[]}
export type TeamView={revision:string;members:MemberDetails[];available:Bot[]}
export type Actor=Pick<Member,'postId'|'botId'|'name'|'avatar'|'permissionVersion'|'version'>&{
  project:string;scope:string;association:number;role:MemberRole;configuration:string;engine:typeof cliEngines[number];model:string}
export function actorLabel(actor:Pick<Actor,'avatar'|'name'|'botId'>) {
  return [actor.avatar,actor.name,actor.botId.slice(0,8)].filter(Boolean).join(' ')
}
export function identityOf({botId,postId,permissionVersion}:Pick<Actor,'botId'|'postId'|'permissionVersion'>) {
  return {botId,postId,permissionVersion}
}
const queueOffer=z.strictObject({project,taskId:job,job,role:memberRole,...memberIdentity,version:z.int().nonnegative(),
  attempt:z.uuid().nullable(),revision:z.string().regex(/^[a-f0-9]{64}$/)})
export type QueueOffer=z.infer<typeof queueOffer>
export type ConcurrencyView={engine:string;limit:number;target:number;reason:string;quota:string}
export const agentCommand=z.discriminatedUnion('kind',[
  memoryCommand,editionCommand,contextBoardCommand,
  z.strictObject({kind:z.literal('repairPlan'),project,taskId:job,latest:job,stamp:z.string().regex(/^[a-f0-9]{64}$/)}),
  z.strictObject({kind:z.literal('team'),project,edit:z.strictObject({revision:z.string(),change:memberChange}).optional()}),
  z.strictObject({kind:z.literal('offers'),project,role:memberRole,...memberIdentity}),
  z.strictObject({kind:z.literal('claim'),offer:queueOffer,...memberIdentity}),
  z.strictObject({kind:z.literal('budget'),project,taskId:job,latest:job,revision:z.int().nonnegative(),amount:callAmount}),
  z.strictObject({kind:z.literal('concurrency'),limit:concurrencyLimit,expected:concurrencyLimit}),
  z.strictObject({kind:z.literal('list'),project:project.optional(),taskId:job.optional(),before:z.number().int().optional(),summary:z.boolean().optional(),
    members:z.literal(true).optional(),history:z.literal(true).optional(),query:z.string().trim().max(120).optional(),status:z.enum(['all','failed','running','ended']).optional()}),
  z.strictObject({kind:z.literal('finish'),project,taskId:job,latest:job,closed:z.boolean()}),
  z.strictObject({kind:z.literal('control'),job,action:z.enum(['pause','resume','retry','cancel','raise','normal'])}),
  z.strictObject({kind:z.literal('confirmStopped'),project,job,attempt:z.uuid(),review:z.string().regex(/^[a-f0-9]{64}$/)}),
  z.strictObject({kind:z.literal('forget'),project}),
  z.strictObject({kind:z.literal('trace'),job}),
  z.strictObject({kind:z.literal('audit'),project,taskId:job,latest:job}),
  z.strictObject({kind:z.literal('advice'),project,action:z.enum(['list','clear'])}),
  z.strictObject({kind:z.literal('batch'),job,version:z.string().regex(/^[a-f0-9]{64}$/),revision:z.int().positive(),
    action:z.enum(['confirm','pause','resume','stop'])}),
  z.strictObject({kind:z.literal('dispatch'),job,assignment:z.uuid()}),
  z.strictObject({kind:z.literal('proposal'),project,taskId:job,job,version:z.int().positive(),action:z.enum(['confirm','cancel'])}),
  z.strictObject({kind:z.literal('save'),project,stamp:z.string().regex(/^[a-f0-9]{64}$/).optional(),policy:agentPolicy}),
  z.strictObject({kind:z.literal('start'),project:z.union([project,z.literal('draft'),z.literal('manager')]),role:z.enum(['auto',...dispatchRoles]),
    ...memberIdentity,delegation:delegation.optional(),managerScope:managerScope.optional(),callLimit:callAmount.optional(),
    reference:project.optional(),tree:job.optional(),taskId:job.optional(),infer:z.boolean().optional(),unfocused:z.literal(true).optional(),
    plan:z.literal(true).optional(),manual:z.literal(true).optional(),reopen:job.optional(),expected:job.optional(),deliveryFor:job.optional(),
    fresh:z.boolean(),worktree:z.boolean(),engine:z.enum(['',...cliEngines]),model:modelRoute.shape.model.optional(),
    permission:agentPolicy.shape.permission,review:z.boolean(),test:z.boolean()}),
  z.strictObject({kind:z.literal('stop'),job}),
  z.strictObject({kind:z.literal('steer'),job}),
  z.strictObject({kind:z.literal('answer'),job,approval:z.uuid(),value:z.string().max(5000)}),
  z.strictObject({kind:z.literal('revokeFileGrant'),task:job,approval:z.uuid()}),
  z.strictObject({kind:z.literal('file'),project,tree:job.optional(),path:z.string().min(1).max(4096)}),
  z.strictObject({kind:z.literal('deliver'),project,taskId:job,latest:job,push:z.boolean(),branch:z.string().trim().max(128).optional()}),
  z.strictObject({kind:z.literal('gitInspect'),project,taskId:job,tree:job.optional()}),
  z.strictObject({kind:z.literal('gitPush'),project,taskId:job,preview:z.uuid(),tree:job.optional(),repo:z.string().min(1).max(200),
    branch:z.string().min(1).max(1024),upstream:z.string().min(1).max(1024),head:z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)}),
  z.strictObject({kind:z.literal('gitCommit'),project,taskId:job,preview:z.uuid(),tree:job.optional(),message:z.string().trim().min(1).max(300),push:z.boolean(),
    files:z.array(z.strictObject({repo:z.string().min(1).max(200),path:z.string().min(1).max(4096)})).min(1).max(200)}),
  z.strictObject({kind:z.literal('reveal'),project,tree:job.optional(),path:z.string().min(1).max(4096).optional(),app:z.enum(['finder','editor'])}),
  z.strictObject({kind:z.literal('referencePath'),project,tree:job.optional(),path:z.string().min(1).max(4096)}),
  z.strictObject({kind:z.literal('attachImage'),project:project.optional(),tree:job.optional(),
    mime:z.enum(['image/png','image/jpeg','image/webp']),data:z.string().min(1).max(14_000_000)})
])
export type AgentCommand=z.infer<typeof agentCommand>
export type AgentStart=Extract<AgentCommand,{kind:'start'}>
type Engine=typeof cliEngines[number]
export type TurnChoice={role:AgentStart['role'];engine?:Engine;review?:Engine;test?:Engine}
export type Step={commandStarted?:boolean;exitCode?:number;commandStamp?:string;id:string;title:string;detail?:string;state:'active'|'done'|'failed'|'pending';source?:'tool'|'approval'|'answer'|'host';commandWriteDenied?:boolean}
// 宿主生成的验证步骤使用独立编号前缀。客户端工具步骤始终以宿主的阶段 UUID 开头。
export const verificationStepPrefix='verification:'
export const allowTaskFiles='始终允许'
export const pendingOutcome='原回合结果待核实，仍占用执行名额和目录。请核对原调用、文件差异及客户端退出记录，避免重复执行。'
export const retryableStates=['failed','stopped','attention','cancelled']
export type Approval={actor?:Actor;id:string;title:string;detail:string;options:string[];input?:boolean;fileScope?:'task'|'turn';command?:boolean}
export type AssignmentEvidence={followUp?:FollowUp;taskId:string;latest:string;goal:string;scope:string;criteria:PlanCriterion[];version:number;
  permission:AgentPolicy['permission'];status:ProposalRecord['status'];edition?:{version:number;stage:WorkbenchEdition['stage'];
    execution?:string;test?:string;review?:string;command?:string;reason?:string;files:number;unresolved?:number}}
export type Assignment={decision?:GoalDecision;evidence?:AssignmentEvidence;delivery?:string;deliveryActions?:Action[];authorizationRuleVersion?:number;projectRevision?:number;
  id:string;project:string;name:string;request:string;started?:boolean;phase?:string;result?:string;taskId?:string;tree?:string}
export type LedgerTask={index:number;id:string;title:string;status:string;closed:boolean;goal?:string;phase:string;
  pending?:number;risk?:'low'|'medium'|'high';openQuestions?:number;lastResult?:string}
export function taskStatusLabel(task:AgentTask) {
  if(task.decision?.failure)return '验收未通过'
  if(task.active&&task.status==='待确认')return '待审批'
  if(task.decision?.outcome==='需核实')return '需核实'
  if(task.decision?.stage==='accepted')return '已签收'
  if(task.decision?.outcome==='验证通过')return '验证通过 · '+task.status
  return task.status
}
export type ProjectSummary={tasks?:LedgerTask[];project:string;name:string;count:number;question?:string;phase?:string;result?:string;progress?:Pick<AgentTask,'id'|'title'|'status'|'closed'|'tree'>[]}
/** 宿主生成的可见回复索引。start 和 end 指向同一份 Job.output，按 JS 字符串下标截取。 */
export type ReplySection={actor?:Actor;role:string;engine:string;model:string;created:number;start:number;end:number}
/** 为调用记录和历史窗口遮盖 text（字符串）中可能出现在旧提问、标题和步骤里的常见凭据，返回只用于展示和搜索的副本。 */
export function historyText(text:string):string {
  return text.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,'[已隐藏]')
    .replace(/(?:Bearer\s+|github_pat_|sk-|gh[pousr]_)[\w.-]{12,}/gi,'[已隐藏]')
    .replace(/(https?:\/\/)[^\s/]+@/gi,'$1[已隐藏]@')
    .replace(/((?:password|passwd|api[_-]?key|secret|token|密码)["']?\s*[:=：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,'$1[已隐藏]')
}

export type CallTrace={actor?:Actor;unit?:string;clientIdentity?:{instance:string;program:string};id:string;role:string;engine:string;model:string;created:number;finished?:number;prompt:string;reply?:string;
  dependencies?:{from:string;to:string;label:string;version:string;attempt:string;trace:string}[];
  reviewSnapshot?:string;reviewReads?:{file:string;blob:string}[];
  finalReply?:string;attempt?:string;closedAt?:number;closeReason?:string;posted?:boolean;
  stage:string;permission:AgentPolicy['permission'];failed?:boolean;stopped?:boolean;truncated?:boolean;tokens?:number}
export type Job={attemptActor?:Actor;actor?:Actor;deliveryOwner?:Actor;assignees?:Partial<Record<MemberRole,Actor>>;
  decision?:GoalDecision;authorization?:Authorization;authorizationVersion?:number;authorizationRuleVersion?:number;authorizationQuotes?:Quotes;id:string;taskId?:string;project:string;name:string;origin:string;created:number;question:string;role:string;
  replies?:ReplySection[];elapsedMs?:number;runningSince?:number;hasTrace?:boolean;
  activity?:{stage:string;since:number;updated?:number;action?:string;operations:number;writing?:boolean};
  nominated?:boolean;experienceRevision?:number;consultation?:boolean;consultationParent?:string;consultationRevision?:number;cardTitle?:string;flow?:FlowStep[];
  batch?:LeadBatch;batchParent?:string;delegation?:Delegation&{parent?:string;version?:string;policy?:string;authority?:number};groupPaused?:boolean;
  followUps?:FollowUp[];adjustments?:Adjustment[];
  coordination?:{source:'rule'|'owner';role:typeof dispatchRoles[number]|'owner';reason:string};
  plan?:boolean;planPermission?:AgentPolicy['permission'];proposal?:ProposalRecord;repair?:boolean;
  repairContext?:RepairContext;
  confirmedPlan?:{job:string;automatic?:true;version:number;body:ProposalBody;criteria?:PlanCriterion[];execution:string;delivery?:DeliveryRequest};
  memoryUse?:MemoryUse;added?:number;removed?:number;deliveryRequest?:{actions:string;offset:number};
  audit?:DeliveryAudit;advice?:ScheduleAdvice;lastFailure?:string;
  failedTests?:{title:string;stamp:string}[];
  verificationResume?:{baseline:DeliveryBaseline;material:string;traces:string[];seal:string};
  testProof?:{key:string;source:string;trace:string;report:string};
  deliveryIssue?:{reason:string;kind:'check'|'scope'|'revoked'};
  manager?:boolean;managerScoped?:boolean;sourceQuestion?:string;assignments?:Assignment[];source?:'user'|'assignment'|'schedule';
  engine:string;model:string;state:'queued'|'paused'|'cancelled'|'running'|'ended'|'failed'|'stopped'|'interrupted'|'attention';phase:string;
  priority?:boolean;finished?:number;replayable?:boolean;started?:boolean;resumed?:boolean;retryOf?:string;requestFingerprint?:string;attempt?:string;
  lostCalls?:string[];stopReview?:{digest:string;calls:{id:string;stage:string;closedAt:number}[]};
  queueRevision?:string;predecessorAttempt?:string;predecessor?:{id:string;state:Job['state'];confirmed:boolean};
  clarificationCount?:number;usedReference?:boolean;deliveryUnclear?:boolean;
  policySnapshot?:PolicySnapshot;verification?:VerificationState;riskFiles?:string[];incompleteDiff?:boolean;
  commandWriteDenied?:boolean;
  output:string;steps:Step[];diff:string;approvals:Approval[];tokens:number;cwd:string;tree?:string;treeIdentity?:string;git?:string;error?:string;scheduled?:boolean}
export type RepairContext={requiresCriteria?:true;failedTests?:Job['failedTests'];source:string;attempt:string;goal:string;scope?:string;acceptance?:string;
  criteria:PlanCriterion[];reports:string[];incomplete:boolean}
export type FailedRound={remaining:number;incomplete:boolean;reasons:string[];canRepair:boolean}

/** 只取本轮检查结论和各岗位最后一次宿主记录。旧的失败意见不能覆盖后来的通过或待核实。 */
export function failedRound(job:Job):FailedRound|undefined {
  const check=job.verification
  if(!job.finished||job.state!=='attention'||!check?.assessment||check.verified||job.deliveryRequest||job.confirmedPlan?.delivery)return
  const states=Object.values(check.checks)
  // 协调任务须先通过联测才能启动独审。未启动的审核不抵消本版明确的测试失败。
  const awaitingReview=needsCriteria(job)&&check.checks.test==='fail'&&check.checks.review==='pending'
  if(!states.includes('fail')||states.includes('unknown')||states.includes('pending')&&!awaitingReview)return
  const reasons:string[]=[]
  for(const kind of ['test','review'] as const) {
    if(check.checks[kind]!=='fail')continue
    const label=agentRoles[kind]
    const step=job.steps.slice().reverse().find(row=>row.id.startsWith(verificationStepPrefix)&&row.title.startsWith(label+' · '))
    const detail=step?.state==='failed'&&step.title===label+' · 未通过'?step.detail:''
    const text=historyText(detail||'').replace(/^\s*\[FAIL\]/,'').replace(/[*#`]/g,'').trim().split(/\r?\n/)[0]
    reasons.push(label+'未通过 · '+(text.slice(0,150)||'请核对本轮报告'))
  }
  // 补审不能重放原执行，但有当前独审任职和原版确认时仍能另行授权只读拟案。
  const canPlan=job.replayable||job.confirmedPlan&&job.attemptActor?.role==='review'
  return {remaining:Math.max(0,check.maxFixes-check.attempt),incomplete:!!(job.incompleteDiff||check.incompleteDiff),reasons,
    canRepair:!!job.attempt&&!!job.taskId&&!!canPlan&&
      (job.source==='user'||job.source==='assignment'&&!!job.confirmedPlan)&&!job.usedReference&&!job.approvals.length}
}

/** 只在宿主读取时投影。latest 是任务尾轮，job 是当前占用或排队的实际回合。 */
export type GoalAction='pause'|'stop'|'resume'|'cancel'|'prioritize'|'answer'|'confirm'|'revise'|'retry'|'confirmStopped'|
  'return'|'repairPlan'|'review'|'resolve'|'submit'|'accept'|'inspectGit'|'finish'
export type GoalDecision={outcome?:'需核实'|'验证通过';taskId:string;latest:string;job:string;attempt?:string;version?:number;batchVersion?:string;editionVersion?:number;
  stage:'queued'|'running'|'repairing'|'approval'|'proposal'|'paused'|'interrupted'|'stopped'|'blocked'|'exhausted'|
    'returned'|'ready'|'pending'|'accepted'|'delivery'|'history';
  willContinue:boolean;next:string;blocker?:string;actions:GoalAction[];remainingCalls?:number;remainingFixes?:number;failure?:FailedRound}

export function allowsGoal(subject:{decision?:GoalDecision},action:GoalAction) {
  return subject.decision?.actions.includes(action)??true
}

export type AgentTask={decision?:GoalDecision;failure?:FailedRound;actor?:Actor;deliveryOwner?:Actor;budget?:CallBudget;edition?:WorkbenchEdition['stage']|'history'|'unsealed';id:string;project:string;title:string;consultation?:boolean;displayTitle?:string;deliveryStage?:string;coordination?:Job['coordination'];tree?:string;choice?:TurnChoice;latest:string;rounds:number;
  offer?:QueueOffer;elapsedMs?:number;runningSince?:number;verificationHint?:string;relatedTaskId?:string;
  proposal?:boolean;
  role?:string;engine?:string;added?:number;removed?:number;
  status:string;phase:string;closed:boolean;priority?:boolean;pending?:number;active?:string}
export type ProjectMember=Member&{project:string}
export type AgentView={policyStamp?:string;team?:ProjectMember[];owners?:Record<string,Pick<Member,'postId'|'name'|'botId'>>;concurrency?:ConcurrencyView;jobs:Job[];tasks?:AgentTask[];conversations?:AgentTask[];taskId?:string;project?:string;policy?:AgentPolicy;handoffs?:string[];notificationFailed?:boolean;pendingApprovals?:number;
  budgets?:Record<string,CallBudget>;
  fileGrants?:Record<string,string>;
  pendingMemory?:Record<string,number>;running?:number;held?:number;next?:number;busy:string[];summary?:ProjectSummary[];stack?:string[];older?:number;total:number;tokens:number}
export type GitFileChange={repo:string;path:string;status:'M'|'A'|'D'|'?'|'U';added?:number;removed?:number;fromTask:boolean;scratch:boolean;staged:boolean}
export type GitRepoSummary={repo:string;branch:string;upstream?:string;ahead:number;behind:number;conflicts:number;files:GitFileChange[];
  pendingPush?:{head:string;paths:string[];verifyOnly?:boolean}}
export type GitInspectResult={preview:string;editionVersion?:number;receipts?:GitCommitRepoResult[];repos:GitRepoSummary[];suggestedMessage?:string}
export type GitCommitRepoResult={repo:string;branch:string;commit:string;files:number;pushed:boolean;warning?:string;
  sourceJob?:string;editionId?:string;reconciled?:boolean}
export type GitCommitResult={results:GitCommitRepoResult[]}
export type AgentReply={team?:TeamView;boardAccess?:BoardGrant;contextBoard?:ContextBoardView;boardHistory?:BoardEntry[];
  offers?:QueueOffer[];attempt?:string;edition?:EditionView;advice?:ScheduleAdvice[];audit?:DeliveryAudit;
  memory?:MemoryView;view?:AgentView;traces?:CallTrace[];replacement?:Assignment;error?:string;file?:string;location?:string;
  attachment?:{path:string;name:string};gitInspect?:GitInspectResult;gitCommit?:GitCommitResult;accepted?:boolean;target?:string;project?:string}

/** 受托改动与同仓动态分工都要验证逐项依据。 */
export function needsCriteria(job:Job) {
  return !!job.confirmedPlan&&!job.confirmedPlan.delivery&&!!(job.repairContext?.requiresCriteria||job.delegation||job.batchParent||job.flow?.[0].unit)&&job.role!==agentRoles.test
}

/** 按 jobs（回合快照数组）的顺序返回回合与审批配对列表。merge（boolean）只合并同一回合内同一请求的重复提醒。 */
export function approvalNotices<T extends Pick<Job,'id'|'approvals'>>(jobs:T[],merge:boolean) {
  const seen=new Set<string>()
  const notices:{job:T;approval:Approval}[]=[]
  for(const job of jobs)for(const approval of job.approvals) {
    const key=job.id+':'+approval.id
    if(merge&&seen.has(key))continue
    seen.add(key)
    notices.push({job,approval})
  }
  return notices
}

/** 仅供目录和项目点名推断。等长遮盖保留原文位置，附件标签不提供任何文件访问凭证。 */
export function projectSearchText(body:string) {
  return body.replace(/\[截图附件: [^\]\r\n]+\]/g,tag=>' '.repeat(tag.length))
}

/** 判断 text（草稿字符串）是否提及 name（项目名字符串）。direct 为 true 时只认句首点名，保留英文单词边界。 */
export function mentionsProject(text:string,name:string,direct=false) {
  const literal=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  const prefix=direct?/^(?:请|我想|帮我|麻烦|看看|分析|了解|检查|查看|切换到|切到|打开|优化|修复|一下|项目|\s)*/:/(?:^|[^a-z0-9_-])/
  return new RegExp(prefix.source+literal+'(?=$|[^a-z0-9_-])','i').test(text)
}

/** 从 text（string，需求）开头移除 project（string，可选项目名），返回用于识别任务的正文。 */
function afterProject(text:string,project?:string) {
  const body=text.trim()
  if(!project||!body.toLowerCase().startsWith(project.toLowerCase()))return body
  const rest=body.slice(project.length)
  return /^[\s:：，,]/.test(rest)?rest.replace(/^[\s:：，,]+/,''):body
}

/** 从 text（string，已去掉目录的需求）和 project（可选项目名）识别显式新任务，返回任务正文或 undefined。 */
export function newTaskBody(text:string,project?:string) {
  return /^(?:新任务|新建任务|另开任务|开启新任务|\/new)(?:[\s:：，,]+|$)([\s\S]*)$/i.exec(afterProject(text,project))?.[1].trim()
}

/** 从 text（string，初始需求）提取列表标题，project（string）和分工已单独展示。原话始终随首轮保存。 */
export function taskTitle(text:string,project:string) {
  const body=afterProject(text,project).replace(/\s+/g,' ')
  const title=body.replace(/^(?:(?:请|这次|本次|用|使用|让|@|＠)*\s*(?:Antigravity|Gemini|Codex)\s*(?:进行|负责)?(?:代码)?(?:开发|审核|测试|审查|验证)[，,：:\s]+)+/i,'')
  return title||body
}

/** 从 task（string，用户原话，已去掉目录）识别任务点名。project（string，可选项目名）允许放在指令前。
 * 返回指定的客户端及可选验证分工、冲突提示或 undefined。只认指令句和 @ 点名，跳过引用、说明和否定句。 */
export function turnChoice(task:string,project?:string):TurnChoice|{error:string}|undefined {
  const text=afterProject(newTaskBody(task,project)??task,project)
  // 只在原文中匹配指令。避免说明文里的示例、引用内容和“不要再用 …”变成实际的客户端切换。
  const clauses=text.replace(/```[\s\S]*?(?:```|$)|“[^”]*”|"[^"\n]*"|`[^`\n]*`/g,'引文')
    .split(/[，,。；;\n]|然后|接着|(?<=开发|测试|验证|审核)再(?=让|用)/u)
  let choice:TurnChoice|undefined
  let implementation=false
  for(const clause of clauses) {
    const line=clause.trim()
    const instruction=line.replace(/^(?:(?:请|帮我|我想|我希望|这次需求|这次|本次|本轮|先|再|麻烦)\s*)+/,'')
    const match=/^(?:(使用|用|让|交给|指定|@|＠)\s*)?(antigravity|codex|gemini)(?![\w.-])\s*(.*)$/i.exec(instruction)
    if(!match) {
      if(/(?:修复|修改|实现|开发|新增|重构|写代码)/.test(line))implementation=true
      continue
    }
    if(!/^[@＠]/.test(match[1]??'')&&/(?:怎么|如何|为什么|什么区别|有什么|能否|吗[？?]?$|[？?]$)/.test(line))continue
    const engine=cliEngines.find(name=>name.toLowerCase()===match[2].toLowerCase())!
    const rest=match[3].replace(/^(?:(?:来|帮我|负责|进行|做|执行|一下|完成|代码)\s*)*/,'')
    let role:AgentStart['role']='auto'
    if(/^(?:审核|审查|复核|评审|review)/i.test(rest))role='review'
    else if(/^(?:测试|跑测试|验证)/.test(rest))role='test'
    else if(/^(?:分析|解释|看看|查看)/.test(rest))role='analysis'
    else if(/^(?:开发|实现|修复|修改|新增|重构|写代码|编程)/.test(rest))role='development'
    else if(/^(?:写文档|整理文档|更新文档)/.test(rest))role='docs'
    else if(/^(?:架构|设计方案|技术方案)/.test(rest))role='architect'
    else if(/^(?:发布核查|发布前核查|上线核查|release)/i.test(rest))role='release'
    if(!match[1]&&role==='auto')continue
    if(!choice&&implementation&&(role==='review'||role==='test'))choice={role:'auto',[role]:engine}
    else if(!choice)choice={role,engine}
    else if((role==='review'||role==='test')&&choice.role!==role&&!choice[role])choice[role]=engine
    else return {error:'本次分工有重复，请分别写明由谁开发、测试或审核。'}
  }
  return choice
}

/** 将 choice（任务点名或冲突提示）转换为输入区可见的分工说明，返回 string。 */
export function turnHint(choice:NonNullable<ReturnType<typeof turnChoice>>) {
  if('error' in choice)return choice.error
  const parts=[choice.engine?(choice.role==='auto'?'处理':agentRoles[choice.role])+' · '+choice.engine:'自动分工']
  if(choice.test)parts.push('测试 · '+choice.test)
  if(choice.review)parts.push('审核 · '+choice.review)
  return parts.join('　→　')
}

/** 识别主会话正文 body（string）中的本机目录，返回目录与余下任务、歧义提示或 undefined。
 * 只解析用户输入，不访问磁盘。路径可使用引号或 Finder 转义空格。 */
export function folderRequest(body:string):{path:string;task:string}|{error:string}|undefined {
  const text=body.trim()
  if(!text||text.startsWith('```'))return
  // 先按引号或词边界分段，避免把网址中间的 /Users/ 当成本机文件夹。
  const tokens=/"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|“[^”\n]+”|(?:\\ |[^\s，。！？、：；,;<>"'`“”()（）])+/gu
  let request:{path:string;task:string}|undefined
  for(const match of projectSearchText(text).matchAll(tokens)) {
    const word=match[0]
    const token=word.replace(/^[\p{Script=Han}]+(?=\/Users\/|\/Volumes\/|~\/)/u,'')
    const raw=/^["'`“]/.test(token)?token.slice(1,-1):token
    if(!/^(?:file:\/\/|~)?\/(?!\/)/.test(raw)||!raw.slice(1).includes('/'))continue
    if(request)return {error:'检测到多个目录，请只写一个执行目录，其他项目可在「参考项目」中选择。'}
    let path=raw.replaceAll('\\ ',' ')
    if(path.startsWith('file:///')) {
      try {path=decodeURIComponent(path.slice(7))}catch {return {error:'文件夹地址编码无效，请重新粘贴路径。'}}
    }
    // 同一段路径也可能出现在前面的附件或网址里，只移除本次命中的目录。
    const end=match.index+word.length
    const task=(text.slice(0,end-token.length)+' '+text.slice(end)).trim().replace(/^[，,:：。\s]+|[，,:：。\s]+$/g,'')
    request={path:path.replace(/\/+$/,''),task:task||'请阅读项目，介绍主要功能、技术栈和入口。'}
  }
  return request
}

export function mentionedRole(question:string) {
  const first=question.trim().split(/[\s，,：:]/,1)[0]
  return dispatchRoles.find(role=>first==='@'+agentRoles[role]||first==='＠'+agentRoles[role])
}

/** 为 question（用户原话）选择单个执行角色。mode（显式用途）优先，写入和外发仍受本次权限约束。 */
export function resolveRole(question:string,mode:AgentStart['role']):Exclude<AgentStart['role'],'auto'> {
  if(mode!=='auto')return mode
  const mentioned=mentionedRole(question)
  if(mentioned)return mentioned
  if(/^(?:帮我|请|先|再|给我|\s)*(?:审核|审查|review|复核)/i.test(question))return 'review'
  if(/^(?:帮我|请|先|再|\s)*(?:执行测试|运行测试|跑测试|测试一下)/.test(question))return 'test'
  if(/(?:写|更新|整理|生成)(?:一份|一下)?\s*(?:文档|README|说明书)/i.test(question))return 'docs'
  if(/(?:分析|介绍|做什么|怎么用|如何使用|解释|看一下|看看|查看)/.test(question)&&!/(?:修改|实现|改造|修复|推送|提交|开发|新增|添加|删除|更新|调整|重构|优化|适配)/.test(question))return 'analysis'
  if(!/实现|修复|修改|新增代码/.test(question)) {
    if(/架构|技术方案|模块设计/.test(question))return 'architect'
    if(/发布|上线|版本说明|发版/.test(question))return 'release'
  }
  return 'development'
}

import {z} from 'zod'
import {skills} from './orgSkills'
import type {ModelRoute} from './agent'
import type {IndexedModule} from './projectIndex'
import type {WorkView} from './orgWork'
import type {LeadReview,LeadTerm} from './lead'
import type {TaskCard,TaskContact} from './leadTasks'
import {taskTarget,taskDraft} from './taskTarget'
import {planCommand,type PlanAnswer} from './plan'
import {queueCommand,type QueueAnswer} from './queue'
import {inboxCommand,inboxRef,type InboxAnswer} from './inbox'
import {briefCommand,briefProof} from './briefCommand'
import type {BriefAnswer} from './brief'

const id=z.uuid(), name=z.string().trim().min(1).max(60)
const ids=z.array(id).max(24).refine(values=>new Set(values).size===values.length)
const engine=z.enum(['Codex','Antigravity'])
const config={skills:z.array(z.enum(skills)).min(1).max(4),engine}
const base={requestId:id,scopeId:id,revision:z.int().positive()}
const lead={postId:id,leadRevision:z.int().positive()}
const term={termId:id.optional(),leadRevision:z.int().positive().optional()}
const target=z.union([z.strictObject({postId:id}),z.strictObject({resourceId:id})])
// 目录只接收服务签发的临时编号，显示别名允许用户在确认前纠正，不用它拼接文件路径。
const selection=z.array(z.strictObject({id,alias:name})).max(24)
// 内置资料 Bot 沿用个人聊天的固定身份，其他公共身份由组织服务分配。
const member={botId:z.union([id,z.literal('research')]).optional(),botName:name.optional(),...config}
export const orgActions=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('brief'),requestId:id,command:briefCommand}),
  z.strictObject({...base,op:z.literal('deadline'),taskId:z.string().min(1).max(100),version:z.int().positive(),
    dueRevision:z.int().nonnegative(),at:z.iso.datetime({offset:true}).max(48).nullable()}),
  z.strictObject({op:z.literal('inbox'),requestId:id,command:inboxCommand}),
  z.strictObject({op:z.literal('scopes'),requestId:id}),
  z.strictObject({op:z.literal('visit'),requestId:id,targetId:id,origin:inboxRef.optional(),proof:briefProof.optional()}),
  z.strictObject({op:z.literal('queue'),requestId:id,command:queueCommand}),
  z.strictObject({op:z.literal('plan'),requestId:id,command:planCommand}),
  z.strictObject({op:z.literal('open'),requestId:id,targetId:id.optional(),taskId:z.string().min(1).max(100).optional()}),
  z.strictObject({op:z.literal('hub'),requestId:id}),
  z.strictObject({...base,op:z.literal('sync')}),
  z.strictObject({...base,op:z.literal('work')}),
  // 项目只读检查沿用窗口绑定。页面不能提交程序路径、账号、报告或要求启动哪款客户端。
  z.strictObject({...base,op:z.literal('engineCheck')}),
  z.strictObject({...base,op:z.literal('leadReview'),...lead}),
  z.strictObject({...base,op:z.literal('leadChange'),...lead,reviewId:id}),
  z.strictObject({...base,op:z.literal('term'),termId:id}),
  z.strictObject({...base,op:z.literal('taskContact'),target:taskTarget}),
  z.strictObject({...base,op:z.literal('taskDraft'),draft:taskDraft}),
  z.strictObject({...base,op:z.literal('select'),targetId:id,postId:id.optional()}),
  z.strictObject({...base,op:z.literal('public'),name}),
  z.strictObject({...base,op:z.literal('team'),name}),
  z.strictObject({...base,op:z.literal('project'),name,...member,selection}),
  z.strictObject({...base,op:z.literal('appoint'),...member}),
  z.strictObject({...base,op:z.literal('configure'),postId:id,...config,resources:ids}),
  z.strictObject({...base,op:z.literal('pick')}),
  z.strictObject({...base,op:z.literal('cancel')}),
  z.strictObject({...base,op:z.literal('preview'),ids}),
  z.strictObject({...base,op:z.literal('input'),postId:id,...term}),
  z.strictObject({...base,op:z.literal('bind'),selection}),
  z.strictObject({...base,op:z.literal('refresh')}),
  z.strictObject({...base,op:z.literal('impact'),target}),
  z.strictObject({...base,op:z.literal('remove'),target,reviewId:id}),
  z.strictObject({...base,op:z.literal('withdraw'),workId:z.string().min(1).max(100)}),
  z.strictObject({...base,op:z.literal('draft'),postId:id,...term,body:z.string().max(8000),override:z.union([engine,z.literal('')])}),
  z.strictObject({...base,op:z.literal('remember'),postId:id,body:z.string().trim().min(1).max(500)}),
  z.strictObject({...base,op:z.literal('forget'),postId:id,memoryId:id})
])
export type OrgAction=z.infer<typeof orgActions>
export type Scope={id:string,name:string,kind:'personal'|'team'|'project',revision:number,leadId:string|null,leadRevision:number}
export type Bot={id:string,name:string}
/** 工作台的持久成员资料共用三种客户端路由，独立于组织试验的单次任职引擎。 */
export type BotProfile={name:Bot['name'];avatar:string;version:number;route:ModelRoute}
export type Post={id:string,botId:string,name:string,exclusive:boolean,skills:(typeof skills[number])[],
  engine:'Codex'|'Antigravity',resources:string[],draft:string,override:''|'Codex'|'Antigravity',
  memories:{id:string,body:string}[],permission:number}
export type Folder={id:string,name:string,path:string,overlap:boolean}
export type Resource=Folder&{modules:IndexedModule[],excluded:string[],updatedAt:string,available:boolean}
export type OrgView={scope:Scope,scopes:Pick<Scope,'id'|'name'|'kind'>[],bots:Bot[],posts:Post[],resources:Resource[],
  work:WorkView[],terms:LeadTerm[],cards:TaskCard[]}
export type OrgInput=Pick<Post,'botId'|'permission'|'skills'|'engine'|'draft'|'memories'>&{
  scopeId:string,postId:string,revision:number,sources:Pick<Resource,'id'|'name'|'modules'>[]}
// 只给当前项目展示确认时选中的引擎与未核实项，不返回输入、目录、账号或可拿来发起调用的凭证。
export type EngineCheck={
  scopeId:string,revision:number,checked:number
  clients:{engine:Post['engine'],status:'受限'|'未检测到',reasons:string[]}[]
  steps:{taskId:string,title:string,version:number,stepId:string,name:string,executor:string,engine:Post['engine'],status:WorkView['status']}[]
}
export type OrgAnswer={requestId:string,error?:string,engineCheck?:EngineCheck,scopes?:OrgView['scopes'],inbox?:InboxAnswer,brief?:BriefAnswer,queue?:QueueAnswer,plan?:PlanAnswer,view?:OrgView,work?:WorkView[],candidates?:Folder[],preview?:Resource[],impact?:WorkView[],
  reviewId?:string,input?:OrgInput,term?:LeadTerm,lead?:LeadReview,cards?:TaskCard[],contact?:TaskContact}
declare global {interface Window {
  recoveryTrial?:boolean
  queueTrial?:boolean
  onQueueChange?:(listener:()=>void)=>()=>void
  onInboxChange?:(listener:()=>void)=>()=>void
  organization?:(action:OrgAction)=>Promise<OrgAnswer>
  onOrgChange?:(listener:(scopeId:string,keepPlan?:boolean,revision?:number)=>void)=>()=>void
}}

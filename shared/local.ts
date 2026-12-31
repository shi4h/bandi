import type {ReviewStatus} from '../desktop/review'
import type {ExportPreview} from '../desktop/export'
import type {ExportResult} from '../desktop/exportLedger'
import type {FeedbackItem} from '../desktop/feedback'
import type {DocumentVersion,compareDocuments} from '../desktop/document'
import type {TaskDraft,TaskSummary} from '../desktop/task'
import type {MemoryItem} from '../desktop/memory'
import type {historyPage} from '../desktop/history'
import type {Review} from '../desktop/question'
import type {Preview} from '../desktop/sources'
import {z} from 'zod'
import type {Records} from '../desktop/records'
import {agentCommand,agentRoles,cliEngines,modelRoute,type AgentReply} from './agent'
import {rolePromptText,type AgentRole} from './roles'
export {cliEngines} from './agent'

const requestId=z.uuid()
export const codeExtensions=['json','toml','xml','ts','tsx','js','jsx','mjs','vue','py','rs','go','java','swift','css']
export type CliEngine=typeof cliEngines[number]
export type EngineChoice=CliEngine|'relay'|''
export const workRoles=['development','review'] as const
export const roleLabels={development:'主力开发',review:'代码审核'}
const roleKey=z.enum(Object.keys(agentRoles) as AgentRole[])
export const roleSettings=z.strictObject({development:modelRoute,review:modelRoute,lead:modelRoute.optional(),owner:modelRoute.optional(),
  analysis:modelRoute.optional(),architect:modelRoute.optional(),release:modelRoute.optional(),test:modelRoute.optional(),docs:modelRoute.optional(),
  prompts:z.partialRecord(roleKey,rolePromptText).optional()})
export type RoleSettings=z.infer<typeof roleSettings>
const savePrompt=z.strictObject({kind:z.literal('rolePrompt'),role:roleKey,prompt:rolePromptText})
export const toolOperation=z.union([z.enum(['list','scan','relay',...cliEngines]),roleSettings,savePrompt])
export type ToolOperation=z.infer<typeof toolOperation>
export type ToolSettings={choice:EngineChoice;versions:Partial<Record<CliEngine,string>>;busy:boolean;roles:RoleSettings;relayAvailable:boolean}
export type DraftChoice=''|CliEngine|typeof workRoles[number]

/** 按草稿 choice（DraftChoice）和默认引擎 fallback（string）解析本次目标。roles（可选 RoleSettings）来自本机设置。
 * 返回引擎、分工和模型 ID。角色失效时返回空引擎，避免静默转给其他客户端。 */
export function chatTarget(choice:DraftChoice,fallback:string,roles?:RoleSettings) {
  if(choice==='development'||choice==='review') {
    const route=roles?.[choice]
    return {role:choice,engine:route?(route.engine||fallback):'',model:route?.model??''}
  }
  return {engine:choice||fallback,role:undefined,model:''}
}
const view={requestId,scopeId:z.uuid(),chatId:z.uuid(),viewId:z.uuid(),revision:z.int().nonnegative()}
// 提议修订与聊天草稿修订分开，不授予模型或页面传入引用正文、版本和已确认状态的权限。
const text=z.string().trim().min(1).max(2000)
const edition={...view,confirmationId:z.uuid(),version:z.int().positive()}
// 文档核对绑定看到的成果和正文，导出确认另需一次性核对号，不能提交任意路径或改写内容。
const observed={...edition,deliveryId:z.uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/)}
const exportDecision={...observed,exportId:z.uuid()}
const proposal={attemptId:z.uuid(),revision:z.int().nonnegative()}
const decision=z.strictObject({id:z.uuid(),revision:z.int().positive()})
// 严格拒绝多余字段，页面没有文件路径、任意通道、命令或执行入口。
export const actions=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('workspace.open'),requestId}),
  z.strictObject({op:z.literal('agent'),...view,command:agentCommand}),
  z.strictObject({op:z.literal('project.add'),...view}),
  z.strictObject({op:z.literal('project.remove'),...view,projectId:z.uuid()}),
  z.strictObject({op:z.literal('view.subscribe'),...view,lookup:z.uuid().optional()}),
  z.strictObject({op:z.literal('chat.history'),...view,before:z.int().positive().optional()}),
  z.strictObject({op:z.literal('chat.stopTracking'),...view,attemptId:z.uuid()}),
  z.strictObject({op:z.literal('chat.source'),...view,attemptId:z.uuid(),index:z.int().nonnegative()}),
  z.strictObject({op:z.literal('task.status'),...view,attemptId:z.uuid()}),
  z.strictObject({op:z.literal('task.prepare'),...view,input:z.strictObject({
    ...proposal,goal:text,criteria:text,owner:z.string().min(1),engine:z.enum(['Codex','Antigravity']),
    indices:z.array(z.int().nonnegative()).max(8000)
  })}),
  // 只有宿主能提供重选路径、校验结果和目标配置，页面确认只引用本视图的一次核对。
  z.strictObject({op:z.literal('task.review'),...view,input:z.strictObject({attemptId:z.uuid(),revision:z.int().positive()})}),
  z.strictObject({op:z.literal('task.confirm'),...view,input:z.strictObject({
    attemptId:z.uuid(),revision:z.int().positive(),reviewId:z.uuid()
  })}),
  z.strictObject({op:z.literal('task.publish'),...view,confirmationId:z.uuid()}),
  // 每次变更都指定看到的版本。只读打开可查询最新，页面无权伪造作者、回应证据或决定时间。
  z.strictObject({op:z.literal('task.version'),...edition,version:edition.version.optional()}),
  z.strictObject({op:z.literal('task.source'),...edition,version:edition.version.optional(),index:z.int().nonnegative()}),
  z.strictObject({op:z.literal('task.edit'),...edition,body:z.string().trim().min(1)}),
  z.strictObject({op:z.literal('task.return'),...edition,items:z.array(z.strictObject({text,required:z.boolean()})).min(1)}),
  z.strictObject({op:z.literal('task.decide'),...edition,id:z.int().positive(),decision:z.enum(['resolved','pending'])}),
  z.strictObject({op:z.literal('task.allow'),...edition,budgetRevision:z.int().positive()}),
  z.strictObject({op:z.literal('task.redo'),...edition}),
  z.strictObject({op:z.literal('task.store'),...edition}),
  z.strictObject({op:z.literal('task.accept'),...observed}),
  z.strictObject({op:z.literal('task.exportPrepare'),...observed}),
  z.strictObject({op:z.literal('task.exportConfirm'),...exportDecision}),
  z.strictObject({op:z.literal('task.exportCancel'),...exportDecision}),
  z.strictObject({op:z.literal('task.exportReveal'),...exportDecision}),
  z.strictObject({op:z.literal('task.cancel'),...view,input:z.strictObject({...proposal,revision:z.int().positive()})}),
  z.strictObject({op:z.literal('memory.propose'),...view,input:z.strictObject({
    ...proposal,botId:z.string().min(1),body:text,kind:z.enum(['preference','experience'])
  })}),
  z.strictObject({op:z.literal('memory.confirm'),...view,input:decision}),
  z.strictObject({op:z.literal('memory.cancel'),...view,input:decision}),
  z.strictObject({op:z.literal('memory.revoke'),...view,input:decision}),
  z.strictObject({op:z.literal('memory.list'),...view,botId:z.string().min(1)}),
  z.strictObject({op:z.literal('draft.save'),...view,body:z.string().max(64000),
    engine:z.enum(['',...cliEngines,...workRoles])}),
  // 页面只能确认本视图刚核对的内容。接收方、证据、模型与资料正文均由服务重新取得。
  z.strictObject({op:z.literal('chat.send'),...view,reviewId:z.uuid()}),
  z.strictObject({op:z.literal('chat.check'),...view,permission:z.int().positive(),skillRevision:z.int().positive()}),
  z.strictObject({op:z.literal('source.cancel'),...view}),
  z.strictObject({op:z.literal('source.pick'),...view,project:z.literal(true).optional()}),
  z.strictObject({op:z.literal('source.preview'),...view,id:z.uuid()}),
  z.strictObject({op:z.literal('source.replace'),...view,items:z.array(z.strictObject({
    id:z.uuid(),location:z.string().min(1).max(128)
  })).max(8)}),
  z.strictObject({op:z.literal('view.detach'),...view})
])
export type Action=z.infer<typeof actions>
export type View=Extract<Action,{op:'view.subscribe'}>
export type Snapshot=ReturnType<Records['snapshot']>
export type HistoryPage=ReturnType<typeof historyPage>
// quick 是只读建议。页面仍须用可编辑字段单独准备草案，不能将建议正文、出处或配置作为操作许可回传。
export type TaskStatus=TaskSummary&{
  offer?:{model:string;allowance:number;reviewId?:string;trial?:boolean}
  work?:{confirmationId:string;goal:string;criteria:string;owner:string;trial?:boolean;state:'ready'|'unknown'|'failed'|'submitted'
    reason?:string;document?:DocumentVersion;review?:ReviewStatus;lastExport?:ExportResult
    history?:{latest:number;returned:boolean;items:FeedbackItem[]
      remaining:number;budgetRevision:number;canRedo:boolean;comparison?:ReturnType<typeof compareDocuments>;retrySave:boolean}}
}
export type Answer={
  agent?:AgentReply
  requestId:string;viewId?:string;snapshot?:Snapshot;history?:HistoryPage;previews?:Preview[];openChatId?:string;projectPaths?:string[]
  task?:TaskDraft;status?:TaskStatus;source?:{available:boolean;text?:string};memory?:MemoryItem;memories?:MemoryItem[]
  accepted?:number;reason?:string;review?:Review;preview?:ExportPreview;error?:string
}
export type Notice={type:'offline'}
// 仅独立个人入口报告验证进度。窗口不能提供凭据、实测记录、模型参数或实际命令。
export type CodexStatus={state:'idle'|'checking'|'ready'|'blocked'|'busy';expiresAt?:number}
export type ProjectStatus={state:'idle'|'checking'|'running'|'approval'|'unknown'|'done'|'stopped'|'unavailable';bytes:number}
export type MenuCommand='new-task'|'command-palette'
export interface LocalBridge {
  personalDesk?:(command:import('./personalDesk').DeskCommand)=>Promise<import('./personalDesk').DeskReply>
  onMenuCommand?:(listener:(command:MenuCommand)=>void)=>()=>void
  onAgentChange?:(listener:()=>void)=>()=>void
  getFilePath?:(file:File)=>string
  tools?:(op:ToolOperation)=>Promise<ToolSettings>
  readonly nativeWindowControls:boolean
  projectRun?:(op:'status'|'begin'|'stop')=>Promise<ProjectStatus>
  codex?:(op:'status'|'verify')=>Promise<CodexStatus>
  inspectDrafts:(read:()=>import('./exit').ExitDrafts)=>void
  request:(intent:Action)=>Promise<Answer>
  listen:(listener:(notice:Notice)=>void)=>()=>void
  control:(action:'min'|'max'|'quit')=>Promise<void>
}

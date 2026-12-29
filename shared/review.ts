import {z} from 'zod'

const id=z.uuid()
const target=z.strictObject({scopeId:id,taskId:id,version:z.int().positive()})
const seen={requestId:id,target,stamp:z.string().regex(/^[a-f0-9]{64}$/)}
const item=z.enum(['01','02'])
// 本轮虚构首版尚未独立复核。固定两项补测决定只用于原任务，不把用户的其他草稿带进复核。
export const projectReturn='01 核对电话与房间列顺序。02 补充房间号为空的测试。'
// 定位使用已确认分工版。成果、差异和核对号由服务选定，窗口不得传入文件、结论、回执或代填执行者。
export const reviewCommand=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('read'),requestId:id,target}),
  // W20 手动补样与外部复核各自需要本人的显式选择。不能把样本、命令、权限或可选项混入其他决定。
  // 列对照仅表示同意在本轮补样时读取两仓首行。不能携带观察值，也不授权运行补测。
  z.strictObject({...seen,op:z.literal('prepare'),provideExample:z.literal(true).optional(),compareColumns:z.literal(true).optional()}),
  z.strictObject({...seen,op:z.literal('handoff'),manualReview:z.literal(true).optional()}),
  z.strictObject({...seen,op:z.enum(['test','submit','accept','rebase'])}),
  z.strictObject({...seen,op:z.literal('resolve'),item}),
  z.strictObject({...seen,op:z.literal('return'),reason:z.string().trim().max(300)})
])
export type ReviewCommand=z.infer<typeof reviewCommand>
export type ReviewTarget=z.infer<typeof target>
export type ReviewAction=Exclude<ReviewCommand['op'],'read'>
export type ReviewStage='testing'|'ready'|'reviewed'|'submitted'|'returned'|'accepted'|'stale'
// 原版实际状态与暂时无法办理分开，缺少凭证或撤回等待项都不能改写原始决定。
export type ReviewStatus=ReviewStage|'unknown'|'blocked'
export type ReviewFile={
  repo:string,base:string,checkout:string,path:string,version:string,content:string,kind:'reference'|'change'|'add'
}
export type ReviewIssue={item:'01'|'02',title:string,reply:string,verified:boolean,resolvedAt?:string}
export type ReviewRun={
  attemptId:string,source:'approved'|'memory',startedAt:string,finishedAt:string,
  checks:{title:string,passed:boolean,observed:string}[]
}
// 每条记录对应一次实际取证。文件变化后保留当时的结论与用户决定，不在旧版上覆盖新结果。
export type ReviewEdition={
  id:string,version:number,stage:ReviewStage,stamp:string,createdAt:string,summary:string,
  files:ReviewFile[],inputs:string[],excluded:string[],unverified:string[],issues:ReviewIssue[],
  // 只展示本版两仓实际观察，核对请求与文件版本仍由主进程封存。
  columnCheck?:{front:string,agreement:string},
  test?:ReviewRun,minutes?:5|10,session?:{sessionId:string,receiptId:string,inputStamp:string,at:string,
    passed:boolean,conclusion:string,seen:string[],engine?:'Antigravity'},
  submittedAt?:string,decidedAt?:string,reason?:string
}
export type ReviewDesk={
  project?:true,
  manualUntil?:number,
  target:ReviewTarget,kind:'export'|'login',taskTitle:string,owner:string,reviewer:string,
  stamp:string,notice:string,available:ReviewAction[],versions:ReviewEdition[]
}
export type ReviewAnswer={requestId:string,desk?:ReviewDesk,error?:string}

// 仅独立复核演练包提供此入口。复用审批的范围变动通知，页面重载后仍须重新核对。
declare global {interface Window {
  reviewDelivery?:(command:ReviewCommand)=>Promise<ReviewAnswer>
}}

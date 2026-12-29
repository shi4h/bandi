import type {TaskDraft,TaskTarget} from './taskTarget'
import type {BriefDue} from './brief'
import type {ReviewStatus} from './review'
export type {TaskDraft,TaskTarget} from './taskTarget'

/** 任务里用精确任职和权限版本识别联系人。署名仍在时，也可能已经失去联系资格。 */
export type TaskPerson={postId:string,name:string,permission:number,active:boolean}
export type TaskContact=TaskDraft & {name:string}

/** 本机主会话只收任务摘要和角色依据，联系草稿必须进入具体项目另取。 */
export type TaskCard={
  // 仅由真实队列投影，不在界面重新推断是否已交付。
  queueStatus?:string
  scopeId:string,scopeName:string,taskId:string,title:string,version:number,leadRevision:number
  lead:TaskPerson|null,delivery:TaskPerson,proposer:string
  // 仅在原项目的任务现场附上本版期限。主会话与跨项目待办不携带这些字段。
  schedule?:{number:number,due:BriefDue,revision:number}
  // 复核入口只在原分工有效时出现。成果版本独立于方案版本，跨项目卡片只提供受控定位。
  review?:{id:string,version:number,stage:ReviewStatus,at:string,stepId:string}
  reviewStepId?:string
  // 原项目有本机操作记录时才附摘要。既有申请人和状态仅是署名依据，不能据此推断可审批。
  steps:{id:string,title:string,status:string,reason:string,executor:string,applicant?:string,approval?:string,actionLabel?:string}[]
}

/** 将卡片上明确选中的角色绑定到原任职。交付人的职责随方案版本确定，项目换任不改派。 */
export function taskRecipient(card:TaskCard,role:TaskTarget['role']):TaskTarget|undefined {
  const person=card[role]
  if (!person?.active) return
  return {taskId:card.taskId,version:card.version,role,postId:person.postId,permission:person.permission,
    leadRevision:role==='lead'?card.leadRevision:0}
}

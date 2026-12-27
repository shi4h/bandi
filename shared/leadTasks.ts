import type {TaskDraft,TaskTarget} from './taskTarget'
export type {TaskDraft,TaskTarget} from './taskTarget'

/** 任务里用精确任职和权限版本识别联系人。署名仍在时，也可能已经失去联系资格。 */
export type TaskPerson={postId:string,name:string,permission:number,active:boolean}
export type TaskContact=TaskDraft & {name:string}

/** 本机主会话只收任务摘要和角色依据，联系草稿必须进入具体项目另取。 */
export type TaskCard={
  scopeId:string,scopeName:string,taskId:string,title:string,version:number,leadRevision:number
  lead:TaskPerson|null,delivery:TaskPerson,proposer:string
  steps:{id:string,title:string,status:string,reason:string,executor:string,applicant?:string,approval?:string}[]
}

/** 将卡片上明确选中的角色绑定到原任职。交付人的职责随方案版本确定，项目换任不改派。 */
export function taskRecipient(card:TaskCard,role:TaskTarget['role']):TaskTarget|undefined {
  const person=card[role]
  if (!person?.active) return
  return {taskId:card.taskId,version:card.version,role,postId:person.postId,permission:person.permission,
    leadRevision:role==='lead'?card.leadRevision:0}
}

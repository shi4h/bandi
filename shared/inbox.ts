import {z} from 'zod'

// 分类来自同一份业务事实。提醒次数、所在窗口、聊天入口和游标不参与决定身份。
export const inboxLabels={
  dispatch:'待派发',approval:'待授权',answer:'待回答',accept:'待验收',failure:'执行异常',unknown:'待核实',
  budget:'等待额度',running:'进行中',recent:'近期交付',
  // 正式工作分清确认、整理和验收，避免把已回报、已退回的本版成果计入近期交付。
  confirm:'待确认分工',collect:'待核对回报',submit:'待提交验收',returned:'已退回'
} as const
export type InboxKind=keyof typeof inboxLabels
export type InboxGroup='pending'|'running'|'recent'
export type InboxRef={key:string,stamp:string}
export type InboxNotice=InboxRef&{kind:InboxKind}
export type InboxInfo={
  scopeId:string,scopeName:string,botId?:string,botName?:string,title:string,reason:string,at:string,
  kind:InboxKind,group:InboxGroup,version?:number,progress?:string
}
export type InboxItem=InboxRef&InboxInfo&{anchor?:{kind:'plan'|'queue'|'work',id:string,revision?:number}}
export type InboxPersonalDetail={title:string,status:string,body:string,evidence:string[],version?:number}

// 只在用户点击并重查授权之后返回目标。界面不能填写任意文档、实际执行尝试或项目作为跳转地址。
export type InboxTarget=
  | {page:'plan',draftId:string,taskId?:string}
  | {page:'queue',itemId:string,taskId?:string}
  | {page:'work',taskId:string,stepId:string}
  | {page:'chat',chatId:string,attemptId:string}
  | {page:'personal',chatId:string,attemptId:string,confirmationId?:string,version?:number,exportId?:string,feedbackId?:string}
export type InboxLocation={state:'live',item:InboxItem,target:InboxTarget,detail?:InboxPersonalDetail}
  | {state:'closed'|'expired'|'denied'|'empty',reason:string}

const hash=z.string().regex(/^[0-9a-f]{64}$/)
export const inboxRef=z.strictObject({key:hash,stamp:hash})
const filters=z.strictObject({
  group:z.enum(['pending','running','recent']).optional(),scopeId:z.uuid().optional(),
  botId:z.string().min(1).max(160).optional(),kind:z.enum(Object.keys(inboxLabels) as [InboxKind,...InboxKind[]]).optional()
})
export type InboxFilter=z.infer<typeof filters>
export const inboxCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('list'),filter:filters.optional(),cursor:hash.optional(),limit:z.int().min(1).max(100).optional()}),
  z.strictObject({kind:z.literal('locate'),ref:inboxRef}),
  z.strictObject({kind:z.literal('next'),filter:filters.optional(),after:inboxRef.optional()}),
  z.strictObject({kind:z.literal('seen'),refs:z.array(inboxRef).max(100)})
])
export type InboxCommand=z.infer<typeof inboxCommand>
export type InboxView={
  items:InboxItem[],latest?:InboxItem,pending:number,total:number,counts:Record<InboxGroup,number>,cursor?:string,
  scopes:{id:string,name:string}[],bots:{id:string,name:string}[],sequence:number,
  notices:InboxItem[],history:InboxNotice[]
}
export type InboxAnswer={view?:InboxView,location?:InboxLocation}

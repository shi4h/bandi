import type {InboxKind,InboxRef,InboxTarget} from './inbox'

// 授权项与评审稿同名。只传结构化枚举，窗口不能把命令、任职草稿或聊天原文混入查询。
export const briefFields={
  todo:'待决定数',risk:'阻塞原因',due:'最近截止时间',wait:'等待方',impact:'影响级别',duration:'等待时长'
} as const
export type BriefField=keyof typeof briefFields
export const briefLevels={blocker:'阻塞上线',important:'重要',normal:'普通'} as const
export type BriefLevel=keyof typeof briefLevels
export type BriefWait='user'|'ai'|'external'|'unknown'
export type BriefRisk=InboxKind|'external'|'queued'|'paused'|'stopped'|'dependency'
export type BriefImpact={source:'user'|'confirmed'|'suggested',level:BriefLevel}|{source:'unset'|'unknown'}
export type BriefDue={state:'known',at:string}|{state:'unset'|'unknown'}
export type BriefDuration={state:'waiting',ms:number}|{state:'none'|'unknown'}
export type BriefBasis={wait?:BriefWait,impact?:BriefImpact,due?:BriefDue,duration?:BriefDuration,risk?:BriefRisk}

// 项目内编号只在选择影响且代表项可确认时出现，绑定的实际任务编号留在本机服务。
export type BriefTask={number:number,version:number}
export type BriefItem=BriefBasis&{ref:InboxRef,task?:BriefTask}
export type BriefProof={viewId:string,scopeId:string,stamp:string}
export type BriefCard=BriefProof&{
  state:'full'|'partial'|'unknown',at:string,fields:BriefField[],
  todo?:number,counts?:Partial<Record<InboxKind,number>>,nearest?:BriefDue,item?:BriefItem
}
// 跳转保留本次查看与原请求的双重凭据，不把其他项目的字段带入目标范围。
export type BriefJump={item:InboxRef&{scopeId:string},target:Extract<InboxTarget,{page:'plan'|'queue'|'work'}>,proof:BriefProof}
export type BriefAnswer={viewId?:string,card?:BriefCard,jump?:BriefJump,valid?:boolean}

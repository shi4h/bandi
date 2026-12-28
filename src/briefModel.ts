import type {BriefCard,BriefField,BriefLevel} from '../shared/brief'

// 选择、排序与焦点仅随当前主窗的这次查看存活。页面只接收已经核验的投影，不能直接构造调度或审批请求。
export type BriefDesk={
  projects:{id:string,name:string}[],selected:string[],fields:BriefField[],cards:BriefCard[],
  phase:'idle'|'loading'|'ready'|'expired'|'error',message:string,manual:boolean,focusId?:string,
  toggleProject:(id:string)=>void,toggleField:(field:BriefField)=>void,clear:()=>void,generate:()=>void,
  move:(scopeId:string,direction:-1|1)=>void,restore:()=>void,open:(card:BriefCard,request:boolean)=>void,
  impact:(card:BriefCard,level:BriefLevel)=>void,revoke:(scopeId:string)=>void
}

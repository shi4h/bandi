import type {PlanReview} from './planRules'

/** 已确认版本和事件都按时间先后返回。用请求号区分多次补充，不用回执顺序推断执行结果。 */
export type PlanHistory={
  versions:{version:number,draftId:string,review:PlanReview,confirmedAt:string,requestId:string}[]
  events:{version:number,draftId:string,at:string,label:string,detail:string,requestId:string}[]
}

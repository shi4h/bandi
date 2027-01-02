import {z} from 'zod'
import type {PlanCriterion} from './planCriteria'
import type {GoalDecision,Job} from './agent'

const ticket={stamp:z.string().regex(/^[a-f0-9]{64}$/),edition:z.uuid()}
const note=z.string().trim().min(1).max(500).regex(/[\p{L}\p{N}]/u)
const action=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('read')}),
  z.strictObject({...ticket,op:z.literal('review')}),
  z.strictObject({...ticket,op:z.literal('return'),reasons:z.array(note).min(1).max(12)}),
  z.strictObject({...ticket,op:z.literal('resolve'),issue:z.uuid(),criterion:z.string().min(1).max(120),note,
    files:z.array(z.string().min(1).max(4096)).min(1).max(80).optional()}),
  z.strictObject({...ticket,op:z.literal('submit')}),
  z.strictObject({...ticket,op:z.literal('accept')})
])
type Decision=Exclude<z.infer<typeof action>,{op:'read'}>
export type EditionDecision={ [A in Decision as A['op']]:Omit<A,'stamp'|'edition'> }[Decision['op']]
export type EditionIssue={id:string;number:number;from:number;body:string;reply?:string;test?:string;review?:string;
  resolution?:{at:number;criterion:string;note:string;test:string;review:string;files?:string[];version?:number}}
export const editionCommand=z.strictObject({kind:z.literal('edition'),project:z.uuid(),taskId:z.uuid(),latest:z.uuid(),
  action})
export type EditionCommand=z.infer<typeof editionCommand>
export type EditionFile={path:string;repository:string;identity:string;branch:string;head:string;before:string;headBefore?:string;after:string}
export function editionPath(file:EditionFile) {
  return file.repository==='.'?file.path:file.repository+'/'+file.path
}
export type EditionReport={trace:string;at:number;engine:string;model:string;text:string}
export type WorkbenchEdition={id:string;version:number;parent?:string;taskId:string;job:string;attempt:string;created:number;
  plan:NonNullable<Job['confirmedPlan']>;criteria:PlanCriterion[];files:EditionFile[];author:string;execution?:EditionReport;
  modules?:{id:string;label:string;version:string;job:string;attempt:string;report:EditionReport}[];
  denied:boolean;command?:string;output?:string;
  issues:EditionIssue[];returned?:EditionIssue[];material?:string;proof:string;stage:'returned'|'stale'|'ready'|'blocked'|'pending'|'accepted';
  submittedAt?:number;decidedAt?:number;reason?:string;test?:EditionReport;review?:EditionReport}
export const editionStatus={ready:'待核对',blocked:'验证未通过',stale:'需重新验证',returned:'已退回',pending:'待用户签收',accepted:'已签收',history:'已有后续回合',unsealed:'缺少已确认的交付版本'}
export type EditionView={decision?:GoalDecision;repair?:{stamp:string;reasons:string[];criteria:PlanCriterion[];reports:string[];incomplete:boolean};editions:WorkbenchEdition[];stamp:string;canReview?:boolean;reviewBlock?:string;
  peer?:EditionReport&{edition:string}}

/** 正式版已到独审阶段，重试整轮会重新派发开发。 */
export function reviewBlocked(job:Job,stage?:string) {
  const checks=job.verification?.checks
  return stage==='blocked'&&(checks?.review==='fail'||checks?.test==='pass'&&checks.review!=='off')
}

import {z} from 'zod'
import type {Job} from './agent'
import type {AgentRole} from './roles'

export const memoryCapacity=6000
export const recallLimit=3
export const recallBudget=600
export const soulLabels={purpose:'项目定位',audience:'服务对象',principle:'取舍原则'}
export const memoryModes={auto:'自动更新',review:'提取后确认',manual:'仅手动'}
const mode=z.enum(['auto','review','manual'])
const line=z.string().trim().max(120)
const soul=z.strictObject({purpose:line,audience:line,principle:line})
const version=z.int().nonnegative()
const title=z.string().trim().min(1).max(48)
const body=z.string().trim().min(1).max(320)
const id=z.uuid()
export const memoryCommand=z.strictObject({kind:z.literal('memory'),project:id,action:z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('read'),job:id.optional()}),
  z.strictObject({type:z.literal('mode'),version,mode}),
  z.strictObject({type:z.literal('soul'),version,soul}),
  z.strictObject({type:z.literal('analyse'),version}),
  z.strictObject({type:z.literal('write'),version,title,body,id:id.optional(),job:id.optional(),replace:id.optional()}),
  z.strictObject({type:z.literal('archive'),version,id})
])})
export type MemoryCommand=z.infer<typeof memoryCommand>
export type Soul=z.infer<typeof soul>
export const memorySettings=z.strictObject({mode:mode.default('auto'),soul:soul.default({purpose:'',audience:'',principle:''}),
  history:z.array(z.strictObject({soul,version})).default([])})
export const memoryNote=z.strictObject({id,title,body,version,updated:z.int().nonnegative(),state:z.enum(['active','pending','archived']),
  manual:z.boolean(),source:z.strictObject({job:id.optional(),task:id.optional(),tree:id.optional(),evidence:z.string().max(320),
    fingerprint:z.string().max(64).optional(),fileVersion:z.string().regex(/^[a-f0-9]{64}$/).optional()}).optional()})
export type MemoryNote=z.infer<typeof memoryNote>
export type MemoryDraft=Pick<MemoryNote,'title'|'body'|'source'>&{id?:string;job?:string}
export type MemoryView=z.infer<typeof memorySettings>&{project:string;version:number;notes:MemoryNote[];legacy:string;draft?:MemoryDraft;message?:string}
export type MemoryRecall={role:AgentRole;at:number;version:number;chars:number;taskChars:number;totalChars:number;
  stale:number;soul:boolean;legacy:boolean;skill:boolean;
  sources:{id:string;version:number;title:string;job?:string;task?:string;tree?:string;manual:boolean}[]}
export type MemoryUse={role:AgentRole;soul?:Soul;notes:MemoryNote[];chars:number;decision?:string;history?:MemoryRecall[]}

/** 判断 job（宿主回合）是否可手动提取，跨项目、定时、方案过渡期与未成功回合都不提供入口。 */
export function canExtract(job:Job) {
  return job.state==='ended'&&!job.error&&!job.manager&&!job.scheduled&&!job.proposal&&(!job.plan||!!job.confirmedPlan)&&
    job.question!=='/compact'&&!job.usedReference&&!(job.taskId&&job.replayable===false)&&job.source==='user'
}

/** 返回 title（string 主题）的本地去重键，忽略大小写、全半角和空白。 */
export function topicKey(title:string) {
  return title.normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
}

/** 计算 notes（MemoryNote[]）中有效条目的主题、正文和分隔符共占多少字符。 */
export function storedSize(notes:MemoryNote[]) {
  return notes.filter(note=>note.state==='active').map(note=>note.title+' · '+note.body).join('\n').length
}

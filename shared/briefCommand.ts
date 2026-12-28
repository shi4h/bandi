import {z} from 'zod'
import {briefFields,briefLevels,type BriefField,type BriefLevel} from './brief'
import {inboxRef} from './inbox'

const id=z.uuid()
const field=z.enum(Object.keys(briefFields) as [BriefField,...BriefField[]])
const level=z.enum(Object.keys(briefLevels) as [BriefLevel,...BriefLevel[]])
const selection=z.array(id).min(1).refine(ids=>new Set(ids).size===ids.length)
const fields=z.array(field).min(1).max(Object.keys(briefFields).length).refine(keys=>new Set(keys).size===keys.length)
const identity={viewId:id,scopeId:id}
export const briefProof=z.strictObject({...identity,stamp:z.string().regex(/^[0-9a-f]{64}$/)})
const task=z.strictObject({number:z.int().positive(),version:z.int().positive()})

// 一次只允许查询一个明确项目。禁止随请求附送会话、任职、目标地址或未选择的字段。
export const briefCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('begin'),scopes:selection,fields}),
  z.strictObject({kind:z.literal('read'),...identity}),
  z.strictObject({kind:z.literal('verify'),proof:briefProof}),
  z.strictObject({kind:z.literal('locate'),proof:briefProof,ref:inboxRef}),
  z.strictObject({kind:z.literal('impact'),proof:briefProof,ref:inboxRef,task,level}),
  z.strictObject({kind:z.literal('revoke'),...identity}),
  z.strictObject({kind:z.literal('end'),viewId:id})
])
export type BriefCommand=z.infer<typeof briefCommand>

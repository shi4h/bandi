import {z} from 'zod'
import type {AgentPolicy} from './agent'

export const boardPermissions={none:'未授权',read:'只读',write:'读写'}
export const contextKinds={finding:'发现',blocker:'阻塞'}
const stamp=z.string().regex(/^[a-f0-9]{64}$/)
const access=z.enum(['none','read','write'])
const target=z.strictObject({project:z.uuid(),revision:z.int().nonnegative(),taskId:z.uuid(),latest:z.uuid()})
const action=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('inspect')}),
  z.strictObject({op:z.literal('grant'),stamp,mode:access}),
  z.strictObject({op:z.literal('read'),stamp}),
  z.strictObject({op:z.literal('history'),stamp,id:z.uuid()}),
  z.strictObject({op:z.literal('write'),stamp,id:z.uuid().optional(),version:z.int().nonnegative(),kind:z.enum(['finding','blocker']),
    body:z.string().trim().min(1).max(1200)})
])
export const contextBoardCommand=target.extend({kind:z.literal('contextBoard'),action})
export type BoardCommand=z.infer<typeof contextBoardCommand>
export type BoardScope=z.infer<typeof target>
export type BoardAction=z.infer<typeof action>
export type BoardAccess=z.infer<typeof access>
export type BoardSource={project:string;revision:number;taskId:string;job:string;attempt:string;role:string;tree?:string;plan?:number;
  permission:AgentPolicy['permission'];grant:number}
export type BoardGrant={stamp:string;mode:BoardAccess;canWrite:boolean;source:BoardSource}
export type BoardEntry={id:string;version:number;updated:number;kind:keyof typeof contextKinds;body:string;source:BoardSource}
export type ContextBoardView={project:string;version:number;entries:BoardEntry[]}

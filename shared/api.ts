import { z } from 'zod'

const file=z.string().min(1).max(4096)
const id=z.uuid()
const size={cols:z.int().min(2).max(500),rows:z.int().min(1).max(300)}
// 只允许工作台的具体操作，工作区根目录由主进程的系统对话框决定。
export const commands=z.discriminatedUnion('op',[
  z.object({op:z.literal('state')}),
  z.object({op:z.literal('list'),path:z.string().max(4096)}),
  z.object({op:z.literal('read'),path:file}),
  z.object({op:z.literal('save'),path:file,text:z.string().max(2_000_000),version:z.string()}),
  z.object({op:z.literal('git')}),
  z.object({op:z.literal('diff'),path:file}),
  z.object({op:z.literal('history'),id}),
  z.object({op:z.literal('send'),id,prompt:z.string().trim().min(1).max(64000),agent:z.enum(['codex','claude']),edit:z.boolean()}),
  z.object({op:z.literal('stop'),id}),
  z.object({op:z.literal('terminal'),...size}),
  z.object({op:z.literal('resize'),...size}),
  z.object({op:z.literal('input'),data:z.string().max(100000)}),
  z.object({op:z.literal('closeTerminal')})
])
export type Command=z.infer<typeof commands>
export type Agent='codex'|'claude'
export type Session={id:string; title:string;agent:Agent;updated:number;running:boolean}
export type Snapshot={root:string; sessions:Session[]; available:Record<Agent,boolean>}
export type Entry={name:string;path:string;folder:boolean}
export type Repo={branch:string;changes:{path:string;status:string}[]}
export type Message={role:'user'|'assistant'|'error';text:string}
export type DocumentData={text:string;version:string}
export type Notice={type:'update';id:string}|{type:'output';data:string}|{type:'closed'}|{type:'fatal';error:string}
export type Control='min'|'max'|'quit'|'folder'
export interface Bridge{
  call<T=void>(cmd:Command):Promise<T>
  control(action:Control):Promise<boolean>
  listen(cb:(event:Notice)=>void):()=>void
}

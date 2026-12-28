import {z} from 'zod'

const id=z.uuid()
const resource={scopeId:id,resourceId:id}
const target={...resource,sessionId:id}
const size={cols:z.int().min(2).max(500),rows:z.int().min(1).max(250)}

// 仅手动终端专属主窗桥接受本契约。窗口不能指定程序、参数、环境或路径，输入正文也不属于组织与 Bot 命令。
export const terminalCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('list'),scopeId:id}),
  z.strictObject({kind:z.literal('open'),...resource,...size}),
  z.strictObject({kind:z.literal('attach'),...target}),
  z.strictObject({kind:z.literal('input'),...target,data:z.string().min(1).max(65536)}),
  z.strictObject({kind:z.literal('resize'),...target,...size}),
  z.strictObject({kind:z.literal('end'),...target})
])
export type TerminalCommand=z.infer<typeof terminalCommand>
export type TerminalView={
  scopeId:string,resourceId:string,sessionId:string,initialPath:string,
  status:'running'|'stopping'|'ended'|'unknown',cols:number,rows:number,exitCode?:number
}
// 快照仅在打开或用户重新展开时返回，使用同一会话的序号衔接增量。旧输出被裁去时不宣称完整。
export type TerminalAnswer={
  error?:string,sessions?:TerminalView[],session?:TerminalView,output?:string,sequence?:number,truncated?:boolean
}
export type TerminalEvent={session:TerminalView,sequence:number,data?:string}

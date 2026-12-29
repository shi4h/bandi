import {z} from 'zod'
import type {CheckoutGit,CheckoutPatch} from './checkoutGit'
import type {TerminalAnswer,TerminalCommand,TerminalEvent} from './manualTerminal'

const id=z.uuid(),path=z.string().min(1).max(4096)
const origin={scopeId:id,revision:z.int().positive(),viewId:id}
const resource={...origin,resourceId:id}
const stamp=z.string().regex(/^[a-f0-9]{64}$/)

// 只接收项目资源编号和相对路径。实际位置、工具位置、启动程序及目录身份永远不由窗口提供。
export const checkoutCommand=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('begin'),...origin}),
  z.strictObject({kind:z.literal('leave'),...origin}),
  z.strictObject({kind:z.literal('list'),...resource,path:z.string().max(4096)}),
  z.strictObject({kind:z.literal('preview'),...resource,path,stamp}),
  z.strictObject({kind:z.literal('status'),...resource}),
  z.strictObject({kind:z.literal('diff'),...resource,path,stamp})
])
export type CheckoutCommand=z.infer<typeof checkoutCommand>
export type CheckoutOrigin={viewId:string,scopeId:string,revision:number}
export type CheckoutEntry={path:string,name:string,kind:'file'|'folder'|'nested',stamp:string}
export type CheckoutLayer={path:string,entries:CheckoutEntry[],skipped:number}
export type CheckoutText={text:string,version:string}
export type CheckoutAnswer={
  error?:string,viewId:string,resourceId?:string,layer?:CheckoutLayer,
  preview?:CheckoutText,git?:CheckoutGit,patch?:CheckoutPatch,invalidRoot?:boolean
}

// 原生项目不需要组织索引与任职。页面只使用同一套目录显示字段，实际根和授权由服务重新取得。
export type CheckoutResource=Pick<import('./org').Resource,'id'|'name'|'path'|'overlap'|'available'>

// Windows 本机项目和旧文件演练共用三个固定入口。终端键盘输入不经过工作服务、组织请求或 Bot 消息。
declare global {interface Window {
  fileTrial?:true
  checkout?:(command:CheckoutCommand)=>Promise<CheckoutAnswer>
  manualTerminal?:(command:TerminalCommand)=>Promise<TerminalAnswer>
  onManualTerminal?:(listener:(event:TerminalEvent)=>void)=>()=>void
}}

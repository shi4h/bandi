import {sep} from 'node:path'
import {directoryKey} from './queueMeter'

declare const __WINDOWS_WORKBENCH__:boolean
export const windowsWorkbench=typeof __WINDOWS_WORKBENCH__==='boolean'&&__WINDOWS_WORKBENCH__
export const pathNotice='请先通过添加项目选择目录，并从要求中移除本机路径。'

/** 沿用原生 Windows Codex 准入。服务商由本人客户端选择，线程与启动回执须一致，网络策略须显式关闭。 */
export function validCodexThread(provider:unknown,threadProvider:unknown,network:unknown) {
  if(!windowsWorkbench)return network===undefined||network===false
  return typeof provider==='string'&&!!provider.trim()&&provider===threadProvider&&network===false
}

/** 判断 Windows 草稿 body 中是否可能有本机绝对路径，返回值只用于阻止投递，不解析目录、不访问磁盘。
 * 盘符和文件地址可能紧接中文，网络共享和根路径还需区分网址、相对源码名与 /compact 指令。 */
export function containsWindowsPath(body:string):boolean {
  if(!windowsWorkbench)return false
  // Windows 必须经系统选框登记目录。直接套用 Finder 规则会把盘符和共享目录当作普通问题发给模型。
  if(/(?:(?:^|[^a-z0-9_])[a-z]:[\\/]|file:[\\/]|\\\\|%[^%\r\n]+%[\\/]|~[\\/])/i.test(body))return true
  // 中文指令后可直接跟根路径。已带目录前缀的中文路径段（如 .\文档\说明.md）仍是相对引用。
  if(/(?:^|[^\p{Script=Han}\w.\\/])\p{Script=Han}+\\(?=\S)/u.test(body))return true
  // 兼顾正斜杠共享目录、根相对路径及从其他平台粘贴的完整路径，不把 URL 协议或项目内相对路径当作本机目录。
  return /(?:^|[\s"'“‘(\[{（，。；：=「『【《<>|\x60])(?:\\(?!\s)|\/\/[^\s/]|\/[^\s/]+\/)|\p{Script=Han}\/\/[^\s/]/u.test(body)
}

/** 直接请求、归属推断与派发共用一条路径边界。 */
export function checkProjectInput(body:string,project?:string) {
  if(windowsWorkbench&&project==='draft'||containsWindowsPath(body))throw Error(pathNotice)
}

/** 运行、失联占用与交付统一比较实际目录。Windows 沿用队列的大小写和分隔符规则。 */
export function overlapsDirectory(left:string,right:string) {
  const a=windowsWorkbench?directoryKey(left):left+sep
  const b=windowsWorkbench?directoryKey(right):right+sep
  return a.startsWith(b)||b.startsWith(a)
}

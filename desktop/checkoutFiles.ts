import {createHash} from 'node:crypto'
import {lstatSync,realpathSync,type BigIntStats} from 'node:fs'
import {join,relative} from 'node:path'
import type {CheckoutEntry} from '../shared/checkout'
import {directory,entries,excludedName} from './projectIndex'
import {readLocalFile} from './sources'

/** 文件与 Git 共用 Windows 名称检查，防止设备名、替代流及短名绕过边界。点段和隐藏项仍由各自入口判断。 */
export function unsafePart(part:string) {
  return /^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)|[. ]$|~\d+(?:\.|$)|[\\:*?"<>|\x00-\x1f\x7f]/iu.test(part)
}

/** 只接受从根开始的正斜杠相对段。完整检查后才访问文件系统，拒绝上级路径、敏感资料、依赖和控制字符。 */
function segments(path:string) {
  const parts=path.split('/')
  if (!path||path.length>4096||parts.some(part=>!part||excludedName(part)||unsafePart(part))) throw Error('SCOPE_DENIED')
  return parts
}

/** 逐层核对真实对象，拒绝链接和独立的嵌套检出。删除项可以没有末端路径，仍要检查所有存在的祖先。 */
function resolveItem(root:string,path:string,showBoundary=false,allowNested=false,parents?:string[]) {
  const parts=segments(path)
  let current=root
  for(const [index,part] of parts.entries()) {
    current=join(current,part)
    const info=lstatSync(current,{bigint:true,throwIfNoEntry:false})
    if (!info) return
    // 不对链接做 realpath，不进入硬链接文件或特殊设备。只有普通目录可以出现在路径中间。
    const final=index===parts.length-1
    if (info.isSymbolicLink()||(!info.isDirectory()&&(!final||!info.isFile()||info.nlink!==1n))) throw Error('SCOPE_DENIED')
    if (relative(current,realpathSync.native(current))!=='') throw Error('SCOPE_DENIED')
    // 单独仓库仅在上一级列表标出入口。即使绑定了父目录，也必须独立选择嵌套检出才能浏览。
    const nested=info.isDirectory()&&!!lstatSync(join(current,'.git'),{throwIfNoEntry:false})
    if (nested&&!allowNested&&(!showBoundary||!final)) throw Error('SCOPE_DENIED')
    if (final) return {target:current,info,nested}
    parents?.push([info.dev,info.ino,info.birthtimeNs].join('/'))
  }
}

/** 为 Git 的当前目录、已删文件和新增项提供同一权限判定。调用者另行核对已绑定的根身份，不向窗口区分被拒原因。 */
export function permittedPath(root:string,path:string) {
  try {resolveItem(root,path);return true}
  catch {return false}
}

/** 为工作区普通文件写入复验路径：单仓项目仍拦截嵌套 Git 仓库，多仓工作区（根目录无 .git）允许进入普通子仓目录，
 * 但同样严格拒绝上级越界、软硬链接、.git 内部文件与敏感隐藏项。 */
function workspaceEdit(root:string,path:string,parents?:string[]) {
  const multiRepo=!lstatSync(join(root,'.git'),{throwIfNoEntry:false})
  return resolveItem(root,path,false,multiRepo,parents)
}

export function permittedWorkspaceEdit(root:string,path:string) {
  try {
    workspaceEdit(root,path)
    return true
  } catch {return false}
}

/** 单次文件审批绑定根、已存在的每层父目录及文件版本。缺失项后来出现也须重新申请。 */
export function workspaceEditVersion(root:string,path:string) {
  try {
    const parents=[directory(root).identity]
    const item=workspaceEdit(root,path,parents)
    if(item&&!item.info.isFile())return
    return JSON.stringify([path,parents,item?stamp(item.target,item.info):null])
  } catch {return undefined}
}

/** 校验并返回 root（已核验根目录，string）内 path（相对路径，string）对应的真实普通文件或目录路径。
 * 拒绝链接、越界段、隐藏敏感名与嵌套仓库，供宿主安全外部打开复用。 */
export function resolveCheckoutItem(root:string,path:string):string {
  const item=resolveItem(root,path)
  if(!item||(!item.info.isFile()&&!item.info.isDirectory()))throw Error('SOURCE_CHANGED')
  return item.target
}

/** 元数据指纹同时绑定检出路径和相对位置。同名同内容的两份副本或被原位替换的新对象不能共用旧入口。 */
function stamp(target:string,info:BigIntStats) {
  return createHash('sha256').update([target,info.dev,info.ino,info.birthtimeNs,info.mtimeNs,info.ctimeNs,info.size].join('/')).digest('hex')
}

/** 在已核准的目录内按清单指纹读取指定文本。最多 1 MiB，二进制和无效 UTF-8 只报告限制，不交付部分原文。 */
export async function readCheckoutText(root:string,path:string,expected?:string) {
  return readCheckoutTextSync(root,path,expected)
}

/** 在 root（已核验根目录，string）内读取 path（相对路径，string），可指定 expected（元数据指纹，string）。
 * 返回 UTF-8 正文和版本，供同步的问答复验与异步的检出预览共用。 */
export function readCheckoutTextSync(root:string,path:string,expected?:string) {
  try {
    const item=resolveItem(root,path)
    if (!item?.info.isFile()) throw Error('SOURCE_CHANGED')
    const {target,info}=item
    const identity=stamp(target,info)
    if (expected&&identity!==expected) throw Error('SOURCE_CHANGED')
    // 在同一只读句柄的读取前后检查文件身份。原路径与句柄有任一偏离时均丢弃返回值。
    if (info.size>1048576n) throw Error('SOURCE_UNSUPPORTED')
    const {bytes,version}=readLocalFile(target,held=>{
      if (!held.isFile()||held.nlink!==1n||stamp(target,held)!==identity) throw Error('SOURCE_CHANGED')
    })
    const again=resolveItem(root,path)
    if (!again||stamp(target,again.info)!==identity) throw Error('SOURCE_CHANGED')
    // 禁止按系统代码页猜测不可信内容，纯文本展示也不执行文件里的 HTML 或脚本。
    if (bytes.includes(0)) throw Error('SOURCE_UNSUPPORTED')
    try {return {text:new TextDecoder('utf-8',{fatal:true}).decode(bytes),version}}
    catch {throw Error('SOURCE_UNSUPPORTED')}
  } catch (error) {
    if (error instanceof Error&&['SOURCE_UNSUPPORTED','SCOPE_DENIED'].includes(error.message)) throw error
    throw Error('SOURCE_CHANGED')
  }
}

/** 只展开一个明确选择的目录层级，根由已核准绑定提供。子仓只给出边界，排除项仅计数，超限不返回截断列表。 */
export function checkoutEntries(root:string,path:string) {
  const selected=path?resolveItem(root,path):undefined
  if (path&&!selected?.info.isDirectory()) throw Error('SOURCE_CHANGED')
  const folder=directory(selected?.target??root)
  const layer=entries(folder,{folders:1,entries:4096})
  const rows:CheckoutEntry[]=[]
  for (const entry of layer) {
    const child=path?path+'/'+entry.name:entry.name
    // 先排除链接和私有名称，避免对子项做进一步探测。并发替换不能沿用之前的目录身份。
    if (excludedName(entry.name)||entry.isSymbolicLink()||unsafePart(entry.name)) continue
    // 硬链接在目录项上与普通文件相同。拒绝该项本身，不能因一个被排除的同级文件使整层无法打开。
    let item:ReturnType<typeof resolveItem>
    try {item=resolveItem(root,child,true)}
    catch(error) {
      if (error instanceof Error&&error.message==='SCOPE_DENIED') continue
      throw error
    }
    if (!item) throw Error('SOURCE_CHANGED')
    const kind=item.nested?'nested':item.info.isDirectory()?'folder':'file'
    rows.push({path:child,name:entry.name,kind,stamp:stamp(item.target,item.info)})
  }
  // 项目切换另由服务复核，当前层本身也要防止在枚举期间被同名目录替换。
  if (directory(folder.path).identity!==folder.identity) throw Error('SOURCE_CHANGED')
  rows.sort((a,b)=>Number(a.kind==='file')-Number(b.kind==='file')||a.name.localeCompare(b.name,'zh',{numeric:true}))
  return {path,entries:rows,skipped:layer.length-rows.length}
}

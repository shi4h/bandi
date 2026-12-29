import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {dirname,join} from 'node:path'
import {identity,inspect,localPath,lookup,parentOf,recheck,stamp,timeLeft,type ExportTarget} from './exportTarget'
import {checkOriginal,closeFolder,parkOriginal,prepareOriginal,restoreOriginal,releaseOriginal,type SavedOriginal} from './exportReplace'

export type {ExportTarget} from './exportTarget'
type Staging={path:string;identity?:string}
const issued=new WeakSet<ExportTarget>()
// 只有原服务中尚存的成功回执能定位本次写出的文件。回执丢弃时也释放关联目录。
const written=new WeakMap<object,ExportTarget>()

/** 仅接受宿主原生选择器提供的绝对 Markdown 目标。快照留在服务内，复制字段不能伪造一次确认。 */
export function inspectTarget(path:string):ExportTarget {
  try {
    const snapshot=Object.freeze(inspect(localPath(path)))
    issued.add(snapshot)
    return snapshot
  } catch {throw Error('EXPORT_FAILED')}
}

/** 打开位置前核验原始成功回执与文件身份，不允许改用同名替身或把历史核对当作新的写入权。 */
export function savedLocation(proof:{digest:string;size:number}) {
  const target=written.get(proof)
  if (!target || target.digest!==proof.digest || target.size!==proof.size) throw Error('SOURCE_CHANGED')
  recheck(target)
  return target.path
}

/** 在目标同目录独占暂存，不用原文件作写入缓冲。先保存句柄身份，写入或刷盘失败也仅清理自己创建的文件。 */
function stage(temp:Staging,bytes:Buffer) {
  const fd=fs.openSync(temp.path,'wx',0o600)
  try {
    temp.identity=identity(fs.fstatSync(fd,{bigint:true}))
    fs.writeFileSync(fd,bytes)
    fs.fsyncSync(fd)
  } finally {fs.closeSync(fd)}
}

/** 只删除本次暂存的目录项。父目录或暂存路径被调换时不能删除其他程序后来放入的同名文件。 */
function discard(temp:Staging,parent:string) {
  if (!temp.identity) return
  if (parentOf(temp.path)!==parent) throw Error()
  const current=lookup(temp.path)
  if (!current || !current.isFile() || identity(current)!==temp.identity) throw Error()
  fs.unlinkSync(temp.path)
  temp.identity=undefined
}
type Commit={
  source:ExportTarget;temp:Staging;deadline:number;verify?:()=>void;saved?:SavedOriginal
  digest:string;size:number;committed:boolean
}

/** 校验新正文和原件。先检查权限再动原件，核验及提交都受当前请求的时间限制。 */
function ready(input:Commit) {
  const {source,temp,deadline,digest,size,verify}=input
  const staged=inspect(temp.path,{parent:source.parent,identity:temp.identity},false,deadline)
  if (!temp.identity || staged.identity!==temp.identity || staged.digest!==digest || staged.size!==size)
    throw Error('SOURCE_CHANGED')
  // 文件检查期间可能已经撤权，未完成的异步核验不能授予当前写入权。
  recheck(source,true,deadline)
  if (verify && verify()!==undefined) throw Error('EXPORT_FAILED')
  timeLeft(deadline)
  if (parentOf(source.path)!==source.parent) throw Error('SOURCE_CHANGED')
  // 临时授权结束后必须仍是同一个原件。新建时若出现任何目标都要重选。
  const original=lookup(source.path)
  if ((original?stamp(original):undefined)!==source.stamp ||
      stamp(fs.lstatSync(temp.path,{bigint:true}))!==staged.stamp) throw Error('SOURCE_CHANGED')
  return staged
}

/** 系统报告错误也可能已经写入。先核对当前目标的身份，确认没有占位才按普通失败处理。 */
function classifyLinkError(input:Commit) {
  try {
    if (parentOf(input.source.path)!==input.source.parent) return 'OUTCOME_UNKNOWN'
    const file=lookup(input.source.path)
    if (!file) return 'EXPORT_FAILED'
    return identity(file)===input.temp.identity?'OUTCOME_UNKNOWN':'SOURCE_CHANGED'
  } catch {return 'OUTCOME_UNKNOWN'}
}

/** 新建和覆盖最后一步都使用独占链接。连最后核对之后出现的竞争文件也不能被改名覆盖。 */
function publish(input:Commit,staged:ExportTarget) {
  const {source,temp,deadline,saved}=input
  if (saved) {
    parkOriginal(saved,deadline)
    // 读取保留区摘要可能跨越一次撤权。成功占用原路径之前再次核实用户授权，失败只还原原件。
    if (input.verify && input.verify()!==undefined) throw Error('EXPORT_FAILED')
    checkOriginal(saved)
  }
  // 保留原件期间若暂存内容或父目录被替换，仅恢复原件，不发布未知正文。
  timeLeft(deadline)
  if (parentOf(source.path)!==source.parent || stamp(fs.lstatSync(temp.path,{bigint:true}))!==staged.stamp)
    throw Error('SOURCE_CHANGED')
  try {fs.linkSync(temp.path,source.path)}
  catch {throw Error(classifyLinkError(input))}
  // 已有实际副作用，从此处起的故障只能报告待核实，不得再次替换或自动还原目标。
  input.committed=true
  discard(temp,source.parent)
}

/** 发布后按最终路径读回实际文件。只有字节与原文相同才释放旧件，并给本窗口一次只读定位依据。 */
function verifyWritten(input:Commit,staged:ExportTarget) {
  const {source,saved,digest,size}=input
  const actual=inspect(source.path,staged,false,input.deadline)
  if (actual.identity!==staged.identity || actual.size!==size || actual.digest!==digest) throw Error()
  if (saved) releaseOriginal(saved)
  // 只有此服务保留的真实回执对象才可用于定位，复制相同字段不构成权限。
  const proof=Object.freeze({digest,size})
  written.set(proof,actual)
  return proof
}

/** 仅执行已经确认的单次提交。前置失败恢复原件，提交后失败保留现场，清理只处理本次有权操作的暂存项。 */
function commit(input:Commit,bytes:Buffer,exportId:string) {
  const {source,temp,deadline}=input
  try {
    recheck(source,false,deadline)
    stage(temp,bytes)
    if (source.exists) input.saved=prepareOriginal(source,exportId,temp)
    // 使用同一时间上限核验原件和成品，不允许大目标长时间占用本地服务后继续覆盖。
    const staged=ready(input)
    publish(input,staged)
    return verifyWritten(input,staged)
  } catch (error) {
    if (input.committed) throw Error('OUTCOME_UNKNOWN')
    if (input.saved) restoreOriginal(input.saved)
    // 调用方只能区分需重选、确定未写和结果待核实。不披露系统异常或文件目录。
    const code=error instanceof Error?error.message:''
    if (code==='SOURCE_CHANGED' || code==='OUTCOME_UNKNOWN') throw Error(code)
    throw Error('EXPORT_FAILED')
  } finally {
    if (input.saved) closeFolder(input.saved)
    try {discard(temp,source.parent)} catch { /* 路径失去归属，不清理未知文件。 */ }
  }
}

/** 仅接受原目标快照、完整 UTF-8 正文和同步授权检查。覆盖分别在移动原件及占位前复核，
 * 核验函数不得依赖目标仍在原位。exportId 绑定保留区，禁止复用尝试过的快照。 */
export function writeMarkdown(source:ExportTarget,content:string,verify?:()=>void,exportId:string=randomUUID()) {
  if (!issued.delete(source) || typeof content!=='string' || !content.trim()) throw Error('EXPORT_FAILED')
  const deadline=performance.now()+6000
  const bytes=Buffer.from(content,'utf8')
  // 孤立代理项会被编码器替换，不能把损失文字的文件认作用户验收的原版。
  if (bytes.toString('utf8')!==content) throw Error('EXPORT_FAILED')
  const digest=createHash('sha256').update(bytes).digest('hex')
  const temp={path:join(dirname(source.path),'.bandi-'+randomUUID()+'.tmp')}
  return commit({source,temp,verify,deadline,digest,size:bytes.length,committed:false},bytes,exportId)
}

/** 仅供已核准单文件撤销调用。source 是原成功写入的当前完整后态，content 是服务端封存的写前正文。
 * 复用原件保护及独占提交，避免在末次复查后直接覆盖他人新改动。verify 在移走原件前和占位前都须重验权限。 */
export function restoreApprovedText(source:ExportTarget,content:string,verify:()=>void,requestId:string) {
  if(!source.exists||!source.identity||!source.digest||!source.stamp||!content||typeof verify!=='function')
    throw Error('SOURCE_CHANGED')
  const bytes=Buffer.from(content,'utf8')
  if(bytes.toString('utf8')!==content||bytes.length>1048576)throw Error('SOURCE_CHANGED')
  // 此处不能把项目原件登记成可导出的 Markdown 快照。只向撤销服务返回实际写入的字节数和摘要。
  const digest=createHash('sha256').update(bytes).digest('hex')
  const temp={path:join(dirname(source.path),'.bandi-'+randomUUID()+'.tmp')}
  verify()
  return {...commit({source,temp,verify,deadline:performance.now()+6000,digest,size:bytes.length,committed:false},bytes,requestId)}
}

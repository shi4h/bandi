import {createHash} from 'node:crypto'
import fs,{type BigIntStats} from 'node:fs'
import {dirname,extname,join,parse,sep} from 'node:path'
import {isDeepStrictEqual} from 'node:util'

export type ExportTarget=Readonly<{
  path:string;parent:string;exists:boolean;size:number;identity?:string;stamp?:string;digest?:string;modified?:string
}>
/** 校验 path（原生保存框返回的绝对路径字符串），返回本机格式的 Markdown 路径。
 * Mac 使用单斜杠根，拒绝反斜杠、空段和点段，避免归一化改变实际授权的目标。 */
export function localPath(path:string) {
  if(process.platform==='darwin') {
    if(typeof path!=='string'||!path.startsWith('/')||extname(path).toLowerCase()!=='.md')throw Error()
    const parts=path.slice(1).split('/')
    if(parts.some(part=>!part||part==='.'||part==='..'||/[\\:\x00-\x1f\x7f]/.test(part)))throw Error()
    return path
  }
  if (process.platform!=='win32' || typeof path!=='string' || !/^[a-z]:[\\/]/i.test(path)) throw Error()
  const parts=path.slice(3).split(/[\\/]/)
  for (const part of parts) {
    // 逐段拒绝点号跳转、末尾空格或点、保留设备名及分隔字符，禁止先折叠再校验。
    if (!part || /[ .]$|[<>:"|?*\x00-\x1f]/.test(part)) throw Error()
    if (/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(part)) throw Error()
  }
  if (extname(path).toLowerCase()!=='.md') throw Error()
  return path.replaceAll('/','\\')
}

/** 同卷提交用卷号与文件号识别对象。Windows 在同名文件刚被移走后可能沿用旧创建时间，
 * 把创建时间作为改名前后身份会误报已写结果未知。原路径的改动检查仍另核对时间和摘要。 */
export function identity(info:BigIntStats) {
  if (!info.ino) throw Error()
  return [info.dev,info.ino].join(':')
}

/** 从 path（已核验的本机路径字符串）的根开始逐层检查，返回目录身份链字符串，拒绝链接及路径替换。 */
export function parentOf(path:string) {
  const folder=dirname(path),root=parse(path).root
  const levels=[root,...folder.slice(root.length).split(sep).filter(Boolean)]
  const chain:string[]=[]
  let current=''
  for (const part of levels) {
    current=join(current,part)
    const info=fs.lstatSync(current,{bigint:true})
    // 目录联接、符号链接或解析到另一卷及共享路径时，均不可继续沿原字符串访问子项。
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error()
    if (fs.realpathSync.native(current).toLowerCase()!==current.toLowerCase()) throw Error()
    // 目录本身不参与文件改名，仍以创建时间加强对同路径目录替换的检测。
    chain.push([identity(info),info.birthtimeNs].join(':'))
  }
  fs.accessSync(folder,fs.constants.W_OK)
  return chain.join('/')
}

/** 只把最终目标本身的 ENOENT 解释为可新建，权限不足和路径异常不能降级为没有文件。 */
export function lookup(path:string) {
  try {return fs.lstatSync(path,{bigint:true})}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT') return
    throw error
  }
}

/** 所有原件和暂存件必须是无别名的普通文件。时间和大小相同仍需另外核对内容。 */
export function stamp(info:BigIntStats) {
  if (!info.isFile() || info.isSymbolicLink() || info.nlink!==1n || !Number.isSafeInteger(Number(info.size)))
    throw Error()
  return [identity(info),info.birthtimeNs,info.size,info.mtimeNs,info.ctimeNs,info.mode].join(':')
}

/** 主进程等待八秒，给回执留出余量。每次读块及发布前均检查，超时不把部分摘要当作用户看过的原件。 */
export function timeLeft(deadline:number) {
  if (performance.now()>=deadline) throw Error('EXPORT_FAILED')
}

/** 只读取打开时观察到的字节数。分块摘要避免大目标占满内存，也不会因外部持续追加而无限读取。 */
function digestOf(fd:number,size:number,deadline:number) {
  const hash=createHash('sha256'),buffer=Buffer.alloc(64*1024)
  let remaining=size
  while (remaining>0) {
    timeLeft(deadline)
    const count=fs.readSync(fd,buffer,0,Math.min(remaining,buffer.length),null)
    // 文件可能在读取中被截短。提前遇到末尾应拒绝，不能只校验仍可读取的前半部分。
    if (!count) throw Error()
    hash.update(buffer.subarray(0,count))
    remaining-=count
  }
  return hash.digest('hex')
}

/** 对照路径、打开的句柄和读取后的路径，防止预览期间将两个同名文件拼成一份确认快照。 */
export function inspect(path:string,expected?:Pick<ExportTarget,'parent'|'identity'>,confirm=false,
  deadline=performance.now()+6000):ExportTarget {
  timeLeft(deadline)
  const parent=parentOf(path)
  if (expected && parent!==expected.parent) throw Error('SOURCE_CHANGED')
  const file=lookup(path)
  if (!file) return {path,parent,exists:false,size:0}
  // 发现未授权的新文件或目录替换后不再读取其正文，同名并不代表仍是原来选中的对象。
  if (expected && identity(file)!==expected.identity) throw Error('SOURCE_CHANGED')
  const before=stamp(file)
  if (fs.realpathSync.native(path).toLowerCase()!==path.toLowerCase()) throw Error()
  // 预览仅只读。实际覆盖前另以不截断的读写句柄复核写权限和共享锁，从不通过该句柄修改原件。
  fs.accessSync(path,fs.constants.R_OK|fs.constants.W_OK)
  const fd=fs.openSync(path,confirm?'r+':'r')
  try {
    if (stamp(fs.fstatSync(fd,{bigint:true}))!==before) throw Error()
    const size=Number(file.size),digest=digestOf(fd,size,deadline)
    // 重新确认父链和当前路径仍指向同一对象，不能只看句柄仍旧有效。
    if (stamp(fs.fstatSync(fd,{bigint:true}))!==before || parentOf(path)!==parent ||
        stamp(fs.lstatSync(path,{bigint:true}))!==before) throw Error()
    timeLeft(deadline)
    return {path,parent,exists:true,size,digest,identity:identity(file),stamp:before,modified:String(file.mtimeNs)}
  } finally {fs.closeSync(fd)}
}

/** 重读完整目标。缺失、同名替换、已改写或新出现的目标都要求重新选择。 */
export function recheck(snapshot:ExportTarget,confirm=false,deadline?:number) {
  try {
    if (!isDeepStrictEqual(inspect(snapshot.path,snapshot,confirm,deadline),snapshot)) throw Error()
  } catch (error) {
    // 超时没有证明原件有改动，提示重新选择。其余差异均使原有覆盖授权失效。
    if (error instanceof Error && error.message==='EXPORT_FAILED') throw error
    throw Error('SOURCE_CHANGED')
  }
}

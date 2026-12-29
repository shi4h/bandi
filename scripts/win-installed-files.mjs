import {lstatSync,readdirSync,realpathSync} from 'node:fs'
import {basename,isAbsolute,join,normalize,relative} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {complete,fileDigest,msiFolder,verifyAcceptanceApp} from './win-msi-files.mjs'

/** 从宿主已核实的清单取固定字段，按指定实窗或验收产品返回能独立比较的记录。禁止降级为普通包。 */
function checkedFiles(manifest,trial) {
  const files=manifest.files.map(({path,size,sha256})=>{
    if(typeof path!=='string'||!Number.isSafeInteger(size)||size<=0||
      typeof sha256!=='string'||!/^[0-9a-f]{64}$/.test(sha256))throw Error()
    return {path,size,sha256}
  })
  // 只检查文件名会遗漏错误产品版本和额外字段。沿用实窗验包要求，再排除 Windows 大小写别名。
  if(!isDeepStrictEqual(complete(files,trial),manifest)||
    new Set(files.map(file=>file.path.toLowerCase())).size!==files.length)throw Error()
  return files
}

/** 由已准入的清单建立父目录到直接子项的映射。只根据已知路径逐层展开，父目录总在子目录之前核验。 */
function directories(root,files) {
  const tree=new Map()
  for(const {path} of files) {
    let dir=root
    // 只把当前分量登记到父目录，末级文件不会作为目录被枚举。
    for(const name of path.split('/')) {
      if(!tree.has(dir))tree.set(dir,new Set())
      tree.get(dir).add(name)
      dir=join(dir,name)
    }
  }
  return tree
}

/** 只对清单内目录或文件取元数据，返回与替换及改写有关的身份信息。忽略可能由正常读取改变的访问时间。 */
function stamp(path,expectedSize) {
  const info=lstatSync(path,{bigint:true})
  if(expectedSize===undefined) {
    if(!info.isDirectory()||relative(path,realpathSync.native(path)))throw Error()
  } else if(!info.isFile()||info.nlink!==1n||info.size!==BigInt(expectedSize))throw Error()
  // 同名和等长不足以区分安装文件与替换件，原件被原位改写还须核对变更时间。
  return [info.dev,info.ino,info.birthtimeNs,info.mtimeNs,info.ctimeNs]
}

/** 逐层核实安装树并返回整批身份。只比对目录直接返回的名称，陌生文件与目录都不查询属性或打开内容。 */
function snapshot(root,tree,files) {
  const marks=[]
  for(const [dir,expected] of tree) {
    // 只逐件核对摘要会放过额外载荷。先排除目录本身及祖先重定向，再核对这一层的精确大小写与数量。
    marks.push(stamp(dir))
    const names=readdirSync(dir)
    if(names.length!==expected.size||names.some(name=>!expected.has(name)))throw Error()
  }
  // 所有目录都确认后才触及清单文件，未知载荷不能成为计算摘要的输入。
  for(const file of files)marks.push(stamp(join(root,file.path),file.size))
  return marks
}

/** 在已核过目录的安装根逐件读取内容，复用验包器的单链接与稳定句柄检查，按实读字节累计总量。 */
function verifyBytes(root,files) {
  let bytes=0
  for(const file of files) {
    const actual=fileDigest(join(root,file.path))
    if(actual.size!==file.size||actual.sha256!==file.sha256)throw Error()
    // 总量只计入与静态原件一致的文件，不读取清单中预填的总数。
    bytes+=actual.size
  }
  return bytes
}

/** 核对宿主给定的安装根 root 与已验清单 manifest。默认实窗，验收须显式指定。只返回实际件数和字节数。 */
export function verifyInstalledFiles(root,manifest,trial=true) {
  try {
    // 末级同名不足以证明位置。宿主已按系统位置组合绝对路径，检查前禁止隐式折叠上级或改从共享路径读取。
    if(trial===false||!isAbsolute(root)||normalize(root)!==root||basename(root)!==msiFolder(trial)||
      process.platform==='win32'&&!/^[a-z]:\\[^:*?"<>|]+$/i.test(root))throw Error()
    const files=checkedFiles(manifest,trial),tree=directories(root,files)
    // 单件核验后仍可能在读后续文件时换掉前件。前后比对整批身份和精确目录，仅说明本次检查时的状态。
    const before=snapshot(root,tree,files)
    // 目录已由 msiFolder 严格核定。只有旧实窗版不含验收身份，所有并排产品都须逐项验明入口。
    if(trial!==true)verifyAcceptanceApp(root,manifest,trial)
    const bytes=verifyBytes(root,files)
    if(!isDeepStrictEqual(before,snapshot(root,tree,files)))throw Error()
    return {files:files.length,bytes}
  } catch {
    // 系统异常会带安装路径，即使核对失败也只交付固定原因。
    throw Error('安装文件核验失败')
  }
}

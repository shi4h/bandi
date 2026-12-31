import {lstatSync,realpathSync} from 'node:fs'
import {win32} from 'node:path'

const {dirname,join}=win32

/** 判断 path 是否为本机盘符绝对路径。对未经核实的 PATH 项只作字符串判断，不访问共享、设备和相对入口。 */
export function local(path?:string):path is string {
  if(!path||!/^[a-z]:\\[^:*?"<>|\x00-\x1f]+$/i.test(path))return false
  return path.slice(3).split('\\').every(part=>part&&!/[. ]$/.test(part)&&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
}

/** 核对 path 的物理目录链，任何父级跳转均不进入。返回原路径，保留系统大小写供宿主定位系统工具。 */
export function directory(path?:string):string {
  if(!local(path))throw Error('CLIENT')
  // 逐级检查后才取真实路径，避免未授权连接点把固定相对入口转到别的卷、网络或当前项目。
  let dir=path.slice(0,3)
  for(const part of path.slice(3).split('\\')) {
    dir=join(dir,part)
    const info=lstatSync(dir)
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('CLIENT')
  }
  if(realpathSync.native(path).toLowerCase()!==path.toLowerCase())throw Error('CLIENT')
  return path
}

/** 对 file 取物理路径、卷、文件号和变更信息。JS 与其 Node 宿主分别核验，拒绝链接、别名和不可辨认的文件。 */
export function identity(file:string) {
  directory(dirname(file))
  const info=lstatSync(file,{bigint:true})
  if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1n||!info.ino||!info.size||
    realpathSync.native(file).toLowerCase()!==file.toLowerCase())throw Error('CLIENT')
  return [file,info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')
}

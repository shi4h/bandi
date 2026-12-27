import {statSync} from 'node:fs'
import {join,delimiter} from 'node:path'

/** 仅对本地 PATH 中明确的可执行文件取元数据，避免枚举历史、执行客户端或探测网络目录。 */
export function checkTools(path=process.env.PATH??'') {
  const directories=path.split(delimiter).filter(dir=>/^[a-z]:[\\/]/i.test(dir))
  /** 文件存在只表明有工具入口，不构成登录、权限或模型准入证明。 */
  function status(name:string) {
    const found=directories.some(dir=>['.exe','.cmd','.bat'].some(ext=>{
      try {return statSync(join(dir,name+ext),{throwIfNoEntry:false})?.isFile()}
      catch {return false}
    }))
    return found?'受限':'未检测到'
  }
  return {Codex:status('codex'),Antigravity:status('agy'),checked:Date.now()}
}

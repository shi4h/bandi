import {statSync} from 'node:fs'
import {join,delimiter} from 'node:path'

/** 只在给定的本机 PATH 中查两款入口的文件元数据。返回检测时刻与入口状态，不读取配置或启动客户端核实身份。 */
export function checkTools(path=process.env.PATH??'') {
  const directories=path.split(delimiter).filter(dir=>/^[a-z]:[\\/]/i.test(dir))
  /** 按内部固定名找入口。即使有同名脚本也只能标记受限，不能据此推断版本、登录或模型准入。 */
  function status(name:'codex'|'agy'):'受限'|'未检测到' {
    const found=directories.some(dir=>['.exe','.cmd','.bat'].some(ext=>{
      try {return statSync(join(dir,name+ext),{throwIfNoEntry:false})?.isFile()}
      catch {return false}
    }))
    return found?'受限':'未检测到'
  }
  return {Codex:status('codex'),Antigravity:status('agy'),checked:Date.now()}
}

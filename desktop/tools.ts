import {accessSync,constants,readdirSync,statSync} from 'node:fs'
import {join,delimiter,isAbsolute} from 'node:path'

/** 按 home（string，用户主目录）返回 Finder 和开发版共用的 CLI 安装目录（string[]）。仅访问已知位置。 */
export function macBins(home:string) {
  const versions=join(home,'.nvm/versions/node')
  const bins=[join(home,'.local/bin'),'/opt/homebrew/bin','/usr/local/bin','/opt/miniconda3/bin',join(home,'miniconda3/bin')]
  try {
    const installed=readdirSync(versions).filter(v=>/^v\d+\.\d+\.\d+$/.test(v))
    installed.sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))
    bins.unshift(...installed.map(v=>join(versions,v,'bin')))
  } catch { /* 未使用 nvm 时继续检查标准安装位置。 */ }
  return bins
}

/** 在 path（string，默认进程 PATH）的绝对目录中检查两款工具，返回入口状态与检测时间。仅查元数据，不执行客户端。 */
export function checkTools(path=process.env.PATH??'') {
  const mac=process.platform==='darwin'
  const directories=path.split(delimiter).filter(dir=>mac?isAbsolute(dir):/^[a-z]:[\\/]/i.test(dir))
  const extensions=mac?['']:['.exe','.cmd','.bat']
  /** 检查固定入口 name（'codex' 或 'agy'），返回“受限”或“未检测到”。入口存在不能证明模型准入。 */
  function status(name:'codex'|'agy'):'受限'|'未检测到' {
    const found=directories.some(dir=>extensions.some(ext=>{
      const file=join(dir,name+ext)
      try {
        if (!statSync(file,{throwIfNoEntry:false})?.isFile()) return false
        // macOS 常由包管理器提供符号链接，按当前用户对实际文件的执行权限判定。
        if (mac) accessSync(file,constants.X_OK)
        return true
      } catch {return false}
    }))
    return found?'受限':'未检测到'
  }
  return {Codex:status('codex'),Antigravity:status('agy'),checked:Date.now()}
}

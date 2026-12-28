import {lstatSync,realpathSync} from 'node:fs'
import {delimiter,join,relative} from 'node:path'

/** 仅从已安装的本机 Git 标准程序目录确认绝对路径。跳过当前目录、网络位置和脚本包装器，缺失时仍保留文件与手动终端。 */
export function localGitTool() {
  if (process.platform!=='win32') return ''
  for (const entry of (process.env.PATH??'').split(delimiter)) {
    if (!/^[a-z]:\\[^:]*\\Git\\(?:cmd|bin)\\?$/i.test(entry)) continue
    const path=join(entry,'git.exe')
    try {
      if (lstatSync(path).isFile()&&relative(path,realpathSync.native(path))==='') return path
    } catch {
      // 搜索路径中的已失效安装目录不能阻止后续有效的本机工具，也不向应用泄漏环境详情。
      continue
    }
  }
  return ''
}

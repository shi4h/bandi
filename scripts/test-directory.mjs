import {lstatSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// Mac 的 /var 别名和 /private 祖先分别会被原件核验和项目选择器拒绝。
// 只为测试子进程换用仓内独立目录。W20 还需在各平台隔离本轮编译产物。
export function createTestDirectory(prefix,{alwaysIsolate=false}={}) {
  if(process.platform!=='darwin'&&!alwaysIsolate)return
  const parent=realpathSync.native(tmpdir())
  const useWorkspace=process.platform==='darwin'&&parent.startsWith('/private/')
  if(!useWorkspace&&!alwaysIsolate)return
  const root=mkdtempSync(join(useWorkspace?realpathSync.native(process.cwd()):parent,prefix))
  const created=lstatSync(root,{bigint:true})
  if(!created.isDirectory()||realpathSync.native(root)!==root)throw Error('测试创建位置变化')

  function cleanup(){
    const current=lstatSync(root,{bigint:true})
    if(!current.isDirectory()||current.dev!==created.dev||current.ino!==created.ino||
      current.birthtimeNs!==created.birthtimeNs||realpathSync.native(root)!==root)
      throw Error('临时目录已变化，请核实后清理')
    rmSync(root,{recursive:true})
  }
  return {root,env:{TEMP:root,TMP:root,TMPDIR:root},cleanup}
}

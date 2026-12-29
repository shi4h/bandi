import {lstatSync,realpathSync} from 'node:fs'
import {basename,dirname,isAbsolute,join} from 'node:path'

/** 仅核无调试启动器的根目录。对照当前批次环境与固定发布父目录，在打开任何工作区登记前拒绝跨候选误用。 */
export function checkDeskRoot({root,env,release}){
  // 升级后若只替换可执行文件，旧控制器残留的 TEMP 可能继续指向旧登记。先核对整组环境，不扫描相邻目录。
  const workspace='BandiW20Workspace8',base=env.LOCALAPPDATA
  if(!isAbsolute(root)||basename(root)!==workspace||!base||!isAbsolute(base)||
     !['TEMP','TMP','USERPROFILE','HOME','APPDATA'].every(name=>env[name]===root))throw Error('DESK_ROOT')
  const parent=dirname(root)
  // 正式入口和无调试复跑分别使用本机独立根、发布目录下本批独占根。其他同名目录和跨级路径都不可用。
  const smoke=dirname(parent)===release&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))
  if((!smoke&&parent!==base)||join(parent,workspace)!==root)throw Error('DESK_ROOT')
  if(!lstatSync(root).isDirectory()||realpathSync.native(root)!==root)throw Error('DESK_ROOT')
}

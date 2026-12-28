import {app} from 'electron'
import {lstatSync,realpathSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join,relative} from 'node:path'

/** 仅在本机预检包的独立环境中加载业务入口。目录和用户配置都须匹配，防止手动双击误读默认库。 */
function startIsolated() {
  const bin=dirname(process.execPath),root=dirname(bin),profile=join(root,'profile')
  const keys=['USERPROFILE','APPDATA','LOCALAPPDATA','HOME','TEMP','TMP','PATH']
  if(!app.isPackaged||keys.some(key=>process.env[key]!==root))return false
  // 包体、缓存与当前数据不能通过目录链接指向另一个应用。验证先于服务启动和数据库构造。
  if([root,bin,profile,app.getAppPath()].some(dir=>!lstatSync(dir).isDirectory()||relative(dir,realpathSync.native(dir))))return false
  if(app.getAppPath()!==join(bin,'resources','app')||app.getPath('userData')!==profile)return false
  // 会话存储也锁定到本轮目录；不得依赖不同版本对 userData 的默认联动。
  app.setPath('sessionData',profile)
  if(app.getPath('sessionData')!==profile)return false
  createRequire(import.meta.url)('./main.cjs')
  return true
}

if(!startIsolated())app.exit(1)

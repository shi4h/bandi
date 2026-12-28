import {app} from 'electron'
import {lstatSync,mkdirSync,mkdtempSync,realpathSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {basename,dirname,join,relative} from 'node:path'

/** 仅接受当前测试副本的打包入口。目录有重定向或被拿作开发启动时，不进入可能改写未完回合的服务。 */
function checkPackage() {
  const bin=dirname(process.execPath),appDir=app.getAppPath()
  if(!app.isPackaged||basename(process.execPath)!=='Bandi.exe'||appDir!==join(bin,'resources','app'))return false
  // 不以可改写的命令行路径查找程序和数据。运行文件来自本包的固定资源子目录。
  return [bin,appDir].every(dir=>lstatSync(dir).isDirectory()&&!relative(dir,realpathSync.native(dir)))
}

/** 每次启动分配新的本机临时环境，先固定资料、会话及日志位置再加载普通预览。失败时禁止退回默认库。 */
function isolate() {
  if(!checkPackage())return false
  const parent=tmpdir()
  if(!/^[a-z]:[\\/]/i.test(parent)||relative(parent,realpathSync.native(parent)))return false
  const root=mkdtempSync(join(parent,'bandi-w19-'))
  // 测试包不恢复旧草稿，即使外部给出 user-data-dir 也只用刚创建的空目录。
  const profile=join(root,'profile')
  mkdirSync(profile)
  if(relative(profile,realpathSync.native(profile)))return false
  app.setPath('appData',root)
  for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,profile)
  app.setAppLogsPath(profile)
  // 只处理当前预览进程的环境变量名，不读取原值。子服务不能继承工作站路径、认证或客户端配置。
  for(const key of Object.keys(process.env))if(!['SYSTEMROOT','WINDIR'].includes(key.toUpperCase()))delete process.env[key]
  for(const key of ['USERPROFILE','APPDATA','LOCALAPPDATA','HOME','TEMP','TMP','PATH'])process.env[key]=root
  process.chdir(root)
  return app.getPath('userData')===profile&&app.getPath('sessionData')===profile
}

// 先完成隔离再加载主进程。任意启动异常均不得改用本机原应用的数据或调用健康检查中的真实引擎。
let isolated=false
try {isolated=isolate()} catch {isolated=false}
if(isolated)createRequire(import.meta.url)('./main.cjs')
else app.exit(1)

import {app} from 'electron'
import {lstatSync,realpathSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join,relative} from 'node:path'
import {installedProfile,nativeEnvironment} from './live-runtime.mjs'

/** Windows 当前用户直接启动本机工作台。只允许本产品目录和已核实的数据区，不接受演练票据或代理配置。
 * 初始化返回成功后才载入会打开数据库的主进程，边界错误只用退出码报告。 */
function activate() {
  if(process.platform!=='win32'||!app.isPackaged||app.getName()!=='Bandi Workspace'||app.getVersion()!=='0.2.1')return false
  const root=join(process.env.LOCALAPPDATA,'BandiWorkspace'),folder=join(root,'resources','app')
  if(relative(process.execPath,join(root,'Bandi.exe'))||relative(folder,app.getAppPath()))return false
  for(const name of [root,folder,process.execPath])if(relative(name,realpathSync.native(name))||lstatSync(name).isSymbolicLink())return false
  // 初次正常启动使用专有目录。脚本只能从独占的已标记新库进入相同产品，传错目录无权回退。
  const key='user-data-dir'
  const requested=app.commandLine.hasSwitch(key)?app.commandLine.getSwitchValue(key):undefined
  const profile=installedProfile(requested,true)
  for(const name of ['userData','sessionData','crashDumps'])app.setPath(name,profile)
  app.setAppLogsPath(profile)
  // 沿用开发版客户端探测环境。客户端自己决定登录，班底不向服务传旧中转、终端命令或模型覆盖参数。
  const env=nativeEnvironment(tmpdir())
  for(const name of Object.keys(process.env))if(!['SYSTEMROOT','WINDIR'].includes(name.toUpperCase()))delete process.env[name]
  Object.assign(process.env,env)
  process.chdir(root)
  return app.getPath('userData')===profile&&app.getPath('sessionData')===profile
}

let ready=false
try {ready=activate()} catch { /* 安装和数据区的原始错误可能带私人路径。 */ }
if(ready)createRequire(import.meta.url)('./main.cjs')
else app.exit(1)

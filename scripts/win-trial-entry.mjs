import {app,dialog} from 'electron'
import {lstatSync,realpathSync} from 'node:fs'
import {createRequire} from 'node:module'
import {basename,dirname,join,relative} from 'node:path'
import {consumeAcceptance,consumeTrial,restrictTrialDialogs} from './win-trial-scope.mjs'

// 只由同版验收包编译时提供。旧实窗入口不会根据启动参数打开项目和问答权限。
const accept=typeof __WIN_ACCEPTANCE__==='boolean'&&__WIN_ACCEPTANCE__

/** 只在独立实窗包中消费当次启动许可。直接双击、外来目录、普通库或失效重开均必须在创建服务前退出。 */
function activate() {
  const bin=dirname(process.execPath),folder=app.getAppPath()
  if(!app.isPackaged||basename(process.execPath)!=='Bandi.exe'||folder!==join(bin,'resources','app'))return false
  // 防止开发脚本和重定向位置借用测试权限。没有本轮启动号时连外部指定的用户目录都不检查。
  if(!process.env.BANDI_W19_TRIAL)return false
  if([bin,folder].some(dir=>!lstatSync(dir).isDirectory()||relative(dir,realpathSync.native(dir))))return false
  const w20=typeof __W20_CANDIDATE__==='boolean'&&__W20_CANDIDATE__
  const profilePath=app.getPath('userData')
  const scope=accept?consumeAcceptance(process.env,profilePath,w20):consumeTrial(process.env,profilePath)
  // 只携带与票据共同核实的定位信息。认证、模型和外部地址不会传入应用。
  const host=accept?{BANDI_PROJECT_CHANNEL:process.env.BANDI_PROJECT_CHANNEL,
    BANDI_WORKBENCH_GIT:process.env.BANDI_WORKBENCH_GIT||'',BANDI_CODEX_RUNTIME:process.env.BANDI_CODEX_RUNTIME,
    BANDI_CODEX_MEASURE:'1'}:{}
  // 主窗可能在控制器接管前就已可用，先禁止真实资料选框，再交给会创建窗口的主程序。
  restrictTrialDialogs(dialog,scope)
  const {root,profile,sample}=scope
  // 仅保留系统根和夹具的受控位置。单次启动号和所有外部设置都不能进入窗口、终端与本地服务。
  for(const key of Object.keys(process.env))if(!['SYSTEMROOT','WINDIR'].includes(key.toUpperCase()))delete process.env[key]
  for(const key of ['USERPROFILE','APPDATA','LOCALAPPDATA','HOME','TEMP','TMP','PATH'])process.env[key]=root
  Object.assign(process.env,host)
  process.env.BANDI_W19_PROFILE=profile
  process.env.BANDI_W19_SAMPLE=sample
  // 路径来自父进程刚创建的演练目录。主进程、会话和崩溃记录均不得退回日常用户配置。
  app.setPath('appData',root)
  for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,profile)
  app.setAppLogsPath(profile)
  process.chdir(root)
  return app.getPath('userData')===profile&&app.getPath('sessionData')===profile
}

// 拒绝信息不打印触发错误的路径或原始环境。只有消费成功后才能加载会初始化工作记录的入口。
let ready=false
try {ready=activate()} catch {ready=false}
if(ready)createRequire(import.meta.url)('./main.cjs')
else app.exit(1)

import {createRequire} from 'node:module'
import {execFileSync} from 'node:child_process'
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {basename,dirname,isAbsolute,join,relative,resolve} from 'node:path'

const mac=process.platform==='darwin'

/** 只给 Intel Mac 开放显式开发工作台。实测控制器、缺省问答入口仍用原平台范围。 */
export function liveMode(args,platform=process.platform,arch=process.arch) {
  const [mode]=args,apple=platform==='darwin'
  const workbench=mode===undefined||mode==='--workbench'||apple&&mode==='--verify-workbench'
  const verify=['--verify','--stop','--long'].includes(mode)||apple&&mode==='--verify-workbench'
  const supported=platform==='win32'||apple&&(arch==='arm64'||arch==='x64'&&mode==='--workbench')
  if(!supported||args.length>1||!workbench&&!verify)throw Error('UNSUPPORTED')
  return {mode,workbench,verify}
}

// 沿用 W20 的本地寻址。缺件时不能加载会自动下载的 electron 入口，也不使用外部覆盖目录。
export function macElectron(root) {
  try {
    const require=createRequire(import.meta.url)
    const installed=dirname(require.resolve('electron'))
    const marker=join(installed,'path.txt')
    if(!existsSync(marker))throw Error('ELECTRON_MISSING')
    const binary=readFileSync(marker,'utf8').trim()
    if(binary!=='Electron.app/Contents/MacOS/Electron')throw Error()
    const file=join(installed,'dist',binary)
    if(!existsSync(file))throw Error('ELECTRON_MISSING')
    const options={cwd:root,env:nativeEnvironment(root),encoding:'utf8',timeout:5000,killSignal:'SIGKILL',
      maxBuffer:4096,stdio:['ignore','pipe','ignore']}
    if(process.arch==='x64'&&execFileSync('/usr/sbin/sysctl',['-in','sysctl.proc_translated'],options).trim()==='1')
      throw Error('TRANSLATED')
    const actual=execFileSync(file,['-p',"[process.platform,process.arch,process.versions.electron].join(' ')"],
      {...options,env:{...options.env,ELECTRON_RUN_AS_NODE:'1'}})
    if(actual.trim()!=='darwin '+process.arch+' '+require('../package.json').devDependencies.electron)throw Error()
    return file
  } catch(error) {
    if(error.message==='TRANSLATED'||error.message==='ELECTRON_MISSING')throw error
    throw Error('ELECTRON')
  }
}

/** 在 repo（string）用 env（进程环境对象）定位问答程序，node（string）为 Node 目录。返回位置 JSON 字符串，依赖缺失返回空串。 */
export function runtime(repo=resolve('.'),env=process.env,node=dirname(process.execPath)) {
  const locate=String.raw`
import json,sys
from pathlib import Path
from scripts.codex_selected import question_binary, question_entry
print(json.dumps(dict(home=str(Path.home()),python=sys.executable,cli=str(question_entry().parent),
                      binary=str(question_binary()))))
`
  // Mac 系统 python3 可能早于 3.11，按 PATH 查找已安装且具备 tomllib 的解释器。
  const candidates=mac?['python3','python3.14','python3.13','python3.12','python3.11']:['python.exe']
  for (const python of candidates) {
    try {
      const body=execFileSync(python,['-B','-X','utf8','-c',locate],{cwd:repo,env,encoding:'utf8',
        stdio:['ignore','pipe','ignore'],timeout:10000,windowsHide:true})
      return JSON.stringify({...JSON.parse(body),node,repo})
    } catch { /* 只在本机寻找可用解释器，全部缺失时仍可查看草稿。 */ }
  }
  return ''
}

/** 仅用系统已知安装目录和本次临时目录 root 构造启动环境。客户端自己处理登录，不传代理、密钥和中转运行时。 */
export function nativeEnvironment(root,source=process.env) {
  const env={TEMP:root,TMP:root,TMPDIR:root}
  // Mac 仍从工作台身份核准主目录。Windows 检测器只查固定的 npm、NVM 与本机安装根，不按文件名启动脚本。
  if(mac)return {...env,PATH:root,HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root}
  for(const name of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','PATH','NVM_HOME','NVM_SYMLINK','ProgramFiles']) {
    if(source[name])env[name]=source[name]
  }
  return env
}

/** 体验只用本次启动器新建的 root。先选择数据区再启动服务，避免加载旧计划和引擎偏好。 */
export function developmentWorkspace(root,mode) {
  if(!mac||process.env.BANDI_DISABLE_CLI!=='1')return {profile:userProfile(true),offline:false}
  if(mode!=='--workbench')throw Error('EXPLICIT_WORKBENCH')
  // 与 Mac 工作台相同的三层结构，项目路径中的 ~ 也只指向临时主目录。
  const base=join(root,'Library','Application Support')
  mkdirSync(base,{recursive:true,mode:0o700})
  const profile=checkedProfile({profile:join(base,'Bandi-Offline'),scope:'bandi-offline-1',workbench:true,create:true})
  return {profile,offline:true}
}

/** 按 workbench（boolean）返回工作台或个人专用目录（string）。首次创建标志，重开检查数据库和辅助文件，异常时拒绝启动。 */
export function userProfile(workbench) {
  const base=mac?join(homedir(),'Library','Application Support'):process.env.LOCALAPPDATA
  if (mac&&relative(base,realpathSync.native(base))) throw Error('PROFILE')
  // Windows 原生工作台首次启用单独目录。绝不打开原实装验收、过往中转或用户其他应用的库。
  const native=workbench&&process.platform==='win32'
  const profile=join(base,native?'Bandi-Workspace-Dev-v1':workbench?'Bandi-Workbench-Fiction-v1':'Bandi-Codex-Fiction-v1')
  const scope=native?'bandi-workspace-dev-1':workbench?'bandi-workbench-fiction-1':'bandi-codex-fiction-1'
  return checkedProfile({profile,scope,workbench,create:true})
}

/** 为独立安装版确定唯一数据区。requested 仅接受固定安装工作区或本轮独占临时库，服务重验时一律禁止新建。
 * 检查临时区时不得先打开个人库，也不能在参数失效后改用其他默认库。 */
export function installedProfile(requested,create=false) {
  const base=process.env.LOCALAPPDATA
  if(process.platform!=='win32'||!base||!isAbsolute(base)||!lstatSync(base).isDirectory()||
    relative(base,realpathSync.native(base)))throw Error('PROFILE')
  const fixed=join(base,'Bandi-Workspace-Desktop-v1')
  if(requested===fixed||create&&requested===undefined)
    return checkedProfile({profile:fixed,scope:'bandi-workspace-desktop-1',workbench:true,create})
  // 同一个安装件接受 Electron 的隔离资料目录，核实本批目录名、物理根和标记。不能把任意历史库作为临时资料。
  const root=tmpdir(),profile=join(root,'profile')
  if(!/^native-check-[a-zA-Z0-9]{6}$/.test(basename(root))||requested!==profile||
    !lstatSync(root).isDirectory()||relative(root,realpathSync.native(root)))throw Error('PROFILE')
  return checkedProfile({profile,scope:'bandi-workspace-isolated-1',workbench:true,create:false})
}

/** 仅在已核定的 profile 上绑定本产品 scope。create 表示首次正常启动，隔离测试须预建标记，不接受其他工作区。 */
function checkedProfile({profile,scope,workbench,create}) {
  // 新旧版标记、库名和物理目录各自独立，不能通过替换主库或 SQLite 辅助文件读入旧资料。
  const db=scope.startsWith('bandi-workspace-')?'bandi-workspace.sqlite':workbench?'bandi-p2.sqlite':'bandi-p1.sqlite'
  const marker=join(profile,'fiction.scope')
  if (create&&!existsSync(profile)) {
    mkdirSync(profile,{mode:0o700})
    writeFileSync(marker,scope,{flag:'wx'})
  }
  // 仅验目录标记会漏掉被单独替换成链接的库。服务启动可能收紧未结束尝试，必须在打开 SQLite 前拒绝。
  if (!lstatSync(profile).isDirectory()||relative(profile,realpathSync.native(profile))) throw Error('PROFILE')
  // 本机项目和分工偏好与主库拥有同一信任边界，拒绝把旁库、设置或 SQLite 辅助文件重定向到其他资料。
  const databases=workbench?[db,'local-projects-v1.sqlite']:[db]
  const files=databases.flatMap(name=>['','-wal','-shm','-journal'].map(suffix=>join(profile,name+suffix)))
  if(workbench)files.push(join(profile,'personal-engine.json'))
  for (const file of [marker,...files]) {
    const info=lstatSync(file,{throwIfNoEntry:false})
    if (info&&(!info.isFile()||info.nlink!==1||relative(file,realpathSync.native(file)))) throw Error('PROFILE')
  }
  // 无标记的同名目录不自动补标记或回退到已有业务库。
  if (readFileSync(marker,'utf8')!==scope) throw Error('PROFILE')
  return profile
}

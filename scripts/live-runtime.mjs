import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join,relative,resolve} from 'node:path'

const mac=process.platform==='darwin'

/** 只为显式开发入口选择 Windows 原生工作台。平台与架构由启动器读取，页面参数不能覆盖。 */
export function windowsWorkbench(args,platform,arch) {
  if(!args.includes('--native'))return false
  if(platform!=='win32'||arch!=='x64'||args.length!==2||args[0]!=='--workbench'||args[1]!=='--native')
    throw Error('UNSUPPORTED')
  return true
}

/** Windows 原生工作台只传入系统、登录与安装根。版本探测另建空白登录区。 */
export function windowsEnvironment(root,source) {
  const env={TEMP:root,TMP:root,TMPDIR:root}
  for(const key of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','PATH','NVM_HOME','NVM_SYMLINK','ProgramFiles']) {
    if(source[key])env[key]=source[key]
  }
  for(const path of [root,env.LOCALAPPDATA]) {
    if(!path||!/^[a-z]:\\[^:*?"<>|\x00-\x1f]+$/i.test(path)||path.slice(3).split('\\').some(part=>!part||/[. ]$/.test(part)))
      throw Error('PROFILE')
  }
  return env
}

/** 核对本地 x64 程序实际报告的平台、架构和项目声明版本。 */
export function checkElectron(output,platform) {
  const version=createRequire(import.meta.url)('../package.json').devDependencies.electron
  if(output.trim()!==platform+' x64 '+version)throw Error('ELECTRON')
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

/** Windows 在建库或创建临时目录前核实本地父目录，拒绝目录联接。 */
export function checkWindowsDirectory(base) {
  let current=base.slice(0,3)
  for(const part of base.slice(3).split('\\')) {
    current=join(current,part)
    if(!lstatSync(current).isDirectory())throw Error('PROFILE')
  }
  if(relative(base,realpathSync.native(base)))throw Error('PROFILE')
}

const workbenchFiles=['OnCue-Workbench-v1','oncue-workbench-1',['bandi-p2.sqlite','local-projects-v1.sqlite'],['personal-engine.json']]

/** 显式 x64 开发工作台使用同一标记。 */
export function nativeProfile() {
  if(process.platform==='win32')checkWindowsDirectory(process.env.LOCALAPPDATA)
  return checkedProfile(...workbenchFiles)
}

/** 退出后只回查本批临时根，缺失时禁止建库或回退到日常目录。 */
export function checkTrialProfile(trialRoot) {
  if(!trialRoot)throw Error('PROFILE')
  return checkedProfile(...workbenchFiles,trialRoot)
}

export function userProfile(workbench) {
  return workbench?checkedProfile('Bandi-Workbench-Fiction-v1','bandi-workbench-fiction-1',['bandi-p2.sqlite']):
    checkedProfile('Bandi-Codex-Fiction-v1','bandi-codex-fiction-1',['bandi-p1.sqlite'])
}

/** 首次创建标志，重开检查数据库和辅助文件，异常时拒绝启动。 */
function checkedProfile(name,scope,databases,settings=[],trialRoot) {
  const base=trialRoot??(mac?join(homedir(),'Library','Application Support'):process.env.LOCALAPPDATA)
  if (mac&&relative(base,realpathSync.native(base))) throw Error('PROFILE')
  const profile=join(base,name)
  const marker=join(profile,'fiction.scope')
  if (trialRoot===undefined&&!lstatSync(profile,{throwIfNoEntry:false})) {
    mkdirSync(profile,{mode:0o700})
    writeFileSync(marker,scope,{flag:'wx'})
  }
  // 仅验目录标记会漏掉被单独替换成链接的库。服务启动可能收紧未结束尝试，必须在打开 SQLite 前拒绝。
  if (!lstatSync(profile).isDirectory()||relative(profile,realpathSync.native(profile))) throw Error('PROFILE')
  const files=databases.flatMap(db=>['','-wal','-shm','-journal'].map(suffix=>db+suffix))
  for (const name of ['fiction.scope',...files,...settings]) {
    const file=join(profile,name)
    const info=lstatSync(file,{throwIfNoEntry:false})
    if (info&&(!info.isFile()||info.nlink!==1||relative(file,realpathSync.native(file)))) throw Error('PROFILE')
  }
  // 无标记的同名目录不自动补标记或回退到已有业务库。
  if (readFileSync(marker,'utf8')!==scope) throw Error('PROFILE')
  return profile
}

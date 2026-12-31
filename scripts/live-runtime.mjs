import {execFileSync} from 'node:child_process'
import {lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join,relative,resolve} from 'node:path'

const mac=process.platform==='darwin'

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

/** 仅显式 Intel 开发工作台使用。与旧库同层，供本机客户端从目录层级核实用户主目录。 */
export function intelProfile() {
  return checkedProfile('OnCue-Workbench-v1','oncue-workbench-1',['bandi-p2.sqlite','local-projects-v1.sqlite'],['personal-engine.json'])
}

export function userProfile(workbench) {
  return workbench?checkedProfile('Bandi-Workbench-Fiction-v1','bandi-workbench-fiction-1',['bandi-p2.sqlite']):
    checkedProfile('Bandi-Codex-Fiction-v1','bandi-codex-fiction-1',['bandi-p1.sqlite'])
}

/** 首次创建标志，重开检查数据库和辅助文件，异常时拒绝启动。 */
function checkedProfile(name,scope,databases,settings=[]) {
  const base=mac?join(homedir(),'Library','Application Support'):process.env.LOCALAPPDATA
  if (mac&&relative(base,realpathSync.native(base))) throw Error('PROFILE')
  const profile=join(base,name)
  const marker=join(profile,'fiction.scope')
  if (!lstatSync(profile,{throwIfNoEntry:false})) {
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

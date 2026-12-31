import {lstatSync} from 'node:fs'
import {join,win32} from 'node:path'
import {linked,metadata} from './checkoutGitScope'
import {directory as projectDirectory} from './projectIndex'
import {directory,identity,local} from './windowsPaths'
import {windowsWorkbench} from './workbenchPlatform'

type GitProgram={file:string;verify:()=>void;env:NodeJS.ProcessEnv;empty:string}
let installed:GitProgram|undefined

/** Windows 查询只接受普通仓库配置。过滤器、外部差异、包含文件、续行和未知语法均在启动 Git 前拒绝。 */
function checkConfig(file:string) {
  const keys:Record<string,string[]>={
    core:['repositoryformatversion','filemode','bare','logallrefupdates','symlinks','ignorecase','autocrlf','longpaths','precomposeunicode'],
    remote:['url','fetch','pushurl','push'],branch:['remote','merge','rebase','pushremote','vscode-merge-base'],
    user:['name','email','signingkey']
  }
  const text=new TextDecoder('utf-8',{fatal:true}).decode(metadata(file,262144,true))
  let section=''
  for(const line of text.split(/\r?\n/)) {
    if(/[\\\r\u0000]/.test(line))throw Error('SCOPE_DENIED')
    if(/^[ \t]*(?:[#;]|$)/.test(line))continue
    const header=/^[ \t]*\[(core|user|(?:remote|branch)[ \t]+"[^"]+")\][ \t]*$/i.exec(line)
    if(header) {
      section=header[1].toLowerCase().split(/[ \t]/)[0]
      continue
    }
    const key=/^[ \t]*([a-z][a-z0-9-]*)[ \t]*=/i.exec(line)?.[1].toLowerCase()
    if(!key||!keys[section]?.includes(key))throw Error('SCOPE_DENIED')
  }
}

/** 显式绑定检出，避免 Git 向祖先查找仓库。工作树只接受宿主已登记主仓的双向指针。 */
export function queryOptions(cwd:string,args:string[],main?:string) {
  const marker=join(cwd,'.git')
  const {common,admin}=main?linked({root:cwd,allowedRoots:[main]},marker):{common:projectDirectory(marker).path,admin:marker}
  if(lstatSync(join(common,'commondir'),{throwIfNoEntry:false})||lstatSync(join(admin,'config.worktree'),{throwIfNoEntry:false}))
    throw Error('SCOPE_DENIED')
  checkConfig(join(common,'config'))
  const options=['--no-pager','--git-dir='+admin,'-c','submodule.recurse=false','-c','gc.auto=0']
  // 隔离副本可显式指定原工作区。只识别宿主在子命令前使用的选项。
  let index=0
  while(args[index]==='-c')index+=2
  if(args[index].startsWith('--work-tree='))index++
  else options.push('--work-tree='+cwd)
  const command=args[index]
  if(command==='status'||command==='diff') {
    const flags=command==='diff'?['--no-ext-diff','--no-textconv']:[]
    const extra=['--ignore-submodules=all',...flags].filter(flag=>!args.includes(flag))
    return [...options,...args.slice(0,index+1),...extra,...args.slice(index+1)]
  }
  return [...options,...args]
}

/** 沿用 file-tools 的 Git/cmd 与 Git/bin，限定为本机标准安装根。首次使用后固定同一文件身份。 */
function windowsGit():GitProgram {
  const {ProgramFiles,LOCALAPPDATA,SystemRoot,PATH}=process.env
  const roots=[ProgramFiles,LOCALAPPDATA&&win32.join(LOCALAPPDATA,'Programs')].filter(local)
  const bins=roots.flatMap(root=>['cmd','bin'].map(bin=>win32.join(root,'Git',bin).toLowerCase()))
  const system=directory(SystemRoot)
  for(const entry of (PATH??'').split(';')) {
    const bin=win32.normalize(entry).replace(/\\$/,'')
    if(!local(entry.replace(/\\$/,''))||!bins.includes(bin.toLowerCase()))continue
    const file=win32.join(bin,'git.exe')
    try {
      const original=identity(file)
      const verify=()=>{if(identity(file)!==original)throw Error('Git 安装已变化，请重启工作台。')}
      const env={SystemRoot:system,WINDIR:system,PATH:[bin,win32.join(system,'System32')].join(';')}
      return {file,verify,env,empty:'NUL'}
    } catch { /* 只尝试其他已知安装点。 */ }
  }
  throw Error('请核对 Git for Windows 安装和 PATH。')
}

/** 普通查询和快捷交付使用同一 Git。仅显式交付允许使用已核实的本人登录目录。 */
export function workbenchGit(delivery=false,home?:string):GitProgram {
  if(!windowsWorkbench) {
    const env=delivery?{HOME:home??process.env.HOME,PATH:'/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
      TMPDIR:process.env.TMPDIR}:{PATH:'/usr/bin:/bin'}
    return {file:'/usr/bin/git',verify:()=>{},env,empty:'/dev/null'}
  }
  installed??=windowsGit()
  installed.verify()
  if(!delivery)return installed
  const user=directory(home)
  return {...installed,env:{...installed.env,HOME:user,USERPROFILE:user,APPDATA:directory(process.env.APPDATA),
    LOCALAPPDATA:directory(process.env.LOCALAPPDATA),TEMP:process.env.TEMP,TMP:process.env.TMP}}
}

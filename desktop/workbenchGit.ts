import {win32} from 'node:path'
import {directory,identity,local} from './windowsPaths'
import {windowsWorkbench} from './workbenchPlatform'

type GitProgram={file:string;verify:()=>void;env:NodeJS.ProcessEnv;empty:string}
let installed:GitProgram|undefined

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

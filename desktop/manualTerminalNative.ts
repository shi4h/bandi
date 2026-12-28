import {lstatSync,mkdtempSync,realpathSync} from 'node:fs'
import {createRequire} from 'node:module'
import {release} from 'node:os'
import {isAbsolute,join,relative} from 'node:path'
import type {IPty} from 'node-pty'
import type {TerminalView} from '../shared/manualTerminal'

// 启动与输入分开。调用方只传已复验的检出目录、试验包的个人目录与窗口行列，不接收可执行文件或参数。
type Start=Pick<TerminalView,'initialPath'|'cols'|'rows'>

/** 固定 Windows 系统目录的 cmd，拒绝从当前项目、PATH 或用户 ComSpec 推断程序。只支持本机 ConPTY。 */
function systemShell(){
  const root=process.env.SystemRoot
  if(process.platform!=='win32'||!(Number(release().split('.')[2])>=18309)||!root||!/^[A-Z]:\\[^:]+$/i.test(root))
    throw Error('TERMINAL_UNAVAILABLE')
  const bin=join(root,'System32'),file=join(bin,'cmd.exe')
  if(!lstatSync(file).isFile()||relative(file,realpathSync.native(file))!=='')throw Error('TERMINAL_UNAVAILABLE')
  return {root,bin,file}
}

/** 每个会话使用新建空白用户目录。仅保留系统位置和基础命令搜索，不继承主进程凭据、应用配置与工具路径。 */
function environment(profile:string,shell:ReturnType<typeof systemShell>){
  if(!isAbsolute(profile)||!lstatSync(profile).isDirectory()||relative(profile,realpathSync.native(profile))!=='')
    throw Error('TERMINAL_UNAVAILABLE')
  const home=mkdtempSync(join(profile,'terminal-'))
  // 禁止默认从项目目录查找同名命令。终端仍按本机用户权限手动工作，独立环境不提供文件系统沙箱。
  return {APPDATA:home,ComSpec:shell.file,HOME:home,LOCALAPPDATA:home,NoDefaultCurrentDirectoryInExePath:'1',
    PATH:shell.bin,PATHEXT:'.COM;.EXE;.BAT;.CMD',PROMPT:'$P$G',SystemRoot:shell.root,TEMP:home,TMP:home,
    USERPROFILE:home,WINDIR:shell.root}
}

/** 仅释放本会话输出管道的工作线程与输入句柄。不能枚举系统进程或在退出事件后按已失效的进程号再杀一次。 */
function releasePipes(pty:IPty){
  // 固定的 node-pty 1.1.0 在 DLL 模式只在 kill 后又收到数据时回收线程。自然退出或静默关闭会让宿主一直等待。
  // 此版本没有公开的管道释放接口，将内部依赖限于此适配点。收到 onExit 时输出已关闭，不提前截断尾部数据。
  type Conpty=IPty&{_agent?:{_conoutSocketWorker?:{dispose():void},inSocket?:{destroy():void}}}
  const agent=(pty as Conpty)._agent
  agent?.inSocket?.destroy()
  agent?._conoutSocketWorker?.dispose()
}

/** 演练应用只从自身目录装入已准备好的运行库，缺文件时不能向上搜索临时目录里的同名包。单测按仓库依赖解析。 */
function runtime():typeof import('node-pty'){
  const load=createRequire(__filename)
  if(!process.versions.electron||process.env.ELECTRON_RUN_AS_NODE==='1')return load('node-pty')
  const entry=join(__dirname,'node_modules','node-pty','lib','index.js')
  if(!lstatSync(entry).isFile()||relative(entry,realpathSync.native(entry))!=='')throw Error('TERMINAL_UNAVAILABLE')
  return load(entry)
}

/** 仅在试验主进程收到打开意图后加载原生模块。保持完整包布局，避免打包器丢失工作线程脚本或原生扩展。 */
export function spawnTerminal(profile:string,{initialPath,cols,rows}:Start):IPty{
  try{
    const shell=systemShell()
    const pty=runtime()
    // /d 禁用 AutoRun，/v:off 禁用延迟展开。指定随包 ConPTY，结束时只关闭本伪终端，无需枚举系统进程。
    const terminal=pty.spawn(shell.file,['/d','/q','/v:off'],{cwd:initialPath,cols,rows,env:environment(profile,shell),
      useConpty:true,useConptyDll:true,conptyInheritCursor:false})
    terminal.onExit(()=>releasePipes(terminal))
    return terminal
  }catch{
    // 原生异常可能带绝对路径、启动行或系统细节，不向窗口透传，也不回退到无隔离环境的普通 shell。
    throw Error('TERMINAL_UNAVAILABLE')
  }
}

import {spawn,type ChildProcess} from 'node:child_process'
import {isAbsolute,win32} from 'node:path'
import type {Client} from './cliSession'

declare const __WINDOWS_WORKBENCH__:boolean
const windows=typeof __WINDOWS_WORKBENCH__==='boolean'?__WINDOWS_WORKBENCH__:process.platform==='win32'

const systemKeys=['USERPROFILE','HOME','APPDATA','LOCALAPPDATA','SystemRoot','PATH','NO_COLOR','GEMINI_CLI_NO_RELAUNCH']

/** 从客户端探测时固定的 env 筛出 Windows 登录和运行路径。temporary 为本题独占目录，项目调用不改其临时位置。 */
function windowsEnv(env:NodeJS.ProcessEnv,temporary?:string) {
  const safe:NodeJS.ProcessEnv={}
  // 不合并宿主环境，也不把将来新增的代理、密钥、自定义模型端点或 Node 启动选项传入客户端。
  for(const key of systemKeys)if(env[key]!==undefined)safe[key]=env[key]
  if(temporary)Object.assign(safe,{TMPDIR:temporary,TEMP:temporary,TMP:temporary})
  return safe
}

function local(file:string) {
  return /^[a-z]:\\[^:]+$/i.test(file)&&win32.normalize(file)===file
}

/** 按已核客户端 client 组装协议参数 args。只启动固定本机程序，保留客户端当前登录和模型选择。 */
function launchArgs(client:Client,args:string[]) {
  const prefix=client.prefix??[]
  if(!windows)return args
  // Windows 的命令包装脚本依赖 shell 且能重新解释参数。只承认已检测的 exe 和可选单个绝对脚本前缀。
  if(client.engine==='Gemini'?(prefix.length!==1||win32.basename(client.file).toLowerCase()!=='node.exe'):prefix.length!==0)throw Error('CLI_START')
  if(!local(client.file)||!/\.exe$/i.test(client.file)||prefix.some(arg=>!local(arg)||!/\.[cm]?js$/i.test(arg)))
    throw Error('CLI_START')
  // 传入服务商覆盖项会把本来可用的客户端切到另一个账户。只允许原生标准流入口和本轮的禁用项。
  if(client.engine==='Codex'&&(args.slice(0,3).join(' ')!=='app-server --listen stdio://'||(args.length-3)%2!==0||
    args.slice(3).some((arg,i)=>i%2===0?arg!=='--disable':!/^[a-z][a-z0-9_]*$/.test(arg))))throw Error('CLI_START')
  return [...prefix,...args]
}

/** 回收尚未退出的 Windows child 及其子树。system 是检测时固定的系统目录，仅按本次子进程号操作，不匹配同名客户端。 */
async function stopWindows(child:ChildProcess,system:string|undefined) {
  if(!child.pid||!Number.isSafeInteger(child.pid)||child.pid<=0||child.exitCode!==null||child.signalCode!==null)return
  try {
    // 多路回报收尾时，同步等待系统工具会阻塞其他回执和卡片刷新。仍在本次原管道打开且活跃时立即启动一次，
    // 保持原句柄到系统工具退出，期间不再写入，不延迟重试进程号。其他任务无需等待此处的系统调用。
    if(system&&local(system)&&system.toLowerCase()===process.env.SystemRoot?.toLowerCase()) {
      const tool=spawn(win32.join(system,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{
        windowsHide:true,shell:false,stdio:'ignore',timeout:3000,env:{SystemRoot:system}})
      const stopped=await new Promise<boolean>(finish=>{
        tool.once('error',()=>finish(false))
        tool.once('close',code=>finish(code===0))
      })
      if(stopped||child.exitCode!==null||child.signalCode!==null)return
    }
  } catch { /* 系统工具不可用时不改走 shell，也不延迟重试进程号。 */ }
  // 只能通过原始子进程句柄收尾。此时无法证明其后代仍受控，不能扩大到其他客户端或复用原会话。
  try {child.kill('SIGKILL')} catch { /* 已退出。 */ }
}

/** 保持 Mac 原有独立进程组语义。personal 区分个人问答与项目的中断策略，exited 表示本次进程和管道都已结束。 */
function stopGroup(child:ChildProcess,personal:boolean,exited:Promise<void>) {
  if(!child.pid||child.exitCode!==null||child.signalCode!==null)return
  const group=-child.pid
  try {process.kill(group,'SIGTERM')} catch { /* 客户端可能已随管道关闭。 */ }
  // 避免退出后按旧进程组编号再发强制信号。
  const timer=setTimeout(()=>{
    // 项目进程组可能仍有后代持管，沿用组级等待。个人问答的组长已退出时不再补发信号。
    if(personal&&(child.exitCode!==null||child.signalCode!==null))return
    try {process.kill(group,'SIGKILL')} catch { /* 已回收。 */ }
  },personal?1000:1200)
  void exited.then(()=>clearTimeout(timer))
}

/** 启动 client 检测的程序，args 是宿主协议常量，cwd 为已核目录。personal 表示独占问答目录。
 * 返回本次管道、关闭承诺和幂等停止方法，不给调用者传任意进程号或 shell 命令的入口。 */
export function startCli(client:Client,args:string[],cwd:string,personal=false) {
  const env=windows?windowsEnv(client.env,personal?cwd:undefined):personal?{...client.env,TMPDIR:cwd}:client.env
  const argv=launchArgs(client,args)
  // 进程启动前再核对可执行文件和前缀身份。底层失败只传固定错误，不把用户路径送到界面。
  const child=(()=>{
    try {
      if(!windows&&!isAbsolute(client.file)||!client.current())throw Error()
      return spawn(client.file,argv,{cwd,env,detached:!windows,windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']})
    } catch {throw Error('CLI_START')}
  })()
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()))
  // 子进程比系统工具先退出时也要等本次清理结束。避免下一轮误认临时目录和进程树均可复用。
  let cleanup:Promise<void>|undefined
  const exited=closed.then(()=>cleanup)
  let stopping=false
  /** 完成、取消、超时和管道错误可能同时到达，仅第一次回收本次独占进程。 */
  function stop() {
    if(stopping)return
    stopping=true
    if(windows){
      // 仅本次清理完成才关闭管道。系统工具不可用时也须关闭本端读口，避免后代持管导致退出卡死。
      cleanup=stopWindows(child,env.SystemRoot).finally(()=>{
        child.stdin.destroy()
        child.stdout.destroy()
      })
    }else{
      child.stdin.destroy()
      stopGroup(child,personal,closed)
    }
  }
  return {child,exited,stop}
}

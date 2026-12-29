import {spawn,spawnSync,type ChildProcess} from 'node:child_process'
import {lstatSync,mkdtempSync,readlinkSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {cliEngines,type CliEngine} from '../../shared/local'
import type {Client} from './cliSession'

type Site={root:string;alias?:string}
type Program={engine:CliEngine;file:string;entry?:string;sites:Site[]}
const npmCodex='node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
const npmGemini='node_modules/@google/gemini-cli/bundle/gemini.js'
const version=/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/

/** 判断 path 是否为本机盘符绝对路径。对未经核实的 PATH 项只作字符串判断，不访问共享、设备和相对入口。 */
function local(path?:string):path is string {
  if(!path||!/^[a-z]:\\[^:*?"<>|\x00-\x1f]+$/i.test(path))return false
  return path.slice(3).split('\\').every(part=>part&&!/[. ]$/.test(part)&&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
}

/** 核对 path 的物理目录链，任何父级跳转均不进入。返回原路径，保留系统大小写供宿主定位系统工具。 */
function directory(path?:string):string {
  if(!local(path))throw Error('CLIENT')
  // 逐级检查后才取真实路径，避免未授权连接点把固定相对入口转到别的卷、网络或当前项目。
  let dir=path.slice(0,3)
  for(const part of path.slice(3).split('\\')) {
    dir=join(dir,part)
    const info=lstatSync(dir)
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('CLIENT')
  }
  if(realpathSync.native(path).toLowerCase()!==path.toLowerCase())throw Error('CLIENT')
  return path
}

/** 只允许 Windows NVM 的显式 alias 链接指向 home 直属版本目录，返回物理根。执行文件绝不使用活动链接。 */
function nvm(alias:string,home:string) {
  directory(dirname(alias))
  if(!lstatSync(alias).isSymbolicLink())throw Error('CLIENT')
  // Windows 目录联接常在版本号后多一个分隔符；只移除这个尾符，仍拒绝相对跳转、设备路径和共享路径。
  const target=readlinkSync(alias).replace(/\\$/,'')
  if(!local(target)||dirname(target).toLowerCase()!==directory(home).toLowerCase()||
    !/^v\d+\.\d+\.\d+$/.test(basename(target)))throw Error('CLIENT')
  return directory(target)
}

/** 对 file 取物理路径、卷、文件号和变更信息。JS 与其 Node 宿主分别核验，拒绝链接、别名和不可辨认的文件。 */
function identity(file:string) {
  directory(dirname(file))
  const info=lstatSync(file,{bigint:true})
  if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1n||!info.ino||!info.size||
    realpathSync.native(file).toLowerCase()!==file.toLowerCase())throw Error('CLIENT')
  return [file,info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')
}

/** 返回本次 program 的全部执行入口身份。NVM 切换后旧程序通常仍在原位，必须连同活动版本一并重验。 */
function stamp(program:Program) {
  for(const {root,alias} of program.sites) {
    if(alias&&nvm(alias,dirname(root))!==root)throw Error('CLIENT')
  }
  return JSON.stringify([identity(program.file),program.entry&&identity(program.entry)])
}

/** 从启动环境构造最小登录目录与系统路径。仅客户端自行管理登录，不带入代理、令牌、端点或脚本加载选项。 */
function environment() {
  const USERPROFILE=directory(process.env.USERPROFILE),SystemRoot=directory(process.env.SystemRoot)
  const APPDATA=directory(process.env.APPDATA),LOCALAPPDATA=directory(process.env.LOCALAPPDATA)
  return {USERPROFILE,HOME:USERPROFILE,APPDATA,LOCALAPPDATA,SystemRoot,PATH:directory(join(SystemRoot,'System32')),NO_COLOR:'1'}
}

/** 仅按启动 PATH 顺序识别已有安装根。普通 PATH 项即便存在同名 exe、cmd 或脚本也不尝试执行。 */
function programs(env:ReturnType<typeof environment>) {
  const paths=(process.env.PATH??'').split(';').map(p=>p.replace(/[\\/]$/,'').replaceAll('/','\\')).filter(local)
  const {NVM_HOME:home,NVM_SYMLINK:alias,ProgramFiles:system}=process.env
  const sites:Site[]=[],nodes:Site[]=[],native:Program[]=[]
  const equal=(a:string,b?:string)=>a.toLowerCase()===b?.toLowerCase()
  const localBin=join(env.USERPROFILE,'.local','bin')
  for(const root of new Map(paths.map(path=>[path.toLowerCase(),path])).values()) {
    // 只认明确配置的 NVM 版本目录或常规 npm 安装点，不能从可编辑的命令包装器解析任意路径。
    if(local(alias)&&local(home)&&equal(root,alias)&&paths.some(p=>equal(p,home))) {
      try {
        const site={root:nvm(alias,home),alias}
        sites.push(site)
        nodes.push(site)
      } catch { /* 链接不可核对时禁用该安装点。 */ }
    } else if(local(system)&&equal(root,join(system,'nodejs'))) {
      // 用户 npm 目录仅能定位固定包，Node 宿主还须位于标准程序根或已验证的 NVM 版本目录。
      sites.push({root})
      nodes.push({root})
    } else if(equal(root,join(env.APPDATA,'npm')))sites.push({root})
    if(equal(root,join(env.LOCALAPPDATA,'agy','bin'))||equal(root,localBin))
      native.push({engine:'Antigravity',file:join(root,'agy.exe'),sites:[]})
    // Store 只认对应发行者的固定资源子目录，不扫描包目录，也不执行应用别名或通过 shell 解析。
    const store=local(system)&&equal(dirname(dirname(dirname(root))),join(system,'WindowsApps'))&&
      /^OpenAI\.Codex_\d+\.\d+\.\d+\.\d+_x64__2p2nqsd0c76g0\\app\\resources$/i.test(root.slice(join(system,'WindowsApps').length+1))
    if(store||equal(root,localBin))native.push({engine:'Codex',file:join(root,'codex.exe'),sites:[]})
  }
  // npm 个人版优先于桌面应用内置版。Gemini 只允许经已核对的 Node 直接启动固定 JS，不执行 cmd。
  const all:Program[]=sites.map(site=>({engine:'Codex',file:join(site.root,npmCodex),sites:[site]}))
  for(const site of sites)for(const node of nodes) {
    all.push({engine:'Gemini',file:join(node.root,'node.exe'),entry:join(site.root,npmGemini),sites:[site,node]})
  }
  return [...all,...native]
}

type Probe={file:string;args:string[];cwd:string;env:NodeJS.ProcessEnv}
type Batch={until:number;cancel?:AbortSignal}
const probeLimit=6000

/** Windows 同步核验和工作台共用同一套候选。按原安装优先级分组，不因更快的次选程序先返回就改用它。 */
function candidates() {
  if(process.platform!=='win32')return []
  try {
    const system=environment(),all=programs(system)
    return cliEngines.map(engine=>({engine,system,choices:all.filter(program=>program.engine===engine)}))
  } catch {return []} // 启动环境无法核实，不从当前工作目录或其他配置推测程序。
}

/** 建立本次 program 的受限版本查询。两个入口共用临时目录、固定参数、版本规则和不可跨次复用的文件身份。 */
function inspection(program:Program,system:ReturnType<typeof environment>) {
  const {engine,file,entry}=program,original=stamp(program)
  const parent=directory(tmpdir()),cwd=mkdtempSync(join(parent,'bandi-client-version-'))
  const created=lstatSync(cwd,{bigint:true})
  const env={...system,USERPROFILE:cwd,HOME:cwd,APPDATA:cwd,LOCALAPPDATA:cwd,TMP:cwd,TEMP:cwd,TMPDIR:cwd,
    GEMINI_CLI_NO_RELAUNCH:'1',NO_UPDATE_NOTIFIER:'1',CI:'1'}
  const prefix=entry?[entry]:[]
  const host:Probe|undefined=entry?{file,cwd,env,args:['--version']}:undefined
  const command:Probe={file,cwd,env,args:[...prefix,'--version']}

  /** Node 版本必须带 v 且宿主、脚本仍是原件，才能继续核对固定的 Gemini 入口。 */
  function verifyHost(raw:string) {
    if(!raw.startsWith('v')||!version.test(raw.slice(1))||stamp(program)!==original)throw Error('CLIENT')
  }
  /** 取回引擎自身的版本，并提供可继续核对原安装身份的只读客户端。任何警告、附加行或替换都不能视作成功。 */
  function client(raw:string):Client {
    const value=engine==='Codex'?raw.match(/^codex-cli (.+)$/)?.[1]:raw
    if(!value||!version.test(value)||stamp(program)!==original)throw Error('CLIENT')
    // 业务通道只继承受限登录环境。握手、出站及接收继续核对程序、脚本和 NVM 活动版本。
    const env=entry?{...system,GEMINI_CLI_NO_RELAUNCH:'1'}:{...system}
    const current=()=>{try{return stamp(program)===original}catch{return false}}
    Object.freeze(prefix)
    return Object.freeze({engine,file,version:value,env:Object.freeze(env),current,...(entry?{prefix}:{})})
  }
  /** 清理只属于本次候选的空白登录区。等待版本回执期间不写真实用户目录。 */
  function close() {
    // 子进程退出后再查原目录。遇到连接点、换盘或同名替换时不能递归删除新位置。
    if(dirname(directory(cwd)).toLowerCase()!==parent.toLowerCase())throw Error('CLIENT')
    const current=lstatSync(cwd,{bigint:true})
    if(!created.ino||current.dev!==created.dev||current.ino!==created.ino)throw Error('CLIENT')
    rmSync(cwd,{recursive:true,force:true})
  }
  return {host,command,verifyHost,client,close}
}

/** 仅去除结尾一个换行。拒绝空输出、长输出或多余文本，不能把包装脚本的日志误认成有效版本。 */
function line(raw:string) {
  if(!raw||raw.length>128)throw Error('CLIENT')
  return raw.replace(/\r?\n$/,'')
}

/** 离线同步核验沿用原返回形状。工作台的首次读取和手动检测统一走下方带批次期限的异步入口。 */
function probeSync({file,args,cwd,env}:Probe) {
  const run=spawnSync(file,args,{cwd,env,windowsHide:true,shell:false,encoding:'utf8',
    timeout:probeLimit,maxBuffer:8192,stdio:['ignore','pipe','pipe']})
  if(run.status!==0||run.signal||run.error||run.stderr)throw Error('CLIENT')
  return line(run.stdout)
}

/** 仅通过本次查询取得的子进程句柄停止。Windows 退出通知可能迟到，有限等待后放弃回执，不按名称或进程号补杀。 */
function stopProbe(child:ChildProcess,closed:()=>void) {
  if(child.exitCode!==null||child.signalCode!==null)return closed()
  let finished=false
  const timer=setTimeout(release,300)
  /** 原进程已退出或短暂收尾期已过。无论先收到哪种通知，都只释放本次探测一次。 */
  function release() {
    if(finished)return
    finished=true
    clearTimeout(timer)
    closed()
  }
  child.once('close',release)
  try {child.kill()} catch { /* 原句柄已不可用，不能重新查找其他同名进程。 */ }
  child.stdout?.destroy()
  child.stderr?.destroy()
}

/** 在截止时间前等一个只读版本回执。原先逐个 spawnSync 占住服务，冷启或重扫时连本地项目列表也要等客户端退出。 */
function probe({file,args,cwd,env}:Probe,{until,cancel}:Batch):Promise<string> {
  return new Promise((resolve,reject)=>{
    if(cancel?.aborted||performance.now()>=until)throw Error('CLIENT')
    // 不执行 shell 或包装命令，不打开输入管道。所有候选、Node 和固定入口共享本批剩余时间。
    const child=spawn(file,args,{cwd,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']})
    const timer=setTimeout(fail,Math.max(1,until-performance.now()))
    let done=false,raw=''
    /** 非法输出或超时即放弃当前候选。迟到的退出事件不能再注册客户端，也不回显外部诊断内容。 */
    function fail() {
      if(done)return
      done=true
      clearTimeout(timer)
      cancel?.removeEventListener('abort',fail)
      stopProbe(child,()=>reject(Error('CLIENT')))
    }
    cancel?.addEventListener('abort',fail,{once:true})
    child.on('error',fail)
    child.stderr.on('error',fail).on('data',fail)
    child.stdout.on('error',fail).on('data',chunk=>{
      // 版本只接受短单行，超过长度即终止，防止不可控输出一直占用内存。
      if(done)return
      if(raw.length+chunk.length>128)return fail()
      raw+=chunk.toString('utf8')
    })
    child.once('close',(status,signal)=>{
      // close 已收到完整输出。即使计时器还在队列里，也不能接受本批期限以外的回执。
      if(done)return
      if(status!==0||signal||!raw||cancel?.aborted||performance.now()>=until)return fail()
      done=true
      clearTimeout(timer)
      cancel?.removeEventListener('abort',fail)
      resolve(line(raw))
    })
  })
}

/** 保留同步版本核验入口供独立检查使用。同类安装只取优先顺序中的第一项合格结果。 */
export function discoverWindowsClients():Map<CliEngine,Client> {
  const clients=new Map<CliEngine,Client>()
  for(const {engine,choices,system} of candidates()) {
    for(const program of choices) {
      try {
        const check=inspection(program,system)
        let client:Client
        try {
          if(check.host)check.verifyHost(probeSync(check.host))
          client=check.client(probeSync(check.command))
        } finally {check.close()}
        // 清理时才发现目录被替换，同样不能把该候选交给调用方。
        clients.set(engine,client)
        break
      } catch { /* 未经核验的文件、版本和错误详情不离开宿主。 */ }
    }
  }
  return clients
}

/** 对一个引擎按原顺序核验。并发只发生在不同引擎间，单一安装的程序和脚本仍须逐项通过。 */
async function detect({system,choices}:ReturnType<typeof candidates>[number],batch:Batch) {
  for(const program of choices) {
    if(batch.cancel?.aborted||performance.now()>=batch.until)break
    try {
      const check=inspection(program,system)
      try {
        if(check.host)check.verifyHost(await probe(check.host,batch))
        return check.client(await probe(check.command,batch))
      } finally {check.close()}
    } catch { /* 缺失、超时、版本异常或被替换时只跳过该候选，不影响其他引擎。 */ }
  }
}

/** Windows 工作台在一次本地请求的期限内并行查版本，不读取客户端账号。返回前重验先完成的原件，拒绝等待中的替换。 */
export async function discoverWindowsClientsAsync(cancel?:AbortSignal):Promise<Map<CliEngine,Client>> {
  const clients=new Map<CliEngine,Client>()
  if(cancel?.aborted)return clients
  const batch={until:performance.now()+probeLimit,cancel}
  const results=await Promise.all(candidates().map(group=>detect(group,batch)))
  // 关窗后不能将先到的部分结果注册进已释放的服务。
  if(cancel?.aborted)return clients
  for(const client of results)if(client?.current())clients.set(client.engine,client)
  return clients
}

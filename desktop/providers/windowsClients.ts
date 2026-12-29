import {spawnSync} from 'node:child_process'
import {lstatSync,mkdtempSync,readlinkSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import type {CliEngine} from '../../shared/local'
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

/** 在临时目录 root 运行绝对路径 file 的唯一版本命令。前缀 prefix 仅供固定 JS，拒绝超时、警告和非单行结果。 */
function probe(file:string,prefix:string[],root:string,system:ReturnType<typeof environment>) {
  const env={...system,USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root,TMP:root,TEMP:root,TMPDIR:root,
    GEMINI_CLI_NO_RELAUNCH:'1',NO_UPDATE_NOTIFIER:'1',CI:'1'}
  const run=spawnSync(file,[...prefix,'--version'],{cwd:root,env,windowsHide:true,shell:false,encoding:'utf8',
    timeout:6000,maxBuffer:8192,stdio:['ignore','pipe','pipe']})
  if(run.status!==0||run.signal||run.error||run.stderr||!run.stdout||run.stdout.length>128)throw Error('CLIENT')
  return run.stdout.replace(/\r?\n$/,'')
}

/** 在新空目录核对 program 的宿主及引擎版本。只保留本机身份和固定前缀，任何输出或目录异常均不向窗口回显。 */
function inspect(program:Program,system:ReturnType<typeof environment>):Client {
  const {engine,file,entry}=program,original=stamp(program)
  const root=mkdtempSync(join(directory(tmpdir()),'bandi-client-version-'))
  try {
    const prefix=entry?[entry]:[]
    if(entry) {
      const node=probe(file,[],root,system)
      // 宿主和脚本必须同时有效，不能把 Node 版本当成 Gemini 的安装证明。
      if(!node.startsWith('v')||!version.test(node.slice(1))||stamp(program)!==original)throw Error('CLIENT')
    }
    const raw=probe(file,prefix,root,system)
    const value=engine==='Codex'?raw.match(/^codex-cli (.+)$/)?.[1]:raw
    if(!value||!version.test(value)||stamp(program)!==original)throw Error('CLIENT')
    // 只给业务通道最小环境。握手、出站及接收时复查身份，程序被替换、移动或卸载时原核对失效。
    const env=entry?{...system,GEMINI_CLI_NO_RELAUNCH:'1'}:{...system}
    const current=()=>{try{return stamp(program)===original}catch{return false}}
    Object.freeze(prefix)
    return Object.freeze({engine,file,version:value,env:Object.freeze(env),current,...(entry?{prefix}:{})})
  } finally {
    rmSync(root,{recursive:true,force:true})
  }
}

/** 按 Windows 启动环境检测本机 CLI，返回引擎到客户端的映射。缺失或身份不明时不提供入口，不尝试登录。 */
export function discoverWindowsClients():Map<CliEngine,Client> {
  const clients=new Map<CliEngine,Client>()
  if(process.platform!=='win32')return clients
  try {
    const system=environment(),candidates=programs(system)
    for(const engine of ['Codex','Antigravity','Gemini'] as const) {
      for(const program of candidates) {
        if(program.engine!==engine)continue
        try {clients.set(engine,inspect(program,system));break} catch { /* 路径、错误和版本原文不得离开宿主。 */ }
      }
    }
  } catch { /* 启动目录不完整时保留草稿，不从工作目录或中转配置推测其他程序。 */ }
  return clients
}

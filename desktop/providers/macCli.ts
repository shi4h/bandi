import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {accessSync,constants,lstatSync,readFileSync,realpathSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {cliEngines,roleSettings,toolOperation,type CliEngine,type EngineChoice,type RoleSettings,type ToolOperation,type ToolSettings} from '../../shared/local'
import {CliSelection,type Profile} from '../admission'
import {macBins} from '../tools'
import type {Records} from '../records'
import {LocalProjects} from '../localProjects'
import {AgentManager} from '../agentManager'
import type {LiveCodex} from './liveCodex'
import type {ProviderInstances} from './registry'
import type {QuestionDriver} from './questions'
import {askCli,type Client} from './cliSession'
import {discoverWindowsClients} from './windowsClients'
import {windowsWorkbench as windows} from '../workbenchPlatform'

declare const __RELAY_AVAILABLE__:boolean
const commands={Codex:'codex',Antigravity:'agy',Gemini:'gemini'}

/** 从 home（string，当前用户目录）读取 Gemini 已配置的本机网关，返回仅包含地址的环境变量。
 * ACP 的 SDK 在加载 .env 之前初始化，需预先提供本机地址。认证仍完全由 CLI 读取。 */
function geminiGateway(home:string):Record<string,string> {
  try {
    const file=join(home,'.gemini','.env')
    const info=lstatSync(file)
    if(!info.isFile()||info.size>65536)return {}
    const raw=/^\s*(?:export\s+)?GOOGLE_GEMINI_BASE_URL\s*=\s*['"]?([^'"\s#]+)/m.exec(readFileSync(file,'utf8'))?.[1]
    if(!raw)return {}
    const url=new URL(raw)
    if(['http:','https:'].includes(url.protocol)&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&
      !url.username&&!url.password&&!url.search&&!url.hash)return {GOOGLE_GEMINI_BASE_URL:raw}
  } catch { /* 沿用客户端默认设置。 */ }
  return {}
}

/** 返回入口 file（string）及其实际目标的身份串。替换链接或程序后要求重新检测。 */
function identity(file:string) {
  const path=realpathSync.native(file)
  const info=statSync(path,{bigint:true})
  accessSync(path,constants.X_OK)
  if(!info.isFile())throw Error('CLIENT')
  return [path,info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')
}

/** 在 home（string，当前 Mac 用户目录）检测固定入口。返回按引擎索引的 Map，只执行版本查询，不读取登录内容。 */
function discover(home:string) {
  const bins=macBins(home),clients=new Map<CliEngine,Client>()
  for(const engine of cliEngines) {
    for(const dir of bins) {
      const file=join(dir,commands[engine])
      try {
        const original=identity(file)
        const env={HOME:home,PATH:[dir,...bins,'/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),
          LANG:'en_US.UTF-8',NO_COLOR:'1',GEMINI_CLI_NO_RELAUNCH:'1'}
        const run=spawnSync(file,['--version'],{env,cwd:home,encoding:'utf8',timeout:2000,maxBuffer:8192,stdio:['ignore','pipe','ignore']})
        const version=run.stdout?.trim().match(/^(?:codex-cli )?(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/)?.[1]
        if(run.status!==0||!version||identity(file)!==original)continue
        const environment=engine==='Gemini'?{...env,...geminiGateway(home)}:env
        clients.set(engine,{engine,file,version,env:environment,current:()=>identity(file)===original})
        break
      } catch { /* 缺失或版本输出无法识别时继续检查下一处安装。 */ }
    }
  }
  return clients
}

/** 给客户端 client（Client）建立个人问答端口（QuestionDriver）。短期核对绑定当前个人范围和任职修订。 */
function questions(client:Client):QuestionDriver {
  let selection:CliSelection|undefined
  return {maxBytes:256000,excerpts:true,probe({engine,scopeId,permission,requestedModel}) {
    if(engine!==client.engine)return
    const model=requestedModel||'客户端默认'
    if(!selection||selection.profile.model!==model||selection.expiresAt<=Date.now()||selection.profile.permissionRevision!==String(permission)) {
      // 本机模式的工具、账号和模型由客户端配置。保留与中转实测报告不同的权限声明。
      const profile:Profile={engine,scopeId,clientVersion:client.version,profileRef:'cli-'+engine,model,
        // 沿用本人 CLI 的历史契约，停止后的另题准入和模型显示也按这一修订核对。
        accountRef:'client-managed',policyRevision:'mac-cli-1',permissionRevision:String(permission),toolsRevision:'text-1',
        isolatedContext:false,nativeMemory:false,threadReadOnly:false,turnReadOnly:false,hostActionsDisabled:true,nativeApprovalEnforced:false}
      selection=new CliSelection(profile,client.current)
    }
    const selected=selection
    return {current:selected.profile,evidence:selected,recipient:'本机 '+engine+' CLI',
      notice:'客户端按自己的登录和配置访问模型，可能计费并保留记录。仅限虚构问题和资料。',
      transport:(packet,emit,signal,canSend)=>askCli(client,packet,emit,signal,()=>canSend()&&Date.now()<selected.expiresAt,requestedModel)}
  }}
}

/** 手动工作台共用选择、分工、问答与项目入口。Windows 仅在本人选择后注册默认引擎。 */
export class MacCli {
  private choice:EngineChoice=windows?'':'Codex'
  private roles:RoleSettings={development:{engine:'',model:''},review:{engine:'',model:''}}
  private clients:Map<CliEngine,Client>
  private readonly preferences:string
  private readonly home:string
  private readonly scopeId:string
  private readonly probes=new AbortController()
  private detecting?:Promise<boolean>
  private initialized=!windows

  /** records（Records）为本地库，providers（ProviderInstances）管理注册，relay（LiveCodex）为原中转，directory（string）为专用库目录。 */
  constructor(private records:Records,private providers:ProviderInstances,private relay:LiveCodex|undefined,directory:string) {
    this.scopeId=records.identity().scopeId
    // Mac 从专用目录定位用户，Windows 从启动器限定的安装环境取得登录目录。
    this.home=windows?process.env.USERPROFILE??'':resolve(directory,'../../..')
    records.projects=new LocalProjects(records.db,directory,this.home)
    this.preferences=join(directory,'personal-engine.json')
    this.clients=windows?new Map():discover(this.home)
    const info=lstatSync(this.preferences,{throwIfNoEntry:false})
    // 8 位成员各可补充 1200 字，兼容 JSON 转义及 UTF-8 多字节文本，同时保留偏好文件上限。
    if(info?.isFile()&&info.nlink===1&&info.size<=65536) {
      try {
        const saved=JSON.parse(readFileSync(this.preferences,'utf8'))
        // 旧版只存引擎字符串，首次主动保存时再写入带分工的结构。
        const choice=typeof saved==='string'?saved:saved.choice
        if(choice==='relay'&&!__RELAY_AVAILABLE__)this.choice=''
        else if(choice==='relay'||cliEngines.includes(choice))this.choice=choice
        const roles=roleSettings.safeParse(saved.roles)
        if(roles.success)this.roles=roles.data
        else if(saved.roles&&typeof saved.roles==='object'&&!Array.isArray(saved.roles)) {
          // 单独损坏的补充提示不应重置有效的模型分工。
          const {prompts,...routes}=saved.roles
          const previous=roleSettings.safeParse(routes)
          if(previous.success)this.roles=previous.data
        }
      } catch { /* 损坏配置只回到默认选项，启动时始终不发问题。 */ }
    } else if(!info&&!windows)this.choice=this.clients.keys().next().value??'Codex'
    this.register()
    records.agents=new AgentManager(records,engine=>{
      const client=this.clients.get(engine)
      if(!client)return
      // 只借用本机实例的选择代次。问答端口不参与项目授权，也不传递给项目适配器。
      const selected=this.providers.resolve({scopeId:this.scopeId,engine},'question')
      if(selected?.instanceId!=='cli-'+engine)return client
      const {instanceId,generation,current}=selected
      return {...client,selection:{instanceId,generation},current}
    })
  }

  get local() {return this.choice!=='relay'}

  /** 按当前模式重建实例。撤销原选择代次，旧的确认按钮不能把请求投给新客户端。 */
  private register() {
    const scopeId=this.scopeId
    for(const engine of cliEngines)this.providers.remove(scopeId,'cli-'+engine)
    this.relay?.selectRelay(!this.local)
    // 不可用的中转选择须由本人改选。重扫只更新候选，不能启用问答或后台领取。
    const selected=this.choice==='relay'||!this.choice?undefined:this.choice
    this.records.personalDefault=windows&&selected&&!this.clients.get(selected)?.current()?undefined:selected
    this.records.personalRoles=this.records.personalDefault?this.roles:undefined
    if(!this.records.personalDefault)return
    for(const [engine,client] of this.clients) {
      const instanceId='cli-'+engine
      this.providers.register({scopeId,engine,instanceId,driverKind:engine==='Codex'?'codex-app-server':'acp',
        available:client.current,ports:{question:questions(client)}})
      this.providers.select(scopeId,instanceId,'question')
    }
  }

  /** 从 op（ToolOperation 中已验证的对象）生成新的角色偏好 RoleSettings。
   * 单人提示词只更新该成员，旧窗口只提交模型路由时保留已保存的提示。 */
  private updateRoles(op:Exclude<ToolOperation,string>):RoleSettings {
    if('kind' in op) {
      const {prompts:previous,...routes}=this.roles
      const prompts={...previous}
      if(op.prompt)prompts[op.role]=op.prompt
      else delete prompts[op.role]
      return Object.keys(prompts).length?{...routes,prompts}:routes
    }
    const {prompts=this.roles.prompts,...routes}=op
    for(const route of Object.values(routes)) {
      const engine=route?.engine
      if(engine&&!this.clients.get(engine)?.current())throw Error('CLIENT')
    }
    return prompts?{...routes,prompts}:routes
  }

  private working(probing=false) {
    // 失联占位仍阻止改选，重开时可在隔离目录查询版本以恢复本机准入。
    const agents=this.records.agents
    const busy=probing?agents?.executionCounts.running:agents?.running
    return !!busy||this.providers.list(this.scopeId).some(row=>row.busy)||this.relay?.status().state==='checking'
  }

  /** Windows 首次读取和手动重扫共用一批版本查询。等待期间若开始执行则保留原客户端。 */
  private async refresh() {
    const clients=await discoverWindowsClients(this.probes.signal)
    if(this.probes.signal.aborted||this.working(true))return false
    this.clients=clients
    this.register()
    this.initialized=true
    return true
  }

  async closeDetection() {
    this.probes.abort()
    await this.detecting?.catch(()=>false)
  }

  /** 处理查询、检测、默认引擎、角色分工或补充提示。执行与探测期间拒绝切换，偏好原子保存。 */
  async settings(operation:ToolOperation):Promise<ToolSettings> {
    const op=toolOperation.parse(operation)
    if(this.probes.signal.aborted||op==='relay'&&!__RELAY_AVAILABLE__)throw Error('CLIENT')
    const scan=windows&&(op==='list'||op==='scan')
    if(scan&&!this.detecting&&(!this.initialized||op==='scan')&&!this.working(true))
      this.detecting=this.refresh().finally(()=>{this.detecting=undefined})
    const accepted=scan&&this.detecting?await this.detecting:true
    if(this.probes.signal.aborted)throw Error('CLIENT')
    const busy=!accepted||!!this.detecting||this.working()
    if(!busy&&!scan&&op!=='list') {
      if(op==='scan')this.clients=discover(this.home)
      else {
        const choice=typeof op==='string'?op:this.choice
        if(!choice)throw Error('CLIENT')
        const roles=typeof op==='string'?this.roles:this.updateRoles(op)
        if(typeof op==='string'&&op!=='relay'&&!this.clients.get(op)?.current())throw Error('CLIENT')
        const file=this.preferences+'.'+randomUUID()
        try {
          writeFileSync(file,JSON.stringify({choice,roles}),{flag:'wx',mode:0o600})
          renameSync(file,this.preferences)
        } finally {rmSync(file,{force:true})}
        this.choice=choice
        this.roles=roles
      }
      // 单独修改文字不切换问答客户端，也不撤销用户已看到的引擎选择。
      if(typeof op==='object'&&'kind' in op)this.records.personalRoles=this.local?this.roles:undefined
      else this.register()
    }
    const versions:ToolSettings['versions']={}
    for(const [engine,client] of this.clients) {
      try {if(client.current())versions[engine]=client.version} catch { /* 安装发生变化，等待重新检测。 */ }
    }
    return {choice:this.choice,versions,busy,roles:structuredClone(this.roles),relayAvailable:__RELAY_AVAILABLE__}
  }
}

export {MacCli as __LOCAL_CLI__}

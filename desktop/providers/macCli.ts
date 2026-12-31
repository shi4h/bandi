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
import {nativePolicy,nativeTools,nativeWindows} from '../nativeMode'
import {discoverWindowsClientsAsync} from './windowsClients'
import type {ProviderInstances} from './registry'
import type {QuestionDriver} from './questions'
import {askCli,type Client} from './cliSession'

const commands={Codex:'codex',Antigravity:'agy',Gemini:'gemini'}
declare const __MAC_OFFLINE__:boolean

/** 返回入口 file（string）及其实际目标的身份串。替换链接或程序后要求重新检测。 */
function identity(file:string) {
  const path=realpathSync.native(file)
  const info=statSync(path,{bigint:true})
  accessSync(path,constants.X_OK)
  if(!info.isFile())throw Error('CLIENT')
  return [path,info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')
}

/** 仅在 Mac 专用构建按 home 检测固定入口。Windows 不得从这条路径启动命令或包装脚本。 */
function discoverMac(home:string) {
  if(nativeWindows)throw Error('CLIENT')
  const clients=new Map<CliEngine,Client>()
  if(typeof __MAC_OFFLINE__==='boolean'&&__MAC_OFFLINE__)return clients
  const bins=macBins(home)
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
        clients.set(engine,{engine,file,version,env,current:()=>identity(file)===original})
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
    if(!selection||selection.profile.scopeId!==scopeId||selection.profile.model!==model||selection.expiresAt<=Date.now()||selection.profile.permissionRevision!==String(permission)) {
      // 本机模式的工具、账号和模型由客户端配置。保留与中转实测报告不同的权限声明。
      const profile:Profile={engine,scopeId,clientVersion:client.version,profileRef:'cli-'+engine,model,
        accountRef:'client-managed',policyRevision:nativePolicy,permissionRevision:String(permission),toolsRevision:'text-1',
        isolatedContext:false,nativeMemory:false,threadReadOnly:false,turnReadOnly:false,hostActionsDisabled:true,nativeApprovalEnforced:false}
      // 端口内重选可能不更换整个实例。旧票须随选择一起失效，防止切回同名模型时延用旧许可。
      const next:CliSelection=new CliSelection(profile,()=>selection===next&&client.current())
      selection=next
    }
    const selected=selection
    return {current:selected.profile,evidence:selected,recipient:'本机 '+engine+' CLI',
      notice:'客户端按自己的登录和配置访问模型，可能计费并保留记录。仅限虚构问题和资料。',
      // 投递守卫延续到正文写入前。检测、切换或过期都要重新核对，不复用旧的实例代次。
      // 问答与组织收件共用同一个协议。仅受理本条问答的服务持有计量回调，不从模型文字推算用量。
      transport:(packet,emit,signal,canSend,stats)=>askCli({...stats,client,packet,emit,signal,
        canSend:()=>canSend()&&Date.now()<selected.expiresAt,model:requestedModel})}
  }}
}

/** 沿用 Mac 的本机工作台注册方式。每次启动重新定位程序，只有用户确认的引擎才能成为默认目标。 */
export class MacCli {
  private choice:EngineChoice=''
  private roles:RoleSettings={development:{engine:'',model:''},review:{engine:'',model:''}}
  private clients:Map<CliEngine,Client>
  private readonly preferences:string
  private readonly home:string
  private readonly scopeId:string
  private generation=randomUUID()
  private occupied?:()=>boolean
  private initialized=!nativeWindows
  private detecting?:Promise<boolean>
  private readonly probes=new AbortController()

  /** 在专属 directory 中恢复本机偏好，向 providers 注册问答实例和 records 的项目管理器。旧中转偏好不自动改投。 */
  constructor(private records:Records,private providers:ProviderInstances,directory:string) {
    if(!nativeTools)throw Error('CLIENT')
    this.scopeId=records.identity().scopeId
    // 开发启动器把 HOME 指向临时包，两个入口均从已经核实的专用目录定位同一用户。
    this.home=nativeWindows?'':resolve(directory,'../../..')
    records.projects=new LocalProjects(records.db,directory,this.home)
    this.preferences=join(directory,'personal-engine.json')
    // 启动时逐个同步取版本会卡住本地服务。Windows 首次读取设置再异步核验，期间不注册任何引擎入口。
    this.clients=nativeWindows?new Map():discoverMac(this.home)
    const info=lstatSync(this.preferences,{throwIfNoEntry:false})
    if(info?.isFile()&&info.nlink===1&&info.size<8192) {
      try {
        const saved=JSON.parse(readFileSync(this.preferences,'utf8'))
        // 旧版只存引擎字符串，首次主动保存时再写入带分工的结构。
        const choice=typeof saved==='string'?saved:saved.choice
        // 即使存在可用的另一客户端，也不把历史中转、损坏偏好或未安装的配置擅自改为该客户端。
        if(cliEngines.includes(choice))this.choice=choice
        const roles=roleSettings.safeParse(saved.roles)
        if(roles.success)this.roles=roles.data
      } catch { /* 损坏配置只回到默认选项，启动时始终不发问题。 */ }
    } else if(!info&&!nativeWindows)this.choice=this.clients.keys().next().value??''
    this.register()
    records.agents=new AgentManager(records,engine=>this.clients.get(engine))
  }

  /** 按当前模式重建实例。撤销原选择代次，旧的确认按钮不能把请求投给新客户端。 */
  private register() {
    this.generation=randomUUID()
    // 重扫或改分工时，按 One 实例代次同时收回旧问答引用。重选同名客户端也不能沿用之前的许可。
    if(nativeWindows)this.records.agents?.revokeReply()
    const scopeId=this.scopeId
    for(const engine of cliEngines)this.providers.remove(scopeId,'cli-'+engine)
    // 已选目标暂时消失也不另投。恢复客户端并重新检测前，核对失败且保稿。未选择时不注册任何问答端口。
    this.records.personalDefault=this.choice||undefined
    this.records.personalRoles=this.choice?this.roles:undefined
    if(!this.choice)return
    for(const [engine,client] of this.clients) {
      const instanceId='cli-'+engine
      this.providers.register({scopeId,engine,instanceId,driverKind:engine==='Codex'?'codex-app-server':'acp',
        available:client.current,ports:{question:questions(client)}})
      this.providers.select(scopeId,instanceId,'question')
    }
  }

  /** 订阅工作区真实占用，防止已开始的项目任务或任职问答被切换到另一代本机客户端。 */
  watchWorkspace(occupied:()=>boolean) {
    if(this.records.nativeWork)this.occupied=occupied
  }

  /** 仅匹配点名的客户端。每次设置变更都撤销旧代次，即使随后切回同一引擎也必须重新确认。 */
  workspace(engine:CliEngine) {
    const client=this.clients.get(engine),generation=this.generation
    if(!nativeWindows||!this.records.nativeWork||!this.choice||!client?.current())return
    const current=()=>generation===this.generation&&this.clients.get(engine)===client&&client.current()
    const driverKind=engine==='Codex'?'codex-app-server':'acp'
    // 每个确认过的任务尝试有独立实例。并发上限和目录占用只由原队列裁决，不能借另一任务的会话。
    function register(registry:ProviderInstances,scopeId:string,purpose:'work'|'question') {
      const instanceId='cli-'+engine
      if(!current())throw Error('CLIENT')
      registry.register({scopeId,engine,instanceId,driverKind,available:current,
        ports:purpose==='question'?{question:questions({...client!,current})}:{work:()=>({...client!,current})}})
      registry.select(scopeId,instanceId,purpose)
    }
    return {generation,version:client.version,current,register,roles:structuredClone(this.roles),choice:this.choice}
  }

  /** 同时核对个人与组织任务。探测进行期间也能开始已有的合法工作，回执落地时必须再查一遍。 */
  private working() {
    return !!this.occupied?.()||!!this.records.agents?.running||this.providers.list(this.scopeId).some(row=>row.busy)
  }

  /** 一批客户端全部核对后才整体替换。等待期间已开始工作或旧代次被撤销时丢弃整批，不让迟到的版本覆盖当前任务。 */
  private async refresh() {
    const previous=this.generation
    const clients=await discoverWindowsClientsAsync(this.probes.signal)
    if(this.probes.signal.aborted||previous!==this.generation||this.working())return false
    this.clients=clients
    this.register()
    this.initialized=true
    return true
  }

  /** 退出服务时撤销版本检测。只等待本服务正在核对的程序回收，不影响用户自行打开的客户端或终端。 */
  async closeDetection() {
    this.probes.abort()
    await this.detecting?.catch(()=>false)
  }

  /** 仅 Windows 窗口的首次清单和手动重扫等待检测。并发读取共享一次核验，其他本地操作可继续，Mac 沿用原流程。 */
  async windowSettings(operation:ToolOperation):Promise<ToolSettings> {
    const op=toolOperation.parse(operation)
    if(this.probes.signal.aborted)throw Error('CLIENT')
    if(!nativeWindows||op!=='list'&&op!=='scan')return this.settings(op)
    // 启动或重连可能同时请求清单。重复查看不撤销已在使用的客户端，只有显式重扫才重新发现安装。
    if(!this.detecting&&(!this.initialized||op==='scan')&&!this.working()) {
      this.detecting=this.refresh().finally(()=>{this.detecting=undefined})
    }
    const accepted=this.detecting?await this.detecting:true
    if(this.probes.signal.aborted)throw Error('CLIENT')
    const current=this.settings('list')
    return accepted?current:{...current,busy:true}
  }

  /** 按当前代次返回本地设置或保存用户的明确选择。项目检查仅读取，不等待版本命令，检测和执行期间不改变偏好。 */
  settings(operation:ToolOperation):ToolSettings {
    const op=toolOperation.parse(operation)
    const busy=!!this.detecting||this.working()
    if(!busy&&op!=='list') {
      if(op==='scan')this.clients=discoverMac(this.home)
      else {
        const choice=typeof op==='string'?op:this.choice
        const roles=typeof op==='string'?this.roles:op
        if(typeof op==='string'&&!this.clients.get(op)?.current())throw Error('CLIENT')
        if(typeof op!=='string')for(const route of Object.values(roles)) {
          const engine=route?.engine
          if(engine&&!this.clients.get(engine)?.current())throw Error('CLIENT')
        }
        const file=this.preferences+'.'+randomUUID()
        try {
          writeFileSync(file,JSON.stringify({choice,roles}),{flag:'wx',mode:0o600})
          renameSync(file,this.preferences)
        } finally {rmSync(file,{force:true})}
        this.choice=choice
        this.roles=roles
      }
      this.register()
    }
    const versions:ToolSettings['versions']={}
    for(const [engine,client] of this.clients) {
      try {if(client.current())versions[engine]=client.version} catch { /* 安装发生变化，等待重新检测。 */ }
    }
    return {choice:this.choice,versions,busy,roles:structuredClone(this.roles)}
  }
}

export {MacCli as __LOCAL_CLI__}

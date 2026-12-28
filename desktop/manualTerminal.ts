import {randomUUID} from 'node:crypto'
import type {IPty} from 'node-pty'
import {terminalCommand,type TerminalAnswer,type TerminalCommand,type TerminalEvent,type TerminalView} from '../shared/manualTerminal'
import {directory} from './projectIndex'
import {spawnTerminal} from './manualTerminalNative'

export type TerminalBinding={scopeId:string,resourceId:string,path:string,identity:string}
type Resource=Pick<TerminalBinding,'scopeId'|'resourceId'>
type Owner={profile:string,emit:(event:TerminalEvent)=>void}
type Session={
  binding:TerminalBinding,view:TerminalView,pty:IPty,sequence:number,output:string,truncated:boolean,revoked:boolean,
  ended:Promise<void>,timer?:NodeJS.Timeout
}
const limit=65536
const grace=4000

/** 资源编号的作用域限于项目。不同项目即使目录同名、共享路径也不得指向同一终端。 */
function matches(a:Resource,b:Resource){
  return a.scopeId===b.scopeId&&a.resourceId===b.resourceId
}

/** 只重验已绑定根的本机身份，不扫描子项。缺失、重定向与同名替换统一视为原位置不再可信。 */
function intact(binding:TerminalBinding){
  try{return directory(binding.path).identity===binding.identity}
  catch{return false}
}

/** 打开与恢复都取同一时刻的快照及事件序号。复制视图防止后续退出事件改写已返回状态。 */
function snapshot(s:Session):TerminalAnswer{
  return {session:{...s.view},sequence:s.sequence,output:s.output,truncated:s.truncated}
}

/** 单个演练主窗口持有一组手动终端。没有持久化、服务代理输入或自动恢复进程的途径。 */
export class ManualTerminals{
  private readonly sessions=new Map<string,Session>()

  /** 由主进程注入本轮临时配置根与专用窗口事件通道，二者均不能由命令指定。 */
  constructor(private readonly owner:Owner){}

  /** 统计仍需用户确认退出的会话。失权会话立即不可见，但未确认退出前仍应计入。 */
  count(){
    return [...this.sessions.values()].filter(s=>s.view.status!=='ended').length
  }

  /** 接收主进程已鉴权的意图。列出与终止无需新路径，其余动作必须有同范围的当前目录绑定。 */
  handle(command:TerminalCommand,binding?:TerminalBinding):TerminalAnswer{
    const parsed=terminalCommand.safeParse(command)
    if(!parsed.success)throw Error('INVALID_REQUEST')
    const cmd=parsed.data
    if(cmd.kind==='list')return {sessions:this.list(cmd.scopeId)}
    // 只有用户明确打开才创建进程。过期的输入、终止和重新展开均不得落到新进程。
    if(cmd.kind==='end'){
      const s=this.find(cmd)
      this.stop(s)
      return {session:{...s.view}}
    }
    // 在写入前重新比对原根。更换绑定后默认拒绝，不能把用户为旧目录准备的命令交给新目录。
    if(!binding||!matches(binding,cmd))throw Error('SCOPE_DENIED')
    if(cmd.kind==='open')return this.open(cmd,binding)
    const s=this.find(cmd)
    this.verify(binding,s)
    if(cmd.kind==='attach')return snapshot(s)
    return this.interact(s,cmd)
  }

  /** 撤权先断开输出、移除回放，再请求结束。即使晚到的输出或退出通知到达也不能重现已撤销内容。 */
  revoke(scopeId:string,resourceId:string){
    const s=this.latest({scopeId,resourceId})
    if(!s)return
    s.revoked=true
    s.output=''
    if(s.view.status==='ended')this.sessions.delete(s.view.sessionId)
    else this.stop(s)
  }

  /** 限时等待本窗口所有原生退出回执。未核实时返回 false，交由主窗口保留风险提示和重试入口。 */
  async shutdown():Promise<boolean>{
    const sessions=[...this.sessions.values()]
    for(const s of sessions)this.stop(s)
    let timer:NodeJS.Timeout|undefined
    // 只等待已登记的会话，不对其他窗口或系统中的同名进程做枚举和终止。
    const timeout=new Promise<void>(resolve=>{timer=setTimeout(resolve,grace)})
    await Promise.race([Promise.all(sessions.map(s=>s.ended)),timeout])
    clearTimeout(timer)
    return this.count()===0
  }

  /** 列表只含本项目未失效的元信息。目录已变更时终止并丢弃缓存，不回传旧位置。 */
  private list(scopeId:string){
    const result:TerminalView[]=[]
    for(const s of this.sessions.values()){
      if(s.revoked||s.view.scopeId!==scopeId)continue
      if(intact(s.binding))result.push({...s.view})
      else this.revoke(scopeId,s.view.resourceId)
    }
    return result
  }

  /** 定位某项目某资源的最后可见会话，保证重复打开与收起再展开不会隐式另起命令行。 */
  private latest(target:Resource){
    return [...this.sessions.values()].find(s=>!s.revoked&&matches(s.binding,target))
  }

  /** 资源和会话三重核对。只知道会话号不能展开或终止另一项目的终端。 */
  private find(target:Resource&{sessionId:string}){
    const s=this.sessions.get(target.sessionId)
    if(!s||s.revoked||!matches(s.binding,target))throw Error('SCOPE_DENIED')
    return s
  }

  /** 对照主进程刚取得的绑定、初始身份和本机当前目录，失败后不保留旧会话的交互能力。 */
  private verify(binding:TerminalBinding,s?:Session){
    if(intact(binding)&&(!s||(binding.path===s.binding.path&&binding.identity===s.binding.identity)))return
    this.revoke(binding.scopeId,binding.resourceId)
    throw Error('SOURCE_CHANGED')
  }

  /** 每个资源只有一个活动进程。明确结束后可重新打开，新进程有独立编号，旧输入不能复用。 */
  private open(cmd:Extract<TerminalCommand,{kind:'open'}>,binding:TerminalBinding){
    const old=this.latest(cmd)
    this.verify(binding,old)
    if(old&&old.view.status!=='ended')return snapshot(old)
    // 撤权后列表已不可见，但旧进程可能尚未退出。刚换绑到同资源时也要等退出回执，不能悄悄再开一个。
    if([...this.sessions.values()].some(s=>s.revoked&&matches(s.binding,cmd)))throw Error('REVISION_CONFLICT')
    // 只采用主进程刚核验过的绝对位置，不将用户上次手动切换的工作目录作为新起点。
    const {scopeId,resourceId,cols,rows}=cmd
    const view:TerminalView={scopeId,resourceId,cols,rows,initialPath:binding.path,status:'running',sessionId:randomUUID()}
    const s=this.start(view,binding)
    // 创建进程的间隙若目录被替换，不允许窗口拿到会话并立即写入。
    if(old)this.sessions.delete(old.view.sessionId)
    this.sessions.set(view.sessionId,s)
    this.verify(binding,s)
    return snapshot(s)
  }

  /** 保存不可变的初始绑定并关联该终端的输出与退出回执，返回仅当前主窗拥有的会话。 */
  private start(view:TerminalView,binding:TerminalBinding){
    const pty=spawnTerminal(this.owner.profile,view)
    // 先接收原生退出事件再暴露会话，确保打开后立即关闭、撤权时仍能追踪终止结果。
    let resolveExit!:()=>void
    const ended=new Promise<void>(resolve=>{resolveExit=resolve})
    const s:Session={view,binding:{...binding},pty,ended,sequence:0,output:'',truncated:false,revoked:false}
    pty.onData(data=>this.output(s,data))
    // 即使迟到退出也要释放实际会话占用；撤权仅取消展示权，不取消宿主等待。
    pty.onExit(({exitCode})=>{
      this.finish(s,exitCode)
      resolveExit()
    })
    return s
  }

  /** 只向运行中的原会话发送用户输入或行列变化。写失败不自动重试，避免命令执行两次。 */
  private interact(s:Session,cmd:Extract<TerminalCommand,{kind:'input'|'resize'}>):TerminalAnswer{
    if(s.view.status!=='running')throw Error('REVISION_CONFLICT')
    try{
      if(cmd.kind==='input')s.pty.write(cmd.data)
      else{
        // 保留成功送交原生终端的尺寸，供重新展开时还原布局。
        s.pty.resize(cmd.cols,cmd.rows)
        s.view.cols=cmd.cols
        s.view.rows=cmd.rows
      }
      return {session:{...s.view}}
    }catch{throw Error('TERMINAL_UNAVAILABLE')}
  }

  /** 回放仅占用有界内存，裁剪时避开 UTF-16 代理对中间位置。增量始终按原样传给当前订阅者。 */
  private output(s:Session,data:string){
    if(s.revoked||s.view.status==='ended')return
    s.output+=data
    if(s.output.length>limit){
      s.truncated=true
      s.output=s.output.slice(-limit).replace(/^[\uDC00-\uDFFF]/,'')
    }
    this.notify(s,data)
  }

  /** 本次终端只通知所属窗口。窗口正关闭时不把输出落盘，也不把它转交其他窗口或业务服务。 */
  private notify(s:Session,data?:string){
    if(s.revoked)return
    try{this.owner.emit({session:{...s.view},sequence:++s.sequence,data})}
    catch{/* 窗口恢复后通过会话快照补读。 */}
  }

  /** 终止请求仅发给本进程持有的伪终端。请求成功并不等于已退出，迟迟无回执时改为待核实。 */
  private stop(s:Session){
    if(s.view.status==='ended'||s.view.status==='stopping')return
    s.view.status='stopping'
    this.notify(s)
    s.timer=setTimeout(()=>this.uncertain(s),grace)
    try{s.pty.kill()}catch{this.uncertain(s)}
  }

  /** 超时或发送失败时保留会话，允许再次明确终止或接收迟到的真实退出通知。 */
  private uncertain(s:Session){
    clearTimeout(s.timer)
    if(s.view.status!=='stopping')return
    s.view.status='unknown'
    this.notify(s)
  }

  /** 以伪终端退出事件确认结束，系统未给出退出码时保留空值，撤权记录仅用于等待退出。 */
  private finish(s:Session,code:number){
    clearTimeout(s.timer)
    s.view.status='ended'
    if(Number.isInteger(code))s.view.exitCode=code
    if(s.revoked)this.sessions.delete(s.view.sessionId)
    else this.notify(s)
  }
}

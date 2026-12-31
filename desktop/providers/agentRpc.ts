import {spawn,type ChildProcess} from 'node:child_process'
import {isAbsolute,join} from 'node:path'
import {createInterface} from 'node:readline'
import {z} from 'zod'
import type {Client} from './cliSession'

export type Payload=Record<string,unknown>
const envelope=z.object({jsonrpc:z.literal('2.0').optional(),id:z.union([z.int(),z.string().min(1)]).optional(),method:z.string().min(1).optional(),
  params:z.record(z.string(),z.unknown()).optional(),result:z.unknown().optional(),error:z.unknown().optional()})
type Receiver=(method:string,params:Payload,request:boolean)=>unknown

export class ContextFullError extends Error {}

/** 仅返回固定文案。已投递但未取得原号终态的回合必须由生命周期层保留待核实。 */
export function channelError(submitted:boolean,reason:'protocol'|'spawn'|'pipe'|'timeout'|'stop'|'close'|'rejected') {
  const message={rejected:'客户端拒绝请求，请核对登录、模型或权限。',protocol:'客户端协议异常。',spawn:'无法启动客户端。',pipe:'客户端管道已断开。',
    timeout:'客户端响应超时。',stop:'未收到停止回执。',close:'客户端未在限时内关闭。'}[reason]
  return Object.assign(Error(message+(submitted?'执行结果待核实。':'本轮未发送。')),
    {code:submitted?'OUTCOME_UNKNOWN':'CLI_START',reason})
}

/** 将 error（unknown 客户端 RPC 错误）转成固定文案的 Error，仅白名单结构化超窗码允许恢复。 */
export function rpcFailure(error:unknown):Error {
  const fields=z.record(z.string(),z.unknown())
  const payload=fields.safeParse(error).data
  const data=fields.safeParse(payload?.data).data
  const codes=[payload?.code,data?.code,data?.type,data?.codexErrorInfo]
  if(codes.some(code=>code==='contextWindowExceeded'||code==='context_length_exceeded'||code==='context_window_exceeded'))
    return new ContextFullError('客户端上下文已满，请压缩或选择新会话。')
  return Error('客户端拒绝请求，请核对登录、模型、权限或新建会话。')
}

/** 回收尚未退出的 Windows child 及其子树。system 是检测时固定的系统目录，仅按本次子进程号操作，不匹配同名客户端。 */
async function stopWindows(child:ChildProcess,system:string|undefined) {
  if(!child.pid||!Number.isSafeInteger(child.pid)||child.pid<=0||child.exitCode!==null||child.signalCode!==null)return
  try {
    // 多路回报收尾时，同步等待系统工具会阻塞其他回执和卡片刷新。仍在本次原管道打开且活跃时立即启动一次，
    // 保持原句柄到系统工具退出，期间不再写入，不延迟重试进程号。其他任务无需等待此处的系统调用。
    if(system&&isAbsolute(system)&&system.toLowerCase()===process.env.SystemRoot?.toLowerCase()) {
      const tool=spawn(join(system,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{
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

/** 启动 client（已检测客户端），参数 args（string[]）由宿主固定，cwd（项目目录）由服务复核。
 * receive（协议事件回调）处理通知和反向请求。返回单进程 RPC 通道，失败会终止所有在途等待。 */
export function agentRpc(client:Client,args:string[],cwd:string,receive:Receiver) {
  const acp=client.engine!=='Codex'
  const child=(()=>{
    try {
      return spawn(client.file,args,{cwd,env:client.env,detached:process.platform!=='win32',windowsHide:true,
        shell:false,stdio:['pipe','pipe','ignore']})
    }catch {throw channelError(false,'spawn')}
  })()
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  const pending=new Map<number,{method:string;resolve:(result:Payload)=>void;reject:(error:Error)=>void;check:(result:Payload)=>void}>()
  const incoming=new Set<string|number>()
  let closed=false,next=1,submitted=false
  // 初始化（含启动应答）限 45 秒。回合中只有本次已核准的活动才续期。
  let deadline=setTimeout(()=>void close(channelError(submitted,'timeout')),45000)
  function progress() {
    if(closed)return
    clearTimeout(deadline)
    deadline=setTimeout(()=>void close(channelError(submitted,'timeout')),600000)
  }
  function stop(wait:boolean) {
    if(closed)return
    clearTimeout(deadline)
    if(wait)deadline=setTimeout(()=>void close(channelError(submitted,'stop')),1500)
    else void close(channelError(submitted,'stop'))
  }
  const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()))
  let fail!:(reason:Error)=>void
  const failure=new Promise<never>((_,reject)=>{fail=reject})
  // 启动阶段与运行阶段都要能观察断线，防止结束清理触发无接收方的拒绝。
  void failure.catch(()=>{})

  let cleanup:Promise<void>|undefined
  // exit 可能早于 stdout 的最后一批回执。后代一直持管时也不能等待整个静默期限。
  let drain:ReturnType<typeof setTimeout>|undefined
  child.once('exit',()=>{
    if(!closed)drain=setTimeout(()=>close(),1200)
  })
  /** 只回收本轮进程。拒绝在途请求后单独等待关闭，避免事件回调产生无人接收的拒绝。 */
  function close(reason:Error=channelError(submitted,'pipe')) {
    if(closed)return
    closed=true
    clearTimeout(drain)
    clearTimeout(deadline)
    lines.close()
    for(const waiter of pending.values())waiter.reject(reason)
    pending.clear()
    fail(reason)
    if(process.platform==='win32') {
      cleanup=stopWindows(child,client.env.SystemRoot).finally(()=>{
        child.stdin.destroy()
        child.stdout.destroy()
      })
      return
    }
    child.stdin.destroy()
    if(child.pid&&child.exitCode===null&&child.signalCode===null) {
      const group=-child.pid
      try {process.kill(group,'SIGTERM')}catch { /* 子进程已经结束。 */ }
      const timer=setTimeout(()=>{try {process.kill(group,'SIGKILL')}catch { /* 已回收。 */ }},1200)
      void exited.then(()=>clearTimeout(timer))
    }
  }
  /** 后代持管、系统回收无回报时也要结束本地等待，不把超时视为关闭成功。 */
  async function dispose() {
    close()
    let timer:ReturnType<typeof setTimeout>|undefined
    const timeout=new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{
        child.stdin.destroy()
        child.stdout.destroy()
        child.unref?.()
        reject(channelError(submitted,'close'))
      },4000)
    })
    try {await Promise.race([Promise.all([exited,cleanup]),timeout])}
    finally {clearTimeout(timer)}
  }
  /** 将 frame（协议对象）按行写入客户端，ACP 需要显式 JSON-RPC 版本。 */
  function send(frame:Payload) {
    if(closed)return
    try {child.stdin.write(JSON.stringify(acp?{jsonrpc:'2.0',...frame}:frame)+'\n')}
    catch {void close()}
  }
  /** 按编号匹配应答。readline 可在同一数据块内连读多行，onResult 在下一条通知前同步核对归属。 */
  function call(method:string,params:Payload,onResult?:(result:Payload)=>void):Promise<Payload> {
    if(closed)return failure
    const id=next++
    return new Promise((resolve,reject)=>{
      const owner=acp?'sessionId':'threadId'
      // 有些原生响应只含请求号。附带归属时必须与原请求一致，包括模式、模型和压缩回执。
      pending.set(id,{method,resolve,reject,check:reply=>{
        if(reply.error!=null||owner in params&&owner in reply&&reply[owner]!==params[owner])throw Error()
        onResult?.(reply)
      }})
      if(method==='turn/start'||method==='thread/compact/start'||method==='session/prompt')submitted=true
      send({id,method,params})
    })
  }
  lines.on('line',line=>{
    if(closed)return
    try {
      if(line.length>16*1024*1024)throw Error()
      const {id,method,params,result,error,jsonrpc}=envelope.parse(JSON.parse(line))
      if(acp&&jsonrpc!=='2.0')throw Error()
      if(method) {
        if(result!==undefined||error!==undefined)throw Error()
        // 通知同步校验，避免同块后续终态抢先结算。仅反向请求允许等待人工审批。
        if(id!==undefined) {
          if(incoming.has(id))throw Error()
          incoming.add(id)
        }
        const reply=receive(method,params??{},id!==undefined)
        if(id===undefined)return
        void Promise.resolve(reply).then(value=>{
          incoming.delete(id)
          if(value===undefined)send({id,error:{code:-32601,message:'Unsupported method'}})
          else send({id,result:value})
        }).catch(()=>close(channelError(submitted,'protocol')))
        return
      }
      if(typeof id!=='number')return
      const waiter=pending.get(id)
      if(!waiter)return
      if(params!==undefined||(error===undefined)===(result===undefined))throw Error()
      if(error!==undefined) {
        const rejection=rpcFailure(z.object({code:z.int()}).passthrough().parse(error))
        // 追加和中断的拒绝只属于控制请求，原回合仍须等待自己的终态。
        if(waiter.method==='turn/interrupt'||waiter.method==='turn/steer')waiter.reject(rejection)
        else close(!submitted&&rejection instanceof ContextFullError?rejection:channelError(submitted,'rejected'))
      } else {
        const reply=z.record(z.string(),z.unknown()).parse(result)
        waiter.check(reply)
        waiter.resolve(reply)
      }
      // 畸形回包也必须由 close 拒绝本次等待，解析成功后才移除。
      pending.delete(id)
    } catch {void close(channelError(submitted,'protocol'))}
  })
  child.on('error',()=>close(channelError(submitted,submitted?'pipe':'spawn')))
  child.once('close',()=>close())
  lines.on('error',()=>close())
  for(const pipe of [child.stdin,child.stdout]) {
    pipe.on('error',()=>close())
    pipe.once('close',()=>close())
  }
  lines.on('close',()=>close())
  return {call,send,dispose,failure,progress,stop}
}

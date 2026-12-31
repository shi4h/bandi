import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {z} from 'zod'
import type {Client} from './cliSession'

export type Payload=Record<string,unknown>
const envelope=z.object({id:z.union([z.number(),z.string()]).optional(),method:z.string().optional(),
  params:z.record(z.string(),z.unknown()).optional(),result:z.unknown().optional(),error:z.unknown().optional()})
type Receiver=(method:string,params:Payload,request:boolean)=>Promise<unknown>

export class ContextFullError extends Error {}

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

/** 启动 client（已检测客户端），参数 args（string[]）由宿主固定，cwd（项目目录）由服务复核。
 * receive（协议事件回调）处理通知和反向请求。返回单进程 RPC 通道，失败会终止所有在途等待。 */
export function agentRpc(client:Client,args:string[],cwd:string,receive:Receiver) {
  const acp=client.engine!=='Codex'
  const child=spawn(client.file,args,{cwd,env:client.env,detached:true,stdio:['pipe','pipe','ignore']})
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  const pending=new Map<number,{resolve:(result:Payload)=>void;reject:(error:Error)=>void;onResult?:(result:Payload)=>void}>()
  let closed=false,next=1
  const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()))
  let fail!:(reason:Error)=>void
  const failure=new Promise<never>((_,reject)=>{fail=reject})
  // 启动阶段与运行阶段都要能观察断线，防止结束清理触发无接收方的拒绝。
  void failure.catch(()=>{})

  /** 用 reason（Error，可选）结束本次进程组。只回收本轮拥有的进程，返回退出等待 Promise。 */
  function close(reason=Error('连接已断开，请核对已产生的改动。')) {
    if(closed)return exited
    closed=true
    lines.close()
    child.stdin.destroy()
    for(const waiter of pending.values())waiter.reject(reason)
    pending.clear()
    fail(reason)
    if(child.pid&&child.exitCode===null&&child.signalCode===null) {
      const group=-child.pid
      try {process.kill(group,'SIGTERM')}catch { /* 子进程已经结束。 */ }
      const timer=setTimeout(()=>{try {process.kill(group,'SIGKILL')}catch { /* 已回收。 */ }},1200)
      void exited.then(()=>clearTimeout(timer))
    }
    return exited
  }
  /** 将 frame（协议对象）按行写入客户端，ACP 需要显式 JSON-RPC 版本。 */
  function send(frame:Payload) {
    if(!closed)child.stdin.write(JSON.stringify(acp?{jsonrpc:'2.0',...frame}:frame)+'\n')
  }
  /** 按编号匹配应答。readline 可在同一数据块内连读多行，onResult 在下一条通知前同步核对归属。 */
  function call(method:string,params:Payload,onResult?:(result:Payload)=>void):Promise<Payload> {
    if(closed)return failure
    const id=next++
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject,onResult})
      send({id,method,params})
    })
  }
  lines.on('line',line=>{
    if(closed)return
    try {
      if(line.length>16*1024*1024)throw Error()
      const {id,method,params,result,error}=envelope.parse(JSON.parse(line))
      if(method) {
        // 反向请求等待人工审批期间要继续收取中断、工具和其他并发请求。
        void receive(method,params??{},id!==undefined).then(value=>{
          if(id===undefined)return
          if(value===undefined)send({id,error:{code:-32601,message:'Unsupported method'}})
          else send({id,result:value})
        }).catch(()=>close(Error('无法核实客户端事件或所属任务，已中止接收。')))
        return
      }
      if(typeof id!=='number')return
      const waiter=pending.get(id)
      if(!waiter)return
      if(error)waiter.reject(rpcFailure(error))
      else {
        const reply=z.record(z.string(),z.unknown()).parse(result??{})
        waiter.onResult?.(reply)
        waiter.resolve(reply)
      }
      // 畸形回包也必须由 close 拒绝本次等待，解析成功后才移除。
      pending.delete(id)
    } catch {void close(Error('客户端协议异常，请检查版本。'))}
  })
  child.on('error',()=>close(Error('无法启动客户端，请重新检测。')))
  child.stdin.on('error',()=>close())
  child.stdout.on('error',()=>close())
  lines.on('close',()=>close())
  return {call,send,close,failure}
}

import {createInterface} from 'node:readline'
import {z} from 'zod'
import type {Client} from './cliSession'
import {startCli} from './cliProcess'

export type Payload=Record<string,unknown>
const envelope=z.object({id:z.union([z.number(),z.string()]).optional(),method:z.string().optional(),
  params:z.record(z.string(),z.unknown()).optional(),result:z.unknown().optional(),error:z.unknown().optional()})
type Receiver=(method:string,params:Payload,request:boolean)=>Promise<unknown>

/** 启动 client（已检测客户端），参数 args（string[]）由宿主固定，cwd（项目目录）由服务复核。
 * receive（协议事件回调）处理通知和反向请求。返回单进程 RPC 通道，失败时终止等待并仅回收本次进程树。 */
export function agentRpc(client:Client,args:string[],cwd:string,receive:Receiver) {
  const acp=client.engine!=='Codex'
  const {child,exited,stop}=startCli(client,args,cwd)
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  const pending=new Map<number,{resolve:(result:Payload)=>void;reject:(error:Error)=>void;onResult?:(result:Payload)=>void}>()
  let closed=false,next=1
  let fail!:(reason:Error)=>void
  const failure=new Promise<never>((_,reject)=>{fail=reject})
  // 启动阶段与运行阶段都要能观察断线，防止结束清理触发无接收方的拒绝。
  void failure.catch(()=>{})

  /** 用 reason（Error，可选）拒绝在途等待，返回本轮关闭承诺。Windows 不支持负进程号，须在断管前按平台回收。 */
  function close(reason=Error('连接已断开，请核对已产生的改动。')) {
    if(closed)return exited
    closed=true
    lines.close()
    stop()
    for(const waiter of pending.values())waiter.reject(reason)
    pending.clear()
    fail(reason)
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
      if(error)waiter.reject(Error('客户端拒绝请求，请核对登录、模型、权限或新建会话。'))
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

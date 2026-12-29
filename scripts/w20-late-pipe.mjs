import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {isDeepStrictEqual} from 'node:util'
import {channel} from './project-channel.mjs'

/** 仅在仍打开的原管道写一份原帧。没有成功写回调、对端自然结束或收到任意回执时都不能作为拒收观察。 */
async function deliver(socket,host,frame){
  const data=JSON.stringify(frame)+'\n'
  const size=Buffer.byteLength(data)
  assert.ok(size<=2048&&!socket.destroyed&&!socket.readableEnded&&!socket.writableEnded)
  const before=socket.bytesWritten,received=socket.bytesRead
  // 先订阅 EOF，再启动唯一一次写入。普通 write 只表示交给缓冲区，不能把已断管后的丢弃计为交接。
  const end=once(socket,'end',{signal:AbortSignal.timeout(6000)})
  const sent=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('WRITE_TIMEOUT')),5000)
    socket.write(data,error=>{
      clearTimeout(timer)
      if(error)reject(Error('WRITE_FAILED'))
      else resolve()
    })
  })
  // 既查原解析器确实到末尾，也查没有任何新增入站字节。服务不会返回拒绝码，不能从 EOF 推断其内部原因。
  const [answer]=await Promise.all([host.read(2048,6000,true),sent,end])
  assert.ok(answer===null&&socket.readableEnded&&socket.bytesRead===received&&socket.bytesWritten===before+size)
}

/** 只将同一题号、预留和原生关联的有效表头答复封装为一次性交接。错题、错列或提前结束一律终止。 */
function prepared(socket,host,proof,frame,deadline){
  const answer={case:proof.case,columns:['姓名','房间','电话'],test:'columns'}
  assert.ok(isDeepStrictEqual(frame,{...proof,answer}))
  let used=false
  const current=()=>!socket.destroyed&&!socket.readableEnded&&!socket.writableEnded&&performance.now()<deadline
  assert.ok(current())
  // 响应到达本机后，由上层先经原窗确认停止。首次交接即消耗此闭包，即便写失败也不允许重发。
  return async()=>{
    assert.ok(!used&&current())
    used=true
    await deliver(socket,host,frame)
  }
}

/** 一次性 p1 原始握手，确认本路预留和三份原生关联。控制器只在原任务已启动并通过观察后才准许真实投递。 */
async function reserve(socket,host,control,onStarted){
  const request=await control.read(2048,180000)
  assert.ok(Object.keys(request).length===1&&typeof request.case==='string'&&/^W17-[0-9a-f]{16}$/.test(request.case))
  // 专用服务收题后 110 秒断开，只允许在此之前留足回收时间。超时不能让失联兜底被当作拒收。
  const deadline=performance.now()+95000
  host.write(request)
  const initial=await host.read()
  assert.ok(Object.keys(initial).length===1&&typeof initial.reserved==='string'&&/^[a-f0-9-]{36}$/.test(initial.reserved))
  control.write(initial)
  const proof=await control.read()
  assert.ok(isDeepStrictEqual(proof,{...request,attemptId:initial.reserved,links:proof.links}))
  assert.deepEqual(Object.keys(proof.links).sort(),['installation','thread','turn'])
  const values=Object.values(proof.links)
  assert.ok(new Set(values).size===3&&values.every(value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)))
  // 原服务仍完整校验题号、关联、注册实例和当次许可。外层只做附加拒绝，不生成或代签任何字段。
  host.write(proof)
  const permitted=await host.read()
  assert.deepEqual(permitted,{permitted:true})
  await onStarted(initial.reserved)
  assert.ok(!socket.destroyed&&performance.now()<deadline)
  control.write(permitted)
  return prepared(socket,host,proof,await control.read(),deadline)
}

/** 先监听后启动，限定本轮随机名称的 0 号管道。复用原单行通道，另保留 Socket 用于观测首次写完及被动关闭。 */
export async function listenLate(){
  const name=randomBytes(24).toString('hex'),nonce=randomBytes(24).toString('hex')
  const server=createServer()
  server.maxConnections=1
  server.listen('\\\\.\\pipe\\bandi-'+name+'-0')
  await once(server,'listening')
  let socket,used=false,closed=false
  const connected=once(server,'connection',{signal:AbortSignal.timeout(30000)}).then(([client])=>{
    // 一旦首个连接到达便停止接受新连接。重开无权领取新的握手或重建服务。
    socket=client
    if(server.listening)server.close()
    client.on('error',()=>client.destroy())
    if(closed)client.destroy()
    return channel(client,client)
  })
  connected.catch(()=>{})
  return {
    project:name+'.'+nonce,
    /** 当且仅当首窗和个人范围确认完毕，才消耗一次握手并向上层返回唯一提议的交接函数。 */
    async wait(control,onStarted){
      assert.ok(!closed&&!used)
      used=true
      const host=await connected
      assert.ok(isDeepStrictEqual(await host.read(),{hello:nonce}))
      control.write({begin:true,mode:'w20-late',installed:true})
      return reserve(socket,host,control,onStarted)
    },
    /** 只在本轮已有观察结论或异常后收尾。主动断开不产生任何可验收的 EOF。 */
    close(){
      closed=true
      if(server.listening)server.close()
      socket?.destroy()
    }
  }
}

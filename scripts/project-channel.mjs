import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {createServer} from 'node:net'
import {createInterface} from 'node:readline'
import {once} from 'node:events'

/** 仅与上级控制器和本机一次性服务收发单行对象。严格核对编码，拒绝重复键及未知长度的控制消息。 */
export function channel(input,output) {
  const lines=createInterface({input,crlfDelay:Infinity,terminal:false})
  const iterator=lines[Symbol.asyncIterator]()
  /** 核对单帧长度与等待时间。仅手动工作台尚未发起项目时允许管道先到末尾，所有已受理步骤均须有回执。 */
  async function read(limit=2048,wait=105000,allowEnd=false) {
    let timer
    try {
      // 仅手动入口等待首次点击允许无期限，关闭管道仍立即结束。投递后的阶段继续限时。
      const timeout=new Promise((_,reject)=>{if(wait)timer=setTimeout(()=>reject(Error('OUTCOME_UNKNOWN')),wait)})
      const {done,value}=await Promise.race([iterator.next(),timeout])
      // 本人只用问答就退出时，项目没有首帧。区分正常结束和非法帧，避免用退出耗时猜测是否受理。
      if(done&&allowEnd===true)return null
      assert.ok(!done&&typeof value==='string'&&Buffer.byteLength(value)<=limit)
      const row=JSON.parse(value)
      assert.ok(row&&typeof row==='object'&&!Array.isArray(row)&&JSON.stringify(row)===value)
      return row
    } finally {clearTimeout(timer)}
  }
  /** 一条消息只用于当前通道，业务结果额外由原步骤核对，输出中不包含任何本机程序或配置。 */
  function write(value) {
    assert.ok(!output.destroyed&&!output.writableEnded)
    output.write(JSON.stringify(value)+'\n')
  }
  return {read,write,close:()=>lines.close()}
}

/** 新建一次性命名管道，只接受新服务连接。独立随机握手避免同机误连的其他窗口得到题号或投递事实。 */
export async function listen(group) {
  const name=group?.name??randomBytes(24).toString('hex'),nonce=group?.nonce??randomBytes(24).toString('hex')
  const suffix=group?'-'+group.index:''
  // 每个只读任务有独立管道，范围由本进程生成，不能让窗口自行指定接收者。
  if(group)assert.ok(/^[a-f0-9]{48}$/.test(name)&&/^[a-f0-9]{48}$/.test(nonce)&&/^[0-3]$/.test(group.index))
  return listenOnce({name,nonce,suffix})
}

/** 只接受启动器刚为本批桌面签发的同一名称及随机号。编号通道仅供并发夹具，个人工作区绝不复用。 */
export function listenDesk(address) {
  const match=/^desk:([0-9a-f]{48})\.([0-9a-f]{48})$/.exec(address)
  assert.ok(match&&match[1]!==match[2])
  return listenOnce({name:match[1],nonce:match[2],suffix:''})
}

/** 建立一次性的命名管道，先监听后开窗。至多接入一条服务连接，收尾重复调用无效。 */
async function listenOnce({name,nonce,suffix}) {
  const server=createServer()
  let socket
  server.maxConnections=1
  server.listen('\\\\.\\pipe\\bandi-'+name+suffix)
  await once(server,'listening')
  const connected=once(server,'connection',{signal:AbortSignal.timeout(30000)}).then(([client])=>{
    socket=client
    client.on('error',()=>client.destroy())
    return channel(client,client)
  })
  // 先登记错误处理，防止构建异常时留下未被等待的超时拒绝。
  connected.catch(()=>{})
  // 主动断线与常规收尾都需要释放同一管道，二次收尾不得再关闭另一轮服务。
  let closed=false
  function close() {
    if(closed)return
    closed=true
    socket?.destroy()
    server.close()
  }
  return {project:name+'.'+nonce,nonce,connected,close}
}

/** 只在原窗主动交接后转发单次二版。每次客户端核权均由原服务答复，断管不得代答或继续下一项。 */
export async function relayReview(control,host,review) {
  const {attemptId}=review
  assert.ok(typeof attemptId==='string'&&/^[a-f0-9-]{36}$/.test(attemptId))
  control.write({manualReview:review})
  // 同一正式收件前增加两次独立配置挑战。只为三段各保留原核权帧预算，不延长服务期限，不增加外发。
  for(let sequence=1;sequence<=1536;sequence++) {
    const signal=await control.read()
    if(Object.hasOwn(signal,'opinion')) {
      // 一次正式收件必须经过本次核权。服务返回已复核也不能等价为用户已解决、提交或签收。
      assert.ok(sequence>1&&Object.keys(signal).length===1&&signal.opinion?.attemptId===attemptId)
      host.write(signal)
      const result=await host.read()
      assert.ok(['reviewed','rejected','authentication_required','unknown','denied'].includes(result.status))
      return result.status
    }
    // 序号不能跳跃或重用，失败直接关闭当前控制器，不尝试恢复已消耗的许可。
    assert.deepEqual(signal,{check:attemptId,sequence})
    host.write(signal)
    const answer=await host.read()
    assert.deepEqual(answer,{eligible:true,sequence})
    control.write(answer)
  }
  throw Error('OUTCOME_UNKNOWN')
}

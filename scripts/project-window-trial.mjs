import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,mkdirSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {fixture} from './org-fixture.mjs'
import {witness} from './auth-proof.mjs'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {decideProject} from './project-window.mjs'
import {prepareLoginChange,verifyLoginChange} from './project-login-window.mjs'
import {confirmProposal,openProposal,waitForDecision,leaveProposal} from './project-manual.mjs'

const widths={'deny-write':1024,'deny-command':1280,'allow-command':1440,'login-change':1280}
const handoffs={'delivery-1024':1024,'delivery-1280':1280,'delivery-1440':1440,'drift-1440':1440}
let phase='prepare'

/** 仅与上级控制器和本机一次性服务收发单行对象。严格核对编码，拒绝重复键及未知长度的控制消息。 */
function channel(input,output) {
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
  function write(value) {output.write(JSON.stringify(value)+'\n')}
  return {read,write,close:()=>lines.close()}
}

/** 新建一次性命名管道，只接受新服务连接。独立随机握手避免同机误连的其他窗口得到题号或投递事实。 */
async function listen(group) {
  const name=group?.name??randomBytes(24).toString('hex'),nonce=group?.nonce??randomBytes(24).toString('hex')
  const suffix=group?'-'+group.index:''
  // 每个只读任务有独立管道，范围由本进程生成，不能让窗口自行指定接收者。
  if(group)assert.ok(/^[a-f0-9]{48}$/.test(name)&&/^[a-f0-9]{48}$/.test(nonce)&&/^[0-3]$/.test(group.index))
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

/** 每个原生回合均须核对新预留。控制器确认本次投递后才交给服务，首轮和追加分开匹配结束通知。 */
async function relay(control,host,kind) {
  const reserved=await host.read()
  assert.match(reserved.reserved,/^[0-9a-f-]{36}$/)
  control.write({reserved:reserved.reserved})
  // 外部只看到不含业务资料的尝试号。上级必须收到原宿主明确允许，才能发出当前题的两条消息。
  phase='permit'
  host.write(await control.read())
  assert.deepEqual(await host.read(),{permitted:true})
  control.write({permitted:true})
  phase='candidate'
  host.write(await control.read())
  assert.deepEqual(await host.read(),{[kind]:true})
}

/** 登录任务先有真实写入且测试尚未授权。接收补充只允许新回合，独立的确认动作经原分工服务核实。 */
async function login(control,host,ui,output) {
  phase='write'
  const before=await prepareLoginChange({ui,output})
  phase='pause'
  control.write({pending:true})
  host.write(await control.read())
  await relay(control,host,'received')
  // 用户确认由专用测试程序模拟，不能让外部答复自行发布新版。确认后复查 A 原卡和 B 原卡。
  phase='confirm'
  host.write({confirm:true})
  const {revision}=await host.read()
  assert.ok(revision.version===2&&revision.ordersUnchanged&&revision.checks.length===6)
  phase='inspect'
  const after=await verifyLoginChange({ui,output})
  return {before,after,revision}
}

/** 二版完整归属只在本机流转一次。后续在途核查仅传本次尝试与连续序号，不能夹带下一笔审批或资料。 */
async function review(control,host) {
  phase='handoff'
  const row=await host.read(4096)
  assert.deepEqual(Object.keys(row),['review'])
  const {attemptId}=row.review
  assert.match(attemptId,/^[0-9a-f-]{36}$/)
  control.write(row)
  for (let sequence=1;sequence<=512;sequence++) {
    const signal=await control.read()
    if (Object.hasOwn(signal,'opinion')) {
      assert.ok(sequence>1&&Object.keys(signal).length===1&&signal.opinion.attemptId===attemptId)
      host.write(signal)
      assert.deepEqual(await host.read(),{status:'reviewed'})
      phase='acceptance'
      return
    }
    // 由原任务服务确认档案、身份、审批和当前文件仍对应同一预留，失效即停止。
    assert.deepEqual(signal,{check:attemptId,sequence})
    host.write(signal)
    const answer=await host.read()
    assert.deepEqual(answer,{eligible:true,sequence})
    control.write(answer)
  }
  throw Error('OUTCOME_UNKNOWN')
}

/** 双仓包只做一次明确的全允许流程。drift 为布尔时走完整交付，目录包 command 只验打包后审批命令。 */
async function delivery(control,host,ui,output,drift) {
  const {deliverProject,deliverDrift}=await import('./project-delivery-window.mjs')
  phase='decision'
  const evidence=await decideProject({ui,output,scenario:'allow-command',delivery:true})
  phase='settle'
  host.write({verify:true})
  const settled=await host.read()
  assert.deepEqual(settled,{settled:'done'})
  // 本机合成提议只能核对打包后真实写入与命令，不接收独立复核意见、不产生已验收回执。
  if(drift==='command'&&process.env.BANDI_WIN_ACCEPTANCE==='stage')return {evidence,...settled}
  assert.equal(typeof drift,'boolean')
  // 不能在开发完成后直接发送二版。窗口还须先明确退回、补足虚构用例、重新测试、决定本次交接。
  phase='edition'
  const deliver=drift?deliverDrift:deliverProject
  const delivered=await deliver({ui,output,review:()=>review(control,host)})
  assert.equal(phase,'acceptance')
  return {evidence,...settled,delivered}
}

/** 明确选择定稿前没有任务。问答的本次许可和收件分别核对，不能以接收成功直接触发开发步骤。 */
async function selectMessage(control,host) {
  phase='selection'
  // 固定问答、许可和定稿各一来一回。另一次用户选择只传题号，不接受任意目标或方案。
  for (let step=0;step<3;step++) {
    control.write(await host.read())
    host.write(await control.read())
  }
  const choice=await host.read()
  assert.deepEqual(Object.keys(choice),['proof'])
  control.write(choice)
  assert.deepEqual(await control.read(),{proceed:true})
  host.write({proceed:true})
  phase='reserve'
}

/** 只允许固定的虚构场景。手动试用只定位原步骤，其他场景由测试驱动点击并单独标记。 */
async function trial(control) {
  const input=await control.read(),{scenario,case:caseId}=input
  if(process.env.BANDI_WIN_ACCEPTANCE) {
    // 实装与目录预演均从受限打包入口打开。安装核验失败后绝不能改由开发程序代跑。
    phase='workbench'
    const {acceptWindow}=await import('./win-accept-window.mjs')
    return acceptWindow({control,input,listen,delivery})
  }
  if(scenario==='workbench'&&process.env.BANDI_CODEX_RUNTIME){
    phase='workbench'
    const {workbenchWindow}=await import('./workbench-window.mjs')
    const pipe=await listen()
    try{return await workbenchWindow({control,input,pipe,delivery})}
    finally{pipe.close()}
  }
  const selected=Object.hasOwn(input,'question')
  assert.deepEqual(input,{scenario,case:caseId,...(selected?{question:input.question}:{})})
  const combined=typeof scenario==='string'&&Object.hasOwn(handoffs,scenario)
  if (selected) assert.ok(combined&&typeof input.question==='string'&&/^W17-Q-[a-f0-9]{16}$/.test(input.question))
  // 本人操作必须独占原表头场景，不能带入选中问答、登录追加或二版交接。
  const manual=scenario==='manual'
  assert.ok(manual||combined||typeof scenario==='string'&&Object.hasOwn(widths,scenario))
  assert.ok(typeof caseId==='string'&&/^W17-[a-f0-9]{16}$/.test(caseId))
  // 取证根必须是本次全新临时位置。控制器只能选择场景，不能让本机程序接收任意路径。
  const output=join(tmpdir(),'evidence-'+caseId)
  assert.ok(!existsSync(output))
  mkdirSync(output)
  const pipe=await listen()
  let data,outcome
  try {
    phase='fixture'
    data=await fixture({approval:true,delivery:combined,plugins:manual?[]:[witness()],project:pipe.project})
    const ui=await attach(data,manual?1280:combined?handoffs[scenario]:widths[scenario])
    // 控制器只认本次全新服务的随机握手，不允许既有窗口复用同一题。
    phase='reserve'
    const host=await pipe.connected
    const changing=scenario==='login-change'
    assert.deepEqual(await host.read(),{hello:pipe.nonce})
    // 手动演练先核对单题接收方和范围，取消时连本地步骤也不预留，不能转入自动审批。
    if (manual&&!await confirmProposal(ui)) {
      outcome='canceled'
      return {canceled:true}
    }
    // 许可先由工作台核实，提议回执只产生待核对操作，不代表本人已允许写入。
    host.write({case:caseId,login:changing,...(combined?{delivery:true}:{}),...(selected?{question:input.question}:{})})
    if (selected) await selectMessage(control,host)
    await relay(control,host,'offered')
    if (combined) return await delivery(control,host,ui,output,scenario==='drift-1440')
    if (changing) return await login(control,host,ui,output)
    // 操作核对内再次验证窗口、程序参数、目录及文件前后态。只在真实账本可核对后请求结算。
    phase='decision'
    const expires=performance.now()+100000
    if (manual) await openProposal(ui)
    const evidence=manual?undefined:await decideProject({ui,output,scenario})
    // 演练和手动均读同一本次审批库。用户提前关窗或操作失联时，不发送核实成功或完成命令。
    const expected=await waitForDecision(ui,expires)
    if (!manual) assert.equal(expected,scenario==='allow-command'?'done':'stopped')
    // 只提交核实请求。最终判定来自服务，不能随同请求指定结算结果。
    phase='settle'
    host.write({verify:true})
    const settled=await host.read()
    assert.deepEqual(settled,{settled:expected})
    outcome=expected
    return manual?settled:{evidence,...settled}
  } finally {
    pipe.close()
    // 手动试用保留原应用的退出核对，避免测试脚本代为确认并丢弃未保存的草稿。
    if (data&&manual) await leaveProposal(data.app,outcome)
    else if (data) await finishFiles(data)
  }
}

const control=channel(process.stdin,process.stdout)
try {
  control.write(await trial(control))
} catch (error) {
  // 不能输出断言正文，尤其是命名管道、窗口路径或上级投递内容。
  const line=Number(/project-(?:(?:(?:login|delivery)-)?window(?:-trial)?|manual)\.mjs:(\d+)/.exec(error?.stack??'')?.[1]??0)
  // 同窗实测只输出本仓代码行号，避免把系统路径和页面正文加入联调日志。
  const at=Number(/workbench-window\.mjs:(\d+)/.exec(error?.stack??'')?.[1]??0)
  const win=Number(/win-accept-[\w-]+\.mjs:(\d+)/.exec(error?.stack??'')?.[1]??0)
  // 只记录白名单脚本的首个失败位置和固定错误枚举，不输出断言或底层诊断中的路径与资料。
  const source=error?.cause?.stack??error?.stack??''
  const point=/(win-accept-(?:parallel|panel|ime|metrics|window|basic|drift|checkout|expiry)|win-(?:input|window|terminal|trial-navigation)|workbench-window|live-window|project-window-trial)\.mjs:(\d+)/.exec(source)
  const token=/^(IME_[A-Z]+|ERR_ASSERTION|TimeoutError)$/
  const reason=token.test(error?.message)?error.message:token.test(error?.name)?error.name:'CHECK'
  if(process.env.BANDI_WIN_ACCEPTANCE&&point)control.write({failed:phase,line:Number(point[2]),point:point[1],reason})
  else control.write({failed:phase,line:line||at||win})
  process.exitCode=1
} finally {
  control.close()
  process.stdin.pause()
}

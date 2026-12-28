import assert from 'node:assert/strict'
import {persistedDraft} from './win-accept-draft.mjs'
import {setTimeout as delay} from 'node:timers/promises'

/** 由当前应用枚举自己的进程。只传角色和计数，不查系统命令行，也不读取其他窗口或进程的资料。 */
async function metrics(app) {
  return app.evaluate(({app})=>app.getAppMetrics().map(({type,name,serviceName,cpu,memory})=>({
    role:name==='班底本地服务'?'本地服务':serviceName==='network.mojom.NetworkService'?'网络服务':type,
    cpuPercent:cpu.percentCPUUsage,workingSetKiB:memory.workingSetSize,peakKiB:memory.peakWorkingSetSize
  })))
}

/** 空闲与真实工作使用同一间隔，首读预热。运行中遗失服务或 CPU 非法值保留标记，不用零覆盖异常。 */
export async function measureApplication(app,now) {
  const samples=[]
  await metrics(app)
  let previous=now(),running=true
  async function record() {
    while(running) {
      await delay(100)
      if(!running)return
      const processes=await metrics(app)
      const atMs=now()
      const complete=['Browser','Tab','本地服务'].every(role=>processes.some(proc=>proc.role===role))
      // 快照只统计可核实的进程。相邻间隔取本机实测，两组近时点相加另记最大时间差。
      const valid=complete&&processes.every(p=>p.workingSetKiB>0&&Number.isFinite(p.cpuPercent)&&p.cpuPercent>=0)
      samples.push({atMs,intervalMs:atMs-previous,processes,valid})
      previous=atMs
    }
  }
  const task=record()
  task.catch(()=>{})
  return async()=>{
    running=false
    await task
    return samples
  }
}

/** 在当前主会话原稿做一次合成输入，不切换工作或触发发送。提交与防抖落账分别计时，原生候选另验。 */
export async function typing(ui,now) {
  const {page,field}=ui
  const draft=field('草稿')
  assert.equal(await draft.inputValue(),'')
  await draft.focus()
  const session=await page.context().newCDPSession(page)
  const text='虚构表头核对'
  const start=now()
  try {
    // 首字含预编辑与提交，后续逐字提交并回读。整段一次写入只能说明最终值，无法反映各次交互的延迟。
    const keysMs=[]
    let read=start
    await session.send('Input.imeSetComposition',{text:'xu',selectionStart:2,selectionEnd:2})
    for(const [i,letter] of [...text].entries()){
      await session.send('Input.insertText',{text:letter})
      assert.equal(await draft.inputValue(),text.slice(0,i+1))
      const at=now()
      keysMs.push(at-read)
      read=at
    }
    // 若只等已同步，旧提示可能抢先命中。先看本轮尚未保存，再等本次防抖完成，不刷新或补填。
    const dirty=await page.getByText('尚未保存',{exact:true}).isVisible()
    assert.ok(dirty)
    await page.getByText('草稿已同步',{exact:true}).waitFor({timeout:6000})
    const saved=now()
    const focused=await draft.evaluate(node=>node===document.activeElement&&document.hasFocus())
    const retained=await draft.inputValue()===text
    // 回读原草稿并核实没有新增问答或发送资格，避免服务刷新造成假同步。
    const unsent=await page.evaluate(()=>!document.querySelector('main.chat .history article')&&
      document.querySelector('main.chat button[aria-label="发送"]')?.disabled===true)
    assert.ok(focused&&retained&&unsent)
    // 查库在截取界面计时后，不能把二次核验耗时计入输入回读或前端同步提示。
    await persistedDraft(ui,text)
    return {startMs:start,readMs:read-start,savedMs:saved-start,firstMs:keysMs[0],keysMs,retained,focused,unsent,
      synthetic:true,dirty,persisted:true}
  } finally {await session.detach()}
}

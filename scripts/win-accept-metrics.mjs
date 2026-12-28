import assert from 'node:assert/strict'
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
export async function typing({page,field},now) {
  const draft=field('草稿')
  assert.equal(await draft.inputValue(),'')
  await draft.focus()
  const session=await page.context().newCDPSession(page)
  const text='虚构表头核对'
  const start=now()
  try {
    await session.send('Input.imeSetComposition',{text:'xugou',selectionStart:5,selectionEnd:5})
    await session.send('Input.insertText',{text})
    assert.equal(await draft.inputValue(),text)
    const read=now()
    // 不主动刷新，不补填。只读回本次原稿，待同步提示和原收件人均须保持。
    await page.getByText('草稿已同步',{exact:true}).waitFor({timeout:6000})
    const saved=now()
    assert.ok(await draft.evaluate(node=>node===document.activeElement))
    assert.equal(await draft.inputValue(),text)
    return {startMs:start,readMs:read-start,savedMs:saved-start,synthetic:true}
  } finally {await session.detach()}
}

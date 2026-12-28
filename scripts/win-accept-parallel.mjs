import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {finishFiles} from './file-window.mjs'
import {recipient} from './win-input.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {measureApplication,typing} from './win-accept-metrics.mjs'
import {observeInput} from './win-accept-ime.mjs'

/** 主会话加载时固定全部任务号，后续回报不能靠名称相同或新建卡片替代原任务。 */
async function cards(page,count) {
  const all=page.locator('main.chat .leadTask[data-task-id]')
  await page.waitForFunction(n=>document.querySelectorAll('main.chat .leadTask[data-task-id]').length===n,count)
  const tasks=[]
  for(let index=0;index<count;index++) {
    const name='只读核对表头 '+String(index+1).padStart(2,'0')
    const card=all.filter({has:page.getByRole('heading',{name,exact:true})})
    const id=await card.getAttribute('data-task-id')
    assert.ok(id&&!tasks.some(item=>item.id===id))
    tasks.push({id,card,stage:0})
  }
  return tasks
}

/** 从服务只读队列与首次固定的卡逐项比对。在途和终态均要求一次启动、一次额度、无模拟事件。 */
async function checkQueue(ui,tasks,done) {
  const counts=await ui.page.evaluate(async({ids,done})=>{
    const requestId=crypto.randomUUID()
    const answer=await window.organization({op:'queue',requestId,command:{kind:'list'}})
    if(answer.error||answer.requestId!==requestId||!answer.queue)throw Error('队列不可用')
    const {groups,events,capacity,occupied}=answer.queue.view
    // 每一组都须归于不同的原任务与原任职，且不可从页面用合成回执确认结束。
    const matching=ids.every(id=>{
      const group=groups.find(item=>item.taskId===id)
      const row=group?.rows[0]
      return group?.rows.length===1&&row.attempts===1&&!row.signals.length&&row.status===(done?'已完成':'执行中')&&
        group.budget.limit===1&&group.budget.held===0&&group.budget.used===1&&(!done||row.reason.includes('未写入、未运行命令'))
    })
    const number=label=>events.filter(event=>event.label===label).length
    return {tasks:groups.length,capacity,occupied,matching,started:number('只读核对已启动'),done:number('只读提议已核对'),
      simulated:events.filter(event=>event.label.includes('模拟')).length}
  },{ids:tasks.map(task=>task.id),done})
  const n=tasks.length
  assert.deepEqual(counts,{tasks:n,capacity:n,occupied:done?0:n,matching:true,started:n,done:done?n:0,simulated:0})
  return counts
}

/** 只从当前角色的管道转交一个工序，等待原卡显示后再确认前端已收。不存在跨路共享的答复或自动重试。 */
async function transfer({control,tasks,hosts,now,timing},packet) {
  const {index,...row}=packet
  assert.ok(Number.isInteger(index)&&index>=0&&index<tasks.length)
  const task=tasks[index],host=hosts[index],at=now()
  assert.ok(task.stage<3)
  host.write(row)
  const response=await host.read()
  if(task.stage===0){
    assert.match(response.reserved,/^[a-f0-9-]{36}$/)
    task.queueMs=at
    task.reservedMs=now()
  }else if(task.stage===1){
    assert.deepEqual(response,{permitted:true})
    task.startedMs=now()
  }else{
    // 只能根据服务确认后的回报判断到达时间。不刷新页面或切换会话，防止错把手动重读当作实时更新。
    assert.deepEqual(response,{settled:'done'})
    await task.card.getByText('当前步骤　核对列顺序 · 已完成',{exact:true}).waitFor()
    const shownMs=now()
    timing.push({index,queueMs:task.queueMs,reservedMs:task.reservedMs,startedMs:task.startedMs,
      answerMs:at,shownMs,visibleMs:shownMs-at})
  }
  task.stage++
  return {index,...response}
}

/** 等齐原窗口领票才放行外部请求，零任务不摸程序或注册实例。外发与响应以 Python 端单调计时判定。 */
async function exercise(context,action) {
  const {tasks,control,ui,now}=context
  const length=tasks.length
  let running,keyboard
  if(!length) {
    running=await checkQueue(ui,tasks,false)
    keyboard=typing(ui,now)
    keyboard.catch(()=>{})
    await delay(3600)
  }
  for(let i=0;i<length*3;i++) {
    const response=await transfer(context,await control.read())
    // 任务原卡已显示并与服务回执一致时才观察候选；两份回执分别取样后才应答，禁止抓两个最终快照替代。
    if(response.settled==='done')await action?.reported?.()
    if(!running&&tasks.every(task=>task.stage===2)){
      // 在最后一份许可返回前，实窗和队列都应同时持有全部名额。该等待与 HTTP 计时分开。
      await Promise.all(tasks.map(task=>task.card.getByText('当前步骤　核对列顺序 · 执行中',{exact:true}).waitFor()))
      running=await checkQueue(ui,tasks,false)
      // 预检期间提前选词或切窗会使候选观察失效。放行最后一路前复核，失败时其余路仍在本机等齐。
      if(action)await action.assertComposing()
      else {
        keyboard=delay(250).then(()=>typing(ui,now))
        keyboard.catch(()=>{})
      }
    }
    control.write(response)
  }
  assert.deepEqual(await control.read(),{finish:true})
  const complete=await checkQueue(ui,tasks,true)
  const input=action?await action.finish():await keyboard
  return {running,complete,input}
}

/** 先装配所有独立管道，后开同一主窗。只在本轮严格通过的窗口关闭后才向上级交付脱敏报告。 */
export async function parallelWindow({control,input,listen,launch}) {
  const {count,mode}=input
  assert.deepEqual(input,{scenario:'parallel',count,mode})
  // 合成预编辑可以单独对照真实两路。只有 ime 接受本人操作，不能从是否实传倒推输入来源。
  const composition=count===2&&['ime','compose','compose-live','native','native-offline'].includes(mode)
  assert.ok([0,1,2,4].includes(count)&&(['load','probe'].includes(mode)||composition))
  const name=randomBytes(24).toString('hex'),nonce=randomBytes(24).toString('hex'),pipes=[]
  let ui,monitor,action,stop
  try {
    for(let index=0;index<count;index++)pipes.push(await listen({name,nonce,index}))
    ui=await launch({mode:'p'+count,channel:name+'.'+nonce})
    const {page}=ui
    page.setDefaultTimeout(10000)
    monitor=watchMainWindow(ui)
    await ui.field('草稿').waitFor()
    const launchMs=Math.round(performance.now()-ui.at)
    await resize(ui,1280)
    await recipient(page)
    // 不能在操作系统输入前先发题。只有原主会话目标就绪且预编辑已经开始时才交还启动许可。
    const tasks=await cards(page,count)
    const hosts=await Promise.all(pipes.map(pipe=>pipe.connected))
    for(const host of hosts)assert.deepEqual(await host.read(),{hello:nonce})
    if(composition){
      action=await observeInput(ui,mode)
      control.write({waiting:true})
      assert.deepEqual(await control.read(),{observe:true})
      await action.ready()
    }
    // 冷启动后立刻缩放的首个间隔曾出现负 CPU 读数。三档均沿用实窗预热一秒，随后另取基线。
    // 启动至草稿可见仍按原起点计时。预热不占用名额，不提前触发任何客户端或外部投递。
    if(mode==='load'){
      await ui.app.evaluate(({app})=>app.getAppMetrics().length)
      await delay(1000)
    }
    control.write({ready:true,count})
    assert.deepEqual(await control.read(),{measure:true})
    const start=performance.now(),now=()=>Math.round(performance.now()-start)
    control.write({measuring:true})
    // 取样以握手为共同起点。后续轮询不进入传输管道，不会给任务增加额外调用。
    stop=await measureApplication(ui.app,now)
    const timing=[]
    const checked=await exercise({ui,control,tasks,hosts,now,timing},action)
    const samples=await stop()
    stop=undefined
    await recipient(page)
    assert.deepEqual(ui.errors,[])
    // 真人输入不采集键值或截取未经核实的草稿。合成与负载组只保留当前虚构主会话。
    if(!action)await page.screenshot({path:join(tmpdir(),'只读回报-1280.png'),scale:'css',
      mask:[page.locator('[data-task-id] span[title]')],maskColor:'#d9dbe6'})
    return {launchMs,extraWindows:monitor.check(),...checked,timing,samples}
  }finally{
    await stop?.().catch(()=>{})
    await action?.dispose()
    monitor?.end()
    for(const pipe of pipes)pipe.close()
    if(ui){
      await finishFiles(ui)
      confirmTrialExit(ui.child)
    }
  }
}

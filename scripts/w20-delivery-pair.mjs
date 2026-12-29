import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

/** 通过原预载只读核对同一批三份任务和四个回合。服务不得接受模拟回执，重启后也不得重新造样。 */
async function inspect(page,keys,phase) {
  const result=await page.evaluate(async({keys,phase})=>{
    const requestId=crypto.randomUUID()
    const reply=await window.organization({op:'queue',requestId,command:{kind:'list'}})
    if(reply.requestId!==requestId||reply.error||!reply.queue)throw Error('队列回执不完整')
    const {groups,events,occupied,capacity,simulated}=reply.queue.view
    if(simulated!==false||capacity!==2||groups.length!==3)throw Error('队列能力不符')
    // C 只观察名额，A2 只排队，两者均不应有发送机会。按固定任务绑定，对照四个不同回合的真实计量。
    const [a,b,c]=keys.map(key=>groups.find(group=>group.taskId===key))
    if(a.rows.length!==2||b.rows.length!==1||c.rows.length!==1)throw Error('受控任务数不符')
    const [first,next]=a.rows,rows=[...a.rows,...b.rows,...c.rows]
    if(first.lane!==next.lane||first.executor!==next.executor||first.engine!==next.engine||
      new Set(rows.map(row=>row.lane)).size!==3||rows.some(row=>row.signals.length))throw Error('执行配置不符')
    const count=label=>events.filter(event=>event.label===label).length
    return {occupied,attempts:rows.map(row=>row.attempts),states:rows.map(row=>row.status),
      budget:[a,b,c].map(group=>[group.budget.limit,group.budget.used,group.budget.held]),
      started:count('只读核对已启动'),done:count('只读提议已核对'),stops:count('已请求打断'),
      simulated:events.filter(event=>event.label.includes('模拟')).length,
      // 仅在控制器内核对原回合编号。窗口回报不包含任务、会话或回合的任何标识。
      items:rows.map(row=>row.itemId)}
  },{keys,phase})
  const {items,...status}=result
  const active=phase==='running',done=phase==='done'
  assert.deepEqual(status,{occupied:done?1:2,attempts:[1,0,1,0],
    states:[active?'执行中':done?'待核实':'停止中',active?'等待前序':'已暂停',done?'已完成':'执行中',done?'等待额度':'等待名额'],
    budget:[[1,1,0],[1,1,0],[0,0,0]],started:2,done:Number(done),stops:Number(!active),simulated:0})
  assert.equal(new Set(items).size,4)
  return items
}

/** 首窗原主会话只按已知虚构标题绑定一次。任何重名、重建和缺项都必须在两路真正外发前中止。 */
async function bind(page) {
  const cards=page.locator('main.chat .leadTask[data-task-id]'),keys=[]
  for(const name of ['只读核对表头 01','只读核对表头 02','仅等名额的虚构任务']){
    const card=cards.filter({has:page.getByRole('heading',{name,exact:true})})
    const id=await card.getAttribute('data-task-id')
    assert.ok(id&&!keys.includes(id))
    keys.push(id)
  }
  assert.equal(await cards.count(),3)
  return keys
}

/** 在实际外发前展示停止影响区，但不确认。等两路均写出后才由本轮脚本明确点一次确认。 */
async function preview(page,keys) {
  const items=await inspect(page,keys,'running')
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('受控项目',{exact:true}).waitFor()
  const [a,next,b,c]=items.map(id=>panel.locator('[data-queue-item="'+id+'"]'))
  await next.getByText('等待前序',{exact:true}).waitFor()
  await c.getByText('等待名额',{exact:true}).waitFor()
  await b.getByText('执行中',{exact:true}).waitFor()
  await button(a,'打断').click()
  await panel.locator('.queueDetails').getByText(/第 2 条/).waitFor()
  const action=button(panel,'确认打断')
  await action.click({trial:true})
  return {items,panel,a,next,b,action}
}

/** 每条通道只允许一次预留及一次投递核准。两份原生身份均通过服务核验后才归还第二个许可。 */
async function grant({hosts,control,page,keys}) {
  const starts=[null,null],allowed=new Set()
  let view
  for(let stage=0;stage<4;stage++){
    const {index,...row}=await control.read(2048,180000)
    assert.ok((index===0||index===1)&&!allowed.has(index))
    const host=hosts[index]
    host.write(row)
    const answer=await host.read()
    if(!starts[index]){
      assert.deepEqual(Object.keys(row),['case'])
      assert.match(answer.reserved,/^[a-f0-9-]{36}$/)
      starts[index]={case:row.case,attemptId:answer.reserved}
    }else{
      assert.deepEqual(row,{...starts[index],links:row.links})
      assert.deepEqual(answer,{permitted:true})
      allowed.add(index)
      if(allowed.size===2)view=await preview(page,keys)
    }
    control.write({index,...answer})
  }
  assert.ok(view&&starts[0].attemptId!==starts[1].attemptId)
  return {view,starts}
}

/** 确认只对 A1 生效后回报 Python 端终止本地读取。停止请求本身绝不作为远端停止或释放名额的证据。 */
async function stop({control,page,keys},{view,starts}) {
  assert.deepEqual(await control.read(),{index:0,stop:starts[0].attemptId})
  await view.action.click()
  await view.a.getByText('停止中',{exact:true}).waitFor()
  await view.next.getByText('已暂停',{exact:true}).waitFor()
  await view.b.getByText('执行中',{exact:true}).waitFor()
  assert.deepEqual(await inspect(page,keys,'stopping'),view.items)
  control.write({index:0,stopping:true})
}

/** B1 实收和 A1 原客户端回收可乱序。只断开 A1 管道，B1 的原生候选必须由原独立实例完成结算。 */
async function complete(context,{view,starts}) {
  const {pipes,hosts,control,page,keys}=context
  const seen=new Set()
  for(let delivery=0;delivery<2;delivery++){
    const {index,...row}=await control.read()
    assert.ok((index===0||index===1)&&!seen.has(index))
    seen.add(index)
    if(index===0){
      assert.deepEqual(row,{closed:starts[0].attemptId})
      pipes[0].close()
      // 失联事实由服务端登记，不能由脚本写数据库或通过模拟按钮回填。
      await waitForUnknown(page,keys[0])
      control.write({index,unknown:true})
    }else{
      assert.deepEqual(row,{...starts[1],links:row.links,answer:row.answer})
      hosts[1].write(row)
      assert.deepEqual(await hosts[1].read(),{settled:'done'})
      control.write({index,settled:'done'})
    }
  }
  assert.deepEqual(await control.read(),{finish:true})
  await button(view.panel,'刷新队列').click()
  await view.a.getByText('待核实',{exact:true}).waitFor()
  await view.b.getByText('已完成',{exact:true}).waitFor()
  assert.deepEqual(await inspect(page,keys,'done'),view.items)
}

/** 仅轮询一份原任务的断管结果，等待本机异步事件提交。超时不重连、不再尝试投递。 */
async function waitForUnknown(page,key) {
  for(let n=0;n<70;n++){
    const status=await page.evaluate(async key=>{
      const requestId=crypto.randomUUID()
      const result=await window.organization({op:'queue',requestId,command:{kind:'list'}})
      if(result.error||requestId!==result.requestId)throw Error('原任务不可查')
      return result.queue.view.groups.find(group=>group.taskId===key)?.rows[0]?.status
    },key)
    if(status==='待核实')return
    await delay(100)
  }
  throw Error('未取得原回合待核实状态')
}

/** 再开同一实际库，只允许查询旧状态。失联的原占用不能变成已核停，也不能重建第三个可用实例。 */
async function restart(first,keys,items) {
  const app=await first.reopen(),child=app.process()
  let monitor
  try{
    const page=await app.firstWindow()
    monitor=watchMainWindow({app,page})
    page.setDefaultTimeout(12000)
    await resize({app,page},1280)
    assert.deepEqual(await bind(page),keys)
    assert.deepEqual(await inspect(page,keys,'done'),items)
    await button(page,'执行队列').click()
    const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
    await panel.getByText('并发名额　1 / 2',{exact:true}).waitFor()
    assert.equal(await panel.locator('.queueSignals').count(),0)
    monitor.check()
  }finally{
    monitor?.end()
    await finishFiles({app,profile:first.profile})
    confirmTrialExit(child)
  }
}

/** 由同版启动器传入明确场景，仅实装组允许实传。不同管道、实例和回合严格绑定，回报只有界面事实和计数。 */
export async function pair({input,control,launch,listen,stage}) {
  const live=input.mode==='w20-pair'
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&stage===process.env.BANDI_WIN_ACCEPTANCE)
  assert.ok(live?stage==='installed':input.mode==='w20-pair-offline'&&['stage','installed'].includes(stage))
  const name=randomBytes(24).toString('hex'),nonce=randomBytes(24).toString('hex')
  const pipes=[]
  let first,monitor,keys,items
  try{
    for(const index of [0,1])pipes.push(await listen({name,nonce,index}))
    first=await launch({mode:'qpair',channel:name+'.'+nonce})
    monitor=watchMainWindow(first)
    first.page.setDefaultTimeout(12000)
    await resize(first,1280)
    keys=await bind(first.page)
    const hosts=await Promise.all(pipes.map(pipe=>pipe.connected))
    for(const host of hosts)assert.deepEqual(await host.read(),{hello:nonce})
    // 等候 JS 核实同一任务和窗口之后才启动外层预检，不因操作脚本重载改变当前版本或注册另一路。
    control.write({ready:true,count:2})
    const context={control,page:first.page,pipes,hosts,keys}
    const running=await grant(context)
    await stop(context,running)
    await complete(context,running)
    items=running.view.items
    monitor.check()
    assert.deepEqual(first.errors,[])
  }finally{
    monitor?.end()
    for(const pipe of pipes)pipe.close()
    if(first)await finishFiles(first)
  }
  confirmTrialExit(first.child)
  await restart(first,keys,items)
  return {parallel:2,stoppedLocally:1,paused:1,done:1,held:1,reopened:true,simulated:0,attempts:2,extraWindows:0}
}

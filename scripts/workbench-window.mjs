import assert from 'node:assert/strict'
import {existsSync,readFileSync,lstatSync,mkdirSync,copyFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {fixture} from './org-fixture.mjs'
import {witness} from './auth-proof.mjs'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {waitForDecision} from './project-manual.mjs'
import {identity} from './workbench-build.mjs'
import {button} from './home-check.mjs'
import {checkPersonalQuestion} from './live-window.mjs'
import {chooseProject} from './w20-delivery-select.mjs'

/** 仅审核同一临时应用里的专用验证界面。逐个切换原生尺寸和项目主题，确认取消不会预留工作。 */
async function approve(ui,output) {
  const {app,page}=ui
  const panel=page.getByRole('dialog',{name:'虚构项目核对'})
  for(const width of [1440,1024,1280]){
    await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,900),width)
    await page.waitForFunction(width=>innerWidth===width,width)
    for(const theme of ['light','dark']){
      // 使用产品自己的主题开关，不强写偏好。取消后重新展开，最终仅在 1280 档明确发送一次。
      if(await page.locator('html').getAttribute('data-theme')!==theme)
        await button(page,'切换浅色或深色主题').click()
      await button(page,'核对虚构项目').click()
      await panel.waitFor()
      assert.ok((await panel.innerText()).includes('HTTP 明文'))
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth))
      await button(panel,'仅发送本题').click({trial:true})
      const label=theme==='dark'?'深色':'浅色'
      await page.screenshot({path:join(output,'项目核对-'+label+'-'+width+'.png'),scale:'css'})
      await button(panel,'取消').click()
    }
  }
  await button(page,'切换浅色或深色主题').click()
  await button(page,'核对虚构项目').click()
  await button(panel,'仅发送本题').click()
}

/** 只将本批整数进度按原尝试传回服务，真实停止切断服务通道后，控制端不再向其递交候选。 */
async function receive({control,host,ui,stop,output,disconnect}) {
  const {reserved}=await host.read()
  assert.match(reserved,/^[0-9a-f-]{36}$/)
  control.write({reserved})
  host.write(await control.read())
  assert.deepEqual(await host.read(),{permitted:true})
  control.write({permitted:true})
  let frames=0,bytes=0
  for(;;){
    const row=await control.read()
    host.write(row)
    if(!row.progress)break
    // 原应用服务 独立核实题号及预留。另一题、乱序帧或停跟踪后的迟到包均无继续许可。
    const ack=await host.read()
    assert.deepEqual(ack,{seq:++frames,tracking:true})
    assert.ok(frames<=32&&row.progress.bytes>bytes&&row.attemptId===reserved)
    bytes=row.progress.bytes
    if(disconnect) {
      // 断线组仍给首帧正常跟踪确认。外层核实单条传输连接确实关闭后才断本管道，不触发任何停止按钮。
      const region=ui.page.getByRole('region',{name:'虚构项目提议'})
      await region.getByText(/已接收/).waitFor()
      await ui.page.screenshot({path:join(output,'断线前-1280.png'),scale:'css'})
      control.write(ack)
      assert.deepEqual(await control.read(),{disconnected:true})
      disconnect()
      await region.getByText('提议待核实').waitFor()
      return {frames,bytes,reserved}
    }
    if(stop){
      const region=ui.page.getByRole('region',{name:'虚构项目提议'})
      await region.getByText(/已接收/).waitFor()
      // 切到会话筛选会隐藏项目列表，仍须能停止本次传输，不能依赖已隐藏的项目按钮恢复控制。
      const filters=ui.page.getByRole('group',{name:'侧栏视图筛选'})
      await button(filters,'会话').click()
      await ui.page.screenshot({path:join(output,'项目进度-1280.png'),scale:'css'})
      await button(region,'停止跟踪提议').click()
      await button(filters,'全部').click()
      await region.getByText('提议待核实').waitFor()
      control.write({seq:frames,tracking:false})
      assert.deepEqual(await control.read(),{stopped:true})
      return {frames,bytes,reserved}
    }
    control.write(ack)
  }
  assert.ok(frames>0&&!stop)
  assert.deepEqual(await host.read(),{offered:true})
  return {frames,bytes}
}

/** 用独立只读连接确认停止前后保留同一尝试、相同计量与未知状态，不用页面文案替代落账。 */
async function unknown(data,id) {
  const {database,app,profile}=data
  assert.equal(database,join(profile,'bandi-p3-review.sqlite'))
  for(let n=0;n<30;n++){
    const rows=await app.evaluate(({app},{database,profile})=>{
      if(app.getPath('userData')!==profile)throw Error('PROFILE')
      const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
      try {
        return db.prepare('SELECT a.id,a.state,q.state item,c.state call FROM queue_attempts a '+
          'JOIN queue_items q ON q.id=a.itemId LEFT JOIN queue_calls c ON c.attemptId=a.id').all()
      }finally{db.close()}
    },{database,profile})
    if(rows.length===1&&rows[0].id===id&&rows[0].state==='unknown'&&rows[0].item==='unknown')return rows[0].call
    await delay(100)
  }
  throw Error('OUTCOME_UNKNOWN')
}

/** 先关闭第一进程再重开同一文件，重开不会重新登记项目提供方，旧的未知回合不能出现新按钮。 */
async function recover(ui,attempt,output,disconnected=false) {
  const before=await unknown(ui,attempt)
  const original=lstatSync(ui.database,{bigint:true}).ino
  await ui.page.screenshot({path:join(output,disconnected?'断线后-1280.png':'停止提议-1280.png'),scale:'css'})
  await finishFiles(ui)
  const app=await ui.reopen()
  try{
    const data={...ui,app}
    const page=await app.firstWindow()
    await page.getByText('无可用提议通道',{exact:true}).waitFor({timeout:15000})
    assert.equal(lstatSync(ui.database,{bigint:true}).ino,original)
    assert.equal(await unknown(data,attempt),before)
    assert.equal(await button(page,'核对虚构项目').count(),0)
    assert.equal(app.windows().length,1)
    // 冷启动原库只查回执，不允许出现重新付款或自动重开的第二条尝试。
    if(ui.acceptance||ui.child){
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1280,900))
      await page.waitForFunction(()=>innerWidth===1280&&innerHeight===900)
      await page.screenshot({path:join(output,'同库重开-1280.png'),scale:'css'})
    }
    return {reopened:true,unknown:1,call:before}
  }finally{await finishFiles({app,profile:ui.profile})}
}

/** 开发和独立复核结束后核实同窗回答。reload 限定实装重载，output 仅收脱敏截图，返回计数、用量和核对结果。 */
async function personal(ui,output,reload) {
  const file=join(ui.profile,'meter.jsonl')
  const rows=()=>existsSync(file)?readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]
  const count=()=>rows().filter(m=>m.stage==='ask').length
  const summary=await checkPersonalQuestion({...ui,count,reload})
  assert.deepEqual(rows().map(m=>m.stage),['verify','verify','verify','verify','ask'])
  // 从专用临时截图目录只取当前题的已知阶段，避免归档路径、数据库或程序副本。
  const shots=join(ui.root,'shots-personal')
  const stages=/^(验证-缺证|选区-核对|选区-完成|选区-深色冷灰)-1280\.png$/
  // 重载证据只出现在同版核对。禁止从目录拷入计量以外的控制文件或其他截图。
  for(const name of readdirSync(shots))if(stages.test(name)||reload&&/^选区-重载-(1024|1280|1440)\.png$/.test(name))
    copyFileSync(join(shots,name),join(output,name))
  return {...summary,tokens:rows().map(m=>m.tokens)}
}

/** 根据控制帧和实装入口匹配唯一模式，返回该批结束回执。手动窗口不代点、不改导航，不在关闭时放行申请。 */
export async function workbenchWindow({control,input,pipe,delivery,launch,manualDelivery=false}) {
  const {mode}=input
  assert.deepEqual(input,{scenario:'workbench',mode})
  const disconnect=launch&&['disconnect','disconnect-offline'].includes(mode)?pipe.close:undefined
  const command=mode==='command'&&launch&&process.env.BANDI_WIN_ACCEPTANCE==='stage'
  const expiry=mode==='expiry'&&launch&&process.env.BANDI_WIN_ACCEPTANCE==='installed'
  // 模拟的是首版只读展示的到达顺序，仍沿用原命令、补测、复核与提交后的原件异动检查。
  const exercise=['w20-accept','w20-changed','w20-stale'].includes(mode)
  assert.ok((command||disconnect||expiry||exercise||['manual','verify','stop','offline'].includes(mode))&&process.env.BANDI_CODEX_RUNTIME)
  // 过期演练只能接受空的离线宿主位置。涉及实际模型的审批属于另一批次，不能复用那一批的工作台。
  if(expiry){
    const runtime=JSON.parse(process.env.BANDI_CODEX_RUNTIME)
    assert.ok(['home','python','cli','node','repo','binary'].every(key=>runtime[key]==='offline'))
  }
  const manual=mode==='manual',stop=mode==='stop'||mode==='offline'||!!disconnect
  // 手动二版必须由新版实装控制器明确提供。不能从一般手动、开发目录或自动验收推断已允许外部复核。
  assert.ok(!exercise&&manualDelivery===false||manualDelivery===true&&(manual||exercise)&&launch&&
    process.env.BANDI_WIN_ACCEPTANCE==='installed'&&process.env.BANDI_W20_CANDIDATE==='1')
  // Windows 候选必须由已验原件的启动器创建，既不重编译，也不能在启动失败时降级到开发夹具。
  const data=launch?await launch({mode:'bench',channel:pipe.project,runtime:process.env.BANDI_CODEX_RUNTIME}):
    await fixture({approval:true,delivery:true,workbench:true,project:pipe.project,plugins:[witness()]})
  // 退出后 Playwright 可能清掉应用句柄。提前绑定本轮子进程，避免未派发就退出时误报失败或漏记终止。
  const child=data.app.process()
  const exited=new Promise(resolve=>child.once('exit',resolve))
  let closed=false
  try{
    const ui=await attach(data,1280,manual)
    const host=await pipe.connected
    assert.deepEqual(await host.read(),{hello:pipe.nonce})
    const output=join(tmpdir(),'workbench')
    mkdirSync(output)
    // 新版双仓必须先逐仓选择并确认本机任务。只有显式验收脚本代点，真人路径仍等待本人所有决定。
    if(!manual&&launch&&process.env.BANDI_W20_CANDIDATE==='1')await chooseProject(ui.page)
    if(!manual)await approve(ui,output)
    // 未点击前没有项目程序预检、外发或队列预留。手动窗口关闭导致管道退出，不能模拟用户点击。
    // 程序收尾超过两秒时，旧的退出竞速会误报失败。仅手动未发起时接受空管道，最终仍须核准正常退出。
    const decision=await host.read(2048,manual?0:30000,manual)
    if(decision===null){
      assert.ok(manual)
      return {unused:true}
    }
    assert.deepEqual(decision,{begin:true})
    control.write({begin:true,build:identity(data.folder)})
    const {case:caseId}=await control.read()
    assert.match(caseId,/^W17-[0-9a-f]{16}$/)
    host.write({case:caseId,login:false,delivery:true,...(manualDelivery?{manualDelivery:true}:{})})
    const {frames,bytes,reserved}=await receive({control,host,ui,stop,output,disconnect})
    if(stop){
      const recovered=await recover(ui,reserved,output,!!disconnect)
      closed=true
      return {frames,bytes,...recovered}
    }
    if(exercise) {
      // 代点是单独控制帧，不能由手动等待超时、按钮可见或用户没有操作触发。
      const {exerciseManual}=await import('./w20-delivery-exercise.mjs')
      const report=await exerciseManual({ui,host,control,caseId,mode})
      return {frames,bytes,...report}
    }
    if(manual){
      const result=await waitForDecision(ui,performance.now()+100000)
      host.write({verify:true})
      assert.deepEqual(await host.read(),{settled:result})
      // 原先开发一结束就断开，手动入口无法提供用例及选择复核。仅 W20 等待原窗两次明确选择，不代点。
      if(manualDelivery&&result==='done') {
        const {manualReview}=await import('./w20-delivery-manual.mjs')
        const folder=join(tmpdir(),'evidence-'+caseId)
        mkdirSync(folder)
        const review=await manualReview({ui,host,control,output:folder})
        return {frames,bytes,settled:result,review}
      }
      return {frames,bytes,settled:result}
    }
    if(expiry){
      // 此时已由原工作台收到合成提议。过期对照必须自行关闭、重开和回查同一库，不得进入完整交付分支。
      const probe=await import('./win-accept-expiry.mjs')
      const report=await probe.expiry(ui)
      closed=true
      return report
    }
    // 复核必须经原服务决定、二版补测及对端挑战，个人问答不借用任何一次项目权限。
    const evidence=join(tmpdir(),'evidence-'+caseId)
    mkdirSync(evidence)
    // 安装前可以用合成提议查验打包后的本机命令。仅到首版为止，不得进入真实复核或个人问答。
    if(command)return await delivery(control,host,ui,evidence,'command')
    const report=await delivery(control,host,ui,evidence,false)
    const question=await personal(ui,output,!!launch)
    assert.equal(ui.app.windows().length,1)
    assert.deepEqual(ui.errors,[])
    return {frames,bytes,report,question}
  }finally{
    pipe.close()
    if(manual){
      if(child.exitCode===null&&child.signalCode===null)await exited
      assert.equal(child.exitCode,0)
      assert.equal(child.signalCode,null)
    }else if(!closed)await finishFiles(data)
  }
}

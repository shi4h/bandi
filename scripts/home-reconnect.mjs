import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {button,recorder,reference,rows,sameLocation} from './home-check.mjs'
import {observePlan} from './plan-observe.mjs'

const output=resolve('docs/evidence/p2-home')
const goal='个人空间核对虚构清单'
const acceptance='核对三项虚构条目'

/** 首次只调节本次试验窗口。主进程、窗口和用户目录三者与夹具绑定，后续仅可中断本实例的服务。 */
async function setup({app,profile,folder},width){
  return app.evaluate(({app,BrowserWindow,dialog},{profile,folder,width})=>{
    const windows=BrowserWindow.getAllWindows()
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder||windows.length!==1)
      throw Error('隔离窗口不匹配')
    // Windows 启动器可能另起 Electron 主进程，必须在已核对目录的应用内部取得并复验自身身份。
    const main=app.getAppMetrics().filter(p=>p.type==='Browser')
    if(main.length!==1||main[0].pid!==process.pid)throw Error('测试主进程身份不符')
    // 不允许本次操作选择目录、原件或导出位置。
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    dialog.showSaveDialog=async()=>({canceled:true})
    windows[0].setContentSize(width,900)
    return {windowId:windows[0].id,pid:process.pid}
  },{profile,folder,width})
}

/** 只在本次新建包内触发一次真实服务中断。匹配不到唯一子服务立即停止，绝不按名称扫描系统或批量结束进程。 */
async function interrupt({app,profile,folder,root},{windowId,pid}){
  await app.evaluate(({app,BrowserWindow},{profile,folder,root,pid,windowId})=>{
    const {join,basename}=process.getBuiltinModule('node:path')
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder||process.pid!==pid||
      profile!==join(root,'profile')||folder!==join(root,'app')||!/^bandi-org-[A-Za-z0-9]+$/.test(basename(root)))
      throw Error('试验包身份已变化')
    // Electron 只向本应用返回自身关联的进程。再校验窗口归属、唯一服务名及进程类型，排除当前主进程。
    const windows=BrowserWindow.getAllWindows()
    if(windows.length!==1||windows[0].id!==windowId)throw Error('试验窗口已变化')
    const services=app.getAppMetrics().filter(entry=>entry.name==='班底本地服务')
    const [child]=services
    if(services.length!==1||child.type!=='Utility'||!Number.isSafeInteger(child.pid)||child.pid<=1||child.pid===pid)
      throw Error('未找到本次窗口唯一的班底本地服务')
    // 查询与操作在同一同步回调内完成，不传入外部进程编号，不自动重试。
    process.kill(child.pid)
  },{profile,folder,root,pid,windowId})
}

/** 通过已授权的批拆入口向个人空间录入一项虚构要求。返回的草案号只在内存对照，不直接写库。 */
async function seed(page){
  return page.evaluate(async message=>{
    /** 只使用本窗口的请求和回执，失联时不能对原操作自动重发。 */
    async function plan(command){
      const requestId=crypto.randomUUID()
      const result=await window.organization({op:'plan',requestId,command})
      if(result.requestId!==requestId||result.error||!result.plan)throw Error('无法核对个人分工')
      return result.plan
    }
    const {list}=await plan({kind:'list'})
    const scopeId=list.scopes.find(scope=>scope.kind==='personal').id
    const {draftIds}=await plan({kind:'batch',message,items:[{index:0,scopeId}]})
    if(draftIds.length!==1)throw Error('未生成唯一试验草案')
    return draftIds[0]
  },goal)
}

/** 手动进入总览，只接受唯一原卡。比较决定、修订和目标，防止用另一份同名草案填补失联后的计数。 */
async function pending(page,draftId){
  await button(page,'工作总览').click()
  const row=await rows(page,1)
  assert.equal(await row.locator('.pill').innerText(),'待派发')
  assert.equal(await button(page,'工作总览').locator('.pill').innerText(),'1')
  const ref=await reference(row)
  const location=await sameLocation(page,ref,'live')
  assert.equal(location.target.page,'plan')
  assert.equal(location.target.draftId,draftId)
  return ref
}

/** 失联必须撤下总览的过期入口，只有明确点击重连才能取回同一份草案。期间不模拟修改或调度。 */
async function reconnect({page,context,identity,shot}){
  await button(page,'拆分任务').waitFor()
  const draftId=await seed(page)
  const before=await pending(page,draftId)
  await shot('中断前')
  // 主进程收到实际子服务退出事件后，应显示原个人会话，禁止继续操作旧决定。
  await interrupt(context,identity)
  const retry=button(page,'重新连接')
  await retry.waitFor()
  await page.getByRole('heading',{name:'主会话',exact:true}).waitFor()
  assert.match(await page.getByRole('alert').innerText(),/本地服务失联/)
  assert.equal(await page.locator('.inboxPage,[data-inbox-key],[data-plan-draft]').count(),0)
  assert.equal(await button(page,'查看下一项').count(),0)
  await shot('等待重连')
  // 重连后再次走导航和定位协议，服务重启本身不能触发派发。
  await retry.click()
  await retry.waitFor({state:'hidden'})
  await button(page,'拆分任务').waitFor()
  assert.deepEqual(await pending(page,draftId),before)
  const data=await observePlan(context)
  assert.equal(data.drafts.length,1)
  assert.equal(data.drafts[0].status,'open')
  assert.equal(data.versions.length+data.calls+data.attempts,0)
  await shot('原待办恢复')
  return {中断前待办:1,失联时卡片:0,返回个人会话:true,手动重连后待办:1,同一决定与修订:true,未确认草案:data.drafts.length}
}

/** 总览原卡进入个人分工。逐项核对目标和验收条件后只确认一次，回到主会话取得正式任务号与全局名额入口。 */
async function confirm(page){
  await button(await rows(page,1),'查看原项').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  for(const label of ['任务目标','步骤1输入'])assert.equal(await editor.getByLabel(label,{exact:true}).inputValue(),goal)
  assert.equal(await editor.getByLabel('交付负责人',{exact:true}).locator('option:checked').innerText(),'AI 总管')
  // 没有明确验收条件时不可确认，预览也不能代替最终用户决定。
  assert.ok(await button(editor,'核对分工').isDisabled())
  await editor.getByLabel('验收条件',{exact:true}).fill(acceptance)
  await button(editor,'核对分工').click()
  await button(editor,'确认分工').waitFor()
  const text=await editor.innerText()
  for(const value of [goal,acceptance,'AI 总管','个人空间'])assert.ok(text.includes(value))
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  // 全局并发只由主会话配置，不能从单项目越权指定。
  await button(page,'主会话').click()
  await button(page,'拆分任务').waitFor()
  const card=page.locator('[data-task-id]').filter({hasText:goal})
  await card.waitFor()
  return card.getAttribute('data-task-id')
}

/** 仅在隔离演练面板配置一个名额与一次额度，观察真实队列调度，再按模拟完成，禁止调用任何外部引擎。 */
async function complete({page,panel},taskId){
  await button(page,'执行队列').click()
  await panel.getByText('隔离演练',{exact:true}).waitFor()
  const task=panel.locator('[data-queue-task="'+taskId+'"]')
  const row=task.locator('[data-queue-item]')
  const itemId=await row.getAttribute('data-queue-item')
  assert.equal(await panel.locator('[data-queue-item]').count(),1)
  // 新库没有默认名额，用户独立指定名额与本任务次数。配置本身不能启动。
  await panel.getByLabel('并发名额',{exact:true}).fill('1')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  await task.getByLabel('追加调用数',{exact:true}).fill('1')
  await button(task,'追加额度').click()
  await task.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  await row.getByText('等待调度',{exact:true}).waitFor()
  // 用户显式调度后，模拟终态只允许结算原尝试，不能再消耗一次。
  await button(panel,'调度就绪项').click()
  await row.getByText('执行中',{exact:true}).waitFor()
  await button(row,'模拟完成').click()
  await row.getByText('已完成',{exact:true}).waitFor()
  await task.getByText('已用 1 / 1 次　预留 0 次',{exact:true}).waitFor()
  await panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  await button(panel,'关闭执行队列').click()
  return itemId
}

/** 无筛选的待办空态仍可查看最近交付。只能按原队列项定位，不把模拟完成升级为用户验收。 */
async function latest({page,panel,shot},taskId,itemId){
  const home=button(page,'工作总览')
  await home.click()
  await page.getByText('暂无待处理事项',{exact:true}).waitFor()
  const recent=page.locator('section[aria-label="最近一次交付"]')
  const line=await rows(page,1)
  assert.equal(await recent.locator('[data-inbox-key]').count(),1)
  assert.equal(await recent.locator('.inboxItem h3').innerText(),'个人任务')
  assert.match(await recent.innerText(),/模拟步骤已完成，成果仍待核对/)
  // 最近交付只作为回看入口，不参与待办计数或下一项。
  assert.equal(await home.locator('.pill').count(),0)
  assert.equal(await button(page,'待我处理').getAttribute('aria-pressed'),'true')
  assert.equal(await page.getByText('共 0 项',{exact:true}).count(),1)
  assert.ok(await button(page,'查看下一项').isDisabled())
  assert.deepEqual(await page.locator('.inboxControls select option:checked').allTextContents(),['全部范围','全部 Bot','全部类型'])
  const ref=await reference(line)
  const original=await sameLocation(page,ref,'live')
  assert.deepEqual(original.target,{page:'queue',taskId,itemId})
  await shot('最近交付')
  // 筛到同一范围也必须撤下跨范围回看入口，清除筛选后仍应找到同一原项。
  await page.getByLabel('工作范围',{exact:true}).selectOption({label:'个人空间'})
  await rows(page,0)
  assert.equal(await recent.count(),0)
  await button(page,'清除筛选').click()
  assert.deepEqual(await reference(await rows(page,1)),ref)
  await button(recent,'查看原项').click()
  const target=panel.locator('[data-queue-task="'+taskId+'"] [data-queue-item="'+itemId+'"]')
  await target.getByText('已完成',{exact:true}).waitFor()
  // data-selected 表示右侧已选操作。仅查看原项时应聚焦目标，并保持操作未选，不能把两种状态混淆。
  assert.equal(await target.getAttribute('data-selected'),'false')
  assert.equal(await target.getAttribute('tabindex'),'-1')
  assert.ok(await target.evaluate(node=>node===document.activeElement))
  await shot('定位原队列')
  return {待办:0,待办角标:false,下一项可操作:false,最近交付:1,筛选后交付:0,原项定位并聚焦:true}
}

/** 独立核验本轮新库中的终态与计量。原计划观察器检查个人调用，另读队列事件确认仅发生一次模拟启动与结算。 */
async function audit(context){
  const plan=await observePlan(context)
  assert.equal(plan.versions.length,1)
  assert.equal(plan.attempts,1)
  assert.equal(plan.calls,0)
  const {app,profile,folder}=context
  const stats=await app.evaluate(({app},{profile,folder})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('隔离库不匹配')
    const {join}=process.getBuiltinModule('node:path')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const {DatabaseSync}=load('node:sqlite')
    // 限定当前独立虚构库，查询只返回计数，不能写入旧库、导出内部编号或业务正文。
    const db=new DatabaseSync(join(profile,'bandi-p2.sqlite'),{readOnly:true})
    try{
      return db.prepare(`SELECT (SELECT count(*) FROM attempts) 个人执行,
        (SELECT count(*) FROM task_runs) 个人任务,(SELECT count(*) FROM queue_items) 队列条目,
        (SELECT capacity FROM queue_capacity) 并发名额,(SELECT count(*) FROM queue_attempts) 队列尝试,
        (SELECT count(*) FROM queue_events WHERE label='模拟已启动') 模拟启动,
        (SELECT count(*) FROM queue_events WHERE label='模拟完成') 模拟完成,
        (SELECT count(*) FROM queue_calls WHERE state='ended') 已结算,
        (SELECT count(*) FROM queue_calls WHERE state IN ('held','started')) 占用`).get()
    }finally{db.close()}
  },{profile,folder})
  assert.deepEqual(stats,{个人执行:0,个人任务:0,队列条目:1,并发名额:1,队列尝试:1,模拟启动:1,模拟完成:1,已结算:1,占用:0})
  return {...stats,个人调用:plan.calls,分工版本数:plan.versions.length}
}

/** 每档独立新建服务与测试库，记录真实服务中断和用户重连路径，不保留任何试验目录或进程编号。 */
async function run(width){
  const context=await fixture({queue:true})
  const {app,profile,folder}=context
  const errors=[]
  try{
    const page=await app.firstWindow()
    const identity=await setup(context,width)
    page.setDefaultTimeout(9000)
    page.on('pageerror',error=>errors.push(error.message))
    page.on('dialog',async dialog=>{errors.push('意外弹窗');await dialog.dismiss()})
    const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
    const ui={page,panel,context,identity,...recorder(page,width,output,'重连')}
    // 前后沿用同一原卡。任何失联、定位或调用证据不符均中止本档，不得改用新任务替代。
    const recovery=await reconnect(ui)
    const taskId=await confirm(page)
    const itemId=await complete(ui,taskId)
    const delivered=await latest(ui,taskId,itemId)
    const stats=await audit(context)
    assert.deepEqual(errors,[])
    assert.equal(app.windows().length,1)
    return {宽度:width,高度:900,时间:new Date().toISOString(),场景:'本轮隔离服务实际中断，虚构任务仅使用本机模拟执行与回执',
      重连:recovery,交付:delivered,原库只读核验:stats,截图:ui.files}
  }finally{
    // 仅退出本次创建的 Electron 实例，断言失败也不按程序名称关闭任何其他窗口。
    if(app.windows().length){
      await app.evaluate(({app,dialog},{profile,folder})=>{
        if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('试验目录已变化')
        dialog.showMessageBoxSync=()=>1
      },{profile,folder})
      await app.close()
    }
  }
}

mkdirSync(output,{recursive:true})
const results=[]
for(const width of [1440,1280,1024]){
  results.push(await run(width))
  console.log('HOME-01 本地服务重连与最近交付通过',width)
}
writeFileSync(join(output,'重连记录.json'),JSON.stringify(results,null,2)+'\n')

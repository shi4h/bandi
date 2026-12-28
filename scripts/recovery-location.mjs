import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'
import {button} from './home-check.mjs'
import {choose,generate,row} from './brief-actions.mjs'
import {shot} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {cancel} from './recovery-exit.mjs'

const mall='A 商城',orders='B 订单'
const firstDraft='此稿只属于商城原任期。',otherDraft='订单任期只看本次清单。',privateDraft='只留在原成员对话。'

/** 临时主进程只记录查询次数和一次延迟。保留原窗口、凭据和服务校验，不能自行制造合法简报。 */
function observe(handle,stop) {
  const trace=globalThis.locationProbe={stop,checks:0,hold:false,release:null}
  // 统计从窗口实际提交的查看、复核与定位。释放查看无读取权限，不作为重查。
  return async (event,action)=>{
    const query=action.op==='brief'&&action.command.kind!=='end'||action.op==='visit'&&!!action.proof
    if (query) trace.checks++
    const result=await handle(event,action)
    // 只有已取得本轮真实卡片才暂缓。等到窗口明确重连后再放行，不能让测试回执替代现行权限。
    if (query&&trace.hold&&action.command?.kind==='read'&&result.brief?.card){
      trace.hold=false
      await new Promise(resolve=>{trace.release=resolve})
      trace.release=null
    }
    return result
  }
}

// 与简报联测一样，只在本轮夹具构建的内存副本包装组织通道，不改原服务或任何真实客户端。
const probe={
  name:'recovery-location',
  /** 只在唯一注册点观察原请求。中断操作持有本包自己的服务对象，不使用外部进程查询或进程号。 */
  setup(build){
    build.onLoad({filter:/[\\/]desktop[\\/]main\.ts$/},({path})=>{
      const source=readFileSync(path,'utf8'),target="ipcMain.handle('organization',organization)"
      assert.equal(source.split(target).length,2)
      // 在原注册点捕获本包的服务句柄。窗口重连更换服务后，仍只中断当前试验包的服务。
      const wrapper='('+observe.toString()+')(organization,()=>worker?.kill())'
      return {loader:'ts',contents:source.replace(target,"ipcMain.handle('organization',"+wrapper+")")}
    })
  }
}

/** 每次进程启动后只设置本包的实窗尺寸，记录页面异常，不启用文件与审批能力。 */
async function attach(ui,page){
  const {app,profile,folder,errors,width}=ui
  page.setDefaultTimeout(10000)
  page.on('pageerror',error=>errors.push(error.name))
  // 禁止选择任何电脑资料。恢复只读取该独立试验包自身已确认的位置，不依赖当前机器的默认窗口大小。
  await app.evaluate(({app,BrowserWindow,dialog},{profile,folder,width})=>{
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder||!globalThis.locationProbe) throw Error('窗口归属不符')
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    dialog.showSaveDialog=async()=>({canceled:true})
    // 只认可当前工作台，禁止调整或借用第二扇窗。
    const windows=BrowserWindow.getAllWindows()
    if(windows.length!==1)throw Error('工作台数量异常')
    windows[0].setContentSize(width,900)
  },{profile,folder,width})
  await page.waitForFunction(width=>innerWidth===width&&innerHeight===900,width)
  // 预载只授予本轮总览和恢复能力。
  assert.ok(await page.evaluate(()=>window.recoveryTrial&&!!window.onInboxChange&&!window.openOrgWindow&&
    !window.checkout&&!window.manualTerminal&&!window.actionApproval))
  return page
}

/** 从经身份核验的区域取输入框。必须等实际姓名与项目同时出现，不能仅据侧栏选中或旧标题通过。 */
async function draft(page,scope,owner,direct=false){
  const chat=page.getByRole('region',{name:direct?'成员对话':'项目负责人对话',exact:true})
  await chat.getByRole('heading',{name:owner+' · '+scope,exact:true}).waitFor()
  return chat.getByLabel('消息草稿',{exact:true})
}

/** 通过原页面保存一次指定草稿。后续不再填同一字符串，便于识别重开后是否读回原任期。 */
async function save(page,field,text){
  await field.fill(text)
  await button(page,'保存草稿').click()
  await page.getByText('已同步',{exact:true}).waitFor()
  assert.equal(await field.inputValue(),text)
}

/** 只读本包约定的一个位置键。核对字段集合及编号归属，不把编号、原话或权限凭据带出窗口。 */
async function position(page,kind){
  const fields=await page.evaluate(()=>{
    const key='bandi.recovery.primary'
    const raw=localStorage.getItem(key)
    if (!raw) return null
    const value=JSON.parse(raw)
    // 同名项目不可由标题区分。对照当前选中的范围后，仅带回字段名用于检查是否多存了敏感内容。
    const scope=document.querySelector('nav.side .nav.active[data-scope-id]')?.getAttribute('data-scope-id')
    if (scope!==value.scopeId) throw Error('本窗原项目编号不符')
    return {kind:value.kind,keys:Object.keys(value).sort()}
  })
  // 上一任职正文、项目名、负责人编号、临时授权和核对号都不能混入位置；成员仅附任职及权限版本。
  const extra=kind==='member'?['postId','permission']:kind==='task'?['taskId','version']:[]
  assert.deepEqual(fields,kind?{kind,keys:['kind','scopeId',...extra].sort()}:null)
}

/** 当前主窗只编辑一份未保存决定。通过原生退出提示核实计数，取消后仍在原卡上，不提交新配置或补充。 */
async function countEdits(ui){
  const {page}=ui
  await button(page,'配置小林').click()
  const engine=page.getByLabel('默认引擎',{exact:true})
  const initial=await engine.inputValue()
  await engine.selectOption(initial==='Codex'?'Antigravity':'Codex')
  // 仅修改任职配置也可能丢失编辑。取消退出后手动还原，不让任职权限变化干扰本轮换任。
  assert.match((await cancel(ui)).detail,/主窗口未保存 · 待提交决定 1/)
  assert.notEqual(await engine.inputValue(),initial)
  await engine.selectOption(initial)
  await button(page,'关闭配置任职').click()
  // 从同一回复转入影响核对时，底稿与决定框只是一份输入。提示不可出现正文或第二份分工编辑。
  const text='本次退出核对的虚构补充'
  await button(page,'回复任务').click()
  const field=page.getByLabel('追加草稿',{exact:true})
  await field.fill(text)
  await button(page,'选择影响步骤').click()
  // 等到核对框实际接管这份输入再探测退出，否则只会测到原回复框的计数。
  await button(page,'记录补充').waitFor()
  const {detail}=await cancel(ui)
  assert.match(detail,/主窗口未保存 · 任务回复 1/)
  assert.doesNotMatch(detail,/分工编辑|本次退出核对/)
  // 放弃编辑只关当前核对，原入口的文字仍应保留。显式清空后才继续换任和重启。
  await button(page,'关闭任务分工').click()
  await button(page,'放弃编辑并关闭').click()
  await button(page,'回复任务').click()
  assert.equal(await field.inputValue(),text)
  // 本轮只测未保存状态，不能留下待提交内容影响后续正常退出。
  await field.fill('')
  await button(page,'关闭追加要求').click()
}

/** 同窗换任后切换项目，核对旧正文已撤下，退出前最后的位置仍指向商城。 */
async function beforeExit(ui,output){
  const {page}=ui
  const [task]=await seedQueue(page)
  // 拆单会清空个人输入框，合并保存的回执可能迟于项目切换。先核实它已保存，再单独测配置和回复计数。
  await page.getByText('草稿已同步',{exact:true}).waitFor()
  await button(page,mall).click()
  await save(page,await draft(page,mall,'小林'),firstDraft)
  await countEdits(ui)
  // 添加独立任职并明确换任。只保留原任务，不通过工作台启动、重试或改派。
  await button(page,'添加任职').click()
  await page.getByLabel('创建专属 Bot',{exact:true}).check()
  await page.getByLabel('专属 Bot 名称',{exact:true}).fill('小周')
  await button(page,'确认任职').click()
  await button(page,'联系小周').waitFor()
  // 在同一工作台确认换任，切到订单保存独立草稿后回到商城，验证最后一次选择决定恢复位置。
  await button(page,'更换负责人').click()
  await page.getByLabel('候选负责人',{exact:true}).selectOption({label:'小周'})
  await button(page,'预览换任').click()
  await button(page,'确认换任').click()
  // 原任期输入不能转交给现任。
  assert.equal(await (await draft(page,mall,'小周')).inputValue(),'')
  await shot(ui,output,'换任撤下旧对话')
  await button(page,orders).click()
  await save(page,await draft(page,orders,'小谭'),otherDraft)
  // 退出前确认最后一次访问已真正写入恢复位置。
  await button(page,mall).click()
  assert.equal(await (await draft(page,mall,'小周')).inputValue(),'')
  await position(page,'lead')
  return task.taskId
}

/** 已启动的新进程核对现任和原项目。重启本身不能恢复审批框或历史权限。 */
async function restarted(ui,output){
  const {page}=ui
  assert.equal(await (await draft(page,mall,'小周')).inputValue(),'')
  await page.getByText('项目负责人 · 小周 · v2',{exact:true}).waitFor()
  await position(page,'lead')
  assert.equal(await page.locator('dialog[open],[data-brief-scope]').count(),0)
  await shot(ui,output,'重启按现任进入商城')
  assert.equal(ui.app.windows().length,1)
}

/** 从主会话直达任务，页面重载后仍对照原任务号与分工版。联系人和审批弹窗均不得自动打开。 */
async function taskLocation({page},taskId){
  await button(page,'主会话').click()
  const card=page.locator('.leadTask[data-task-id="'+taskId+'"]')
  await button(card,'查看任务').click()
  await button(page,'更换负责人').waitFor()
  await position(page,'task')
  // 这一步只重载同一窗口。窄窗的任务详情位于原生抽屉，核对相同的原卡和详情对象。
  await page.reload()
  await button(page,'更换负责人').waitFor()
  await card.waitFor()
  await position(page,'task')
  // 交付人仍属于原分工，不能因项目负责人换任而在恢复时自动改派。
  const detail=await page.locator('aside.right .details').textContent()
  assert.ok(detail.includes(taskId)&&detail.includes('已确认分工 v1')&&detail.includes('交付人小林'))
  assert.equal(await page.locator('dialog[open],[aria-label="消息草稿"]').count(),0)
}

// 在本轮演练的原项目调用真实撤任流程，只补发无正文的失效信号，模拟编辑期间的权限变化。
async function revokeMember({page,app}){
  const scopeId=await page.evaluate(async()=>{
    const scopeId=document.querySelector('nav.side .nav.active[data-scope-id]').dataset.scopeId
    const ask=action=>window.organization({...action,requestId:crypto.randomUUID()})
    const {view}=await ask({op:'visit',targetId:scopeId})
    // 用服务当前修订与一次性影响核对号提交，绝不直接改库或模拟成功回执。
    const postId=view.posts.find(post=>post.name==='小林').id
    const base={scopeId,revision:view.scope.revision,target:{postId}}
    const {reviewId}=await ask({...base,op:'impact'})
    const result=await ask({...base,op:'remove',reviewId})
    if(result.error||result.view.posts.some(post=>post.id===postId))throw Error('原成员仍有任职')
    return scopeId
  })
  // 通知中不含旧任职或草稿，页面必须自行撤下过期操作。
  const owner=await app.browserWindow(page)
  await owner.evaluate((win,id)=>win.webContents.send('org-change',id),scopeId)
}

/** 原成员失权后重载本窗，保留项目，不能改投负责人。 */
async function revoked(ui,output){
  const {page}=ui
  await button(page,'联系小林').click()
  await save(page,await draft(page,mall,'小林',true),privateDraft)
  await position(page,'member')
  // 未撤销时明确的普通任职仍应可定位。同一人以前做过负责人也不能取旧任期输入。
  await page.reload()
  assert.equal(await (await draft(page,mall,'小林',true)).inputValue(),privateDraft)
  // 直接在原任职草稿结尾补字。若仅按“字段变过”保留全文，就会把已失权的原文也留在窗口。
  await button(page,'用本条拟定分工').click()
  const extra='只保留本次追加'
  const local='仅在撤任前本窗改写的验收条件'
  const goal=page.getByLabel('任务目标',{exact:true})
  assert.equal(await goal.inputValue(),privateDraft)
  // 同时编辑含旧消息的目标和原本为空的验收条件，区分局部追加与整段本人输入。
  await goal.fill(privateDraft+extra)
  await page.getByLabel('验收条件',{exact:true}).fill(local)
  await revokeMember(ui)
  await page.getByText(/任职已变化，请刷新/).waitFor()
  const retained=page.getByLabel('本窗未保存文字',{exact:true})
  assert.equal(await retained.inputValue(),extra+'\n\n'+local)
  assert.equal(await retained.isEditable(),false)
  // 允许复制自行改写的文字，但旧任职选项、确认入口与原消息均应从对话框移除。
  const reduced=page.locator('dialog[open]')
  assert.equal(await reduced.locator('select,[data-inbox-plan],.planEditor').count(),0)
  assert.doesNotMatch(await reduced.innerText(),/小林|只留在原成员对话|核对分工|保存草案|确认分工/)
  await shot(ui,output,'撤任仅保留本窗改写')
  // 用户明确放弃剩余输入后才能重新加载，不能靠脚本自动替用户确认放弃。
  await button(page,'关闭本窗文字').click()
  await button(page,'放弃编辑并关闭').click()
  // 失效时旧草稿既不可见也不可编辑。再次进入用新的项目快照核验，只留项目概况。
  await page.reload()
  await page.getByText(/原联系人、权限或任务已变化/).waitFor()
  await page.getByText('项目负责人 · 小周 · v2',{exact:true}).waitFor()
  await position(page,'overview')
  assert.equal(await button(page,'联系小林').count(),0)
  assert.equal(await page.locator('dialog[open],[aria-label="消息草稿"]').count(),0)
  await shot(ui,output,'撤任后只恢复项目概况')
}

/** 仅中断这一档新建包自己的服务。工作台必须先隐藏原项目和过期简报，等待本人选择重连。 */
async function interrupt({app,profile,folder,page}){
  const stopped=await app.evaluate(({app,BrowserWindow},{profile,folder})=>{
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder||BrowserWindow.getAllWindows().length!==1)
      throw Error('失联演练窗口归属不符')
    return globalThis.locationProbe.stop()
  },{profile,folder})
  assert.ok(stopped)
  // 只依赖应用自己的失联通知，不以固定等待推断旧订阅已经撤下。
  await button(page,'重新连接').waitFor()
  assert.equal(await page.locator('[data-brief-scope],.leadTask,dialog[open],[aria-label="消息草稿"]').count(),0)
}

/** 断线后仍须在订单原任期恢复未发文字，不能替用户保存。 */
async function reconnect(ui,output){
  const {page}=ui
  await button(page,orders).click()
  const field=await draft(page,orders,'小谭')
  assert.equal(await field.inputValue(),otherDraft)
  // 先确认本机存的是上一稿，故障后出现不同文字才说明保住了本窗未发内容。
  const unsaved='订单下一轮，尚未提交。'
  await field.fill(unsaved)
  await page.getByText('尚未保存',{exact:true}).waitFor()
  await interrupt(ui)
  await shot(ui,output,'失联待重连')
  await button(page,'重新连接').click()
  assert.equal(await (await draft(page,orders,'小谭')).inputValue(),unsaved)
  await page.getByText('尚未保存',{exact:true}).waitFor()
  // 重新核对当前任期位置。将试验草稿改回已保存文字，便于后续只测试简报和重连。
  await position(page,'lead')
  await shot(ui,output,'重连保留本窗任期编辑')
  await field.fill(otherDraft)
  await page.getByText('已同步',{exact:true}).waitFor()
}

/** 从现有同窗入口新开空白简报。必须重新勾选，不能用上轮查看的项目、字段或手调次序填充。 */
async function emptyBrief(page){
  await button(page,'工作总览').click()
  await button(page,'项目简报').click()
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  await page.locator('.briefProjects input').first().waitFor()
  // 等候选范围已加载再判断空选择，避免把页面尚未渲染当作旧授权已撤销。
  assert.equal(await page.locator('.briefSelection input:checked,[data-brief-scope]').count(),0)
  assert.ok(await button(page,'生成简报').isDisabled())
  await position(page,null)
}

/** 等到真实简报回执被拦在本包主进程。只记录次数，不留查看号、统计字段、卡片和授权凭据。 */
async function pendingBrief(app){
  return app.evaluate(async()=>{
    const trace=globalThis.locationProbe,end=Date.now()+7000
    while (!trace.release&&Date.now()<end) await new Promise(resolve=>setTimeout(resolve,15))
    if (!trace.release) throw Error('未等到本次简报回执')
    return trace.checks
  })
}

/** 撤销一次查看后原卡不再出现。再明确发起新查看，重连后放行原服务的迟到应答，核对无自动复查。 */
async function oldBrief(ui,output){
  const {app,page}=ui
  await emptyBrief(page)
  await choose(page,[orders],['待决定数'])
  await generate(page,[orders])
  // 第一轮明确移除授权，后面独立测试第二次主动请求在失联期间迟到的情况。
  await button(row(page,orders),'移除本次授权').click()
  await page.getByText('已移除本次授权。',{exact:true}).waitFor()
  assert.equal(await page.locator('[data-brief-scope]').count(),0)
  // 主窗重载只能回到未授权状态。先计数，再经历重载和手动打开空简报，不能悄悄重查上一轮。
  const revoked=await app.evaluate(()=>globalThis.locationProbe.checks)
  await page.reload()
  await button(page,'拆分任务').waitFor()
  await emptyBrief(page)
  assert.equal(await app.evaluate(()=>globalThis.locationProbe.checks),revoked)
  // 仅暂停下一次实际取得卡片的应答，不能把重载时的空列表当作一条迟到简报。
  await choose(page,[orders],['待决定数'])
  await app.evaluate(()=>{globalThis.locationProbe.hold=true})
  await button(page,'生成简报').click()
  const requested=await pendingBrief(app)
  assert.ok(requested>revoked)
  // 迟到的真实卡片只能在原服务恢复前取到。此时切断服务，连回后不再具有原查看授权。
  await interrupt(ui)
  await button(page,'重新连接').click()
  await button(page,'拆分任务').waitFor()
  await emptyBrief(page)
  // 新服务进入未授权页面后才放行旧卡片，给界面处理迟到通知和重新渲染的机会。
  await app.evaluate(()=>globalThis.locationProbe.release())
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))
  // 对照本机接收次数及实际行，既不能触发新请求，也不能短路重验直接展示旧结果。
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  assert.equal(await page.locator('.briefSelection input:checked,[data-brief-scope]').count(),0)
  const current=await app.evaluate(()=>globalThis.locationProbe.checks)
  assert.equal(current,requested)
  await shot(ui,output,'重连不恢复旧简报')
  return {原卡已撤下:true,重载后自动查询:0,重连后自动查询:current-requested,迟到卡片:0}
}

/** 每档只由本轮夹具建立和重开一次原库，退出前明确放行本包原生确认。返回值不含任务编号、草稿与路径。 */
export async function checkLocation(width,output){
  const data=await fixture({queue:true,recovery:true,plugins:[probe]})
  const ui={...data,width,files:[],errors:[]}
  let child=ui.app.process()
  try {
    // 必须验证首个进程已正常退出，后续位置才确实来自同库重开。
    ui.page=await attach(ui,await ui.app.firstWindow())
    const taskId=await beforeExit(ui,output)
    await finishFiles(ui)
    assert.equal(child.exitCode,0)
    // 只用刚退出进程的重开闭包，不重建任务，不改原库，也不复用任何其他测试包。
    ui.app=await data.reopen()
    child=ui.app.process()
    ui.page=await attach(ui,await ui.app.firstWindow())
    await restarted(ui,output)
    // 先重载仍有效的原任务，再撤销原成员，分别覆盖正常恢复和降级到项目概况。
    await taskLocation(ui,taskId)
    await revoked(ui,output)
    // 中断安排在换任和原成员撤权之后，分别检查新权限与旧摘要的边界。
    await reconnect(ui,output)
    const brief=await oldBrief(ui,output)
    assert.deepEqual(ui.errors,[])
    assert.equal(ui.app.windows().length,1)
    return {宽度:width,高度:900,同库重启:true,窗口数:1,主窗现任:'小周',原草稿转交:false,
      重载定位原任务:true,成员撤任后:'项目概况',同窗重连:true,未提交原稿保留:true,
      撤任后仅保留本人改写:true,配置未保存计数:1,回复转核对计数:1,
      简报:brief,截图:ui.files}
  } finally {
    // 任一阶段失败都只收尾当前仍在运行的试验包，不重复向已经退出的进程发起关闭。
    if (child.exitCode===null) await finishFiles(ui)
  }
}

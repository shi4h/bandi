import assert from 'node:assert/strict'
import {lstatSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {button} from './home-check.mjs'
import {seedQueue} from './queue-setup.mjs'
import {prepareQuestion} from './send-smoke.mjs'
import {shot} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'

const saved='只保存商城登录的核对说明。'
const edited='商城补充草稿，尚未保存。'
const material={name:'次日安排.txt',location:'第 2 段',excerpt:'明天上午十点在蓝屋讨论样稿。',
  question:'只核对虚构的次日安排，保留草稿。'}

/** 只延迟本机服务已经成功返回的检测，不修改结果。服务停止入口只在本次试验主进程持有，窗口无权调用。 */
function observe(handle,stop) {
  const trace=globalThis.engineProbe={stop,hold:false,release:null}
  // 将原窗口和原意图交给组织服务。只有检测成功时才允许暂缓一次原回执，不能合成检测结果。
  return async (event,action)=>{
    const reply=await handle(event,action)
    if (action.op!=='engineCheck'||!reply.engineCheck) return reply
    // 只留本次原项目的核对依据。标识不写入档案，迟到的回执必须与原请求完全匹配。
    const {scopeId,revision}=reply.engineCheck
    if (action.scopeId!==scopeId||action.revision!==revision||action.requestId!==reply.requestId) throw Error('检测目标不符')
    // 除本人指定的一次延迟外，所有请求都在原来的边界内即时返回。
    if (trace.hold) {
      trace.hold=false
      trace.held={scopeId,revision}
      await new Promise(resolve=>{trace.release=resolve})
      trace.release=null
    }
    return reply
  }
}

/** 仿照简报迟到验证，仅包裹临时构建的组织入口。原 IPC 处理器仍负责验窗、核权和获取真实结果。 */
const probe={
  name:'dual-unavailable',
  /** 只替换新包主进程内唯一的组织入口注册点。若注册方式变化立即停下，不创建无效探针。 */
  setup(build) {
    build.onLoad({filter:/[\\/]desktop[\\/]main\.ts$/},({path})=>{
      const source=readFileSync(path,'utf8')
      const target="ipcMain.handle('organization',organization)"
      assert.equal(source.split(target).length,2)
      // 使用该临时主进程已有的子服务对象，不按名称或进程号搜索、不接触其他应用。
      const wrapper='('+observe.toString()+')(organization,()=>worker?.kill())'
      return {loader:'ts',contents:source.replace(target,"ipcMain.handle('organization',"+wrapper+")")}
    })
  }
}

/** 校验专用包和只指向新根的工具搜索路径。三档各保留同一主窗口，不向页面注入文件、终端和队列能力。 */
async function setup(data,width) {
  const {app,root,profile,folder}=data
  const page=await app.firstWindow(),errors=[]
  page.setDefaultTimeout(10000)
  page.on('pageerror',error=>errors.push(error.name))
  app.on('window',()=>errors.push('意外开窗'))
  // 对话框不能取用本机资料；文件占位只在验证这份应用的隔离环境后创建。
  await app.evaluate(({app,BrowserWindow,dialog},{root,profile,folder,width})=>{
    const windows=BrowserWindow.getAllWindows()
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder||process.env.PATH!==root||
      windows.length!==1||!globalThis.engineProbe) throw Error('独立测试包不匹配')
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    dialog.showSaveDialog=async()=>({canceled:true})
    windows[0].setContentSize(width,900)
  },{root,profile,folder,width})
  await page.waitForFunction(width=>innerWidth===width&&innerHeight===900,width)
  assert.ok(await page.evaluate(()=>!!window.organization&&!window.queueTrial&&!window.checkout&&!window.manualTerminal&&
    !window.actionApproval&&!window.reviewDelivery&&!window.onQueueChange))
  return {...data,page,width,errors,files:[]}
}

/** 只读核对本次新建库。分工与执行前后应一致，个人选段草稿由用户另行录入，单独返回便于比对。 */
async function ledger({app,root,profile,folder,database}) {
  const result=await app.evaluate(({app},{root,profile,folder,database,saved,material})=>{
    const {join}=process.getBuiltinModule('node:path')
    const {lstatSync}=process.getBuiltinModule('node:fs')
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder||profile!==join(root,'profile')||
      folder!==join(root,'app')||database!==join(profile,'bandi-p2.sqlite')) throw Error('检测库归属不符')
    // 拒绝目录替换、软链接和多链接库，核实应用与结构版本后只查这轮的计数和预设草稿匹配结果。
    const info=lstatSync(database)
    if (!info.isFile()||info.nlink!==1||![root,folder,profile].every(path=>lstatSync(path).isDirectory())) throw Error('检测库位置已变')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      if (db.prepare('PRAGMA application_id').get().application_id!==0x42445032||
        db.prepare('PRAGMA user_version').get().user_version!==5) throw Error('隔离库标识不符')
      // 使用同一份读快照；即使步骤后来回到等待，既有尝试、领取或调用记录也不能忽略。
      db.exec('BEGIN')
      /** 仅对下列本地固定查询取计数，原始主键、正文和路径均不离开本次临时包。 */
      const count=sql=>db.prepare(sql).get().n
      const work={已确认分工:count('SELECT count(*) n FROM plan_versions'),
        等待工作:count("SELECT count(*) n FROM queue_items WHERE state='queued' AND attemptId IS NULL"),
        任期:count('SELECT count(*) n FROM org_lead_terms WHERE endedAt IS NULL'),
        // 不返回草稿原文。确认未保存的编辑没有替换已保存草稿，也没有落入另一项目。
        已保存任期稿:count("SELECT count(*) n FROM org_lead_terms WHERE draft<>''"),
        商城原稿匹配:!!db.prepare("SELECT 1 FROM org_lead_terms t JOIN org_scopes s ON s.id=t.scope "+
          "WHERE s.name='A 商城' AND t.endedAt IS NULL AND t.name='小林' AND t.draft=? AND t.override='Antigravity'").get(saved),
        // 只检查本次应用账本，不以这些数值推断整台设备的外部访问或客户端状态。
        问答尝试:count('SELECT count(*) n FROM attempts'),问答调用:count('SELECT coalesce(sum(calls),0) n FROM attempts'),
        任务领取:count('SELECT count(*) n FROM task_runs'),分工模拟尝试:count('SELECT count(*) n FROM plan_sample_attempts'),
        队列领取:count('SELECT count(*) n FROM queue_attempts'),队列计量:count('SELECT count(*) n FROM queue_calls')}
      // 末次明确选择的是 Antigravity。库内只比对本次主会话草稿与独占新文件的准确位置，不按记录中的路径开文件。
      const chat={主会话稿件匹配:!!db.prepare("SELECT 1 FROM chats WHERE title='主会话' AND body=? AND engine='Antigravity'").get(material.question),
        主会话选段匹配:!!db.prepare("SELECT 1 FROM sources s JOIN chats c ON s.scope=c.scope AND s.chat=c.id "+
          "WHERE c.title='主会话' AND s.path=? AND s.location=? AND s.version<>''").get(join(root,material.name),material.location),
        引用数:count('SELECT count(*) n FROM sources'),
        // 另一会话既不能复制主会话文字，也不能继承本次引擎。项目任期稿仍按上面的独立记录判定。
        其他会话稿件数:count("SELECT count(*) n FROM chats WHERE title<>'主会话' AND (body<>'' OR engine<>'')")}
      return {work,chat}
    } finally {db.close()}
  },{root,profile,folder,database,saved,material})
  assert.deepEqual(result.work,{已确认分工:3,等待工作:3,任期:2,已保存任期稿:1,商城原稿匹配:true,
    问答尝试:0,问答调用:0,任务领取:0,分工模拟尝试:0,队列领取:0,队列计量:0})
  return result
}

/** 每次进入按当前项目、负责人及对应的原任务定位，不能把已离开的项目或任期当作当前联系人。 */
async function project(page,item) {
  await button(page.locator('nav.side'),item.scope).click()
  const chat=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await chat.getByRole('heading',{name:item.owner+' · '+item.scope,exact:true}).waitFor()
  const step=page.locator('.leadTask[data-task-id="'+item.taskId+'"] .taskSteps [data-work-id]')
  await step.waitFor()
  return {...item,chat,stepId:await step.getAttribute('data-work-id'),draft:chat.getByLabel('消息草稿',{exact:true}),
    engine:chat.getByLabel('本次引擎',{exact:true}),dialog:page.getByRole('dialog',{name:'项目引擎检查',exact:true})}
}

/** 本次对话覆盖为另一款，已经确认的任务仍应按原引擎列出。先存一份草稿，再保留不同的未提交编辑。 */
async function saveDraft(contact) {
  await contact.draft.fill(saved)
  await contact.engine.selectOption('Antigravity')
  await button(contact.chat,'保存草稿').click()
  await contact.chat.getByText('已同步',{exact:true}).waitFor()
  assert.equal(await contact.draft.inputValue(),saved)
  await contact.draft.fill(edited)
  await contact.chat.getByText('尚未保存',{exact:true}).waitFor()
}

/** 检查打开和重查均只读。当前步骤、任务和分工版必须全部对应，不能仅根据项目或步骤名称相似作判断。 */
async function inspect(contact,status) {
  const {dialog,scope,owner,title,taskId,stepId}=contact
  await dialog.locator('[data-engine="Codex"]').getByText(status,{exact:true}).waitFor()
  const checked=await dialog.locator('time').getAttribute('datetime')
  assert.ok(Number.isFinite(Date.parse(checked)))
  const labels=await dialog.locator('[data-engine] .pill').allTextContents()
  assert.deepEqual(labels,[status,'未检测到'])
  // 缺失、未核实与仅发现命令入口都不能开放实际执行，也不能用模拟结果宣称通过。
  const lead=await dialog.locator('.engineLead').innerText()
  assert.ok(lead.includes(scope)&&lead.includes(owner))
  const local=await dialog.locator('.engineLocal').innerText()
  for (const word of ['保存草稿','模拟结果不能证明真实引擎可用','不发送项目资料','不会自动切换账号或模型']) assert.ok(local.includes(word))
  const step=dialog.locator('.engineSteps [data-engine-step]')
  assert.equal(await step.count(),1)
  // 已保存稿覆盖了对话引擎，不会因此改写已确认分工中的步骤配置。
  assert.ok(await step.getAttribute('data-engine-step')===stepId&&await step.getAttribute('data-engine-task')===taskId)
  assert.equal(await step.getAttribute('data-step-engine'),'Codex')
  const text=await step.innerText()
  assert.equal(text.split(title).length,2)
  assert.ok(text.includes(owner+' · 等待中 · 已确认分工 v1'))
  assert.deepEqual(await dialog.locator('[role=alert]').allTextContents(),[])
  return {项目:scope,负责人:owner,本机检测时间:checked,Codex:labels[0],Antigravity:labels[1],当时指定引擎:await step.locator('.pill').innerText()}
}

/** 分开展开各自的限制，核对身份、范围、记忆、权限与操作生命周期均未获项目执行资格。 */
async function restrictions(dialog,engine) {
  const area=dialog.locator('[data-engine="'+engine+'"]')
  await area.locator('summary').click()
  const lines=await area.locator('details p.explain').allTextContents()
  assert.equal(lines.length,5)
  const text=lines.join(' ')
  for (const word of ['客户端版本','资料','摘要','原生只读','命令审批','启动与停止']) assert.ok(text.includes(word))
  assert.ok(text.includes(engine==='Codex'?'当前账号':'隔离登录'))
  return lines.length
}

/** 只在新根创建一个不可当作有效客户端的空文件。检测元数据变化，不运行占位入口，不改本机 PATH。 */
async function unavailable(ui,contact,output) {
  const {page,root}=ui,{dialog}=contact
  await button(page,'检查引擎').click()
  const empty=await inspect(contact,'未检测到')
  await shot(ui,output,'项目未检测到客户端')
  const missing=await restrictions(dialog,'Antigravity')
  // 只写一次，若文件或入口已存在立即中止。对照另一款仍缺失，不能凭命令文件存在认定登录或授权。
  assert.ok(lstatSync(root).isDirectory())
  const file=join(root,'codex.cmd')
  writeFileSync(file,'',{flag:'wx'})
  assert.equal(lstatSync(file).size,0)
  await button(dialog,'重新检测').click()
  const restricted=await inspect(contact,'受限')
  assert.ok(Date.parse(restricted.本机检测时间)>Date.parse(empty.本机检测时间))
  const found=await restrictions(dialog,'Codex')
  await shot(ui,output,'占位入口仍受限')
  // 原生关闭归还焦点。检测前后的未保存草稿和单次覆盖保持独立，提交任期稿仍须本人另点保存。
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await retained(contact)
  return {搜索范围:'仅本次新建目录，初始无客户端入口',初检:empty,复检:restricted,
    对照:'仅增加零字节 codex.cmd，仅验证入口受限，未启动真实客户端。',未通过项数:{Codex:found,Antigravity:missing}}
}

/** 原草稿仍属同一任期，重查、离线重连和跨项目往返均不能替本人发送、保存或更换收件人。 */
async function retained(contact) {
  assert.equal(await contact.draft.inputValue(),edited)
  assert.equal(await contact.engine.inputValue(),'Antigravity')
  await contact.chat.getByText('尚未保存',{exact:true}).waitFor()
  assert.ok(await button(contact.chat,'保存草稿').isEnabled())
}

/** 仅暂缓已通过原服务校验的一次答复。必须实际观察到它被拦在返回途中，不能以等待时间推断发生了竞态。 */
async function delayCheck({app,page},contact) {
  await app.evaluate(()=>{globalThis.engineProbe.hold=true})
  await button(page,'检查引擎').click()
  await contact.dialog.getByRole('status').waitFor()
  const original=await app.evaluate(async()=>{
    const trace=globalThis.engineProbe,end=Date.now()+7000
    while (!trace.release&&Date.now()<end) await new Promise(resolve=>setTimeout(resolve,15))
    if (!trace.release||!trace.held) throw Error('未截获本次成功检测回执')
    return trace.held
  })
  // 正在检测时允许收起。原项目的联系人、未发编辑和已确认分工入口仍在。
  await button(contact.dialog,'返回项目').click()
  await contact.dialog.waitFor({state:'hidden'})
  await retained(contact)
  return original
}

/** 重放旧项目的检查范围和向只读检查附带额外意图都应被拒绝，不能从另一个项目取回工作清单。 */
async function denied(page,original) {
  const codes=await page.evaluate(async original=>{
    const result=[]
    for (const fields of [original,{...original,engine:'Codex'}]) {
      const reply=await window.organization({op:'engineCheck',requestId:crypto.randomUUID(),...fields})
      if (reply.engineCheck||reply.view||reply.cards||!reply.error) throw Error('旧项目检测返回了内容')
      result.push(reply.error)
    }
    return result
  },original)
  assert.deepEqual(codes,['SCOPE_DENIED','INVALID_REQUEST'])
  return {跨项目:codes[0],额外字段:codes[1]}
}

/** 先取得订单项目的完整回执，再放行旧商城结果。保留新项目检测时间和目标，不能以旧内容重新填充。 */
async function lateResult(ui,contact,item,output) {
  const original=await delayCheck(ui,contact)
  const other=await project(ui.page,item)
  assert.equal(await other.draft.inputValue(),'')
  assert.equal(await other.engine.inputValue(),'')
  await button(ui.page,'检查引擎').click()
  const before=await inspect(other,'受限')
  // 在两次窗口绘制后核对原始显示，另验旧范围主动重查也不能穿过当前项目绑定。
  await ui.app.evaluate(()=>globalThis.engineProbe.release())
  await ui.page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))
  const rejected=await denied(ui.page,original)
  assert.deepEqual(await inspect(other,'受限'),before)
  assert.ok(!(await other.dialog.innerText()).includes(contact.scope))
  await shot(ui,output,'订单项目忽略商城迟到回执')
  return {当前项目:before,旧回执未覆盖:true,...rejected}
}

/** 中断仅限本包正在运行的独立子服务。主窗应撤下旧检查，回到个人聊天，明确重连后原任期稿仍可取回。 */
async function reconnect(ui,item,output) {
  const {app,profile,folder,page}=ui
  const stopped=await app.evaluate(({app,BrowserWindow},{profile,folder})=>{
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder||BrowserWindow.getAllWindows().length!==1)
      throw Error('本次服务归属不符')
    return globalThis.engineProbe.stop()
  },{profile,folder})
  assert.ok(stopped)
  // 本地服务失联与没有合格引擎是不同状态。旧弹窗消失后仍不得自动连接、发送或改投。
  const retry=button(page,'重新连接')
  await retry.waitFor()
  assert.equal(await page.locator('dialog[open],.engineSteps').count(),0)
  await shot(ui,output,'检测时本地服务失联')
  await retry.click()
  await retry.waitFor({state:'hidden'})
  // 重连不会自动打开先前的检测。再次显式进入原项目，未保存文字依旧在原联系人上。
  const contact=await project(page,item)
  await retained(contact)
  assert.equal(await page.locator('dialog[open]').count(),0)
  await shot(ui,output,'重连保留商城任期编辑')
  await button(page,'检查引擎').click()
  const status=await inspect(contact,'受限')
  await button(contact.dialog,'返回项目').click()
  await retained(contact)
  return status
}

/** 只在本包新根独占写入一份三段虚构资料。首尾长度不同，便于区分误选整份、相邻段和准确选段。 */
function newMaterial(root) {
  assert.ok(lstatSync(root).isDirectory())
  const file=join(root,material.name)
  writeFileSync(file,['第一段不选。',material.excerpt,'末段仅为排除对照。'].join('\n\n'),{flag:'wx'})
  // 选择器只准返回这一份新建的单链接常规文件，不从已有目录挑选文件。
  const info=lstatSync(file)
  assert.ok(info.isFile()&&info.nlink===1)
  return file
}

/** 核对编辑器实际保留的问题、引擎和附件。切回时不重新填写或重选，避免掩盖本地草稿丢失。 */
async function checkDraft(page,engine) {
  assert.equal(await page.getByLabel('草稿',{exact:true}).inputValue(),material.question)
  assert.equal(await page.getByLabel('本次引擎',{exact:true}).inputValue(),engine)
  const chips=page.locator('.attachments .chip')
  assert.equal(await chips.count(),1)
  await button(chips,material.name+' · '+material.location).waitFor()
}

/** 预检只显示明确选择的一段及其字数。核对入口状态来自本次复检，问答检查不能代替真实引擎资格。 */
async function verifyQuestion(page,review,engine,status) {
  await page.getByText(engine+' 未通过个人问答验证，已保留草稿',{exact:true}).waitFor()
  await checkDraft(page,engine)
  const box=review.locator('.reviewBox')
  await box.getByText(/仅可本地预览/).waitFor()
  // 问题和资料各按正文统计。附件行还须指向同一位置，不能以同名整份或相邻段代替。
  const chars=[...material.excerpt].length
  assert.ok((await box.innerText()).includes('问题 '+[...material.question].length+' 字 · 资料 '+chars+' 字'))
  const row=box.locator('.pair')
  assert.equal(await row.count(),1)
  assert.equal(await row.locator('.flex').innerText(),material.name+' · '+material.location)
  // 首个摘录只有一个编号，不能因入口存在就生成发送确认或启动尝试。
  assert.deepEqual(await row.locator('small').allInnerTexts(),['#1',chars+' 字'])
  assert.ok(await button(page,'发送').isDisabled())
  assert.equal(await button(page,'确认发送').count(),0)
  const count=await review.locator('.pair .mute').count()
  assert.equal(count,4)
  return {本次引擎:engine,入口状态:status,选段:material.location,所选字数:chars,
    草稿匹配:true,仅本地预览:true,未核实项:count,可发送:false}
}

/** 首次预检后离开主会话核查隔离。另一聊天应为空白，切回后保留刚才的草稿、选段和单次引擎。 */
async function revisitQuestion(page) {
  const nav=page.locator('nav.side')
  await button(nav,'资料 Bot').click()
  await page.locator('.top').getByRole('heading',{name:'资料 Bot',exact:true}).waitFor()
  assert.equal(await page.locator('.attachments .chip').count(),0)
  assert.equal(await page.getByLabel('草稿',{exact:true}).inputValue(),'')
  assert.equal(await page.getByLabel('本次引擎',{exact:true}).inputValue(),'')
  // 等待重新订阅原对话，再查实际值，不能凭切换前缓存的控件或默认选项判断。
  await button(nav,'主会话').click()
  await page.locator('.top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await checkDraft(page,'Codex')
}

/** 由已保存引用回到同一版原件，核对选中位置和正文。只关闭预览，不再次确认或写回选材。 */
async function checkExcerpt(page) {
  await button(page.locator('.attachments'),material.name+' · '+material.location).click()
  const modal=page.getByRole('dialog',{name:'资料预览'})
  await modal.waitFor()
  const selected=modal.locator('label.part:has(input:checked)')
  // 原件保留三段，只有第二段应为选中状态，另外两段仅供本地定位，不能带入前面的预检。
  assert.equal(await modal.locator('label.part').count(),3)
  assert.equal(await selected.locator('span').innerText(),material.location)
  assert.equal(await selected.locator('p').innerText(),material.excerpt)
  assert.ok(await button(modal,'确认引用').isDisabled())
  await button(modal,'取消').click()
  await modal.waitFor({state:'hidden'})
  await checkDraft(page,'Antigravity')
}

/** 两款客户端共用同一份已选草稿。仅首次替换选择器，第二次只改引擎，不重复添加资料或覆盖问题。 */
async function blockedQuestions(ui,output,status) {
  const {page,app,root}=ui
  await button(page.locator('nav.side'),'主会话').click()
  const selector=page.getByLabel('本次引擎',{exact:true})
  await selector.selectOption('Codex')
  const first=await prepareQuestion({app,page,question:material.question,files:[newMaterial(root)],locations:[material.location]})
  // 禁用进一步选择；后续若错误地重新打开文件选择器，不能凭夹具再提供一次相同的路径。
  await app.evaluate(({dialog})=>{dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})})
  const restricted=await verifyQuestion(page,first,'Codex',status.Codex)
  await shot(ui,output,'占位入口仅可预览问答')
  await button(first,'关闭核对').click()
  await revisitQuestion(page)
  // 另一款完全缺失时仍可在原会话核对同一段资料。必须走界面重新预检，不复用第一份结论。
  await selector.selectOption('Antigravity')
  await button(page,'核对发送内容').click()
  const second=page.getByRole('region',{name:'发送前核对'})
  const missing=await verifyQuestion(page,second,'Antigravity',status.Antigravity)
  await button(second,'关闭核对').click()
  await checkExcerpt(page)
  return [restricted,missing]
}

/** 在独立临时包完整验证一档窗口。三份分工真实保存但不接队列执行端，无客户端占位文件进入真实调用。 */
export async function checkUnavailable(width,output) {
  const data=await fixture({queue:false,checkout:false,plugins:[probe]})
  try {
    const ui=await setup(data,width)
    const [mall,orders]=await seedQueue(ui.page)
    const contact=await project(ui.page,mall)
    await saveDraft(contact)
    // 比较同一新库中原有工作的执行记录。迟到回执和失联重连都不能触发问答发送或队列领取。
    const {work:before,chat:initial}=await ledger(ui)
    assert.equal(initial.引用数,0)
    const tools=await unavailable(ui,contact,output)
    const late=await lateResult(ui,contact,orders,output)
    const afterReconnect=await reconnect(ui,mall,output)
    const questions=await blockedQuestions(ui,output,afterReconnect)
    // 末次草稿和引用必须写入主会话。新增一份本地选段属于主动编辑，不能把它视作执行计数变化。
    const {work:after,chat}=await ledger(ui)
    assert.deepEqual(chat,{主会话稿件匹配:true,主会话选段匹配:true,引用数:1,其他会话稿件数:0})
    assert.deepEqual(after,before)
    // 检查整个过程未更换主窗口、增加副窗或隐藏页面异常。只带出中文计数和虚构项目观察。
    assert.deepEqual(ui.errors,[])
    assert.equal(ui.app.windows().length,1)
    assert.ok(ui.app.windows()[0]===ui.page)
    return {宽度:width,高度:900,原主窗:1,客户端入口:tools,迟到与越界:late,显式重连后:afterReconnect,
      任期未保存编辑保留:true,个人问答预检:questions,个人草稿复查:{...chat,切换后保留:true,原文定位匹配:true},
      检测前:before,检测后:after,截图:ui.files}
  } finally {await finishFiles(data)}
}

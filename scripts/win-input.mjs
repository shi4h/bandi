import assert from 'node:assert/strict'
import {lstatSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button,recorder} from './home-check.mjs'
import {idle,inWindow,resize} from './win-window.mjs'

const widths=[1440,1280,1024]
/** 为各档构造独立的已知草稿，第二行专门校验换行和移焦后的输入位置。 */
const phrase=width=>'虚构中文草稿 '+width+'\n第二行'

/** 在隔离主会话等待草稿可编辑，返回启动耗时。专用工作台隐藏工具探测区，改核实逐题权限和未准入状态。 */
async function previewReady({page,field,at,acceptance}) {
  await field('草稿').waitFor()
  await page.waitForFunction(()=>document.querySelector('textarea[aria-label="草稿"]')?.readOnly===false)
  const elapsed=Math.round(performance.now()-at)
  // 空草稿也会禁用发送，另核对有效权限，防止已授予真实投递的窗口被当成预览。
  const right=page.locator('aside.right')
  const permission=acceptance==='base'?/有效权限\s*逐题核对后只读$/:/有效权限\s*仅本地预览$/
  assert.equal(await right.locator('.details .pair').filter({hasText:permission}).count(),1)
  // 隐藏路径探测并不表示已通过准入，当前应用状态和服务探测结果分别复验。
  assert.equal(await right.getByText('未检测到',{exact:true}).count(),acceptance==='base'?0:2)
  assert.ok(await button(page,'发送').isDisabled())
  return elapsed
}

/** 普通包与环回负载仍只允许个人预览。返回启动至可编辑的毫秒数，不因另有演练包而接受试验桥。 */
export async function ready(ui) {
  const elapsed=await previewReady(ui)
  const {page}=ui
  // 普通预览也要求单窗。即使接口值为空，暴露额外开窗属性也应当拒绝。
  assert.ok(await page.evaluate(()=>!('orgSecondary' in window)&&!('openOrgWindow' in window)&&
    !window.organization&&!window.manualTerminal&&!window.onManualTerminal&&
    !window.checkout&&!window.fileTrial&&!window.reviewDelivery&&!window.actionApproval))
  return elapsed
}

/** 实装与目录版共用同一单窗要求。只有显式基础验收才要求工作台桥，旧试用版仍须拒绝审批和交付。 */
export async function trialWindow(page,mode) {
  const valid=await page.evaluate(base=>{
    if(('orgSecondary' in window)||('openOrgWindow' in window))return false
    // 必须在同一窗口同时观察到恢复、队列和文件演练标记，不能拼接三份独立程序的结果。
    if(window.recoveryTrial!==true||window.queueTrial!==true||window.fileTrial!==true||
      typeof window.organization!=='function'||typeof window.onQueueChange!=='function')return false
    // 同版要同时具备工作台各桥，旧版不得凭额外的桥冒充同一测试目标。
    const workbench=[window.actionApproval,window.onActionChange,window.reviewDelivery,window.bandi?.codex,window.bandi?.projectRun]
    if(base?!workbench.every(entry=>typeof entry==='function'):workbench.some(Boolean))return false
    const mainOnly=[window.manualTerminal,window.onManualTerminal,window.checkout,window.onInboxChange]
    return mainOnly.every(entry=>typeof entry==='function')
  },mode==='base')
  assert.ok(valid,'主窗的演练权限不符')
  if(mode==='base')await unverified(page)
}

/** 只查询工作台自身状态，绝不触发验证或提议。缺少可用控制器时必须没有操作入口，不能把空闲当作已验证。 */
async function unverified(page) {
  const states=await page.evaluate(async()=>[await window.bandi.codex('status'),await window.bandi.projectRun('status')])
  assert.deepEqual(states,[{state:'idle'},{state:'unavailable',bytes:0}])
  const project=page.getByRole('region',{name:'虚构项目提议'})
  await project.getByText('无可用提议通道',{exact:true}).waitFor()
  assert.equal(await button(project,'核对虚构项目').count(),0)
}

/** 先核对空主会话再造样，返回启动至草稿可用的耗时。重开原库只复查权限和收件人，不覆盖原稿与工作卡。 */
export async function trialHome(ui,fresh) {
  const elapsed=await previewReady(ui)
  await trialWindow(ui.page,ui.acceptance)
  if(ui.acceptance==='base')await button(ui.page,'验证第三方 Codex').waitFor()
  await recipient(ui.page)
  if(!fresh)return elapsed
  // 创建新任务前检查现状，避免脚本填入样本覆盖串入的旧稿，导致跨配置泄漏被漏报。
  assert.ok(await ui.field('草稿').inputValue()==='','新配置不应出现原有草稿')
  assert.equal(await ui.page.locator('[data-plan-draft],[data-task-id]').count(),0)
  return elapsed
}

/** 从主窗真实控件切换详情。窄屏核对抽屉接管和归还焦点，宽屏核对常驻栏可来回折叠。 */
async function details({page,click},width,record) {
  // Mira 的快捷导轨也是 aside。只查详情栏，避免把始终可见的导轨当成未收起的详情。
  const aside=page.locator('aside.right')
  const narrow=width===1024
  assert.equal(await aside.isVisible(),!narrow)
  // 先定位接收方所在的个人空间。即使旧详情还在 DOM，也不应把其他页面当作本次对话。
  assert.ok(await page.locator('.top').getByText('个人空间').isVisible())
  await click('切换详情')
  // 窄屏由独立对话框显示详情，原侧栏始终隐藏。混用两个节点会把正确的抽屉误判成未打开。
  assert.equal(await aside.isVisible(),false)
  if(narrow) {
    assert.ok(await page.getByRole('dialog',{name:'对话详情'}).isVisible())
    assert.ok(await focused(button(page,'关闭详情')))
    await record.shot('详情抽屉')
    // 按 Escape 后必须回到原触发控件，不能把下一次按键落进隐藏栏。
    await page.keyboard.press('Escape')
    assert.ok(await focused(button(page,'切换详情')))
  } else await click('切换详情')
  assert.equal(await aside.isVisible(),!narrow)
}

/** 检查目标控件是否真的持有浏览器焦点，避免把选中样式误当成键盘可操作。 */
function focused(locator) {
  return locator.evaluate(node=>node===document.activeElement)
}

/** 通过 Chromium 合成协议进入预编辑并提交汉字，只记录事件种类与焦点，不宣称验证 Windows 候选窗。 */
async function compose(page,draft) {
  const session=await page.context().newCDPSession(page)
  const phases=await draft.evaluateHandle(input=>{
    const audit={预编辑:false,合成输入:false,结束:false,失焦:false}
    // 在这次输入期间就地观察浏览器事件，结束后只带回布尔量，不传播按键内容。
    input.addEventListener('compositionstart',()=>{audit.预编辑=true},{once:true})
    input.addEventListener('compositionend',()=>{audit.结束=true},{once:true})
    // 必须实际收到带合成状态的输入，而不是直接填入最后结果。
    input.addEventListener('input',event=>{if(event.isComposing)audit.合成输入=true},{once:true})
    input.addEventListener('blur',()=>{audit.失焦=true},{once:true})
    return audit
  })
  try {
    const start=performance.now()
    // 先看到仍未转换的拼写，才能证明待选文字和最终汉字是两次不同的浏览器输入。
    await session.send('Input.imeSetComposition',{text:'xugou',selectionStart:5,selectionEnd:5})
    assert.equal(await draft.inputValue(),'xugou')
    // 仅提交本轮虚构文字，不能以切换会话、点发送或直接写数据库来制造草稿。
    await session.send('Input.insertText',{text:'虚构中文草稿'})
    assert.equal(await draft.inputValue(),'虚构中文草稿')
    const elapsed=Math.round(performance.now()-start)
    // 不仅核对结果，还需证明整个预编辑期间输入框一直持有焦点。
    assert.deepEqual(await phases.jsonValue(),{预编辑:true,合成输入:true,结束:true,失焦:false})
    return elapsed
  } finally {
    await phases.dispose()
    await session.detach()
  }
}

/** 检查真实会话标题和详情中的收件对象，窄屏沿用与抽屉同源的详情，不为读取而打断输入焦点。 */
export async function recipient(page) {
  assert.equal(await page.locator('main.chat .top h2').innerText(),'主会话')
  // 已装试用版和 Mira 共用详情容器，只有新版使用分卡，须避开同为 aside 的快捷导轨。
  assert.equal(await page.locator('aside.right .details .row b').first().textContent(),'资料 Bot')
}

/** 仅打开本地核对，逐项确认缺证原因。关闭后仍须保留本档合成文字，按钮不能让用户误以为已可发送。 */
async function restricted(page,record,body) {
  const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
  for(const text of ['4 道虚构题','可能计费','HTTP 明文','仅限虚构问题和虚构资料'])
    assert.ok((await panel.innerText()).includes(text))
  await button(page,'核对发送内容').click()
  const review=page.getByRole('region',{name:'发送前核对'})
  await review.waitFor()
  // 未验证时只读原稿，不能出现实际收件方或已通过的权限项。
  assert.equal(await review.locator('.questionBody p').textContent(),body)
  assert.deepEqual(await review.locator(':scope > .pair b').allInnerTexts(),['身份与目标','资料范围','记忆隔离','问答权限'])
  assert.deepEqual(await review.locator(':scope > .pair .mute').allInnerTexts(),['当前账号、客户端版本与模型目标未核实',
    '尚未验证引擎只会收到本次选中的资料','尚未验证新会话能排除其他范围的摘要和已撤销记忆','尚未在同一配置下验证原生只读、审批和宿主限制'])
  // 检查可见限制和实际按钮，不能依赖“未发送”字样判断是否能越过准入。
  assert.match(await review.innerText(),/仅可本地预览/)
  assert.equal(await review.locator('.delivery,.reviewBox .pair').count(),0)
  assert.equal(await button(page,'确认发送').count(),0)
  assert.ok(await button(page,'发送').isDisabled())
  await record.shot('缺证保稿')
  // 关掉核对不改稿也不改变服务准入，后续由真实会话切换再次检查持久化。
  await button(review,'关闭核对').click()
  await review.waitFor({state:'detached'})
  assert.equal(await page.getByLabel('草稿',{exact:true}).inputValue(),body)
  await unverified(page)
}

/** 目录包和负载采样共用同一组键盘与回读检查。标记区分同一宽度的多组输入，截图只写虚构草稿。 */
export async function input(ui,width,output,marker=width) {
  const {page,field,click,root}=ui
  await resize(ui,width)
  const record=recorder(page,width,output,ui.trial?'实窗包':'普通包')
  assert.ok(!(await page.locator('body').innerText()).includes(root))
  // 详情操作后必须仍指向个人会话，后续输入不能被转入上一次访问的联系人。
  await details(ui,width,record)
  await recipient(page)
  const draft=field('草稿')
  await draft.fill('')
  const elapsed=await compose(page,draft)
  // 真实换行、顺序移焦及逆向返回，下一段文字不能丢到选择框或另一会话。
  await page.keyboard.insertText(' '+marker)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Tab')
  assert.ok(await focused(field('本次引擎')))
  // 只测试焦点导航，不实际切换引擎或修改默认配置。
  await page.keyboard.press('Shift+Tab')
  assert.ok(await focused(draft))
  const start=performance.now()
  await page.keyboard.insertText('第二行')
  assert.equal(await draft.inputValue(),phrase(marker))
  // 等到保存完成，时间包含程序自身的防抖等待；展示值不能替代持久化回读。
  await page.getByText('草稿已同步',{exact:true}).waitFor()
  const saved=Math.round(performance.now()-start)
  await recipient(page)
  assert.ok(!(await page.locator('body').innerText()).includes(root))
  await record.shot('中文草稿')
  if(ui.acceptance==='base')await restricted(page,record,phrase(marker))
  // 主会话的未发送文字不能出现在资料 Bot 中。切回时核对原内容，最后一档还要退出后重开。
  await click('资料 Bot')
  await page.waitForFunction(()=>document.querySelector('h2').textContent==='资料 Bot')
  assert.equal(await draft.inputValue(),'')
  // 切回除了复核接收者，还要确认未发送文字没有被清空。
  await click('主会话')
  await page.waitForFunction(()=>document.querySelector('h2').textContent==='主会话')
  await recipient(page)
  assert.equal(await draft.inputValue(),phrase(marker))
  return {宽度:width,高度:900,详情:width===1024?'抽屉关闭并还原焦点':'三栏收放',
    合成至读回毫秒:elapsed,末次输入至显示已同步毫秒:saved,键盘往返和会话草稿隔离:true,截图:record.files}
}

/** 按产品核对同一组输入。原进程退出后重开本轮同一包，基础模式另验两种入口状态均不授予发送权限。 */
export async function personal(pack,output) {
  const trial=pack.trial===true
  const original=pack.acceptance==='base'?baseIdentity(pack):undefined
  const result=await inWindow(pack,async ui=>{
    const elapsed=trial?await trialHome(ui,true):await ready(ui)
    assert.equal(await ui.field('草稿').inputValue(),'')
    await resize(ui,widths[0])
    // 输入、截图和进程负载采集分开，减少把测试自身工作量当作空闲负载的偏差。
    const samples=await idle(ui.app)
    const checks=[]
    for(const width of widths)checks.push(await input({...ui,trial},width,output))
    return {启动至草稿可编辑毫秒:elapsed,双客户端入口:'隔离搜索路径均未检测到',组织和终端入口关闭:!trial,
      空闲采样:samples,三档:checks}
  })
  // 重开时既不重放输入，也不通过页面写入。相同的个人主会话应从本次数据库恢复末档未发文字。
  const reopened=await inWindow(pack,async ui=>{
    if(trial)await trialHome(ui,false)
    else await ready(ui)
    assert.equal(await ui.field('草稿').inputValue(),phrase(widths.at(-1)))
    await recipient(ui.page)
    if(original)return {入口复核:await checkEntries({pack,ui,original,output})}
  })
  return {...result,原进程退出后同包恢复末档草稿:true,...(original?{入口复核:reopened.入口复核}:{})}
}

/** 固定本轮临时根的物理身份。只允许独立无工具夹具，不允许对系统目录、交付目录或既有程序做探测造样。 */
function baseIdentity(pack) {
  const {root,profile,env}=pack
  assert.ok(pack.trial===true&&pack.git===false&&pack.acceptance==='base'&&env.BANDI_CODEX_RUNTIME==='{}')
  assert.ok(dirname(root)===realpathSync.native(tmpdir())&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&env.PATH===root&&realpathSync.native(root)===root)
  // 不把身份写入证据。两次启动之间允许同一临时根增加合法夹具内容，不接受更换实体目录。
  const info=lstatSync(root,{bigint:true})
  assert.ok(info.isDirectory())
  return [info.dev,info.ino,info.birthtimeNs]
}

/** 同版入口不渲染 PATH 检查结果，在主会话快照比较两款命令与 expected。查后须重载或退出，不能继续用旧订阅。 */
async function detected(page,expected) {
  assert.ok(await page.evaluate(async expected=>{
    const requestId=crypto.randomUUID()
    const reply=await window.bandi.request({op:'workspace.open',requestId})
    const tools=reply.snapshot?.tools
    // 不带出任何正文或本机路径。未检测到只说明此隔离搜索路径；模型准入另查。
    return !reply.error&&reply.requestId===requestId&&reply.snapshot?.title==='主会话'&&
      tools?.Codex===expected&&tools.Antigravity===expected
  },expected))
}

/** 已恢复的同一主窗先验双未检测到，再用短文本核实双受限。只查状态、缺证核对和原稿，不调用验证或外发。 */
async function checkEntries({pack,ui,original,output}) {
  const {page}=ui
  await detected(page,'未检测到')
  for(const name of ['codex.exe','agy.exe']) {
    // 只有文件名参与本地 stat 探测。字节为无可执行头的短文本，禁止覆盖和试运行，无需改动环境或系统路径。
    assert.deepEqual(baseIdentity(pack),original)
    writeFileSync(join(pack.root,name),'虚构入口占位文本',{flag:'wx',mode:0o600})
  }
  // 之前查询已撤销原订阅，重载原页面再从真实的核对按钮检查，不能重新填写草稿掩盖丢失。
  await resize(ui,1280)
  await page.reload()
  await trialHome(ui,false)
  const record=recorder(page,1280,output,'受限')
  await restricted(page,record,phrase(widths.at(-1)))
  // 仅检查同一服务最终状态。回合与任务表另由退出前只读连接核对，避免界面未显示却已发生领取。
  await detected(page,'受限')
  return {原入口:'均未检测到',短文本占位:'均受限',已保留原稿:true,未试运行:true,截图:record.files}
}

import assert from 'node:assert/strict'
import {button,recorder} from './home-check.mjs'
import {idle,inWindow,resize} from './win-window.mjs'

const widths=[1440,1280,1024]
/** 为各档构造独立的已知草稿，第二行专门校验换行和移焦后的输入位置。 */
const phrase=width=>'虚构中文草稿 '+width+'\n第二行'

/** 在隔离主会话等待草稿可编辑，返回启动耗时。两种包都不得探测到客户端或取得真实发送资格。 */
async function previewReady({page,field,at}) {
  await field('草稿').waitFor()
  await page.waitForFunction(()=>document.querySelector('textarea[aria-label="草稿"]')?.readOnly===false)
  const elapsed=Math.round(performance.now()-at)
  // 空草稿也会禁用发送，另核对有效权限，防止已授予真实投递的窗口被当成预览。
  assert.equal(await page.locator('aside .details .pair').filter({hasText:/有效权限\s*仅本地预览$/}).count(),1)
  assert.equal(await page.locator('aside').getByText('未检测到',{exact:true}).count(),2)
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

/** 实装与目录版共用同一单窗要求。检查已加载的预载方法和演练标记，不允许任何旧版开窗入口。 */
export async function trialWindow(page) {
  const valid=await page.evaluate(()=>{
    if(('orgSecondary' in window)||('openOrgWindow' in window))return false
    // 必须在同一窗口同时观察到恢复、队列和文件演练标记，不能拼接三份独立程序的结果。
    if(window.recoveryTrial!==true||window.queueTrial!==true||window.fileTrial!==true||
      typeof window.organization!=='function'||typeof window.onQueueChange!=='function')return false
    // 编译开关与真实通道分开核实。审批与交付入口不应存在。
    if(window.actionApproval||window.onActionChange||window.reviewDelivery)return false
    const mainOnly=[window.manualTerminal,window.onManualTerminal,window.checkout,window.onInboxChange]
    return mainOnly.every(entry=>typeof entry==='function')
  })
  assert.ok(valid,'主窗的演练权限不符')
}

/** 先核对空主会话再造样，返回启动至草稿可用的耗时。重开原库只复查权限和收件人，不覆盖原稿与工作卡。 */
export async function trialHome(ui,fresh) {
  const elapsed=await previewReady(ui)
  await trialWindow(ui.page)
  await recipient(ui.page)
  if(!fresh)return elapsed
  // 创建新任务前检查现状，避免脚本填入样本覆盖串入的旧稿，导致跨配置泄漏被漏报。
  assert.ok(await ui.field('草稿').inputValue()==='','新配置不应出现原有草稿')
  assert.equal(await ui.page.locator('[data-plan-draft],[data-task-id]').count(),0)
  return elapsed
}

/** 从主窗真实控件切换详情。窄屏核对抽屉接管和归还焦点，宽屏核对常驻栏可来回折叠。 */
async function details({page,click},width,record) {
  const aside=page.locator('aside')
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
  assert.equal(await page.locator('h2').first().innerText(),'主会话')
  assert.equal(await page.locator('aside .details .row b').first().textContent(),'资料 Bot')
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

/** 按独立产品的预载权限核对同一组输入。原实例退出后只重开本轮同一包，不允许在实窗模式引用普通包证据。 */
export async function personal(pack,output) {
  const trial=pack.trial===true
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
  await inWindow(pack,async ui=>{
    if(trial)await trialHome(ui,false)
    else await ready(ui)
    assert.equal(await ui.field('草稿').inputValue(),phrase(widths.at(-1)))
    await recipient(ui.page)
  })
  return {...result,原进程退出后同包恢复末档草稿:true}
}

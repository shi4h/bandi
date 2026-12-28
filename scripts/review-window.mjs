import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {shot} from './auth-window.mjs'

const stages={
  testing:'待测试',ready:'待独立复核',reviewed:'已复核',submitted:'待验收',returned:'已退回',accepted:'已验收',stale:'变化待复测'
}

/** 以原弹窗、阶段和下一可用操作判断渲染完成。动态标题显示早于再次核对时，不能把禁用按钮视为可继续。 */
async function settled(page,next,expected) {
  await page.waitForFunction(({next,expected})=>{
    const dialog=document.querySelector('dialog[open][aria-label="复核与验收"]')
    if (!dialog) return false
    // 异常立即交回调用者核对，不把错误或过期提示当成新阶段。
    if (dialog.querySelector('[role=alert]')) return true
    if (!dialog.querySelector('.deliveryBody')||dialog.querySelector('footer [role=status]')) return false
    // 跨窗通知到达前旧页也可能已经空闲，须等到所需的准确版本和阶段，不能只等加载提示消失。
    const badge=dialog.querySelector('header .pill')?.textContent??''
    if (expected!==undefined&&badge!==expected) return false
    // 读取、提交和复查时都可能暂时保留原决定。正文与底部按钮须同时解除锁定。
    const controls=Array.from(dialog.querySelectorAll('.deliveryReview button'))
    if (controls.some(node=>node.disabled&&node.textContent.trim()!=='确认退回')) return false
    return !next||controls.some(node=>!node.disabled&&node.textContent.trim()===next)
  },{next,expected})
}

/** 只在明确选中的原任务打开交付记录。目标携带的是分工版，弹窗中的交付版独立校验。 */
async function openCard(page,target) {
  const {scopeId,taskId,version}=target
  assert.ok(/^[a-z0-9-]+$/i.test(taskId)&&Number.isInteger(version)&&version>0)
  const card=page.locator('.leadTask[data-task-id="'+taskId+'"]')
  const entry=button(card,'查看交付')
  await entry.waitFor()
  // 不能用同名任务或跨范围的另一个按钮代替。核对原卡的工作范围和已确认分工版。
  assert.equal(await page.locator('dialog[open]').count(),0)
  const steps=card.locator('.taskSteps [data-work-id]')
  assert.ok(await steps.evaluateAll((rows,key)=>rows.length>0&&rows.every(row=>row.dataset.inboxScope===key.scopeId)&&
    rows.some(row=>row.dataset.inboxRevision===String(key.version)),{scopeId,version}))
  await entry.click()
}

/** 打开指定版的只读记录。同一版再次取证会保留多条，按界面顺序查看最近一条符合阶段的旧记录。 */
async function oldRecord(dialog,version,stage) {
  assert.ok(Number.isInteger(version)&&version>0&&(!stage||Object.hasOwn(stages,stage)))
  await button(dialog,'查看旧版').click()
  const history=dialog.locator('.deliveryHistory')
  const title='v'+version+' · '+(stage?stages[stage]+' · ':'')
  const summary=history.locator(':scope > details > summary').filter({hasText:new RegExp('^'+title)}).first()
  await summary.click()
  // 旧记录展开后仅可返回，不能从旧版重提、验收或核销意见。
  const row=summary.locator('..')
  await row.locator('.deliverySection').first().waitFor()
  assert.equal(await history.locator('button').count(),0)
  assert.deepEqual(await dialog.locator('footer button').allTextContents(),['返回任务'])
  return row
}

/** 核对退回对象和意见，填写后停在确认前。仅登录样例强制填写，导出样例必须保留编号和两项原意。 */
async function draft(dialog,reason,login) {
  await button(dialog,'退回修改').click()
  const box=dialog.locator('.deliveryReturn')
  await box.getByText('退回给原任务的交付负责人',{exact:true}).waitFor()
  const confirm=button(dialog,'确认退回')
  assert.equal(await confirm.isDisabled(),login)
  // 检查两类样例没有串用模板，填入文字后也不能绕过独立的退回确认。
  const fixed=await box.locator('p:not(.small)').allTextContents()
  assert.deepEqual(fixed,login?[]:['01　核对电话与房间列顺序。','02　补充房间号为空的测试。'])
  // 受控文本框回写后其节点文本也属于外层标签。按可访问名称查控件，避免把已填原因误识别为标签的一部分。
  const field=box.getByRole('textbox',{name:login?'退回原因':'补充说明（选填）',exact:true})
  await field.fill(reason)
  assert.equal(await field.inputValue(),reason)
  assert.equal(await confirm.isDisabled(),login&&!reason.trim())
  assert.equal(await button(dialog,'验收此版本').count(),0)
}

/** 只操作原项目当前窗口内的复核弹窗。各动作独立由演练脚本选择，不接管任务前置、审批和归档。 */
export function reviewPanel(page,target) {
  const dialog=page.getByRole('dialog',{name:'复核与验收',exact:true})
  const body=dialog.locator('.deliveryBody')
  /** 版号零表示尚无交付记录。仅以当前版标记断言，禁止把历史、提示和测试文字混作验收状态。 */
  async function state(version,stage,next) {
    assert.ok(version===0&&!stage||Number.isInteger(version)&&version>0&&Object.hasOwn(stages,stage))
    const expected=version?'交付 v'+version+' · '+stages[stage]:''
    await settled(page,next,expected)
    assert.deepEqual(await dialog.locator('[role=alert]').allTextContents(),[])
    const badge=dialog.locator('header .pill')
    // 交付的版本与分工号互不替代，每次跨阶段后都须保留同一任务的原分工。
    assert.deepEqual(await badge.allTextContents(),expected?[expected]:[])
    assert.ok((await dialog.locator('header small').innerText()).includes('分工 v'+target.version+' ·'))
    assert.equal(await body.locator('.deliveryHistory,.deliveryReturn').count(),0)
    if (next) assert.ok(await button(dialog,next).isEnabled())
  }
  /** 从目标卡进入。打开详情只读当前状态，默认不应聚焦任何实际决定。 */
  async function open(version=0,stage,next) {
    await openCard(page,target)
    await state(version,stage,next)
    assert.equal(await page.locator('dialog[open]').count(),1)
    assert.ok(await button(dialog,'关闭复核与验收').evaluate(node=>node===document.activeElement))
  }
  /** 只点击一项已命名的控件。适用于调用方还需单独断言失效或跨窗提示的情况。 */
  async function click(label) {
    await button(dialog,label).click()
    if (label==='返回任务') await dialog.waitFor({state:'hidden'})
    else await settled(page)
  }
  /** 逐项核对可能不改变整版阶段，需额外核实原按钮撤下及该项独立得到核对记录。 */
  async function step(label,version,stage,next) {
    await click(label)
    await state(version,stage,next)
    const item=label.match(/^核对意见 (01|02)$/)?.[1]
    if (!item) return
    const issue=body.locator('.opinions summary').filter({hasText:'意见 '+item})
    assert.ok((await issue.innerText()).includes('已核对'))
    await absent(label)
  }
  /** 用真实键盘聚焦并按回车，核对原按钮和内容未变化。实际执行次数由外层服务记录独立校验。 */
  async function enter(label) {
    const control=button(dialog,label)
    await control.focus()
    assert.ok(await control.evaluate(node=>node===document.activeElement))
    const before=await dialog.innerText()
    await page.keyboard.press('Enter')
    // 只比较本窗可见文字是否相同，失败消息不输出文件内容、草稿或标识。
    await settled(page,label)
    assert.ok(await dialog.innerText()===before,'按回车改变了交付内容')
    assert.ok(await control.isEnabled())
  }
  /** 检查当前页不存在被禁止的入口，禁用或藏在折叠历史内的同名决定也不能通过。 */
  async function absent(...labels) {
    const all=await dialog.locator('button').allTextContents()
    for (const label of labels) assert.ok(!all.some(text=>text.trim()===label),'不应提供'+label)
  }
  /** 返回后必须回到原记录的当前版，不能让旧页和决定按钮同时存在。 */
  async function back() {
    await click('返回当前版')
    assert.equal(await body.locator('.deliveryHistory').count(),0)
    await dialog.locator('header .pill').waitFor()
  }
  return {dialog,body,open,state,click,step,enter,absent,back,history:(version,stage)=>oldRecord(dialog,version,stage),
    feedback:(reason='',login=false)=>draft(dialog,reason,login),close:()=>click('返回任务')}
}

/** 顶层蒙版会把背后任务的路径遮盖条画到前景回执上。仅在截图时按原元素层级遮盖，无论成功失败均撤回临时标记。 */
async function capturePanel(page,{mask,maskColor,...options}) {
  const marked='data-review-redaction'
  const selector=`[${marked}]`
  const css=`${selector},${selector} *{color:transparent!important;-webkit-text-fill-color:transparent!important;
    text-shadow:none!important;background:${maskColor}!important}`
  const style=await page.addStyleTag({content:css})
  try {
    for (const locator of mask) await locator.evaluateAll((nodes,key)=>{
      for (const node of nodes) node.setAttribute(key,'')
    },marked)
    // 检查原目标和子项的实际文字颜色，遮盖未生效则中止取证，不将原件路径写入档案。
    const hidden=await page.locator(`${selector},${selector} *`).evaluateAll(nodes=>nodes.every(node=>
      getComputedStyle(node).webkitTextFillColor==='rgba(0, 0, 0, 0)'))
    assert.ok(hidden,'本次敏感字段尚未遮盖')
    await page.screenshot(options)
  } finally {
    await page.locator(selector).evaluateAll((nodes,key)=>{
      for (const node of nodes) node.removeAttribute(key)
    },marked)
    await style.evaluate(node=>node.remove())
  }
}

/** 复用审批的三档尺寸、窗口异常、路径前缀和完整任务号遮盖。额外核对证据栏宽度、底栏命中及底层裸露路径。 */
export async function reviewShot(ui,output,label,page=ui.page) {
  assert.ok(ui.root&&label&&!/[\\/:]/.test(label))
  await page.evaluate(()=>document.fonts.ready)
  const problems=await page.evaluate(root=>{
    const panel=document.querySelector('dialog[open] .deliveryReview')
    if (!panel) return ['交付面板未打开']
    const areas='.deliveryBody,.deliverySection,.deliveryPair,.deliveryCheck,.deliveryFile,pre,.opinions,.deliveryReturn,footer'
    const issues=[panel,...panel.querySelectorAll(areas)].filter(node=>node.clientWidth&&node.scrollWidth>node.clientWidth+1)
      .map(node=>[node.className,node.clientWidth,node.scrollWidth])
    // 正文允许竖向滚动，底部决策必须保持可见并能够实际命中。
    for (const node of panel.querySelectorAll('footer button')) {
      const box=node.getBoundingClientRect()
      if (!node.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))) issues.push('底部按钮被遮挡')
    }
    // 审批截图已遮盖专用路径前缀和整段演练根。遇到覆盖范围外的绝对路径时直接阻止写档，不记录原文。
    const visible=document.body.innerText.split(root).join('')
    if (/[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|file:\/\//i.test(visible)) issues.push('存在未遮盖的机器路径')
    return issues
  },ui.root)
  assert.deepEqual(problems,[],label)
  await shot(ui,output,label,page,options=>capturePanel(page,options))
}

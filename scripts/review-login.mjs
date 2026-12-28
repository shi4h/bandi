import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {reviewPanel,reviewShot} from './review-window.mjs'

const title='核对模拟登录有效期'
const reason='请在同一任务重新核对五分钟到期和重发，仍只模拟，不发送短信。'
const limit='未验证真实短信发送、送达或实际账号登录。'
const observed='本机模拟登录满 5 分钟失效，重发后旧码失效。'

/** 同项目已有另一项交付。只从登录卡和它的复核步骤读取定位，后续成果升版仍在分工第二版下。 */
async function source(page) {
  const card=page.locator('.leadTask[data-task-id]').filter({hasText:title})
  await card.waitFor()
  const step=card.locator('.taskSteps [data-work-id]').filter({has:button(page,'查看交付')})
  const target=await step.evaluate(node=>({
    scopeId:node.dataset.inboxScope,taskId:node.closest('[data-task-id]').dataset.taskId,
    version:Number(node.dataset.inboxRevision)
  }))
  // 确保待测记录已经刷新到当前分工，不能由测试脚本拼接任务号或根据卡片顺序推断来源。
  assert.ok(target.scopeId&&target.taskId)
  assert.equal(target.version,2)
  return {target,step}
}

/** 在指定版本的测试区域逐项核对界面观察，尤其区分恰好到期和提前一秒。尝试短号只用于本次比较。 */
async function measured(region,minutes) {
  const list=region.locator('.deliveryChecks')
  const results=await list.locator('.deliveryCheck').evaluateAll(rows=>rows.map(row=>({
    项目:row.children[1].firstChild.textContent.trim(),结果:row.children[0].innerText,观察:row.querySelector('.mute').innerText
  })))
  // 数字取自真实展示。只写入与固定虚构边界完全相符的内容，不把页面原文或标识整段归档。
  const end=minutes*60
  assert.deepEqual(results.map(item=>item.项目),['正确输入','错误输入','到期前一秒','恰好到期','到期后一秒','重发与旧码失效'])
  assert.deepEqual(results.map(item=>item.观察),['第 0 秒可登录','错误输入被拒绝','第 '+(end-1)+' 秒可登录',
    '第 '+end+' 秒被拒绝','第 '+(end+1)+' 秒被拒绝','重发后旧码失效，新码可登录'])
  // 确认所有观察均来自本机内存样例。复核结论或上版通过数不能替代六条实际结果。
  assert.ok(results.every(item=>item.结果==='通过'))
  assert.equal(await list.locator(':scope > p').innerText(),'本机内存样例 · 6 / 6 项通过')
  const id=(await list.locator('summary').innerText()).match(/^测试尝试 ([a-f0-9]{8}) /)?.[1]
  assert.ok(id)
  return {id,results}
}

/** 并排查看旧版和指定新版。检查两栏实际左右位置和有效期，防止误拿旧版“通过”作为新版结果。 */
async function pair(p,version,legacy) {
  const columns=p.body.locator('[aria-label="模拟登录新旧对照"] > div')
  assert.deepEqual(await columns.locator(':scope > b').allTextContents(),['v1 · 10 分钟','v'+version+' · 5 分钟'])
  const [left,right]=await columns.evaluateAll(rows=>rows.map(row=>row.getBoundingClientRect().left))
  assert.ok(left<right)
  // 同一份旧结果只用于对照，所有新取证都须继续明确排除实发、原会话和其他任务。
  await columns.first().getByText('旧证据不适用于本版',{exact:true}).waitFor()
  assert.equal((await measured(columns.first(),10)).id,legacy.id)
  await boundary(p.body)
  return columns.last()
}

/** 只采信显式未验证的短信和账号边界，防止把本机模拟通过误写为真实送达。 */
async function boundary(region) {
  const text=await region.innerText()
  assert.ok(text.includes(limit))
  assert.doesNotMatch(text,/短信已发送|短信已送达|真实账号登录成功|实发通过/)
  return limit
}

/** 没有本版回执时只允许选择测试。检查交接清单缺少证据，不能先复核、提交、验收或沿用退回前的决定。 */
async function untested(p,version,legacy) {
  const current=await pair(p,version,legacy)
  const status=await current.locator('.warm').innerText()
  assert.equal(status,'未执行，尚无本版测试回执。')
  assert.equal(await current.locator('.deliveryChecks').count(),0)
  // 原已通过版仍在对照栏，当前输入中没有任何旧通过结论或已保存的旧复核回执。
  await p.body.getByText('本版测试记录尚缺',{exact:true}).waitFor()
  assert.equal(await p.body.getByText('查看实际复核内容',{exact:true}).count(),0)
  await p.absent('模拟独立复核','提交本版验收','验收此版本','退回修改','核对意见 01','核对意见 02')
  return status
}

/** 读取当前预览中明确列出的输入和排除项，不能夹带旧版结果或导出任务文件。 */
async function preview(p) {
  const scope=p.body.locator('[aria-label="复核范围"]')
  const columns=scope.locator('.deliveryPair > div')
  assert.deepEqual(await columns.locator('b').allTextContents(),['复核输入预览','明确排除'])
  const input=await columns.first().locator('p').allTextContents()
  const excluded=await columns.last().locator('p').allTextContents()
  // 只收录本任务本版模拟和测试，不把比较栏中的十分钟规则带入独立复核的待验要求。
  assert.deepEqual(input,['本任务模拟登录，验证码 5 分钟有效','正确与错误输入、过期边界、重发失效','本版测试记录及实际观察'])
  assert.deepEqual(excluded,['旧版结果、原会话、其他项目','真实账号、号码和短信服务'])
  assert.equal(await scope.locator('.deliveryFile').count(),0)
  await p.absent('提交本版验收','验收此版本','退回修改')
  return {输入:input,排除:excluded}
}

/** 独立复核后查看实际收件和本次回执。提交仍由下一次点击触发，复核记录本身不开放验收。 */
async function handoff(p,version,measuredTest) {
  await p.step('模拟独立复核',version,'reviewed','提交本版验收')
  await p.absent('验收此版本','退回修改')
  const receipt=p.body.locator('.deliverySection').filter({hasText:'模拟独立复核 · 通过'})
  const conclusion=await receipt.locator(':scope > p').innerText()
  assert.equal(conclusion,observed)
  // 收件中的项目默认值仅用作说明，本次复核结论必须明确针对五分钟。
  await receipt.getByText('查看实际复核内容',{exact:true}).click()
  const seen=await receipt.locator('details p:not(.small)').allTextContents()
  // 实际收件还包含本版尝试和观察。原断言只列规则，无法发现误选旧测试，改与本窗刚核实的结果逐项比对。
  const checked='本机内存用例 · '+measuredTest.id+' · '+measuredTest.results.map(item=>item.观察).join('、')
  assert.deepEqual(seen,['本任务模拟验证码 · 5 分钟','项目默认 10 分钟，本次未修改',checked])
  // 展开后底部才是本版六项观察，截图应完整包含收件正文，不能只截到摘要标题。
  await receipt.scrollIntoViewIfNeeded()
  const id=(await receipt.locator('small').innerText()).match(/^回执 ([a-f0-9]{8}) /)?.[1]
  assert.ok(id)
  const at=await receipt.locator('time').getAttribute('datetime')
  assert.ok(Number.isFinite(Date.parse(at)))
  return {id,record:{观察:seen.slice(0,2),本版尝试及六项观察一致:seen[2]===checked,结论:conclusion,
    复核时间:at,范围限制:await boundary(p.body)}}
}

/** 第二版先验证必须写理由，再确认退回。保留同一份意见，不能把用户退回当作复核未通过。 */
async function sendBack(p,shot) {
  await p.step('提交本版验收',2,'submitted','退回修改')
  await p.feedback('',true)
  await p.click('取消退回')
  await p.state(2,'submitted','验收此版本')
  // 确认前只存在本地草稿，回车不能送出决定，按钮点击后才登记退回。
  await p.feedback(reason,true)
  await p.enter('确认退回')
  await shot('登录退回确认')
  await p.step('确认退回',2,'returned','准备新版')
  await p.absent('验收此版本','运行本版测试','提交本版验收')
  // 再开新版后回看原文，同时确认该历史只读且不能把 v2 的测试结果复制到 v3。
  await p.step('准备新版',3,'testing','运行本版测试')
  const old=await p.history(2,'returned')
  assert.equal(await old.locator('.excerpt').innerText(),'决定说明　'+reason)
  const previous=await measured(old,5)
  await p.back()
  return previous.id
}

/** 在已打开的原项目内分别观察旧版、退回版和验收版。仅返回核对过的虚构事实，不记录工程路径与对象号。 */
export async function loginFlow(ui,output) {
  const {target,step}=await source(ui.page)
  const p=reviewPanel(ui.page,target)
  const shot=label=>reviewShot(ui,output,label)
  await p.open(2,'testing','运行本版测试')
  // 第一次打开新版本不能自动测试。旧版只作历史记录，无复核、提交或验收事实。
  const old=await p.history(1,'stale')
  await old.getByText('项目原规则为 10 分钟。旧结果不适用于本任务的 5 分钟要求。',{exact:true}).waitFor()
  const legacy=await measured(old,10)
  await boundary(old)
  assert.doesNotMatch(await old.innerText(),/模拟独立复核 · 通过|提交验收|验收时间/)
  // 按次启动本版测试，再预览复核输入与实际边界。比较两栏的真实观察与尝试来源。
  await p.back()
  const before=await untested(p,2,legacy)
  await shot('登录旧版与本版未测')
  await p.step('运行本版测试',2,'ready','模拟独立复核')
  const second=await measured(await pair(p,2,legacy),5)
  assert.notEqual(second.id,legacy.id)
  // 单独记录两份用例及明确交接范围，复核回执出现后才开放提交。
  const scope=await preview(p)
  await shot('登录两版边界')
  const review=await handoff(p,2,second)
  await shot('登录独立复核')
  assert.equal(await sendBack(p,shot),second.id)
  // 按原任务准备第三版，重新运行测试和复核，两次结果一致也不能重用尝试和回执。
  const again=await untested(p,3,legacy)
  await shot('登录退回后待测')
  await p.step('运行本版测试',3,'ready','模拟独立复核')
  const third=await measured(await pair(p,3,legacy),5)
  assert.equal(new Set([legacy.id,second.id,third.id]).size,3)
  // 同一版测试与独立回执均已呈现后，提交与验收仍是两次明确决定。
  assert.deepEqual(await preview(p),scope)
  const renewed=await handoff(p,3,third)
  assert.notEqual(renewed.id,review.id)
  await p.step('提交本版验收',3,'submitted','验收此版本')
  await p.enter('验收此版本')
  await p.step('验收此版本',3,'accepted')
  // 验收后再核实未验证说明与两次决定时间，返回原任务只显示已验收的第三版。
  await p.absent('提交本版验收','退回修改','验收此版本','运行本版测试','模拟独立复核')
  const unverified=await boundary(p.body)
  const decision=await p.body.locator('.deliverySection.small time').evaluateAll(nodes=>nodes.map(node=>node.dateTime))
  assert.equal(decision.length,3)
  assert.ok(Date.parse(decision[1])>=Date.parse(renewed.record.复核时间)&&Date.parse(decision[2])>=Date.parse(decision[1]))
  await shot('登录第三版验收')
  await p.close()
  await step.getByText('交付 v3 · 已验收',{exact:true}).waitFor()
  return {分工版:target.version,十分钟旧版:legacy.results,本次复核范围:scope,
    第二版:{首次查看:before,五分钟测试:second.results,复核:review.record,退回意见:reason},
    第三版:{首次查看:again,五分钟测试:third.results,复核:renewed.record,提交验收:decision[1],验收时间:decision[2],未验证:unverified},
    测试尝试独立:second.id!==third.id,复核回执独立:renewed.id!==review.id}
}

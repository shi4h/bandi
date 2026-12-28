import assert from 'node:assert/strict'
import {panel,shot} from './auth-window.mjs'
import {reviewPanel,reviewShot} from './review-window.mjs'
import {button,rows,reference,sameLocation} from './home-check.mjs'
import {finishFiles} from './file-window.mjs'
import {allowExport,chooseExport,launchReview,ledger,proof,record} from './review-proof.mjs'
import {loginFlow} from './review-login.mjs'
import {windowEvidence} from './window-evidence.mjs'

const preview=process.argv.includes('--preview')
const trial=preview?null:windowEvidence('版本与交付')
const output=trial?.output

/** 演练只定位待批补丁。原件确认、写入、测试、独立复核及验收均须本人逐次操作。 */
async function previewStart(ui) {
  await chooseExport(ui)
  await panel(ui.page).open()
  const state=await ledger(ui)
  assert.equal(state.导出.版本.length,0)
  assert.equal(state.登录.版本[0].测试,null)
  console.log('已定位本批虚构模板的原申请。分别批准写入和测试，再回原任务选择“查看交付”。模拟登录可单独核对。')
  if (!process.argv.includes('--check-preview')) await ui.app.waitForEvent('close',{timeout:0})
}

/** 用户可逐仓展开查看精确版本。只有原首行调整、服务端约定和新版测试行能出现在交接内容中。 */
async function compareFiles(p,version) {
  const files=p.body.locator('.deliveryFile')
  const headings=await files.locator('summary').allTextContents()
  const expected=version===1?['前端 / 导出模板.csv','服务 / 字段约定.csv']:
    ['前端 / 导出模板.csv','前端 / 空房间号用例.csv','服务 / 字段约定.csv']
  assert.deepEqual(headings.map(text=>text.split('　')[0]),expected)
  for (const title of headings) assert.match(title,/基线 [a-f0-9]{10} · 检出 [a-f0-9]{8}/)
  const first='@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话'
  const current='姓名,房间,电话'
  const values=await files.locator('pre').allTextContents()
  assert.deepEqual(values,version===1?[first,current]:[first,current+'\n小禾,,示例号码\n',current])
  // 与工作区附加行、终端、旧项目区分。不让一个省略号替代真实原件版本和排除范围。
  assert.doesNotMatch(await p.body.textContent(),/用户备注,保持,原样|未暂存甲|虚构外部历史|样本标记-/)
  const scope=p.body.locator('[aria-label="复核范围"] .deliveryPair > div')
  return {指定文件:expected,内容:values,交接:await scope.first().locator('p').allTextContents(),
    排除:await scope.last().locator('p').allTextContents()}
}

/** 按前端、服务两份检出盘点首版。先看输入再复核；第一次提交后才可决定是否接受。 */
async function start(ui,target) {
  const p=reviewPanel(ui.page,target)
  await p.open(0,undefined,'准备首版')
  await p.step('准备首版',1,'ready','模拟独立复核')
  const files=await compareFiles(p,1)
  await p.body.locator('.deliveryFile summary').first().click()
  await reviewShot(ui,output,'首版基线与差异')
  await p.enter('模拟独立复核')
  await p.step('模拟独立复核',1,'reviewed','提交本版验收')
  await p.absent('验收此版本','退回修改')
  // 固定程序没有覆盖空值，首版必须向用户明确指出未测项。
  await p.body.getByText(/本版未运行空房间号用例/).waitFor()
  await p.body.getByText('查看实际复核内容',{exact:true}).click()
  await p.body.locator('.deliverySection').filter({hasText:'模拟独立复核 · 通过'}).scrollIntoViewIfNeeded()
  await reviewShot(ui,output,'首版独立收件')
  await p.step('提交本版验收',1,'submitted','验收此版本')
  await p.close()
  return files
}

/** 回到总览核实待验收仅有一次，旧通知不替用户确认。重返原项目仍只有同一主窗和原步骤。 */
async function revisit(ui,key) {
  const {page}=ui
  await button(page,'返回总览').click()
  const line=await rows(page,1)
  const ref=await reference(line)
  const item=await sameLocation(page,ref,'live')
  assert.equal(item.item.kind,'accept')
  assert.equal(item.target.taskId,key.taskId)
  assert.doesNotMatch(await line.innerText(),/\.csv|用户备注|命令输出|字段顺序正确/)
  assert.equal(await button(page,'验收此版本').count(),0)
  await shot(ui,output,'待验收只定位')
  // 不能只检查目标页面名，还要核对这个任务的复核步骤与当前分工版。
  await button(line,'查看原项').click()
  // 相关工作也列出同一编号，定位验收必须命中原任务上的可核对步骤，不能取页面上第一个同名元素。
  const step=page.locator('.leadTask[data-task-id="'+key.taskId+'"] .taskSteps [data-work-id="'+item.target.stepId+'"]')
  await button(step,'查看交付').waitFor()
  assert.equal(await step.getAttribute('data-inbox-revision'),String(key.version))
  assert.equal(ui.app.windows().length,1)
  return ref
}

/** 复核步骤曾沿用第一版的完成标记。收起弹窗核实卡片、右栏及窄窗抽屉都以同一份新版状态为准。 */
async function pendingDetails(ui,target,p) {
  const {page,width}=ui
  await p.close()
  const step=page.locator('.leadTask[data-task-id="'+target.taskId+'"] .taskSteps [data-work-id]')
    .filter({hasText:'独立复核'})
  await step.getByText('交付 v2 · 待测试',{exact:true}).waitFor()
  assert.equal(await step.getByText('已完成',{exact:true}).count(),0)
  // 宽窗直接看原任务侧栏；窄窗使用同一详情入口，不新开项目窗口。
  const narrow=width<=1120
  if (narrow) await button(page,'切换详情').click()
  const area=narrow?page.getByRole('dialog',{name:'任务详情',exact:true}):page.locator('aside.right')
  await area.locator('.reference').filter({hasText:'独立复核 · v2 · 待测试'}).waitFor()
  await shot(ui,output,'任务详情等待本版测试')
  if (narrow) await button(area,'关闭详情').click()
  assert.equal(ui.app.windows().length,1)
  await p.open(2,'testing','运行本版测试')
}

/** 退回仍是同一任务。第二版先列待核对的两个编号、排除项和未运行状态，不沿用旧的通过结论。 */
async function second(ui,target) {
  const ref=await revisit(ui,target)
  const p=reviewPanel(ui.page,target)
  await p.open(1,'submitted','退回修改')
  await p.feedback('补测时保留空列，电话仍应位于第三列。')
  await reviewShot(ui,output,'退回两项')
  await p.step('确认退回',1,'returned','准备新版')
  await sameLocation(ui.page,ref,'expired')
  await p.step('准备新版',2,'testing','运行本版测试')
  const files=await compareFiles(p,2)
  await p.body.getByText(/用例已补，测试未运行/).waitFor()
  assert.equal(await p.body.locator('.opinions details[open]').count(),2)
  await p.absent('模拟独立复核','提交本版验收','验收此版本','核对意见 02')
  await reviewShot(ui,output,'新版用例已补未测')
  // 单独打开新增用例的具体内容，不能仅凭差异名称或“已补”字样认定执行成功。
  await p.body.locator('.deliveryFile summary').nth(1).click()
  await reviewShot(ui,output,'新版交接与排除')
  const early=(await ledger(ui)).导出.版本[1]
  assert.deepEqual([early.测试,early.复核,early.提交,early.决定],[null,null,null,null])
  await pendingDetails(ui,target,p)
  await p.enter('运行本版测试')
  await p.step('运行本版测试',2,'ready','模拟独立复核')
  await p.absent('核对意见 01','核对意见 02','提交本版验收')
  await p.body.locator('.deliveryChecks').scrollIntoViewIfNeeded()
  await reviewShot(ui,output,'本版补测回执')
  return {p,files,early}
}

/** 独立会话通过后逐项核对，保留旧版作对照。只解决一条和全部解决都不相当于已验收。 */
async function finish(ui,p) {
  await p.step('模拟独立复核',2,'reviewed','核对意见 01')
  await p.step('核对意见 01',2,'reviewed','核对意见 02')
  await p.absent('提交本版验收','验收此版本')
  assert.equal(await p.body.locator('.opinions details[open]').count(),1)
  const one=(await ledger(ui)).导出.版本[1]
  assert.deepEqual(one.意见核对,['01'])
  await reviewShot(ui,output,'仅核对第一项')
  await p.step('核对意见 02',2,'reviewed','提交本版验收')
  const history=await p.history(1,'returned')
  assert.match(await history.innerText(),/补测时保留空列/)
  await reviewShot(ui,output,'退回原版只读')
  await p.back()
  await p.step('提交本版验收',2,'submitted','验收此版本')
  await p.enter('验收此版本')
  const before=(await ledger(ui)).导出.版本[1]
  assert.ok(before.提交&&!before.决定)
  await reviewShot(ui,output,'第二版等待验收')
  await p.step('验收此版本',2,'accepted')
  await p.absent('验收此版本','退回修改','提交本版验收','模拟独立复核')
  await p.body.locator('.deliverySection.small').scrollIntoViewIfNeeded()
  await reviewShot(ui,output,'第二版已验收')
  await p.close()
}

/** 验收第二版后回看最初的命令。原申请必须只读，检查结果保持原样，不能再预览撤销或提示重新复核。 */
async function originalCommand(ui,target) {
  const card=ui.page.locator('.leadTask[data-task-id="'+target.taskId+'"] .taskSteps')
  await card.getByText('交付 v2 · 已验收',{exact:true}).waitFor()
  assert.doesNotMatch(await card.innerText(),/尚未验收|仍需独立复核/)
  const action=panel(ui.page)
  await action.open('command','succeeded')
  await action.evidence.getByText('字段顺序正确',{exact:true}).waitFor()
  // 实际打开原记录后检查所有可用决定，避免凭主卡的“已验收”标签断言原授权不能再消费。
  const dialog=ui.page.getByRole('dialog',{name:'操作核对',exact:true})
  assert.doesNotMatch(await dialog.innerText(),/仅允许本次|准备测试命令|重提命令|预览反向差异|仍需独立复核|尚未验收/)
  await shot(ui,output,'验收后查原命令')
  await action.click('返回任务')
  await dialog.waitFor({state:'hidden'})
}

/** 每档使用独立双仓。先按真实两份许可形成第一版，然后在同一个主窗比较旧版、补测和登录新版。 */
async function exercise(width) {
  const ui=await launchReview(width,{preview})
  try {
    if (preview) return await previewStart(ui)
    const {target,ref}=await chooseExport(ui)
    await allowExport(ui,ref)
    const first=await start(ui,target)
    const {p,files,early}=await second(ui,target)
    await finish(ui,p)
    await originalCommand(ui,target)
    const login=await loginFlow(ui,output)
    const result=await proof(ui)
    assert.equal(ui.app.windows().length,1)
    // 不使用预期数据补填执行次数。逐项核对真实队列、复核回执和每次明确决定。
    for (const [group,count] of [[result.导出,4],[result.登录,5]]) {
      assert.deepEqual(group.版本.map(v=>v.阶段),['已退回','已验收'])
      assert.deepEqual([group.尝试总数,group.复核次数,group.未结束],[count,2,0])
    }
    console.log(width+' 同窗完成两仓交接、逐项核对、旧版比较和模拟登录。')
    return {宽度:width,高度:900,主窗:1,首版:first,第二版:files,补测前:early,登录观察:login,结果:result,截图:ui.files}
  } finally {await finishFiles(ui)}
}

if (preview) await exercise(1280)
else {
  const samples=[]
  for (const width of [1440,1280,1024]) samples.push(await exercise(width))
  record(trial,samples)
}

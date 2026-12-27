import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'
import {fixture} from './org-fixture.mjs'
import {checkEditor} from './plan-editor-check.mjs'
import {checkContact} from './plan-contact-check.mjs'
import {observePlan} from './plan-observe.mjs'

const preview=process.argv.includes('--preview')
const evidence=resolve('docs/evidence/p2-plan')
const message='A 商城新增登录，B 订单修复翻页，C 报表分析慢查询'
const login='A 商城新增登录'
const names=['A 商城','B 订单','C 报表']
if (!preview) mkdirSync(evidence,{recursive:true})

/** 只在本次创建的虚构父目录内选取样本。两个独立窗口分别校验宽度、滚动范围与脚本错误。 */
function controls(context,page,width) {
  page.setDefaultTimeout(6500)
  // 切回主会话时若渲染失败，只有压缩后的函数名很难辨认故障位置。保留行列号用于本轮定位，路径不写入证据。
  page.on('pageerror',error=>context.errors.push(error.stack?.replace(/file:\/\/\/[^\n]*?\/assets\//g,'')??error.message))
  const button=name=>page.getByRole('button',{name,exact:true})
  const click=name=>button(name).click()
  const field=name=>page.getByLabel(name,{exact:true})
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  const card=page.locator('[data-task-id]').filter({hasText:login})
  /** 截图隐藏临时路径，覆盖弹窗、两栏滚动和窄屏尺寸，不能以裁切掩盖溢出。 */
  async function shot(label) {
    if (preview) return
    const overflow=await page.evaluate(width=>{
      const nodes=[document.documentElement,...document.querySelectorAll('.feed,.side,dialog[open],dialog[open] .choices')]
      if (innerWidth!==width) return ['窗口尺寸不符']
      return nodes.filter(node=>node.scrollWidth>node.clientWidth+1).map(node=>[node.className,node.scrollWidth,node.clientWidth])
    },width)
    assert.deepEqual(overflow,[],label)
    // 普通截图遮罩可能盖住位于路径上方的分工正文。只在截图样式中隐去对应路径，遵循原弹窗层级。
    await page.getByText(context.root).evaluateAll(nodes=>nodes.forEach(node=>node.setAttribute('data-sample-path','')))
    await page.screenshot({scale:'css',path:join(evidence,label+'-'+width+'.png'),
      style:'[data-sample-path]{color:transparent!important;background:#d9dbe6!important}'})
  }
  return {page,button,click,field,dialog,card,shot}
}

/** 先通过正式组织界面建立三个项目，A 仅选择前端，其他项目没有收到前端权限。 */
async function prepare(context,ui) {
  const {click,field,button,page}=ui
  await click('AI 组织')
  for (const [index,name] of names.entries()) {
    // 主窗的建项入口统一在组织管理，同窗切换不改变各项目的独立身份。
    if (index) await click('AI 组织')
    await click('新建项目')
    await field('项目名称').fill(name)
    await field('专属 Bot 名称').fill(['小林','小徐','小谭'][index])
    if (!index) {
      await field('资料整理').check()
      await click('选择父目录')
      await field('前端').check()
      await click('预览目录')
      await page.getByText('已预览 1 个目录').waitFor()
    }
    await click('创建并进入')
    await button('更换负责人').waitFor()
  }
  await click(names[0])
  for (const name of ['研发','小禾','小周','AI 总管']) {
    await click('添加任职')
    if (name==='AI 总管') {
      await field('选用公共 Bot').check()
      await field('公共 Bot').selectOption({label:name})
    } else {
      await field('创建专属 Bot').check()
      await field('专属 Bot 名称').fill(name)
    }
    await field('项目跟进').check()
    await click('确认任职')
    await button('联系'+name).waitFor()
  }
  // 目录授权属于这一任职，其余三个候选与总管均不能默认读取。
  await click('配置研发')
  await field(join(context.sample,'前端')).check()
  await click('确认保存')
  await page.getByRole('dialog',{name:'配置任职'}).waitFor({state:'hidden'})
  await click('主会话')
  await button('拆分任务').waitFor()
}

/** 主会话只选一段混合文字。预览不建单，逐条生成后仍要分别完成验收条件与明确确认。 */
async function split(context,ui) {
  const {page,click,field,shot}=ui
  await field('草稿').fill(message)
  await click('拆分任务')
  assert.equal(await field('拆单消息').inputValue(),message)
  await click('预览拆分')
  for (const [i,name] of names.entries()) {
    const text=await field('第'+(i+1)+'项范围').locator('option:checked').innerText()
    assert.ok(text.includes(name))
  }
  assert.equal((await observePlan(context)).drafts.length,0)
  await shot('拆单核对')
  await click('生成独立草案')
  await page.getByText('3 份待确认',{exact:true}).waitFor()
  const result=await observePlan(context)
  assert.deepEqual(result.drafts.map(row=>row.scope).sort(),names)
  assert.equal(result.versions.length,0)
  // 取消 B 只影响该草案，其他目标保留。主会话正文不自动清空或发送。
  assert.equal(await field('草稿').inputValue(),message)
  await field('草稿').fill('')
  await shot('三份草案')
  return result
}

/** 取消 B，A 核对三步分工；C 由专业成员兼任交付，以便对照后续 A 的单独冻结。 */
async function first(context,ui) {
  const {page,click,field,dialog,shot}=ui
  const open=text=>page.locator('[data-plan-draft]').filter({hasText:text}).getByText('打开草案').click()
  await open('B 订单修复翻页')
  assert.equal(await field('步骤1输入').inputValue(),'B 订单修复翻页')
  await click('取消草案')
  await field('取消原因').fill('订单改期')
  await click('确认取消')
  await page.getByText('2 份待确认',{exact:true}).waitFor()
  await open(login)
  await checkEditor({page,shot})
  // C 不依赖 A 的工作、提议人和目录，第一版不沿用 A 中一次性的引擎选择。
  await open('C 报表分析慢查询')
  assert.equal(await field('步骤1输入').inputValue(),'C 报表分析慢查询')
  assert.equal(await field('步骤1引擎').inputValue(),'')
  await field('提议人').selectOption({label:'专业 Bot · 小谭'})
  await field('验收条件').fill('标明分析范围和未验证项')
  await click('核对分工')
  await click('确认分工')
  await dialog.waitFor({state:'hidden'})
  await page.getByText('0 份待确认',{exact:true}).waitFor()
  assert.equal(await page.locator('[data-task-id]').count(),2)
  await shot('主会话分工')
  const result=await observePlan(context)
  assert.deepEqual(result.versions.map(v=>v.delivery),['研发','小谭'])
  assert.deepEqual(result.versions[0].steps.map(step=>step.engine),['Codex','Antigravity','Codex'])
  return result
}

/** 从工作卡明确指定原任务。核对补充前，不应出现其他入口或收件人的草稿。 */
async function append(ui,body) {
  const {click,field,card}=ui
  await card.getByText('回复任务',{exact:true}).click()
  assert.equal(await field('追加草稿').inputValue(),'')
  await field('追加草稿').fill(body)
  await click('选择影响步骤')
  assert.equal(await field('补充内容').inputValue(),body)
  await field('影响步骤1').check()
}

/** 记录后先核对真实冻结结果，再明确提交本地新版。没有执行尝试的等待项不伪造接收或验证。 */
async function include(context,ui,version,label) {
  const {click,field,shot,dialog}=ui
  await click('记录补充')
  await dialog.getByText(/补充已在本机登记/).waitFor()
  const frozen=await observePlan(context)
  const steps=frozen.steps.filter(row=>row.scope===names[0])
  assert.deepEqual(steps.map(row=>row.state),['paused','paused','waiting'])
  assert.equal(frozen.steps.find(row=>row.scope===names[2]).state,'waiting')
  assert.equal(frozen.events.filter(row=>row.scope===names[0]).at(-1).label,'已记录，等待接收')
  if (version===1) assert.equal(steps[0].approvalExpired,true)
  assert.equal(await field('步骤3输入').inputValue(),'')
  await click('查看历史')
  await dialog.getByText('已记录，等待接收 · 第 '+version+' 版',{exact:true}).waitFor()
  await dialog.locator('.planSummary').evaluate(node=>node.scrollTop=node.scrollHeight)
  assert.ok((await dialog.innerText()).includes(label+' · '))
  await shot(label+'回执')
  await click('返回草案')
  await click('核对分工')
  await dialog.getByText(/影响范围.*开发登录.*独立复核/).waitFor()
  assert.doesNotMatch(await dialog.getByText(/影响范围/).first().innerText(),/整理说明/)
  await click('确认变更')
  await dialog.waitFor({state:'hidden'})
  const after=await observePlan(context)
  const plans=after.versions.filter(row=>row.scope===names[0])
  assert.equal(plans.length,version+1)
  assert.equal(plans.at(-1).delivery,'研发')
  assert.equal(after.events.filter(event=>event.scope===names[0]).at(-1).label,'已纳入计划')
  return {frozen,after}
}

/** 主会话、项目会话、任务详情分别发起一次真实本地追加，前次决定在另一入口按原任务回查。 */
async function additions(context,ui) {
  const {click,field,page,shot,card,dialog}=ui
  await observePlan(context,'approval')
  await field('草稿').fill('给刚才那个补测试')
  await click('追加要求')
  assert.equal(await field('选择原任务').inputValue(),'')
  assert.ok(await ui.button('选择影响步骤').isDisabled())
  await shot('追问先选任务')
  await click('关闭追加要求')
  await field('草稿').fill('')
  // 把一条未发消息留在详情，先去主会话追加，两个入口不能串稿。
  await card.getByText('查看任务').click()
  await checkContact(ui)
  await card.getByText('回复任务').click()
  await field('追加草稿').fill('详情未发的独立草稿')
  await click('关闭追加要求')
  await click('主会话')
  await append(ui,'验证码有效 5 分钟，仅模拟')
  await shot('冻结范围')
  const hub=await include(context,ui,1,'主会话')
  await click('AI 组织')
  await click(names[0])
  await card.getByText('查看分工').click()
  await dialog.getByText(/主会话 · 验证码有效/).first().waitFor()
  await click('关闭任务分工')
  // 主动选取本条文字时遇到旧草稿要比较，不能自动换成先前的内容或静默覆盖旧稿。
  await card.getByText('回复任务').click()
  await field('追加草稿').fill('只留在项目会话的未发稿')
  await click('关闭追加要求')
  await field('消息草稿').fill('新选中的一条消息')
  await click('用本条追加要求')
  await field('选择原任务').selectOption({index:1})
  assert.equal(await field('追加草稿').inputValue(),'新选中的一条消息')
  assert.ok(await ui.button('选择影响步骤').isDisabled())
  await shot('两份未发文字')
  await click('继续原草稿')
  assert.equal(await field('追加草稿').inputValue(),'只留在项目会话的未发稿')
  await field('追加草稿').fill('')
  await click('关闭追加要求')
  await field('消息草稿').fill('')
  await append(ui,'核对输入为空的情况')
  const project=await include(context,ui,2,'项目会话')
  await click('主会话')
  await card.getByText('查看任务').click()
  await card.getByText('查看分工').click()
  await dialog.getByText(/项目会话 · 核对输入/).first().waitFor()
  await click('关闭任务分工')
  await append(ui,'说明仅供本地演练')
  const detail=await include(context,ui,3,'任务详情')
  await click('主会话')
  await card.getByText('查看分工').click()
  await dialog.getByText(/任务详情 · 说明仅供本地演练/).first().waitFor()
  await click('查看历史')
  await field('已确认版本').selectOption('1')
  assert.equal(await ui.button('提出变更').count(),0)
  assert.doesNotMatch(await dialog.locator('.planEditor>.choices').first().innerText(),/验证码有效/)
  await shot('首版回查')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  return {hub,project,detail}
}

/** 用未确认提议对照已确认任务。负责人换任只让原提议需要重新核对，交付仍由研发负责。 */
async function transition(context,ui) {
  const {click,field,page,dialog,shot}=ui
  await click('AI 组织')
  await click(names[0])
  await field('消息草稿').fill('待复查的原任提议')
  await click('保存草稿')
  await click('用本条拟定分工')
  assert.equal(await field('提议人').locator('option:checked').innerText(),'项目负责人 · 小林')
  await field('验收条件').fill('确认交接范围')
  await click('保存草案')
  await dialog.getByText('草案已保存',{exact:true}).waitFor()
  await click('关闭任务分工')
  await click('更换负责人')
  await field('候选负责人').selectOption({label:'小周'})
  await click('预览换任')
  await click('确认换任')
  await page.getByText('项目负责人 · 小周 · v2',{exact:true}).waitFor()
  await page.locator('[data-plan-draft]').filter({hasText:'待复查的原任提议'}).getByText('打开草案').click()
  await dialog.getByText(/原项目负责人已换任/).waitFor()
  assert.equal(await ui.button('确认分工').count(),0)
  await shot('换任复查')
  await click('重新比较')
  await field('提议人').selectOption({label:'总管 · AI 总管'})
  await click('核对分工')
  await dialog.getByText(/提议人.*总管 · AI 总管/).waitFor()
  await click('取消草案')
  await field('取消原因').fill('不再单独创建')
  await click('确认取消')
  await dialog.waitFor({state:'hidden'})
  const changed=await observePlan(context)
  assert.equal(changed.versions.filter(v=>v.scope===names[0]).at(-1).delivery,'研发')
  assert.equal(changed.versions.filter(v=>v.scope===names[0]).length,4)
  // 只给小林授权前端供改派预览。小周作为新交付人不自动获得这份执行目录的权限。
  await click('配置小林')
  await field(join(context.sample,'前端')).check()
  await click('确认保存')
  await click('撤销研发的任职')
  await page.getByText('确认后受影响的步骤 · 2').waitFor()
  await shot('撤销原交付任职')
  await click('确认撤销')
  await ui.card.getByText(/已撤任/).waitFor()
  const revoked=await observePlan(context)
  assert.deepEqual(revoked.steps.filter(row=>row.scope===names[0]).map(row=>row.state),['paused','paused','waiting'])
  assert.equal(revoked.versions.filter(v=>v.scope===names[0]).at(-1).delivery,'研发')
  return {changed,revoked}
}

/** 双窗分别提出接手人。议案未确认前，旧版和原交付人仍然可查，旧授权不带入下一次决定。 */
async function proposal(ui,name) {
  const {card,dialog,field,click,button}=ui
  await card.getByText('查看分工').click()
  await dialog.getByText(/第 4 版交付人.*研发/).waitFor()
  await click('提出变更')
  assert.equal(await field('交付负责人').inputValue(),'')
  assert.ok(await button('核对分工').isDisabled())
  await field('交付负责人').selectOption({label:name})
  await field('步骤1执行者').selectOption({label:'小林'})
  assert.equal(await field('步骤1目录前端').isChecked(),true)
  await field('待解决意见').fill('复核有效期和错误提示')
  await click('核对分工')
  await button('确认变更').waitFor()
  const summary=await dialog.locator('.planSummary').innerText()
  for (const expected of [name,'商城登录验收清单','复核有效期和错误提示','原操作许可']) assert.ok(summary.includes(expected))
  assert.ok(!summary.includes('待复查的原任提议'))
  assert.equal(summary.includes('前端'),name==='小林')
}

/** 先确认改派再提交另一个窗口的旧版决定。冲突后可重设基线，放弃另一份不能恢复旧交付人。 */
async function reassign(context,ui,width) {
  const {page}=ui
  const {app}=context
  await ui.click('AI 组织')
  const opened=app.waitForEvent('window')
  // 仅在验证两份独立决定冲突时，通过窗口选项主动开副窗。
  await ui.click('窗口选项')
  await ui.click('另开组织窗口')
  const side=controls(context,await opened,width)
  await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows().forEach(win=>win.setContentSize(width,900)),width)
  await ui.click(names[0])
  await side.click(names[0])
  // 另一窗修改任职时，弹窗仍可关闭，刷新后未发原稿还在。只改未参与该任务的总管默认配置。
  await side.card.getByText('回复任务').click()
  await side.field('追加草稿').fill('副窗未发的草稿')
  await ui.click('配置AI 总管')
  await ui.field('默认引擎').selectOption('Antigravity')
  await ui.click('确认保存')
  await side.page.getByText(/当前入口需要重新核对/).waitFor()
  await side.page.keyboard.press('Escape')
  await side.click('刷新')
  await side.card.getByText('回复任务').click()
  assert.equal(await side.field('追加草稿').inputValue(),'副窗未发的草稿')
  await side.field('追加草稿').fill('')
  await side.click('关闭追加要求')
  await proposal(ui,'小周')
  await proposal(side,'小林')
  const before=await observePlan(context)
  assert.equal(before.versions.filter(v=>v.scope===names[0]).at(-1).delivery,'研发')
  await ui.shot('改派接手预览')
  await ui.click('确认变更')
  await ui.dialog.waitFor({state:'hidden'})
  await side.click('确认变更')
  await side.dialog.getByText(/基于 v4.*当前为 v5/).waitFor()
  assert.equal(await side.button('确认变更').count(),0)
  await side.shot('基线冲突')
  await side.click('重新比较')
  await side.dialog.getByText(/变更草案.*第 5 版/).waitFor()
  assert.equal(await side.field('交付负责人').locator('option:checked').innerText(),'小林')
  await side.click('核对分工')
  await side.button('确认变更').waitFor()
  await side.shot('重比差异')
  await side.click('取消草案')
  await side.field('取消原因').fill('采用另一窗口已确认的改派')
  await side.click('确认取消')
  await side.dialog.waitFor({state:'hidden'})
  await Promise.all([side.page.waitForEvent('close'),side.click('关闭组织窗口')])
  // 回看第 1 版仍是原署名，当前版兼任只显示一次。改派不能使其他项目出现商城正文。
  await ui.card.getByText('联系负责人兼交付人').waitFor()
  await ui.card.getByText(/原提议人.*小林.*已确认分工 v5/).waitFor()
  await ui.card.getByText('查看分工').click()
  await ui.dialog.getByText(/第 5 版交付人.*小周/).waitFor()
  await ui.shot('改派完成')
  await ui.click('查看历史')
  await ui.field('已确认版本').selectOption('1')
  await ui.dialog.getByText(/交付负责人.*研发/).waitFor()
  await ui.click('关闭任务分工')
  await ui.click(names[2])
  await page.getByText('C 报表分析慢查询',{exact:true}).first().waitFor()
  assert.doesNotMatch(await page.locator('main').innerText(),/新增登录|验证码有效|核对输入为空|订单修复翻页/)
  await ui.shot('其他项目')
  const result=await observePlan(context)
  assert.deepEqual(result.versions.filter(v=>v.scope===names[0]).map(v=>v.delivery),['研发','研发','研发','研发','小周'])
  assert.equal(result.versions.filter(v=>v.scope===names[2]).length,1)
  assert.ok(result.steps.every(s=>s.state==='waiting'&&!s.approval))
  assert.equal(result.attempts,0)
  assert.equal(result.calls,0)
  return {before,result}
}

/** 每档重新构建临时试验包，创建空库与独立样本。预览仅停留在主会话，不自动执行任何要求。 */
async function run(width) {
  const context={...await fixture(),errors:[]}
  const {app,profile,sample}=context
  try {
    await app.evaluate(({app,dialog,BrowserWindow},{profile,sample,width})=>{
      if (app.getPath('userData')!==profile) throw Error('隔离目录不匹配')
      dialog.showOpenDialog=async(_win,options)=>options.properties.includes('openDirectory')?
        {canceled:false,filePaths:[sample]}:{canceled:true,filePaths:[]}
      BrowserWindow.getAllWindows()[0].setContentSize(width,900)
    },{profile,sample,width})
    const ui=controls(context,await app.firstWindow(),width)
    await prepare(context,ui)
    if (preview) {
      await ui.field('草稿').fill(message)
      if (!process.argv.includes('--check-preview')) await app.waitForEvent('close',{timeout:0})
      return
    }
    const drafts=await split(context,ui)
    const initial=await first(context,ui)
    const receipts=await additions(context,ui)
    const change=await transition(context,ui)
    const reassignment=await reassign(context,ui,width)
    assert.deepEqual(context.errors,[])
    return {width,drafts,initial,receipts,change,reassignment}
  } catch (error) {
    // 只在本机终端诊断本次虚构样本，不保存带临时目录的原始页面或本机配置。
    for (const page of app.windows()) {
      const warnings=await page.locator('[role=alert],dialog[open] .warm,dialog[open] button').allTextContents()
      console.error('窗口操作状态',warnings,context.errors)
    }
    throw error
  } finally {
    if (app.windows().length) {
      // 仅本轮试验失败时关闭受控进程，避免退出确认阻塞后续测试。普通应用保留未保存保护。
      await app.evaluate(({app,dialog},profile)=>{
        if (app.getPath('userData')!==profile) throw Error('窗口已变化')
        dialog.showMessageBoxSync=()=>1
      },profile)
      await app.close()
    }
  }
}

if (preview) await run(1280)
else {
  const results=[]
  for (const width of [1440,1280,1024]) {
    results.push(await run(width))
    console.log('PLAN-01 实窗通过',width)
  }
  writeFileSync(join(evidence,'核验结果.json'),JSON.stringify(results,null,2)+'\n')
}

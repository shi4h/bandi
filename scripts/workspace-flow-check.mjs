import assert from 'node:assert/strict'
import {setTimeout as pause} from 'node:timers/promises'
import {button,chooseEngine,resize,runAudit,splitWork} from './workspace-check-common.mjs'
import {isolatedProfile} from './workspace-project-check.mjs'

const rule='本项目默认验证码有效期为 10 分钟。'
const extra='仅模拟短信，验证码 5 分钟有效'
const sample=['青桐商城','橙花账本','月桥报表']
const goals=['整理模拟登录流程','整理订单翻页说明','整理展台报表说明']
const label=(page,name)=>page.getByRole('dialog',{name,exact:true})
const editor=page=>page.getByRole('textbox',{name:'草稿',exact:true})
const formFor=page=>label(page,'任务分工')
const links=page=>page.locator('.taskList .jobLink[data-task-id]').filter({visible:true})

/** 所有代测仅限本次临时工作台。每个项目都有同名负责人，不能用显示名代替任职和范围的核对。 */
export async function setupProjects(ui,names,remember=false) {
  const {page,app,profile,stage}=ui
  assert.equal(await isolatedProfile(page,app),profile)
  await chooseEngine(ui)
  stage('新建无目录项目与专属负责人')
  for(const name of names){
    await button(page,'添加项目').click()
    const panel=label(page,'新建项目')
    await panel.getByLabel('项目名称').fill(name)
    await panel.getByLabel('专属 Bot 名称').fill('项目协调员')
    await panel.getByLabel('默认引擎').selectOption('Codex')
    await panel.getByLabel('项目跟进').check()
    await button(panel,'创建并进入').click()
    await panel.waitFor({state:'hidden'})
    const lead=page.getByRole('region',{name:'项目负责人对话'})
    await lead.waitFor()
    // 规则仅存入第一个项目，随后对照其他范围及新任务，避免证明用的规则直接写入服务数据库。
    if(remember&&name===names[0]){
      await lead.getByLabel('规则内容').fill(rule)
      await button(lead,'确认记忆').click()
      await lead.getByText(rule,{exact:true}).waitFor()
    }
  }
  await backToChat(page)
}

/** 项目、详情和总管同窗切换。等待实际页出现，不依靠固定延时或窗口内存中的历史快照。 */
export async function backToChat(page) {
  if(!await page.locator('main.agentDesk').isVisible())await button(page,'快捷进入对话').click()
  await page.locator('main.agentDesk').waitFor()
}

/** 按分句核对每份范围与原文，连续点击也只能产生一批；消息全部生成后由用户明确清稿。 */
export async function splitBatch(ui,items,repeat=false){
  const {page,stage}=ui
  stage('拆分并对照每段来源')
  const message=items.map(item=>item.goal).join('，')
  const preview=await splitWork(page,message)
  assert.equal(await preview.locator('.splitRow').count(),items.length)
  for(const [i,item] of items.entries()){
    const choice=preview.getByLabel('第'+(i+1)+'项范围').locator('option:checked')
    assert.ok((await choice.innerText()).startsWith(item.name))
    assert.equal(await preview.locator('.splitRow .excerpt').nth(i).innerText(),item.goal)
  }
  const count=await page.locator('[data-plan-draft]').filter({visible:true}).count()
  const create=button(preview,'生成独立草案')
  if(repeat)await create.evaluate(node=>{node.click();node.click()})
  else await create.click()
  await preview.waitFor({state:'hidden'})
  const rows=page.locator('[data-plan-draft]').filter({visible:true})
  await rows.nth(count+items.length-1).waitFor()
  assert.equal(await rows.count(),count+items.length)
  assert.equal(await editor(page).inputValue(),message)
  await button(page,'清空已处理原稿').click()
  assert.equal(await editor(page).inputValue(),'')
  return message
}

/** 草案、重送与正式工作按版本分别核验。原文、负责人、步骤和不发给本轮的规则须在点击前确认。 */
export async function confirmItem(ui,item,others=[]){
  const {page,stage}=ui
  stage('检查独立子输入及唯一交付人')
  const row=page.locator('[data-plan-draft]').filter({hasText:item.goal,visible:true})
  await button(row,'打开草案').click()
  const form=formFor(page)
  assert.equal(await form.getByLabel('任务目标',{exact:true}).inputValue(),item.goal)
  const input=form.getByLabel('步骤1输入')
  assert.equal(await input.inputValue(),item.goal)
  assert.ok(others.every(other=>other===item||!item.goal.includes(other.name)))
  assert.equal(await form.getByLabel('步骤2输入').count(),0)
  if(item.input)await input.fill(item.input)
  await form.getByLabel('验收条件',{exact:true}).fill(item.acceptance)
  const selector=form.getByLabel('步骤1规则1')
  if(item.rule) {
    assert.equal(await selector.inputValue(),'')
    await selector.selectOption(item.rule)
  } else assert.equal(await selector.count(),0)
  if(item.engine)await form.getByLabel('步骤1引擎').selectOption(item.engine)
  await button(form,'核对分工').click()
  await button(form,'确认分工').waitFor()
  const preview=await form.innerText()
  assert.ok(preview.includes(item.acceptance)&&preview.includes(item.input??item.goal))
  if(item.rule)assert.ok(preview.includes(rule)&&preview.includes(item.rule==='skip'?'本次忽略':'本次采用'))
  if(item.engine)assert.ok(preview.includes(item.engine))
  await button(form,'确认分工').click()
  await form.waitFor({state:'hidden'})
  // 跨入口检查只使用这次取得的原任务号，不在后续重新按标题、姓名或先后顺序猜测。
  const card=links(page).filter({hasText:item.goal})
  await card.waitFor()
  // 工作卡和草案由两个独立查询更新，等上一条在两侧都完成切换，避免点击仍在移动的下一行。
  await row.waitFor({state:'hidden'})
  const id=await card.getAttribute('data-task-id')
  assert.ok(/^[a-z0-9_-]{1,100}$/i.test(id)&&await card.count()===1)
  item.id=id
  return id
}

/** 进入同一执行队列。点击核对仅显示本机预览，是否发出由另一个独立步骤决定。 */
export async function openRuns(page){
  await button(page.locator('main .top'),'执行队列').click()
  const queue=label(page,'执行队列')
  await queue.waitFor()
  return queue
}

/** 校验每份外发正文和可操作权限。缺少对应任务、出现其他范围或请求了目录时立即终止。 */
export async function reviewText(queue,item,others=[]){
  const card=queue.locator('[data-queue-task="'+item.id+'"]')
  await button(card,'核对执行').click()
  const detail=queue.locator('.queueDetails')
  const text=await detail.getByLabel('交给模型的全文').inputValue()
  assert.ok(text.includes(item.input??item.goal)&&text.includes(item.acceptance))
  assert.ok(others.every(other=>other===item||!text.includes(other.name)))
  assert.ok(!/([a-z]:[\\/]|https?:|\\\\|Bearer\s|authorization|api[_-]?key)/i.test(text))
  const content=await detail.innerText()
  assert.ok(content.includes('本次只读')&&content.includes('未选择目录'))
  if(item.engine)assert.ok(content.includes(item.engine))
  return text
}

/** 取消中间一份后，重新输入相同请求只应回查或提示另建，关闭提示不产生新任务。 */
async function cancelMiddle(ui,items,message){
  const {page,stage}=ui
  stage('取消第二项并重送核实防重')
  const row=page.locator('[data-plan-draft]').filter({hasText:items[1].goal,visible:true})
  await button(row,'打开草案').click()
  const form=formFor(page)
  assert.equal(await form.getByLabel('步骤1输入').inputValue(),items[1].goal)
  await button(form,'取消草案').click()
  await form.getByLabel('取消原因').fill('不再需要该项，其他两项仍应保留')
  await button(form,'确认取消').click()
  await form.waitFor({state:'hidden'})
  const batch=page.locator('.planBatch').filter({visible:true})
  await batch.locator('summary').click()
  await batch.getByText(/第2项 .*已取消/).waitFor()
  const preview=await splitWork(page,message)
  await button(preview,'另建独立草案').waitFor()
  assert.equal(await button(preview,'生成独立草案').count(),0)
  await button(preview,'取消').click()
  assert.equal(await editor(page).inputValue(),message)
  await editor(page).fill('')
  assert.equal(await page.locator('[data-plan-draft]').filter({visible:true}).count(),2)
  assert.equal(await links(page).count(),0)
}

/** 只读跟踪三路离线样本的原回合。停止回执介于核对和确认之间时旧快照必须作废，不能直接再按一次确认。 */
async function settleChange(ui){
  assert.ok(!ui.report.原件&&!ui.report.允许真实发送&&ui.report.客户端.Codex==='1.0.0')
  const until=Date.now()+7000
  while(Date.now()<until){
    const audit=await runAudit(ui)
    // 若已新增投递或原回合没有确证停止，禁止用另一份确认掩盖异常。
    assert.equal(audit.尝试数,3)
    if(audit.回合[0].终态==='stopped'&&audit.回合[0].名额==='ended')return
    await pause(80)
  }
  throw Error('CHANGE_NOT_STOPPED')
}

/** 重比限离线变更场景，原项目、目标、补充、验收、规则和交付人必须完全一致。二次冲突直接报告失败。 */
async function confirmChange(ui,item,form){
  const review=button(form,'核对分工'),confirm=button(form,'确认变更'),compare=button(form,'重新比较')
  await review.click()
  if(ui.report.检查项==='change')await settleChange(ui)
  for(let i=0;i<=1;i++){
    await confirm.or(compare).waitFor()
    if(await confirm.isVisible()){
      const proof=await form.innerText()
      assert.ok([extra,'本次忽略',item.goal,rule,'项目协调员'].every(text=>proof.includes(text)))
      // 正常确认后直接离开。只有明确返回冲突且旧按钮已失效，才允许对当前草案重新比较。
      await confirm.click()
      await confirm.waitFor({state:'hidden'})
      if(!await form.isVisible())return
    }
    assert.ok(!i&&ui.report.检查项==='change'&&await compare.isVisible())
    ui.stage('停止回执后原核对失效，逐项重新比较')
    await settleChange(ui)
    await compare.click()
    await review.waitFor()
    // 重新比较使用原来保留的填写值，禁止代填遗漏字段或选择其他任职。
    assert.equal(await form.getByLabel('任务目标',{exact:true}).inputValue(),item.goal)
    assert.equal(await form.getByLabel('步骤1输入').inputValue(),(item.input??item.goal)+'\n'+extra)
    assert.equal(await form.getByLabel('验收条件',{exact:true}).inputValue(),extra)
    assert.equal(await form.getByLabel('步骤1规则1').inputValue(),'skip')
    assert.equal(await form.getByLabel('交付负责人').locator('option:checked').innerText(),'项目协调员')
    ui.report.重新比较={保留原稿:true,初次核对失效:true,未重复派发:true}
    await review.click()
  }
  throw Error('CHANGE_NOT_CONFIRMED')
}

/** 项目会话选定单条追加，三入口都须回到同一任务和新版本。未实际投递时不应显示接收或验收。 */
export async function addRequirement(ui,item,{recordOnly=false}={}){
  const {page,stage}=ui
  stage('项目会话追加并核对原任务')
  await button(page,item.name).click()
  const lead=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await lead.getByLabel('消息草稿').fill(extra)
  await button(lead,'保存草稿').click()
  await lead.getByText('已同步',{exact:true}).waitFor()
  await button(lead,'用本条追加要求').click()
  const panel=label(page,'追加要求')
  const target=panel.getByLabel('选择原任务')
  assert.equal(await target.inputValue(),'')
  await target.selectOption(item.id)
  assert.equal(await panel.getByLabel('追加草稿').inputValue(),extra)
  await button(panel,'选择影响步骤').click()
  const form=formFor(page)
  await form.getByLabel('影响步骤1').check()
  await button(form,'记录补充').click()
  const input=form.getByLabel('步骤1输入')
  assert.equal(await input.inputValue(),(item.input??item.goal)+'\n'+extra)
  if(recordOnly){
    await button(form,'关闭任务分工').click()
    await form.waitFor({state:'hidden'})
    return
  }
  // 首版选择的 10 分钟必须保留在对照页；本人明确忽略后才能单独让这次任务按 5 分钟处理。
  const picked=form.getByLabel('步骤1规则1')
  assert.equal(await picked.inputValue(),'apply')
  await picked.selectOption('skip')
  await form.getByLabel('验收条件',{exact:true}).fill(extra)
  await confirmChange(ui,item,form)
  await form.waitFor({state:'hidden'})
  item.acceptance=extra
  item.rule='skip'
  const card=page.locator('main [data-task-id="'+item.id+'"]')
  await card.getByText(/已确认分工 v2/).waitFor()
  await backToChat(page)
  await inspectTask(ui,item)
}

/** 只按原任务号查详情。旧数据偶尔也含 v2，必须检查同一张卡的交付和本版状态。 */
async function inspectTask(ui,item){
  const {page,stage}=ui
  stage('主会话项目会话任务详情对照同一版')
  const link=links(page).and(page.locator('[data-task-id="'+item.id+'"]'))
  await link.getByText(/交付人 .* v2/).waitFor()
  await link.click()
  const card=page.locator('main [data-task-id="'+item.id+'"]')
  await card.getByText(/已确认分工 v2/).waitFor()
  const progress=await card.getByLabel('最新补充进度').innerText()
  assert.ok(['项目会话','已记录','已纳入计划 v2','尚未验证'].every(value=>progress.includes(value)))
  assert.ok(!progress.includes('已接收'))
  await button(card,'查看分工').click()
  const form=formFor(page)
  await button(form,'提出变更').waitFor()
  assert.ok((await form.innerText()).includes(extra))
  await button(form,'关闭任务分工').click()
  await backToChat(page)
}

/** 对同一项目两份原文和其他独立项目核实本轮实际将发送的内容。预览不产生尝试或消耗。 */
async function verifyRules(ui,items){
  const {page,stage}=ui
  stage('逐份核对规则冲突和原请求')
  const queue=await openRuns(page)
  for(const item of items){
    const text=await reviewText(queue,item,items.filter(other=>item.name!==other.name))
    if(item.rule==='apply')assert.ok(text.includes(rule)&&!text.includes(extra))
    else if(item.rule==='skip')assert.ok(text.includes(extra)&&!text.includes(rule)&&!text.includes('10 分钟'))
    else assert.ok(!text.includes(extra)&&!text.includes(rule))
    await button(queue,'返回队列').click()
  }
  await button(queue,'关闭执行队列').click()
  const audit=await runAudit(ui)
  assert.equal(audit.尝试数+audit.预留数+audit.记录数,0)
}

/** 先向总管输入自然语言，核对问句和含糊补充，不投递。随后取消中项，并为完整的三项目组合另起独立一组。 */
export async function checkWorkspaceFlow(ui){
  const {page,report,stage}=ui
  await setupProjects(ui,sample,true)
  stage('普通问题不会建立任务')
  await editor(page).fill('青桐商城和橙花账本有什么区别？')
  await button(page,'发送').waitFor()
  assert.equal(await page.locator('[data-plan-draft]').count(),0)
  const items=sample.map((name,index)=>({name,goal:name+goals[index],acceptance:'列出两条说明和依据',rule:index?undefined:'apply'}))
  const message=await splitBatch(ui,items,true)
  await cancelMiddle(ui,items,message)
  for(const item of [items[0],items[2]])await confirmItem(ui,item,items)
  items[1].goal+='并标明页数'
  await splitBatch(ui,[items[1]])
  await confirmItem(ui,items[1],items)
  // “刚才那个”不可默认为最后一个项目，取消本窗不得冻结任何现任任务。
  stage('模糊追补先选择任务')
  await editor(page).fill('给刚才那个补测试')
  await button(page,'核对去向').waitFor()
  await editor(page).press('Enter')
  const target=label(page,'追加要求')
  assert.equal(await target.getByLabel('选择原任务').inputValue(),'')
  assert.ok(await button(target,'选择影响步骤').isDisabled())
  await ui.shot(1024,'追加先选原任务')
  await button(target,'关闭追加要求').click()
  await resize(ui,1440)
  await editor(page).fill('')
  await addRequirement(ui,items[0])
  const next={name:sample[0],goal:sample[0]+'整理第二批模拟登录规则',acceptance:'列出默认时长',rule:'apply'}
  await splitBatch(ui,[next])
  await confirmItem(ui,next)
  items.push(next)
  await verifyRules(ui,items)
  assert.equal(await links(page).count(),items.length)
  report.分工={一句三项:true,双击一批:true,取消中项:true,原文重送需明示另建:true,普通问题未建任务:true,
    模糊补充先选任务:true,已确认:items.length,三入口同号同版:true,本次忽略十分钟:true,另单可采用原规则:true,已接收:false,已验证:false,投递:0}
  return items
}

/** 重启后检查原任务、更新后的分工和待派发内容，确保没有再次提交或自动调度。 */
export async function restoredFlow(ui,items){
  await backToChat(ui.page)
  await resize(ui,1440)
  await inspectTask(ui,items[0])
  await verifyRules(ui,items)
  assert.equal(await links(ui.page).count(),items.length)
  ui.report.分工.重启一致=true
}

import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {controls} from './w20-lead-window.mjs'

const project='虚构商城',other='虚构周报',goal='核对虚构导出字段'
const firstDraft='仅留在第一任期的草稿',rule='只在小林任职保留的核对习惯'

/** 通过组织管理新建两个无目录项目。首任专属，另一项目明确选公共 Bot，往返时不得携带任期草稿。 */
async function create({click,page,field,inspect,shot,button}){
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(project)
  await field('专属 Bot 名称').fill('小林')
  await click('创建并进入')
  await page.getByText(/项目负责人对话.*可见资料 0/).waitFor()
  await field('消息草稿').fill(firstDraft)
  await click('保存草稿')
  await field('规则内容').fill(rule)
  await click('确认记忆')
  await page.getByText(rule,{exact:true}).waitFor()
  await shot('首任')
  // 先形成两个候选和一名独立交付人。只创建普通任职，不把任务或项目负责人随创建一并授予。
  for(const name of ['小周','小禾','研发']){
    await click('添加任职')
    await field('创建专属 Bot').check()
    await field('专属 Bot 名称').fill(name)
    await click('确认任职')
    await button('联系'+name).waitFor()
  }
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(other)
  await field('选用公共 Bot').check()
  await field('公共 Bot').selectOption({label:'资料 Bot'})
  await click('创建并进入')
  await page.getByText('项目负责人 · 资料 Bot · v1',{exact:true}).waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
  assert.ok(!(await page.locator('main').innerText()).includes(rule))
  await shot('公共身份独立任职')
  await click(project)
  await page.getByText('项目负责人 · 小林 · v1',{exact:true}).waitFor()
  assert.equal(await field('消息草稿').inputValue(),firstDraft)
  assert.equal(inspect().counts.目录,0)
}

/** 从现任原消息明确发起分工。首任执行一个步骤、研发独立执行另一步，用来核对部分失权不冻结全部工作。 */
async function assign({click,field,editor,card,shot,inspect}){
  await field('消息草稿').fill(goal)
  await click('用本条拟定分工')
  assert.equal(await field('提议人').locator('option:checked').innerText(),'项目负责人 · 小林')
  await field('验收条件').fill('核对列序与示例')
  await field('交付负责人').selectOption({label:'研发'})
  await field('交接依据').fill('虚构列序清单')
  await field('步骤1名称').fill('核对列序')
  await click('添加步骤')
  await field('步骤2名称').fill('独立整理示例')
  await field('步骤2输入').fill('只整理虚构列名')
  await field('步骤2执行者').selectOption({label:'研发'})
  await field('步骤2需要交付人').uncheck()
  assert.ok(!await field('步骤2依赖步骤1').isChecked())
  await click('核对分工')
  await editor.getByText(/接手预览 · 研发/).waitFor()
  assert.equal(inspect().counts.任务,0)
  await shot('首版交接')
  await click('确认分工')
  await editor.waitFor({state:'hidden'})
  await card.getByText(/原提议人.*小林.*已确认分工 v1/).waitFor()
  // 当前编辑恢复为已保存草稿，避免把未发文字或旧规则误判成已交接内容。
  await field('消息草稿').fill(firstDraft)
  const before=inspect()
  assert.deepEqual(before.plans[0].版本,[{提议:'小林',交付:'研发'}])
  assert.deepEqual(before.plans[0].步骤.map(row=>row.state),['waiting','waiting'])
  return before
}

/** 主窗保持核对页，另一服务连接先按同版确认。主窗旧决定须失败且显示双方人选，不得自动换任第二次。 */
async function compete({click,field,page,shot,inspect},before){
  await click('更换负责人')
  await field('候选负责人').selectOption({label:'小禾'})
  await click('预览换任')
  await button(page,'确认换任').waitFor()
  assert.equal(inspect('compete'),true)
  await click('确认换任')
  const warning=page.locator('.orgCompare')
  await warning.waitFor()
  assert.match(await warning.innerText(),/原选择.*小禾.*v1[\s\S]*现任.*小周.*v2/)
  const changed=inspect()
  assert.deepEqual(changed.terms,['小林','小周'])
  assert.deepEqual(changed.plans,before.plans)
  assert.equal(changed.digest,before.digest)
  await shot('同版换任冲突')
  await click(project)
  await page.getByText('项目负责人 · 小周 · v2',{exact:true}).waitFor()
  await page.getByRole('region',{name:'项目负责人对话'}).waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
  assert.ok(!(await page.locator('main').innerText()).includes(rule))
  await click('任期历史')
  await click('查看第1次任职')
  await page.getByText(firstDraft,{exact:true}).waitFor()
  await shot('原任期只读')
  await page.keyboard.press('Escape')
}

/** 撤销原负责人任职后，独立步骤仍可等待。主会话直达原任务并分别联系现任和交付人，不生成调度或追加。 */
async function pause({click,card,field,page,shot,inspect}){
  await click('撤销小林的任职')
  await page.getByText('确认后受影响的步骤 · 1').waitFor()
  await click('确认撤销')
  await card.locator('[data-work-id]').filter({hasText:'核对列序'}).getByText('已暂停').waitFor()
  const paused=inspect()
  assert.deepEqual(paused.plans[0].步骤.map(row=>row.state),['paused','waiting'])
  assert.deepEqual(paused.plans[0].版本,[{提议:'小林',交付:'研发'}])
  await click('主会话')
  await button(card,'查看任务').click()
  await card.getByText(/原提议人.*小林.*已确认分工 v1/).waitFor()
  assert.equal(await field('消息草稿').count(),0)
  await card.scrollIntoViewIfNeeded()
  await shot('原任务部分暂停')
  const panel=page.getByRole('dialog',{name:'联系任务成员',exact:true})
  for(const [action,name,mode] of [['联系项目负责人','小周','仅讨论'],['联系交付人','研发','拟原方案变更']]){
    await button(card,action).click()
    await panel.waitFor()
    assert.ok((await panel.innerText()).includes(name))
    assert.equal(await field('任务联系草稿').inputValue(),'')
    await button(panel,mode).click()
    await field('任务联系草稿').fill('核对'+name+'负责的范围')
    await button(panel,'保存草稿').click()
    await panel.getByText('草稿已保存',{exact:true}).waitFor()
    assert.equal(await button(panel,'核对变更').count(),Number(name==='研发'))
    await shot(mode)
    await button(panel,'关闭联系任务成员').click()
  }
  assert.deepEqual(inspect(),paused)
}

/** 停用现任后验证空缺，明确补任后再单独提出改派，旧签名、已撤任私聊和许可均不能转到新交付。 */
async function reassign({click,field,page,shot,inspect,card,editor}){
  await click(project)
  await click('撤销小周的任职')
  await click('确认撤销')
  await button(page,'补任负责人').waitFor()
  assert.equal(await field('消息草稿').count(),0)
  await shot('待指定')
  await click('补任负责人')
  await field('候选负责人').selectOption({label:'小禾'})
  await click('预览换任')
  await click('确认补任')
  await page.getByText('项目负责人 · 小禾 · v4',{exact:true}).waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
  await click('任期历史')
  assert.ok(await button(page,'查看第1次任职').isDisabled())
  await page.keyboard.press('Escape')
  const before=inspect()
  assert.deepEqual(before.terms,['小林','小周','待指定','小禾'])
  assert.deepEqual(before.plans[0].版本,[{提议:'小林',交付:'研发'}])
  await button(card,'查看分工').click()
  await editor.getByText(/第 1 版交付人.*研发/).waitFor()
  await click('提出变更')
  await field('交付负责人').selectOption({label:'小禾'})
  await field('步骤1执行者').selectOption({label:'小禾'})
  await click('核对分工')
  await button(editor,'确认变更').waitFor()
  const text=await editor.locator('.planSummary').innerText()
  assert.ok(['虚构列序清单','接手预览 · 小禾','原操作许可'].every(word=>text.includes(word)))
  assert.ok(![firstDraft,rule,'核对研发负责的范围'].some(word=>text.includes(word)))
  assert.deepEqual(inspect().plans,before.plans)
  await shot('单独核对改派')
  await click('确认变更')
  await editor.waitFor({state:'hidden'})
  await button(card,'联系负责人兼交付人').waitFor()
  await shot('确认后的交付人')
  const after=inspect()
  assert.deepEqual(after.plans[0].版本.map(row=>row.交付),['研发','小禾'])
  assert.deepEqual(after.plans[0].步骤.map(row=>row.state),['waiting','waiting'])
  return after
}

/** 在已核验的唯一工作台重放 T14。只返回虚构署名、受影响步骤和实际计数，操作申请的实证另由审批场景提供。 */
export async function run(input){
  const ui=await controls(input,'lead'),{page,size,files}=ui
  const work={...ui,card:page.locator('[data-task-id]').filter({hasText:goal}),
    editor:page.getByRole('dialog',{name:'任务分工',exact:true})}
  await create(work)
  const before=await assign(work)
  await size(1280)
  await compete(work,before)
  await pause(work)
  await size(1024)
  const after=await reassign(work)
  for(const key of ['个人回合','队列尝试','操作','分工模拟','调用','旧任务执行'])assert.equal(after.counts[key],0)
  return {场景:'T14',任期:after.terms,同版确认成功:1,旧决定撤下:true,撤权后:['暂停','等待'],
    联系:['仅讨论','拟原方案变更'],独立改派:after.plans[0].版本,计数:after.counts,操作申请及旧许可:'另见审批专项',截图:files}
}

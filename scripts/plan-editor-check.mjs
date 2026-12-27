import assert from 'node:assert/strict'

/** 填入虚构的三步方案。通过控件选任职并检查授权目录，避免用接口构造界面上无法选中的分工。 */
async function firstDraft(dialog){
  const field=name=>dialog.getByLabel(name,{exact:true})
  const add=dialog.getByRole('button',{name:'添加步骤',exact:true})
  assert.equal(await field('任务目标').inputValue(),'A 商城新增登录')
  assert.equal(await field('验收条件').inputValue(),'')
  assert.ok(await dialog.getByRole('button',{name:'核对分工'}).isDisabled())
  // 负责人提议与交付人分开。依据和待解决意见均只使用本单虚构内容。
  await field('验收条件').fill('能登录，错误信息经独立复核，使用说明可查。')
  await field('提议人').selectOption({label:'项目负责人 · 小林'})
  await field('交付负责人').selectOption({label:'研发'})
  await field('交付能力').selectOption({index:0})
  await field('交接依据').fill('商城登录验收清单')
  await field('待解决意见').fill('核对错误提示')
  // 仅研发能使用前端目录，默认引擎不写入本次覆盖。独立复核只依赖第一步。
  const steps=[['开发登录','研发'],['独立复核','小禾'],['整理说明','小周']]
  for(const [index,[title,executor]] of steps.entries()){
    if(index)await add.click()
    const name='步骤'+(index+1)
    await field(name+'名称').fill(title)
    await field(name+'执行者').selectOption({label:executor})
    await field(name+'能力').selectOption({index:0})
    // 逐步校验无继承授权，并保留第三步作为后续改派和冻结范围的独立对照。
    assert.equal(await field(name+'目录前端').count(),index?0:1)
    assert.equal(await field(name+'引擎').inputValue(),'')
    await field(name+'需要交付人').setChecked(index===0)
  }
  await field('步骤1目录前端').check()
  await field('步骤2依赖步骤1').check()
  await field('步骤2独立复核').check()
  await field('步骤2引擎').selectOption({label:'Antigravity'})
  // 第三步不引用前序，也不需要交付人，不能随第一步一同冻结。
  for(const name of ['步骤3依赖步骤1','步骤3依赖步骤2','步骤3需要交付人'])
    assert.equal(await field(name).isChecked(),false)
}

/** 在调用方已打开的隔离窗口中核对首版分工。故意成环再修正，截图只经上层统一脱敏和宽度检查。 */
export async function checkEditor({page,shot}){
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  const button=name=>dialog.getByRole('button',{name,exact:true})
  await dialog.waitFor()
  await firstDraft(dialog)
  // 循环依赖不能核对、保存或直接确认。断开回边后仅保留第二步等待第一步。
  const back=dialog.getByLabel('步骤1依赖步骤2',{exact:true})
  await back.check()
  await dialog.getByText(/循环依赖.*步骤 1 → 步骤 2 → 步骤 1/).waitFor()
  assert.ok(await button('核对分工').isDisabled())
  assert.ok(await button('保存草案').isDisabled())
  assert.equal(await button('确认分工').count(),0)
  await shot('循环依赖')
  await back.uncheck()
  // 连按退出时原生对话框也必须保留脏稿。明确继续编辑后，刚刚解除的回边不得被还原。
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await button('继续编辑').click()
  assert.equal(await back.isChecked(),false)
  assert.equal(await dialog.getByLabel('步骤2名称',{exact:true}).inputValue(),'独立复核')
  // 等待持久化完成，再从当前草案进入只读核对，保证截图不是仅在本地编辑框内生效。
  await button('保存草案').click()
  await dialog.getByText('草案已保存',{exact:true}).waitFor()
  await dialog.locator('.planEditor>.choices').first().evaluate(node=>{node.scrollTop=0})
  await shot('首版分工')
  await button('核对分工').click()
  await button('确认分工').waitFor()
  // 核验真实快照的目录、覆盖、参与人、交接排除项，核对不能自行发布。
  const text=await dialog.innerText()
  for(const expected of ['小林','交付负责人　研发','接手预览 · 研发','开发登录','独立复核','整理说明',
    '默认 Codex','本次 Antigravity','前端','商城登录验收清单','核对错误提示','原操作许可','不启动引擎','步骤 2 等待 步骤 1'])
    assert.ok(text.includes(expected),expected)
  await shot('首版核对')
  await button('确认分工').click()
  await dialog.waitFor({state:'hidden'})
}

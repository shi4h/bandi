import assert from 'node:assert/strict'

const discussion='只讨论登录提示的语气，暂时不改分工。'
const independent='单独整理商城操作词汇表'
const change='原登录方案补充超时提示'

/** 按精确名称在当前卡内选择操作，避免触发背景会话或另一个任务的同名按钮。 */
function button(panel,name){
  return panel.getByRole('button',{name,exact:true})
}

/** 只保存当前交付人的联系草稿。尚未保存的内容不得转入独立分工，也不能作为变更提议。 */
async function saveAs(contact,mode,body){
  await button(contact,mode).click()
  await contact.getByLabel('任务联系草稿',{exact:true}).fill(body)
  assert.equal(await button(contact,mode).getAttribute('aria-pressed'),'true')
  await contact.getByText('尚未保存',{exact:true}).waitFor()
  // 首次保存前入口可以隐藏或禁用，重点是不能绕过本地回执。
  for(const action of ['转为独立草案','核对变更']){
    const target=button(contact,action)
    if(await target.count())assert.ok(await target.isDisabled())
  }
  await button(contact,'保存草稿').click()
  await contact.getByText('草稿已保存',{exact:true}).waitFor()
  assert.ok(await button(contact,'保存草稿').isDisabled())
  // 仅讨论连转换入口也不提供。另两种目的只提供与本次选择一致的操作。
  assert.equal(await button(contact,'转为独立草案').count(),Number(mode==='拟独立任务'))
  assert.equal(await button(contact,'核对变更').count(),Number(mode==='拟原方案变更'))
}

/** 放弃本次方案现场，不保存新任务、不记录补充。返回后核对的是同一张首版卡片。 */
async function leaveProposal(editor,card){
  await button(editor,'关闭任务分工').click()
  await button(editor,'放弃编辑并关闭').click()
  await editor.waitFor({state:'hidden'})
  await button(card,'联系交付人').waitFor()
  assert.match(await card.innerText(),/已确认分工 v1/)
}

/** 验证只带入主动选中的一条文字。控件值与界面说明都检查，避免仅检查正文漏掉隐藏在表单中的串稿。 */
async function independentDraft(editor){
  await editor.waitFor()
  for(const name of ['任务目标','步骤1名称','步骤1输入']){
    assert.equal(await editor.getByLabel(name,{exact:true}).inputValue(),independent)
  }
  for(const name of ['验收条件','交接依据','待解决意见']){
    assert.equal(await editor.getByLabel(name,{exact:true}).inputValue(),'')
  }
  // 新目标没有原任务历史和待记录的补充，也不会自动进入确认状态。
  assert.equal(await editor.getByLabel('步骤2名称',{exact:true}).count(),0)
  assert.equal(await button(editor,'查看历史').count(),0)
  assert.equal(await button(editor,'记录补充').count(),0)
  assert.ok(await button(editor,'核对分工').isDisabled())
  assert.doesNotMatch(await editor.innerText(),/A 商城新增登录|开发登录|商城登录验收清单|只讨论登录提示/)
}

/** 核对补充仍指向首版和原交付人。仅预览冻结范围，不能把核对操作当作同意记录。 */
async function changeDraft(editor){
  await editor.waitFor()
  assert.equal(await editor.getByLabel('补充内容',{exact:true}).inputValue(),change)
  assert.ok(await button(editor,'记录补充').isDisabled())
  assert.equal(await button(editor,'确认变更').count(),0)
  // 预览只触及开发及其复核，独立的整理说明只作为可选项出现。
  await editor.getByLabel('影响步骤1',{exact:true}).check()
  const scope=await editor.locator('.planSummary').innerText()
  for(const item of ['A 商城','第 1 版交付人','研发','开发登录','独立复核'])assert.ok(scope.includes(item),item)
  assert.ok(!scope.includes('整理说明'))
  const text=await editor.innerText()
  for(const other of [discussion,independent])assert.ok(!text.includes(other))
}

/** 从虚构商城首版详情依次演练三种目的。只保存联系草稿，截图统一交给上层核对窗口并遮盖临时路径。 */
export async function checkContact({page,shot}){
  const card=page.locator('[data-task-id]').filter({hasText:'A 商城新增登录'})
  const contact=page.getByRole('dialog',{name:'联系任务成员',exact:true})
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  await button(card,'查看分工').waitFor()
  const before=await card.innerText()
  const drafts=await page.locator('[data-plan-draft]').count()
  // 先确认测试入口确为研发本人且没有旧稿，避免用本轮样本覆盖先前的内容。
  await button(card,'联系交付人').click()
  await contact.waitFor()
  assert.match(await contact.innerText(),/收件人\s*研发\s*· 交付人/)
  assert.equal(await contact.getByLabel('任务联系草稿',{exact:true}).inputValue(),'')
  await saveAs(contact,'仅讨论',discussion)
  await shot('讨论')
  // 保存不会自动转换。必须先选择独立任务，再显式打开只含该条文字的首版草案。
  await saveAs(contact,'拟独立任务',independent)
  await button(contact,'转为独立草案').click()
  await independentDraft(editor)
  await shot('独立草案')
  await leaveProposal(editor,card)
  // 重新联系同一任职，确认旧联系记录仍在，但不会串入新补充。
  await button(card,'联系交付人').click()
  assert.equal(await contact.getByLabel('任务联系草稿',{exact:true}).inputValue(),independent)
  await saveAs(contact,'拟原方案变更',change)
  await button(contact,'核对变更').click()
  await changeDraft(editor)
  await shot('变更提议')
  await leaveProposal(editor,card)
  // 仅还原本轮新建的虚构联系稿，离开原卡前确认没有待保存编辑、分工变化或新增方案。
  await button(card,'联系交付人').click()
  assert.equal(await contact.getByLabel('任务联系草稿',{exact:true}).inputValue(),change)
  await saveAs(contact,'仅讨论','')
  await button(contact,'关闭联系任务成员').click()
  await contact.waitFor({state:'hidden'})
  assert.equal(await card.innerText(),before)
  assert.equal(await page.locator('[data-plan-draft]').count(),drafts)
}

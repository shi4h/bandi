import assert from 'node:assert/strict'

const title='A 商城新增登录'
const returned='这条先撤回'
const draft='保留这份草稿'

/** 限定当前行或右侧决定区，不能对另一任务中同名的等待项执行撤回。 */
function button(panel,name){
  return panel.getByRole('button',{name,exact:true})
}

/** 记录其他任务及普通问答的条目标识、状态与尝试次数。回查时不依赖卡片排序或屏幕可见区域。 */
async function siblings(dialog,taskId){
  const rows=dialog.locator('[data-queue-task]:not([data-queue-task="'+taskId+'"]) [data-queue-item]')
  return rows.evaluateAll(nodes=>nodes.map(node=>({
    id:node.getAttribute('data-queue-item'),status:node.querySelector('.pill').textContent,
    attempts:node.querySelector('p').textContent
  })).sort((a,b)=>a.id.localeCompare(b.id)))
}

/** 对同一执行会话先入队一条，再留下另一份未发文字；第二次编辑只返回列表，不允许再次提交。 */
async function queueAndEdit(first,details){
  const input=details.getByLabel('下一条内容',{exact:true})
  await button(first,'下一条').click()
  assert.equal(await input.inputValue(),'')
  await input.fill(returned)
  await button(details,'加入队列').click()
  // 受理成功后会自动回到记录区，下一次打开必须看到已清空的本会话编辑框。
  await details.getByRole('heading',{name:'队列记录',exact:true}).waitFor()
  await button(first,'下一条').click()
  assert.equal(await input.inputValue(),'')
  await input.fill(draft)
  await button(details,'返回队列').click()
}

/** 撤回后的两份原文必须先并列展示，明确选择追加后才合并。复查原会话并只清空本轮测试草稿。 */
async function merge(first,details,shot){
  assert.equal(await details.getByLabel('撤回原文',{exact:true}).inputValue(),returned)
  assert.equal(await details.getByLabel('已有草稿',{exact:true}).inputValue(),draft)
  // 点撤回后列表可能只露出首回合尾部，滚回该行，便于同屏核对执行中和已撤回两种状态。
  await first.evaluate(node=>node.scrollIntoView({block:'start'}))
  await shot('撤回到草稿')
  await button(details,'追加到草稿').click()
  // 再开一次同一条的输入，确认合并结果在本窗口保留，不能只检查点击后的临时显示。
  const input=details.getByLabel('下一条内容',{exact:true})
  assert.equal(await input.inputValue(),draft+'\n'+returned)
  await button(details,'返回队列').click()
  await button(first,'下一条').click()
  assert.equal(await input.inputValue(),draft+'\n'+returned)
  // 清空的是已核对的本轮未发稿，后续测试应能重新输入，不能把合并结果再次加入队列。
  await input.fill('')
  assert.ok(await button(details,'加入队列').isDisabled())
  await button(details,'返回队列').click()
  await details.getByRole('heading',{name:'队列记录',exact:true}).waitFor()
}

/** 调用方已在隔离主会话打开执行队列。仅对 A 的第二条撤回，原工作保持执行，其他范围不得改变。 */
export async function checkWithdraw(page,shot){
  const dialog=page.getByRole('dialog',{name:'执行队列',exact:true})
  const details=dialog.locator('.queueDetails')
  const card=dialog.locator('[data-queue-task]').filter({has:page.getByRole('heading',{name:title,exact:true})})
  const rows=card.locator('[data-queue-item]')
  await rows.first().getByText('执行中',{exact:true}).waitFor()
  assert.equal(await rows.count(),1)
  // 先取得任务和原工作编号。新增、撤回后仍按编号回查，两个回合可能显示相同的步骤名称。
  const taskId=await card.getAttribute('data-queue-task')
  const before=await siblings(dialog,taskId)
  const firstId=await rows.first().getAttribute('data-queue-item')
  const first=card.locator('[data-queue-item="'+firstId+'"]')
  await queueAndEdit(first,details)
  // 定位等待前序的第二条，不使用固定下标，避免其他条目状态变化后点错撤回。
  const waiting=rows.filter({has:page.getByText('等待前序',{exact:true})})
  const nextId=await waiting.getAttribute('data-queue-item')
  assert.notEqual(nextId,firstId)
  const second=card.locator('[data-queue-item="'+nextId+'"]')
  // 发出撤回前确认尚未尝试过，撤回不能取代打断操作。
  assert.match(await second.innerText(),/尝试 0 次/)
  await button(second,'撤回').click()
  await button(details,'确认撤回').click()
  await second.getByText('已撤回',{exact:true}).waitFor()
  await merge(first,details,shot)
  // 撤回必须留在历史中，不能释放 A 首回合占用或误触其他任务及普通问答。
  assert.equal(await rows.count(),2)
  assert.equal(await first.locator('.pill').innerText(),'执行中')
  assert.match(await first.innerText(),/尝试 1 次/)
  assert.equal(await second.locator('.pill').innerText(),'已撤回')
  assert.match(await second.innerText(),/尝试 0 次/)
  assert.deepEqual(await siblings(dialog,taskId),before)
}

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

/** 在本轮虚构商城建立独立复核任职。两份项目同在主会话，仅选商城，其他范围不参与本任务。 */
async function draft(page,marker) {
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const field=name=>page.getByLabel(name,{exact:true})
  await field('草稿').fill('')
  await click('AI 组织')
  await click('A 商城')
  // 复核人仅在商城任职，避免开发者自行复核或借用订单成员的权限。
  await click('添加任职')
  await field('创建专属 Bot').check()
  await field('专属 Bot 名称').fill('小禾')
  // 等项目内出现新成员的联系入口再拆单，防止尚未生效的任职参与分工。
  await field('项目跟进').check()
  await click('确认任职')
  await page.getByRole('button',{name:'联系小禾'}).waitFor()
  // 统一导航直达主会话，避免在其他个人联系人页拆单。三个步骤共用同一份调用额度。
  await click('主会话')
  await field('草稿').fill('A 商城登录验收')
  await click('拆分任务')
  await click('预览拆分')
  await click('生成独立草案')
  // 主会话只用于生成草案，验收标记只写进本次分工，不能作为聊天正文发出。
  await field('草稿').fill('')
  await click('打开草案')
  await field('验收条件').fill('仅核对虚构登录结果和说明 · '+marker)
  const names=['开发登录','独立复核','整理说明']
  // 开发和整理由同一人分会话执行，用来检查独立步骤是否错误地随开发失败而暂停。
  for (const [i,title] of names.entries()) {
    if (i) await click('添加步骤')
    const step='步骤'+(i+1)
    await field(step+'名称').fill(title)
    await field(step+'执行者').selectOption({label:i===1?'小禾':'小林'})
    // 只让开发依赖交付人，避免给单独复核和整理说明增加额外的交付条件。
    await field(step+'输入').fill('仅用于演练 · '+title)
    await field(step+'需要交付人').setChecked(i===0)
  }
  // 复核只能在开发完成后启动，且保留本版单次引擎覆盖；说明没有前序。
  await field('步骤2依赖步骤1').check()
  await field('步骤2独立复核').check()
  await field('步骤2引擎').selectOption({label:'Antigravity'})
  await click('核对分工')
  await click('确认分工')
  // 等待本次正式工作卡出现，防止把未确认的草案当成可调度项。
  await page.locator('[data-task-id]').waitFor()
  await click('执行队列')
}

/** T05 故意让开发失败。观察复核冻结、无关项继续、恢复与追加额度每一项独立的决定。 */
export async function checkDependencies(page,shot) {
  const marker=randomUUID().slice(0,8),stages=[]
  await draft(page,marker)
  const panel=page.getByRole('dialog',{name:'执行队列'})
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const click=name=>button(panel,name).click()
  const rows=panel.locator('[data-queue-item]')
  const [a,d,c]=['开发登录','独立复核','整理说明'].map(title=>rows.filter({hasText:title}))
  const status=(row,label)=>row.getByText(label,{exact:true}).waitFor()
  /** 观察渲染的固定配置与尝试数，测试不能从某个按钮已返回就推断启动。 */
  async function stage(name,focus) {
    await focus.evaluate(node=>node.scrollIntoView({block:'center'}))
    const steps=await rows.evaluateAll(nodes=>nodes.map(n=>({title:n.querySelector('b').textContent,
      status:n.querySelector('.pill').textContent,attempts:n.querySelector('p').textContent})))
    stages.push({name,at:new Date().toISOString(),steps})
    await shot(name)
  }
  // 两个名额供开发与整理并行。三次调用只够两项首轮和开发重试，复核必须另等额度。
  await panel.getByLabel('并发名额').fill('2')
  await click('设置名额')
  await panel.getByLabel('追加调用数').fill('3')
  await click('追加额度')
  await click('调度就绪项')
  // 先记录前序尚未完成时的状态，才能区分复核的正常等待和失败引起的冻结。
  await status(a,'执行中')
  await status(d,'等待依赖')
  await status(c,'执行中')
  await stage('等待依赖',d)
  // 只给开发回报失败。复核应冻结，整理说明仍应运行。
  await button(a,'模拟失败').click()
  await status(a,'失败')
  await status(d,'已暂停')
  await status(c,'执行中')
  // 对照可用操作，防止复核虽显示暂停，却仍可绕过失败的前序恢复。
  assert.equal(await button(d,'恢复').count(),0)
  await stage('失败只停下游',d)
  // 再点调度和完成独立步骤都不会重试原操作，复核仍未开始。
  await click('调度就绪项')
  await button(c,'模拟完成').click()
  await status(c,'已完成')
  assert.match(await a.innerText(),/尝试 1 次/)
  assert.match(await d.innerText(),/Antigravity · 尝试 0 次/)
  // 明确同意重试才允许再次调用开发，失败那次仍计入原任务的已用次数。
  await button(a,'重试').click()
  await click('确认重试')
  await status(a,'执行中')
  await button(a,'模拟完成').click()
  await status(a,'已完成')
  // 前序重新完成只消除依赖阻塞，恢复复核和为它追加调用次数是两个独立决定。
  await status(d,'已暂停')
  await button(d,'恢复').click()
  await click('确认恢复')
  await status(d,'等待额度')
  await stage('成员共享额度',d)
  // 只有用户另点调度时开始，新增次数不批准文件或命令。
  await panel.getByLabel('追加调用数').fill('1')
  await click('追加额度')
  await status(d,'等待调度')
  assert.match(await d.innerText(),/尝试 0 次/)
  // 本次覆盖只对复核生效，核对模拟回合的引擎显示和尝试数，不调用真实客户端。
  await click('调度就绪项')
  await status(d,'执行中')
  assert.match(await d.innerText(),/Antigravity · 尝试 1 次/)
  await stage('明确恢复复核',d)
  await button(d,'模拟完成').click()
  // 三步完成、名额归零后仍待用户核对成果。总消耗还应包括失败的那一次。
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  await panel.getByText('待核对成果',{exact:true}).waitFor()
  const total=await panel.locator('.queueAllowance span').first().innerText()
  const used=Number(total.match(/已用 (\d+) \/ 4 次/)?.[1])
  assert.equal(used,4)
  return {marker,stages,used,client:'隔离模拟，未执行真实开发和复核'}
}

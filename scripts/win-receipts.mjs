import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {seedQueue} from './queue-setup.mjs'
import {resize} from './win-window.mjs'
import {trialHome} from './win-input.mjs'

/** 仅为两个已确认的项目任务各加一次模拟额度。必须在两个步骤真正占位后才继续，不能用排队态冒充并行。 */
async function schedule({page,click},tasks) {
  await click('执行队列')
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByLabel('并发名额',{exact:true}).fill('2')
  await button(panel,'设置名额').click()
  // 并行上限不是单项预算。逐卡核对额度并等待回执，禁止自动重发。
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  for(const {taskId} of tasks) {
    const card=panel.locator('[data-queue-task="'+taskId+'"]')
    await card.getByLabel('追加调用数',{exact:true}).fill('1')
    await button(card,'追加额度').click()
    await card.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  }
  // 两项都已调度，后续只让独立模拟端给出完成回执，不增加第三个回合。
  await button(panel,'调度就绪项').click()
  await panel.getByText('并发名额　2 / 2',{exact:true}).waitFor()
  assert.equal(await panel.locator('[data-queue-item]').count(),2)
  await button(panel,'关闭执行队列').click()
  await panel.waitFor({state:'hidden'})
}

/** 在主会话按原任务卡和标题等到后台状态发生变化。不得主动刷新页面、重开会话或重新填写草稿。 */
export async function states({page,tasks},completed) {
  for(const [index,{taskId,title}] of tasks.entries()) {
    const card=page.locator('[data-task-id="'+taskId+'"]')
    const status=index<completed?'已完成':'执行中'
    await card.getByText('当前步骤　'+title+' · '+status,{exact:true}).waitFor()
  }
  assert.equal(await page.locator('[data-task-id]').count(),2)
}

// 在同一工作台的模拟队列中提交已启动项目的回执，避免自动化切换焦点中断中文预编辑。
export async function deliver(ui,index) {
  const {page,tasks}=ui
  const {scope,taskId}=tasks[index]
  const at=performance.now()
  await page.evaluate(async taskId=>{
    // 使用主会话已可用的队列协议，按本轮任务查服务签发的条目和令牌，不能构造执行结果。
    const request=command=>window.organization({op:'queue',requestId:crypto.randomUUID(),command})
    const result=await request({kind:'list'})
    const group=result.queue?.view.groups.find(group=>group.taskId===taskId)
    const row=group?.rows[0]
    // 只能回报当前允许模拟完成的原条目，缺失或冲突均立即终止。
    if(group?.rows.length!==1||!row?.signals.includes('done'))throw Error('没有可完成的原任务')
    const reply=await request({kind:'sample',itemId:row.itemId,token:row.token,signal:'done'})
    if(reply.error||!reply.queue)throw Error('模拟回执未获受理')
  },taskId)
  // 由原服务回执触发工作卡重读，不能手动重绘或补发回执。
  await states(ui,index+1)
  return {项目:scope,已完成项数:index+1,模拟回执至主窗可见毫秒:Math.round(performance.now()-at)}
}

/** 按本次宽度和程序类型核权后建两项模拟任务，始终在原主会话核对回报。 */
export async function prepare(ui,width,trial=false) {
  const {page,app}=ui
  await resize(ui,width)
  // 原双回报包只能用模拟队列，不能因集成包新增手动终端而放宽独立预检。
  if(trial)await trialHome(ui,true)
  else assert.ok(await page.evaluate(()=>window.queueTrial&&!window.manualTerminal&&!window.actionApproval&&!window.reviewDelivery))
  const tasks=await seedQueue(page,{projectsOnly:true})
  await schedule(ui,tasks)
  // 用户输入前确认两张工作卡均在原生主窗口，回报期间不能通过切换焦点刷新。
  await states({page,tasks},0)
  assert.equal(app.windows().length,1)
  const primary=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].id)
  await page.bringToFront()
  await page.getByLabel('草稿',{exact:true}).focus()
  await page.waitForFunction(()=>document.hasFocus())
  return {...ui,tasks,primary}
}

/** 按两张原卡核对各自的尝试、额度与回执，只返回汇总。首次和重开复查均不得调度或补领额度。 */
export async function totals({page,tasks}) {
  assert.equal(new Set(tasks.map(task=>task.taskId)).size,2,'双回报必须核对两个不同任务')
  const result=await page.evaluate(async ids=>{
    const requestId=crypto.randomUUID()
    const reply=await window.organization({op:'queue',requestId,command:{kind:'list'}})
    if(reply.error||reply.requestId!==requestId||!reply.queue)throw Error('未取得本轮只读队列')
    const {groups,events,capacity,occupied}=reply.queue.view
    // 按原任务身份查找，不能用总计两次掩盖重复执行。重开后还要排除已用数未变但总额度被放大的情况。
    const each=ids.map(id=>groups.find(group=>group.taskId===id)).every(group=>
      group?.rows.length===1&&group.rows[0].attempts===1&&group.rows[0].status==='已完成'&&
      group.budget.limit===1&&group.budget.used===1&&group.budget.held===0)
    return {任务数:groups.length,名额:capacity,逐项各一次完成:each,剩余占用:occupied,
      模拟启动:events.filter(e=>e.label==='模拟已启动').length,模拟完成:events.filter(e=>e.label==='模拟完成').length}
  },tasks.map(item=>item.taskId))
  assert.deepEqual(result,{任务数:2,名额:2,逐项各一次完成:true,剩余占用:0,模拟启动:2,模拟完成:2})
  return result
}

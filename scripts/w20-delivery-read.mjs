import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {button} from './home-check.mjs'
import {finishFiles} from './file-window.mjs'
import {openTaskDraft,seedEmptyProjects} from './queue-setup.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {usage} from './w20-window.mjs'

const timeout=180000

/** 只给当前全新工作台提交虚构纯文字。随机题号仅放入步骤输入，目标、项目名称和验收要求均不可代替正文。 */
export async function task(page,letter) {
  const scope=letter==='A'?'A 商城':'B 订单'
  const title=scope+(letter==='A'?'核对虚构登录说明':'核对虚构分页说明')
  const tag='READ-'+letter+'-'+randomBytes(6).toString('hex').toUpperCase()
  const question='虚构文字核对。只回复下面这一行，保留编号，不添加解释。\n'+tag+' 已核对。'
  await openTaskDraft(page,{title,scope})
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  await field('验收条件').fill('仅需返回本步虚构编号及文字确认')
  await field('步骤1输入').fill(question)
  await field('步骤1引擎').selectOption('Codex')
  await button(dialog,'核对分工').click()
  await button(dialog,'确认分工').waitFor()
  assert.ok((await dialog.innerText()).includes(tag))
  await button(dialog,'确认分工').click()
  await dialog.waitFor({state:'hidden'})
  const card=page.locator('[data-task-id]').filter({hasText:title})
  await card.waitFor()
  const id=await card.getAttribute('data-task-id')
  assert.ok(id)
  return {id,tag,question}
}

/** 原窗按稳定任务号定位，不按卡片位置猜答复归属。重开也必须是同一受控入口且不可见模拟派发按钮。 */
export async function open(page,tasks) {
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('设置名额并追加额度后，逐项核对虚构文字。',{exact:true}).waitFor()
  assert.equal(await panel.locator('.queueSignals').count(),0)
  assert.equal(await button(panel,'调度就绪项').count(),0)
  assert.equal(await panel.locator('[data-queue-task]').count(),2)
  const cards=tasks.map(item=>({...item,card:panel.locator('[data-queue-task="'+item.id+'"]')}))
  for (const {card} of cards) assert.equal(await card.locator('[data-queue-item]').count(),1)
  return {cards,panel,details:panel.locator('.queueDetails')}
}

/** 通过本人可见控件设置总名额，调整不隐含开始本题的决定。每个任务仅追加一次，只能消耗自己的一份。 */
export async function limits({cards,panel}) {
  await panel.getByLabel('并发名额',{exact:true}).fill('1')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  for (const {card} of cards) {
    await card.getByLabel('追加调用数',{exact:true}).fill('1')
    await button(card,'追加额度').click()
    await card.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  }
}

/** 在原卡 card 上按 regular 区分普通问题和任务。逐字核对原文才授权四次验证，失败不切换引擎。 */
export async function verify({details},{card,question,regular=false}) {
  await button(card,regular?'核对普通问题':'核对只读步骤').click()
  const input=details.locator('[data-reading-input]')
  assert.ok(await input.textContent()===question)
  const check=details.getByRole('checkbox',{name:'已核对，输入全为虚构，仅需文字答复',exact:true})
  const confirm=button(details,regular?'仅验证本题 4 题':'仅验证本步 4 题')
  assert.ok(await confirm.isDisabled())
  await check.check()
  await confirm.click()
  await button(details,regular?'只发送本题一次':'只发送本步一次').waitFor({timeout})
  assert.ok(await input.textContent()===question)
}

/** 回到本次已验证的原卡 card，按 regular 选对应确认键。原文仍匹配才点击一次，不能重新核验或重发。 */
export async function send({details},{card,question,regular=false}) {
  await button(card,regular?'核对普通问题':'核对只读步骤').click()
  const post=button(details,regular?'只发送本题一次':'只发送本步一次')
  await post.waitFor()
  assert.ok(await details.locator('[data-reading-input]').textContent()===question)
  await post.click()
}

/** 针对两个不同项目，从原任务卡打开独立答复。仅返给控制器摘要计数，题号和问答原文保留在当批内存。 */
async function answers({cards,panel,details}) {
  const values=[]
  for (const {card,tag,question} of cards) {
    await button(card,'查看答复').waitFor({timeout})
    await card.getByText('已用 1 / 1 次　预留 0 次',{exact:true}).waitFor()
    await button(card,'查看答复').click()
    const text=await details.locator('[data-reading-answer]').textContent()
    assert.ok(text?.includes(tag)&&text.includes('已核对')&&!cards.some(other=>other.tag!==tag&&text.includes(other.tag)))
    assert.ok(await details.locator('[data-reading-input]').textContent()===question)
    values.push(text)
  }
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  return values
}

/** 同一物理库重开只查看，不执行任何授权动作。原答复逐字比对，仅向外层返回重开是否通过。 */
async function reopen(first,tasks,prior) {
  const app=await first.reopen(),child=app.process()
  let monitor
  try {
    const page=await app.firstWindow()
    monitor=watchMainWindow({app,page})
    page.setDefaultTimeout(12000)
    await resize({app,page},1024)
    const restored=await answers(await open(page,tasks))
    assert.ok(restored.every((text,index)=>text===prior[index]))
    monitor.check()
  } finally {
    monitor?.end()
    await finishFiles({app,profile:first.profile})
    confirmTrialExit(child)
  }
}

/** 当前驱动仅用于同版验收。环回与真实中转由外层分配独立环境，核验、投递和重开均无降级或重发。 */
export async function readQueue({launch,runtime,stage}) {
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&typeof stage==='boolean')
  assert.equal(process.env.BANDI_WIN_ACCEPTANCE,stage?'stage':'installed')
  const secret=()=>randomBytes(24).toString('hex')
  const first=await launch({mode:'qread',channel:secret()+'.'+secret(),runtime})
  const watch=watchMainWindow(first),{page}=first
  let tasks,prior,ledger
  const stages=[...Array(8).fill('verify'),'ask','ask']
  try {
    page.setDefaultTimeout(12000)
    await resize(first,1440)
    await seedEmptyProjects(page)
    tasks=[await task(page,'A'),await task(page,'B')]
    assert.ok(tasks[0].id!==tasks[1].id)
    const board=await open(page,tasks)
    const {panel,cards:[a,b]}=board
    await limits(board)
    await verify(board,a)
    await verify(board,b)
    await resize(first,1280)
    await send(board,a)
    // 以真实等待和占用为准。同一条目尚未取得启动回执时也保留预留，不以响应耗时推算并发。
    await b.card.getByText('等待名额',{exact:true}).waitFor()
    await panel.getByText('并发名额　1 / 1',{exact:true}).waitFor()
    await panel.getByLabel('并发名额',{exact:true}).fill('2')
    await button(panel,'设置名额').click()
    await send(board,b)
    await panel.getByText('并发名额　2 / 2',{exact:true}).waitFor()
    prior=await answers(board)
    // 两路实收可乱序，不能把日志先后猜成项目归属。这里只校验先八道验证再两道本题及逐次实际用量。
    ledger=usage(first.profile,stages)
    watch.check()
    assert.deepEqual(first.errors,[])
  } finally {
    watch.end()
    await finishFiles(first)
  }
  confirmTrialExit(first.child)
  await reopen(first,tasks,prior)
  // 之前只验证重开的两份答复，若后台误发第三题会漏检。重开后必须仍为原十份记录，不以固定题数推算费用。
  assert.deepEqual(usage(first.profile,stages),ledger)
  return {项目:2,步骤:2,验证:8,核对:2,一名额阻断:1,同时占用:2,最终占用:0,独立回报:2,重开一致:2,额外窗口:0,
    [stage?'环回':'实传']:ledger}
}

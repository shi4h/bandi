import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {lstatSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import electron from 'electron'
import {choose,row} from './brief-actions.mjs'
import {button} from './native-project-check.mjs'
import {workspaceWindow} from './workspace-window.mjs'
import {isolatedProfile} from './workspace-project-check.mjs'
import {screen} from './workspace-check-common.mjs'

const title='核对展台开放时间',lead='会场协调'
const name='虚构会场 '+randomBytes(3).toString('hex')
const fields=['待决定数','阻塞原因','等待方','最近截止时间','等待时长']
const id=/^[a-f\d-]{36}$/i

/** 只通过项目原入口建立本轮虚构资料，不借个人用户区或旧任务创建测试前提。 */
async function create(page) {
  await button(page,'添加项目').click()
  const panel=page.getByRole('dialog',{name:'新建项目',exact:true})
  await panel.getByLabel('项目名称').fill(name)
  await panel.getByLabel('专属 Bot 名称').fill(lead)
  await button(panel,'创建并进入').click()
  await panel.waitFor({state:'hidden'})
}

/** 相同项目、名称、成员和首步标题，依赖关系及期限不同。仅核对和保存本地分工，绝不确认执行。 */
async function add(page,example) {
  const cards=page.locator('main [data-task-id]')
  const before=await cards.evaluateAll(nodes=>nodes.map(node=>node.dataset.taskId))
  await button(page,'拟定分工').click()
  const form=page.getByRole('dialog',{name:'任务分工',exact:true})
  await form.getByLabel('任务目标',{exact:true}).fill(title)
  await form.getByLabel('验收条件',{exact:true}).fill('分别列出虚构时段')
  await form.getByLabel('交付负责人').selectOption({label:lead})
  await form.getByLabel('步骤1执行者').selectOption({label:lead})
  await form.getByLabel('步骤1名称').fill('整理时间')
  await form.getByLabel('步骤1输入').fill(example.input)
  if(example.child) {
    await button(form,'添加步骤').click()
    await form.getByLabel('步骤2名称').fill('归并时段')
    await form.getByLabel('步骤2输入').fill('等首步核实后再归并。')
    await form.getByLabel('步骤2依赖步骤1').check()
  }
  await button(form,'核对分工').click()
  await button(form,'确认分工').waitFor()
  assert.ok((await form.innerText()).includes(example.input))
  await button(form,'确认分工').click()
  await form.waitFor({state:'hidden'})
  // 不能从卡片顺序、首个同名标题或最近项目猜测实际任务号。
  await cards.nth(before.length).waitFor()
  const all=await cards.evaluateAll(nodes=>nodes.map(node=>node.dataset.taskId))
  const fresh=all.filter(value=>!before.includes(value))
  assert.equal(fresh.length,1)
  assert.match(fresh[0],id)
  example.task=fresh[0]
  const card=page.locator('main [data-task-id="'+example.task+'"]')
  await button(card,'截止时间').click()
  const dialog=page.getByRole('dialog',{name:'任务截止时间',exact:true})
  await dialog.getByLabel('本地截止时间').fill(example.date+'T08:30')
  await button(dialog,'确认设置').click()
  await dialog.waitFor({state:'hidden'})
  await card.locator('.taskDeadline').filter({hasText:example.date}).waitFor()
}

/** 无论从任务、总览还是简报进入，都必须聚焦这一原号，且不得提前生成授权单或读取模型全文。 */
async function focus(page,example) {
  const board=page.getByRole('dialog',{name:'执行队列',exact:true})
  const group=board.locator('[data-queue-task="'+example.task+'"]')
  const current=group.locator('[data-queue-item][tabindex="-1"]')
  await current.waitFor()
  assert.equal(await board.locator('[data-queue-item][tabindex="-1"]').count(),1)
  const item=await current.getAttribute('data-queue-item')
  assert.match(item,id)
  if(example.item)assert.equal(item,example.item)
  else example.item=item
  assert.ok(await current.evaluate(node=>node===document.activeElement))
  assert.equal(await current.getAttribute('data-state'),'待派发')
  assert.equal(await group.locator(':scope > .spread:first-child .pill').innerText(),'待派发')
  assert.equal(await board.locator('[data-queue-item]').count(),3)
  assert.equal(await board.locator('[data-queue-item]').filter({hasText:'尝试 0 次'}).count(),3)
  assert.equal(await board.getByLabel('交给模型的全文').count(),0)
  assert.equal(await board.locator('.queueSignals').count(),0)
  assert.doesNotMatch(await board.innerText(),/演练|模拟|确认并加入队列/)
  // 有依赖的下一步不能提前出现执行核对按钮，单项暂停和恢复同样不得将另一任务一并改动。
  const child=board.locator('[data-state="等待依赖"]')
  await child.waitFor()
  assert.equal(await button(child,'核对执行').count(),0)
  return {board,current}
}

/** 仅读取当前卡片的原工作号。新窗口或主会话同名项均不能替代项目中刚登记的原任务。 */
async function fromCard(page,example) {
  const card=page.locator('main [data-task-id="'+example.task+'"]')
  // 冷启后主会话也有同一张任务卡。只有项目现场有期限与实际步骤，等交接完成后再点项目中的入口。
  await card.locator('.taskDeadline').filter({hasText:example.date}).waitFor()
  await button(card,'执行与回报').click()
  return focus(page,example)
}

/** 离开决定页不会授权、发出或删除任务。检查当前两个独立滚动区域无横向溢出。 */
async function closeBoard(board) {
  assert.ok(await board.locator('.queueList,.queueDetails').evaluateAll(nodes=>
    nodes.length===2&&nodes.every(node=>node.scrollWidth<=node.clientWidth+1)))
  await button(board,'关闭执行队列').click()
  await board.waitFor({state:'hidden'})
}

/** 通过无客户端的只读核对页验证拒绝，下一步只操作本地暂停和恢复，观察另一条同名工作不受影响。 */
async function inspect({page,stage,shot},[a,b]) {
  stage('任务链接定位和无客户端拦截')
  const first=await fromCard(page,a)
  await button(first.current,'核对执行').click()
  await first.board.locator('.queueDetails [role="alert"]').filter({hasText:'客户端'}).waitFor()
  assert.equal(await button(first.board,'确认并加入队列').count(),0)
  await shot(1280,'未选客户端不派发')
  await closeBoard(first.board)
  stage('暂停和恢复单条工作')
  const {board,current}=await fromCard(page,b)
  assert.notEqual(a.item,b.item)
  const other=board.locator('[data-queue-item="'+a.item+'"]')
  await button(current,'暂停').click()
  await button(board,'确认暂停').click()
  await button(current,'恢复').waitFor()
  assert.equal(await other.getAttribute('data-state'),'待派发')
  assert.equal(await current.getAttribute('data-state'),'已暂停')
  await shot(1024,'同名单步独立暂停')
  await button(current,'恢复').click()
  await button(board,'确认恢复').click()
  await button(current,'核对执行').waitFor()
  assert.equal(await current.getAttribute('data-state'),'待派发')
  assert.equal(await other.getAttribute('data-state'),'待派发')
  await closeBoard(board)
}

/** 同项目有两个同名任务时按已选期限定位较早的那一项；返回原简报，焦点和当次授权必须保留。 */
async function brief({page,stage,shot},example) {
  stage('简报按期限切回原任务和步骤')
  await button(page,'快捷进入总览').click()
  const items=page.locator('.inboxResults[aria-busy=false] [data-inbox-key]')
  await items.nth(1).waitFor()
  assert.equal(await items.count(),2)
  await button(page,'项目简报').click()
  await page.locator('.briefSelection').waitFor()
  await choose(page,[name],fields)
  await button(page,'生成简报').click()
  const line=row(page,name)
  await button(line,'查看原请求').waitFor()
  const summary=await line.innerText()
  assert.ok(summary.includes('2 项待决定')&&summary.includes(example.date)&&summary.includes('待派发'))
  assert.ok(!summary.includes(example.input)&&!summary.includes(title))
  await button(line,'查看原请求').click()
  const {board}=await focus(page,example)
  await shot(1440,'简报定位同名原项')
  await closeBoard(board)
  await button(page,'返回简报').click()
  await line.waitFor()
  assert.ok(await line.evaluate(node=>node===document.activeElement))
}

/** 冷启后必须仍是原工作号。只撤回未投递的指定项，正文回到该窗口，剩余同名事项从总览精确回跳。 */
async function cold({page,app,stage,shot},[a,b]) {
  stage('冷启与单项撤回')
  await isolatedProfile(page,app)
  await button(page,name).click()
  await button(page,'拟定分工').waitFor()
  stage('冷启原项目的任务链接')
  const {board,current}=await fromCard(page,b)
  await button(current,'撤回').click()
  await button(board,'确认撤回').click()
  const original=board.getByLabel('撤回原文')
  await original.waitFor()
  assert.equal(await original.inputValue(),b.input)
  assert.equal(await current.getAttribute('data-state'),'已撤回')
  await shot(1280,'冷启撤回未发工作')
  await button(board,'返回队列').click()
  await closeBoard(board)
  stage('总览只剩原独立待办')
  await button(page,'快捷进入总览').click()
  const item=page.locator('.inboxResults[aria-busy=false] [data-inbox-key]')
  await item.first().waitFor()
  assert.equal(await item.count(),1)
  await button(item,'查看原项').click()
  const target=await focus(page,a)
  assert.equal(await target.board.locator('[data-queue-item="'+b.item+'"]').getAttribute('data-state'),'已撤回')
  await closeBoard(target.board)
  assert.equal(app.windows().length,1)
}

/** 退出实窗后以只读连接复核本轮物理库。只回传数量，拒绝任何一次领取、预留、投递或预算修改。 */
function verify(root,withdrawn) {
  const file=join(root,'profile','bandi-workspace.sqlite')
  assert.ok(realpathSync.native(file)===file&&lstatSync(file).isFile()&&lstatSync(file).nlink===1)
  const probe=`
    const db=new (require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true})
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    const values=['queue_items','queue_attempts','queue_budgets','queue_calls','native_run_log','native_queue_claims'].map(count)
    values.push(count("queue_items WHERE state='withdrawn'"),count("queue_items WHERE armed>0"))
    db.close()
    process.stdout.write(JSON.stringify(values))`
  const result=spawnSync(electron,['-e',probe,file],{cwd:root,windowsHide:true,timeout:10000,encoding:'utf8',
    env:{SystemRoot:process.env.SystemRoot,PATH:'',ELECTRON_RUN_AS_NODE:'1',USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root}})
  assert.equal(result.status,0)
  assert.deepEqual(JSON.parse(result.stdout),[3,0,0,0,0,0,withdrawn,0])
}

/** 使用默认的离线启动器和独立资料，第二次原样重开。错误只由共用报告输出固定阶段和代码位置。 */
export async function checkWorkspaceQueue(w) {
  const examples=[{input:'只核对甲区的虚构时段',date:'2034-02-05',child:true},{input:'只核对乙区的虚构时段',date:'2034-02-04'}]
  await w.run(async ui=>{
    ui.stage('同一项目登记同名任务')
    await isolatedProfile(ui.page,ui.app)
    await create(ui.page)
    for(const example of examples)await add(ui.page,example)
    await inspect(ui,examples)
    await brief(ui,examples[1])
  })
  verify(w.root,0)
  await w.run(async ui=>{
    try{await cold(ui,examples)}
    catch(error){
      // 仅读取固定提示类别，不能从任职、正文或本地路径取调试资料。
      w.report.现场=await screen(ui.page)
      throw error
    }
  })
  verify(w.root,1)
  w.report.队列={同名任务:2,步骤:3,依赖拦截:true,无客户端拦截:true,单项暂停恢复:true,
    简报按期限定位:true,冷启保留原号:true,单项撤回:1,总览定位:true,预算:0,预留:0,执行尝试:0,投递记录:0}
}

/** 独立命令只跑离线工作区。导入给统一检查时，由调用方决定使用刚创建的临时库。 */
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const w=await workspaceWindow()
  try{await checkWorkspaceQueue(w);w.save()}
  catch(error){w.save(error);process.exitCode=1}
}

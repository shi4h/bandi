import assert from 'node:assert/strict'
import {join} from 'node:path'
import {startFiles,setupPair,finishFiles} from './file-window.mjs'
import {originalFiles} from './file-actions.mjs'
import {button} from './home-check.mjs'
import {seedQueue,openTaskDraft} from './queue-setup.mjs'
import {shot} from './auth-window.mjs'
import {observeDual} from './dual-observe.mjs'

const title='导出服务调整字段顺序'
const change='仅模拟短信，验证码 5 分钟有效'
const scope='导出服务'

/** 用原生选择过的双仓建立项目，只有开发任职能选两目录。复核人不读仓库，未取得差异与测试证据前没有输入。 */
async function assign(ui) {
  const {page,click,field,sample}=ui
  await setupPair(ui)
  await click('配置小林')
  for (const name of ['前端','服务']) await field(join(sample,name)).check()
  await click('确认保存')
  // 先分别确认任职。复核默认引擎和开发相同，本次专门用单步骤覆盖，检查不会悄悄更改其他步骤。
  await page.getByRole('dialog',{name:'配置任职'}).waitFor({state:'hidden'})
  await click('添加任职')
  await field('创建专属 Bot').check()
  await field('专属 Bot 名称').fill('阿宁')
  await field('代码复核').check()
  await click('确认任职')
  await button(page,'联系阿宁').waitFor()
  // 任务须从用户选定的唯一分句进入，不能把其他两个项目及其输入并到本次操作中。
  await click('主会话')
  await openTaskDraft(page,{scope,title})
}

/** 在真实分工编辑器指定两个不同的候选引擎。传递限制只作为计划要求，不把文字或分工确认当成实际隔离证据。 */
async function publish(ui) {
  const dialog=ui.page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  assert.equal(await field('任务目标').inputValue(),title)
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),'小林')
  await field('验收条件').fill('按约定调整姓名、房间、电话的顺序，保留用户备注。测试和本版差异经独立复核后再验收。')
  // 只在开发步骤选入两个虚构目录，当前阶段只确认工作范围，不代表获准写入、测试或传给客户端。
  await field('步骤1名称').fill('调整导出模板')
  await field('步骤1输入').fill('核对服务字段约定，申请只调整前端模板首行。')
  assert.equal(await field('步骤1引擎').inputValue(),'')
  for (const name of ['前端','服务']) await field('步骤1目录'+name).check()
  await button(dialog,'添加步骤').click()
  // 唯一复核步骤依赖开发，执行者另选阿宁，既不继承整仓路径也不自动带走第一步的输入。
  await field('步骤2名称').fill('独立复核本版')
  await field('步骤2执行者').selectOption({label:'阿宁'})
  await field('步骤2能力').selectOption({label:'代码复核'})
  await field('步骤2输入').fill('仅核对获准的本版差异和对应测试证据，列明未验证项。')
  await field('步骤2引擎').selectOption({label:'Antigravity'})
  // 两个条件均由控件明确选择。只改引擎名或角色名都不能证明复核与本任务版本有关联。
  await field('步骤2依赖步骤1').check()
  await field('步骤2独立复核').check()
  assert.equal(await dialog.getByLabel(/^步骤2目录/).count(),0)
  await button(dialog,'核对分工').click()
  await button(dialog,'确认分工').waitFor()
  // 先检查服务返回的确认快照，再核对最终入库来源。审批、测试和复核仍须取得各自的独立回执。
  const preview=await dialog.innerText()
  for(const expected of ['阿宁','默认 Codex','本次 Antigravity','步骤 2 等待 步骤 1','不启动引擎'])
    assert.ok(preview.includes(expected),expected)
  await button(dialog,'确认分工').click()
  await dialog.waitFor({state:'hidden'})
  await ui.page.getByText('0 份待确认',{exact:true}).waitFor()
  const card=ui.page.locator('[data-task-id]').filter({hasText:title})
  await card.waitFor()
  return card.getAttribute('data-task-id')
}

/** 从登录原卡明确追加，仅验证未启动时的本地登记和暂停，不能冒充改到一半、执行者已收到或五分钟已验证。 */
async function appendLogin(ui,mall,output) {
  const {page,field,click}=ui
  const card=page.locator('[data-task-id="'+mall.taskId+'"]')
  await button(card,'回复任务').click()
  await field('追加草稿').fill(change)
  await click('选择影响步骤')
  // 影响目标只有 A 的第一个步骤。不能因另有一个同名负责人把补充传给其他项目。
  assert.equal(await field('补充内容').inputValue(),change)
  await field('影响步骤1').check()
  await click('记录补充')
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  await dialog.getByText(/补充已在本机登记，暂无执行者接收回执/).waitFor()
  // 核对历史只读状态，随后关闭。没有用户确认新版、发送或撤回动作。
  await button(dialog,'查看历史').click()
  await dialog.getByText('已记录，等待接收 · 第 1 版',{exact:true}).waitFor()
  await dialog.locator('.planSummary').evaluate(node=>node.scrollTop=node.scrollHeight)
  assert.ok((await dialog.innerText()).includes(change))
  await shot(ui,output,'登录仅本地登记')
  await button(dialog,'关闭任务分工').click()
  await dialog.waitFor({state:'hidden'})
}

/** 按真实任务号核对项目内可见步骤。三档均留在唯一主窗口，重复检测也不移交输入或改变已确认分工。 */
async function inspectProject(ui,task,output) {
  const {page}=ui
  await button(page.locator('nav.side'),task.scope).click()
  const card=page.locator('.leadTask[data-task-id="'+task.taskId+'"]')
  await card.waitFor()
  const expected=await card.locator('.taskSteps [data-work-id]').evaluateAll(nodes=>nodes.map(node=>node.dataset.workId))
  // 通过当前项目按钮进入，不能用其他任职或全局工具预览替代本次项目检查。
  const trigger=button(page,'检查引擎')
  await trigger.click()
  const dialog=page.getByRole('dialog',{name:'项目引擎检查',exact:true})
  await dialog.locator('time').waitFor()
  assert.ok((await dialog.locator('.engineLead').innerText()).includes(task.scope))
  const statuses=await dialog.locator('[data-engine] .pill').allTextContents()
  assert.deepEqual(statuses,['未检测到','未检测到'])
  // 每步必须匹配原工作号和确认时的引擎。任何其他项目工作或重复条目都使本次观察失败。
  const rows=await dialog.locator('[data-engine-step]').evaluateAll(nodes=>nodes.map(node=>({
    task:node.dataset.engineTask,step:node.dataset.engineStep,engine:node.dataset.stepEngine})))
  assert.ok(rows.every(row=>row.task===task.taskId))
  assert.deepEqual(rows.map(row=>row.step),expected)
  assert.deepEqual(rows.map(row=>row.engine),task.scope===scope?['Codex','Antigravity']:['Codex'])
  const checked=await dialog.locator('time').getAttribute('datetime')
  // 真实动作没有开放入口，不能出现核对号、确认写入或运行命令。检测窗口只允许返回与重查。
  assert.equal(await dialog.locator('button').count(),3)
  if (task.scope===scope) await shot(ui,output,'双步骤未获准执行')
  await button(dialog,'返回项目').click()
  await dialog.waitFor({state:'hidden'})
  assert.equal(await trigger.evaluate(node=>document.activeElement===node),true)
  return {项目:task.scope,时间:checked,本项目工作号匹配:true,指定引擎:rows.map(row=>row.engine),本包入口:statuses}
}

/** 独立核查实际数据库登记。A 仅冻结、B 保持、C 两个角色明确；仍无确认过的第二版或可交给真实引擎的复核输入。 */
function compare(first,after) {
  const [a,b,c]=first.项目
  assert.deepEqual(first.项目.map(row=>row.范围),['A','B','C'])
  assert.equal(first.本地排队,4)
  assert.ok(first.项目.every(row=>row.分工版===1&&row.本地追加===0&&row.客户端接收===0))
  assert.deepEqual(c.步骤.map(row=>row.引擎),['Codex','Antigravity'])
  // 不靠 UI 文案推断独立性。数据库中必须明确记录覆盖、前序和不含任何目录的复核步骤。
  assert.deepEqual(c.步骤.map(row=>row.目录数),[2,0])
  assert.deepEqual(c.步骤.map(row=>row.本次覆盖),[false,true])
  assert.deepEqual(c.步骤.map(row=>row.独立复核),[false,true])
  assert.deepEqual(c.步骤[1].依赖,[1])
  assert.equal(b.步骤[0].状态,'等待中')
  // 只允许一项本地追加和该项等待状态变化。原件、审批、计量和其他项目逐字段对照。
  const expected=structuredClone(first)
  assert.equal(a.步骤[0].状态,'等待中')
  expected.项目[0].本地追加=1
  expected.项目[0].步骤[0].状态='已暂停'
  assert.deepEqual(after,expected)
}

/** 在刚创建的独立双仓窗口布置三项本机分工。预览和核验共用同一路径，任何模拟执行入口混入即停止。 */
async function prepare(ui) {
  const {app,page,errors}=ui
  app.on('window',()=>errors.push('意外开窗'))
  assert.ok(await app.evaluate(({app},{profile,root})=>app.getPath('userData')===profile&&process.env.PATH===root,
    {profile:ui.profile,root:ui.root}))
  // 本包只提供组织和本机检出工具。没有队列模拟、操作审批和复核端，实际操作在取得客户端资格以前不得开始。
  assert.ok(await page.evaluate(()=>!window.queueTrial&&!window.actionApproval&&!window.reviewDelivery))
  const [mall,orders]=await seedQueue(page,{projectsOnly:true})
  await assign(ui)
  const taskId=await publish(ui)
  return {mall,orders,taskId}
}

/** 预览只进入当前窗口的导出项目。原件仍是全新样本，检查和本地追加由体验者自行决定，不执行客户端指纹采集。 */
export async function previewProject() {
  const ui=await startFiles(1280,false,[],{dualFiles:true})
  try {
    const {taskId}=await prepare(ui)
    await button(ui.page.locator('nav.side'),scope).click()
    await ui.page.locator('.leadTask[data-task-id="'+taskId+'"]').waitFor()
    await button(ui.page,'检查引擎').waitFor()
    // 启动核对可自动关窗。交互预览等用户自己退出，不把界面停留时间当成执行时长。
    assert.equal((await observeDual(ui)).本地排队,4)
    assert.deepEqual(ui.errors,[])
    if (!process.argv.includes('--check-preview')) await ui.app.waitForEvent('close',{timeout:0})
  } finally {await finishFiles(ui)}
}

/** 每条预定路线各建全新独立双仓及组织库。本次只能到达共同的资格检查，不能把受阻写作用户拒绝或验收通过。 */
export async function checkPath(width,output,intent) {
  const ui=await startFiles(width,false,[],{dualFiles:true})
  ui.files=[]
  const {app,page,errors}=ui
  try {
    // 复用检出专项的固定原件对照。只在测试端比对本包三份虚构历史和未选项，不能根据字节未变推断客户端没读取。
    const unchanged=originalFiles(ui)
    const {mall,orders,taskId}=await prepare(ui)
    // 原件和队列事实取自同一份独立样本，不跨路线拼接。
    const original=await observeDual(ui)
    await appendLogin(ui,mall,output)
    const added=await observeDual(ui)
    compare(original,added)
    // 即使没有客户端也允许进入三个项目。所有检查前后，除了本机追加以外的工作和文件必须不变。
    const projects=[]
    for (const task of [mall,orders,{taskId,scope}]) projects.push(await inspectProject(ui,task,output))
    const final=await observeDual(ui)
    assert.deepEqual(final,added)
    assert.ok(unchanged(),'本轮虚构外部历史、未选项或原仓基线发生变化')
    assert.deepEqual(errors,[])
    // 只有用户主动选择才可另开窗口，执行受阻时更不能弹出另一份客户端。
    assert.equal(app.windows().length,1)
    assert.equal(app.windows()[0],page)
    return {预定路径:intent,宽度:width,高度:900,主窗:1,本地检查:projects,补充前:original,检查后:final,
      三份虚构外部历史与未选项:'本轮前后原件字节一致',客户端定向恢复:'没有本次真实线程，未验证',
      到达阶段:'项目引擎检查',真实端到端:'受阻',用户决定:'尚未到达写入或命令审批',截图:ui.files}
  } finally {await finishFiles(ui)}
}

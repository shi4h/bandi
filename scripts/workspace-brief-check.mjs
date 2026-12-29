import {randomBytes} from 'node:crypto'
import {choose,order,row} from './brief-actions.mjs'
import {button} from './native-project-check.mjs'
import {isolatedProfile} from './workspace-project-check.mjs'
import {resize} from './win-window.mjs'

const fields=['待决定数','阻塞原因','最近截止时间','等待方','影响级别','等待时长']
const owner='交付专员',successor='接任协调',first='项目协调'

/** 只抛出固定编号。真实页面的路径、范围编号、草稿、客户信息和内部异常不得进入安装验收摘要。 */
function check(ok,code) {
  if(!ok)throw Error('WORKSPACE_BRIEF_'+code)
}

/** 按任务编号查找服务当前显示的原卡。标题只用于首个创建回执，不在后续导航时靠同名文字补位。 */
function task(page,id) {
  check(/^[a-z0-9_-]{1,100}$/i.test(id),'TASK_ID')
  return page.locator('main [data-task-id="'+id+'"]')
}

/** 建立一个无目录的虚构项目和独立交付人，给两个项目故意使用同名成员。服务和用户均须按任职区分。 */
async function create(page,example) {
  await button(page,'添加项目').click()
  const panel=page.getByRole('dialog',{name:'新建项目',exact:true})
  await panel.getByLabel('项目名称').fill(example.name)
  await panel.getByLabel('专属 Bot 名称').fill(first)
  await button(panel,'创建并进入').click()
  await panel.waitFor({state:'hidden'})
  for(const name of [owner,successor]) {
    await button(page,'添加任职').click()
    const appoint=page.getByRole('dialog',{name:'添加任职',exact:true})
    await appoint.getByLabel('创建专属 Bot').check()
    await appoint.getByLabel('专属 Bot 名称').fill(name)
    await appoint.getByLabel('项目跟进').check()
    await button(appoint,'确认任职').click()
    await appoint.waitFor({state:'hidden'})
  }
}

/** 提交一项真实本地分工。只登记为待派发，严禁点击执行核对、启动、审批和客户端操作。 */
async function register(page,example) {
  await button(page,'拟定分工').click()
  const panel=page.getByRole('dialog',{name:'任务分工',exact:true})
  await panel.getByLabel('任务目标',{exact:true}).fill(example.title)
  await panel.getByLabel('验收条件',{exact:true}).fill('核对两组虚构展台的开放时间。')
  await panel.getByLabel('交付负责人').selectOption({label:owner})
  await panel.getByLabel('步骤1执行者').selectOption({label:owner})
  await panel.getByLabel('步骤1名称').fill(example.title)
  await panel.getByLabel('步骤1输入').fill(example.marker)
  await button(panel,'核对分工').click()
  await button(panel,'确认分工').waitFor()
  const preview=await panel.innerText()
  check([owner,example.title,example.marker].every(text=>preview.includes(text)),'PREVIEW')
  await button(panel,'确认分工').click()
  await panel.waitFor({state:'hidden'})
  const card=page.locator('main [data-task-id]').filter({hasText:example.title})
  await card.waitFor()
  check(await card.count()===1,'ONE_TASK')
  const id=await card.getAttribute('data-task-id')
  // 只将原卡绑定到本次内存对象，后续即使改派、换任或标题变化也不另造任务。
  await task(page,id).getByText(/已确认分工 v1/).waitFor()
  await roles(task(page,id),first,owner)
  return id
}

/** 一项任务必须分别显示当前项目负责人和原交付人，不能仅因某个名字出现在步骤说明而判定归属正确。 */
async function roles(card,lead,delivery) {
  for(const [label,name] of [['项目负责人',lead],['交付人',delivery]]) {
    const line=card.locator('.taskRoles>.spread').filter({hasText:label})
    await line.getByText(name,{exact:true}).waitFor()
  }
}

/** 从实际任务设置带偏移的期限。弹窗中的编辑值本身不算保存成功，原卡必须返还同一本地日期。 */
async function deadline(page,example) {
  const card=task(page,example.id)
  await button(card,'截止时间').click()
  const panel=page.getByRole('dialog',{name:'任务截止时间',exact:true})
  await panel.getByLabel('本地截止时间').fill(example.date+'T09:15')
  await button(panel,'确认设置').click()
  await panel.waitFor({state:'hidden'})
  await card.locator('.taskDeadline').filter({hasText:example.date+' 09:15'}).waitFor()
}

/** 从确认后的原任务核对换任前后交付、执行与期限。换任只是默认联系人的变化，不允许自动改派。 */
async function replaceLead({page,shot},example) {
  await button(page,'更换负责人').click()
  const panel=page.getByRole('dialog',{name:'更换负责人',exact:true})
  await panel.getByLabel('候选负责人').selectOption({label:successor})
  await button(panel,'预览换任').click()
  await panel.getByText('交付人 · '+owner,{exact:true}).waitFor()
  check((await panel.innerText()).includes(example.title),'HANDOVER')
  await shot?.(1280,'换任保留原交付')
  await button(panel,'确认换任').click()
  await panel.waitFor({state:'hidden'})
  const card=task(page,example.id)
  await roles(card,successor,owner)
  await card.getByText(/已确认分工 v1/).waitFor()
  await card.locator('.taskSteps').getByText(new RegExp('执行者\\s*'+owner)).waitFor()
  check((await card.locator('.taskDeadline').innerText()).includes(example.date),'DUE')
}

/** 主会话和工作总览都从原项目查同一任务，随后只进入项目简报的空白选择页。 */
async function overview({page,app},examples) {
  await button(page,'快捷进入对话').click()
  if(await page.evaluate(()=>innerWidth<=1120))await resize({app,page},1280)
  const one=examples[0]
  // 未选择客户端时，总管在主会话正文显示原卡。选定后的紧凑工作台也可从右栏进入同一张卡。
  const compact=page.locator('.taskList .jobLink').filter({hasText:one.title,visible:true})
  const full=button(task(page,one.id),'查看任务')
  await full.or(compact).first().click()
  await roles(task(page,one.id),successor,owner)
  await button(page,'快捷进入总览').click()
  const results=page.locator('.inboxResults[aria-busy=false]')
  for(const example of examples) {
    const item=results.locator('[data-inbox-key]').filter({hasText:example.name})
    await item.getByText('待派发',{exact:true}).waitFor()
    check(await item.count()===1,'SUMMARY')
  }
  await button(page,'项目简报').click()
  await page.locator('.briefSelection').waitFor()
  check(!await page.locator('.briefSelection input:checked').count()&&await button(page,'生成简报').isDisabled(),'EMPTY_QUERY')
}

/** 同一批只比较选中的两个项目。首次只看期限，再改选所有字段，必须重新授权并清空旧结果。 */
async function compare({page,shot},[a,b]) {
  const names=[a.name,b.name]
  await choose(page,names,['最近截止时间'])
  await button(page,'生成简报').click()
  await row(page,a.name).getByText(new RegExp(a.date)).waitFor()
  const report=page.getByLabel('简报结果',{exact:true})
  check((await order(page)).join('/')===names.join('/')&&!/等我|待派发|项待决定|等待方/.test(await report.innerText()),'FIELDS')
  await choose(page,names,fields)
  await button(page,'生成简报').click()
  for(const example of [a,b]) {
    const line=row(page,example.name)
    await button(line,'查看原请求').waitFor()
    const text=await line.innerText()
    check(text.includes('等我')&&text.includes('待派发')&&text.includes(example.date)&&text.includes('1 项待决定'),'WAIT')
    // 本批是首次获准、无依赖且未执行的原版步骤。真实入列时间已知，简报不应显示未知或把等待归于执行引擎。
    check(/刚开始等待|已等不到 1 分钟|已等 [1-9]/.test(text)&&!text.includes('等待时长未知'),'DURATION')
    // 不从简报回显步骤输入、任务目标、成员姓名或其他项目的原卡内容。
    check(![a.marker,b.marker,a.title,b.title,owner,successor].some(word=>text.includes(word)),'LEAK')
  }
  await button(row(page,b.name),'调整影响').click()
  const edit=page.getByRole('dialog',{name:'调整任务影响',exact:true})
  await edit.getByLabel('任务影响级别').selectOption('blocker')
  await button(edit,'确认影响').click()
  await row(page,b.name).getByText(/阻塞上线（用户指定）/).waitFor()
  check((await order(page))[0]===b.name,'PRIORITY')
  await shot?.(1440,'按次简报与优先级')
}

/** 从简报按原件进入当前待派发项，不触碰执行按钮。返回后撤销甲本次授权，乙的有效记录仍可查看。 */
async function returnAndRevoke({page,shot},[a,b]) {
  await button(row(page,a.name),'查看原请求').click()
  const queue=page.getByRole('dialog',{name:'执行队列',exact:true})
  // 入口只定位，尚未打开执行决定。核对的是明确得到定位的队列项，不能用已选操作的高亮替代。
  const item=queue.locator('[data-queue-task="'+a.id+'"] [data-queue-item][tabindex="-1"]')
  await item.waitFor()
  check(await item.count()===1&&(await item.innerText()).includes('尝试 0 次'),'NOT_STARTED')
  check(!await queue.locator('[data-queue-task="'+b.id+'"]').count(),'QUEUE_SCOPE')
  await button(queue,'关闭执行队列').click()
  await queue.waitFor({state:'hidden'})
  await roles(task(page,a.id),successor,owner)
  await button(page,'返回简报').click()
  const original=row(page,a.name)
  await button(original,'移除本次授权').click()
  await original.waitFor({state:'hidden'})
  await button(row(page,b.name),'进入项目').waitFor()
  check((await order(page)).join('/')===b.name,'REVOKE')
  await shot?.(1024,'撤销本次授权')
}

/** 撤销原交付任职时只暂停使用它的任务。新交付人和执行人都须显式指定，核对了本人填写的交接依据才可确认。 */
async function reassign({page,shot},example) {
  await button(page,example.name).click()
  const card=task(page,example.id)
  await button(page,'撤销'+owner+'的任职').click()
  const remove=page.getByRole('dialog',{name:'撤销任职',exact:true})
  await remove.getByText('确认后受影响的步骤 · 1',{exact:true}).waitFor()
  await button(remove,'确认撤销').click()
  await remove.waitFor({state:'hidden'})
  // 步骤旁的队列摘要也可能写着“已暂停”。只核对原步骤的实际状态，不能让提示语冒充撤任生效。
  await card.locator('.taskSteps [data-work-id] .pill').filter({hasText:/^已暂停$/}).waitFor()
  await button(card,'查看分工').click()
  const panel=page.getByRole('dialog',{name:'任务分工',exact:true})
  await button(panel,'提出变更').click()
  const next=panel.getByLabel('交付负责人')
  check(!await next.inputValue()&&await button(panel,'核对分工').isDisabled(),'AUTO_ASSIGN')
  await next.selectOption({label:first})
  await panel.getByLabel('步骤1执行者').selectOption({label:first})
  const basis='只移交当前版本的虚构开放时间表'
  await panel.getByLabel('交接依据').fill(basis)
  await button(panel,'核对分工').click()
  await button(panel,'确认变更').waitFor()
  check((await panel.innerText()).includes(basis)&&(await panel.innerText()).includes(first),'REVIEW')
  await shot?.(1280,'改派前核对交接')
  await button(panel,'确认变更').click()
  await panel.waitFor({state:'hidden'})
  await card.getByText(/已确认分工 v2/).waitFor()
  await roles(card,successor,first)
}

/** 仅在正式能力的隔离库以当前用户界面核验 T14、T15。两项工作均保留未派发，不代替本人批准模型、命令或交付。
 * options 可传 shot(宽度,名称) 及 stage(阶段名)。全程不向页面注入资料、业务回执、替身客户端或后门。 */
export async function checkWorkspaceBrief(page,app,options={}) {
  const tag=randomBytes(3).toString('hex')
  const examples=['甲','乙'].map((name,index)=>({name:'虚构简报'+name+' '+tag,date:index?'2033-06-13':'2033-06-12',
    title:'核对展期'+name+' '+tag,marker:'仅供核对的虚构展期 '+name+' '+tag,id:''}))
  const ui={page,app,shot:options.shot}
  let stage='准备'
  /** 只输出当前观察阶段，失败时不给外层脚本带出 Playwright 内部页面快照。 */
  function progress(name) {
    stage=name
    options.stage?.(name)
  }
  try {
    await isolatedProfile(page,app)
    progress('登记两个项目的本地分工')
    for(const example of examples) {
      await create(page,example)
      example.id=await register(page,example)
      await deadline(page,example)
    }
    progress('换任保留原任务')
    await button(page,examples[0].name).click()
    await replaceLead(ui,examples[0])
    progress('主会话和总览对账')
    await overview(ui,examples)
    progress('按次授权和简报排序')
    await compare(ui,examples)
    progress('回到原请求和撤销查看')
    await returnAndRevoke(ui,examples)
    progress('撤任后明确改派')
    await reassign(ui,examples[0])
    await button(page,examples[1].name).click()
    await roles(task(page,examples[1].id),first,owner)
    check(app.windows().length===1&&app.windows()[0]===page,'WINDOW')
    return {项目:2,已确认未派发:2,换任后原交付不变:true,主会话总览一致:true,按字段比较:true,
      优先级与期限:true,返回原请求:true,撤销本次授权:true,撤任暂停后改派:true,其他项目独立:true}
  } catch(error) {
    if(error instanceof Error&&/^WORKSPACE_BRIEF_[A-Z_]+$/.test(error.message))throw error
    throw Error('简报代测未通过 · '+stage)
  }
}

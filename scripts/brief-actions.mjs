import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {evidence} from './brief-fixture.mjs'
import {checkDeadline} from './brief-deadline.mjs'

const samples=['养老服务平台','内部周报','外部合作','月度核对','商城系统','内容周刊']
const recommended=[samples[0],samples[1],samples[3],samples[4],samples[2],samples[5]]
const chosen=['待决定数','阻塞原因','最近截止时间','等待方','影响级别','等待时长']

/** 选择器限定在当前简报，防止同名侧栏项目触发跳转。单击的先后顺序不改变项目的同分次序。 */
export function row(page,name){
  return page.getByRole('article',{name,exact:true})
}

/** 明确勾选所列项目和字段。换选后必须空出旧结果，不沿用之前的授权自动查询。 */
export async function choose(page,projects,fields){
  const checks=page.locator('.briefSelection').getByRole('checkbox')
  const labels=new Set([...projects,...fields])
  for(const check of await checks.all()){
    const name=await check.evaluate(el=>el.labels[0].textContent.trim())
    await check.setChecked(labels.has(name))
  }
  assert.equal(await page.locator('.briefSelection input:checked').count(),labels.size)
  assert.equal(await page.locator('[data-brief-scope]').count(),0)
}

/** 结果返回后按 DOM 实际顺序提取项目名。只取用户能看见的固定样本名，不记录动态范围编号。 */
export async function order(page){
  return page.locator('[data-brief-scope] h3').allTextContents()
}

/** 单次点击后等候本次卡片数。若权限失效或响应迟到，不能用上一版卡片糊过这一断言。 */
export async function generate(page,expected,refresh=false){
  await button(page,refresh?'刷新简报':'生成简报').click()
  await page.waitForFunction(count=>document.querySelectorAll('[data-brief-scope]').length===count,expected.length)
  assert.deepEqual(await order(page),expected)
  const text=await page.getByLabel('简报结果').innerText()
  assert.doesNotMatch(text,/样本标记-|核对结果|自动检查虚构商品|核对一号|[0-9a-f]{8}-[0-9a-f]{4}-/i)
  assert.equal(await page.locator('.briefRow').getByRole('button',{name:/^(批准|调度|派发|验收|重试)$/}).count(),0)
  return text
}

/** 主会话只引导用户到工作总览。待办无需授权筛选即可查看，进入简报没有预选或后台读数。 */
export async function enterBrief({page}){
  const guide=page.locator('.briefGuide')
  assert.match(await guide.innerText(),/项目简报尚未授权/)
  await button(page,'去总览选择项目和字段').click()
  await page.locator('.inboxResults[aria-busy=false] [data-inbox-key]').first().waitFor()
  assert.equal(await page.locator('[data-inbox-key]').count(),8)
  await button(page,'项目简报').click()
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  assert.equal(await page.locator('.briefSelection input:checked').count(),0)
  assert.ok(await button(page,'生成简报').isDisabled())
}

/** 只看期限、只看等待方与影响、再看全部。每一步验证未选字段不可见，建议不能替用户确认。 */
export async function compare(ui){
  const {page,shot,width}=ui
  await shot('按次选择')
  await choose(page,samples,['最近截止时间'])
  const first=[samples[2],samples[1],samples[0],...samples.slice(3)]
  const due=await generate(page,first)
  assert.doesNotMatch(due,/项待决定|待授权|已等 |阻塞上线|等我|Bot 建议/)
  await shot('仅比较期限')
  await choose(page,samples,['等待方','影响级别'])
  const impact=await generate(page,recommended)
  assert.doesNotMatch(impact,/项待决定|待授权|已等 |截止时间/)
  assert.match(impact,/Bot 建议，未确认/)
  // 仅选两项依据时详情栏也不能使用时长或期限。窄屏检查打开、关闭和返回焦点。
  await button(page,'切换详情').click()
  if(width<=1120){
    const panel=page.getByRole('dialog',{name:'查询边界'})
    await panel.waitFor()
    assert.equal(await panel.locator('ol li').count(),2)
    await shot('窄屏查询边界')
    await button(panel,'关闭详情').click()
    assert.ok(await button(page,'切换详情').evaluate(el=>el===document.activeElement))
  }else{
    assert.ok(!await page.locator('.briefPage>.right').isVisible())
    await button(page,'切换详情').click()
    assert.equal(await page.locator('.briefPage>.right ol li').count(),2)
  }
  await choose(page,samples,chosen)
  const full=await generate(page,recommended)
  assert.match(full,/5 项待决定（待授权 5）/)
  const observations=[]
  for(const [index,name] of samples.entries()){
    const line=row(page,name),body=await line.innerText()
    const status=['1 项待决定（待授权 1）','1 项待决定（待验收 1）','0 项待决定','5 项待决定','0 项待决定','未知'][index]
    assert.ok(body.includes(status),name)
    const basis=await line.locator('p').allTextContents()
    // 只存结构化来源与展示依据。统计时间只取卡面，不能把测量时钟当作服务实际执行时刻。
    observations.push({项目:name,状态:await line.locator('.pill').innerText(),
      时间:await line.locator('small').first().innerText(),依据:basis})
  }
  assert.match(await row(page,samples[0]).innerText(),/等我.*阻塞上线.*已等 2 分钟/)
  assert.match(await row(page,samples[1]).innerText(),/已等 3 小时/)
  assert.match(await row(page,samples[2]).innerText(),/等外部.*已等 2 天/)
  assert.match(await row(page,samples[4]).innerText(),/AI 执行中.*Bot 建议，未确认.*未在等待/)
  assert.doesNotMatch(await row(page,samples[5]).innerText(),/0 项|查看原请求|调整影响|进入项目/)
  await shot('全选建议顺序')
  await row(page,samples[5]).scrollIntoViewIfNeeded()
  await shot('外部与空缺')
  return {仅期限:first,等待方与影响:recommended,全部依据:observations}
}

/** 移动和恢复只影响当前查看。确认原建议之前与取消后均核对原数据库，不能只看按钮文案。 */
export async function priorities(ui,before){
  const {page,shot}=ui
  await button(page,'内部周报上移').click()
  const up=await order(page)
  assert.deepEqual(up,[samples[1],samples[0],...recommended.slice(2)])
  await shot('普通事项手动上移')
  await button(page,'内部周报下移').click()
  assert.deepEqual(await order(page),recommended)
  await button(page,'月度核对上移').click()
  await button(page,'恢复建议顺序').click()
  assert.deepEqual(await order(page),recommended)
  assert.deepEqual(await evidence(ui),before)
  // 先取消一次，再明确接受商城系统原任务的建议。选择本身不写任务。
  const line=row(page,'商城系统'),dialog=page.getByRole('dialog',{name:'调整任务影响'})
  await button(line,'调整影响').click()
  await dialog.getByLabel('任务影响级别').selectOption('normal')
  await button(dialog,'取消').click()
  assert.deepEqual(await evidence(ui),before)
  await button(line,'调整影响').click()
  await dialog.getByLabel('任务影响级别').selectOption('important')
  await shot('单独确认任务影响')
  await button(dialog,'确认影响').click()
  await line.getByText(/重要（用户已确认）/).waitFor()
  assert.deepEqual(await order(page),recommended)
  assert.deepEqual(await evidence(ui),{...before,影响记录:before.影响记录+1})
  return {上移后:up,下移后:recommended,恢复后:recommended,未确认建议:'仅展示',取消新增:0,确认新增:1,任务及队列未变:true}
}

/** 同窗定位甲的同名原步骤，返回时保持有效查看的行序和焦点。改期使旧查看过期，必须重新核对。 */
export async function original(ui){
  const {page,app,shot}=ui
  const care=row(page,samples[0])
  await button(page,'内部周报上移').click()
  const before=await order(page)
  await button(care,'查看原请求').click()
  const step=page.locator('main .taskSteps [data-work-id]').filter({hasText:'等待测试许可'})
  await step.waitFor()
  assert.ok(await step.evaluate(el=>el===document.activeElement))
  assert.equal(app.windows().length,1)
  assert.equal(await page.locator('main [data-task-id]').count(),1)
  assert.doesNotMatch(await page.locator('main').innerText(),/样本标记-(weekly|audit|store|legal|empty|other)/)
  await shot('同窗原申请')
  await button(page,'返回简报').click()
  await care.waitFor()
  assert.deepEqual(await order(page),before)
  assert.ok(await care.evaluate(el=>el===document.activeElement))
  await shot('回到手调原行')
  // 只进入项目不替用户定位具体的请求，回到同一简报后再测试原卡改期。
  await button(row(page,samples[1]),'进入项目').click()
  await page.locator('main .top').getByText('内部周报',{exact:true}).waitFor()
  await page.locator('main .taskSteps').getByText('已记录原步骤交接，待验收。',{exact:true}).waitFor()
  await button(page,'返回简报').click()
  // 两个同名任务由不同原项目的步骤定位。显式外部依赖不能在回跳后被标成自己的验收决定。
  await button(row(page,samples[2]),'查看原请求').click()
  await page.locator('main .top').getByText('外部合作',{exact:true}).waitFor()
  const external=page.locator('main .taskSteps [data-work-id]').filter({hasText:'等待合作方确认'})
  await external.getByText('已记录外部依赖，等待外部确认。',{exact:true}).waitFor()
  assert.ok(await external.evaluate(el=>el===document.activeElement))
  await shot('同名任务原外部依赖')
  await button(page,'返回简报').click()
  await button(care,'查看原请求').click()
  const deadlines=await checkDeadline(ui)
  await button(page,'返回简报').click()
  await page.getByRole('alert').filter({hasText:'简报已过期'}).waitFor()
  assert.deepEqual(await order(page),[])
  await shot('原事实变更已过期')
  await generate(page,recommended,true)
  assert.match(await care.innerText(),/截止时间 未设置/)
  return {同窗定位:'养老服务平台 · 等待测试许可',焦点恢复:true,改期:deadlines,旧快照:'过期撤下，显式刷新后未设置'}
}

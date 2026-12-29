import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {openTaskDraft,seedQueue} from './queue-setup.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'
import {controls} from './w20-lead-window.mjs'
import {rememberSign,confirmReplay} from './w20-plan-replay.mjs'
import {replayProof} from './w20-plan-replay-proof.mjs'

const body='仅模拟短信，验证码 5 分钟有效'
const events=['已确认','已记录，等待接收','已核实停止','已接收','已纳入计划']

/** 沿原双项目建项入口再建独立报表项目。个人清单没有项目任职，不可算作组合三要求的第三项工作。 */
async function prepare({page,click,field,inspect}){
  const pair=await seedQueue(page,{projectsOnly:true})
  const scope='C 报表',title='C 报表分析慢查询'
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(scope)
  await field('专属 Bot 名称').fill('小徐')
  await click('创建并进入')
  await button(page,'更换负责人').waitFor()
  await click('主会话')
  await button(page,'拆分任务').waitFor()
  // 三个项目均从主会话创建独立任务。核对最后一项真实交付人与输入，不能将其绑定到 A、B 的执行会话。
  await openTaskDraft(page,{scope,title})
  assert.equal(await field('步骤1输入').inputValue(),title)
  for(const label of ['交付负责人','步骤1执行者'])
    assert.equal(await field(label).locator('option:checked').innerText(),'小徐')
  await field('验收条件').fill('列出虚构报表耗时最高的两项')
  await click('核对分工')
  await click('确认分工')
  await page.getByRole('dialog',{name:'任务分工',exact:true}).waitFor({state:'hidden'})
  // 只用主窗正式卡片编号回找队列，外部报告不包含编号。
  const third=page.locator('[data-task-id]').filter({hasText:title})
  await third.waitFor()
  const ids=[...pair.map(item=>item.taskId),await third.getAttribute('data-task-id')]
  assert.ok(ids.every(Boolean)&&new Set(ids).size===3)
  assert.deepEqual(inspect().plans.map(plan=>plan.项目),['A 商城','B 订单','C 报表'])
  return ids
}

/** 对照主进程按原申请生成的四段事实。缺接收、未纳入和无验证分别核对，不能把模型停止、本人确认或旧结果当成验证。 */
async function progressAt({page,target},count){
  const result=await page.evaluate(async id=>{
    const request={op:'plan',requestId:crypto.randomUUID(),command:{kind:'list'}}
    const {tasks}=(await window.organization(request)).plan.list
    const rows=tasks.filter(item=>item.taskId===id)
    return {entries:tasks.length,matched:rows.length,version:rows[0]?.version,progress:rows[0]?.progress??null,
      other:tasks.some(item=>item.taskId!==id&&item.progress)}
  },target)
  // 签收必须在明确停止之后。当前独立模拟队列无成果验证入口，故所有阶段都禁止出现 verified。
  const progress=count<2?null:{entry:'project',version:1,started:true,stopped:count>=3,rejected:false}
  if(count>=4)progress.received='sample'
  if(count>=5)progress.included=2
  assert.deepEqual(result,{entries:3,matched:1,version:count>=5?2:1,progress,other:false})
}

/** 用本轮原申请逐项核实进度。count 是 A 应有事件数，另外两项在整个变更期间都必须原样执行。 */
async function stage(work,count){
  const {inspect,other}=work
  const {plans,counts}=inspect()
  assert.equal(plans.length,3)
  assert.deepEqual(plans.slice(1),other)
  if(count===2)assert.equal(plans[0].步骤[0].state,'unknown')
  assert.deepEqual(plans[0].回执,events.slice(0,count))
  assert.equal(plans[0].版本.length,count===5?2:1)
  // lead_tasks 按确认版逐行登记。三条首版纳入 A v2 后共四行，不能把新版误当第四个任务。
  assert.equal(counts.任务,count===5?4:3)
  assert.ok(counts.调用===3&&counts.队列尝试===3&&counts.分工模拟===3)
  assert.ok(counts.个人回合===0&&counts.旧任务执行===0&&counts.操作===0)
  await progressAt(work,count)
}

/** 本轮分别给三项各追加一次调用。仅在三个原步骤同时执行后取基线，排除仍排队或等待额度造成的假阳性。 */
async function start({page,panel,groups,inspect}){
  await button(page,'执行队列').click()
  await panel.getByText('仅模拟执行与回执，不调用外部引擎。',{exact:true}).waitFor()
  await panel.getByLabel('并发名额',{exact:true}).fill('3')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 3',{exact:true}).waitFor()
  // 本地模拟的用户决定也需逐项核查，禁止切换为执行者真实任务入口。
  for(const group of groups){
    await group.getByLabel('追加调用数',{exact:true}).fill('1')
    await button(group,'追加额度').click()
    await group.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  }
  assert.equal(inspect().counts.调用,0)
  await button(panel,'调度就绪项').click()
  for(const group of groups)
    await group.locator('[data-queue-item] .pill').filter({hasText:/^执行中$/}).waitFor()
  // 保存两个对照项目的原方案状态，后续同时在按原任务号定位的队列中检查它们没有停下。
  const {plans}=inspect()
  assert.deepEqual(plans.map(item=>item.步骤.map(row=>row.state)),[['running'],['running'],['running']])
  await button(panel,'关闭执行队列').click()
  return plans.slice(1)
}

/** 在主会话核实无默认目标，再从 A 的项目会话原卡登记补充。离开编辑器不能替用户确认新版。 */
async function record(work){
  const {page,field,click,editor,target,card,progress,shot}=work
  await click('追加要求')
  assert.equal(await field('选择原任务').inputValue(),'')
  await field('选择原任务').selectOption(target)
  await click('关闭追加要求')
  await stage(work,1)
  await click('A 商城')
  await page.getByRole('region',{name:'项目负责人对话'}).waitFor()
  await button(card,'回复任务').click()
  assert.equal(await field('追加草稿').inputValue(),'')
  await field('追加草稿').fill(body)
  await click('选择影响步骤')
  await field('影响步骤1').check()
  await click('记录补充')
  await editor.getByText('补充已在本机登记，暂无执行者接收回执。',{exact:true}).waitFor()
  await click('关闭任务分工')
  await editor.waitFor({state:'detached'})
  // 只有 A 原 v1 的记录，回到主会话也不能显示执行者签收、停止或已有 v2。
  await progress.filter({hasText:/项目会话.*原 v1.*已记录.*原执行待核实.*等待接收/}).waitFor()
  await click('主会话')
  await button(page,'拆分任务').waitFor()
  await progress.filter({hasText:/项目会话.*原 v1.*已记录.*原执行待核实.*等待接收/}).waitFor()
  assert.doesNotMatch(await progress.innerText(),/已接收|已纳入|已验证/)
  assert.equal(await page.locator('[data-plan-draft]').count(),1)
  await stage(work,2)
  await progress.scrollIntoViewIfNeeded()
  await shot('主会话登记待核实')
}

/** 原队列中先证实安全停止，再单独签收。全程仅点击该条目的模拟按钮，核对每次操作后事件数量和旧工作冻结。 */
async function receive(work){
  const {click,panel,step,shot,progress,groups}=work
  await click('执行队列')
  await button(step,'模拟已停止').waitFor()
  assert.equal(await button(step,'模拟已接收').count(),0)
  await button(step,'模拟已停止').click()
  await button(step,'模拟已接收').waitFor()
  await stage(work,3)
  await panel.getByText('并发名额　2 / 3',{exact:true}).waitFor()
  for(const group of groups.slice(1))
    await group.locator('[data-queue-item] .pill').filter({hasText:/^执行中$/}).waitFor()
  await shot('停止后仍需签收')
  // 计量已结束不等于执行者收到补充；第二次显式回执后仍不能提前纳入计划。
  if(work.replay)work.sign=await rememberSign(work)
  await button(step,'模拟已接收').click()
  // 变动通知会触发只读刷新并清空瞬时提示，慢机器等待提示会超时。改核原行已不能二次签收、本机事件恰有一条。
  await button(step,'模拟已接收').waitFor({state:'detached'})
  await step.locator('.pill').filter({hasText:/^已停止$/}).waitFor()
  await stage(work,4)
  await button(panel,'关闭执行队列').click()
  await progress.filter({hasText:/已记录.*已核实停止.*已接收（模拟）/}).waitFor()
  assert.doesNotMatch(await progress.innerText(),/已纳入|已验证/)
  await progress.scrollIntoViewIfNeeded()
  await shot('签收未纳入')
}

/** 回到同一份已签收的补充，只有本人明确核对并确认后才能纳入第二版。核对三入口同一条进度，无验证也无自动重试。 */
async function include(work){
  const {page,click,editor,progress,field,shot,size,card}=work
  await size(1280)
  await button(page.locator('[data-plan-draft]'),'打开草案').click()
  await editor.getByText(/^补充已在本机登记。模拟执行者已确认收到补充/).waitFor()
  assert.doesNotMatch(await editor.innerText(),/暂无执行者接收回执/)
  assert.ok((await field('步骤1输入').inputValue()).includes(body))
  await shot('重开原稿已签收')
  // 原组合三保留完整按钮流程。只有独立反例组用同窗正式协议取核对号和原决定，不能靠双击按钮推断业务去重。
  if(work.replay){
    await stage(work,4)
    work.checked=await confirmReplay(work,body)
  }else{
    await click('核对分工')
    await button(editor,'确认变更').waitFor()
    await stage(work,4)
    await click('确认变更')
  }
  await editor.waitFor({state:'detached'})
  // 必须从第一版的原变更回查，不能把执行者模拟签收、本人确认和成果验证合为一条终态。
  await progress.filter({hasText:/项目会话.*原 v1.*已记录.*已核实停止.*已接收（模拟）.*已纳入计划 v2.*尚未验证/}).waitFor()
  const text=await progress.innerText()
  assert.doesNotMatch(text,/已验证/)
  await stage(work,5)
  await progress.scrollIntoViewIfNeeded()
  await shot('主会话已纳入未验证')
  await button(card,'查看任务').click()
  await page.locator('main .taskSteps').waitFor()
  await progress.waitFor()
  assert.equal(await progress.innerText(),text)
  await shot('详情同一进度')
  await size(1024)
  await click('A 商城')
  await page.getByRole('region',{name:'项目负责人对话'}).waitFor()
  await progress.waitFor()
  assert.equal(await progress.innerText(),text)
  await progress.scrollIntoViewIfNeeded()
  await shot('项目同一进度')
}

/** 在确认 A 的新版后逐项模拟完成 B、C。先比对仍是原尝试，结束后再查回执，不能使 A 获得额外调用或成果证明。 */
async function completeControls(work){
  const {page,click,panel,groups,inspect,shot}=work
  await click('主会话')
  await button(page,'拆分任务').waitFor()
  await stage(work,5)
  const [original]=inspect().plans
  await click('执行队列')
  await panel.getByText('并发名额　2 / 3',{exact:true}).waitFor()
  for(const [i,group] of groups.slice(1).entries()){
    const row=group.locator('[data-queue-item]')
    await row.locator('.pill').filter({hasText:/^执行中$/}).waitFor()
    assert.match(await row.innerText(),/尝试 1 次/)
    await button(row,'模拟完成').click()
    // 只有本次明确选择的对照任务结束。另一项继续原尝试，A 新版不继承补充前的执行额度。
    await row.locator('.pill').filter({hasText:/^已完成$/}).waitFor()
    await panel.getByText('并发名额　'+(1-i)+' / 3',{exact:true}).waitFor()
    const {plans,counts}=inspect()
    assert.deepEqual(plans[0],original)
    assert.deepEqual(plans.slice(1).map(item=>item.步骤[0].state),['done',i?'done':'running'])
    assert.ok(counts.调用===3&&counts.队列尝试===3&&counts.分工模拟===3)
    await progressAt(work,5)
  }
  await shot('对照两项独立完成')
  await button(panel,'关闭执行队列').click()
}

/** 使用独立全新模拟库。仅 replay 组在同一变更上追加重送反例。原接收组不留票据，计量、画面与断言保持独立。 */
async function exercise({launch,output},replay){
  const token=()=>randomBytes(24).toString('hex')
  const ui=await launch({mode:'qsim',channel:token()+'.'+token()}),watch=watchMainWindow(ui)
  try{
    ui.page.setDefaultTimeout(12000)
    const control=await controls({ui,output},'qsim')
    const {page,inspect,files}=control
    const click=name=>button(page,name).click()
    const ids=await prepare({...control,click}),[target]=ids
    const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
    const groups=ids.map(id=>panel.locator('[data-queue-task="'+id+'"]'))
    // 卡片、队列、草案均按原任务定位，外部只保留阶段名及是否缺少验证证据。
    const card=page.locator('[data-task-id="'+target+'"]')
    const work={...control,click,panel,target,card,groups,ids,replay,
      step:groups[0].locator('[data-queue-item]'),progress:card.locator('.planProgress'),
      editor:page.getByRole('dialog',{name:'任务分工',exact:true})}
    work.other=await start(work)
    await record(work)
    await receive(work)
    await include(work)
    await completeControls(work)
    assert.deepEqual(ui.errors,[])
    // 未逐项确认原任务、原回执及其拒绝码时不能生成新模式报告；与旧模拟组分别核实。
    if(replay){
      const data={操作:'脚本代点与原协议重交',来源:'本机模拟队列',外发:0,结果:{场景:'T05',...work.checked,
        尝试:3,对照模拟完成:2,对照任务未变:true,验证:'未验证',额外窗口:watch.check(),截图:files}}
      replayProof('w20-replay',data)
      return data
    }
    return {场景:'组合三',操作:'脚本代点',来源:'本机模拟队列',外发:0,新增窗口:watch.check(),尝试:3,
      名额:3,对照:['B 订单','C 报表'],对照模拟完成:2,追加入口:'项目会话',
      原版:1,登记:true,停止:'模拟已停止',接收:'模拟已接收',纳入:2,验证:'未验证',对照任务未变:true,
      同一进度:['主会话','任务详情','项目会话'],截图:files}
  }finally{
    watch.end()
    await finishFiles(ui)
    confirmTrialExit(ui.child)
  }
}

/** 原有组合三只使用可见按钮，保持原回执和原外层封装。 */
export function runReceipt(options){
  return exercise(options,false)
}

/** 新增同一变更反例仅用于 W20 的 qsim。启动前排除借用实传控制器，结果已经包含操作与来源。 */
export function runReplay({launch,output,control}){
  assert.ok(control===undefined&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(['stage','installed'].includes(process.env.BANDI_WIN_ACCEPTANCE))
  return exercise({launch,output},true)
}

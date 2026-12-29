import assert from 'node:assert/strict'
import {approveText} from './workspace-load-check.mjs'
import {backToChat,setupProjects,splitBatch,confirmItem,openRuns,reviewText,addRequirement} from './workspace-flow-check.mjs'
import {askOne,answered,chatAudit} from './workspace-chat-check.mjs'
import {button,resize,runAudit} from './workspace-check-common.mjs'

/** 只用于独立开发构建检验协作状态机，协议端有受控延迟、打断和断线。没有实装或真实发送选项。 */
function fixtures(){
  return [
    {name:'青桐商城',goal:'青桐商城整理登录流程',input:'排队样本甲，列举登录的两个步骤'},
    {name:'橙花账本',goal:'橙花账本整理订单翻页说明',input:'排队样本乙，列举翻页的两个边界'},
    {name:'个人空间',goal:'个人清单整理两件出行用品',input:'排队样本丙，列举两件用品'}
  ].map(item=>({...item,engine:'Codex',acceptance:'只写两条，不执行任何工具'}))
}
const group=(queue,item)=>queue.locator('[data-queue-task="'+item.id+'"]')
const status=(queue,item,label)=>group(queue,item).locator('.queueItem[data-state="'+label+'"]')
const top=page=>page.locator('main.agentDesk')
const taskLinks=page=>page.locator('.taskList .jobLink').filter({visible:true})

/** 仅比较本机独立新库预留、投递、结束顺序。普通问题有且仅有一笔无任务占用，不能计作第四张工作卡。 */
async function crossCheck(ui,slots){
  const {app,profile}=ui
  const timeline=await app.evaluate(({app},folder)=>{
    if(app.getPath('userData')!==folder||app.getPath('sessionData')!==folder)return
    const path=process.getBuiltinModule('node:path')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(path.join(folder,'bandi-workspace.sqlite'),{readOnly:true})
    try{
      const plans=db.prepare('SELECT count(DISTINCT taskId) n FROM plan_versions').get().n
      const tasks=db.prepare('SELECT taskId IS NULL AS ordinary,state,reservedAt FROM queue_calls ORDER BY rowid').all()
      const spans=db.prepare('SELECT started_at a,ended_at b FROM native_run_log ORDER BY rowid').all()
      // 时间只用于计算任务并发和等待，证据不含任务号、姓名、控制命令或客户端路径。
      const delta=(a,b)=>Date.parse(b)-Date.parse(a)
      const concurrency=Math.max(...spans.map(({a})=>spans.filter(row=>row.a<=a&&row.b>a).length))
      return {任务数:plans,预留:tasks.length,普通问答:tasks.filter(r=>r.ordinary).length,
        全部结算:tasks.every(r=>r.state==='ended'),任务并发峰值:concurrency,
        问题晚于空闲时点:tasks.at(-1)?.ordinary===1&&spans.filter(row=>row.b<=tasks.at(-1).reservedAt).length>=(4-db.prepare('SELECT capacity FROM queue_capacity').get().capacity),
        首项至末题预留毫秒:delta(tasks[0].reservedAt,tasks.at(-1).reservedAt)}
    }finally{db.close()}
  },profile)
  assert.ok(timeline&&timeline.任务数===3&&timeline.预留===4&&timeline.普通问答===1&&timeline.全部结算)
  assert.equal(timeline.任务并发峰值,slots)
  assert.ok(timeline.问题晚于空闲时点)
  ui.report.顺序=timeline
}

/** 建单、确认和排队分开。先核对每一张草案本身，再给各自一次额度，普通问题从总管输入框受理。 */
async function register(ui,items,slots){
  const {page,report}=ui
  await setupProjects(ui,items.filter(it=>it.name!=='个人空间').map(item=>item.name),!!items[0].rule)
  assert.ok(!report.原件&&report.方式.startsWith('临时开发构建'))
  assert.deepEqual(report.客户端,{Codex:'1.0.0',Antigravity:'1.0.0'})
  for(const item of items){
    await splitBatch(ui,[item])
    await confirmItem(ui,item,items)
  }
  const queue=await openRuns(page)
  for(const item of items){
    const text=await reviewText(queue,item,items)
    assert.ok(!items.some(entry=>entry!==item&&text.includes(entry.input)))
    await approveText(ui,queue,item,slots)
  }
  return queue
}

/** 两名额组额外把后续要求排到同一步骤，再打断 A，核对 B 和个人清单不会被整组停止。 */
async function stopFirst(ui,items){
  const {page,report,stage}=ui
  stage('同会话排在后方仅打断第一项')
  const queue=await openRuns(page)
  const first=group(queue,items[0])
  await button(first,'下一条').click()
  await queue.getByLabel('下一条内容').fill('补核同一步骤，不领取')
  await button(queue,'加入队列').click()
  await first.locator('.queueItem').nth(1).waitFor()
  const next=first.locator('.queueItem').nth(1)
  const behind=await next.getAttribute('data-state')
  assert.ok(/前序|上条|前项|会话/.test(behind))
  await button(first,'打断').click()
  await button(queue,'确认打断').click()
  await status(queue,items[0],'已停止').waitFor()
  await status(queue,items[0],'已暂停').waitFor()
  await status(queue,items[1],'执行中').waitFor()
  await status(queue,items[2],'执行中').waitFor()
  report.停止={等待前序:behind,第一项停止:true,后续已暂停:true,其他两路继续:true}
  await ui.shot(1280,'停止保留其他回合')
  await button(queue,'关闭执行队列').click()
}

/** 首三句分别确认工作，第四句只受理问答。限定一个和两个执行名额，检查普通问题不能越过已占用的最后一席。 */
export async function checkSeries(ui,slots){
  const {page,report,stage}=ui
  const items=fixtures()
  const queue=await register(ui,items,slots)
  stage('等待名额与运行状态分开')
  for(const item of items.slice(0,slots))await status(queue,item,'执行中').waitFor()
  for(const item of items.slice(slots))await status(queue,item,'等待名额').waitFor()
  await ui.shot(1280,slots+'名额排队')
  await button(queue,'关闭执行队列').click()
  await resize(ui,1440)
  const job=await askOne(ui)
  await job.getByText('等待名额',{exact:true}).waitFor()
  assert.equal(await taskLinks(page).count(),3)
  if(slots===2)await stopFirst(ui,items)
  await answered(ui,job)
  stage('追补先定位不猜最近项目')
  const editor=top(page).getByLabel('草稿',{exact:true})
  await editor.fill('给刚才那个补测试')
  await button(top(page),'核对去向').click()
  const addition=page.getByRole('dialog',{name:'追加要求'})
  assert.equal(await addition.getByLabel('选择原任务').inputValue(),'')
  await button(addition,'关闭追加要求').click()
  await editor.fill('')
  const final=await openRuns(page)
  for(const [index,item] of items.entries())
    await status(final,item,slots===2&&!index?'已停止':'已完成').waitFor({timeout:35000})
  await button(final,'关闭执行队列').click()
  report.回执=await runAudit(ui)
  report.计量=await chatAudit(ui)
  await crossCheck(ui,slots)
  report.组合={名额:slots,前三句各一项:true,第四句普通问题:true,总管曾等名额:true,指代需确认:true}
}

/** 丢失服务端终态后只允许核对原回执，不追加次数、主动重发或允许相同名额再次使用。 */
export async function checkLoss(ui,prior){
  const {page,report,stage}=ui
  const item=prior??{...fixtures()[0],input:'排队样本失联，投递后关闭管道'}
  if(prior)await backToChat(page)
  const queue=prior?await openRuns(page):await register(ui,[item],1)
  stage(prior?'冷启只核对原占用':'投递后断线核对本机回执')
  const row=status(queue,item,'待核实')
  await row.waitFor()
  assert.equal(await button(row,'重试').count(),0)
  await button(row,'核对本机回执').click()
  await button(queue,'确认核对本机回执').click()
  await queue.getByText(/仍保留占用/).first().waitFor()
  await row.waitFor()
  if(!prior)await ui.shot(1024,'缺终态保留原名额')
  const audit=await runAudit(ui)
  assert.ok(audit.尝试数===1&&audit.在途===1&&audit.回合[0].投递&&!audit.回合[0].结束)
  if(prior){
    assert.deepEqual(audit,report.回执)
    report.冷启确认未重发=true
  }else report.回执=audit
  await button(queue,'关闭执行队列').click()
  return item
}

/** 冷启后原号、问答、预留与账目必须全部一致。没有新任务，停止和失败均继续显示在原卡。 */
export async function restoredSeries(ui){
  const {page,report}=ui
  await backToChat(page)
  await resize(ui,1440)
  await taskLinks(page).nth(2).waitFor()
  assert.equal(await taskLinks(page).count(),3)
  assert.deepEqual(await chatAudit(ui),report.计量)
  assert.deepEqual(await runAudit(ui),report.回执)
  report.组合.重启无重复=true
}

/** 本次追加在原回合已实际受理后发起。旧版必须停妥，其他两组继续，只有新回合的逐项签收才算已接收。 */
async function reviseInFlight(ui){
  const {page,stage}=ui
  const items=fixtures()
  Object.assign(items[2],{name:'月桥报表',goal:'月桥报表整理展台内容'})
  const first=Object.assign(items[0],{rule:'apply',calls:2})
  const queue=await register(ui,items,3)
  for(const item of items)await status(queue,item,'执行中').waitFor()
  assert.equal((await runAudit(ui)).回合.filter(row=>row.受理&&!row.结束).length,3)
  await button(queue,'关闭执行队列').click()
  await resize(ui,1440)
  await addRequirement(ui,first)
  stage('原任务的补充单独核准及签收')
  const again=await openRuns(page)
  const value=await reviewText(again,first,items)
  assert.ok(/已接收补充-[0-9a-f]{16}/.test(value)&&!value.includes('10 分钟'))
  first.revised=true
  await approveText(ui,again,first,3)
  for(const item of items)await status(again,item,'已完成').waitFor({timeout:24000})
  await button(again,'关闭执行队列').click()
  return first
}

/** 本人验收与收件码有明确先后，本地测试只代点虚构的只读交付。冷启后检查状态来源、版本和投递数。 */
export async function checkChange(ui,prior){
  const {page,report,stage}=ui
  if(prior)await backToChat(page)
  const first=prior??await reviseInFlight(ui)
  stage('核对停止签收和新版验收分别入账')
  const link=taskLinks(page).and(page.locator('[data-task-id="'+first.id+'"]'))
  await link.click()
  const card=page.locator('main [data-task-id="'+first.id+'"]')
  const progress=card.getByLabel('最新补充进度')
  await progress.getByText(/已接收/).or(progress.filter({hasText:'已接收'})).first().waitFor()
  if(!prior){
    const before=await progress.innerText()
    assert.ok(['已记录','已核实停止','已纳入计划 v2','已接收','尚未验证'].every(label=>before.includes(label)))
    await button(card,'查看交付').click()
    const panel=page.getByRole('dialog',{name:'交付与验收',exact:true})
    for(const action of ['整理本版成果','提交本版验收','验收此版本'])await button(panel,action).click()
    await panel.locator('.pill').filter({hasText:'已验收'}).waitFor()
    await button(panel,'关闭交付与验收').click()
    report.补充={原号三入口:true,旧回合停止:true,两路未受影响:true,签收后尚未验证:true}
  }
  await progress.filter({hasText:'本版已验收'}).waitFor()
  assert.ok((await progress.innerText()).includes('已纳入计划 v2'))
  const audit=await runAudit(ui)
  assert.ok(audit.尝试数===4&&audit.预留数===4&&audit.回合.filter(row=>row.终态==='done').length===3&&!audit.在途)
  if(prior){
    assert.deepEqual(report.回执,audit)
    report.补充.重启一致=true
  }else{
    await progress.scrollIntoViewIfNeeded()
    await ui.shot(1440,'新版已核实停止和接收')
    report.回执=audit
  }
  return first
}

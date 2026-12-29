import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {seedEmptyProjects,seedQueue,openTaskDraft} from './queue-setup.mjs'
import {checkDependencies} from './queue-dependencies.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

/** 先在原主会话按分工流程生成两个项目，再建一份有两项独立步骤的个人任务，专门争最后一次额度。 */
async function setup(page) {
  const tasks=await seedQueue(page,{projectsOnly:true})
  const title='个人空间列清单'
  await openTaskDraft(page,{title,scope:'个人空间'})
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  await field('验收条件').fill('分别列出两件虚构待办，不执行任何操作')
  await button(dialog,'添加步骤').click()
  await field('步骤2名称').fill('核对第二件待办')
  await field('步骤2输入').fill('仅核对虚构条目')
  // 不允许用同会话前序或步骤依赖掩盖额度不足。两项必须都能独立竞争。
  assert.equal(await field('步骤2依赖步骤1').isChecked(),false)
  await button(dialog,'核对分工').click()
  await button(dialog,'确认分工').click()
  await dialog.waitFor({state:'hidden'})
  const personal=page.locator('[data-task-id]').filter({hasText:title})
  await personal.waitFor()
  const ids=[...tasks.map(row=>row.taskId),await personal.getAttribute('data-task-id')]
  assert.ok(ids.every(Boolean)&&new Set(ids).size===3)
  return ids
}

/** 仅真实服务确认本机模拟状态才操作。重启时用原任务号重找，绝不按相似标题或卡片序号认领。 */
async function open(page,ids) {
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('仅模拟执行与回执，不调用外部引擎。',{exact:true}).waitFor()
  const [a,b,c]=ids.map(id=>panel.locator('[data-queue-task="'+id+'"]'))
  const rows=card=>card.locator('[data-queue-item]')
  const [a1,a2,b1,c1,c2]=[rows(a).first(),rows(a).nth(1),rows(b).first(),rows(c).first(),rows(c).nth(1)]
  await c2.waitFor()
  assert.equal(await panel.locator('[data-queue-task]').count(),3)
  return {page,panel,a,b,c,a1,a2,b1,c1,c2}
}

/** 仅对应回合胶囊可以证明状态切换，不能用任务总状态或历史事件替代。 */
async function state(row,label) {
  await row.locator('.pill').filter({hasText:new RegExp('^'+label+'$')}).waitFor()
}

/** 额度变动只验证当前任务卡。不得通过后续调度按键推断变动时已无隐式启动。 */
async function budget(card,amount,used,limit) {
  await card.getByLabel('追加调用数',{exact:true}).fill(String(amount))
  await button(card,'追加额度').click()
  await card.getByText('已用 '+used+' / '+limit+' 次　预留 0 次',{exact:true}).waitFor()
}

/** 观察同时占用、前序与名额。打断预览必须呈现受影响的次条，未核停时不可提前归还名额。 */
async function stop({panel,a,b,a1,a2,b1,c1}) {
  await panel.getByLabel('并发名额',{exact:true}).fill('2')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  await budget(a,3,0,3)
  await budget(b,1,0,1)
  // 第三项暂不给额度。前两项就绪时占满名额，后续专门在名额释放后再区分额度原因。
  await button(panel,'调度就绪项').click()
  await state(a1,'执行中')
  await state(b1,'执行中')
  await state(c1,'等待名额')
  await button(a1,'下一条').click()
  await panel.getByLabel('下一条内容').fill('继续核对空输入')
  await button(panel,'加入队列').click()
  await state(a2,'等待前序')
  assert.match(await a2.innerText(),/同会话第 2 位/)
  // 等待和打断只针对原会话。停止中与待核实都保留启动事实，不得抢占或重计一次。
  await button(a1,'打断').click()
  await panel.locator('.queueDetails').getByText(/第 2 条/).waitFor()
  const fixed=await panel.locator('.queueTarget p').first().innerText()
  await button(panel,'确认打断').click()
  await state(a1,'停止中')
  await state(a2,'已暂停')
  await state(b1,'执行中')
  await button(a1,'模拟待核实').click()
  await state(a1,'待核实')
  await panel.getByText('并发名额　2 / 2',{exact:true}).waitFor()
  // 只有收到明确核停，第三项才转为缺额度。原 B1 在全程只允许一次尝试。
  await button(a1,'模拟已停止').click()
  await state(a1,'已停止')
  await state(a2,'已暂停')
  await state(b1,'执行中')
  await state(c1,'等待额度')
  assert.match(await b1.innerText(),/尝试 1 次/)
  return fixed
}

/** 前序重试和后续恢复是独立决定。服务核对的执行人与引擎均应与原打断预览一致。 */
async function resume({panel,a1,a2,b1},fixed) {
  await button(a1,'重试').click()
  assert.equal(await panel.locator('.queueTarget p').first().innerText(),fixed)
  await button(panel,'确认重试').click()
  await state(a1,'执行中')
  assert.match(await a1.innerText(),/尝试 2 次/)
  await button(a1,'模拟完成').click()
  await state(a1,'已完成')
  await state(a2,'已暂停')
  // 只有手动恢复才能继续，B1 的独立尝试不得因本轮操作而替换。
  await button(a2,'恢复').click()
  assert.equal(await panel.locator('.queueTarget p').first().innerText(),fixed)
  await button(panel,'确认恢复').click()
  await state(a2,'执行中')
  await button(a2,'模拟完成').click()
  await state(a2,'已完成')
  assert.match(await b1.innerText(),/尝试 1 次/)
  await button(b1,'模拟完成').click()
  await state(b1,'已完成')
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
}

/** 同一窗口从预载并行提交两个新请求号。只断言业务入口的竞争，不把同一进程串行受理说成跨连接并行。 */
async function compete({page,c,panel,c1,c2}) {
  await budget(c,1,0,1)
  await state(c1,'等待调度')
  await state(c2,'等待调度')
  const replies=await page.evaluate(async()=>Promise.all([0,1].map(async()=>{
    const requestId=crypto.randomUUID()
    const result=await window.organization({op:'queue',requestId,command:{kind:'dispatch'}})
    if(result.requestId!==requestId||result.error||!result.queue?.view.simulated)throw Error('调度回执异常')
    return result.queue.view.occupied
  })))
  assert.deepEqual(replies,[1,1])
  // 两个都能竞争的步骤只能有一次启动。用队列重新读取真实结果，不依赖两个回执到达次序。
  await button(panel,'刷新队列').click()
  await state(c1,'执行中')
  await state(c2,'等待额度')
  await button(c1,'模拟待核实').click()
  await state(c1,'待核实')
  await panel.getByText('并发名额　1 / 2',{exact:true}).waitFor()
  return c1.getAttribute('data-queue-item')
}

/** 只读本窗本批交付库。核对模型、消息、审批均未执行，模拟启动逐项匹配真实尝试、占用和原任务。 */
async function ledger(ui,ids,id) {
  const stats=await ui.app.evaluate(({app},{profile,database,ids,id})=>{
    const {join}=process.getBuiltinModule('node:path')
    if(app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
      throw Error('队列演练库不符')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      // 每个任务独立计数。相同总数不能证明 B1 未被重试，也不能证明 C 的原占用未被替换。
      const scalar=sql=>db.prepare(sql).get().n
      const calls=db.prepare("SELECT COUNT(*) n FROM queue_calls WHERE taskId=?")
      const kept=db.prepare("SELECT a.id FROM queue_attempts a JOIN queue_items q ON q.attemptId=a.id "+
        "JOIN queue_calls c ON c.attemptId=a.id WHERE q.id=? AND q.state='unknown' AND a.state='unknown' AND c.state='started'").get(id)
      return {original:kept?.id,counts:ids.map(task=>calls.get(task).n),
        active:scalar("SELECT COUNT(*) n FROM queue_calls WHERE state IN ('held','started')"),
        starts:scalar("SELECT COUNT(*) n FROM queue_events WHERE label='模拟已启动'"),
        approvals:scalar('SELECT COUNT(*) n FROM auth_actions'),external:scalar('SELECT COUNT(*) n FROM attempts')}
    }finally{db.close()}
  },{profile:ui.profile,database:ui.database,ids,id})
  const {original,...rest}=stats
  assert.ok(original)
  assert.deepEqual(rest,{counts:[3,1,1],active:1,starts:5,approvals:0,external:0})
  return original
}

/** 仅当首窗已正常退出才重开，追加额度不能启动另一项，也不能解除旧尝试的待核实占用。 */
async function restart(first,{ids,id,attempt}) {
  const app=await first.reopen(),child=app.process()
  let monitor
  try{
    const page=await app.firstWindow(),errors=[]
    const ui={...first,app,page,errors,child}
    monitor=watchMainWindow(ui)
    page.on('pageerror',error=>errors.push(error.name))
    page.setDefaultTimeout(12000)
    await resize(ui,1280)
    const {c,c1,c2,panel}=await open(page,ids)
    await state(c1,'待核实')
    await state(c2,'等待额度')
    assert.equal(await c1.getAttribute('data-queue-item'),id)
    assert.equal(await ledger(ui,ids,id),attempt)
    // 这次只追加，不点击调度。抵御重开把上一轮调度意图沿用到新额度。
    await budget(c,1,1,2)
    await state(c2,'等待调度')
    await panel.getByText('并发名额　1 / 2',{exact:true}).waitFor()
    assert.equal(await ledger(ui,ids,id),attempt)
    monitor.check()
    assert.deepEqual(errors,[])
  }finally{
    monitor?.end()
    await finishFiles({app,profile:first.profile})
    confirmTrialExit(child)
  }
}

/** 只在 qsim 全新离线角色执行。模拟任务和受控项目管道完全分开，结果不计作真实外部调用。 */
export async function queue(launch) {
  const token=()=>randomBytes(24).toString('hex')
  const first=await launch({mode:'qsim',channel:token()+'.'+token()})
  const monitor=watchMainWindow(first)
  let snapshot
  try{
    first.page.setDefaultTimeout(12000)
    await resize(first,1280)
    const ids=await setup(first.page),ui=await open(first.page,ids)
    await resume(ui,await stop(ui))
    const id=await compete(ui)
    snapshot={ids,id,attempt:await ledger(first,ids,id)}
    monitor.check()
    assert.deepEqual(first.errors,[])
  }finally{monitor.end();await finishFiles(first)}
  confirmTrialExit(first.child)
  await restart(first,snapshot)
  return {名额:2,同时占用:2,区分前序与名额:true,仅打断首项:true,次条独立恢复:true,恢复核对原配置:true,
    首任务启动:3,另一项目启动:1,最后一次额度调度请求:2,争用启动:1,重开占用:1,追加后新增启动:0,新增授权:0}
}

/** 仅在新的 qsim 库复用原三步分工演练。开发失败只能冻结依赖它的复核，不应停止另一项独立整理。 */
export async function dependency(launch) {
  const token=()=>randomBytes(24).toString('hex')
  const first=await launch({mode:'qsim',channel:token()+'.'+token()})
  const monitor=watchMainWindow(first)
  try{
    first.page.setDefaultTimeout(12000)
    await resize(first,1280)
    await seedEmptyProjects(first.page)
    // 只采集本次模拟步骤状态。每一阶段均须显示明确的演练标签，不能把预载能力推断为实际联通。
    const marker=first.page.getByText('仅模拟执行与回执，不调用外部引擎。',{exact:true})
    const {stages,used}=await checkDependencies(first.page,async()=>{
      assert.ok(await marker.isVisible())
      monitor.check()
    })
    assert.deepEqual(stages.map(row=>row.name),['等待依赖','失败只停下游','成员共享额度','明确恢复复核'])
    // 检查同一任务确实包含三位逻辑步骤，并分别取出失败、无关项继续、恢复后的尝试。
    const states=stages.map(row=>row.steps.map(item=>item.status))
    assert.deepEqual(states,[['执行中','等待依赖','执行中'],['失败','已暂停','执行中'],
      ['已完成','等待额度','已完成'],['已完成','执行中','已完成']])
    assert.deepEqual(first.errors,[])
    monitor.check()
    return {开发失败后冻结复核:true,无关步骤继续:true,重试后独立恢复:true,共享额度:true,追加不自动启动:true,
      模拟启动:used,真实开发:0,真实复核:0}
  }finally{
    monitor.end()
    await finishFiles(first)
    confirmTrialExit(first.child)
  }
}

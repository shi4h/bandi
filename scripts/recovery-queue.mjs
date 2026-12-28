import assert from 'node:assert/strict'
import {fixture} from './org-fixture.mjs'
import {button,capture,itemFact,openQueue,windowOf} from './queue-reopen.mjs'
import {seedQueue} from './queue-setup.mjs'

/** 每次只操作当前档新包的主窗。沿用队列退出确认并检查编译开关，不能误用普通应用或审批包。 */
async function connect(app,trial){
  const page=await windowOf(app,trial)
  await page.waitForFunction(width=>innerWidth===width&&innerHeight===900,trial.width)
  assert.ok(await page.evaluate(()=>window.recoveryTrial&&window.queueTrial&&!window.orgSecondary&&
    !window.checkout&&!window.manualTerminal&&!window.actionApproval))
  // 只有首次启动创建并确认三份任务。重开必须直接取回原卡，不再次拆单或补录。
  if(!trial.tasks)trial.tasks=await seedQueue(page)
  return openQueue(page,trial)
}

/** 以实际卡片、原任务编号和事件交叉核对。额度均为一次，只有清单的已用次数能在显式调度后改变。 */
async function original(task,status,events){
  const {row,card,owner}=task
  const used=status==='等待名额'||status==='等待调度'?0:1
  const result=await itemFact(task,{status,used,limit:1},events)
  // 核对同一原步骤的版本和执行配置，不能以新建同名任务或替换成员后的计数冒充恢复。
  assert.match(await card.locator('small.flex span').innerText(),/ · v1$/)
  assert.ok((await card.locator('.queueOwner').innerText()).endsWith(owner))
  assert.ok(result.尝试.startsWith(owner+' · Codex · '))
  if(status==='待核实'){
    // 恢复的是旧记录，回执尚未核实，不能据此恢复执行、追发或把实际调用改记为未启动。
    assert.match(await row.locator('.queueReason').innerText(),/服务已重开/)
    for(const name of ['恢复','重试','下一条','模拟未启动'])assert.equal(await button(row,name).count(),0)
  }
  return {...result,版本:1,原执行与交付:owner}
}

/** 每次等待服务同时刷新名额和三张原卡，再记录独立启动数。focus 为截图主卡下标，省略则只记结构化事实。 */
async function observe(ui,label,states,focus){
  const {panel,tasks,trial}=ui
  const active=states.filter(state=>['执行中','停止中','待核实'].includes(state)).length
  await panel.getByText('并发名额　'+active+' / 2',{exact:true}).waitFor()
  for(const [i,task] of tasks.entries())await task.row.locator('.pill').getByText(states[i],{exact:true}).waitFor()
  // 防止重复派发后新卡挤到后面，仍误以为三个原回合没有变化。
  assert.equal(await panel.locator('[data-queue-item]').count(),3)
  assert.equal(await panel.getByRole('alert').count(),0)
  const events=await panel.locator('.queueDetails .source b').allTextContents()
  const facts=[]
  for(const [i,task] of tasks.entries())facts.push(await original(task,states[i],events))
  // 只留本轮虚构的署名、计数和状态，不保存任务号、尝试号、目录、窗口令牌或原始回执。
  assert.deepEqual(trial.errors,[])
  trial.stages.push({阶段:label,时间:new Date().toISOString(),占用:active,回合:facts})
  if(focus===undefined)return
  // 实装包还启用了文件入口，先由该包核对允许的画面和图名。W18 独立队列沿用原有整窗截图。
  if(trial.beforeCapture)await trial.beforeCapture(ui,label)
  trial.files.push(await capture(ui,label,{output:trial.output,prefix:'',focus}))
}

/** 在 ui 的三张原卡各追加一次额度后调度并暂停商城。将清单留在等待名额，供同库重开核对是否误发。 */
export async function begin(ui){
  const {panel,tasks}=ui
  await panel.getByLabel('并发名额',{exact:true}).fill('2')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  for(const {card} of tasks){
    // 返回本卡的追加回执后才继续修改下一项，不能将并发名额视为任务额度。
    await card.getByLabel('追加调用数',{exact:true}).fill('1')
    await button(card,'追加额度').click()
    await card.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  }
  await button(panel,'调度就绪项').click()
  await observe(ui,'首次并行',['执行中','执行中','等待名额'])
  // 整项暂停只向商城提出停止请求。保留订单运行与清单待发两个对照，直到原进程正常退出。
  await button(tasks[0].card,'暂停任务').click()
  await button(panel,'确认暂停任务').click()
  await observe(ui,'暂停未决',['停止中','执行中','等待名额'],1)
}

/** 在重开的 ui 逐一核实两份迟到回报，只更新原尝试。核对清单须等主动调度，结果记入本档阶段。 */
export async function recover(ui){
  const {panel,tasks}=ui
  const [mall,orders,personal]=tasks
  await observe(ui,'重开核对占用',['待核实','待核实','等待名额'],1)
  await button(mall.row,'模拟已停止').click()
  await observe(ui,'核停商城',['已停止','待核实','等待调度'])
  // 订单只补记原执行结果，不重新计费。刷新后清单仍未调用，商城不恢复成待发。
  await button(orders.row,'模拟完成').click()
  const settled=['已停止','已完成','等待调度']
  await observe(ui,'旧回执不调度',settled,2)
  await button(panel,'刷新队列').click()
  await panel.getByRole('status').waitFor({state:'hidden'})
  // 旧提示消失先于读取完成。等刷新按钮可用，避免只检查到上一次的内存快照。
  await button(panel,'刷新队列').click({trial:true})
  await observe(ui,'刷新保留原步骤',settled)
  await button(panel,'调度就绪项').click()
  await observe(ui,'主动调度清单',['已停止','已完成','执行中'],2)
  // 只终结这次显式启动，不能为了让名额归零再发一条停止或重试。
  await button(personal.row,'模拟完成').click()
  await observe(ui,'清单完成',['已停止','已完成','已完成'])
}

/** 两次正常退出且原卡逐阶段核对完成后，按 trial 返回脱敏事实。只统计本地模拟调用，不推算实际费用。 */
export function queueSummary(trial){
  return {宽度:trial.width,高度:900,执行端:'本机模拟',同库重开:true,保留原三项:true,并发名额:2,
    迟到回执新增启动:0,显式调度新增启动:1,阶段:trial.stages,截图:trial.files}
}

/** 每档只在夹具创建的新库中做一次同库重开。output 仅供写入截图，绝不作为数据、进程或资料来源。 */
export async function checkQueueRecovery(width,output){
  const sample=await fixture({queue:true,recovery:true})
  const trial={width,output,profile:sample.profile,folder:sample.folder,files:[],errors:[],stages:[]}
  let app=sample.app,child=app.process()
  try{
    await begin(await connect(app,trial))
    // windowOf 已在本包内确认原生退出。必须核实进程结束，不能用页面重载替代。
    await app.close()
    assert.equal(child.exitCode,0)
    app=await sample.reopen()
    child=app.process()
    await recover(await connect(app,trial))
    // 只记录本地模拟端的回执，不推算真实客户端调用、费用、命令副作用或外部恢复能力。
    await app.close()
    assert.equal(child.exitCode,0)
    assert.deepEqual(trial.errors,[])
    return queueSummary(trial)
  }finally{
    // 异常时只退出本次仍存活的试验进程，禁止扫描或终止其他应用。
    if(child.exitCode===null)await app.close()
  }
}

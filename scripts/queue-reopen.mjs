import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'

const evidence=resolve('docs/evidence/p2-queue')

/** 按任务或弹窗定位操作，避免把另一个项目同名的模拟回执当成本次核实。 */
export function button(root,name){
  return root.getByRole('button',{name,exact:true})
}

/** 两次启动均绑定本档新建的演练包，禁止目录选择。退出时只确认该进程的离开提示。 */
export async function windowOf(app,trial){
  const page=await app.firstWindow()
  page.setDefaultTimeout(8000)
  page.on('pageerror',error=>trial.errors.push(error.message))
  const {profile,folder,width}=trial
  // 仅允许对本次启动的窗口设置尺寸及选择器，禁止误用普通应用的配置路径。
  await app.evaluate(({app,BrowserWindow,dialog},{profile,folder,width})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('不是本次隔离窗口')
    // 只核对同一轮的主窗。不能用旧窗口刷新或另开副窗代替完整退出后重新启动。
    const windows=BrowserWindow.getAllWindows()
    if(windows.length!==1)throw Error('试验窗口数量异常')
    windows[0].setContentSize(width,900)
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    dialog.showMessageBoxSync=()=>1
  },{profile,folder,width})
  return page
}

/** 两次打开都以首轮确认的正式任务编号查找。每张卡只允许一个原回合，重开不得重新拆单。 */
export async function openQueue(page,trial){
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  const tasks=[]
  // 同名回合可能显示相同标题，先限定到首轮的任务，再等对应步骤渲染完成。
  for(const task of trial.tasks){
    const card=panel.locator('[data-queue-task="'+task.taskId+'"]')
    const row=card.locator('[data-queue-item]')
    await row.getByText(task.title,{exact:true}).waitFor()
    tasks.push({...task,card,row})
  }
  // 执行条目编号只用于窗口内比对，不将内部标识写入证据。
  const ids=await Promise.all(tasks.map(task=>task.row.getAttribute('data-queue-item')))
  assert.ok(ids.every(Boolean)&&new Set(ids).size===3)
  if(trial.ids)assert.deepEqual(ids,trial.ids)
  else trial.ids=ids
  return {page,panel,tasks,trial}
}

/** 只给两个项目各追加一次，个人清单始终没有额度，以便独立观察原有名额释放。 */
async function addCalls(ui,used){
  for(const {card} of ui.tasks.slice(0,2)){
    await card.getByLabel('追加调用数',{exact:true}).fill('1')
    await button(card,'追加额度').click()
    await card.getByText('已用 '+used+' / '+(used+1)+' 次　预留 0 次',{exact:true}).waitFor()
  }
}

/** 保留整个实窗及滚动条。默认对齐订单标题；恢复试验可另选本次关注卡片和证据目录，避免覆盖原档。 */
export async function capture(ui,label,{output=evidence,prefix='重开-',focus=1}={}){
  const {width}=ui.trial
  await ui.tasks[focus].card.locator('h3').evaluate(node=>node.scrollIntoView({block:'center'}))
  const errors=await ui.page.evaluate(width=>{
    if(innerWidth!==width||innerHeight!==900)return ['尺寸不符',innerWidth,innerHeight]
    const selectors='.feed,.side,dialog[open],dialog[open] .choices,.queueBoard,.queueCard,.queueItem,.queueToolbar'
    const nodes=[document.documentElement,...document.querySelectorAll(selectors)]
    return nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth])
  },width)
  // 只保留通过整窗尺寸和横向溢出检查的截图，避免缩放掩盖窄窗问题。
  assert.deepEqual(errors,[],label)
  const file=prefix+label+'-'+width+'.png'
  await ui.page.screenshot({scale:'css',path:join(output,file)})
  return file
}

/** 逐原回合比对尝试、已用、预留和本机事件。即使重发后占用恰好相同，也不能把重复启动当作恢复成功。 */
export async function itemFact(task,expected,events){
  const {row,card,scope,title}=task
  const state=await row.locator('.pill').textContent()
  const budget=await card.locator('.queueAllowance>span').textContent()
  const info=await row.locator('p').first().textContent()
  const labels=events.filter(text=>text.startsWith(scope+' · '+title+' · '))
  // 开始、结束分别按该任务的事件计数，不能把收到停止请求或未知结果算作已结束。
  const count=label=>labels.filter(text=>text.endsWith(' · '+label)).length
  const {status,used,limit}=expected
  assert.equal(state,status)
  assert.equal(budget,'已用 '+used+' / '+limit+' 次　预留 0 次')
  // 行上的尝试数与事件要相互印证，重开后不能重复预留或再扣一次。
  assert.ok(info.includes('尝试 '+used+' 次'))
  assert.equal(count('已预留'),used)
  assert.equal(count('模拟已启动'),used)
  // 已完成仅指本机模拟端的原回合，任务成果仍待用户核对。
  assert.equal(count('模拟完成'),Number(state==='已完成'))
  assert.equal(count('已核实停止'),Number(state==='已停止'))
  return {任务:title,状态:state,用量:budget,尝试:info,启动次数:count('模拟已启动'),
    核停次数:count('已核实停止'),完成次数:count('模拟完成')}
}

/** 每个阶段先等实际占用和原条目变更，再核对本地事件与额度。只有已核实的两种终态能减少占用。 */
async function observe(ui,label,expected,shot=false){
  const {panel,tasks,trial}=ui
  const {a,b,limit,active}=expected
  await panel.getByText('并发名额　'+active+' / 2',{exact:true}).waitFor()
  const states=[a,b,active===2?'等待名额':'等待额度']
  for(const [i,task] of tasks.entries())await task.row.locator('.pill').getByText(states[i],{exact:true}).waitFor()
  // 回执包含卡片和事件，额外条目也意味着可能有新的执行，不能只看首行。
  assert.equal(await panel.locator('[data-queue-item]').count(),3)
  assert.equal(await panel.getByRole('alert').count(),0)
  const events=await panel.locator('.queueDetails .source b').allTextContents()
  const entries=[]
  // 两个项目的首次调用已经计入已用，个人清单即使等到空位也不应占用一次。
  for(const [i,task] of tasks.entries()){
    const values={status:states[i],used:i===2?0:1,limit:i===2?0:limit}
    entries.push(await itemFact(task,values,events))
  }
  // 只截取重开后的待核实和最后归零两个关键点，其余保留结构化的逐项观察。
  const occupancy=await panel.locator('.queueToolbar b').innerText()
  trial.stages.push({阶段:label,时间:new Date().toISOString(),名额:occupancy,回合:entries,
    截图:shot?await capture(ui,label):undefined})
}

/** 首轮启动两个独立项目，只给商城发停止请求，留下停止中、执行中两种不同的未决状态。 */
async function begin(ui){
  const {panel,tasks}=ui
  await panel.getByLabel('并发名额',{exact:true}).fill('2')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  await addCalls(ui,0)
  // 两项均收到明确启动回执后才申请打断，不能把预留未启动混入本次对照。
  await button(panel,'调度就绪项').click()
  await observe(ui,'原回合并行',{a:'执行中',b:'执行中',active:2,limit:1})
  await button(tasks[0].row,'打断').click()
  await button(panel,'确认打断').click()
  await observe(ui,'退出前待核停',{a:'停止中',b:'执行中',active:2,limit:1})
}

/** 重开不自动重试。用户追加额度、主动刷新、重新调度都必须保留原占用，直至按回合分别核实。 */
async function recover(ui){
  const {panel,tasks}=ui
  const unknown={a:'待核实',b:'待核实',active:2,limit:2}
  await observe(ui,'保留原占用',{...unknown,limit:1},true)
  // 先确认待核实由服务重开触发，不能拿普通失败或手动切换的未知状态当作重启证据。
  for(const {row} of tasks.slice(0,2)){
    assert.match(await row.locator('.queueReason').innerText(),/服务已重开/)
    assert.equal(await button(row,'重试').count(),0)
  }
  // 主动刷新应清掉追加额度时的回执，刷新结束后才核对结果，防止仍在观察上一版。
  await addCalls(ui,1)
  await observe(ui,'追加后未重发',unknown)
  await button(panel,'刷新队列').click()
  await panel.getByRole('status').waitFor({state:'hidden'})
  // 清除旧回执早于服务读完。仅核对按钮重新可用，不点击第二次，避免旧列表提前通过。
  await button(panel,'刷新队列').click({trial:true})
  await observe(ui,'刷新后未重发',unknown)
  // 明确收到调度回执再比对次数。此时个人清单仍无额度，释放名额也不能启动。
  await button(panel,'调度就绪项').click()
  await panel.getByRole('status').getByText(/已核对就绪项/).waitFor()
  await observe(ui,'调度后未重发',unknown)
  // 只给商城原回合提交核停事实，订单仍应占用自己的名额。
  await button(tasks[0].row,'模拟已停止').click()
  await observe(ui,'只释放商城',{...unknown,a:'已停止',active:1})
  // 订单仅核实原回合，不为它重新开一份任务或发起下一次执行。
  await button(tasks[1].row,'模拟完成').click()
  await observe(ui,'原回合核实归零',{a:'已停止',b:'已完成',active:0,limit:2},true)
}

/** 每档只通过本次生成的闭包重开一次，禁止传入库路径。原进程完全结束后才能进入同一试验包。 */
async function run(width){
  const sample=await fixture({queue:true})
  const trial={width,profile:sample.profile,folder:sample.folder,stages:[],errors:[]}
  let app=sample.app
  // Playwright 在关闭后会注销应用对象，再询问进程会抛错。提前持有本档句柄，只读其退出状态。
  let child=app.process()
  try{
    const page=await windowOf(app,trial)
    trial.tasks=await seedQueue(page)
    await begin(await openQueue(page,trial))
    // 正常退出后验证进程结束，重开沿用旧库，绝不靠重新准备样本复刻退出前状态。
    await app.close()
    assert.equal(child.exitCode,0)
    app=await sample.reopen()
    // 只在新窗口读取原回合，第二次退出也仅影响重开的这一进程。
    child=app.process()
    const second=await windowOf(app,trial)
    await recover(await openQueue(second,trial))
    assert.deepEqual(trial.errors,[])
    return {宽度:width,高度:900,前次正常退出:true,同一组三个原条目:true,执行端:'仅本机模拟',阶段:trial.stages}
  }finally{
    // 仅结束本档新开的隔离客户端，失败时同样不按进程名称清理其他窗口。
    if(child.exitCode===null)await app.close()
  }
}

// 恢复试验只复用原步骤与计量的实窗核对。被导入时禁止另外开窗或改动队列阶段的存档。
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const results=[]
  mkdirSync(evidence,{recursive:true})
  // 每档两次启动必须使用同一个新库，各档之间不能共用数据库或继承事件。
  for(const width of [1440,1280,1024]){
    results.push(await run(width))
    console.log('QUEUE-01 同库重开通过',width)
  }
  writeFileSync(join(evidence,'重开记录.json'),JSON.stringify(results,null,2)+'\n')
}

import assert from 'node:assert/strict'
import {existsSync,lstatSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {after,calls,facts,prior} from './auth-proof.mjs'
import {panel} from './auth-window.mjs'
import {button,narrow,reference,sameLocation} from './home-check.mjs'
import {checkProjectFiles,projectShot,verifyTarget} from './project-window.mjs'

// 两次实窗核对必须属于同一临时包和主窗口。任务号只活在本次进程，不向控制端或证据导出。
const sessions=new WeakMap()
const stages=['写入申请','写入回执','命令待批','新版分工','分页原状']
const change='仅模拟短信，验证码 5 分钟有效'

/** 两个项目可能同时有待办。按界面筛选唯一的 A 授权，再以服务定位信息取得原任务和首版步骤。 */
async function locateLogin({app,page}) {
  await button(page,'工作总览').click()
  const line=await narrow(page,'A 商城','approval')
  const ref=await reference(line)
  // 同一引用连续核实两次，防止刷新时误用刚刚换版的目标。
  const {item,target}=await sameLocation(page,ref,'live')
  assert.ok(item.kind==='approval'&&item.version===1&&target.taskId&&target.stepId)
  // 不能从总览直接授权，只有同一窗口已到达原步骤才可查看补丁。
  assert.equal(await button(page,'仅允许本次').count(),0)
  await button(line,'查看原项').click()
  const step=page.locator('[data-task-id="'+target.taskId+'"] .taskSteps [data-work-id="'+target.stepId+'"]')
  await button(step,'查看操作').waitFor()
  // 同名项目或其他任职的同一标题都不能代替原卡，核对当前范围和分工版。
  assert.equal(await step.getAttribute('data-inbox-scope'),item.scopeId)
  assert.equal(await step.getAttribute('data-inbox-revision'),'1')
  assert.ok(app.windows().length===1&&app.windows()[0]===page)
  return {ref,key:{scopeId:item.scopeId,taskId:target.taskId,version:item.version,stepId:target.stepId}}
}

/** 复用原操作探针和独立只读查账。B 也有排队项，总等待数无法作为 A 步骤是否执行的依据。 */
async function observe(ui,expected,command) {
  const ledger=await facts(ui),actual=calls(ui)
  const writes=Number(expected===after)
  assert.deepEqual(actual,{写入:writes,命令启动:0,命令正常退出:0})
  assert.deepEqual([ledger.允许,ledger.拒绝,ledger.已领取,ledger.回执],[writes,0,writes,writes])
  // 完整文件比较覆盖用户原有备注和换行，不能仅凭界面首行或授权份数推断实际落盘。
  assert.ok(readFileSync(ui.paths.template,'utf8')===expected,'登录样本原件变化')
  assert.ok(readFileSync(ui.paths.agreement,'utf8')==='姓名,房间,电话\n','服务约定变化')
  const [write,test]=ledger.动作
  assert.equal(ledger.动作.length,command?2:1)
  // 命令在追加前只能待批，追加后应失效。没有进入领取、启动或实际回执状态才可通过。
  assert.ok(write.类型==='写入'&&write.状态===(writes?'成功':'待授权')&&write.有回执===!!writes)
  if (command) assert.ok(test.类型==='测试'&&test.状态===command&&!test.决定&&!test.领取&&!test.启动&&!test.有回执)
  return {...actual,回执:ledger.回执,允许:ledger.允许,拒绝:ledger.拒绝,用户原备注保留:true,后端约定未变:true,
    旧命令待批:test?.状态==='待授权',旧命令已失效:test?.状态==='已失效'}
}

/** 从既有审批包读取 B 原任务和等待步骤，前后比较同一版本、同一原件。只在本机绑定，不能发送给 A。 */
async function orders({app,profile,database}) {
  // 每次回读都要确认原库仍是独立文件，不能复用启动时验证过的路径。
  const info=lstatSync(database,{throwIfNoEntry:false})
  assert.ok(info?.isFile()&&info.nlink===1)
  return app.evaluate(({app},{profile,database})=>{
    const {join}=process.getBuiltinModule('node:path')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    if (app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-auth.sqlite')) throw Error('试验库不符')
    // 这里仅取 B 的可比对标记。追加、计量和分工仍由服务进程独立核权。
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      // 严格限定 B 的原任务，不能用另一个同名任务或仍在等待的新步骤替代它。
      if (db.prepare('PRAGMA application_id').get()?.application_id!==0x42445033) throw Error('库标识不符')
      const rows=db.prepare("SELECT p.scope,p.taskId,p.version,q.id,q.step,q.state,q.attemptId,"+
        "json_extract(p.review,'$.snapshot.form.acceptance') AS acceptance FROM plan_versions p "+
        "JOIN org_scopes s ON s.id=p.scope JOIN queue_items q ON q.scope=p.scope AND q.taskId=p.taskId "+
        "WHERE s.name='B 订单' AND s.kind='project'").all()
      // B 未获得调用额度或执行尝试。A 的新增调用不能被记入 B 的等待队列。
      const row=rows[0]
      if (rows.length!==1||row.version!==1||row.state!=='queued'||row.attemptId||
          row.acceptance!=='翻到第二页时保留筛选条件'||db.prepare('SELECT 1 FROM queue_calls WHERE scope=?').get(row.scope))
        throw Error('分页原任务已变化')
      // 即便没有实际启动，也不允许给 B 新增待用额度或关联 A 的工作目录。
      if (db.prepare('SELECT 1 FROM queue_budgets WHERE scope=?').get(row.scope)||
          db.prepare('SELECT 1 FROM org_resources WHERE scope=?').get(row.scope)) throw Error('分页范围已变化')
      return {scopeId:row.scope,taskId:row.taskId,stepId:row.step,itemId:row.id}
    } finally {db.close()}
  },{profile,database})
}

/** 固定首轮写入的核对过程，命令只生成申请和展示全部参数，不能按测试按钮或发送任何短信。 */
async function writeOnly(ui,output) {
  const p=panel(ui.page)
  await p.open()
  await verifyTarget(ui,p,false)
  // 原申请只能包含补丁，尚无决定、计数或回执时才保留首张取证图。
  await observe(ui,prior)
  await projectShot(ui,output,'登录-写入申请')
  // 首次明确允许只适用于 A 的原模板，须得到真实回执后才能为命令生成单独的待办。
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  await observe(ui,after)
  const receipt=await p.evidence.locator('.actionReceiptId').innerText()
  assert.match(receipt,/^实际回执 [a-f0-9]{8}$/i)
  // 命令要关联本次首行写入的后态，不能借用另一份文件或旧回执。
  await projectShot(ui,output,'登录-写入回执')
  await p.click('准备测试命令')
  await p.state('command','pending')
  await p.evidence.getByText('关联正向写入回执 '+receipt.slice(-8),{exact:true}).waitFor()
  await verifyTarget(ui,p,true)
  // 收起核对页后保持原申请待批，交给宿主在相同的执行尝试中追加要求。
  await projectShot(ui,output,'登录-命令待批')
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  return observe(ui,after,'待授权')
}

/** 从工作总览定位 A 登录原卡，保留 B 的独立基线。返回本阶段截图名和脱敏统计，不交出操作权限。 */
export async function prepareLoginChange({ui,output}) {
  assert.ok(ui.width===1280&&!sessions.has(ui))
  checkProjectFiles(ui,output)
  for (const stage of stages) assert.ok(!existsSync(join(output,'登录-'+stage+'-1280.png')))
  const {page,files}=ui,first=files.length
  // 本次独立申请由受控提议端送达，首次导航前强制拉取最新总览，不能用启动时的缓存任务。
  await page.reload()
  const {key,ref}=await locateLogin(ui)
  const other=await orders(ui)
  // 先核对原任务、原步骤和范围，再允许进入操作，不凭“有一笔写入申请”推定属于登录。
  assert.ok(other.scopeId!==key.scopeId&&other.taskId!==key.taskId)
  const card=page.locator('.leadTask[data-task-id="'+key.taskId+'"]')
  assert.ok((await card.innerText()).includes('A 商城'))
  await card.locator('[data-work-id="'+key.stepId+'"]').getByText('开发登录表单',{exact:true}).waitFor()
  const result=await writeOnly(ui,output)
  // 原写入通知必须过期，新命令与它是两项不同的许可。
  await sameLocation(page,ref,'expired')
  const current=await orders(ui)
  assert.ok(Object.keys(other).every(field=>current[field]===other[field]),'分页项目已改变')
  sessions.set(ui,{key,other,output})
  return {宽度:1280,高度:900,窗口:1,...result,登录版本:1,分页未变:true,截图:files.slice(first)}
}

/** 从侧栏回到真实工作卡并打开只读分工。A 只认新步骤，B 必须保持最初步骤与第一版。 */
async function inspectPlan({ui,output},key,login) {
  const {page}=ui,name=login?'A 商城':'B 订单',version=login?2:1
  await button(page,name).click()
  const card=page.locator('.leadTask[data-task-id="'+key.taskId+'"]')
  await card.getByText(new RegExp('已确认分工 v'+version+' · 只读')).waitFor()
  // 原申请不能在第二版重新出现，B 原工作也不能换号或获得新的操作入口。
  const steps=card.locator('.taskSteps [data-work-id]')
  assert.equal(await steps.count(),login?2:1)
  assert.equal(await card.locator('[data-work-id="'+key.stepId+'"]').count(),login?0:1)
  assert.equal(await button(card,'查看操作').count(),0)
  await button(card,'查看分工').click()
  // 交付人和执行者相同也不能据此推断项目，分工范围须与原卡一致。
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  await dialog.waitFor()
  // 标题区可能同时出现第一版和第二版的多个回执，版本只按当前核对页顶部的状态识别。
  const active=dialog.locator('.spread .pill').first()
  await active.waitFor()
  assert.equal(await active.innerText(),'已确认 · 第 '+version+' 版')
  assert.equal(await dialog.locator('.planEditor').getAttribute('data-inbox-scope'),key.scopeId)
  const text=await dialog.innerText()
  if (login) {
    // 只有停止、接收、纳入第二版都在原卡出现才算完成追加，不能把“等待接收”解释为已接收。
    for (const expected of [change,'已核实停止 · 第 1 版','已接收 · 第 1 版','已纳入计划 · 第 2 版'])
      assert.ok(text.includes(expected),expected)
    assert.ok(!text.includes('分页'))
    // 左栏展示新输入，右栏对准本版纳入和接收记录，不能只在滚动区外的隐藏文字中命中。
    await dialog.locator('.planEditor .reviewBox .excerpt').filter({hasText:change}).first().scrollIntoViewIfNeeded()
    await dialog.getByText('已接收 · 第 1 版',{exact:true}).scrollIntoViewIfNeeded()
  } else {
    assert.ok(text.includes('分页')&&!text.includes(change)&&!text.includes('已纳入计划'))
  }
  // 登录追加的分工弹窗和审批弹窗布局不同，单独检查左右两栏是否存在横向裁切。
  const fits=await dialog.locator('.planEditor > .choices').evaluateAll(nodes=>nodes.length===2&&
    nodes.every(node=>node.clientWidth>0&&node.scrollWidth<=node.clientWidth+1))
  assert.ok(fits,'分工内容发生横向裁切')
  // 当前历史只供核对，绝不点“提出变更”或提交新的回执。
  await projectShot(ui,output,login?'登录-新版分工':'登录-分页原状')
  await button(dialog,'关闭任务分工').click()
  await dialog.waitFor({state:'hidden'})
}

/** 本机服务完成追加后重新取数，核对两项目和失效命令。只能消费同一窗口的首轮记录一次。 */
export async function verifyLoginChange({ui,output}) {
  const session=sessions.get(ui)
  assert.ok(session&&session.output===output&&ui.width===1280)
  sessions.delete(ui)
  const first=ui.files.length
  // 先查旧命令是否冻结，再用当前页面查看新版本，不能把本机服务返回值当作界面证据。
  await ui.page.reload()
  await observe(ui,after,'已失效')
  await inspectPlan({ui,output},session.key,true)
  await inspectPlan({ui,output},session.other,false)
  // 切换与查看不得新增执行或改变分页项；任务和步骤的全号只用于本次内存比较。
  const other=await orders(ui)
  assert.ok(Object.keys(session.other).every(field=>session.other[field]===other[field]),'分页项目已改变')
  assert.ok(ui.app.windows().length===1&&ui.app.windows()[0]===ui.page)
  assert.deepEqual(ui.errors,[])
  // 只将查看后的实际状态和本阶段新增截图交还宿主，避免沿用首轮文件清单。
  const result=await observe(ui,after,'已失效')
  return {宽度:1280,高度:900,窗口:1,...result,登录版本:2,分页未变:true,截图:ui.files.slice(first)}
}

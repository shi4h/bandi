import assert from 'node:assert/strict'
import {appendFileSync} from 'node:fs'
import {windowEvidence} from './window-evidence.mjs'
import {button,rows,reference,sameLocation} from './home-check.mjs'
import {finishFiles} from './file-window.mjs'
import {openTrial,attach,panel,locate,shot,read} from './auth-window.mjs'
import {completed,resume,prior,after,snapshot} from './auth-proof.mjs'
import {cancel} from './recovery-exit.mjs'

const trial=windowEvidence('失效与重开')
const {output}=trial

/** 只在测试窗口模拟“取消”系统对话框。必须走真实最后一窗关闭事件，取消后保留相同的进程与现场。 */
async function cancelExit({app,profile}) {
  // 退出前须等服务和原窗口分别回报。同步读取会抢在清单之前还原系统弹窗，漏测取消行为。
  const prompt=await cancel({app,profile})
  assert.deepEqual(prompt.buttons,['取消','仍然退出'])
  assert.equal(prompt.defaultId,0)
  assert.equal(prompt.cancelId,0)
  assert.match(prompt.message,/1 个任务回合.*1 项操作/)
  assert.match(prompt.detail,/不会自动重跑/)
  return {提示:prompt.message,说明:prompt.detail,默认选择:prompt.buttons[0],取消后保持现场:true}
}

/** 直接走工作台的受限预载桥，避免按钮先后撤下掩盖并发冲突。窗口没有直接执行或写回执的能力。 */
async function sendDecision(page,target,review) {
  return page.evaluate(async data=>{
    const requestId=crypto.randomUUID()
    const result=await window.actionApproval({op:'decide',requestId,allow:true,reason:'',...data})
    if (result.requestId!==requestId) throw Error('决定通信号不符')
    return result.error??result.desk.entries.at(-1).state
  },{target,...review})
}

// 两次独立提交同一份核对结果，只有首个决定能消耗许可。
async function race(page,key) {
  const review=await read(page,key)
  const replies=await Promise.all([sendDecision(page,key,review),sendDecision(page,key,review)])
  assert.deepEqual(replies.sort(),['REVISION_CONFLICT','approved'])
  return {提交:2,生效:1,冲突:1}
}

/** 在同一项目依次核实写入、拒绝、重提、测试和独立反向许可，过期或重复答复不得再次生效。 */
async function decisions(ui) {
  const {page}=ui,p=panel(page)
  const {key}=await locate(ui)
  await p.open()
  const write=await race(page,key)
  await p.state('write','succeeded')
  await p.click('准备测试命令')
  await p.state('command','pending')
  const first=await read(page,key)
  await p.refuse('command','本次先不运行')
  await p.state('command','denied')
  const refusal=await snapshot(ui,after,1,0)
  assert.equal(refusal.拒绝,1)
  await p.click('重提命令')
  await p.state('command','pending')
  assert.notEqual(first.approvalId,(await read(page,key)).approvalId)
  assert.equal(await sendDecision(page,key,first),'REVISION_CONFLICT')
  await shot(ui,output,'重提命令')
  const test=await race(page,key)
  await p.state('command','succeeded')
  const checked=await snapshot(ui,after,1,1)
  assert.equal(checked.回执,2)
  await p.click('预览反向差异')
  await p.state('undo','pending')
  await p.refuse('undo','保留已核对的修改')
  await p.state('undo','denied')
  assert.equal((await snapshot(ui,after,1,1)).拒绝,2)
  // 用户明确再申请撤销，另发编号和有效期。补丁必须方向相反，关联回执只指原写入。
  await p.click('预览反向差异')
  await p.state('undo','pending')
  assert.equal(await p.dialog.locator('.actionPatch pre').textContent(),'@@ -1 +1 @@\n-姓名,房间,电话\n+姓名,电话,房间')
  await shot(ui,output,'反向差异')
  const undo=await race(page,key)
  await p.state('undo','succeeded')
  await shot(ui,output,'撤销成功')
  const result=await snapshot(ui,prior,2,1)
  assert.deepEqual(result.动作.map(row=>row.状态),['成功','已拒绝','成功','已拒绝','成功'])
  assert.equal(result.允许,3)
  assert.equal(result.回执,3)
  return {写入竞争:write,测试竞争:test,撤销竞争:undo,拒绝后重提新编号:true,原许可不可复用:true,结果:result}
}

/** 在用户已预览之后，仅从本批样本外部新增无关行。两次都必须保留新增内容，原批准不能执行。 */
async function drift(ui) {
  const {page,paths}=ui,p=panel(page)
  const {key,ref}=await locate(ui)
  await p.open()
  const exit=await cancelExit(ui)
  const old=await read(page,key)
  const edit='后续,使用者,编辑\n'
  appendFileSync(paths.template,edit)
  // 后台刷新也会提前撤下按钮。发送刚取得的原核对号，直接验证服务仍拒绝迟到答复。
  assert.equal(await sendDecision(page,key,old),'REVISION_CONFLICT')
  await p.state('write','expired')
  await sameLocation(page,ref,'expired')
  await shot(ui,output,'原件已变')
  const initial=await snapshot(ui,prior+edit,0,0)
  assert.equal(initial.允许,0)
  await p.click('申请本次写入')
  await p.state('write','pending')
  assert.notEqual((await read(page,key)).approvalId,old.approvalId)
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  await p.click('预览反向差异')
  await p.state('undo','pending')
  // 不改动首行，确保这里验证的是完整后态核查，而非恰好发现局部补丁不匹配。
  const reverse=await read(page,key)
  appendFileSync(paths.template,edit)
  assert.equal(await sendDecision(page,key,reverse),'REVISION_CONFLICT')
  await p.state('undo','expired')
  assert.equal(await button(p.dialog,'预览反向差异').count(),0)
  assert.match(await p.dialog.locator('.actionNotice').innerText(),/保留后续编辑/)
  await shot(ui,output,'保留后续编辑')
  const result=await snapshot(ui,after+edit+edit,1,0)
  assert.deepEqual(result.动作.map(row=>row.状态),['已失效','成功','已失效'])
  return {取消退出:exit,写入前变化:initial,反向批准前其他行变化:result,两次追加内容保留:true}
}

/** 真实进程已正常退出后保持回执未写入，关闭审批页再返回。服务未收到退出，必须完成原回执且不重发。 */
async function hidden(ui) {
  const {page}=ui,p=panel(page)
  await locate(ui)
  await p.open()
  for (const name of ['仅允许本次','准备测试命令','仅允许本次']) await p.click(name)
  await completed(ui)
  await p.state('command','running')
  await shot(ui,output,'尚无命令回执')
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  const waiting=await snapshot(ui,after,1,1)
  assert.equal(waiting.回执,1)
  assert.equal(waiting.已领取,2)
  const exit=await cancelExit(ui)
  resume(ui)
  await page.locator('.taskSteps').getByText(/操作申请人.*命令成功/).waitFor()
  await p.open('command','succeeded')
  const result=await snapshot(ui,after,1,1)
  assert.equal(result.回执,2)
  return {未入库:waiting,取消退出:exit,收起后原结果:result}
}

/** 仅中断本批独立进程，既不写入伪造结果，也不手改库。原服务、系统外部程序与其他临时包均不受影响。 */
async function interrupted(ui) {
  const {page}=ui,p=panel(page)
  const {key}=await locate(ui)
  await p.open()
  await p.click('仅允许本次')
  await p.click('准备测试命令')
  await p.state('command','pending')
  const pending=await read(page,key)
  // 先保存旧待办引用，重启后只能看到失效提示，不能让旧总览批准新结果。
  const ref=await page.evaluate(async()=>{
    const reply=await window.organization({op:'inbox',requestId:crypto.randomUUID(),command:{kind:'list',filter:{group:'pending'}}})
    const {key,stamp,kind}=reply.inbox.view.items[0]
    if (kind!=='approval') throw Error('未取得待授权入口')
    return {key,stamp}
  })
  await p.click('仅允许本次')
  await completed(ui)
  await page.getByRole('alert').filter({hasText:'本地服务失联'}).waitFor()
  const missing=await snapshot(ui,after,1,1)
  assert.equal(missing.动作[1].状态,'已领取')
  assert.equal(missing.回执,1)
  await shot(ui,output,'服务失联')
  await finishFiles(ui)
  const restarted=await attach({...ui,app:await ui.reopen()},ui.width)
  try {
    const {page}=restarted
    await button(page,'工作总览').click()
    const line=await rows(page,1)
    const current=await reference(line)
    await sameLocation(page,ref,'expired')
    const location=await sameLocation(page,current,'live')
    assert.equal(location.item.kind,'unknown')
    assert.deepEqual(location.target,{page:'work',taskId:key.taskId,stepId:key.stepId})
    assert.match(await line.innerText(),/命令结果待核实/)
    await shot(restarted,output,'重开待核实')
    await button(line,'查看原项').click()
    const panelNow=panel(page)
    await panelNow.open('command','unknown')
    assert.equal(await sendDecision(page,key,pending),'REVISION_CONFLICT')
    await panelNow.click('重新核对')
    await panelNow.state('command','unknown')
    assert.equal(await panelNow.dialog.getByRole('button',{name:/允许|重提|撤销|批准/}).count(),0)
    await shot(restarted,output,'禁止重跑')
    const result=await snapshot(restarted,after,1,1)
    assert.equal(result.回执,1)
    assert.equal(result.动作[1].状态,'待核实')
    assert.equal(result.动作[1].有回执,false)
    assert.equal(result.动作[1].退出码,null)
    assert.deepEqual(restarted.errors,[])
    ui.files.push(...restarted.files)
    return {中断前:missing,中断位置:'实际命令正常退出之后，命令结果事务之前',重开:result,旧待办失效:true,旧窗口答复失效:true}
  } finally {await finishFiles(restarted)}
}

/** 同一宽度内各故障使用独立包。只有本次失联案例允许重开同一临时库，普通实窗不含故障探针。 */
async function run(width,label,mode,exercise) {
  const ui=await openTrial(width,mode)
  try {
    const result=await exercise(ui)
    assert.deepEqual(ui.errors,[])
    console.log(width+' '+label+' 已核对')
    return {宽度:width,高度:900,场景:label,...result,截图:ui.files}
  } finally {await finishFiles(ui)}
}

const samples=[]
for (const width of [1440,1280,1024]) {
  samples.push(await run(width,'重复提交与反向差异','记录',decisions))
  samples.push(await run(width,'原件变化与取消退出','记录',drift))
  samples.push(await run(width,'收起面板保留工作','暂停',hidden))
  samples.push(await run(width,'命令后中断与重开','中断',interrupted))
}
trial.finish({记录时间:new Date().toISOString(),样本:samples},samples)

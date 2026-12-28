import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {cancel} from './recovery-exit.mjs'
import {fixture} from './org-fixture.mjs'
import {button,reference,rows,sameLocation} from './home-check.mjs'
import {attach,locate,panel,read,shot} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {originalFiles} from './file-actions.mjs'
import {after,commandTrace,facts,witness} from './auth-proof.mjs'

// 每档独立建包。相同的批准与固定命令分别停在三个位置，观察点只影响本次独立服务。
const points=new Map([
  [1440,{mode:'批准后中断',name:'批准已保存，尚未领取',events:['写入','批准未领取']}],
  [1280,{mode:'启动后中断',name:'已收到启动事件，尚未关联启动信息或交付输入',events:['写入','启动','空输入退出']}],
  [1024,{mode:'中断',name:'实际命令已正常退出，尚未保存回执',events:['写入','启动','正常退出']}]
])

/** 只连接本档隔离包的主窗口。重开仍需重新检查根、编译开关与工具路径，不能接入其他队列或复核端。 */
async function connect(data,width) {
  const ui=await attach(data,width)
  const {app,page,profile,root}=ui
  assert.equal(app.windows().length,1)
  assert.equal(app.windows()[0],page)
  // 检查器只由宿主的固定程序调用。临时包不能通过 PATH 找到系统上的真实客户端。
  assert.ok(await app.evaluate(({app},{profile,root})=>app.getPath('userData')===profile&&process.env.PATH===root,
    {profile,root}))
  // 同一演练只允许原审批主窗，复核入口或额外窗口会改变待办来源和恢复时的权限。
  assert.ok(await page.evaluate(()=>window.recoveryTrial&&window.queueTrial&&!window.orgSecondary&&
    !!window.actionApproval&&!window.reviewDelivery))
  app.on('window',()=>ui.errors.push('意外开窗'))
  return ui
}

/** 从当前主窗总览读取这项新申请，只在内存保存短期定位依据。不能重用先前写入的待办号。 */
async function approvalReference(page,target) {
  const ref=await page.evaluate(async()=>{
    const requestId=crypto.randomUUID()
    const result=await window.organization({op:'inbox',requestId,command:{kind:'list',filter:{group:'pending'}}})
    const list=result.inbox?.view.items
    // 必须是本次请求的唯一待批项，若有并存决定就不能用首行推断当前操作。
    if (requestId!==result.requestId||list?.length!==1||list[0].kind!=='approval') throw Error('原命令申请尚未生效')
    return {key:list[0].key,stamp:list[0].stamp}
  })
  // 同名任务或另一已批准的操作不能作为这条命令的授权入口。
  const current=await sameLocation(page,ref,'live')
  assert.equal(current.item.scopeId,target.scopeId)
  assert.deepEqual(current.target,{page:'work',taskId:target.taskId,stepId:target.stepId})
  return ref
}

/** 通过真实的两次按钮批准写入和测试。原服务必须在本档的观察点失联，不由脚本查找或终止任何其他进程。 */
async function interrupt(ui,output) {
  const {page}=ui,p=panel(page)
  const {key,ref:write}=await locate(ui)
  await p.open()
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  // 实际写入已完成。观察命令申请时核实独立编号与账本，不能将批准的写入当作获准执行测试。
  await p.click('准备测试命令')
  await p.state('command','pending')
  const original=await read(page,key)
  const ref=await approvalReference(page,key)
  assert.notEqual(ref.key,write.key)
  // 第二次批准前检查器不能先行启动。批准后由本档探针在相应阶段中断原服务。
  assert.deepEqual(commandTrace(ui),['写入'])
  await p.click('仅允许本次')
  await page.getByRole('alert').filter({hasText:'本地服务失联'}).waitFor()
  // 服务失联后不允许残留可答复的旧弹窗，也不允许自动拉起另一份服务。
  await button(page,'重新连接').waitFor()
  assert.equal(await page.locator('dialog[open] .actionBody').count(),0)
  await shot(ui,output,'原命令服务失联')
  return {key,ref,original}
}

/** 用固定事件观察真实启动与结束，再与本轮原动作逐项核对。探针证据不写回业务表，不能用来补发回执。 */
async function proof(ui,point,reopened) {
  const labels=commandTrace(ui)
  assert.deepEqual(labels,point.events)
  const count=name=>labels.filter(label=>label===name).length
  // 探针可观察到进程退出，服务当时却可能尚未保存结果，必须独立读取已提交的操作记录。
  const ledger=await facts(ui)
  const [write,command]=ledger.动作
  // 失联前只看到账本最后一次提交。未领取的批准重开失效，已消费的许可只能提示待核实。
  const claimed=point.mode!=='批准后中断'
  const expected=reopened?(claimed?'待核实':'已失效'):(claimed?'已领取':'已授权')
  assert.equal(ledger.动作.length,2)
  assert.equal(write.类型,'写入')
  assert.ok(write.状态==='成功'&&write.有回执&&write.启动&&write.结束)
  // 检查服务并未把退出码、启动时间或失败文字误记成真实回执。动作停止核实时点也不算实际退出凭据。
  assert.ok(command.类型==='测试'&&command.状态===expected&&command.决定&&!command.有回执)
  assert.equal(!!command.领取,claimed)
  if (claimed) assert.ok(command.决定<=command.领取&&command.领取<command.有效至)
  assert.ok(command.启动===null&&command.退出码===null&&command.结果===null)
  // 即使反复重新核对也不得多一次许可、计量、回执或下游动作。
  assert.deepEqual([ledger.允许,ledger.拒绝,ledger.已领取,ledger.回执],[2,0,claimed?2:1,1])
  assert.deepEqual([ledger.模拟调用,ledger.已完成步骤,ledger.下游未启动],[1,0,1])
  assert.ok(readFileSync(ui.paths.template,'utf8')===after,'批准后模板或用户备注变化')
  assert.ok(readFileSync(ui.paths.agreement,'utf8')==='姓名,房间,电话\n','后端约定变化')
  // 只返回白名单状态、时间和计数。命令回显、程序位置、原始输入和任何操作编号都留在本轮专用包。
  return {观察事件:labels,写入:count('写入'),实际命令启动:count('启动'),正常退出:count('正常退出'),
    空输入退出:count('空输入退出'),命令状态:command.状态,决定时间:command.决定,领取时间:command.领取,
    命令有回执:command.有回执,命令回执退出码:command.退出码,批准:ledger.允许,领取:ledger.已领取,
    写入回执:ledger.回执,模拟任务调用:ledger.模拟调用,下游未启动:ledger.下游未启动,已完成步骤:ledger.已完成步骤,
    模板及原备注相符:true,后端约定相符:true}
}

/** 用重开前的原核对印记再答复一次。更换请求号以排除重复请求命中缓存，核验旧许可确实已失效。 */
async function rejectPrevious(page,{key,original}) {
  const result=await page.evaluate(async({target,stamp,approvalId})=>{
    const requestId=crypto.randomUUID()
    const answer=await window.actionApproval({op:'decide',target,stamp,approvalId,requestId,allow:true,reason:''})
    if (answer.requestId!==requestId||answer.desk) throw Error('旧答复不应得到原操作信息')
    return answer.error
  },{target:key,...original})
  assert.equal(result,'REVISION_CONFLICT')
}

/** 须等本包服务实际恢复并给出唯一待核实项，再取重开快照，避免仅凭 Electron 创建窗口推断恢复完成。 */
async function restoredList({page}) {
  await button(page,'工作总览').click()
  return rows(page,1)
}

/** 按原项目、任务和版本核对重开后的唯一事项。未领取时只剩回合状态待核实，已领取时还须直达原步骤。 */
async function locateAgain(ui,prior,claimed,line) {
  const {page}=ui,{key,ref}=prior
  const current=await reference(line)
  await sameLocation(page,ref,'expired')
  // 模拟队列回合在三种情况下均未完成，不能把未领取时的命令失效理解成下游可运行。
  const {item,target}=await sameLocation(page,current,'live')
  assert.ok(item.kind==='unknown'&&item.scopeId===key.scopeId&&item.version===key.version)
  assert.equal(target.taskId,key.taskId)
  // 已领取的操作仍需核实外部效果，总览应直接定位其原步骤，不能只打开项目概况。
  if (claimed) {
    assert.ok(target.page==='work'&&target.stepId===key.stepId)
    await button(line,'查看原项').click()
  } else {
    // 重开已作废批准，待核实的是原队列回合。用户从项目原步骤单独查看失效记录。
    assert.equal(target.page,'queue')
    await button(page.locator('nav.side'),'导出服务').click()
  }
  // 两条路径最终均须找到原步骤的操作入口，不能仅凭相同任务标题认定恢复成功。
  const step=page.locator('[data-task-id="'+key.taskId+'"] [data-work-id="'+key.stepId+'"]')
  await button(step,'查看操作').waitFor()
  return claimed?'原操作所属步骤':'原任务回合'
}

/** 两次从同一原动作查证。未领取仅查看过期记录，已领取点击重新核对，两条路径都不能使用旧许可。 */
async function verifyAgain(ui,prior,point,output,line) {
  const claimed=point.mode!=='批准后中断'
  const located=await locateAgain(ui,prior,claimed,line)
  const {page}=ui,p=panel(page),state=claimed?'unknown':'expired'
  await p.open('command',state)
  const restored=await read(page,prior.key)
  // 旧动作可回查，新窗口必须重签核对印记。只对照同一申请，不向证据输出印记或编号。
  assert.equal(restored.approvalId,prior.original.approvalId)
  assert.notEqual(restored.stamp,prior.original.stamp)
  await rejectPrevious(page,prior)
  // 已领取的操作只能复查现有记录。没有新的执行凭据时，手动核对也必须保留未知状态。
  if (claimed) {
    await p.click('重新核对')
    await p.state('command','unknown')
  } else {
    // 过期动作没有继续办理入口，用户可对照唯一写入回执，再从原任务重新打开。
    await p.click('查看操作历史')
    await p.dialog.locator('.actionHistory > summary').click()
    await p.dialog.locator('.actionHistory .actionReceiptId').waitFor()
    await p.click('返回任务')
    // 等历史面板真正关闭再回到命令卡，避免把写入历史里的回执误当成这次命令的回执。
    await p.dialog.waitFor({state:'hidden'})
    await p.open('command','expired')
  }
  assert.equal((await read(page,prior.key)).approvalId,restored.approvalId)
  assert.equal(await p.dialog.getByRole('button',{name:/允许|重提|撤销|批准|准备测试/}).count(),0)
  assert.equal(await p.evidence.locator('.actionReceiptId').count(),0)
  // 核对区只允许显示本机证据。平台不能从独立观察记录中猜出程序是否启动或实际退出码。
  const visible=await p.evidence.innerText()
  assert.doesNotMatch(visible,/程序已启动|本次列顺序检查已通过|退出码\s+[01]|虚构外部历史|用户备注,保持,原样/)
  if (claimed) {
    // 无法查到实际结果时必须说明本地核验范围和重复执行风险。不能用旧试验探针补充服务证据。
    await p.dialog.getByText('如何核实这次操作').waitFor()
    await p.dialog.getByText(/缺少证据时继续保留待核实/).scrollIntoViewIfNeeded()
  } else await p.evidence.locator('.actionReceipt').scrollIntoViewIfNeeded()
  await shot(ui,output,claimed?'命令核实禁止重跑':'未领取的命令许可失效')
  return {总览定位:located,原项目及版本匹配:true,原命令申请可查:true,旧待办失效:true,旧答复被拒:true,
    手动核对:claimed?'重新核对原申请':'对照写入历史后重新打开原操作',无重复许可入口:true}
}

/** 三档各新建专用审批库，只重开该档原包一次。结束前后都核对虚构外部历史、审批和模拟回合，输出脱敏摘要。 */
export async function checkCommandRecovery(width,output) {
  const point=points.get(width)
  if (!point) throw Error('未知的命令恢复档位')
  // 故障注入只在本档临时审批包生效，关闭无关的 Git 能力以免干扰命令启动计数。
  const data=await fixture({approval:true,recovery:true,noGit:true,plugins:[witness(point.mode)]})
  let active=data
  try {
    const ui=await connect(data,width)
    assert.equal(ui.paths.histories.length,3)
    // 在第一次批准前取外部历史对照，后续重开和复查均沿用这一份基线。
    const unchanged=originalFiles(ui)
    const prior=await interrupt(ui,output)
    const before=await proof(ui,point,false)
    // 此时原服务已真正退出。关闭确认不能为生成统计重启服务，也不能把计数缺失报成没有风险。
    const offline=await cancel(ui)
    assert.match(offline.message,/本地服务未能核实未完成工作/)
    assert.equal(offline.defaultId,0)
    assert.deepEqual(await proof(ui,point,false),before)
    assert.ok(unchanged())
    // 确认原应用已结束，再由同一夹具打开同一库。临时服务退出与原动作拒绝、回执丢失分开核验。
    await finishFiles(ui)
    active={...data,app:await data.reopen()}
    const reopened=await connect(active,width)
    const line=await restoredList(reopened)
    // 手动查证前取一次快照，避免把服务自动恢复造成的状态变化归因于用户核对。
    const start=await proof(reopened,point,true)
    const checked=await verifyAgain(reopened,prior,point,output,line)
    // 从独立启动探针和权威账本分别重读。旧答复、主动回查和重新打开均不能产生第二次执行。
    const afterCheck=await proof(reopened,point,true)
    assert.deepEqual(afterCheck,start)
    assert.ok(unchanged())
    assert.deepEqual([...ui.errors,...reopened.errors],[])
    assert.equal(reopened.app.windows().length,1)
    // 启动后中断这一档先封闭输入并确认子进程结束，观察到退出不意味着它已收到测试数据。
    return {宽度:width,高度:900,中断位置:point.name,中断时:before,离线退出:offline.message,重开:start,手动核对后:afterCheck,...checked,
      观察边界:width===1280?'原检查器启动后先封闭标准输入，核实退出码 1 并关闭管道后才终止服务。未交付输入，未保存启动信息。':
        '本机固定检查器的观察记录独立于操作回执，不推断外部客户端结果。',
      三份虚构外部历史未变:true,截图:[...ui.files,...reopened.files]}
  // 仅关闭本档夹具当前持有的应用，重开后改用新实例，不按进程名称查找或结束其他程序。
  } finally {await finishFiles(active)}
}

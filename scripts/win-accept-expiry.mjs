import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {after,prior,snapshot} from './auth-proof.mjs'
import {attach,locate,panel,read,shot} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button,reference,rows,sameLocation} from './home-check.mjs'
import {checkProjectFiles,verifyTarget} from './project-window.mjs'
import {cancel} from './recovery-exit.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

/** 在已核验的本轮交付库只读关联申请、原写入和队列。只传回状态，避免用另一项待核实工作代替原尝试。 */
async function attempt(ui,approvalId,reopened) {
  const {app,profile,database}=ui
  const state=await app.evaluate(({app},{profile,database,approvalId})=>{
    if(app.getPath('userData')!==profile)throw Error('原工作台身份不符')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try {
      // 只有唯一尝试、同一写入的后续申请及相同计量全部对应，才能说明重开没有触发第二次领取。
      return db.prepare(`SELECT a.state AS run,q.state AS item,q.workState,c.state AS call,
        (SELECT count(*) FROM queue_attempts) AS runs,(SELECT count(*) FROM attempts) AS questions,
        (SELECT count(*) FROM auth_decisions) AS decisions
        FROM auth_actions t JOIN auth_actions w ON w.id=t.originalId AND w.attemptId=t.attemptId
        JOIN queue_attempts a ON a.id=t.attemptId JOIN queue_live q ON q.attemptId=a.id AND q.id=a.itemId
        JOIN queue_calls c ON c.attemptId=a.id WHERE t.id=? AND t.scope=q.scope AND t.taskId=q.taskId
        AND t.step=q.step AND a.startedAt IS NOT NULL AND a.endedAt IS NULL`).get(approvalId)
    }finally{db.close()}
  },{profile,database,approvalId})
  const expected=reopened?'unknown':'running'
  assert.deepEqual(state,{run:expected,item:expected,workState:expected,call:'started',runs:1,questions:0,decisions:2})
  return state
}

/** 复用实装探针和只读账本，逐次确认只有一次批准、一次物理写入及其唯一回执，命令无决定、领取或启动。 */
async function observe(ui,original,reopened) {
  const data=await snapshot(ui,after,1,0,true)
  assert.deepEqual([data.允许,data.拒绝,data.已领取,data.回执],[1,0,1,1])
  const [write,test]=data.动作
  assert.ok(data.动作.length===2&&write.类型==='写入'&&write.状态==='成功'&&write.有回执)
  // 未决定的测试和已获批准但未领取的测试是不同故障点。本例只接受前者，禁止将到时失效误记为重开恢复。
  assert.ok(test.类型==='测试'&&test.状态===(reopened?'已失效':'待授权'))
  assert.ok(!test.决定&&!test.领取&&!test.启动&&!test.有回执&&test.退出码===null)
  assert.ok(reopened?test.结束&&test.申请<=test.结束&&test.结束<test.有效至:!test.结束)
  const state=await attempt(ui,original.approvalId,reopened)
  return {writes:data.写入,commands:data.命令启动,receipts:data.回执,expired:Number(test.状态==='已失效'),
    unknown:Number(state.run==='unknown'),call:state.call}
}

/** 只留本轮固定审批卡。顶层对话框会盖住页面遮罩，故截图期间另遮目录、任务和申请短号，并盖住背景内容。 */
async function capture(ui,output,label) {
  const {page}=ui
  const style=`dialog[open]::backdrop{background:#e7e7e8!important}
    dialog[open] :is(.actionHeader small,.actionHeader p,.actionLocation,.actionPrior summary,
      .actionTimes span:nth-child(n+3),.actionEvidence h4 small,.actionVersions summary){
        color:transparent!important;-webkit-text-fill-color:transparent!important;background:#d9dbe6!important}`
  // 复用审批页尺寸、按钮可见性和完整编号遮罩。独占创建图片，证据不得覆盖其他批次或同批重试。
  await shot(ui,output,label,page,async({path,...options})=>{
    writeFileSync(path,await page.screenshot({...options,style}),{flag:'wx'})
  })
}

/** 触发本轮原生关闭清单并选择取消。回合和操作须分别提示，默认取消且不能消费当前许可。 */
async function cancelExit(ui) {
  const prompt=await cancel(ui)
  assert.deepEqual([prompt.defaultId,prompt.cancelId,prompt.buttons],[0,0,['取消','仍然退出']])
  assert.match(prompt.message,/1 个任务回合.*1 项操作/)
  // 在途提议不代表命令正在执行，用户须能从明细得知原决定尚未作出及关闭后的影响。
  assert.match(prompt.detail,/操作 · 待授权 1.*已批准待结果 0/)
  assert.match(prompt.detail,/退出会使未使用的许可失效/)
}

/** 只批准原提议的定点写入。生成独立测试申请后返回原任务，从总览再次定位，核实关面板没有取消或批准。 */
async function pending(ui,output) {
  const {page}=ui
  // 复用交付窗口的真实总览路径。重载后只能找到原服务刚登记的一笔写入。
  await page.reload()
  const {key,ref}=await locate(ui),p=panel(page)
  await p.open()
  await verifyTarget(ui,p,false)
  // 控制器已核实离线运行位置。再查原件、未决项和观察探针，任一异常都不得点击唯一的写入许可。
  const data=await snapshot(ui,prior,0,0,true)
  assert.deepEqual([data.允许,data.拒绝,data.已领取,data.回执],[0,0,0,0])
  assert.deepEqual(data.动作.map(row=>[row.类型,row.状态]),[['写入','待授权']])
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  // 命令仅提请核对。保留当时合法的印记和原待办，重开后不能用新的核对号替代旧决定。
  await p.click('准备测试命令')
  await p.state('command','pending')
  await verifyTarget(ui,p,true)
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  // 同一步骤的两份许可必须分别定位。旧写入待办不可被解释成新的命令待办。
  const next=await locate(ui)
  assert.ok(isDeepStrictEqual(next.key,key)&&next.ref.key!==ref.key)
  await sameLocation(page,ref,'expired')
  await p.open('command','pending')
  const original=await read(page,key)
  // 在实际退出前先取消一次。清单须区分在途提议和未决许可，取消后许可仍在且命令未被执行。
  await cancelExit(ui)
  await p.state('command','pending')
  assert.ok(isDeepStrictEqual(original,await read(page,key)))
  // 先检查真实写入与未决计数再留图，命令一旦已领取就不能继续本场景。
  await observe(ui,original,false)
  await capture(ui,output,'重开前待授权')
  return {key,ref:next.ref,original}
}

/** 在重开的主窗从快捷导轨查旧待办。只允许原回合待核实，随后按同一项目、任务、分工及步骤回看原操作。 */
async function history(page,{ref,key}) {
  await page.getByText('无可用提议通道',{exact:true}).waitFor()
  assert.equal(await button(page,'核对虚构项目').count(),0)
  await button(page.getByRole('toolbar',{name:'快捷导轨',exact:true}),'快捷进入总览').click()
  await sameLocation(page,ref,'expired')
  // 旧申请已无定位目标，唯一可查的是没有终态的原队列项。
  const line=await rows(page,1)
  const {item,target}=await sameLocation(page,await reference(line),'live')
  assert.ok(item.kind==='unknown'&&item.scopeId===key.scopeId&&item.version===key.version)
  assert.ok(target.page==='queue'&&target.taskId===key.taskId)
  // 已失效的申请不再有可操作的总览定位，必须经原项目回查，不能依赖全页第一张同名任务。
  const nav=page.getByRole('navigation',{name:'工作空间',exact:true})
  const project=button(nav,'导出服务')
  assert.ok(await project.getAttribute('data-scope-id')===key.scopeId)
  await project.click()
  // 只有原版本的操作面板才有资格解释这次失效，不能把同名或新版步骤的提示归给旧决定。
  const step=page.locator('[data-task-id="'+key.taskId+'"] .taskSteps [data-work-id="'+key.stepId+'"]')
  await button(step,'查看操作').waitFor()
  assert.ok(await step.getAttribute('data-inbox-revision')===String(key.version))
  await button(step,'查看操作').click()
  const p=panel(page)
  await p.state('command','expired')
  // 要求明确的重开原因，排除自然到期、撤权或用户另行拒绝。
  await p.evidence.getByText('服务已重开，请重新核对操作。',{exact:true}).waitFor()
  assert.deepEqual(await p.dialog.locator('footer button').allTextContents(),['返回任务'])
}

/** 已证实原许可失效后，以独立请求号重放旧窗口的答复。须由原服务明确拒绝，不能将断管、无权访问或缓存视为成功。 */
async function rejectPrevious(ui,{key,original}) {
  const now=await read(ui.page,key)
  assert.ok(now.approvalId===original.approvalId&&now.stamp!==original.stamp)
  await observe(ui,original,true)
  // 仅向已核实失效的同一申请提交旧印记，不发起任何新申请。
  const rejected=await ui.page.evaluate(async({target,stamp,approvalId})=>{
    const requestId=crypto.randomUUID()
    const reply=await window.actionApproval({op:'decide',requestId,target,stamp,approvalId,allow:true,reason:''})
    return reply.requestId===requestId&&!reply.desk&&reply.error==='REVISION_CONFLICT'
  },{target:key,...original})
  // 业务拒绝后复读，再次检查许可、物理写入和实际命令次数，不能只信错误文案。
  assert.ok(rejected&&isDeepStrictEqual(now,await read(ui.page,key)))
  return observe(ui,original,true)
}

/** 由已核验实装的离线工作台在收到候选后调用。只重开该批原库一次，返回计数和状态，不交付任何原始定位信息。 */
export async function expiry(ui) {
  assert.ok(process.env.BANDI_WIN_ACCEPTANCE==='installed'&&ui.projectDelivery&&ui.width===1280)
  // 输出仅供原验收控制器归档，路径由本轮固定格式生成，业务窗口无权指定。
  const output=join(tmpdir(),'evidence-W17-'+randomBytes(8).toString('hex'))
  mkdirSync(output)
  checkProjectFiles(ui,output,true)
  // 两次启动独立监视单窗身份。首窗确认取消之后仍须是首次附接的主窗口。
  const first=watchMainWindow(ui)
  let previous
  try {
    previous=await pending(ui,output)
    first.check()
  }finally{first.end()}
  // 首窗失败由工作台控制器兜底。只有完成待批检查且正常退出才能调用原控制器的一次性重开。
  await finishFiles(ui)
  confirmTrialExit(ui.child)
  const app=await ui.reopen(),child=app.process()
  let result
  // 次窗必须重新附接并核准原双仓边界。附接或取证失败也要关闭本次应用。
  try {
    const current=await attach({...ui,app,child},1280)
    checkProjectFiles(current,output,true)
    const second=watchMainWindow(current)
    // 总览失效、旧请求被拒和命令零启动缺一不可，结束后只返回固定字段。
    try {
      await history(current.page,previous)
      result=await rejectPrevious(current,previous)
      await capture(current,output,'重开后已失效')
      second.check()
    }finally{second.end()}
  }finally{await finishFiles({app,profile:ui.profile})}
  // 断开自动化连接不一定意味着正常退出，须有原进程零退出码才交付结果。
  confirmTrialExit(child)
  return {...result,reopened:true,oldRefExpired:true,oldAnswerRejected:true}
}

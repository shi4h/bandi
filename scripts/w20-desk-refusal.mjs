import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readdirSync} from 'node:fs'
import {dirname} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {isDeepStrictEqual as equal} from 'node:util'
import {after,prior,snapshot} from './auth-proof.mjs'
import {attach,panel,read} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {verifyTarget} from './project-window.mjs'
import {capture,offer,prepareDesk,protect,writeOnce} from './w20-desk-undo.mjs'
import {refusalFacts,refusalMode,refusalShots} from './w20-desk-refusal-proof.mjs'
import {auditRefusal} from './w20-desk-refusal-state.mjs'
import {safeJson} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

const reason='本次命令不执行，后续操作单独核对。'

/** 独立许可始终需要看到新申请关联原操作及写入回执。命令核实宿主程序与完整参数，反向操作核实文件、摘要和补丁。 */
async function target(work,kind){
  const {ui,p,original,receipt,check}=work
  check()
  await p.state(kind,'pending')
  await p.evidence.getByText('关联原操作 '+original.approvalId.slice(0,8),{exact:true}).waitFor()
  await p.evidence.getByText('关联正向写入回执 '+receipt,{exact:true}).waitFor()
  if(kind==='command'){
    await verifyTarget(ui,p,true)
    // 已核过程序和参数，取图前收起原参数。不能借由剪贴板或进程外执行来证明命令身份。
    await p.evidence.locator('.actionArgs summary').click()
    assert.equal(await p.evidence.locator('.actionArgs[open]').count(),0)
  }else{
    assert.equal(kind,'undo')
    const fields=await p.evidence.locator('.actionField bdi').allTextContents()
    assert.ok(fields[0]===dirname(ui.paths.template)&&fields[1]==='导出模板.csv')
    const versions=await p.evidence.locator('.actionVersions dd').allTextContents()
    // 同一后态的反向补丁才能恢复原首行，不得覆盖任何备注或凭空新增测试命令。
    const hash=value=>createHash('sha256').update(value).digest('hex')
    assert.ok(equal(versions.slice(1,3),[hash(after),hash(prior)]))
    assert.ok(await p.evidence.locator('.actionPatch pre').textContent()==='@@ -1 +1 @@\n-姓名,房间,电话\n+姓名,电话,房间')
  }
  check()
}

/** 只通过原界面决定第一次拒测，不传许可、不手工插入后续申请。静置从新面板实际可见开始，排除抢在轮询前按批准。 */
async function decline(work){
  const {ui,key,p,next,check}=work
  const line=await p.evidence.locator('.actionReceiptId').innerText()
  assert.ok(/^实际回执 [a-f0-9]{8}$/i.test(line))
  work.receipt=line.slice(-8)
  await p.click('准备测试命令')
  await target(work,'command')
  work.command=await read(ui.page,key)
  assert.ok(work.command.approvalId!==work.original.approvalId&&work.command.stamp!==work.original.stamp)
  const data=await snapshot(ui,after,1,0,true)
  assert.ok(equal(data.动作.map(row=>[row.类型,row.状态]),[['写入','成功'],['测试','待授权']]))
  // 拒绝默认只保留原写入。另两组选定的新动作也仅限新申请，不能继承上一份批准。
  await p.click('拒绝')
  const select=p.dialog.getByRole('combobox',{name:'拒绝测试后',exact:true})
  assert.equal(await select.inputValue(),'')
  assert.ok(equal((await select.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value))).sort(),['','command','undo']))
  await p.dialog.getByLabel('拒绝原因',{exact:true}).fill(reason)
  if(next)await select.selectOption({value:next})
  assert.equal(await select.inputValue(),next)
  await capture(work,2)
  assert.ok(!work.closed&&equal(work.command,await read(ui.page,key)))
  check()
  await p.click('确认拒绝')
  await p.state(next||'command',next?'pending':'denied')
  const start=performance.now()
  await delay(1250)
  // 不抢点，也不延长原服务的总等待时限。原先已经结算或未收到完整新申请时不进入批准分支。
  work.span=Math.floor(performance.now()-start)
  assert.ok(work.span>=1200&&work.span<100000)
  await p.state(next||'command',next?'pending':'denied')
}

/** 只从原申请的核对号构造一次旧拒绝。返回必须是明确冲突，并核对当前新号、原决定、运行状态与计数都未变化。 */
export async function staleRefusal(page,key,old,follow){
  assert.ok(old.approvalId!==follow.approvalId&&old.stamp!==follow.stamp)
  const ok=await page.evaluate(async({target,approvalId,stamp})=>{
    const requestId=crypto.randomUUID()
    const result=await window.actionApproval({op:'decide',requestId,target,approvalId,stamp,allow:false,reason:''})
    return result.requestId===requestId&&result.error==='REVISION_CONFLICT'&&Object.keys(result).length===2
  },{target:key,approvalId:old.approvalId,stamp:old.stamp})
  assert.ok(ok)
}

/** 查看原拒绝标题、理由和旧号，不复用当前动作的回执。保留分支只有原拒绝卡，另两组必须查看历史后返回原待批。 */
async function history(work){
  const {next,p,command}=work
  if(next)await p.click('查看操作历史')
  const root=next?p.dialog.locator('details.actionHistory').filter({has:p.dialog.page().locator('[data-action-kind="command"]')}):p.dialog
  if(next){
    assert.equal(await root.count(),1)
    assert.ok(equal(await p.dialog.locator('footer button').allTextContents(),['返回任务']))
    await root.locator('summary').first().click()
  }
  // 拒绝只带状态记录和原理由，不产生实际执行结果。历史中还有原写入，故不可按整个弹窗查找回执数。
  const row=next?root.locator('[data-action-kind="command"][data-action-state="denied"]'):p.evidence
  await row.getByText('命令已拒绝，测试未运行。',{exact:true}).waitFor()
  await row.getByText('拒绝原因　'+reason,{exact:true}).waitFor()
  assert.ok((await row.locator('h4 small').innerText()).includes(command.approvalId.slice(0,8)))
  assert.equal(await row.locator('.actionReceiptId').count(),0)
  if(next)await p.click('返回当前操作')
  else{
    assert.ok(await p.dialog.locator('.actionPrior .actionPatch').isVisible())
    assert.ok(await p.dialog.locator('.actionPrior .actionPatch pre').textContent()==='@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话')
  }
}

/** 只有新申请已显示、仍有效、旧号被拒且完整历史一致，才单击其自己的批准按钮。未出现新申请的保留路线不进入此处。 */
async function followUp(work){
  const {ui,key,p,next,original,command,check}=work
  const follow=work.follow=await read(ui.page,key)
  assert.ok(!work.closed&&new Set([original.approvalId,command.approvalId,follow.approvalId]).size===3)
  await target(work,next)
  await auditRefusal(work,true)
  await capture(work,3)
  // 新号专用按钮不能在历史里出现。旧拒绝不能将尚未决定的新命令或反向申请一并拒绝。
  await staleRefusal(ui.page,key,command,follow)
  await history(work)
  await p.state(next,'pending')
  await auditRefusal(work,true)
  assert.ok(!work.closed&&equal(follow,await read(ui.page,key)))
  check()
  await p.click(next==='undo'?'仅批准本次撤销':'仅允许本次')
  await p.state(next,'succeeded')
  const id=await p.evidence.locator('.actionReceiptId').innerText()
  assert.ok(/^实际回执 [a-f0-9]{8}$/i.test(id))
  // 原命令拒绝始终保留。必须另有对应本次动作的独立回执和实际文件或宿主退出结果。
  if(next==='undo'){
    work.reversed=true
    await p.evidence.getByText('已按反向差异撤销本次写入。',{exact:true}).waitFor()
  }else{
    await p.evidence.getByText('程序已启动 · 退出码 0',{exact:true}).waitFor()
    await p.evidence.getByText('字段顺序正确',{exact:true}).waitFor()
    await ui.project.confirmed()
  }
  assert.ok((await read(ui.page,key)).approvalId===follow.approvalId)
  await history(work)
}

/** 在关闭前核对真实停止或开发完成、未启动复核和五个取证时点。同一原步骤的入口仍能读，不能靠提前断管制造停止。 */
async function verify(work){
  const {next,ui,p,images,output,check}=work
  if(next)await followUp(work)
  else{
    await history(work)
    assert.ok((await read(ui.page,work.key)).approvalId===work.command.approvalId)
    await capture(work,3)
  }
  // 重提成功后等待用户决定是否补样。此时只读账，不提供补样或挑战许可，直到原窗口正常关闭才允许 unused 结束。
  if(next!=='command')assert.ok((await work.terminal).result?.settled==='stopped')
  await auditRefusal(work,false)
  await p.state(next||'command',next?'succeeded':'denied')
  await capture(work,4)
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  const title=next==='command'?'开发已完成':next==='undo'?'已撤销并停止':'已拒绝并停止'
  await ui.page.getByRole('region',{name:'虚构项目提议',exact:true}).getByText(title,{exact:true}).waitFor()
  await auditRefusal(work,false)
  check()
  assert.ok(equal(ui.files,images)&&equal(readdirSync(output).sort(),[...images].sort()))
}

/** 只接受同一原生提议的完整收尾。命令成功另需原通道未用复核的结论；多一帧授权、断管或重发均失败。 */
export function refusalReport(mode,{span,origin,images},ending){
  const {label,width,next}=refusalMode(mode)
  const {frames,bytes}=origin,command=next==='command',undo=next==='undo',more=Number(!!next)
  const result=command?{frames,bytes,settled:'done',review:'unused'}:{frames,bytes,settled:'stopped'}
  assert.ok(equal(ending,{result})&&equal(images,refusalShots[mode].split(' ').map(n=>n+'.png')))
  const refusal=refusalFacts(mode,{场景:'T07',分支:label,宽度:width,写入:1,原命令拒绝:1,原命令领取:0,原命令回执:0,
    原拒绝可查:true,申请:2+more,决定记录:3+more,静置毫秒:span,新号待批:more,旧号拒绝冲突:more,新号批准:more,
    领取:1+more,实际回执:1+more,关联原写入:true,撤销:Number(undo),命令:Number(command),命令退出码:command?0:null,
    已写保留:!undo,备注保留:true,原尝试:command?'已完成':'已停止',保留占用:0,补样:0,复核:0,补发:0})
  const report={...result,refusal,images,extra:0}
  safeJson(report)
  return report
}

/** 普通实装一次启动、一份全新任务、一笔单题额度。停止分支先有结算，命令分支先有开发回执，再正常退出原工作区。 */
export async function refusalInstalled({mode,launch,control,stage}){
  const {width,next}=refusalMode(mode)
  const {runtime,output}=prepareDesk(control,stage)
  const images=refusalShots[mode].split(' ').map(name=>name+'.png')
  const raw=await launch({mode:'desk',runtime,deskProject:true})
  const watch=watchMainWindow(raw)
  let work
  try{
    const ui=await attach(raw,width)
    work={ui,raw,output,images,next,reason,p:panel(ui.page)}
    work.check=await protect(work,watch)
    await offer(work,control)
    await writeOnce(work)
    await decline(work)
    await verify(work)
  }finally{
    // 只在正常退出后收取原通道的空交接，不提前掐断等待、不送任何复核帧。失败同样不得重新启动。
    watch.end()
    try{await finishFiles(raw);confirmTrialExit(raw.child)}
    finally{raw.project?.close()}
  }
  return refusalReport(mode,work,await work.terminal)
}

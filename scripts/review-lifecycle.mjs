import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {attach} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {closeFlow,closeWitness} from './review-close.mjs'
import {allowExport,chooseExport,launchReview,ledger,proof,record} from './review-proof.mjs'
import {reviewPanel,reviewShot} from './review-window.mjs'
import {windowEvidence} from './window-evidence.mjs'

const trial=windowEvidence('变化与重开')
const {output}=trial

/** 透过实际窗口取得原任务的决定依据。只返回争用所需的当前版和本窗核对号，不把完整记录写进报告。 */
async function decision(page,target,op) {
  const seen=await page.evaluate(async({target,op})=>{
    const requestId=crypto.randomUUID()
    const reply=await window.reviewDelivery({op:'read',requestId,target})
    if (reply.requestId!==requestId||!reply.desk?.available.includes(op)) throw Error('原任务无此决定')
    return {stamp:reply.desk.stamp,edition:reply.desk.versions.at(-1).id}
  },{target,op})
  return {command:{target,op,stamp:seen.stamp,requestId:randomUUID()},edition:seen.edition}
}

/** 提交已读版本，保留原请求号以验证断线重放。真实服务返回的失败码和已保存状态分开核对。 */
async function send(page,command) {
  return page.evaluate(async cmd=>{
    const reply=await window.reviewDelivery(cmd)
    if (reply.requestId!==cmd.requestId) throw Error('交付回执请求不符')
    return reply.error??reply.desk?.versions.at(-1).stage
  },command)
}

/** 模拟用户在另一个仓库保存本批字段约定。只改本轮预置单链接普通文件，原件不符时拒绝覆盖。 */
function editSample(ui,before,after) {
  const path=ui.paths.agreement
  assert.ok(path===join(ui.root,'商城研发','服务','字段约定.csv')&&realpathSync.native(path)===path)
  const stat=lstatSync(path)
  assert.ok(stat.isFile()&&stat.nlink===1&&readFileSync(path,'utf8')===before)
  writeFileSync(path,after)
  assert.ok(readFileSync(path,'utf8')===after)
}

/** 非本页操作更新记录时，先确认原按钮已撤下。工作台须显式重新核对，不能自动延续决定。 */
async function notified(p,removed) {
  await p.dialog.getByRole('alert').filter({hasText:'交付记录已更新。请重新核对后再决定。'}).waitFor()
  await p.absent(removed)
  await button(p.dialog,'重新核对').waitFor()
}

/** 先形成有效的待验收版本，再让服务仓变化。即使用户恢复原字节，旧复核也不得自动恢复资格。 */
async function drift(ui,target) {
  const p=reviewPanel(ui.page,target)
  await p.open(0,undefined,'准备首版')
  await p.step('准备首版',1,'ready','模拟独立复核')
  await p.step('模拟独立复核',1,'reviewed','提交本版验收')
  await p.step('提交本版验收',1,'submitted','验收此版本')
  // 保存的是变化前本窗口真正读到的决定，用真实旧核对号提交，不能只依赖界面收起按钮。
  const prior=await decision(ui.page,target,'accept')
  const original='姓名,房间,电话\n',changed='姓名,电话,房间\n'
  editSample(ui,original,changed)
  assert.equal(await send(ui.page,prior.command),'REVISION_CONFLICT')
  await notified(p,'验收此版本')
  await reviewShot(ui,output,'变化撤回原决定')
  await p.step('重新核对',1,'stale','重新取证')
  await p.absent('提交本版验收','验收此版本','模拟独立复核')
  await reviewShot(ui,output,'服务仓变化待复测')
  // 服务不能静默改回外部变更。恢复由样本作者完成，测试脚本必须核对恢复前仍是外部保存的内容。
  editSample(ui,changed,original)
  await p.step('重新核对',1,'stale','重新取证')
  await p.step('重新取证',1,'testing','运行本版测试')
  await p.absent('提交本版验收','验收此版本','模拟独立复核')
  const now=(await ledger(ui)).导出.版本
  assert.deepEqual(now.map(v=>[v.版,v.阶段,!!v.测试,!!v.复核,!!v.决定]),[
    [1,'旧依据失效',true,true,false],[1,'未测试',false,false,false]])
  await reviewShot(ui,output,'原件恢复仍须复测')
  await p.step('运行本版测试',1,'ready','模拟独立复核')
  // 原因仍可回看，但完成复测后不应继续提示重复执行。
  await p.body.getByText(/重新取证原因.*字段约定/).waitFor()
  assert.doesNotMatch(await p.dialog.innerText(),/请重新测试列顺序/)
  await p.close()
  return prior
}

// 同一窗口两次提交当前交接，只有一次可以启动复核，原号重放不能新增回合。
async function race(ui,target,prior) {
  const {page}=ui,p=reviewPanel(page,target)
  await p.open(1,'ready','模拟独立复核')
  const left=await decision(page,target,'handoff')
  assert.notEqual(left.edition,prior.edition)
  // 两次决定使用不同请求号，避免把去重后的同号回执当作两次提交。
  const commands=[left.command,{...left.command,requestId:randomUUID()}]
  const replies=await Promise.all(commands.map(command=>send(page,command)))
  assert.deepEqual([...replies].sort(),['REVISION_CONFLICT','reviewed'])
  assert.equal(await send(page,commands[replies.indexOf('reviewed')]),'reviewed')
  // 收到服务变更后须主动重新核对当前版，旧凭据无权验收。
  await notified(p,'模拟独立复核')
  await reviewShot(ui,output,'重复决定后重新核对')
  await p.step('重新核对',1,'reviewed','提交本版验收')
  const current=(await ledger(ui)).导出
  assert.deepEqual([current.复核次数,current.尝试总数,current.未结束],[2,4,0])
  // 已取得新证据，先前版本的验收印记必须失效。
  await p.step('提交本版验收',1,'submitted','验收此版本')
  assert.equal(await send(page,prior.command),'REVISION_CONFLICT')
  await reviewShot(ui,output,'同版重提待验收')
  const next=await decision(page,target,'accept')
  assert.ok(next.edition===left.edition)
  await p.close()
  assert.equal(ui.app.windows().length,1)
  return next
}

/** 只重开本次已退出的新虚构包。检查核对号失效、旧记录保留且不起新会话，然后由用户单独验收。 */
async function resume(ui,target,previous) {
  await finishFiles(ui)
  assert.deepEqual(ui.errors,[])
  const app=await ui.reopen()
  try {
    const next=await attach({...ui,app},ui.width)
    next.files=ui.files
    await button(next.page,'导出服务').click()
    assert.equal(await send(next.page,previous.command),'REVISION_CONFLICT')
    const actual=await decision(next.page,target,'accept')
    assert.ok(actual.edition===previous.edition&&previous.command.stamp!==actual.command.stamp)
    const p=reviewPanel(next.page,target)
    await p.open(1,'submitted','验收此版本')
    await p.history(1,'stale')
    await reviewShot(next,output,'重开保留失效旧记录')
    await p.back()
    await p.state(1,'submitted','验收此版本')
    // 只点一次本版验收，重开和展开历史都没有自动作决定，也未产生新的测试和复核。
    const before=(await ledger(next)).导出
    assert.deepEqual(before.版本.map(v=>v.决定),[null,null])
    assert.equal(before.尝试总数,4)
    await p.step('验收此版本',1,'accepted')
    await reviewShot(next,output,'重开单独验收')
    await p.close()
    const result=await proof(next)
    assert.deepEqual(result.导出.版本.map(v=>[v.版,v.阶段,!!v.决定]),[[1,'旧依据失效',false],[1,'已验收',true]])
    assert.deepEqual([result.导出.尝试总数,result.导出.复核次数,result.导出.未结束],[4,2,0])
    assert.deepEqual(result.登录.版本.map(v=>[v.阶段,v.测试,v.复核]),[['未测试',null,null]])
    return result
  } finally {await finishFiles({app,profile:ui.profile})}
}

/** 每档用独立双仓和隔离服务。先实测重载中断，再检验同任务两次取证与原包重开，三档全部通过才写报告。 */
async function exercise(width) {
  const ui=await launchReview(width,{observe:[closeWitness()]})
  try {
    const {target,ref}=await chooseExport(ui)
    await allowExport(ui,ref)
    const 中断=await closeFlow(ui,target)
    const prior=await drift(ui,target)
    const next=await race(ui,target,prior)
    const result=await resume(ui,target,next)
    console.log(width+' 完成重载中断、两仓变化、单窗重复提交、重开和单独验收。')
    return {宽度:width,高度:900,中断,服务仓变化后原验收:'拒绝',恢复原件后:'另取证并复测',
      单窗:{提交:2,生效:1,冲突:1,同号重放未新增复核:true},
      重开:{旧核对号:'拒绝',保留原取证:true,自动验收:false},结果:result,截图:ui.files}
  } finally {if (ui.app.windows().length) await finishFiles(ui)}
}

const samples=[]
for (const width of [1440,1280,1024]) samples.push(await exercise(width))
record(trial,samples)

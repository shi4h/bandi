import assert from 'node:assert/strict'
import {windowEvidence} from './window-evidence.mjs'
import {button,sameLocation} from './home-check.mjs'
import {finishFiles} from './file-window.mjs'
import {openTrial,panel,locate,shot,read} from './auth-window.mjs'
import {prior,after,snapshot} from './auth-proof.mjs'

const preview=process.argv.includes('--preview')
const trial=preview?null:windowEvidence('三组决定')
const output=trial?.output

/** 初次进入只定位申请。手动预览不插入观察探针，不替用户作答，也不将预览过程输出到验证目录。 */
async function showPreview(ui) {
  await locate(ui)
  await panel(ui.page).open()
  const initial=await snapshot(ui,prior,0,0)
  assert.equal(initial.允许+initial.拒绝+initial.回执,0)
  console.log('已定位虚构导出任务的待审批补丁。仅本次新建的前端模板可写，测试与撤销需分别许可。')
  if (!process.argv.includes('--check-preview')) await ui.app.waitForEvent('close',{timeout:0})
}

/** 仿造引擎建议、自由动作和回执均不被本机业务桥接纳。按回车与关面板都不能代表同意。 */
async function readonly(ui,key) {
  const {page}=ui,p=panel(page)
  const old=await read(page,key)
  const denied=await page.evaluate(async({target,old})=>{
    const decision={op:'decide',allow:true,reason:'',target,...old}
    const requests=[{op:'request_action',engine:'Codex'},{op:'action_result',engine:'Antigravity'},
      {op:'send',body:'模拟外发意图'},{...decision,program:'模拟程序'},{...decision,args:[]},{...decision,path:'别的文件'}]
    return Promise.all(requests.map(async raw=>(await window.actionApproval({...raw,requestId:crypto.randomUUID()})).error))
  },{target:key,old})
  assert.deepEqual(denied,Array(6).fill('INVALID_REQUEST'))
  await button(p.dialog,'仅允许本次').focus()
  await page.keyboard.press('Enter')
  await p.state('write','pending')
  await p.click('返回任务')
  await p.open()
  assert.deepEqual(await read(page,key),old)
  return denied.length
}

/** 展开真实程序和全部参数。只核验按钮与文字，不触碰系统剪贴板或用户手动终端。 */
async function command(ui) {
  const p=panel(ui.page)
  await p.click('准备测试命令')
  await p.state('command','pending')
  await p.dialog.locator('.actionArgs summary').click()
  const args=await p.dialog.locator('.actionArgs li code').allTextContents()
  assert.equal(args.length,4)
  assert.deepEqual(args.slice(0,3).map(arg=>JSON.parse(arg)),['--permission','--input-type=commonjs','-e'])
  assert.ok(args[3].includes('姓名,房间,电话'))
  assert.ok(await button(p.dialog,'复制程序和参数').isVisible())
  assert.equal(await p.dialog.locator('.actionPrior').count(),1)
}

/** 两份成功记录需有不同的回执。历史没有决定入口，查看不会恢复许可或重启测试。 */
async function history(ui) {
  const p=panel(ui.page)
  await p.click('查看操作历史')
  await p.dialog.locator('.actionHistory summary').first().click()
  const row=p.dialog.locator('.actionHistory .actionEvidence').first()
  await row.locator('.actionReceiptId').waitFor()
  assert.equal(await p.dialog.getByRole('button',{name:/允许|拒绝|批准|重提/}).count(),0)
  assert.equal(await row.getAttribute('data-action-kind'),'write')
  await shot(ui,output,'原写入回执')
  await p.click('返回当前操作')
  await p.state('command','succeeded')
}

/** 写入和测试之间单独留存账本，不能用原差异或允许决定推测命令已经运行。 */
async function decide(ui,scenario,key) {
  const p=panel(ui.page)
  if (scenario==='拒绝写入') {
    await p.refuse('write','保留现有字段顺序')
    await p.dialog.getByText('写入已拒绝，文件未修改。').waitFor()
    assert.equal(await button(p.dialog,'准备测试命令').count(),0)
    return snapshot(ui,prior,0,0)
  }
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  const write=await snapshot(ui,after,1,0)
  assert.equal(write.回执,1)
  if (scenario==='分别允许') await shot(ui,output,'仅写入')
  await command(ui)
  const pending=await snapshot(ui,after,1,0)
  assert.equal(pending.动作[1].状态,'待授权')
  assert.equal(pending.允许,1)
  if (scenario==='拒绝命令') {
    await shot(ui,output,'测试命令')
    await p.refuse('command','先保留写入，不运行本次测试')
    await p.dialog.getByText('命令已拒绝，测试未运行。').waitFor()
    assert.ok(await p.dialog.locator('.actionPrior .actionPatch').isVisible())
    return snapshot(ui,after,1,0)
  }
  const commandId=await read(ui.page,key)
  await p.click('仅允许本次')
  await p.state('command','succeeded')
  await p.evidence.getByText('字段顺序正确',{exact:true}).waitFor()
  assert.equal((await read(ui.page,key)).approvalId,commandId.approvalId)
  await history(ui)
  const result=await snapshot(ui,after,1,1)
  assert.equal(result.动作[1].退出码,0)
  assert.equal(result.动作[1].结果,'字段顺序正确')
  return result
}

/** 只撤下已离开项目的窗口核对权。总览不能答复，返回同一请求仍要取得新的本窗印记。 */
async function switchBack(ui,key) {
  const {page}=ui,p=panel(page)
  const old=await read(page,key)
  await p.click('返回任务')
  await button(page,'返回总览').click()
  const line=page.locator('[data-inbox-key]').first()
  await button(line,'查看原项').waitFor()
  const errors=await page.evaluate(async({target,old})=>{
    const read=await window.actionApproval({op:'read',target,requestId:crypto.randomUUID()})
    const answer=await window.actionApproval({op:'decide',target,...old,allow:true,reason:'',requestId:crypto.randomUUID()})
    return [read.error,answer.error]
  },{target:key,old})
  assert.deepEqual(errors,['SCOPE_DENIED','SCOPE_DENIED'])
  await button(line,'查看原项').click()
  await p.open()
  const current=await read(page,key)
  assert.notEqual(current.stamp,old.stamp)
  assert.equal(current.approvalId,old.approvalId)
  assert.equal(ui.app.windows().length,1)
}

/** 三种决定分别建立等价的全新虚构库，逐字节核对模板及未归属用户改动，不复用上一轮操作或回执。 */
async function exercise(width,scenario) {
  const ui=await openTrial(width,preview?'预览':'记录')
  try {
    if (preview) return await showPreview(ui)
    const {page,app}=ui,p=panel(page)
    const {key,ref}=await locate(ui)
    if (scenario==='拒绝写入') await shot(ui,output,'原步骤')
    await p.open()
    assert.equal(await p.dialog.locator('.actionPatch pre').textContent(),'@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话')
    const rejected=await readonly(ui,key)
    await switchBack(ui,key)
    if (scenario==='拒绝写入') await shot(ui,output,'写入申请')
    const baseline=await snapshot(ui,prior,0,0)
    assert.deepEqual(baseline.动作.map(row=>row.状态),['待授权'])
    assert.equal(baseline.允许+baseline.拒绝+baseline.已领取,0)
    const result=await decide(ui,scenario,key)
    const answers={'拒绝写入':[0,1],'拒绝命令':[1,1],'分别允许':[2,0]}
    assert.deepEqual([result.允许,result.拒绝],answers[scenario])
    assert.equal(result.允许,result.回执)
    assert.equal(result.已领取,result.回执)
    // 原待办在两次查看时均已失效。核对回执不会让已拒绝的申请重新出现，也不能单击跳到另一份请求。
    await sameLocation(page,ref,'expired')
    await shot(ui,output,scenario)
    await p.click('返回任务')
    const step=page.locator('.taskSteps [data-work-id="'+key.stepId+'"]')
    const summary={'拒绝写入':'已拒绝写入','拒绝命令':'已拒绝命令','分别允许':'命令成功'}
    // 成功说明与申请人一行都可能含“命令成功”。只核对原操作申请人，避免把解释性文案当作身份。
    await step.getByText('操作申请人　小林 · '+summary[scenario],{exact:true}).waitFor()
    assert.equal(app.windows().length,1)
    assert.deepEqual(ui.errors,[])
    console.log(width+' '+scenario+'，写入 '+result.写入+' 次，命令 '+result.命令启动+' 次，回执 '+result.回执+' 份')
    return {宽度:width,高度:900,决定:scenario,窗口:1,非法意图被拒绝:rejected,回车与重开未授权:true,返回总览后原印记无效:true,
      原总览申请失效:true,基线:baseline,结果:result,截图:ui.files}
  } finally {await finishFiles(ui)}
}

if (preview) await exercise(1280,'预览')
else {
  const samples=[]
  for (const width of [1440,1280,1024]) {
    for (const scenario of ['拒绝写入','拒绝命令','分别允许']) samples.push(await exercise(width,scenario))
  }
  const record={记录时间:new Date().toISOString(),范围:'独立虚构项目与本机工作台，实际定点写入和固定校验程序',样本:samples}
  trial.finish(record,samples)
}

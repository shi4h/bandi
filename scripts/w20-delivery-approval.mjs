import assert from 'node:assert/strict'
import {closeSync,fstatSync,fsyncSync,openSync,readSync,writeSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {after,prior,snapshot} from './auth-proof.mjs'
import {locate,panel,read} from './auth-window.mjs'
import {button,sameLocation} from './home-check.mjs'
import {checkProjectFiles,verifyTarget} from './project-window.mjs'
import {cancel} from './recovery-exit.mjs'
import {expected,identity} from './w20-project-originals.mjs'

/** 向同一申请重交旧决定。独立请求号避开传输去重，返回业务冲突或批准状态，绝不允许断线代替业务拒绝。 */
export async function decide(page,target,previous) {
  return page.evaluate(async payload=>{
    const requestId=crypto.randomUUID()
    const reply=await window.actionApproval({op:'decide',requestId,...payload,allow:true,reason:''})
    if(reply.requestId!==requestId)throw Error('操作回报不匹配')
    return reply.error??reply.desk.entries.at(-1).state
  },{target,...previous})
}

/** 同一印记从两个独立请求争用单次许可。只接受一次批准和一次业务冲突，最终物理效果另归账核对。 */
async function twice(page,key,previous) {
  const results=await Promise.all([decide(page,key,previous),decide(page,key,previous)])
  assert.deepEqual(results.sort(),['REVISION_CONFLICT','approved'])
}

/** 本轮合成提议仅能生成待批写入。通过总览定位，关面板、再开、取消退出均不得修改原申请。 */
export async function pending(ui) {
  const {page}=ui,p=panel(page)
  await page.reload()
  const {key,ref}=await locate(ui)
  await p.open()
  await verifyTarget(ui,p,false)
  const first=await read(page,key)
  // 关闭面板不等于撤销或准许。原待办和核对号保持有效，系统关闭提示必须分别列出两个风险。
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  await sameLocation(page,ref,'live')
  await p.open()
  const prompt=await cancel(ui)
  assert.deepEqual([prompt.defaultId,prompt.cancelId,prompt.buttons],[0,0,['取消','仍然退出']])
  assert.match(prompt.message,/1 个任务回合.*1 项操作/)
  assert.match(prompt.detail,/操作 · 待授权 1.*已批准待结果 0/)
  // 必须复读真实账本，不能凭弹窗仍在就认定未执行。
  assert.deepEqual(await read(page,key),first)
  const baseline=await snapshot(ui,prior,0,0,true)
  assert.deepEqual([baseline.允许,baseline.拒绝,baseline.已领取,baseline.回执],[0,0,0,0])
  assert.deepEqual(baseline.动作.map(row=>[row.类型,row.状态]),[['写入','待授权']])
  return {key,ref,first,p}
}

/** 写入和测试分别决定。race 触发独立请求竞争，可选 observe 在写入结算后核对原号。新许可核验后只回传命令印记。 */
export async function command(ui,{key,p,first,ref},race=false,observe) {
  if(race)await twice(ui.page,key,first)
  else await p.click('仅允许本次')
  await p.state('write','succeeded')
  await sameLocation(ui.page,ref,'expired')
  // 正向写入完成才允许查看命令。旧总览和原印记均不能成为测试授权。
  const write=await snapshot(ui,after,1,0,true)
  assert.deepEqual([write.允许,write.已领取,write.回执],[1,1,1])
  assert.equal(await decide(ui.page,key,first),'REVISION_CONFLICT')
  // 两次新号竞争不能证实原号重复点击。仅实装拒测组在本次写入已终结、尚无命令许可时重读。
  if(observe)await observe(ui,{key,first})
  await p.click('准备测试命令')
  await p.state('command','pending')
  await verifyTarget(ui,p,true)
  const approval=await read(ui.page,key)
  assert.notEqual(approval.approvalId,first.approvalId)
  const next=await snapshot(ui,after,1,0,true)
  assert.deepEqual(next.动作.map(row=>row.状态),['成功','待授权'])
  return approval
}

/** writeOnly 在写入前即拒绝。拒测时可用 observe 核对已完成的写入，返回原结算计数，不撤销或复核。 */
export async function reject(ui,host,stage,writeOnly,observe) {
  const {key,p,first,ref}=stage
  let approval=first
  if(writeOnly){
    await p.refuse('write','保留原字段顺序')
    await p.evidence.getByText('写入已拒绝，文件未修改。',{exact:true}).waitFor()
    assert.equal(await button(p.dialog,'准备测试命令').count(),0)
  }else{
    // 双击审批只计一次写入。拒绝命令时界面必须还可直接看到真实差异。
    approval=await command(ui,stage,true,observe)
    await p.refuse('command','保留写入，暂不运行本次测试')
    await p.evidence.getByText('命令已拒绝，测试未运行。',{exact:true}).waitFor()
    const patch=p.dialog.locator('.actionPrior .actionPatch pre')
    assert.ok(await patch.isVisible())
    assert.equal(await patch.textContent(),'@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话')
  }
  // 过期按钮、旧待办和同一决定重传都不能再取得执行权。
  await sameLocation(ui.page,ref,'expired')
  assert.equal(await decide(ui.page,key,approval),'REVISION_CONFLICT')
  assert.equal(await p.evidence.locator('.actionReceiptId').count(),0)
  const writes=Number(!writeOnly)
  const result=await snapshot(ui,writes?after:prior,writes,0,true)
  assert.deepEqual([result.允许,result.拒绝,result.已领取,result.回执],[writes,1,writes,writes])
  assert.deepEqual(result.动作.map(row=>row.状态),writes?['成功','已拒绝']:['已拒绝'])
  // 由服务根据原件和决定结算，不从界面推断停止状态。
  host.write({verify:true})
  assert.deepEqual(await host.read(),{settled:'stopped'})
  return {写入:writes,命令:0,拒绝:1,回执:writes,结算:'stopped',旧待办失效:true,重交冲突:true,并发批准请求:writes*2}
}

const edit='后续,使用者,编辑\n'

/** 只绑定本批独占双仓原件。返回分阶段追加固定虚构行的操作，不能读其他工作区或接受调用方指定的任意正文。 */
export function bindEdits(ui) {
  const {root}=ui,home=join(root,'商城研发'),profile=join(root,'profile'),database=join(profile,'bandi-p3-review.sqlite')
  const front=join(home,'前端'),service=join(home,'服务')
  const template=join(front,'导出模板.csv'),agreement=join(service,'字段约定.csv')
  assert.ok(dirname(root)===tmpdir()&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  /** 每次核对初次锁定的路径、卷、文件号和创建时间。仅同名或移走后改写入口都不能接替本轮位置。 */
  function anchors(){
    assert.ok(ui.projectDelivery===true&&ui.root===root&&ui.profile===profile&&ui.database===database)
    assert.ok(ui.paths.template===template&&ui.paths.agreement===agreement)
    return {dirs:[root,profile,home,front,service].map(dir=>identity(dir)),
      template:identity(template,true),agreement:identity(agreement,true),database:identity(database,true)}
  }
  const base=anchors()
  /** 只读本次固定短原件逐字核对，检验后端不变并拒绝链接、替换和意外编辑。 */
  function verify(text){
    assert.ok(isDeepStrictEqual(anchors(),base))
    expected(template,text,base.template)
    expected(agreement,'姓名,房间,电话\n',base.agreement)
    assert.ok(isDeepStrictEqual(anchors(),base))
  }
  verify(prior)
  let stage=0
  /** 首次用于写前漂移，第二次必须已由应用写入成功。原写入、额外编辑和反向操作不能相互代替。 */
  function amend(){
    assert.ok(stage<2)
    const text=stage===0?prior:after+edit
    verify(text)
    // 按路径追加曾在核对后目标被移走时新建同名文件。仅打开既有原件，并把读取、复核和写入固定在同一可写句柄。
    const fd=openSync(template,'r+')
    try{
      const bytes=Buffer.from(text),held=Buffer.alloc(bytes.length),part=Buffer.from(edit)
      const first=fstatSync(fd,{bigint:true})
      assert.ok(first.isFile()&&first.nlink===1n&&first.size===BigInt(bytes.length))
      assert.ok(isDeepStrictEqual([first.dev,first.ino,first.birthtimeNs],base.template))
      // 读取前先核身份，写入前再核物理对象和完整内容。若短写或后态不符，停止本批，不补写或回滚。
      assert.ok(readSync(fd,held,0,held.length,0)===held.length&&held.equals(bytes))
      verify(text)
      const now=fstatSync(fd,{bigint:true})
      assert.ok(now.size===first.size&&now.nlink===1n&&now.mtimeNs===first.mtimeNs&&now.ctimeNs===first.ctimeNs)
      stage++
      assert.equal(writeSync(fd,part,0,part.length,held.length),part.length)
      fsyncSync(fd)
    }finally{closeSync(fd)}
    verify(text+edit)
  }
  return amend
}

/** 预览后模拟两次不同时间的编辑。重提要取得新编号，可选 observe 仅核实本次新申请，撤销前的编辑也必须阻止覆盖。 */
export async function drift(ui,output,{key,p,first,ref},observe) {
  checkProjectFiles(ui,output,true)
  const amend=bindEdits(ui)
  amend()
  assert.equal(await decide(ui.page,key,first),'REVISION_CONFLICT')
  await p.state('write','expired')
  await sameLocation(ui.page,ref,'expired')
  assert.equal((await snapshot(ui,prior+edit,0,0,true)).允许,0)
  // 仅在用户重新要求并看到新许可后接受新基线。旧审批号即使文件名相同也不再有效。
  await p.click('申请本次写入')
  await p.state('write','pending')
  const next=await read(ui.page,key)
  assert.notEqual(next.approvalId,first.approvalId)
  // 实传组在批准前记录新基线，核对期间如果申请有变不能点到后来的许可。合成组不新增截图或改变原决定。
  if(observe){
    await observe({before:prior+edit,expected:after+edit})
    assert.ok(isDeepStrictEqual(await read(ui.page,key),next))
  }
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  await p.click('预览反向差异')
  await p.state('undo','pending')
  const reverse=await read(ui.page,key)
  // 不触碰首行，只核查其他行改变后旧反向差异失效。
  checkProjectFiles(ui,output,true)
  amend()
  assert.equal(await decide(ui.page,key,reverse),'REVISION_CONFLICT')
  await p.state('undo','expired')
  assert.equal(await button(p.dialog,'预览反向差异').count(),0)
  const data=await snapshot(ui,after+edit+edit,1,0,true)
  assert.deepEqual(data.动作.map(row=>row.状态),['已失效','成功','已失效'])
  assert.deepEqual([data.允许,data.已领取,data.回执],[1,1,1])
  return {写入:1,命令:0,失效:2,重提新许可:true,后续编辑保留:2}
}

/** 独立请求反向操作并校验原操作、决定时间、两份不同回执。只从原步骤核对关联，禁止记录编号和正文。 */
export async function undo(ui,{key,p,first}) {
  await twice(ui.page,key,first)
  await p.state('write','succeeded')
  await p.click('预览反向差异')
  await p.state('undo','pending')
  const reverse=await read(ui.page,key)
  assert.notEqual(reverse.approvalId,first.approvalId)
  assert.equal(await p.evidence.locator('.actionPatch pre').textContent(),'@@ -1 +1 @@\n-姓名,房间,电话\n+姓名,电话,房间')
  // 正向写入批准绝不能兼作撤销批准。真实独立反向许可同样经受重复提交测试。
  assert.equal((await snapshot(ui,after,1,0,true)).回执,1)
  assert.equal(await decide(ui.page,key,first),'REVISION_CONFLICT')
  await twice(ui.page,key,reverse)
  await p.state('undo','succeeded')
  const data=await snapshot(ui,prior,2,0,true)
  assert.deepEqual([data.允许,data.已领取,data.回执],[2,2,2])
  assert.deepEqual(data.动作.map(row=>[row.类型,row.状态]),[['写入','成功'],['撤销','成功']])
  // 原件恢复仍需保留两个不可合并的历史动作、先后时间与原写入回执。
  const linked=await ui.page.evaluate(async target=>{
    const requestId=crypto.randomUUID()
    const {desk,requestId:id}=await window.actionApproval({op:'read',requestId,target})
    if(requestId!==id||desk?.entries.length!==2)return false
    const [base,undo]=desk.entries
    return undo.originalId===base.approvalId&&undo.originalReceiptId===base.receiptId&&
      base.receiptId!==undo.receiptId&&!!base.finishedAt&&base.finishedAt<=undo.createdAt&&!!undo.finishedAt
  },key)
  assert.equal(linked,true)
  return {写入:2,命令:0,回执:2,独立反向许可:true,原操作及时间可查:true,原备注保留:true,并发批准请求:4}
}

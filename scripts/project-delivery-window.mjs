import assert from 'node:assert/strict'
import {closeSync,fstatSync,lstatSync,openSync,readFileSync,writeFileSync,writeSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {after,calls,facts} from './auth-proof.mjs'
import {button} from './home-check.mjs'
import {checkProjectFiles,claimDelivery,deliveryStages,driftStages} from './project-window.mjs'
import {ledger,proof} from './review-proof.mjs'
import {reviewPanel,reviewShot} from './review-window.mjs'

const handoff='交给 Antigravity 复核'
const notice='用本机已登录的 Antigravity 只读复核下列虚构内容。无工具、无目录授权，可能计费。未提供系统级隔离。'
const conclusion='Antigravity 已独立核对列顺序与空房间号用例。'
const agreement='姓名,房间,电话\n',changedAgreement='姓名,电话,房间\n'
const example='姓名,房间,电话\n小禾,,示例号码\n'
const observations=['字段顺序正确','房间列保留空值，电话仍在第三列']

/** 核对本包原件和实际操作数。added 只在退回后成立，changed 只在本人另存服务约定后成立。 */
function originals({ui,output},added,changed=false) {
  checkProjectFiles(ui,output,true)
  assert.ok(readFileSync(ui.paths.template,'utf8')===after&&readFileSync(ui.paths.agreement,'utf8')===(changed?changedAgreement:agreement))
  assert.deepEqual(calls(ui),{写入:1,命令启动:1,命令正常退出:1})
  const file=join(dirname(ui.paths.template),'空房间号用例.csv')
  // 文件原本不存在。确认退回后独占写入，之后只核对同一普通文件，不覆盖新的同名内容。
  const info=lstatSync(file,{throwIfNoEntry:false})
  if(added)assert.ok(info?.isFile()&&info.nlink===1&&readFileSync(file,'utf8')===example)
  else assert.ok(!info)
  return file
}

/** 只截本批选中的交付阶段。变更核验不重复保存普通版的五张前置图，两条路径沿用同一脱敏与布局检查。 */
async function capture({ui,output,stages},stage) {
  if(!stages.includes(stage))return
  const label='双仓交付-'+stage
  assert.ok(ui.app.windows().length===1&&ui.app.windows()[0]===ui.page)
  assert.ok(!lstatSync(join(output,label+'-'+ui.width+'.png'),{throwIfNoEntry:false}))
  await reviewShot(ui,output,label)
}

/** 从窗口逐字核对指定交接内容与排除范围。不得用仅列出文件名或不含后端对照的旧版替代当前版。 */
async function inputs(p,second) {
  const files=p.body.locator('.deliveryFile')
  const expected=['前端 / 导出模板.csv','服务 / 字段约定.csv']
  const values=['@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话','姓名,房间,电话']
  // 空值用例是退回后的单独交付物，须归属于前端基线，排列在服务对照之前。
  if(second) {
    expected.splice(1,0,'前端 / 空房间号用例.csv')
    values.splice(1,0,example)
  }
  // 具体版本、差异和排除项在原窗口内比较，失败时不把原文或文件路径抄入控制器。
  const headings=await files.locator('summary').allTextContents()
  assert.ok(headings.length===expected.length&&headings.every((line,i)=>line.split('　')[0]===expected[i]&&
    /基线 [a-f0-9]{10} · 检出 [a-f0-9]{8}/.test(line)))
  assert.ok(JSON.stringify(await files.locator('pre').allTextContents())===JSON.stringify(values))
  // 交接清单可以在本机展示基线，排除说明必须明确外部收件不包含基线、路径、审批和原会话。
  const scope=await p.body.locator('[aria-label="复核范围"] .deliveryPair').innerText()
  for(const item of ['开发会话、终端、其他项目','用户备注、未选文件与其他工作区改动','两仓位置、基线、文件标识和审批记录'])
    assert.ok(scope.includes(item))
  assert.ok(!/用户备注,保持,原样|未暂存甲|虚构外部历史|样本标记-/.test(await p.body.textContent()))
  await p.absent('模拟独立复核')
}

/** 首版只核对原批准回执并退回两条固定意见。交付人与独立复核人不互换，首版没有外发、复核或验收。 */
async function firstEdition(context) {
  const {ui,p}=context
  originals(context,false)
  await p.open(0,undefined,'准备首版')
  await p.step('准备首版',1,'ready','退回修改')
  await inputs(p,false)
  await p.absent(handoff,'提交本版验收','验收此版本')
  // W16 普通退回允许填写自由文本。专用包只接受两条确定意见，出现文本框即停止。
  await p.click('退回修改')
  const box=p.dialog.locator('.deliveryReturn')
  assert.equal(await box.getByRole('textbox').count(),0)
  assert.deepEqual(await box.locator('p:not(.small)').allTextContents(),['01　核对电话与房间列顺序。','02　补充房间号为空的测试。'])
  await capture(context,deliveryStages[0])
  // 仅进入退回草稿不会改变交付状态，必须经本人确认并看到原任务的新入口。
  await p.step('确认退回',1,'returned','准备新版')
  // 在补测文件出现前读取第一版实际落账，避免先有用例再宣称用户要求补测。
  const {导出:first}=await ledger(ui)
  assert.deepEqual(first.决定.map(row=>row.动作),['准备','退回'])
  assert.deepEqual([first.版本.length,first.复核次数,first.尝试总数,first.未结束],[1,0,1,0])
  const [row]=first.版本
  assert.deepEqual([row.阶段,row.测试项,row.复核,row.提交],['已退回',1,null,null])
  // 首次回执关联不完整时不得靠补入新用例掩盖原执行事实缺失。
  assert.ok(row.原操作?.原写入回执及后态一致&&row.尝试绑定&&row.决定)
  writeFileSync(originals(context,false),example,{flag:'wx'})
}

/** 本机独立补测核实两项观察，未取得第二版绑定的两项真实测试结果前不允许触达复核连接。 */
async function prepareReview(context) {
  const {p,ui}=context
  originals(context,true)
  await p.step('准备新版',2,'testing','运行本版测试')
  await inputs(p,true)
  await p.absent(handoff,'提交本版验收','验收此版本','核对意见 01','核对意见 02')
  // 用例已经加入不代表运行过测试。此时两项意见都应待核对。
  assert.equal(await p.body.locator('.opinions details[open]').count(),2)
  await capture(context,deliveryStages[1])
  await p.step('运行本版测试',2,'ready',handoff)
  await p.absent('模拟独立复核','提交本版验收','核对意见 01','核对意见 02')
  // 外部复核前复查窗口与封存记录，首版固定命令不能代替本版的两项测试。
  const {导出:current}=await ledger(ui)
  const row=current.版本[1]
  assert.deepEqual([current.尝试总数,current.复核次数,current.未结束],[2,0,0])
  assert.deepEqual([row.版,row.测试来源,row.测试项,row.尝试绑定,row.复核],[2,'本机内存用例',2,true,null])
  assert.deepEqual(row.测试观察,observations.map(观察=>({通过:true,观察})))
  // 优先截取本版两项实际观察，避免只看见折叠的文件名和首版意见。
  await p.body.locator('.deliveryChecks').scrollIntoViewIfNeeded()
  await capture(context,deliveryStages[2])
}

/** 固定头部须完整提示真实执行者、费用与权限边界。正文滚到最末也要可见，不能把滚出视野的正文提示当作通过。 */
async function checkNotice(p) {
  const header=p.dialog.locator('header .deliveryNotice')
  assert.ok(await header.isVisible()&&(await header.innerText())===notice)
  // 先记录正文滚动位置再做现场比对，保护下一步要核对的测试行和交接按钮位置。
  const fixed=await header.evaluate(node=>{
    const body=node.closest('.deliveryReview').querySelector('.deliveryBody')
    const saved=body.scrollTop
    try {
      body.scrollTop=0
      const initial=node.getBoundingClientRect()
      body.scrollTop=body.scrollHeight
      const end=node.getBoundingClientRect()
      // 不仅要求节点可见，还要验证全文上下边缘未被同层滚动区挡住。
      return end.top===initial.top&&end.top>=0&&end.bottom<=body.getBoundingClientRect().top&&
        end.left>=0&&end.right<=innerWidth&&end.bottom<=innerHeight&&node.scrollHeight<=node.clientHeight+1
    } finally {body.scrollTop=saved}
  })
  assert.ok(fixed,'滚动后真实交接提示不完整')
}

/** 查验真实独立结论和可展开的收件范围。旧测试仍可查看，但不能把核对进度写死在复核结论里。 */
async function showReceipt(p) {
  const title=p.body.getByText('Antigravity 独立复核 · 通过',{exact:true})
  assert.ok(await title.isVisible()&&await p.body.getByText(conclusion,{exact:true}).isVisible())
  assert.ok(!(await p.body.textContent()).includes('尚待本人逐项核对'))
  // 重新核对可能保留原详情展开状态，只展开一次，避免反向收起实际收件证据。
  const details=p.body.getByText('查看实际复核内容',{exact:true})
  if(!await details.evaluate(node=>node.closest('details').open))await details.click()
  await title.scrollIntoViewIfNeeded()
}

/** 控制器只接收这一项原生交接。界面点击与宿主等待同时发生，拒绝、异常或超时一律不重发。 */
async function requestReview(context,review,original) {
  const {p}=context
  originals(context,true)
  await inputs(p,true)
  const action=button(p.dialog,handoff)
  assert.ok(await action.isEnabled())
  // 只在明确提示实际执行者、目录和系统限制之后交接。控制器自行管理对端资格，不在此读取任何配置。
  await checkNotice(p)
  original()
  await Promise.all([review(),action.click()])
  // 主进程允许专用交接等待 110 秒。仅此处留额外渲染时间，其他页面操作仍采用原短超时。
  const receipt=p.body.getByText('Antigravity 独立复核 · 通过',{exact:true})
  await receipt.or(p.dialog.getByRole('alert')).first().waitFor({timeout:120_000})
  await p.state(2,'reviewed','核对意见 01')
  await p.absent('模拟独立复核','提交本版验收','验收此版本')
  // 展示本人将要核对的实际收件与未验证范围，不把原生会话的内部标识传给归档。
  await showReceipt(p)
  await capture(context,deliveryStages[3])
}

/** 两项意见分别核对，只剩一项未核也不许提交。返回实际待验收记录，供验收或原件变化后对照。 */
async function submit(context) {
  const {p,ui}=context
  await p.step('核对意见 01',2,'reviewed','核对意见 02')
  await p.absent('提交本版验收','验收此版本')
  assert.deepEqual((await ledger(ui)).导出.版本[1].意见核对,['01'])
  await p.step('核对意见 02',2,'reviewed','提交本版验收')
  // 收件回执通过后，分别核对用户明确提交和验收前的两个独立状态。
  await p.step('提交本版验收',2,'submitted','验收此版本')
  const {导出:task}=await proof(ui)
  const pending=task.版本[1]
  assert.ok(pending.提交&&!pending.决定)
  assert.deepEqual(pending.意见核对,['01','02'])
  // 本人核对完成后，独立结论仍只描述实际收件，不能误报尚有两项未核对。
  assert.ok(await p.body.getByText(conclusion,{exact:true}).isVisible())
  await capture(context,deliveryStages[4])
  return task
}

/** 仅在原件和两次测试仍匹配时点击验收。原决定不能再用，关闭弹窗后仍应回到同一任务。 */
async function accept(context) {
  const {p}=context
  originals(context,true)
  await p.step('验收此版本',2,'accepted')
  assert.ok(await p.body.getByText(conclusion,{exact:true}).isVisible())
  await p.absent('验收此版本','退回修改','提交本版验收','模拟独立复核',handoff)
  // 末尾显示提交和验收两个时间，不能只截到首屏的复核通过字样。
  await p.body.locator('.deliverySection.small').scrollIntoViewIfNeeded()
  await capture(context,deliveryStages[5])
}

/** 仅在验收前模拟用户另存本次虚构服务约定。锁定原件身份、单链接和原字节，不创建、截断或恢复文件。 */
function editAgreement(context) {
  originals(context,true)
  const file=context.ui.paths.agreement
  const original=lstatSync(file,{bigint:true})
  const fd=openSync(file,'r+')
  try {
    // 以同一打开句柄读写，路径临时换链或原件已被其他人修改时不能借用现场改写其他内容。
    const current=fstatSync(fd,{bigint:true})
    assert.ok(current.isFile()&&current.nlink===1n&&current.ino===original.ino&&current.dev===original.dev)
    assert.ok(readFileSync(fd,'utf8')===agreement)
    const bytes=Buffer.from(changedAgreement)
    // 两份约定只有列顺序不同。限定等长且从头写，不允许补写、部分成功或自动重试。
    assert.equal(current.size,BigInt(bytes.length))
    assert.equal(writeSync(fd,bytes,0,bytes.length,0),bytes.length)
  } finally {closeSync(fd)}
  originals(context,true,true)
}

/** 对已经提交的本版先改服务约定再点原验收。原操作必须明确失败，重新核对只能查看旧记录。 */
async function rejectChanged(context) {
  const {p}=context
  assert.ok(await button(p.dialog,'验收此版本').isEnabled())
  editAgreement(context)
  await p.click('验收此版本')
  // 变更通知和决定回包可能先后到达。两者都必须明确要求本人重新核对，不接受离线或结果未知。
  const alert=p.dialog.getByRole('alert').first()
  await alert.waitFor()
  assert.ok(['分工或交付版本已变化，请重新核对原任务。','交付记录已更新。请重新核对后再决定。'].includes(await alert.innerText()))
  await p.absent('验收此版本','提交本版验收','退回修改',handoff)
  await capture(context,driftStages[0])
  // 本次许可只覆盖已失效的二版。不能自动补发、重做测试、回滚用户保存的文件或放开新决定。
  await p.step('重新核对',2,'stale')
  assert.deepEqual(await p.dialog.locator('footer button').allTextContents(),['返回任务','重新核对'])
  await p.absent('核对意见 01','核对意见 02','重新取证','运行本版测试','模拟独立复核',handoff)
  const notice=p.dialog.locator('header .deliveryNotice')
  assert.equal(await notice.innerText(),'原件或基线已变化。旧回执只对应原版，继续核对需新建隔离试验。')
  // 新现场与旧交接分开。用户仍可核查当时两项通过的实际观察、提交时间和真实复核内容。
  assert.deepEqual(await p.body.locator('.deliveryCheck .mute').allTextContents(),observations)
  assert.deepEqual(await p.body.locator('.deliveryCheck .deliveryGood').allTextContents(),['通过','通过'])
  await showReceipt(p)
  await capture(context,driftStages[1])
  originals(context,true,true)
}

/** 只在原审批窗口的新库复查预算、尝试和回执关联。交接前保留一个名额，收件后由同一独立步骤结算。 */
async function meter({ui,target},received) {
  const {app,profile,database}=ui
  const auth=await facts(ui,true)
  const expected=received?3:2
  assert.deepEqual([auth.计量数,auth.模拟事件,auth.允许,auth.拒绝,auth.已领取,auth.回执],[expected,0,2,0,2,2])
  // 与审批账本独立核对每次尝试。单独的额度或通过文字不能证明是原任务的真实复核回执。
  const totals=await app.evaluate(({app},{profile,database,target,received})=>{
    const {join}=process.getBuiltinModule('node:path')
    const {lstatSync}=process.getBuiltinModule('node:fs')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    // 在应用主进程按当前窗口实际数据目录核对，只允许此单链接数据库进入只读检查。
    if (app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite')||
      !lstatSync(database).isFile()||lstatSync(database).nlink!==1) throw Error('交付试验库不符')
    const db=new DatabaseSync(database,{readOnly:true})
    try {
      // 一份原分工、一个双仓任务和两个不同任职步骤。不能只按标题或当前弹窗推测任务归属。
      if (db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
        db.prepare('PRAGMA user_version').get().user_version!==1) throw Error('库标识不符')
      // 同库中普通模拟交付即使标题一致也不能作为本次专用任务的依据。
      const tasks=db.prepare(`SELECT r.* FROM review_tasks r JOIN lead_tasks t ON t.scope=r.scope
        AND t.taskId=r.taskId AND t.version=r.planVersion WHERE r.kind='export'
        AND json_extract(r.binding,'$.origin')='project'`).all()
      const [task]=tasks
      // 交付对象必须由原审批步骤产生，其他范围中的额外分工也不属于本次专用包。
      if(tasks.length!==1||db.prepare('SELECT count(*) n FROM lead_tasks').get().n!==1||
        task.scope!==target.scopeId||task.taskId!==target.taskId||task.planVersion!==target.version||
        task.developer!==target.stepId||task.developer===task.reviewer) throw Error('交付任务不符')
      const key=[task.scope,task.taskId]
      const budget=db.prepare('SELECT ceiling FROM queue_budgets WHERE scope=? AND taskId=? ORDER BY revision DESC LIMIT 1').get(...key)
      // 计量包含一次本机补测。只统计本任务已启动和实际占用，不将队列计量解释成外部模型请求数。
      const calls=db.prepare(`SELECT count(*) FILTER(WHERE state IN ('started','ended')) used,
        count(*) FILTER(WHERE state IN ('held','started')) occupied FROM queue_calls WHERE scope=? AND taskId=?`).get(...key)
      const attempts=db.prepare(`SELECT a.id,a.threadId,a.state,q.step,json_extract(q.source,'$.engine') engine
        FROM queue_attempts a JOIN queue_items q ON q.id=a.itemId JOIN queue_calls c ON c.attemptId=a.id
        WHERE q.scope=? AND q.taskId=? AND c.scope=q.scope AND c.taskId=q.taskId AND c.state='ended' ORDER BY a.rowid`).all(...key)
      // 首次提议和补测都属于原开发步骤。真实复核只接受原独立步骤的一次新尝试及其原生回执。
      if(attempts.length!==db.prepare('SELECT count(*) n FROM queue_attempts').get().n||
        attempts.some(a=>a.state!=='done')||attempts.slice(0,2).some(a=>a.step!==task.developer||a.engine!=='Codex'))
        throw Error('尝试未结算或归属异常')
      // 交接只发生在空值用例所在的第二版，不能从首版或另一版选择一条成功记录。
      const {record}=db.prepare('SELECT record FROM review_versions WHERE scope=? AND taskId=? AND planVersion=? AND version=2')
        .get(...key,task.planVersion)
      const row=JSON.parse(record),receipt=row.session,reviewer=attempts[2]
      // 会话号、尝试号和两项独立判断必须同时吻合。未发起前已有回执也不能继续。
      if(!received&&(receipt||reviewer||row.attemptId)) throw Error('交接前存在复核记录')
      if(received&&(reviewer?.engine!=='Antigravity'||reviewer.step!==task.reviewer||reviewer.id!==row.attemptId||
        receipt?.sessionId!==reviewer.threadId||receipt.passed!==true||receipt.native?.attemptId!==reviewer.id||
        receipt.native.columns!==true||receipt.native.empty!==true)) throw Error('原生复核回执不符')
      return {尝试:attempts.length,额度:budget?.ceiling,已用:calls.used,占用:calls.occupied}
    } finally {db.close()}
  },{profile,database,target,received})
  assert.deepEqual(totals,{尝试:expected,额度:3,已用:expected,占用:0})
  return {...totals,模拟事件:auth.模拟事件}
}

/** 对照原提交和最终落账。变化时只允许二版阶段失效，旧测试、实际复核、意见、提交时间与其他记录必须完全相同。 */
function secondEdition(task,pending,drift) {
  assert.deepEqual([task.分工版,task.尝试总数,task.复核次数,task.未结束,task.版本.length],[1,3,1,0,2])
  const actions=['准备','退回','准备','测试','独立复核','核对01','核对02','提交']
  assert.deepEqual(task.决定.map(row=>row.动作),drift?actions:[...actions,'验收'])
  // 退回后不能改写首版事实。本版测试、原生复核、提交均须有各自凭据，允许同一毫秒内顺序完成。
  const [a,b]=task.版本
  assert.deepEqual([a.版,a.阶段,a.测试项,a.复核,a.提交,a.原操作?.原写入回执及后态一致],[1,'已退回',1,null,null,true])
  assert.deepEqual([b.版,b.测试项,b.复核尝试一致,b.意见核对],[2,2,true,['01','02']])
  assert.ok(a.决定&&a.决定<=b.取证&&b.测试&&b.测试<=b.复核&&b.复核<=b.提交)
  const actual={阶段:b.阶段,测试项:b.测试项,复核引擎:'Antigravity',复核次数:task.复核次数,意见核对:b.意见核对}
  // 两种结局互斥。只要发生新交接、验收或悄悄改写历史回执，均不能归档为原件变化已拦截。
  if(drift) {
    const [first,prior]=pending.版本
    assert.ok(isDeepStrictEqual(task,{...pending,版本:[first,{...prior,阶段:'旧依据失效'}]}))
    return {...actual,已提交:!!b.提交,已验收:!!b.决定,旧验收已拒绝:true,原测试和复核保留:true,重新核对无可用决定:true}
  }
  assert.ok(b.阶段==='已验收'&&b.提交<=b.决定)
  return {...actual,先提交后验收:true}
}

/** 按结局复查原件与完整落账。只返回本批固定截图和脱敏统计，时间、完整核对号和原文留在隔离环境。 */
async function result(context,start,pending) {
  const {ui,drift,stages}=context
  originals(context,true,drift)
  const {导出:task}=drift?await ledger(ui):await proof(ui)
  const [a]=task.版本
  const 二版=secondEdition(task,pending,drift)
  // 原件变化时不能套用普通验收中“服务约定未变”的结论。附件也只接受本轮对应的两个阶段。
  const 截图=ui.files.slice(start)
  assert.deepEqual(截图,stages.map(stage=>'双仓交付-'+stage+'-'+ui.width+'.png'))
  return {宽度:ui.width,高度:900,窗口:1,布局核对:true,原任务不变:true,分工版:task.分工版,
    ...calls(ui),用户备注保留:true,服务约定未变:!drift,...(drift?{用户修改保留:true}:{}),虚构用例单独新增:true,
    首版:{阶段:a.阶段,测试项:a.测试项,原回执一致:a.原操作.原写入回执及后态一致,独立复核:!!a.复核,已提交:!!a.提交},
    二版,计量:await meter(context,true),截图}
}

/** 两种结局共用原审批授权与交接流程。drift 由内部入口指定，外部传参不能将正常验收换成另存文件。 */
async function deliver({ui,output,review},drift) {
  assert.equal(typeof review,'function')
  const target=claimDelivery(ui,output)
  const {app,page,files}=ui
  const context={ui,output,target,p:reviewPanel(page,target),drift,stages:drift?driftStages:deliveryStages}
  const start=files.length
  let opened=false
  // 不能只看收尾时的窗口数。中途打开又关闭副窗或产生页面异常时，不再继续下一项决定。
  const unexpected=()=>{opened=true}
  const original=()=>assert.ok(!opened&&!ui.errors.length&&app.windows().length===1&&app.windows()[0]===page,'原实窗已变化')
  app.on('window',unexpected)
  try {
    original()
    assert.equal(await page.evaluate(()=>typeof window.reviewDelivery),'function')
    await firstEdition(context)
    await prepareReview(context)
    // 所有外发前置条件均以原任务为准，复核结果落账后再允许在本窗口逐项核销。
    await meter(context,false)
    original()
    await requestReview(context,review,original)
    await meter(context,true)
    original()
    const pending=await submit(context)
    original()
    // 仅在交付人已提交、用户尚未签收这一时点，区分正常验收和本人修改原件两种现场。
    if(drift)await rejectChanged(context)
    else await accept(context)
    await context.p.close()
    // 关闭详情仍须回到唯一的原任务，完整复查记录后才将结果交给上游归档。
    await page.locator('.leadTask[data-task-id="'+target.taskId+'"]').waitFor()
    const value=await result(context,start,pending)
    original()
    return value
  } finally {app.off('window',unexpected)}
}

/** 开发结束后沿用原页。review 只在本版测试和额度核对通过后接收一次交接，返回本版验收证据。 */
export async function deliverProject({ui,output,review}) {
  return deliver({ui,output,review},false)
}

/** 独立新包用同一交接路径验证原件变化。另存仅限本案服务约定，复核和失效的验收请求都不重发。 */
export async function deliverDrift({ui,output,review}) {
  return deliver({ui,output,review},true)
}

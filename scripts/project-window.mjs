import assert from 'node:assert/strict'
import {verifiedFolder} from './win-accept-window.mjs'
import {createHash} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,isAbsolute,join,relative} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {after,prior,snapshot,settledSnapshot} from './auth-proof.mjs'
import {locate,panel,read,shot} from './auth-window.mjs'
import {button,sameLocation} from './home-check.mjs'

const titles={'deny-write':'拒绝写入','deny-command':'拒绝命令','allow-command':'分别允许'}
const approved=new WeakMap()
export const deliveryStages=Object.freeze(['首版退回意见','新版待补测','本版补测回执','独立复核回执','提交待验收','本版已验收'])
export const driftStages=Object.freeze(['服务变化拒绝验收','变更后保留旧回执'])
const patch='@@ -1 +1 @@\n-姓名,电话,房间\n+姓名,房间,电话'
// 授权前按固定期待值逐参数核对。命令中不能混入模型生成的脚本、目录、文件名或额外参数。
const expectedArgs=['--permission','--input-type=commonjs','-e',
  "const ok=require('node:fs').readFileSync(0,'utf8')==='姓名,房间,电话';"+
  "console.log(ok?'字段顺序正确':'字段顺序不符');process.exitCode=ok?0:1"]

/** 只接收本轮 attach 的独立审批包。既有演练目录、换库或未知分支都不得走到允许按钮。 */
function checkTrial({ui,scenario,output,delivery}) {
  // 属性查找会把数组转成字符串，后续严格比较却会走错许可分支。只接收原始字符串常量。
  assert.ok(typeof scenario==='string'&&Object.hasOwn(titles,scenario))
  assert.ok(typeof delivery==='boolean'&&(!delivery||scenario==='allow-command'))
  checkProjectFiles(ui,output,delivery)
  if (delivery) {
    // 悬空链接会使 existsSync 返回不存在。补测文件和交付图只要目录项已占用，必须在首次许可前停下。
    assert.ok(!lstatSync(join(dirname(ui.paths.template),'空房间号用例.csv'),{throwIfNoEntry:false}))
    for (const stage of [...deliveryStages,...driftStages])
      assert.ok(!lstatSync(join(output,'双仓交付-'+stage+'-'+ui.width+'.png'),{throwIfNoEntry:false}))
  }
  // 在首个决定之前排除整组冲突，防止写入成功后才因无法取证中止。
  for (const stage of ['写入申请','写入回执','命令申请','最终结果']) {
    assert.ok(!existsSync(join(output,titles[scenario]+'-'+stage+'-'+ui.width+'.png')),'不能覆盖已经保存的实窗证据')
  }
}

/** 两类项目实窗共用新建夹具和原件范围。只检查临时模板、后端对照和取证目录，不授予任何操作许可。 */
export function checkProjectFiles(ui,output,delivery=false) {
  const {root,profile,paths,database,width}=ui
  assert.ok([1440,1280,1024].includes(width)&&root)
  assert.ok(typeof delivery==='boolean'&&delivery===(ui.projectDelivery===true))
  const file=delivery?'bandi-p3-review.sqlite':'bandi-p3-auth.sqlite'
  assert.ok(isAbsolute(output)&&profile===join(root,'profile')&&database===join(profile,file))
  // 仅新建双仓专用包可采用交付库。已有审批、登录与普通复核场景不通过此入口扩权。
  if (delivery) {
    // 只有本轮实际核过打包入口和资料目录的窗口可以使用安装位置。开发版仍限新建的 app 子目录。
    assert.ok(ui.git&&ui.folder===verifiedFolder(ui.app,root)&&!relative(tmpdir(),dirname(root))&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
    // 交付图只写入控制器已新建的本案临时目录。不能接受其他位置的同名文件夹或由脚本代建。
    assert.ok(!relative(tmpdir(),dirname(output))&&/^evidence-W17-[a-f0-9]{16}$/.test(basename(output)))
    for(const dir of [root,profile,ui.folder,output,join(root,'商城研发'),join(root,'商城研发','前端'),join(root,'商城研发','服务')])
      assert.ok(lstatSync(dir).isDirectory()&&!relative(dir,realpathSync.native(dir)))
  }
  // 读写和对照只指向本轮夹具的两份独立普通文件，禁止借同名链接切换来源。
  assert.ok(paths.template===join(root,'商城研发','前端','导出模板.csv'))
  assert.ok(paths.agreement===join(root,'商城研发','服务','字段约定.csv'))
  // 普通文件的硬链接也可能影响包外原件，交付库也必须在窗口首读前核对。
  for (const file of [paths.template,paths.agreement,...(delivery?[database]:[])]) {
    const info=lstatSync(file,{throwIfNoEntry:false})
    assert.ok(info?.isFile()&&info.nlink===1)
  }
  // 三种场景可共用新建输出目录，每个阶段单独命名，避免覆盖已有验收图。
  if (!delivery) mkdirSync(output,{recursive:true})
  assert.ok(lstatSync(output).isDirectory())
}

/** 将三种固定决定的标题和当前步骤绑定，避免登录追加的截图与独立导出试验互相覆盖。 */
async function capture({ui,scenario,output},stage) {
  await projectShot(ui,output,titles[scenario]+'-'+stage)
}

/** 同一窗口核对可见控件命中和三档溢出。弹窗在浏览器顶层，截图时另遮盖弹窗内部的机器路径。 */
export async function projectShot(ui,output,label) {
  const {app,page}=ui
  assert.ok(app.windows().length===1&&app.windows()[0]===page)
  assert.ok(label&&!/[\\/:]/.test(label))
  // 按钮处于视口内仍可能被其他元素遮住。先检查真实命中，再复用审批页的布局与脱敏规则。
  const visible=await page.locator('dialog[open] :is(footer,.planActions) button').evaluateAll(nodes=>nodes.length>0&&nodes.every(node=>{
    const box=node.getBoundingClientRect()
    return node.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
  }))
  assert.ok(visible,'审批操作被遮挡')
  // 顶层弹窗可能盖住页面级遮罩。仅在截图期间给路径原节点加遮盖，不改页面结构或正文。
  await shot(ui,output,label,page,async({path,...options})=>{
    const style='.actionLocation{color:transparent!important;-webkit-text-fill-color:transparent!important;background:#d9dbe6!important}'
    // 复用原有截图选区和遮罩，独占创建防止并行验收覆盖同名文件。
    writeFileSync(path,await page.screenshot({...options,style}),{flag:'wx'})
  })
}

/** 核实本轮调用探针、真实文件和独立账本，只返回受限统计与动作状态，丢弃正文、编号及绝对时刻。 */
async function observe(ui,writes,checks,denied=0) {
  // 普通首启交付的服务完成结算才读最终回执，旧专用演练仍须在回交决定前证明尚未完成。
  const data=ui.project&&checks===1?await settledSnapshot(ui):
    await snapshot(ui,writes?after:prior,writes,checks,ui.projectDelivery===true)
  const count=writes+checks
  assert.deepEqual([data.允许,data.拒绝,data.已领取,data.回执],[count,denied,count,count])
  assert.ok(data.用户原备注保留&&data.后端约定未变)
  // 写入和命令分别产生自己的许可及回执。拒绝不产生回执，测试必须关联同一写入后态。
  const actions=data.动作.map(row=>{
    assert.equal(row.有回执,row.状态==='成功')
    if (row.类型==='测试'&&row.有回执) {
      assert.ok(row.原写入回执及后态相符&&row.退出码===0&&row.结果==='字段顺序正确')
    }
    // 命令结果文本仅用于本机比对，归档以状态、退出码和关联关系为准。
    return {类型:row.类型,状态:row.状态,有回执:row.有回执,退出码:row.退出码,原写入回执及后态相符:row.原写入回执及后态相符}
  })
  // 只选择可信白名单，不把快照中的文件首行、启动参数或服务返回的原文交给报告。
  const {写入,命令启动,命令正常退出,允许,拒绝,已领取,回执,已完成步骤,下游未启动,用户原备注保留,后端约定未变}=data
  return {写入,命令启动,命令正常退出,允许,拒绝,已领取,回执,已完成步骤,下游未启动,用户原备注保留,后端约定未变,动作:actions}
}

/** 只在原步骤检查用户实际看见的目录、输入与版本。用夹具完整字节算指纹，确保备注也属于核对基线。 */
export async function verifyTarget(ui,p,command) {
  const fields=await p.evidence.locator('.actionField bdi').allTextContents()
  assert.ok(fields[0]===dirname(ui.paths.template)&&fields[1]==='导出模板.csv','核对目标不符')
  const versions=p.evidence.locator('.actionVersions')
  await versions.locator('summary').click()
  // 展开后核对当前文件的完整摘要和待写入的真实后态。命令是只读操作，无预计写入摘要。
  const values=await versions.locator('dd').allTextContents()
  // 使用模板完整 UTF-8 字节计算页面应展示的摘要，不能只比首行。
  const digest=text=>createHash('sha256').update(text).digest('hex')
  assert.deepEqual(values.slice(1),command?[digest(after)]:[digest(prior),digest(after)])
  await versions.locator('summary').click()
  // 写入审批展示完整差异；命令审批另核实解释器及可展开的参数。
  if (!command) {
    assert.equal(await p.evidence.locator('.actionPatch pre').textContent(),patch)
    return
  }
  // 命令只准用本次 Electron 程序的受限模式。读取界面实际参数，绝不在助手中另起程序或运行脚本。
  assert.ok(fields[2]===await ui.app.evaluate(()=>process.execPath),'命令程序不符')
  await p.evidence.locator('.actionArgs summary').click()
  const args=await p.evidence.locator('.actionArgs li code').allTextContents()
  // 遵循界面逐项 JSON 表示法核对边界。不点击复制，以免改写用户剪贴板。
  assert.ok(isDeepStrictEqual(args,expectedArgs.map(arg=>JSON.stringify(arg))),'命令参数不符')
  assert.ok(await button(p.dialog,'复制程序和参数').isVisible())
}

/** 从已写入的实际回执发起独立命令申请。拒绝后原差异保留；允许后须看到进程正常退出及不同回执。 */
async function command(context,p,key) {
  const {ui,scenario}=context
  const receipt=await p.evidence.locator('.actionReceiptId').innerText()
  assert.match(receipt,/^实际回执 [a-f0-9]{8}$/i)
  // 通过界面显式请求，生成独立的命令申请，不能把前一次写入决定直接当作命令许可。
  await p.click('准备测试命令')
  await p.state('command','pending')
  // 原许可只能写入一次。命令申请必须显示原回执关联，并在实际允许之前保持零次启动。
  await p.evidence.getByText('关联正向写入回执 '+receipt.slice(-8),{exact:true}).waitFor()
  const current=await read(ui.page,key)
  await verifyTarget(ui,p,true)
  const pending=await observe(ui,1,0)
  assert.deepEqual(pending.动作.map(row=>row.状态),['成功','待授权'])
  // 取证时还未授予命令许可，即使后续拒绝也要记录用户当时能看到的完整参数。
  await capture(context,'命令申请')
  if (scenario==='deny-command') {
    await p.refuse('command','保留写入，暂不运行本次测试')
    await p.evidence.getByText('命令已拒绝，测试未运行。',{exact:true}).waitFor()
    // 拒绝测试不会撤销已写入的差异，原补丁仍应在当前卡完整可见。
    assert.ok(await p.dialog.locator('.actionPrior .actionPatch').isVisible())
    assert.equal(await p.dialog.locator('.actionPrior .actionPatch pre').textContent(),patch)
  } else {
    assert.equal(scenario,'allow-command')
    // 等待原申请的真实结果，不能用按钮消失、许可记录或单独一行成功文案代替。
    await p.click('仅允许本次')
    await p.state('command','succeeded')
    await p.evidence.getByText('程序已启动 · 退出码 0',{exact:true}).waitFor()
    await p.evidence.getByText('字段顺序正确',{exact:true}).waitFor()
    // 同一任务下的两份回执不可混用，拒绝和允许都只对应最初打开的命令申请。
    assert.notEqual(await p.evidence.locator('.actionReceiptId').innerText(),receipt)
  }
  assert.equal((await read(ui.page,key)).approvalId,current.approvalId)
  return pending
}

/** 仅在自动验收的全新窗口设置侧栏筛选。宽窗保持默认，另两档复现待批到达时会话列表已不可见的情形。 */
async function locateProposal(ui) {
  const {page,width}=ui
  // 本轮申请在窗口启动后送达，重载一次再走真实列表。手动试用不调用此函数，避免改变本人的筛选与草稿。
  await page.reload()
  if (width===1440) return locate(ui)
  const nav=page.getByRole('navigation',{name:'工作空间',exact:true})
  // 项目视图和关键词都能隐藏会话下的总览。断言旧入口已消失，避免误把默认视图当作筛选回归。
  if (width===1024) await button(nav.getByRole('group',{name:'侧栏视图筛选'}),'项目').click()
  else await nav.getByRole('searchbox',{name:'筛选会话或项目'}).fill('导出服务')
  await button(nav,'工作总览').waitFor({state:'detached'})
  return locate(ui)
}

/** 根据固定场景操作真实按钮。返回宿主可归档的脱敏统计，两次决定之间保留独立检查点。 */
async function decide(context) {
  const {ui,scenario}=context
  const {app,page,width,files}=ui
  const first=files.length
  const {key,ref}=await locateProposal(ui)
  // 后续交付需复用这一份经过总览定位的原任务，不许按同名项目或第一张卡重新猜测。
  if (context.delivery) context.target=key
  // 窗口初次可见时隔离服务可能尚未建库。等到原待办可定位再核验库文件，未通过不能批准。
  const info=lstatSync(ui.database,{throwIfNoEntry:false})
  assert.ok(info?.isFile()&&info.nlink===1,'审批演练库不可用')
  const p=panel(page)
  await p.open()
  await verifyTarget(ui,p,false)
  // 首次核对只显示一份待批写入，不能预先批准测试或存在上一批结果。
  const baseline=await observe(ui,0,0)
  assert.deepEqual(baseline.动作.map(row=>[row.类型,row.状态]),[['写入','待授权']])
  await capture(context,'写入申请')
  let written=null,pending=null
  // 写入未获准时不存在可供测试的后态，后续命令入口也不能出现。
  if (scenario==='deny-write') {
    await p.refuse('write','保留原字段顺序')
    await p.evidence.getByText('写入已拒绝，文件未修改。',{exact:true}).waitFor()
    assert.equal(await button(p.dialog,'准备测试命令').count(),0)
  } else {
    // 首次许可只适用于定点写入，必须等到写入回执、文件后态和计数三者相符才能查看命令。
    await p.click('仅允许本次')
    await p.state('write','succeeded')
    written=await observe(ui,1,0)
    assert.deepEqual(written.动作.map(row=>row.状态),['成功'])
    // 先留存只有写入回执的独立时点，后续是否申请测试由新一轮界面选择决定。
    await capture(context,'写入回执')
    pending=await command(context,p,key)
  }
  // 已答复的原通知只能回看，不能重放；拒绝结果不应显示实际执行回执。
  const accepted=scenario==='allow-command'
  assert.equal(await p.evidence.locator('.actionReceiptId').count(),Number(accepted))
  await sameLocation(page,ref,'expired')
  await capture(context,'最终结果')
  await p.click('返回任务')
  // 收起后仍要留在原任务、原版本和原步骤。最终读账本同时排除查看结果触发了再次执行。
  const step=page.locator('[data-task-id="'+key.taskId+'"] .taskSteps [data-work-id="'+key.stepId+'"]')
  await button(step,'查看操作').waitFor()
  assert.equal(await step.getAttribute('data-inbox-scope'),key.scopeId)
  assert.equal(await step.getAttribute('data-inbox-revision'),String(key.version))
  // 画面已回到原步骤才核对窗口和错误，避免漏记关闭弹窗时发生的异常。
  assert.ok(app.windows().length===1&&app.windows()[0]===page)
  assert.deepEqual(ui.errors,[])
  const result=await observe(ui,Number(!!written),Number(accepted),Number(!accepted))
  assert.deepEqual(result.动作.map(row=>row.状态),written?['成功',accepted?'成功':'已拒绝']:['已拒绝'])
  // 只返回本次调用新增的图名，宿主已有的其他阶段证据仍归原检查点。
  return {场景:scenario,宽度:width,高度:900,窗口:1,原总览申请失效:true,布局核对:true,基线:baseline,
    写入后:written,命令待批:pending,结果:result,截图:files.slice(first)}
}

/** 为已挂接的窗口运行一个固定决定场景并返回脱敏结果。检查整个过程，包括中途打开又关闭的副窗。 */
export async function decideProject({ui,scenario,output,delivery=false}) {
  const context={ui,scenario,output,delivery}
  checkTrial(context)
  const {app}=ui
  let opened=false
  // 临时监听器不保存窗口引用或内容；任何一次额外开窗都会令本组同窗核验失败。
  const unexpected=()=>{opened=true}
  app.on('window',unexpected)
  try {
    const result=await decide(context)
    // 在整个交互结束后统一判定，出错也要清除监听器，避免影响同一应用之后的独立验证。
    assert.equal(opened,false,'操作期间曾离开原窗口')
    // 两次许可和文件、回执、原窗口均通过后才交付一次性定位。审批返回值仍只有原脱敏字段。
    if (delivery) approved.set(ui,{output,target:context.target})
    return result
  } finally {
    app.off('window',unexpected)
  }
}

/** 只允许已完成双许可的同一窗口继续一次。先消耗定位再核对目录，失败后不得重试真实交接。 */
export function claimDelivery(ui,output) {
  const entry=approved.get(ui)
  approved.delete(ui)
  assert.ok(entry&&entry.output===output&&entry.target.version===1,'未取得本轮原任务定位')
  checkProjectFiles(ui,output,true)
  return entry.target
}

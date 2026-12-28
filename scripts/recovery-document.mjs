import assert from 'node:assert/strict'
import {join} from 'node:path'
import {prepareQuestion,withSendWindow} from './send-smoke.mjs'
import {samples} from './samples.mjs'
import {button} from './home-check.mjs'
import {shot} from './auth-window.mjs'
import {cancel} from './recovery-exit.mjs'

const note='人工补充：等确认下一次评审后再调整时间。'
const comments=['请单列仍待核实的日期。','把清单进度放在结尾。']
const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']

/** 只使用本次周报夹具新开的单窗和专用环境。离开时沿用原夹具关闭流程，核对中的请求另由 cancel 截获。 */
async function prepare({app,page,root,profile,width}){
  assert.equal(profile,join(root,'profile'))
  await app.evaluate(({app,BrowserWindow,dialog},{root,profile,width})=>{
    // 先核对单窗、数据目录和本次编译的应用目录，防止把原生对话框替换到其他实例。
    const {join}=process.getBuiltinModule('node:path')
    const wins=BrowserWindow.getAllWindows()
    if (wins.length!==1||app.getPath('userData')!==profile||app.getAppPath()!==join(root,'app'))
      throw Error('文档试验窗口不符')
    // 每次观察结束恢复为允许退出，避免正常收尾或失败路径停在原生提示。测试不导出、不启动真实程序。
    dialog.showMessageBoxSync=()=>1
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    dialog.showSaveDialog=async()=>({canceled:true})
    // 本例只覆盖快捷模拟。发现外部执行入口或其他可搜索目录时，在生成问答前停止。
    const env=process.env
    if (env.PATH!==root||env.BANDI_REPORT_ROUTE!=='quick'||env.BANDI_BINARY||env.BANDI_PYTHON||env.BANDI_PROJECT)
      throw Error('文档试验必须为独立的纯本机模拟')
    wins[0].setContentSize(width,900)
  },{root,profile,width})
  // 用实际内容尺寸和可用入口确认这是个人演练窗口，不能混用项目审批包。
  await page.waitForFunction(width=>innerWidth===width&&innerHeight===900,width)
  assert.ok(await page.evaluate(()=>!window.organization&&!window.manualTerminal&&!window.actionApproval))
}

/** 从三处固定选区产生一份真实落库的模拟首版。快捷草案须重选原件后才确认，不借用旧任务或导出许可。 */
async function firstDocument({app,page,root}){
  // 引擎名只用于界面选项。确认接收方确为本机模拟后才允许提交这三个虚构选区。
  const files=samples(root).slice(0,3)
  await page.getByLabel('本次引擎',{exact:true}).selectOption('Codex')
  const review=await prepareQuestion({app,page,question:'【模拟】两份记录对上线日期的说法一致吗？',files,locations})
  assert.match(await review.innerText(),/本机模拟接收方/)
  await button(review,'确认发送').click()
  // 单次本机模拟答复必须保留三个出处。未生成对应答复时不从其他入口补建任务。
  const article=page.locator('article')
  await article.locator('.pill').filter({hasText:'已完成'}).waitFor()
  assert.equal(await article.locator('.citation').count(),3)
  // 从当前答复派生任务，要求出现未保存的快捷草案，不能绕开本人核对直接生成成果。
  await button(article,'转为任务').click()
  const draft=page.getByRole('dialog',{name:'单步任务草案'})
  await draft.getByText('快捷核对 · 未保存').waitFor()
  // 仅允许选择本次新建的样本；反向重选仍应匹配原版依据，不通过文件列表位置猜测。
  await app.evaluate(({dialog},filePaths)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths})
  },[...files].reverse())
  await button(draft,'重选并核实原件').click()
  // 只有重选核实成功后才确认，且必须取得可供后续编辑的模拟首版。
  await draft.getByText('原件已核实').waitFor()
  await button(draft,'确认并生成初稿').click()
  const first=page.getByRole('dialog',{name:'首版文档'})
  await first.getByText('文档 v1 · 待验收',{exact:true}).waitFor()
  await first.locator('.versionBar').getByText(/本机模拟/).waitFor()
  return first
}

/** 只读本轮个人演练库，按 versions 和 returns 核对已保存版数和已提交退回次数。返回计数，不把窗口内编辑当作存档。 */
async function facts({app,profile},versions,returns){
  const data=await app.evaluate(({app},profile)=>{
    // 只接受当前实例的独立库文件，拒绝把链接指向的别处样本当成本轮结果。
    const {lstatSync}=process.getBuiltinModule('node:fs')
    const file=process.getBuiltinModule('node:path').join(profile,'bandi-p1.sqlite')
    if (app.getPath('userData')!==profile||!lstatSync(profile).isDirectory()) throw Error('演练库范围不符')
    const info=lstatSync(file)
    // 打开前排除多处共享的硬链接，再用只读连接取证，避免触发业务启动时的恢复流程。
    if (!info.isFile()||info.nlink!==1) throw Error('拒绝链接或非独立演练库')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try {
      // 禁止套用组织演练库或旧版本库。只取本轮虚构任务的数量和归属，不输出正文、编号或文件信息。
      if (db.prepare('PRAGMA application_id').get().application_id!==0x42445031||
        db.prepare('PRAGMA user_version').get().user_version!==7) throw Error('个人库标识不符')
      // 单次查询同时检查问答与任务次数，另存新版或退回不应产生重跑和导出。
      return db.prepare('SELECT (SELECT count(*) FROM attempts) AS 问答尝试,'+
        '(SELECT count(*) FROM task_runs) AS 任务尝试,(SELECT count(*) FROM documents) AS 文档版本数,'+
        '(SELECT count(*) FROM feedback_returns) AS 退回次数,(SELECT count(*) FROM feedback_items) AS 意见条数,'+
        // 第二版两条意见中应有一条必须解决。计数能发现漏存或重复，具体是哪一条由界面另行核对。
        '(SELECT count(*) FROM feedback_items WHERE raised=2 AND required=1) AS 第二版必须解决,'+
        '(SELECT count(*) FROM document_exports) AS 导出次数').get()
    } finally {db.close()}
  },profile)
  // 一次退回含两条意见。取消关闭时这两条都应仍在编辑器，只有明确提交才进入计数。
  assert.deepEqual(data,{问答尝试:1,任务尝试:1,文档版本数:versions,退回次数:returns,
    意见条数:returns*2,第二版必须解决:returns,导出次数:0})
  return data
}

/** 按实际关闭提示核对 expected 份编辑并返回脱敏摘要。保存后仍有原任务待验收或待重做，不能重复计入编辑。 */
async function inspect(ui,expected){
  const {message,detail,buttons,defaultId,cancelId}=await cancel(ui)
  assert.equal(defaultId,0)
  assert.equal(cancelId,0)
  assert.equal(buttons[0],'取消')
  const prompt=message+'\n'+detail
  // 关闭清单只展示分类与数量。无法调查、提示文字泄露以及重复分类均不能算成零份编辑。
  assert.doesNotMatch(prompt,/未能核实|无法核实|周一例会|周三评审|6 月 18 日|6 月 20 日/)
  for (const privateText of [note,...comments,ui.root]) assert.ok(!prompt.includes(privateText))
  assert.match(prompt,/其他待处理事项 1(?!\d)/)
  // 零份时整项应消失；取全部匹配，避免同一编辑被多个面板重复登记。
  const counts=[...prompt.matchAll(/文档与意见 (\d+)/g)].map(match=>Number(match[1]))
  assert.deepEqual(counts,expected?[expected]:[])
  // 取消必须留在同一窗口；不以重新启动、刷新或回填相同文字充当原编辑器保留。
  assert.equal(ui.app.windows().length,1)
  assert.equal(ui.app.windows()[0],ui.page)
  return {文档与意见:counts[0]??0,其他待处理事项:1,默认取消:true,提示未带原文:true}
}

/** 人工另存只应增加一个版本。取消原生关闭前后使用同一个编辑框核对全文，再由用户显式提交。 */
async function edit(ui,output){
  const first=await firstDocument(ui)
  await button(first,'编辑文档').click()
  // 在首版全文后追加独有文字。取消后要同时保留原文和新输入，不能只恢复其中一段。
  const field=first.getByLabel('文档草稿',{exact:true})
  const body=await field.inputValue()+'\n'+note
  await field.fill(body)
  const before=await inspect(ui,1)
  // 必须能从当前编辑继续操作。取消时既没有丢失原文，也没有替用户保存到库。
  assert.equal(await field.inputValue(),body)
  await facts(ui,1,0)
  await shot(ui,output,'取消关闭保留文档正文')
  // 以新版预览中的实际正文核对另存完成，再确认未保存计数已经消失。
  await button(first,'另存新版').click()
  const second=ui.page.getByRole('dialog',{name:'文档预览'})
  await second.getByText('文档 v2 · 待验收',{exact:true}).waitFor()
  await second.getByText(note,{exact:true}).waitFor()
  const after=await inspect(ui,0)
  await facts(ui,2,0)
  return {提交前:before,取消后全文一致:true,另存后:after}
}

/** 两条意见仍属于同一份编辑。取消后逐条核验文本和必需标记，再退回本版，不追加额度或发起重做。 */
async function feedback(ui,output){
  const modal=ui.page.getByRole('dialog',{name:'文档预览'})
  await button(modal,'退回修改').click()
  // 两项使用不同的必需标记，验证一份编辑内各条意见仍独立保留。
  await modal.getByLabel('修改意见 1').fill(comments[0])
  await modal.getByLabel('必须解决 1').check()
  await button(modal,'添加意见').click()
  await modal.getByLabel('修改意见 2').fill(comments[1])
  const before=await inspect(ui,1)
  // 逐项核对，避免仅第一条意见或同一标记被复制到全部输入框，正文和退回仍分开计数。
  for (const [index,text] of comments.entries()){
    assert.equal(await modal.getByLabel('修改意见 '+(index+1)).inputValue(),text)
    assert.equal(await modal.getByLabel('必须解决 '+(index+1)).isChecked(),index===0)
  }
  await facts(ui,2,0)
  await shot(ui,output,'取消关闭保留退回意见')
  // 只有此处才提交退回。用已保存的意见区域核对原文，避免误读仍在编辑框中的草稿。
  await button(modal,'确认退回').click()
  await modal.getByText('文档 v2 · 已退回',{exact:true}).waitFor()
  const saved=modal.getByRole('region',{name:'修改意见'})
  for (const text of comments) await saved.getByText(text,{exact:true}).waitFor()
  // 单次退回已持久化但尚未重做。退出提示应只剩业务决定，不再包含这份已提交编辑。
  const after=await inspect(ui,0)
  const records=await facts(ui,2,1)
  return {提交前:before,取消后两条意见与标记一致:true,提交后:after,记录:records}
}

/** 每档使用 P1 现有纯本机快捷周报服务。运行环境仅传固定模拟模式，测试包由 withSendWindow 统一关闭。 */
export async function checkDocument(width,output){
  const config={providerPath:'scripts/task-fixture.ts',withTask:true,env:{BANDI_REPORT_ROUTE:'quick'}}
  return withSendWindow(config,async context=>{
    const ui={...context,width,files:[],errors:[]}
    await prepare(ui)
    // 两次核验必须连续作用在同一份文档，退回对象正是刚才另存的第二版。
    const body=await edit(ui,output)
    const review=await feedback(ui,output)
    return {宽度:width,高度:900,模式:'全新个人库，问答和文档任务仅本机模拟',
      正文:body,退回意见:review,截图:ui.files}
  })
}

import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {content} from './file-actions.mjs'
import {selectCheckout} from './file-window.mjs'
import {captureSession,denied,restore} from './file-session.mjs'
import {location,marker,normalExit,sample,start} from './file-terminal.mjs'
import {resize,watchMainWindow} from './win-window.mjs'
import {safeJson} from './win-report.mjs'
import {recorder,rootsSample} from './w20-roots-sample.mjs'

const widths=[1440,1280,1024],file='字段说明.md'
const labels=['前端','服务','复核','小程序']

/** 点击本窗原生目录入口。控制器只可选择本轮父目录，不得注入预览、身份、审批或项目结果。 */
async function choose(ui,title) {
  const {page,sample,chooseParent}=ui
  const panel=page.getByRole('dialog',{name:title,exact:true})
  await panel.waitFor()
  const click=()=>button(panel,'选择父目录').click()
  if(chooseParent)await chooseParent({page,sample,click})
  else await click()
  // 确认原生选择器真的返回了本批位置。不能以相同名称替代完整父目录和子项。
  await panel.getByLabel('前端',{exact:true}).waitFor()
  for(const name of labels){
    const input=panel.getByLabel(name,{exact:true})
    assert.ok(!await input.isChecked())
    assert.ok(await input.evaluate((node,path)=>node.closest('label')?.querySelector('.small')?.textContent===path,sample+'\\'+name))
  }
  return panel
}

/** 从个人工作台建立零目录及双仓两个项目，不向任何 Bot 授予目录权限。个人纯文本回答由同窗上级流程单独核实。 */
async function projects(ui) {
  const {page,click,field,shot}=ui
  await page.locator('main .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  assert.equal(await button(page,'文件与终端').count(),0)
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill('零目录乙')
  await field('专属 Bot 名称').fill('小谭')
  await click('创建并进入')
  // 进入无目录项目仍可查看项目工作台，但不能启动没有明确初始位置的终端。
  await page.getByText('项目目录 · 0',{exact:true}).waitFor()
  await click('文件与终端')
  await page.getByText('项目还没有关联目录',{exact:true}).waitFor()
  assert.ok(await button(page,'打开终端').isDisabled())
  await shot('无目录项目',1440)
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill('导出服务甲')
  await field('专属 Bot 名称').fill('小林')
  const modal=await choose(ui,'新建项目')
  // 预览第三项再取消，已核对清单必须立即作废。小程序始终不勾选，外接联接也不能带出其模块。
  for(const name of ['前端','服务','复核'])await field(name).check()
  assert.ok(await button(modal,'创建并进入').isDisabled())
  await click('预览目录')
  await modal.getByText('已预览 3 个目录',{exact:true}).waitFor()
  await field('复核').uncheck()
  assert.ok(await button(modal,'创建并进入').isDisabled())
  await click('预览目录')
  await modal.getByText('已预览 2 个目录',{exact:true}).waitFor()
  const preview=(await modal.locator('.orgFolders .source').allTextContents()).join('\n')
  // 排除项只允许出现分类计数；未知模块不应从邻近项目继承语言、仓库或依赖。
  assert.ok(['package.json','go.mod','待识别','未知','链接 × 1'].every(word=>preview.includes(word)))
  assert.ok(!/外接|小程序|project\.config\.json|Cargo\.toml|node_modules|\.env|复核/.test(preview))
  await modal.locator('.choices').evaluate(node=>node.scrollTop=node.scrollHeight)
  await shot('勾选两仓',1440)
  await click('创建并进入')
  await page.getByText('项目目录 · 2',{exact:true}).waitFor()
  assert.ok(!/小程序|外接|project\.config\.json/.test(await page.locator('main').innerText()))
  assert.equal(await button(page,'查看复核的文件').count(),0)
}

/** 从配置面板核对初始及重选后任职的真实目录授权，不保存任何设置，也不从项目绑定反推能给 Bot 使用。 */
async function noGrants({page,click},count) {
  await click('配置小林')
  const panel=page.getByRole('dialog',{name:'配置任职',exact:true})
  await panel.waitFor()
  const grants=panel.locator('.orgPick input')
  assert.equal(await grants.count(),count)
  assert.ok(await grants.evaluateAll(nodes=>nodes.every(node=>!node.checked)))
  await button(panel,'取消').click()
  await panel.waitFor({state:'hidden'})
}

/** 在获准模块内独占新增虚构清单。仅该模块的来源与版本应更新，其他四份档案的版本和更新时间须保持。 */
async function increment(ui) {
  const {page,click,fixture,shot,phase}=ui
  const records=page.locator('main .source .reference')
  const before=await records.allTextContents()
  assert.ok(before.length===5&&before.every(text=>/来源.* · .+ · [a-f0-9]{10}/s.test(text)))
  const unknown=before.findIndex(text=>text.includes('待识别 · 未知 · 仓库未知'))
  assert.ok(unknown>=0&&before.some(text=>text.includes('前端 · Node.js · Git'))&&before.some(text=>text.includes('服务 · Go · Git')))
  fixture.identifyModule()
  await click('刷新索引')
  // 首次运行只等待最终来源，无法区分服务拒绝、旧档案未替换和展示差异。先等可见结果变化，再逐项核对来源。
  phase('增量索引响应')
  await page.waitForFunction(before=>{
    const rows=[...document.querySelectorAll('main .source .reference')].map(node=>node.textContent)
    return JSON.stringify(rows)!==JSON.stringify(before)||document.querySelector('main [role=alert]')
  },before)
  // 不导出提示或任何 DOM 内容。只保留已知错误类别，区分项目修订失效、服务失联以及分工辅助区提示。
  const alerts=await page.locator('main [role=alert]').allTextContents()
  const labels=['项目已更新','无法核实本地回执','请核对名称','操作未完成','目录或来源','范围已更新','目录或档案','任职或访问权']
  if(alerts.length){
    phase('增量索引异常 '+(labels.find(value=>alerts.some(text=>text.includes(value)))??'其他提示'))
    assert.fail()
  }
  phase('增量索引可用')
  // 刷新结果要能定位到真实新增清单，且旧模块版本被撤下，不能仅检查更新时间。
  const after=await records.allTextContents()
  assert.ok(after.length===before.length&&after.filter((row,i)=>row!==before[i]).length===1)
  phase('增量索引来源')
  assert.ok(after[unknown].includes('待识别/tsconfig.json'))
  assert.ok(after[unknown].includes('待识别 · TypeScript · 仓库未知')&&after[unknown].slice(-10)!==before[unknown].slice(-10))
  await records.nth(unknown).scrollIntoViewIfNeeded()
  await shot('仅更新原模块',1440)
}

/** 再次由本人选父目录，明确指定唯一要追加的目录。已有绑定不可重复提交，路径重叠不能被当成授权。 */
async function bind(ui,name) {
  const {page,click,field}=ui
  await click('关联目录')
  const dialog=await choose(ui,'关联目录')
  assert.ok(await field('前端').isDisabled())
  if(name==='服务原件')assert.ok(!await field('服务').isChecked())
  await field(name).check()
  await click('预览目录')
  await dialog.getByText('已预览 1 个目录',{exact:true}).waitFor()
  // 首次追加的是同仓不同检出，后续重选的是物理原件，两者都需要新的正式关联动作。
  const row=await dialog.locator('.orgFolders .source').textContent()
  assert.ok(row.includes(name==='复核'?'Git 工作树':'服务原件 · Go · Git'))
  await click('确认关联')
  await page.getByText('项目目录 · 3',{exact:true}).waitFor()
  await button(page,'查看'+name+'的文件').waitFor()
}

/** 通过真实检出列表选定目录，核实提交、同名文件及未选项隔离。旧正文与旧差异不得留在新检出位置。 */
async function browse(ui,name) {
  const {page,fixture}=ui
  await selectCheckout(page,name)
  const branch=name==='复核'?'review':'main'
  assert.ok(await page.locator('[data-git=ready]').innerText()===branch+' · '+fixture.heads[name].slice(0,10))
  assert.equal(await page.locator('.fileDocument,.filePatch').count(),0)
  const tree=page.locator('.fileTree')
  assert.ok(!/小程序|外接|\.env|node_modules|\.git|project\.config\.json/.test(await tree.innerText()))
  if(name==='前端'){
    // 嵌套仓库可见边界但不能穿透。未经选择的小程序链接、依赖和密钥连文件名也不返回。
    assert.equal(await tree.locator('.fileRow:disabled').filter({hasText:'子仓库'}).count(),1)
    await content(ui,'前端甲原文',/服务乙原文|复核丙原文/)
  }else if(name==='复核')await content(ui,'复核丙原文',/前端甲原文|服务乙原文/)
  else await content(ui,'服务乙原文',/前端甲原文|复核丙原文|同名替身/)
}

/** 分别检查原仓两层修改、已有工作树和第二仓的未跟踪内容。没有任务基线，不得归因为 Bot 写入或自动测试。 */
async function diff(ui,name) {
  const {click,page}=ui
  await click('工作区变更')
  const row=button(page,'查看差异 '+file)
  await row.waitFor()
  const type=name==='前端'?'已暂存修改 · 未暂存修改':name==='复核'?'未暂存修改':'未跟踪'
  assert.equal(await row.locator('small').innerText(),type)
  await row.click()
  const patch=page.locator('.filePatch')
  await patch.getByText('未暂存',{exact:true}).waitFor()
  const text=await patch.locator('pre').allTextContents()
  // 前端两层变化必须逐行核对。其他仓的同名文件不可带出前端的暂存差异。
  if(name==='前端'){
    assert.equal((await patch.locator('h4').allTextContents()).join('/'),'已暂存/未暂存')
    const changes=text.map(body=>body.split(/\r?\n/).filter(line=>/^[+-](?![+-])/.test(line)).join('\n'))
    assert.ok(changes[0]==='-# 字段说明\n+# 前端甲原文 · 已暂存甲'&&changes[1]==='-复核：待确认\n+复核：未暂存甲')
  }else{
    assert.equal(text.length,1)
    if(name==='复核')assert.ok(text[0].includes('复核丙原文')&&!/服务乙原文|前端甲原文/.test(text[0]))
    else assert.ok(text[0]==='+# 服务乙原文\n+导出列：服务字段\n')
  }
}

/** 复用项目详情的两种响应式形态。窄窗通过本窗抽屉打开，确认焦点归还，不能额外开业务窗口。 */
async function details({page,click,shot},width) {
  const drawer=width===1024
  if(drawer)await click('切换检出详情')
  const panel=page.locator(drawer?'dialog.checkoutDetails':'aside.checkoutDetails')
  await panel.locator('.pair').filter({hasText:/自动测试\s*未执行/}).waitFor()
  assert.equal(await panel.locator('.fileRoot').count(),3)
  assert.ok((await panel.innerText()).includes('未关联'))
  if(drawer){
    // 在抽屉中应仍可辨认所选检出。关闭后的键盘继续留在原窗，不能打入终端。
    await shot('检出详情',width)
    await page.keyboard.press('Escape')
    await panel.waitFor({state:'hidden'})
    assert.ok(await button(page,'切换检出详情').evaluate(node=>node===document.activeElement))
  }
}

/** 三档均在原项目、原窗口查看三份不同位置及分层差异。每轮结束停在复核检出，下一轮重新选择前端。 */
async function compare(ui) {
  await ui.click('文件与终端')
  assert.equal(await ui.field('当前目录').inputValue(),'')
  for(const width of widths){
    await resize(ui,width)
    for(const name of ['前端','服务','复核']){
      await browse(ui,name)
      await diff(ui,name)
      if(name==='前端')await ui.shot('分层变更',width)
    }
    // 原件实时对照，防止误将工作区差异归功于已完成的脚本或其他动作。
    await details(ui,width)
    if(width===1280)await ui.shot('已有工作树',width)
    ui.fixture.unchanged()
  }
}

/** 两次原生命令行均从可见按钮打开并实际执行 cd。离开项目时核实旧回放拒绝，回到原项目只恢复原进程。 */
async function terminals(ui) {
  const {page,click,shot}=ui
  await resize(ui,1280)
  await browse(ui,'前端')
  const dock=page.getByRole('region',{name:'手动终端',exact:true})
  const front=await captureSession({page,dock})
  await browse(ui,'服务')
  await marker(page,'file-begin')
  await location(page,'前端')
  await sample(page,'kept-before')
  // 原会话与标记都是先前收到的事实。不允许在其他项目或主会话取得真实输出。
  await click('零目录乙')
  await page.getByRole('heading',{name:'小谭 · 零目录乙',exact:true}).waitFor()
  await denied(page,front)
  await click('主会话')
  await page.locator('main .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await denied(page,front)
  await click('导出服务甲')
  await page.getByRole('heading',{name:'小林 · 导出服务甲',exact:true}).waitFor()
  await restore(ui,front,'kept-before')
  await browse(ui,'服务')
  await location(page,'前端')
  await sample(page,'kept-after')
  await shot('文件与原终端',1280)
  await normalExit(page)
  // 完整退出后再打开服务目录。移动前主动结束，避免 Windows 的当前目录占用令移动失败。
  await start({page,dock},'服务','second-root')
  await shot('第二仓终端',1280)
  // 双会话时状态在当前下拉选项，不能等候仅单会话才有的胶囊，更不能拿前端已结束的标签充当第二次退出。
  await page.getByLabel('手动终端输入',{exact:true}).focus()
  await page.keyboard.type('exit')
  await page.keyboard.press('Enter')
  await page.waitForFunction(()=>document.querySelector('.manualTools option:checked')?.textContent==='服务 · 已结束（退出码 0）')
  const service=await page.evaluate(async front=>{
    const {sessions}=await window.manualTerminal({kind:'list',scopeId:front.scopeId})
    if(sessions?.length!==2||sessions.some(row=>row.status!=='ended'||row.exitCode!==0))return
    // 只取本轮第二份终端的内部关联供失效反例使用，路径和命令不传入记录。
    const item=sessions.find(row=>row.sessionId!==front.sessionId&&row.resourceId!==front.resourceId)
    if(item)return {scopeId:item.scopeId,resourceId:item.resourceId,sessionId:item.sessionId}
  },front)
  assert.ok(service&&service.scopeId===front.scopeId)
  return service
}

/** 同名替换后核对已结束会话的回放和当前绑定资格，不提交按键或恢复请求。 */
async function revoked(page,service) {
  assert.ok(await page.evaluate(async old=>{
    const list=await window.manualTerminal({kind:'list',scopeId:old.scopeId})
    const result=await window.manualTerminal({kind:'attach',...old})
    return !list.error&&list.sessions?.length===1&&list.sessions[0].resourceId!==old.resourceId&&
      ['SOURCE_CHANGED','SCOPE_DENIED'].includes(result.error)&&!result.session&&result.output===undefined
  },service))
}

/** 模拟外部移位和同名替身。刷新只停用受影响的位置，不能改投。解绑、主动重选后按原提交和正文核对恢复。 */
async function recover(ui,service) {
  const {page,click,field,fixture,shot}=ui
  fixture.move()
  await click('刷新文件')
  await page.locator('.fileChooser [role=alert]').filter({hasText:'原目录已移动、被替换或不可访问'}).waitFor()
  assert.ok(await button(page,'打开终端').isDisabled())
  assert.equal(await page.locator('.checkoutBrowser,.manualScreen').count(),0)
  assert.ok(!/同名替身|服务乙原文/.test(await page.locator('main').innerText()))
  await revoked(page,service)
  await shot('同名替换阻断',1280)
  await browse(ui,'前端')
  await click('返回项目')
  await click('刷新索引')
  await page.waitForFunction(()=>document.querySelector('button[aria-label="查看服务的文件"]')?.disabled===true)
  // 先尝试查看可选范围，原服务仍有旧关联时不得将同名替身重新选中。取消不改变项目。
  await click('关联目录')
  const options=await choose(ui,'关联目录')
  assert.ok(await field('服务').isDisabled()&&await field('服务原件').isEnabled())
  await button(options,'取消').click()
  await options.waitFor({state:'hidden'})
  await click('解绑服务')
  const confirmation=page.getByRole('dialog',{name:'解除关联'})
  await confirmation.getByText(/手动终端/).waitFor()
  assert.ok((await confirmation.innerText()).includes('保留磁盘文件'))
  await button(confirmation,'确认解绑').click()
  await page.getByText('项目目录 · 2',{exact:true}).waitFor()
  fixture.unchanged()
  await bind(ui,'服务原件')
  await noGrants(ui,3)
  await click('文件与终端')
  await browse(ui,'服务原件')
  await diff(ui,'服务原件')
  await revoked(page,service)
  await shot('重选原件',1280)
  fixture.unchanged()
}

/** T01 只接收已启动的当前实装主窗及本批空截图目录。运行后留在本窗，由上级核验个人问答、退出及安装原件。 */
export async function roots({ui,output}) {
  const {page,app,profile}=ui,watch=watchMainWindow(ui)
  let stage='隔离入口'
  try {
    const fixture=rootsSample(ui),{files,shot}=recorder(ui,output,watch)
    assert.ok(await app.evaluate(({app},profile)=>app.isPackaged&&app.getPath('userData')===profile&&
      app.getPath('sessionData')===profile,profile))
    assert.ok(await page.evaluate(()=>[window.organization,window.checkout,window.manualTerminal].every(fn=>typeof fn==='function')))
    const work={...ui,fixture,shot,field:name=>page.getByLabel(name,{exact:true}),click:name=>button(page,name).click()}
    // 全程仅点击产品入口。拒绝回放等反例只发只读意图，不写入业务库或变更任何服务开关。
    stage='建立项目'
    await resize(work,1440)
    await projects(work)
    await noGrants(work,2)
    stage='增量索引'
    await increment({...work,phase:name=>{stage=name}})
    stage='追加关联'
    await bind(work,'复核')
    stage='同名文件与差异'
    await compare(work)
    stage='跨范围原终端'
    const target=await terminals(work)
    stage='移位与重选'
    await recover(work,target)
    // 只报告实测结果，不携带业务编号、路径、终端记录和 Git 原件。无模型调用的目录组不代替个人实答。
    assert.ok(!ui.errors.length)
    const result={场景:'T01',额外窗口:watch.check(),宽度:widths,零目录项目:true,首次勾选:['前端','服务'],另行关联:'复核',
      未选目录:'小程序',越界链接已排除:true,未知模块单独刷新:1,真实仓库:2,已有工作树:1,同名文件:3,差异:['已暂存','未暂存','未跟踪'],
      原终端位置不变:true,跨范围拒绝回放:true,手动终端退出码:[0,0],移动后阻断:true,同名替身未接管:true,主动重选原件:true,
      原件一致:true,目录未自动授权:true,截图:files}
    safeJson(result)
    return result
  }catch(error){
    // 原始定位失败通常附带路径和正文。只允许固定阶段与当前验收脚本行号离开驱动。
    const line=/w20-roots(?:-sample)?\.mjs:(\d+)/.exec(error?.stack??'')?.[1]
    throw Error('T01 未核实（'+stage+(line?' '+line:'')+'）')
  }finally{watch.end()}
}

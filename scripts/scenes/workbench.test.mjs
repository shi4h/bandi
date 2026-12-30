import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import electron from 'electron'
import {_electron} from 'playwright'

const root=mkdtempSync(join(tmpdir(),'bandi-scene-ui-'))
const html=join(root,'index.html')
const errors=[]
let app,page
before(async()=>{
  await build({entryPoints:['scripts/scenes/workbench.jsx'],bundle:true,jsx:'automatic',
    loader:{'.svg':'dataurl'},outfile:join(root,'ui.js')})
  writeFileSync(html,'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="ui.css"><div id="root"></div><script src="ui.js"></script>')
  const main=join(root,'main.cjs')
  writeFileSync(main,`
    const {app,BrowserWindow}=require('electron')
    app.whenReady().then(()=>{
      const win=new BrowserWindow({width:1440,height:900,show:false,webPreferences:{backgroundThrottling:false}})
      win.loadFile(__dirname+'/index.html')
    })`)
  app=await _electron.launch({executablePath:electron,args:['--user-data-dir='+join(root,'profile'),main],timeout:15000})
  page=await app.firstWindow({timeout:10000})
  page.setDefaultTimeout(3500)
  page.on('pageerror',error=>errors.push(error.message))
  // 等主进程的首次 loadFile 完成后再由测试切换场景。
  await page.locator('.agentJob').first().waitFor()
})
after(async()=>{
  try {await app?.close()} finally {rmSync(root,{recursive:true,force:true})}
  assert.deepEqual(errors,[])
})

/** 载入 scene（合成场景名 string），重建页面状态，按 width（像素 number）设置视口。 */
async function open(scene='base',width=1440) {
  await page.setViewportSize({width,height:900})
  await page.goto(pathToFileURL(html).href+'?scene='+scene)
  await page.locator('.agentJob').first().waitFor()
}
/** 返回 name（可访问名称 string）对应的按钮定位器。 */
function button(name) {
  return page.getByRole('button',{name,exact:true})
}
/** 点击检查栏的 name（标签名 string），返回其内容定位器。 */
async function inspect(name) {
  await page.locator('.inspectorTop').getByRole('button',{name,exact:true}).click()
  return page.locator('.inspectorBody')
}
/** 获取页面实际发出的最后一条非轮询命令，返回命令对象。 */
async function lastCommand() {
  return page.evaluate(()=>window.commands.at(-1))
}
/** 输入 body（草稿 string）并点击当前发送按钮，可在回执到达前返回。 */
async function send(body='检查入口') {
  await page.getByLabel('草稿').fill(body)
  await page.locator('.send').click()
}

test('V1 · 移除最近项目，刷新前的旧回合也不能成为新消息的默认目标',async()=>{
  await open('removeActive')
  await button('server 项目操作').click()
  await page.getByRole('menuitem',{name:'移除项目'}).click()
  await page.locator('.agentWelcome').waitFor()
  assert.equal(await page.locator('.sideItem').count(),0)
  await send('你好')
  assert.equal((await lastCommand()).project,'manager')
})

test('V1 · 测试阶段的看板与班底展示实际测试成员和客户端',async()=>{
  await open('verifying')
  await button('项目看板').click()
  const card=page.locator('[data-task="task0"] .boardOwner')
  assert.match(await card.innerText(),/测试验证/)
  assert.match(await card.innerText(),/Gemini/)
  await button('我的班底').click()
  assert.match(await page.locator('.teamMember').filter({hasText:'测试验证'}).innerText(),/test-1/)
})

test('V1 · 看板筛选并发送，主会话按当前项目走方案流程',async()=>{
  await open('emptyTarget')
  await button('项目看板').click()
  assert.deepEqual(await page.locator('section[data-column]').evaluateAll(nodes=>nodes.map(node=>node.dataset.column)),['待执行','执行中','待确认','已完成'])
  assert.equal(await page.getByLabel('筛选项目').inputValue(),'')
  await page.getByLabel('筛选项目').selectOption('ref')
  await button('成员队列').click()
  assert.equal(await page.getByLabel('筛选项目').inputValue(),'ref')
  await page.getByLabel('看板需求',{exact:true}).fill('新增一个登录功能')
  await button('发送看板需求').click()
  await page.waitForFunction(()=>window.commands.length)
  const command=await lastCommand()
  assert.equal(command.kind,'start')
  assert.equal(command.plan,true)
  assert.equal(command.project,'ref')
  assert.equal(command.tree,undefined)
  assert.equal(command.taskId,undefined)
})

test('V1 · 待我确认打开方案，确认限当前项目、任务、回合和版本',async()=>{
  await open('proposal')
  await button('待我确认').click()
  await page.getByRole('region',{name:'项目任务'}).getByText('登录入口',{exact:true}).click()
  assert.match(await page.getByLabel('需求方案 v2').innerText(),/使用已过期验证码登录/)
  await button('确认执行').click()
  assert.deepEqual(await lastCommand(),{kind:'proposal',action:'confirm',project:'proj',taskId:'task0',job:'job0',version:2})
})

test('V1 · 方案修订保留草稿并绑定原任务，取消按原版本',async()=>{
  await open('proposal')
  await page.getByLabel('草稿').fill('验证码要能重发')
  await button('修订方案').click()
  await page.locator('.send').click()
  assert.equal((await lastCommand()).taskId,'task0')
  assert.equal((await lastCommand()).plan,true)
  await button('取消方案').click()
  assert.equal((await lastCommand()).action,'cancel')
  assert.equal((await lastCommand()).version,2)
})

test('V1 · 核验成功和失败的任务回报分别展示方法、自测与未完成项',async()=>{
  await open('result')
  const cards=page.getByLabel('任务回报')
  const pass=await cards.first().innerText()
  assert.match(pass,/验证通过 · 待验收/)
  assert.match(pass,/登录页已增加过期校验/)
  assert.match(pass,/如何自测.*使用已过期验证码登录/)
  assert.match(pass,/未调度自动交付/)
  assert.match(await cards.last().innerText(),/测试未通过 · 审核未完成/)
  assert.doesNotMatch(await cards.last().innerText(),/验证通过 · 待验收/)
})

test('V1 · 项目记忆菜单与在手任务相互独立，角标绑定正确项目',async()=>{
  await open('unique')
  await page.locator('.sideItem').first().click()
  const target=await page.locator('.taskContext strong').innerText()
  const more=button('client 项目操作')
  assert.match(await more.innerText(),/2/)
  await more.click()
  await page.getByRole('menuitem',{name:'管理灵魂与记忆'}).click()
  await button('编辑灵魂').waitFor()
  assert.equal((await lastCommand()).project,'ref')
  await button('关闭项目记忆').click()
  assert.equal(await page.locator('.taskContext strong').innerText(),target)
})

test('V1 · 项目内置职责可指定客户端和模型，保存仅发送当前项目策略',async()=>{
  await open('result')
  await button('项目设置').click()
  await page.getByText('项目模型分工').click()
  await page.getByLabel('主力开发客户端').selectOption('Gemini')
  await page.getByLabel('主力开发模型 ID').fill('dev-1')
  await button('保存项目设置').click()
  assert.equal((await lastCommand()).project,'proj')
  assert.deepEqual((await lastCommand()).policy.roles,{development:{engine:'Gemini',model:'dev-1'}})
})

test('V1 · 个人清理取消保留原话，影集确认后回主会话，均不提交给项目',async()=>{
  await open('personal')
  await send('帮我清理一下电脑垃圾')
  await button('关闭个人任务').click()
  assert.equal(await page.getByLabel('草稿').inputValue(),'帮我清理一下电脑垃圾')
  await send('xxx文件夹里面有照片 根据照片使用剪映给我生成一个有创意的视频')
  await button('选择文件夹并预览').click()
  await button('确认分镜并制作').click()
  assert.match(await page.getByLabel('个人任务回报').innerText(),/核验本地影集/)
  assert.equal(await page.getByLabel('草稿').inputValue(),'')
  assert.deepEqual(await page.evaluate(()=>window.deskCommands),[{kind:'pick',action:'video'},
    {kind:'execute',id:'snapshot',layout:'landscape',seconds:3,indices:[0]}])
  assert.equal(await lastCommand(),undefined)
})

test('V1 · 嵌入记录页保留侧栏，支持按项目和客户端筛选并直接切回看板',async()=>{
  await open('history')
  await button('Bot 对话记录').click()
  await page.locator('.historyChoices button').first().waitFor()
  assert.equal(await button('项目看板').isVisible(),true)
  await page.getByLabel('记录所属项目').selectOption('proj')
  await page.getByLabel('搜索对话记录').fill('Gemini')
  assert.equal(await page.locator('.historyChoices button').count(),1)
  assert.equal(await page.locator('.agentDesk').isVisible(),false)
  await button('项目看板').click()
  await page.getByLabel('看板需求',{exact:true}).waitFor()
  assert.equal(await page.locator('.botHistory').count(),0)
})

test('V1 · @ 菜单的项目、成员与任务都能从主会话直接选取',async()=>{
  await open('emptyTarget')
  const input=page.getByLabel('草稿')
  const list=page.getByRole('listbox',{name:'提及建议'})
  await input.fill('@')
  assert.deepEqual(await list.locator('h3').allTextContents(),['项目','班底成员','最近任务'])
  await list.getByRole('option',{name:/bandi.*0 项任务/}).click()
  assert.equal(await page.getByLabel('执行项目').inputValue(),'ref')
  await input.fill('@')
  await list.getByRole('option',{name:/代码审核.*Codex/}).click()
  assert.equal(await input.inputValue(),'@代码审核 ')
  await input.fill('@')
  await list.getByRole('option',{name:/ayt这个项目先分析一下/}).click()
  await send('补充登录说明')
  assert.equal((await lastCommand()).taskId,'task0')
})

test('UI04 · 空工作台点击 @ 显示成员和添加入口，Esc 还原选区，输入的搜索词保留',async()=>{
  await open('removeActive')
  await button('server 项目操作').click()
  await page.getByRole('menuitem',{name:'移除项目'}).click()
  await page.locator('.agentWelcome').waitFor()
  const input=page.getByLabel('草稿'),picker=page.locator('.mentionPicker')
  await input.fill('先看这个文件')
  await input.evaluate(node=>node.setSelectionRange(2,4))
  await button('提及项目、成员或任务').click()
  assert.equal(await input.inputValue(),'先看@文件')
  assert.deepEqual(await picker.locator('h3').allTextContents(),['班底成员'])
  assert.equal(await picker.locator('.roleAvatar').count(),8)
  assert.equal(await picker.getByRole('button',{name:'添加项目'}).isVisible(),true)
  await input.press('Escape')
  assert.equal(await input.inputValue(),'先看这个文件')
  await page.waitForFunction(()=>document.activeElement.selectionStart===2&&document.activeElement.selectionEnd===4)
  await input.fill('请＠测试')
  await page.locator('.agentWelcome h1').click()
  assert.equal(await picker.isVisible(),false)
  assert.equal(await input.inputValue(),'请＠测试')
})

test('UI04 · 中途提及支持中文搜索、循环选中和 Enter 插入，输入法确认与无结果均不发送',async()=>{
  await open('emptyTarget')
  const input=page.getByLabel('草稿'),picker=page.locator('.mentionPicker')
  await input.fill('邮箱 a@b.com')
  assert.equal(await picker.count(),0)
  await input.fill('@根本没有这项')
  await input.press('Enter')
  assert.match(await picker.innerText(),/没有匹配项/)
  await input.fill('请检查登录')
  await input.evaluate(node=>node.setSelectionRange(1,1))
  await page.keyboard.insertText('@')
  await input.press('ArrowUp')
  assert.match(await picker.getByRole('option',{selected:true}).textContent(),/ayt这个项目/)
  await input.press('ArrowDown')
  assert.equal(await input.getAttribute('aria-activedescendant'),'mention-0')
  await page.keyboard.insertText('审核')
  assert.equal(await picker.getByRole('option').count(),1)
  await input.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  assert.equal(await input.inputValue(),'请@审核检查登录')
  await input.press('Enter')
  assert.equal(await input.inputValue(),'请@代码审核 检查登录')
  await page.waitForFunction(()=>document.activeElement.selectionStart==='请@代码审核 '.length)
  assert.equal(await lastCommand(),undefined)
  await input.press('Enter')
  assert.equal((await lastCommand()).project,'proj')
})

test('UI04 · 窄窗长草稿的浮层贴合输入框且不挤动布局，按任务号和客户端可分别搜索',async()=>{
  await open('result',390)
  await page.setViewportSize({width:390,height:620})
  const input=page.getByLabel('草稿'),picker=page.locator('.mentionPicker'),composer=page.locator('.mainCompose')
  await input.fill('长草稿\n'.repeat(24))
  const before=await composer.boundingBox()
  await button('提及项目、成员或任务').click()
  const box=await picker.boundingBox(),after=await composer.boundingBox()
  assert.deepEqual(before,after)
  assert.ok(box.y>=0&&box.x>=0&&box.width<=376&&box.x+box.width<=390)
  assert.ok(Math.abs(box.x+box.width-after.x-after.width)<1&&Math.abs(box.y+box.height-after.y+10)<1)
  await input.fill('@task0')
  assert.match(await picker.getByRole('option').textContent(),/登录入口/)
  await input.fill('@Gem')
  await input.press('Enter')
  assert.equal(await input.inputValue(),'@Gemini ')
  assert.equal(await lastCommand(),undefined)
})

test('UI04 · 添加项目取消时保留草稿，成功时绑定宿主返回的项目并移除提及片段',async()=>{
  await open('emptyTarget')
  const input=page.getByLabel('草稿'),add=page.locator('.mentionPicker').getByRole('button',{name:'添加项目'})
  await page.evaluate(()=>{window.cancelAdd=true})
  await input.fill('请分析@新目录')
  await add.click()
  assert.equal(await input.inputValue(),'请分析@新目录')
  await page.evaluate(()=>{window.cancelAdd=false})
  await button('提及项目、成员或任务').click()
  await add.click()
  assert.equal(await input.inputValue(),'请分析')
  await input.press('Enter')
  const command=await lastCommand()
  assert.equal(command.project,'new')
  assert.equal(command.taskId,undefined)
})

test('UI04 · 看板使用同一提及菜单，点名项目后带草稿回主会话，确认发送才派发',async()=>{
  await open('emptyTarget')
  await button('项目看板').click()
  const input=page.getByLabel('看板需求',{exact:true})
  await input.fill('请分析@ban')
  await input.press('Enter')
  const draft=page.getByLabel('草稿')
  assert.equal(await draft.inputValue(),'请分析')
  assert.equal(await lastCommand(),undefined)
  await draft.press('Enter')
  assert.equal((await lastCommand()).project,'ref')
})

test('工作台历史按任务合并多轮，成员按宿主边界筛选，旧记录保留原文，关闭后保留草稿',async()=>{
  await open('history')
  await page.getByLabel('草稿').fill('尚未发送的草稿')
  await button('Bot 对话记录').click()
  const dialog=page.getByRole('dialog',{name:'Bot 对话记录'})
  await dialog.locator('article').first().waitFor()
  assert.equal(await dialog.locator('.historyChoices button').count(),2)
  assert.equal(await dialog.locator('article').count(),2)
  assert.match(await dialog.locator('article').first().textContent(),/密码：\[已隐藏\]/)
  assert.doesNotMatch(await dialog.textContent(),/示例占位符|仅供测试/)
  await dialog.getByLabel('搜索对话记录').fill('示例占位符')
  assert.equal(await dialog.locator('.historyChoices button').count(),0)
  await dialog.getByLabel('搜索对话记录').clear()
  assert.equal(await dialog.getByRole('button',{name:'代码审核'}).count(),0)
  await dialog.getByRole('button',{name:'测试验证'}).click()
  assert.equal(await dialog.locator('article').count(),1)
  assert.match(await dialog.locator('.markdown').innerText(),/校验成功/)
  await button('加载更早对话').click()
  await dialog.getByRole('button',{name:'代码审核'}).click()
  assert.match(await dialog.locator('article').innerText(),/旧版正文分段/)
  assert.match(await dialog.locator('article').innerText(),/旧审核记录/)
  await dialog.getByText('完整回合输出').click()
  assert.match(await dialog.locator('details[open] pre').innerText(),/历史正文/)
  await dialog.getByLabel('搜索对话记录').fill('成果1')
  assert.equal(await dialog.locator('.historyChoices button').count(),1)
  assert.match(await dialog.locator('.historyHeading').innerText(),/other repo/)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.equal(await page.getByLabel('草稿').inputValue(),'尚未发送的草稿')
  assert.equal(await lastCommand(),undefined)
})

test('任务与独立回合直达记录，当前项目窗口不展示其他项目',async()=>{
  for(const scene of ['history','independent','projectFollow']){
    await open(scene,760)
    await page.locator('#job-job0').getByRole('button',{name:/对话记录/}).click()
    const dialog=page.getByRole('dialog',{name:'Bot 对话记录'})
    await dialog.locator('article').first().waitFor()
    assert.equal(await dialog.locator('.historyChoices button').count(),1)
    assert.equal(await dialog.locator('article').count(),scene==='history'?2:1)
    assert.equal(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth),true)
    await button('关闭对话记录').click()
    if(scene==='projectFollow'){
      await page.keyboard.press('Meta+k')
      await page.getByLabel('搜索命令、项目或任务').fill('Bot 对话记录')
      await page.keyboard.press('Enter')
      await dialog.locator('article').first().waitFor()
      assert.doesNotMatch(await dialog.innerText(),/other repo/)
    }
  }
})

test('主会话点名无任务的 bandi 时从新项目根目录开始',async()=>{
  await open('emptyTarget')
  await page.locator('.sideItem').first().click()
  await page.getByLabel('草稿').fill('bandi这个项目有什么可以优化的吗')
  assert.equal(await page.locator('.taskContext strong').innerText(),'新任务 · bandi')
  await page.locator('.send').click()
  const command=await lastCommand()
  assert.equal(command.project,'ref')
  assert.equal(command.taskId,undefined)
  assert.equal(command.tree,undefined)
  await send('继续分析')
  assert.equal((await lastCommand()).project,'ref')
})

test('主会话点名另一项目时解除旧任务和工作树绑定，追问延续新目标',async()=>{
  await open('switchProject')
  await page.locator('.sideItem').first().click()
  await turnOptions()
  await page.getByLabel('参考项目').selectOption('ref')
  await page.getByLabel('草稿').fill('bandi这个项目有什么可以优化的吗')
  assert.equal(await page.locator('.taskContext strong').innerText(),'文档整理')
  assert.match(await page.locator('.agentDesk .bottom .hint').innerText(),/bandi/)
  assert.equal(await page.getByLabel('参考项目').inputValue(),'')
  await page.locator('.send').click()
  const command=await lastCommand()
  assert.equal(command.kind,'start')
  assert.equal(command.project,'ref')
  assert.equal(command.taskId,'task1')
  assert.equal(command.tree,undefined)
  assert.equal(command.reference,undefined)
  assert.equal(command.infer,true)
  await send('再具体一点')
  assert.equal((await lastCommand()).project,'ref')
})

test('主会话点名旧版运行回合，追加成功后追问继续发往该项目',async()=>{
  await open('legacyTarget')
  await page.locator('.sideItem').first().click()
  await send('bandi这个项目有什么可以优化的吗')
  assert.deepEqual(await lastCommand(),{kind:'steer',job:'job1'})
  await send('继续分析')
  assert.deepEqual(await lastCommand(),{kind:'steer',job:'job1'})
})

test('主会话点名切换自动目标后丢弃原目标的参考项目',async()=>{
  await open('switchProject')
  await turnOptions()
  await page.getByLabel('参考项目').selectOption('ref')
  await send('bandi这个项目有什么可以优化的吗')
  assert.equal((await lastCommand()).project,'ref')
  assert.equal((await lastCommand()).reference,undefined)
})

for(const [body,project] of [['继续分析','proj'],['参考 bandi 的处理方式','proj'],['bandi-tools这个项目','proj'],
  ['我想了解一下 bandi 项目','ref'],['引用“bandi这个项目”','proj'],
  ['请帮我分析 bandi 这个项目','ref'],['对比 ayt 和 bandi','manager']])test('主会话项目归属 · '+body,async()=>{
  await open('switchProject')
  await page.locator('.sideItem').first().click()
  await send(body)
  const command=await lastCommand()
  assert.equal(command.project,project)
  assert.equal(command.tree,project==='proj'?'ayt-tree':undefined)
  assert.equal(command.taskId,project==='proj'?'task0':project==='ref'?'task1':undefined)
})

test('主会话点名优先于先前选择的项目，编辑后手选仍可决定本轮目标',async()=>{
  await open('switchProject')
  await turnOptions()
  const picker=page.getByLabel('执行项目')
  await picker.selectOption('proj')
  await page.getByLabel('草稿').fill('bandi这个项目有什么可以优化的吗')
  assert.match(await page.locator('.agentDesk .bottom .hint').innerText(),/bandi/)
  await picker.selectOption('proj')
  await page.locator('.send').click()
  assert.equal((await lastCommand()).project,'proj')
  await send('bandi这个项目有什么可以优化的吗')
  assert.equal((await lastCommand()).project,'ref')
})

test('主会话点名后删除草稿，恢复原任务及工作树',async()=>{
  await open('switchProject')
  await page.locator('.sideItem').first().click()
  await page.getByLabel('草稿').fill('bandi这个项目有什么可以优化的吗')
  await page.getByLabel('草稿').fill('')
  await send('继续分析')
  assert.equal((await lastCommand()).taskId,'task0')
  assert.equal((await lastCommand()).tree,'ayt-tree')
})

test('R11 · 键盘打开、焦点与关闭，菜单可再次打开',async()=>{
  await open()
  await page.getByLabel('草稿').focus()
  await page.keyboard.press('Control+k')
  const query=page.getByLabel('搜索命令、项目或任务')
  await query.waitFor()
  assert.ok(await query.evaluate(node=>document.activeElement===node))
  await page.keyboard.press('Escape')
  await query.waitFor({state:'hidden'})
  await page.evaluate(()=>window.menu('command-palette'))
  await query.waitFor()
  await page.keyboard.press('Control+k')
  await query.waitFor({state:'hidden'})
})

test('R11 · 同名项目显示路径，按路径筛选并跳转',async()=>{
  await open()
  await button('命令面板').click()
  const query=page.getByLabel('搜索命令、项目或任务')
  await query.fill('server')
  const paths=page.locator('.palettePath')
  assert.deepEqual((await paths.allTextContents()).slice(0,2),['/demo/server','/other repo · sample/server'])
  await query.fill('other repo')
  assert.equal(await paths.count(),1)
  await query.press('Enter')
  await turnOptions()
  assert.equal(await page.getByLabel('执行项目').inputValue(),'ref')
})

test('R11 · 命令面板按任务标题跳转并聚焦草稿',async()=>{
  await open()
  await button('命令面板').click()
  const query=page.getByLabel('搜索命令、项目或任务')
  await query.fill('文档整理')
  await query.press('Enter')
  assert.equal(await page.locator('.taskContext strong').textContent(),'文档整理')
  assert.ok(await page.getByLabel('草稿').evaluate(node=>document.activeElement===node))
  await send()
  assert.equal((await lastCommand()).taskId,'task1')
})

/** 从项目标签打开本轮选项。弹层在点击外部时会收起，重复调用只在需要时重新展开。 */
async function turnOptions() {
  const panel=page.getByRole('group',{name:'本轮选项'})
  if(!await panel.isVisible())await button('本轮选项').click()
  await panel.waitFor()
}

test('主会话自动处理 · 输入区保留正文、提及和发送，项目、权限按需展开，空项目也能发消息',async()=>{
  await open('removeActive')
  const bottom=page.locator('.agentDesk .bottom')
  assert.equal(await bottom.locator('select,.trustRow,.composeFooter,.agentTools').count(),0)
  assert.doesNotMatch(await bottom.innerText(),/项目上下文|命令面板|草稿已同步|尚未保存|任务分工/)
  assert.equal(await page.getByLabel('执行项目').isVisible(),false)
  await button('server 项目操作').click()
  await page.getByRole('menuitem',{name:'移除项目'}).click()
  await page.locator('.agentWelcome').waitFor()
  assert.equal(await button('本轮选项').count(),0)
  await send('你好')
  assert.equal((await lastCommand()).project,'manager')
})

test('主会话自动处理 · 窄窗本轮选项可收起，长草稿自动增高，发送按项目默认策略',async()=>{
  await open('emptyTarget',390)
  await turnOptions()
  const panel=page.locator('.turnOptions')
  const bounds=await panel.boundingBox()
  assert.ok(bounds.x>=0&&bounds.x+bounds.width<=390&&bounds.y>=0&&bounds.y+bounds.height<=900)
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'hidden'})
  const draft=page.getByLabel('草稿')
  const height=(await draft.boundingBox()).height
  await draft.fill('检查登录入口\n调整验证码\n补充测试\n验证结果')
  assert.ok((await draft.boundingBox()).height>height)
  await draft.press('Enter')
  assert.equal((await lastCommand()).permission,'edit')
  assert.equal((await lastCommand()).project,'proj')
})

/** 打开任务并选择本轮只读，返回权限按钮定位器。 */
async function temporaryRead() {
  await open()
  await page.locator('.sideItem').first().click()
  await turnOptions()
  const trust=page.locator('.trustPill')
  assert.equal(await trust.textContent(),'自主 · 工作区可写')
  await trust.click()
  assert.equal(await trust.textContent(),'分析')
  return trust
}

test('R12 · 同项目切换再返回，临时权限不串用',async()=>{
  const trust=await temporaryRead()
  await page.locator('.sideItem').last().click()
  assert.equal(await trust.textContent(),'自主 · 工作区可写')
  await page.locator('.sideItem').first().click()
  await send()
  assert.equal((await lastCommand()).permission,'edit')
})

for(const target of ['全部记录','＋ 新任务','独立工作树']) {
  test('R12 · 切到'+target+'时清空旧权限',async()=>{
    const trust=await temporaryRead()
    if(target==='独立工作树') {
      await turnOptions()
      await page.getByLabel(target).check()
    } else await button(target).click()
    assert.equal(await trust.textContent(),'自主 · 工作区可写')
    if(target==='＋ 新任务') {
      await turnOptions()
      await trust.click()
      await button('取消新建').click()
      assert.equal(await trust.textContent(),'自主 · 工作区可写')
    }
    await send()
    const command=await lastCommand()
    assert.equal(command.permission,'edit')
    assert.equal(command.worktree,target==='独立工作树')
    assert.equal(command.taskId,command.worktree?undefined:'task0')
  })
}

test('R12 / S05 · 受理失败保留权限、参考项目和草稿，重试成功仅消费一次',async()=>{
  const trust=await temporaryRead()
  await turnOptions()
  const reference=page.getByLabel('参考项目')
  await reference.selectOption('ref')
  await page.evaluate(()=>{window.failNext=true})
  await send()
  await page.getByText('模拟受理失败').waitFor()
  assert.equal(await trust.textContent(),'分析')
  assert.equal(await reference.inputValue(),'ref')
  assert.equal(await page.getByLabel('草稿').inputValue(),'检查入口')
  await button('发送').click()
  const command=await lastCommand()
  assert.equal(command.kind,'start')
  assert.equal(command.permission,'read')
  assert.equal(command.reference,'ref')
  assert.equal(await reference.inputValue(),'')
  assert.equal(await trust.textContent(),'自主 · 工作区可写')
  await send('再看一次')
  assert.equal((await lastCommand()).reference,undefined)
  assert.equal((await lastCommand()).permission,'edit')
})

for(const next of ['proj','ref']) {
  test('R12 / S05 · 迟到回执保留新权限与重选的参考项目 '+next,async()=>{
    const trust=await temporaryRead()
    await turnOptions()
    const reference=page.getByLabel('参考项目')
    await reference.selectOption('ref')
    await page.evaluate(()=>{window.holdNext=true})
    await send()
    await page.waitForFunction(()=>!!window.release)
    await turnOptions()
    await reference.selectOption('')
    await reference.selectOption(next)
    await trust.click()
    await page.evaluate(()=>window.release())
    await page.waitForFunction(()=>document.querySelector('textarea[aria-label="草稿"]').value==='')
    assert.equal(await reference.inputValue(),next)
    assert.equal(await trust.textContent(),'开发 · 按需确认')
    await send('检查新目标')
    assert.equal((await lastCommand()).reference,next)
    assert.equal((await lastCommand()).permission,'ask')
  })
}

test('S05 · 清空参考选择和切换任务都不会带入旧项目',async()=>{
  await open()
  await turnOptions()
  const reference=page.getByLabel('参考项目')
  await reference.selectOption('ref')
  await reference.selectOption('')
  await send()
  assert.equal((await lastCommand()).reference,undefined)
  await turnOptions()
  await reference.selectOption('ref')
  await page.locator('.sideItem').last().click()
  assert.equal(await reference.inputValue(),'')
  await send()
  assert.equal((await lastCommand()).reference,undefined)
})

test('S06 / S08 · 用户、派发与历史标签分开，压缩回执保留在历史',async()=>{
  await open('compact')
  assert.deepEqual(await page.locator('.userBadge').allTextContents(),['我','总管','历史'])
  assert.match(await page.locator('#job-compact').innerText(),/压缩回执/)
  assert.equal(await (await inspect('成果')).innerText(),'成果1')
  assert.match(await (await inspect('差异')).innerText(),/变更1/)
})

test('R13 / S09 · 验证编号、答复、审批和其他来源分别展示',async()=>{
  await open('review')
  const body=await inspect('复核')
  assert.deepEqual(await body.locator('h3').allTextContents(),['审核结论'])
  assert.deepEqual(await body.locator('section pre').allTextContents(),['验证证据'])
  assert.deepEqual(await body.locator('section small').allTextContents(),['业务答复','操作审批','待审批'])
  assert.deepEqual(await body.locator('section p').allTextContents(),['答复内容','批准一次','确认读取'])
  await body.locator('details > summary').first().click()
  assert.deepEqual(await body.locator('details details summary').allTextContents(),[
    '工具调用 · 伪造审批','工作台操作 · 恢复记录','历史步骤 · 来源待核对 · 旧版步骤'])
})

test('R13 / S09 · 旧回合仅展示原文，切换后复核证据相互隔离',async()=>{
  await open('review')
  await page.locator('.sideItem').first().click()
  const body=await inspect('复核')
  assert.equal(await body.locator('h3').innerText(),'回合原文 · 待核对')
  assert.equal(await body.locator('pre').innerText(),'旧版审核原文')
  assert.doesNotMatch(await body.innerText(),/验证证据|待审批/)
  await page.locator('.sideItem').last().click()
  await inspect('复核')
  assert.match(await body.innerText(),/验证证据/)
  assert.doesNotMatch(await body.innerText(),/旧版审核原文/)
})

for(const width of [1440,1024])test('检查栏折叠 · '+width+' 像素下左侧恢复，保留页签并让出宽度',async()=>{
  await open('review',width)
  const desk=page.locator('.agentDesk')
  const inspector=page.getByLabel('任务检查栏',{exact:true})
  const review=await inspect('复核')
  const initial=await desk.boundingBox()
  const pane=await inspector.boundingBox()
  const hide=button('收起任务检查栏')
  assert.equal(await hide.count(),1)
  assert.equal((await hide.boundingBox()).y,(await button('复核').boundingBox()).y)
  await hide.press('Enter')
  await inspector.waitFor({state:'hidden'})
  const show=button('展开任务检查栏')
  assert.ok(await show.isVisible())
  assert.ok((await show.boundingBox()).x<initial.x)
  await page.waitForFunction(()=>document.activeElement?.classList.contains('restoreInspector'))
  assert.equal(await show.getAttribute('aria-controls'),await inspector.getAttribute('id'))
  assert.ok((await desk.boundingBox()).width>=initial.width+pane.width-1)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await show.press('Space')
  await inspector.waitFor()
  await page.waitForFunction(()=>document.activeElement?.classList.contains('collapseInspector'))
  assert.equal((await desk.boundingBox()).width,initial.width)
  assert.match(await review.innerText(),/验证证据/)
  assert.equal(await show.isVisible(),false)
})

test('检查栏折叠 · 重载记住偏好，窄窗可独立开关，任务中心隐藏恢复按钮',async()=>{
  await open('review')
  const hide=button('收起任务检查栏'),show=button('展开任务检查栏')
  assert.equal(await hide.count(),1)
  await hide.click()
  await open('review')
  assert.ok(await show.isVisible())
  await button('任务中心').click()
  assert.equal(await show.isVisible(),false)
  await button('返回主会话').click()
  await page.setViewportSize({width:900,height:800})
  await button('侧栏').click()
  assert.equal(await show.isVisible(),false)
  await button('关闭侧栏').click()
  await button('任务').click()
  assert.equal(await hide.isVisible(),false)
  assert.match(await (await inspect('复核')).innerText(),/验证证据/)
  await button('关闭任务').click()
  await page.setViewportSize({width:1440,height:900})
  await show.click()
  await open('review')
  assert.ok(await hide.isVisible())
})

for(const width of [1440,1024,960]) {
  test('R13 / S09 · '+width+' 像素下检查栏可用',async()=>{
    await open('review',width)
    const inspector=page.getByLabel('任务检查栏')
    if(width<1024) {
      assert.equal(await inspector.isVisible(),false)
      await button('任务').click()
    }
    assert.match(await (await inspect('复核')).innerText(),/验证证据/)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(width<1024) {
      await button('关闭任务').click()
      await inspector.waitFor({state:'hidden'})
    }
  })
}

test('R14 · 顶栏与检查栏定位相应表单，答复绑定回合编号',async()=>{
  await open('notice')
  // 记录实际滚动目标，避免依赖小样本是否足以产生滚动条。
  await page.evaluate(()=>{
    const scroll=Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView=function(options) {
      window.destination=this.id
      scroll.call(this,options)
    }
  })
  const triage=page.locator('.triageBar')
  assert.equal(await triage.innerText(),'待你确认 2 项')
  await triage.click()
  assert.equal(await page.evaluate(()=>window.destination),'approval-job1-ask')
  const body=await inspect('任务')
  assert.match(await body.innerText(),/待你确认 · 2/)
  await body.getByText(/读取登录入口/).click()
  assert.equal(await page.evaluate(()=>window.destination),'approval-job0-ask')
  await page.locator('#approval-job0-ask button').click()
  assert.deepEqual(await lastCommand(),{kind:'answer',job:'job0',approval:'ask',value:'拒绝'})
  await page.locator('.sideItem').first().click()
  assert.equal(await triage.innerText(),'待你确认 1 项')
  assert.match(await (await inspect('任务')).innerText(),/3 项待确认/)
})

test('R14 · 合并偏好跨刷新保留，关闭时显示重复项',async()=>{
  await open('notice')
  await button('项目设置').click()
  const merge=page.getByLabel('合并重复提醒')
  assert.ok(await merge.isChecked())
  await merge.uncheck()
  await button('关闭项目设置').click()
  await page.reload()
  assert.equal(await page.locator('.triageBar').innerText(),'待你确认 3 项')
  await button('项目设置').click()
  assert.equal(await merge.isChecked(),false)
  await merge.check()
  await button('关闭项目设置').click()
  assert.equal(await page.locator('.triageBar').innerText(),'待你确认 2 项')
})

test('R15 · 交接设置展示适用范围并提交当前项目',async()=>{
  await open()
  await button('项目设置').click()
  const handoff=page.getByLabel('将收尾信息补入任务上下文')
  assert.equal(await handoff.isChecked(),false)
  assert.match(await page.locator('#handoffScope').innerText(),/未引用其他项目/)
  await handoff.check()
  await button('保存项目设置').click()
  const command=await lastCommand()
  assert.equal(command.kind,'save')
  assert.equal(command.project,'proj')
  assert.equal(command.policy.handoff,true)
})

test('R15 · 可查看旧交接摘要，仅确认后请求清空当前项目',async()=>{
  await open()
  await inspect('任务')
  const summary=page.locator('.handoff summary')
  assert.match(await summary.innerText(),/最近 2 条/)
  await summary.click()
  assert.deepEqual(await page.locator('.handoff p').allTextContents(),['摘要甲','摘要乙'])
  const clear=button('清空旧版交接摘要')
  page.once('dialog',dialog=>dialog.dismiss())
  await clear.click()
  assert.equal(await lastCommand(),undefined)
  page.once('dialog',dialog=>dialog.accept())
  await clear.click()
  assert.deepEqual(await lastCommand(),{kind:'forget',project:'proj'})
})

for(const [name,action] of [['恢复执行','resume'],['取消执行','cancel']]) {
  test('V03 · 设置变化时展示差异并支持'+name,async()=>{
    await open('pending')
    const job=page.locator('#job-job0')
    assert.equal(await job.locator('.pill').innerText(),'执行设置已变化，待核实')
    assert.equal(await job.getByRole('alert').innerText(),'审核：关→开')
    await button(name).click()
    assert.deepEqual(await lastCommand(),{kind:'control',job:'job0',action})
  })
}

test('V04 · 唯一活动任务的撤销直接追加到原任务',async()=>{
  await open('dispatch')
  assert.ok(await button('追加要求').isVisible())
  await send('别推了')
  const command=await lastCommand()
  assert.equal(command.kind,'start')
  assert.equal(command.taskId,'task0')
  assert.equal(command.infer,false)
})

test('V04 / V06 · 同名派发显示路径与授权，按分工编号确认',async()=>{
  await open('dispatch')
  const cards=page.locator('.assignment')
  assert.deepEqual(await cards.locator('small').allTextContents(),['确认派发时授权：提交(commit)、推送(push)','不会自动交付'])
  for(const [i,path] of ['/demo/server','/other repo · sample/server'].entries()) {
    const name='server · '+path
    const card=cards.nth(i)
    assert.equal(await card.getAttribute('aria-label'),name)
    assert.equal(await card.locator('b').innerText(),name)
    assert.equal(await card.locator('button').getAttribute('aria-label'),'派发任务 · '+name)
    const row=page.locator('#job-job'+i)
    assert.equal(await row.getAttribute('aria-label'),name)
    assert.ok((await row.locator('.agentMeta').innerText()).includes(name))
  }
  await cards.last().locator('button').click()
  assert.deepEqual(await lastCommand(),{kind:'dispatch',job:'plan',assignment:'send-1'})
})

test('V06 · 任务中心同名项目行和筛选项可区分，筛选后绑定正确目标',async()=>{
  await open('dispatch')
  await button('任务中心').click()
  const rows=page.locator('.taskExplorer .jobLink')
  const filter=page.getByLabel('筛选项目')
  for(const [i,path] of ['/demo/server','/other repo · sample/server'].entries()) {
    const name='server · '+path
    const option=filter.locator('option').nth(i+1)
    assert.equal(await option.textContent(),name)
    assert.equal(await option.getAttribute('aria-label'),name)
    assert.ok((await rows.nth(i).innerText()).includes(name))
    assert.ok((await rows.nth(i).getAttribute('aria-label')).startsWith(name+' · '))
  }
  await filter.selectOption('ref')
  assert.equal(await rows.count(),1)
  await rows.click()
  await send()
  assert.equal((await lastCommand()).project,'ref')
  assert.equal((await lastCommand()).taskId,'task1')
})

test('V06 · 唯一名称沿用原有标题',async()=>{
  await open('unique')
  assert.deepEqual(await page.locator('.assignment b').allTextContents(),['server','client'])
  assert.equal(await page.locator('.assignment button[aria-label]').count(),0)
  await button('任务中心').click()
  assert.deepEqual(await page.getByLabel('筛选项目').locator('option').allTextContents(),['所有项目','server','client'])
  assert.doesNotMatch(await page.locator('.taskExplorer').innerText(),/\/demo|other repo/)
})

test('W04 · 早期记录中的派发卡扩大授权时，展示新范围并等待第二次确认',async()=>{
  await open('reconfirm')
  await button('加载更早记录').click()
  const card=page.locator('.assignment')
  assert.equal(await card.locator('small').innerText(),'不会自动交付')
  await card.locator('button').click()
  await page.getByText(/交付范围已变化/).waitFor()
  assert.equal(await card.locator('small').innerText(),'确认派发时授权：提交(commit)、推送(push)')
  assert.deepEqual(await page.evaluate(()=>window.commands.map(row=>row.assignment)),['old'])
  await card.locator('button').click()
  assert.deepEqual(await lastCommand(),{kind:'dispatch',job:'plan',assignment:'new'})
  assert.ok(await card.locator('button').isDisabled())
})

for(const scene of ['projectFollow','projectFollowTree','projectFollowAsk'])
  test('W05 · 项目页向主会话的活动回合撤销推送 · '+scene,async()=>{
    await open(scene)
    if(scene==='projectFollowTree')await button('继续此工作树').click()
    await send('别推了')
    assert.deepEqual(await lastCommand(),{kind:'steer',job:'job0'})
  })

for(const scene of ['independent','independentPage','managedPage'])for(const body of ['别推了','修复样式，别推了'])
  test('X04 · 主会话撤销交给宿主核对全部候选 · '+scene+' · '+body,async()=>{
    await open(scene)
    await send(body)
    const command=await lastCommand()
    assert.equal(command.kind,'start')
    assert.equal(command.project,'proj')
    assert.equal(command.unfocused,true)
    if(scene!=='managedPage')assert.equal(command.infer,true)
  })

test('X04 · 普通要求仍直接追加到独立回合',async()=>{
  await open('independent')
  await send('调整入口')
  assert.deepEqual(await lastCommand(),{kind:'steer',job:'job0'})
})

for(const mode of ['全部记录','已聚焦','普通追加'])test('Q01 · 一个活动和一个暂停任务 · '+mode,async()=>{
  await open('unfinished')
  if(mode==='已聚焦')await page.locator('.sideItem').first().click()
  await send(mode==='普通追加'?'调整入口':'别推了')
  const command=await lastCommand()
  assert.equal(command.kind,'start')
  assert.equal(command.infer,mode==='全部记录')
  assert.equal(command.taskId,'task0')
})

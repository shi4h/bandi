import {samples} from './samples.mjs'
import {_electron} from 'playwright'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import electron from 'electron'

// 同时隔离 Electron 数据目录和工具搜索路径，不能使用已安装客户端或已有数据库。
const mac=process.platform==='darwin'
const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-ui-'))
// Mac 复跑使用本轮独立目录，避免改写 Windows 已归档的验收截图。
if (mac) {
  const created=lstatSync(root,{bigint:true})
  process.once('exit',()=>{
    const current=lstatSync(root,{bigint:true})
    if (current.dev!==created.dev||current.ino!==created.ino||realpathSync.native(root)!==root)
      throw Error('实窗临时目录已变化，请核实后清理')
    rmSync(root,{recursive:true})
  })
}
const env={...process.env,APPDATA:root,LOCALAPPDATA:root}
for(const key of Object.keys(env)) if(key.toLowerCase()==='path') delete env[key]
env.PATH=root
const shots=mac?join(root,'screenshots'):resolve('docs/evidence/p1')
mkdirSync(shots,{recursive:true})
const app=await _electron.launch({executablePath:electron,args:['--user-data-dir='+root,resolve('.')],env})
try {
  assert.equal(await app.evaluate(({app})=>app.getPath('userData')),root)
  const page=await app.firstWindow()
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const byName=name=>page.getByRole('button',{name,exact:true})
  const shot=name=>page.screenshot({scale:'css',path:join(shots,name+'.png')})
  const draft=page.getByRole('textbox',{name:'草稿'})
  await draft.waitFor()
  if (mac) {
    // 原生按钮与页面按钮不能重叠。隐藏后触发系统激活事件，核对仍是同一扇可见窗口。
    assert.equal(await page.locator('.bar .winClose').count(),0)
    const left=await page.locator('.bar .brand').evaluate(el=>el.getBoundingClientRect().left)
    const bounds=await app.evaluate(({app,BrowserWindow})=>{
      const [win]=BrowserWindow.getAllWindows()
      win.hide()
      app.emit('activate')
      return {visible:win.isVisible(),count:BrowserWindow.getAllWindows().length,buttons:win.getWindowButtonPosition()}
    })
    assert.ok(bounds.visible&&bounds.count===1&&bounds.buttons&&left>bounds.buttons.x+54)
  }
  // 未安装工具时可用，伪造命令和文件入口在主进程被拒绝。
  assert.equal(await page.locator('aside').getByText('未检测到',{exact:true}).count(),2)
  assert.equal(await page.evaluate(async()=> (await window.bandi.request({op:'terminal'})).error),'INVALID_REQUEST')
  // 普通应用复用同一界面构建，不能因此取得文件、终端、审批或独立复核演练的任何入口。
  assert.ok(await page.evaluate(()=>!window.reviewDelivery&&!window.actionApproval&&!window.onActionChange&&
    !window.fileTrial&&!window.checkout&&!window.manualTerminal&&!window.onManualTerminal))
  for(const width of [1440,1280,1024]) {
    await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,800),width)
    await page.waitForFunction(w=>innerWidth===w,width)
    assert.equal(await page.locator('aside').isVisible(),width>1120)
    assert.ok(await page.locator('.top').getByText('个人空间').isVisible())
    await shot('空状态-'+width)
    // 宽屏折叠后可重新展开；窄屏聚焦关闭，退出后还原焦点。
    await byName('切换详情').click()
    if(width===1024) {
      assert.ok(await byName('关闭详情').evaluate(el=>el===document.activeElement))
      await shot('详情-1024')
      await page.keyboard.press('Escape')
      assert.ok(await byName('切换详情').evaluate(el=>el===document.activeElement))
    } else {
      assert.ok(!await page.locator('aside').isVisible())
      await byName('切换详情').click()
    }
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,850))
  await draft.fill('个人草稿')
  await byName('资料 Bot').click()
  await page.waitForFunction(()=>document.querySelector('h2').textContent==='资料 Bot')
  assert.equal(await draft.inputValue(),'')
  await byName('主会话').click()
  await page.waitForFunction(()=>document.querySelector('h2').textContent==='主会话')
  assert.equal(await draft.inputValue(),'个人草稿')
  // 空命令文件只供元数据探测，不运行。受限时仍不可发送。
  if (mac) {
    writeFileSync(join(root,'codex'),'',{flag:'wx',mode:0o700})
    writeFileSync(join(root,'agy'),'',{flag:'wx',mode:0o600})
  } else writeFileSync(join(root,'codex.cmd'),'')
  await page.locator('aside').getByText('重新检测').click()
  const tools=page.locator('aside .pair.spread')
  await tools.filter({hasText:'Codex'}).getByText('受限',{exact:true}).waitFor()
  assert.ok(await tools.filter({hasText:'Antigravity'}).getByText('未检测到',{exact:true}).isVisible())
  assert.ok(await byName('发送').isDisabled())
  await shot('工具受限')
  const paths=samples(root)
  // 仅替代操作系统选框的用户返回值，真实窗口、文件、SQLite 和解析器贯通。
  await app.evaluate(({dialog},paths)=>{
    let canceled=true
    dialog.showOpenDialog=async()=>{
      if(canceled) {canceled=false;return {canceled:true,filePaths:[]}}
      return {canceled:false,filePaths:paths}
    }
  },paths)
  await byName('选择资料').click()
  await byName('整理资料').click()
  const modal=page.getByRole('dialog',{name:'资料预览'})
  await modal.waitFor()
  await shot('混合选择')
  await byName('取消').click()
  assert.equal(await page.locator('.chip').count(),0)
  await byName('选择资料').click()
  // 逐份选择准确原文。出现公式的行和整表不能加入。
  const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']
  for(const [i,label] of locations.entries()) {
    const part=modal.locator('.source').nth(i).getByText(label,{exact:true})
    await part.click()
    await shot('出处-'+(i+1))
  }
  assert.ok(await modal.getByText('工作表 1 · 第 9 行').locator('..').locator('input').isDisabled())
  assert.ok(!(await modal.innerText()).includes('99999'))
  await byName('确认引用').click()
  await modal.waitFor({state:'hidden'})
  assert.equal(await page.locator('aside .reference').count(),3)
  await shot('三份引用')
  // 使用 09 的问题核对选区，检查三档屏幕均可看到接收方、来源和独立准入结论。
  const question='两份记录对上线日期的说法一致吗？'
  await draft.fill(question)
  await byName('核对发送内容').click()
  const review=page.getByRole('region',{name:'发送前核对'})
  await review.waitFor()
  assert.equal(await review.locator('.reviewBox .pair').count(),3)
  for(const label of locations) assert.ok((await review.innerText()).includes(label))
  assert.equal(await review.locator(':scope > .pair').count(),4)
  assert.ok((await review.innerText()).includes('Codex'))
  assert.ok(!(await review.innerText()).includes('不可读.md'))
  for(const width of [1440,1280,1024]) {
    await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,850),width)
    await page.waitForFunction(w=>innerWidth===w,width)
    assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth))
    assert.ok(await byName('发送').isDisabled())
    await shot('发送核对-'+width)
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,850))
  await byName('关闭核对').click()
  assert.equal(await draft.inputValue(),question)
  await byName('核对发送内容').click()
  await review.waitFor()
  await byName('移除周三评审.md').click()
  await page.waitForFunction(()=>document.querySelectorAll('.chip').length===2)
  assert.equal(await page.locator('aside .reference').count(),2)
  assert.equal(await review.count(),0)
  // 先确认移除同步改变清单，接着改动草稿，旧核对结果应立即消失。
  await byName('核对发送内容').click()
  await review.waitFor()
  assert.equal(await review.locator('.reviewBox .pair').count(),2)
  assert.ok(!(await review.innerText()).includes('周三评审'))
  await draft.fill('个人草稿')
  assert.equal(await review.count(),0)
  // 回查时再次读取该版本，替换后的正文不得显示。
  writeFileSync(paths[0],'不应显示的替换正文')
  // 顺序和目标分别断言，防止随机主键排序让同名替换用例误点另一份资料。
  assert.match(await page.locator('.chip').first().innerText(),/周一例会/)
  await page.locator('.chip').getByText(/周一例会/).click()
  await modal.getByText('资料已变化，请重新选择').waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes('不应显示'))
  assert.ok(await byName('确认引用').isDisabled())
  // 单行错误弹窗应随内容收缩，避免对话框默认定位撑满可用高度。
  assert.ok((await modal.boundingBox()).height<400)
  await shot('同名变化')
  await byName('取消').click()
  console.log('SRC-01 混合选择、原文定位、移除和版本验证通过')
  // 同名变化时核对返回明确失败。移除后只剩任务单，本次覆盖不持久化为默认配置。
  await byName('核对发送内容').click()
  await page.getByText('资料已变化或不可读，请移除或重新选择').waitFor()
  await byName('移除周一例会.md').click()
  await page.getByLabel('本次引擎',{exact:true}).selectOption({label:'Antigravity'})
  await byName('核对发送内容').click()
  try {
    await page.getByText('Antigravity 未通过个人问答验证，已保留草稿').waitFor()
  } catch (error) {
    // 资料移除与引擎切换相邻时，区分版本冲突、未保存和核对失效。错误日志不输出草稿或路径。
    console.error('核对未完成',await page.evaluate(()=>({
      conflict:document.body.innerText.includes('草稿版本已变化'),
      dirty:document.body.innerText.includes('尚未保存'),
      override:document.querySelector('.compose select')?.value==='Antigravity',
      references:document.querySelectorAll('.chip').length,
      offline:document.body.innerText.includes('本地服务失联')
    })))
    throw error
  }
  assert.ok((await review.innerText()).includes('隔离登录'))
  assert.equal(await review.locator('.reviewBox .pair').count(),1)
  await shot('覆盖预检')
  console.log('CHAT-02 发送前核对、来源更新、两引擎缺证拦截通过')
  await byName('资料 Bot').click()
  await page.waitForFunction(()=>document.querySelector('h2').textContent==='资料 Bot')
  assert.equal(await draft.inputValue(),'')
  assert.equal(await page.locator('.chip').count(),0)
  assert.equal(await page.locator('select').inputValue(),'')
  // 合成事件仅模拟输入法按键，不代替真人输入法验收。
  await draft.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229})
  await byName('核对发送内容').click()
  await page.getByText('请先输入问题').waitFor()
  // 空输入时实际键入 @ 打开预览，Esc 取消不得把资料带入另一对话。
  await draft.press('Shift+Digit2')
  await modal.waitFor()
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  assert.equal(await page.locator('.chip').count(),0)
  await draft.fill('另一条独立草稿')
  await byName('主会话').click()
  await page.waitForFunction(()=>document.querySelector('h2').textContent==='主会话')
  await page.reload()
  await draft.waitFor()
  assert.equal(await draft.inputValue(),'个人草稿')
  assert.equal(await page.locator('.chip').count(),1)
  assert.equal(await page.locator('select').inputValue(),'Antigravity')
  // 仅中止本次临时工作窗口的本地服务。重连前可继续写，不能重新发送。
  await app.evaluate(({app})=>{
    const service=app.getAppMetrics().find(p=>p.name==='班底本地服务')
    if(!service) throw Error('未找到本次本地服务')
    process.kill(service.pid)
  })
  await byName('重新连接').waitFor()
  await draft.fill('离线编辑保留')
  await shot('服务失联')
  await byName('重新连接').click()
  await byName('重新连接').waitFor({state:'hidden'})
  await page.getByText('草稿已同步').waitFor()
  assert.equal(await draft.inputValue(),'离线编辑保留')
  await byName('资料 Bot').click()
  await page.waitForFunction(()=>document.querySelector('h2').textContent==='资料 Bot')
  assert.equal(await draft.inputValue(),'另一条独立草稿')
  assert.ok(await byName('发送').isDisabled())
  console.log('CHAT-01 失效、覆盖、独立草稿、重载、失联重连通过')
  assert.deepEqual(errors,[])
  console.log('BASE-03 三档布局、键盘、受限工具和草稿通过')
} finally {
  // 实窗断言失败时可能仍有未同步草稿，原生退出确认会遮住首个错误。仅在本次临时窗口清理时允许离开。
  await app.evaluate(({app,dialog},root)=>{
    if (app.getPath('userData')!==root) throw Error('测试窗口归属异常')
    // 失联或仅剩草稿时标题不变，正文却可能不含“待核实”。旧判定会取消退出并遮住原断言。
    dialog.showMessageBoxSync=(_window,options)=>options.title==='关闭工作空间'?1:0
  },root)
  await app.close()
}

// 窗口退出后只读检查本次临时库，核对尝试、草稿和已选引用数量。
const counts=execFileSync(electron,['-e',`
  const db=new (require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true})
  console.log(JSON.stringify(db.prepare("SELECT (SELECT count(*) FROM attempts) attempts, (SELECT count(*) FROM sources) refs, (SELECT count(*) FROM chats WHERE body!='') drafts").get()))
  db.close()
`,join(root,'bandi-p1.sqlite')],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}})
assert.deepEqual(JSON.parse(counts.toString()),{attempts:0,refs:1,drafts:2})
console.log('实窗退出后只读核对',counts.toString())

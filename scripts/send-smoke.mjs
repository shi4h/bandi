import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import electron from 'electron'
import {_electron} from 'playwright'
import {samples} from './samples.mjs'

/** 真实任务验证在同一回合内等待客户端返回。仅把独立副本中该项的等待期扩大到控制端时限，不改正式超时或重发。 */
async function trialMain(folder) {
  const source=readFileSync('desktop/main.ts','utf8')
  const site='const timer=setTimeout(fail,8000)'
  assert.equal(source.split(site).length,2,'请核实试验窗口的等待位置')
  // 普通聊天、导出和其他操作仍沿用原预算。丢回执由测试服务在首版确实落库后单独注入。
  const contents=source.replace(site,"const timer=setTimeout(fail,cmd.op==='task.confirm'?135000:8000)")
  await build({stdin:{contents,loader:'ts',sourcefile:'trial-main.ts',resolveDir:resolve('desktop')},
    bundle:true,platform:'node',target:'node24',outfile:join(folder,'main.cjs'),external:['electron','node-pty']})
}

/** 从本次构建仅复制窗口所需文件。测试服务单独编译，生产目录和正式构造函数均不写入。 */
async function makeApp({folder,profile,providerPath,withTask}) {
  mkdirSync(folder)
  writeFileSync(join(folder,'package.json'),JSON.stringify({name:'bandi-window-test',main:'main.cjs'}))
  for (const file of ['main.cjs','preload.cjs','ui'])
    cpSync(resolve('dist',file),join(folder,file),{recursive:true})
  if (withTask&&providerPath==='scripts/task-trial-provider.ts') await trialMain(folder)
  // 宿主仅在本次空目录编译固定的问答入口，不再用文本替换修改服务构造函数。
  const setup=join(folder,'question-setup.ts')
  const source=JSON.stringify(resolve(providerPath).replaceAll('\\','/'))
  writeFileSync(setup,`import {questionDriver,instanceId,driverKind${withTask?',harness':''}} from ${source}
    /** 本次样本只登记 Codex。仅任务验收包另有单独验证的任务执行器。 */
    export function __QUESTION_SETUP__(providers,scopeId) {
      providers.register({scopeId,engine:'Codex',instanceId,driverKind,available:()=>true,ports:{question:questionDriver}})
      providers.select(scopeId,instanceId,'question')
      return ${withTask?'harness':'undefined'}
    }`,{flag:'wx'})
  await build({entryPoints:['desktop/service.ts'],inject:[setup],define:{__QUESTION_PROFILE__:JSON.stringify(profile)},
    bundle:true,platform:'node',target:'node24',outfile:join(folder,'service.cjs'),external:['electron','node-pty']})
}

/** 仅保留系统目录和显式指定的测试变量，应用数据、临时文件及工具搜索均在本次目录。 */
function environment(root,extra={}) {
  for (const [key,value] of Object.entries(extra))
    assert.ok(/^BANDI_[A-Z0-9_]+$/.test(key)&&typeof value==='string','仅允许显式的班底测试参数')
  return {SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,TEMP:root,TMP:root,
    USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root,...extra}
}

/** 给独立驱动提供临时窗口及路径。接收方模块须显式传入，回调退出时统一关闭窗口。 */
export async function withSendWindow({providerPath,env,withTask=false},run) {
  const root=mkdtempSync(join(tmpdir(),'bandi-send-'))
  const profile=join(root,'profile'),folder=join(root,'app')
  mkdirSync(profile)
  await makeApp({folder,profile,providerPath,withTask})
  // 传入新目录并再次核对运行时路径，避免复用已启动的正式窗口或其他测试会话。
  const app=await _electron.launch({executablePath:electron,args:['--user-data-dir='+profile,folder],
    env:environment(root,env)})
  try {
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile)
    const page=await app.firstWindow()
    page.setDefaultTimeout(8000)
    // 独立测试只接受此窗口关于离开未决记录的提示，避免重载或异常退出时等待人工选择。
    await app.evaluate(({dialog})=>{
      // 新退出清单可能只含待验收或编辑。仅在本轮隔离窗收尾时放行退出，不自动同意其他业务决定。
      dialog.showMessageBoxSync=(_window,options)=>options.title==='关闭工作空间'||options.message.includes('待核实')?1:0
    })
    const errors=[]
    page.on('pageerror',error=>errors.push(error.name))
    const result=await run({app,page,root,profile})
    assert.deepEqual(errors,[],'窗口运行时出现异常')
    return result
  } finally {await app.close()}
}

/** 精确定位操作名，避免核对或确认按钮误命中旁边的其他入口。 */
function button(container,name) {
  return container.getByRole('button',{name,exact:true})
}

/** files 与 locations 按顺序一一对应。仅准备虚构问题和授权选区，返回核对区域，不自动确认。 */
export async function prepareQuestion({app,page,question,files=[],locations=[]}) {
  assert.equal(files.length,locations.length)
  if (files.length) {
    // 只替代系统文件选择器的返回结果，资料解析、位置选择和确认仍走实际界面。
    await app.evaluate(({dialog,app},paths)=>{
      // 同版安装入口已锁定当批虚构材料。不能通过后置替身绕过选框或冒用另一批同名文件。
      if(app.isPackaged&&Object.getOwnPropertyDescriptor(dialog,'showOpenDialog')?.writable===false)return
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:paths})
    },files)
    await button(page,'选择资料').click()
    const modal=page.getByRole('dialog',{name:'资料预览'})
    for (const [i,label] of locations.entries())
      await modal.locator('.source').nth(i).getByText(label,{exact:true}).click()
    await button(modal,'确认引用').click()
    await modal.waitFor({state:'hidden'})
  }
  // 等待新的核对区实际可见，避免将本地保存草稿的完成误作允许发送。
  await page.getByRole('textbox',{name:'草稿'}).fill(question)
  await button(page,'核对发送内容').click()
  const review=page.getByRole('region',{name:'发送前核对'})
  await review.waitFor()
  return review
}

const shots=resolve('docs/evidence/p1-send')
const question='【模拟】两份记录对上线日期的说法一致吗？'
const partial='【模拟】响应中断时保留了哪些文字？'
const lost='【模拟】失联后能确认最终结果吗？'
const next='【模拟】下一题草稿，暂不发送。'

/** 只读打开当前测试副本的新库，不返回任何问题或正文。按原会话核实每条尝试与领取次数。 */
function ledger({root,profile}) {
  assert.equal(profile,join(root,'profile'))
  const inspect=[
    "const db=new (require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true})",
    "const rows=db.prepare('SELECT a.id,a.state,a.calls,c.title FROM attempts a LEFT JOIN chat_history h ON h.attemptId=a.id LEFT JOIN chats c ON c.id=a.chat AND c.scope=a.scope ORDER BY h.cursor').all()",
    'console.log(JSON.stringify(rows))',
    'db.close()'
  ].join('\n')
  // 使用项目自带的 Electron 运行时读取 SQLite。独立调用计数用于发现数据库以外的误重发。
  const rows=JSON.parse(execFileSync(electron,['-e',inspect,join(profile,'bandi-p1.sqlite')],
    {encoding:'utf8',env:{...environment(root),ELECTRON_RUN_AS_NODE:'1'},stdio:['ignore','pipe','pipe']}))
  const calls=join(root,'app','simulated-calls')
  assert.equal(existsSync(calls)?readFileSync(calls,'utf8').length:0,rows.length)
  return rows
}

/** 只对指定问题断言状态，避免其他成功记录遮住失败或未知。 */
async function answer(page,body,state) {
  const item=page.locator('article').filter({hasText:body})
  await item.locator('.pill').filter({hasText:state}).waitFor()
  assert.equal(await item.locator('.pill').innerText(),state)
  assert.equal(await item.locator('.user').innerText(),body)
  return item
}

/** 同时检查页面与主栏的实际宽度。截图保留当前滚动位置，确认按钮须能直接操作。 */
async function capture({page,width},region,name) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.ok(await region.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await page.screenshot({scale:'css',path:join(shots,name+'-'+width+'.png')})
}

/** 确认的是当前核对过的草稿。受理后检查文字、资料和本次引擎覆盖均从编辑区解除。 */
async function confirm(page,review) {
  await button(review,'确认发送').click()
  await review.waitFor({state:'hidden'})
  await page.getByText('已受理，请在对话记录中查看结果',{exact:true}).waitFor()
  assert.equal(await page.getByRole('textbox',{name:'草稿'}).inputValue(),'')
  assert.equal(await page.getByLabel('本次引擎',{exact:true}).inputValue(),'')
  assert.equal(await page.locator('.chip').count(),0)
}

/** 在原记录仍在回答时切走，等持久化后检查另一会话，确保回执没有跟随当前视图。 */
async function verifySwitch(context) {
  const {page,root}=context
  await answer(page,question,'回答中')
  await button(page,'资料 Bot').click()
  await page.locator('.top').getByRole('heading',{name:'资料 Bot',exact:true}).waitFor()
  // 新会话保留一份独立草稿。放行模拟回执后，等到原会话确实已收到结果。
  const draft=page.getByRole('textbox',{name:'草稿'})
  await draft.fill(next)
  await page.getByText('草稿已同步').waitFor()
  writeFileSync(join(root,'app','switched'),'1')
  const deadline=Date.now()+12000
  // 读库不能和本次归并争用同一文件锁。先等服务执行完本轮同步回调，再核对终态。
  while (!existsSync(join(root,'app','returned'))) {
    if (Date.now()>=deadline) throw Error('切换后未返回模拟结果')
    await delay(100)
  }
  assert.equal(ledger(context)[0]?.state,'completed')
  // 先检查仍打开的另一聊天，避免重载复原状态后掩盖临时串入的回执或误清空的草稿。
  assert.equal(await page.locator('article').count(),0)
  assert.equal(await draft.inputValue(),next)
  // 另一聊天刷新仍须空白，且不应被迟到的成功回执清稿。
  await page.reload()
  await page.locator('.top').getByRole('heading',{name:'资料 Bot',exact:true}).waitFor()
  assert.equal(await page.locator('article').count(),0)
  assert.equal(await draft.inputValue(),next)
  await button(page,'主会话').click()
  const item=await answer(page,question,'已完成')
  assert.match(await item.locator('.msg').innerText(),/【模拟】两份记录不一致。/)
  assert.deepEqual(await item.locator('.citation').allInnerTexts(),['周一例会.md · 第 3 段','周三评审.md · 第 5 段'])
  assert.equal(await draft.inputValue(),'')
  await capture(context,item,'已完成')
}

/** 分别制造明确失败和失联，检查非定稿回执不会开放后续任务或记忆。 */
async function verifyIncomplete(context,body,state,fragment) {
  const {page}=context
  const review=await prepareQuestion({...context,question:body})
  assert.equal(await review.locator('.reviewBox .pair').count(),0)
  await confirm(page,review)
  const item=await answer(page,body,state)
  assert.equal(await item.locator('.msg').innerText(),fragment)
  assert.ok(await item.locator('.warm').isVisible())
  assert.equal(await item.getByRole('button').count(),0)
}

/** 未知结果保持占用。重载后尝试核对下一题，原尝试、草稿和传输计数必须保持不变。 */
async function verifyUnknown(context) {
  const {page}=context
  const before=ledger(context)
  assert.deepEqual(before.map(r=>r.state),['completed','failed','unknown'])
  assert.ok(before.every(r=>r.calls===1&&r.title==='主会话'))
  const history=page.getByRole('region',{name:'对话记录'})
  const original=await history.innerText()
  await page.reload()
  await answer(page,lost,'待核实')
  assert.equal(await history.innerText(),original)
  await capture(context,history,'异常回执')
  // 若前端允许核对，服务须拒绝后续问题且不丢失草稿。禁用按钮也不允许出现确认入口。
  const draft=page.getByRole('textbox',{name:'草稿'})
  await draft.fill(next)
  const check=button(page,'核对发送内容')
  if (await check.isEnabled()) {
    await check.click()
    await page.getByText('有未核实的尝试，请先核实结果').waitFor()
  }
  assert.equal(await button(page,'确认发送').count(),0)
  assert.equal(await draft.inputValue(),next)
  assert.deepEqual(ledger(context),before)
  return before
}

/** 每个宽度独立建库，从本机选区一直点击至三类回执。仅当前函数使用模拟接收方。 */
async function exercise({app,page,root,profile},width) {
  const context={app,page,root,profile,width}
  await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,930),width)
  await page.waitForFunction(w=>innerWidth===w,width)
  const files=samples(root).slice(0,2),locations=['第 3 段','第 5 段']
  await page.getByLabel('本次引擎',{exact:true}).selectOption({label:'Codex'})
  const review=await prepareQuestion({app,page,question,files,locations})
  // 核对不调用。目标、限制和选区都应在用户确认前可见。
  const summary=await review.innerText()
  for (const label of ['本机模拟接收方','模拟模型','模拟版本','不发送到外部服务','周一例会.md','周三评审.md',...locations])
    assert.ok(summary.includes(label),'核对遗漏 '+label)
  assert.deepEqual(ledger(context),[])
  await button(review,'确认发送').scrollIntoViewIfNeeded()
  await capture(context,review,'确认发送')
  await confirm(page,review)
  await verifySwitch(context)
  // 失败可继续新问题，未知在末尾测试，避免将它通过其他状态覆盖。
  await verifyIncomplete(context,partial,'失败','【模拟】只收到前半段，日期尚未确认。')
  await verifyIncomplete(context,lost,'待核实','【模拟】已收到片段，未取得最终回执。')
  const before=await verifyUnknown(context)
  return {before,root,profile}
}

// 被外部驱动导入时不自动执行测试，也不为正式服务选择任何默认接收方。
if (fileURLToPath(import.meta.url)===resolve(process.argv[1]??'')) {
  mkdirSync(shots,{recursive:true})
  for (const width of [1440,1280,1024]) {
    const result=await withSendWindow({providerPath:'scripts/send-fixture.ts'},context=>exercise(context,width))
    assert.deepEqual(ledger(result),result.before)
    console.log(width+' 宽度核对、确认、清稿、切换、失败片段、未知及重载通过，模拟传输 3 次，外部调用 0 次。')
  }
}

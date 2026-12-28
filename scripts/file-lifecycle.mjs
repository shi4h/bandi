import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {windowEvidence} from './window-evidence.mjs'
import {button} from './home-check.mjs'
import {startFiles,setupFiles,finishFiles} from './file-window.mjs'
import {originalFiles,replaceService} from './file-actions.mjs'
import {marker,normalExit,start} from './file-terminal.mjs'
import {captureSession,denied,restore} from './file-session.mjs'

/** 只在指定包延迟第一份按键授权或原根失效回执。保留真实判断、进程和输出，不向探针传入按键、路径或正文。 */
function delayAt(key) {
  const input=key==='按键'
  const point=input?"const reply=await this.host.ask({op:'checkout.grant',requestId,grant:{...page,resourceId}})":
    "if ('resourceId' in cmd&&reply.checkout.invalidRoot) this.terminals.revoke(scopeId,cmd.resourceId)"
  const condition=input?"cmd.kind==='input'":"cmd.kind==='preview'&&reply.checkout.invalidRoot"
  const delay="if ("+condition+"&&globalThis.__pauseReply) await globalThis.__pauseReply()"
  return {name:'wait-for-file-reply',setup(build){
    build.onLoad({filter:/[\\/]desktop[\\/]checkoutHost\.ts$/},({path})=>{
      const code=readFileSync(path,'utf8')
      // 缺少唯一注入位置时必须失败，避免无探针的普通路径被记为延迟场景已验证。
      assert.equal(code.split(point).length,2)
      return {contents:code.replace(point,point+'\n    '+delay),loader:'ts'}
    })
  }}
}

/** 只暂停本轮独立包中的下一个目标回执。检查完实窗再放行，已经完成的真实操作不重复投递。 */
async function gate({app,profile,folder},hold) {
  return app.evaluate(({app},{profile,folder,hold})=>{
    if (app.getPath('userData')!==profile||app.getAppPath()!==folder) throw Error('临时包归属错误')
    if (hold) {
      globalThis.__pauseReply=()=>new Promise(done=>{
        delete globalThis.__pauseReply
        globalThis.__finishReply=done
      })
      return true
    }
    const finish=globalThis.__finishReply
    if (!finish) return false
    delete globalThis.__finishReply
    finish()
    return true
  },{profile,folder,hold})
}

/** 通过真实键盘输入固定回显。检查未确认期间确实不能收起、结束或切到另一终端，完成后仅执行一次。 */
async function inFlight(ui) {
  const {page,dock,select}=ui
  await select('服务')
  await gate(ui,true)
  await page.getByLabel('手动终端输入',{exact:true}).focus()
  await page.keyboard.type('echo file-ordered')
  await page.keyboard.press('Enter')
  await dock.locator('.manualTools[aria-busy=true]').waitFor()
  for (const name of ['打开终端','收起终端','结束终端']) assert.ok(await button(dock,name).isDisabled(),name)
  assert.ok(await gate(ui,false))
  await marker(page,'file-ordered')
  await dock.locator('.manualTools[aria-busy=true]').waitFor({state:'detached'})
  assert.equal(await dock.locator('.xterm-rows>div').filter({hasText:/^file-ordered\s*$/}).count(),1)
  assert.ok(await button(dock,'收起终端').isEnabled())
}

/** 将一次原生选择限定到本批独立历史样本的父目录。即使误选位置确有三个子目录，项目也必须得到空候选。 */
async function outside({app,profile,root,paths},side) {
  assert.equal(paths.external,join(root,'外部历史'))
  assert.equal(paths.histories.length,3)
  await app.evaluate(({app,dialog},{profile,external})=>{
    if (app.getPath('userData')!==profile) throw Error('临时包归属错误')
    const previous=dialog.showOpenDialog
    // 只替代这一次目录选框，不向业务请求伪造候选、权限或回执。
    dialog.showOpenDialog=async(_owner,options)=>{
      dialog.showOpenDialog=previous
      if (!options.properties.includes('openDirectory')) throw Error('选择类型不符')
      return {canceled:false,filePaths:[external]}
    }
  },{profile,external:paths.external})
  await button(side,'关联目录').click()
  const panel=side.getByRole('dialog',{name:'关联目录'})
  await button(panel,'选择父目录').click()
  await panel.getByText('没有可选的子目录，请重新选择。',{exact:true}).waitFor()
  assert.equal(await panel.locator('.orgPick').count(),0)
  assert.doesNotMatch(await panel.innerText(),/Mira|Orca|CLI|旧记录/)
  await button(panel,'取消').click()
  await panel.waitFor({state:'hidden'})
}

// 在同一工作台返回项目保存草稿，再解绑目录。只有解绑才应撤销原终端会话。
async function revoke(ui,target) {
  const {page,click,field}=ui
  await click('返回项目')
  await outside(ui,page)
  await click('联系小林')
  await field('消息草稿').fill('本机虚构草稿')
  // 草稿更新后须重新打开文件页才能查看终端，恢复的仍是同一会话。
  await click('保存草稿')
  await page.getByText('已同步',{exact:true}).waitFor()
  await denied(page,target)
  await restore(ui,target)
  // 确认解绑前必须明确指出对手动终端的影响。
  await click('返回项目')
  await click('解绑前端')
  const panel=page.getByRole('dialog',{name:'解除关联'})
  await panel.getByText(/手动终端/).waitFor()
  await button(panel,'确认解绑').click()
  await page.getByText('项目目录 · 2',{exact:true}).waitFor()
  await denied(page,target)
  await click('查看服务的文件')
  await field('当前目录').waitFor()
  // 项目重开后，仍然不能按旧标识取得原会话或其回放。
  const empty=await page.evaluate(async target=>{
    const list=await window.manualTerminal({kind:'list',scopeId:target.scopeId})
    const old=await window.manualTerminal({kind:'attach',...target})
    return list.sessions?.length===0&&old.error==='SCOPE_DENIED'&&old.output===undefined
  },target)
  assert.ok(empty)
  assert.equal(ui.app.windows().length,1)
}

/** 仅替代本批关闭选择框的两个答案，保留真实按钮和关闭事件。首先取消，最后确认，核对只提示一份活动终端。 */
async function closeChoice({app,profile,click},confirm) {
  await app.evaluate(({dialog,app},profile)=>{
    if (app.getPath('userData')!==profile) throw Error('演练根不匹配')
    dialog.showMessageBoxSync=(_owner,options)=>{
      if (options.title!=='关闭工作空间'||!options.message.startsWith('还有 1 个手动终端未结束。')||
          options.defaultId!==0||options.cancelId!==0||options.buttons[1]!=='结束终端并关闭') return 0
      globalThis.__manualPrompt=true
      return globalThis.__manualChoice
    }
  },profile)
  await app.evaluate((_electron,choice)=>{globalThis.__manualChoice=choice;globalThis.__manualPrompt=false},confirm?1:0)
  const closing=confirm?app.waitForEvent('close',{timeout:11000}):undefined
  await click('退出')
  if (closing) return await closing
  // 当前窗与服务各自回报后才询问退出。等本轮收到选择框，避免把点击完成当作用户已经取消。
  assert.equal(await app.evaluate(async()=>{
    for(let n=0;n<100&&!globalThis.__manualPrompt;n++)await new Promise(resolve=>setTimeout(resolve,50))
    return globalThis.__manualPrompt
  }),true)
  assert.equal(app.windows().length,1)
}

/** 同一轮新库、主副两窗，检查实际重载、订阅、修改和关窗顺序。最终只写固定结论与计数，不记录终端正文。 */
async function checkFileWindow() {
  const ui=await startFiles(1280,false,[delayAt('按键')])
  const {page,errors,click}=ui
  let closed=false
  try {
    await setupFiles(ui)
    const unchanged=originalFiles(ui)
    const dock=page.getByRole('region',{name:'手动终端'})
    ui.dock=dock
    const target=await captureSession(ui)
    await inFlight(ui)
    await closeChoice(ui,false)
    await page.reload()
    await button(page,'导出服务').waitFor()
    await denied(page,target)
    await click('导出服务')
    await restore(ui,target)
    await revoke(ui,target)
    await start({page,dock},'服务','file-service')
    assert.ok(unchanged())
    assert.deepEqual(errors,[])
    await closeChoice(ui,true)
    closed=true
    return {宽度:1280,普通打开项目窗口数:1,页面异常:errors.length,
      延迟首键回执:'收起、打开、结束暂时禁用，恢复后完整输出一次',重载:'旧入口拒绝，显式重进后仍为原会话',
      同窗保存草稿:'旧入口拒绝，核对后原会话恢复',同窗解绑:'确认前提示，撤下原输出，重进也不能附着',
      误选三类虚构外部历史:'无候选，逐份比对原件未变',关窗:'取消保留，确认后退出',未选样本与原件未写入:true}
  } finally {if (!closed) await finishFiles(ui)}
}

/** 主动结束后仍可查看的旧回放，在原根失效时必须撤下。故意等到切换完成再交回旧结果，验证保留新目录。 */
async function lateRoot() {
  const ui=await startFiles(1280,true,[delayAt('原根')])
  const {page,select,click,errors}=ui
  try {
    await setupFiles(ui)
    await select('服务')
    const dock=page.getByRole('region',{name:'手动终端'})
    await start({page,dock},'服务','file-stopped')
    await normalExit(page)
    await marker(page,'file-stopped')
    // 先结束原生进程，避免人为占用目录。只替换当前临时样本，拒绝结果须由服务自行生成。
    replaceService(ui)
    await gate(ui,true)
    await click('字段说明.md')
    await select('前端')
    await marker(page,'file-stopped')
    assert.ok(await gate(ui,false))
    // 原请求虽不再是当前正文，目录撤权仍须带走原输出，不能影响已选的另一份同名文件。
    await page.locator('#checkout-root option:disabled').filter({hasText:'服务 · 不可用'}).waitFor({state:'attached'})
    await dock.locator('.manualScreen').waitFor({state:'detached'})
    assert.equal(await button(dock,'展开终端').count(),0)
    await click('字段说明.md')
    await page.locator('.fileDocument pre').filter({hasText:'前端甲原文'}).waitFor()
    assert.ok(!(await page.locator('main').innerText()).includes('同名替身'))
    assert.deepEqual(errors,[])
    return {宽度:1280,本机Git:false,终端自然退出码:0,原回放:'已撤下',另选目录:'前端仍可阅读',页面异常:errors.length}
  } finally {await finishFiles(ui)}
}

const result=await checkFileWindow()
result.切换后收到原根失效=await lateRoot()
windowEvidence('窗口与撤权').finish(result,[])
console.log('FILE-01 真实重载、同窗解绑、关闭确认、自然退出和迟到撤权通过')

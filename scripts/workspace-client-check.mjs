import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {readFileSync,readdirSync,realpathSync} from 'node:fs'
import {basename,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {nativeEnvironment} from './live-runtime.mjs'
import {isolatedProfile} from './workspace-project-check.mjs'
import {button} from './workspace-check-common.mjs'

const initial='虚构展台的本机草稿'
const edited='检查期间补充的虚构草稿'
const project='尚未保存的虚构展台'

/** 无需读取临时登录区内容，只统计这次独立测试根下的版本目录，验证关窗清理。 */
function pending(root) {
  return readdirSync(root).filter(name=>name.startsWith('bandi-client-version-')).length
}

/** 仅接受 workspaceWindow 已核实的本批启动，避免以旧工作区、历史库或其他窗口执行这组操作。 */
async function isolated({page,app,root,profile}) {
  assert.equal(await isolatedProfile(page,app),profile)
  assert.ok(/^native-check-[0-9A-Za-z]{6}$/.test(basename(root)))
  assert.equal(realpathSync.native(profile),join(root,'profile'))
  assert.equal(readFileSync(join(profile,'fiction.scope'),'utf8'),'bandi-workspace-isolated-1')
}

/** 打开本机设置并检测版本。只操作版本按钮，不选择引擎、触碰登录或打开任何发送入口。 */
async function rescan(page) {
  await button(page,'设置').click()
  const settings=page.getByRole('dialog',{name:'AI 引擎设置'})
  await button(settings,'重新检测').click()
  await settings.getByText('正在检测本机客户端…',{exact:true}).waitFor()
  assert.equal(await settings.locator('.engineRow button:enabled').count(),0)
  return settings
}

/** 同时读取正在核实的版本和项目列表。按原请求号验明列表，对外只返回耗时、版本数和响应先后。 */
async function compare(page) {
  return page.evaluate(async()=>{
    const start=performance.now(),requestId=crypto.randomUUID()
    const elapsed=()=>Math.round(performance.now()-start)
    // 两个请求应同时计时并同时接管异常，避免项目列表失败后另一个请求成为未处理的拒绝。
    const [{settings,ms},{reply,time}]=await Promise.all([
      window.bandi.tools('list').then(settings=>({settings,ms:elapsed()})),
      window.organization({op:'scopes',requestId}).then(reply=>({reply,time:elapsed()}))
    ])
    if(reply.requestId!==requestId||reply.error||!reply.scopes)throw Error('SCOPES')
    if(settings.choice||settings.busy)throw Error('CLIENT')
    return {版本数:Object.keys(settings.versions).length,重扫剩余毫秒:ms,重扫期间项目列表毫秒:time,项目列表先返回:time<ms}
  })
}

/** 重扫后在原窗口保存新稿，进入未提交的项目表单。返回对话框用来检验迟到的回复与退出保护。 */
async function editProject(page,panel,field) {
  await button(panel,'关闭设置').click()
  await field.fill(edited)
  await button(page,'添加项目').click()
  const add=page.getByRole('dialog',{name:'新建项目',exact:true})
  await add.getByLabel('项目名称').fill(project)
  return add
}

/** 未选客户端仍可编辑。重扫中关设置、改原稿、转到新建项目，确认迟到的检测不会切走页面或恢复旧输入。 */
async function edit({page,stage},report) {
  stage('首启可编辑且不代选引擎')
  const field=page.getByRole('textbox',{name:'草稿',exact:true})
  const loading=page.getByText('正在检测本机客户端…',{exact:true}).filter({visible:true})
  await field.fill(initial)
  report.初次检测中可编辑=await loading.count()>0
  assert.ok(await button(page,'核对发送内容').isDisabled())
  assert.equal(await button(page,'确认发送').count(),0)
  const settings=await page.evaluate(()=>window.bandi.tools('list'))
  assert.ok(!settings.choice&&!settings.busy&&Object.keys(settings.versions).length)
  // 该批专门验证发现真实客户端时的本机工作。无客户端场景另由空环境入口核验。
  stage('重新检测期间保存新稿与进入项目')
  const panel=await rescan(page)
  // 探测与界面操作任一失败都由同一代测阶段处理，不在编辑期间暴露底层异步异常。
  const [result,add]=await Promise.all([compare(page),editProject(page,panel,field)])
  assert.equal(result.版本数,Object.keys(settings.versions).length)
  assert.ok(result.项目列表先返回)
  assert.equal(await add.getByLabel('项目名称').inputValue(),project)
  Object.assign(report,result,{重扫时可编辑:true,未选择时禁发:true})
  return add
}

/** 用同一程序和本批用户区再次启动。仅允许操作本次新拉起的第二个进程句柄，绝不按名称关闭其他实例。 */
async function second({page,app,root,profile,stage}) {
  stage('第二次启动唤回同一窗口')
  const {exe,installed}=await app.evaluate(({app,BrowserWindow})=>{
    BrowserWindow.getAllWindows()[0].minimize()
    return {exe:process.execPath,installed:app.isPackaged}
  })
  // 主进程在本轮启动时已由 workspaceWindow 核对。第二次只重复相同入口，不传入页面选择或额外命令。
  const args=['--user-data-dir='+profile,...installed?[]:[join(root,'app')]]
  const code=await new Promise((resolve,reject)=>{
    const child=spawn(exe,args,{cwd:root,env:nativeEnvironment(root),shell:false,windowsHide:true,stdio:'ignore'})
    const timer=setTimeout(()=>{
      if(child.exitCode===null&&child.signalCode===null)child.kill()
      reject(Error('SECOND_TIMEOUT'))
    },8000)
    child.once('error',()=>{clearTimeout(timer);reject(Error('SECOND_START'))})
    child.once('exit',value=>{clearTimeout(timer);resolve(value)})
  })
  assert.equal(code,0)
  // 第二个进程退出早于窗口管理器完成恢复时，短暂等待同一主窗，不接受关闭再另开一扇窗口。
  const restored=()=>app.evaluate(({BrowserWindow})=>{
    const [window,...others]=BrowserWindow.getAllWindows()
    return !others.length&&window?.isVisible()&&!window.isMinimized()
  })
  for(let i=0;i<30&&!await restored();i++)await wait(50)
  assert.ok(await restored()&&app.windows().length===1&&app.windows()[0]===page)
}

/** 只取消这一次退出。已在编辑的对话和新项目须保持原样，确认框失配或多次出现均拒绝通过。 */
async function cancel({app,page,stage},add) {
  stage('取消关闭保留在编辑项目')
  const guard=await app.evaluateHandle(({dialog})=>{
    const original=dialog.showMessageBoxSync
    let seen=0,extra=false
    const decline=(_owner,options)=>{
      if(options.title==='关闭工作空间')seen++
      else extra=true
      return 0
    }
    dialog.showMessageBoxSync=decline
    return {count:()=>extra?-1:seen,restore:()=>{
      if(dialog.showMessageBoxSync!==decline)return false
      dialog.showMessageBoxSync=original
      return true
    }}
  })
  try {
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close())
    for(let i=0;i<60&&!await guard.evaluate(handle=>handle.count());i++)await wait(60)
    assert.equal(await guard.evaluate(handle=>handle.count()),1)
  } finally {
    const restored=await guard.evaluate(handle=>handle.restore())
    await guard.dispose()
    assert.ok(restored)
  }
  // 关闭新建面板不登记项目，再进入原对话核实重扫期间的最新输入。
  assert.equal(await add.getByLabel('项目名称').inputValue(),project)
  await add.press('Escape')
  await add.waitFor({state:'hidden'})
  await button(page,'快捷进入对话').click()
  assert.equal(await page.getByRole('textbox',{name:'草稿',exact:true}).inputValue(),edited)
}

/** 接收 workspaceWindow({clients:true})，在调用方核验的同版窗口两次启动。只探版本，结果交调用方统一归档。 */
export async function checkWorkspaceClients(w) {
  const report=w.report.客户端检查={发题:0,退出:[]}
  for(const first of [true,false]) {
    let start,count
    await w.run(async ui=>{
      await isolated(ui)
      if(first) {
        const add=await edit(ui,report)
        await second(ui)
        await cancel(ui,add)
        Object.assign(report,{同窗恢复:true,取消保留项目:true,原稿一致:true})
      }
      // 第一次主动重扫中退出，第二次直接在冷启探测中退出；极快的机器已结束探测时再从设置明确重扫。
      ui.stage('检测中退出并回收临时目录')
      if(first||!pending(ui.root))await rescan(ui.page)
      count=pending(ui.root)
      assert.ok(count>0)
      start=performance.now()
    })
    const remaining=pending(w.root)
    report.退出.push({关闭前目录:count,关闭后目录:remaining,关闭毫秒:Math.round(performance.now()-start)})
    assert.equal(remaining,0)
  }
  return report
}

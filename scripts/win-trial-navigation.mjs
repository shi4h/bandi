import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {seedEmptyProjects} from './queue-setup.mjs'
import {content} from './file-actions.mjs'
import {fileRecorder,selectCheckout} from './file-window.mjs'
import {captureSession,denied,restore} from './file-session.mjs'
import {location,marker,normalExit,sample} from './file-terminal.mjs'
import {cancel} from './recovery-exit.mjs'
import {trialHome,trialWindow} from './win-input.mjs'
import {checkout} from './win-terminal.mjs'
import {inWindow,resize} from './win-window.mjs'

/** 只点击当前主窗侧栏。项目须到达本任期的负责人对话，避免由同名的目录或卡片误判导航成功。 */
async function visit(page,name,owner) {
  await button(page.locator('nav.side'),name).click()
  if(owner) {
    const chat=page.getByRole('region',{name:'项目负责人对话',exact:true})
    await chat.getByRole('heading',{name:owner+' · '+name,exact:true}).waitFor()
  } else {
    // 个人主会话没有项目标题。核对可见标题，防止只看侧栏选中就继续测试。
    await page.locator('main .top').getByRole('heading',{name,exact:true}).waitFor()
  }
}

/** 在原终端隐藏时切往两个空项目及个人页。用原标识只读查询旧输出，取消关闭仍须回到同一扇主窗。 */
async function switchAway(ui,profile,target) {
  const {app,page}=ui
  await visit(page,'A 商城','小林')
  await denied(page,target)
  // 复用 W18 的取消检查。隐藏终端仍占用真实会话，用户必须先看到提示，默认选项只能是取消。
  const prompt=await cancel({app,profile})
  assert.match(prompt.message,/还有 1 个手动终端未结束/)
  assert.deepEqual(prompt.buttons,['取消','结束终端并关闭'])
  assert.ok(prompt.defaultId===0&&prompt.cancelId===0)
  // 两个项目和个人空间都不得读取原项目终端，回到原项目后才可显式重新展开。
  await visit(page,'B 订单','小谭')
  await denied(page,target)
  await visit(page,'主会话')
  await denied(page,target)
  await visit(page,'导出服务','小林')
}

/** 通过两个目录的同名文件与原终端实际回显核对所属范围。width 对应当前内容区，截图只包含遮罩后的可见结果。 */
async function roundTrip({ui,pack,width,output}) {
  const {page,checkWindows}=ui
  await trialHome(ui,true)
  await seedEmptyProjects(page)
  await checkout(ui,true)
  // 首次确认选中前端后再打开终端。改看服务的同名文件时，终端仍须显示之前的独有标记。
  await resize(ui,width)
  await content(ui,'前端甲原文',/服务乙原文|复核丙原文/)
  const dock=page.getByRole('region',{name:'手动终端',exact:true})
  const target=await captureSession({page,dock})
  await selectCheckout(page,'服务')
  await content(ui,'服务乙原文',/前端甲原文|复核丙原文/)
  // 文件正文已切到服务端后，原终端的第一条回显仍应保留，不能切换为服务目录的新会话。
  await marker(page,'file-begin')
  // 先复核原会话对象与留存输出，再敲新的 cd 和固定回显，排除重新开启的终端和静态回放。
  await switchAway(ui,pack.profile,target)
  await restore(ui,target,'file-begin')
  await selectCheckout(page,'服务')
  await content(ui,'服务乙原文',/前端甲原文|复核丙原文/)
  await location(page,'前端')
  // 另发一个不同的固定回显，证明恢复后仍能交互，不把以往的输出当作新执行。
  await sample(page,'trial-kept')
  // 实际路径在当前窗口核对完即清屏。截图沿用文件专项的原路径遮罩和横向裁切检查。
  const record=fileRecorder({...ui,width},output)
  await record.shot('回到原项目')
  await normalExit(page)
  // 范围号只供同档控制器在重开时只读核对，生成实测记录前剥离，不能把标识放进截图或归档。
  return {scopeId:target.scopeId,宽度:width,高度:900,额外窗口:checkWindows(),离开时旧终端拒绝:['A 商城','B 订单','主会话'],
    同名文件:['前端甲原文','服务乙原文'],取消退出后保持原会话:true,文件目录:'服务',终端目录:'前端',退出码:0,截图:record.files}
}

/** 仅重开本档已结束终端的演练库。先复验对应版本桥，再用原 scopeId 核对授权与宿主会话。 */
async function reenter(ui,width,scopeId) {
  const {page,click,checkWindows}=ui
  await trialWindow(page,ui.acceptance)
  await resize(ui,width)
  await visit(page,'主会话')
  await visit(page,'导出服务','小林')
  await click('文件与终端')
  // 选择目录后，空终端也会显示初始目录。如果把路径标签算作存活会话，正常重开就会被误判。
  await selectCheckout(page,'前端')
  await content(ui,'前端甲原文',/服务乙原文|复核丙原文/)
  await button(page,'打开终端').waitFor()
  // 以原作用域请求宿主列表，排除误导航至同名新项目时得到空列表的情况。
  const empty=await page.evaluate(async scopeId=>{
    const result=await window.manualTerminal({kind:'list',scopeId})
    return !result.error&&result.sessions?.length===0
  },scopeId)
  // 既要看到可读的空列表，也要确认没有原显示层，不能把访问被拒当作没有会话。
  assert.ok(empty)
  assert.equal(await page.locator('.manualScreen').count(),0)
  return {重开额外窗口:checkWindows(),重新打开原项目:true,未附着旧终端:true,宿主会话数:0}
}

/** 给每档只使用 pack 对应的单独新库，两次启动共用本次授权。仅返回脱敏计数、固定目录别名和图名。 */
export async function navigation(pack,width,output) {
  const {scopeId,...trip}=await inWindow(pack,ui=>roundTrip({ui,pack,width,output}))
  const reopened=await inWindow(pack,ui=>reenter(ui,width,scopeId))
  assert.deepEqual(trip.运行版本,reopened.运行版本)
  return {...trip,重开:reopened}
}

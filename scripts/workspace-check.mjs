import assert from 'node:assert/strict'
import {checkWorkspaceSoak} from './workspace-soak-check.mjs'
import {checkWorkspaceIsolation} from './workspace-isolation-check.mjs'
import {checkWorkspaceBoundary} from './workspace-boundary-check.mjs'
import {workspaceWindow} from './workspace-window.mjs'
import {button,chooseEngine,resize,screen} from './workspace-check-common.mjs'
import {checkWorkspaceProjects} from './workspace-project-check.mjs'
import {checkWorkspaceBrief} from './workspace-brief-check.mjs'
import {checkWorkspaceChat,restoredChat} from './workspace-chat-check.mjs'
import {checkWorkspaceLoad} from './workspace-load-check.mjs'
import {checkWorkspaceFlow,restoredFlow} from './workspace-flow-check.mjs'
import {checkWorkspaceClients} from './workspace-client-check.mjs'
import {checkWorkspaceQueue} from './workspace-queue-check.mjs'
import {checkWorkspaceDocument,checkWorkspaceDocumentRestored} from './workspace-document-check.mjs'
import {checkNewMemoryChats,checkWorkspaceMemory,checkWorkspaceMemoryRestored,prepareWorkspaceMemory} from './workspace-memory-check.mjs'
import {seedWorkspaceContext,checkWorkspaceContext,checkWorkspaceContextRestored} from './workspace-context-check.mjs'
import {prepareDevelopment,checkDevelopment,checkUndo,restoredDevelopment} from './workspace-development-check.mjs'

const baseline='在虚构花市里，蓝色花盆有几个？'
const scratch='仅本机保存的另一份草稿'
const field=page=>page.getByRole('textbox',{name:'草稿',exact:true})

/** 未配客户端时也能完成除发送外的本机工作。测试切换同一布局的三种宽度与主题，保留原稿。 */
async function first(ui,clients) {
  const {page,report,shot,stage}=ui
  stage('未选客户端时保稿')
  const text=field(page)
  await text.fill(baseline)
  await text.press('Enter')
  await button(page,'核对发送内容').waitFor()
  assert.ok(await button(page,'核对发送内容').isDisabled())
  assert.equal(await text.inputValue(),baseline)
  assert.equal(await page.locator('.agentJob,.taskList .jobLink').count(),0)
  for(const mode of ['浅色','深色']) {
    for(const width of [1440,1280,1024]) {
      await shot(width,'首次'+mode)
      if(width!==1024)continue
      await button(page,'切换详情').click()
      await button(page,'新建空白对话').filter({visible:true}).waitFor()
      await shot(width,'对话详情'+mode)
      await page.keyboard.press('Escape')
      await page.locator('dialog[open]').waitFor({state:'hidden'})
    }
    await button(page,'切换浅色或深色主题').click()
  }
  await resize(ui,1440)
  if(clients) {
    await chooseEngine(ui,'Codex',true)
    // 普通问句不能变成任务。按快捷键换行不投递，按原入口切换到资料再核对草稿。
    await button(page,'发送').waitFor()
    await text.press('End')
    await text.press('Alt+Enter')
    assert.equal(await text.inputValue(),baseline+'\n')
    await text.fill(baseline)
    await shot(1440,'总管与任务')
    await chooseEngine(ui,'Antigravity')
    await chooseEngine(ui,'Codex')
    await shot(1280,'切回总管')
    await resize(ui,1024)
    await button(page,'任务').click()
    await shot(1024,'窄窗任务')
    await page.keyboard.press('Escape')
    await resize(ui,1440)
    await button(page,'资料与历史').click()
    await button(page,'返回主会话').waitFor()
  } else {
    await button(page,'设置').click()
    const settings=page.getByRole('dialog',{name:'AI 引擎设置'})
    await settings.waitFor()
    const current=await page.evaluate(async()=>(await window.bandi.tools('list')))
    assert.ok(!current.choice&&!Object.keys(current.versions).length)
    await shot(1280,'未检测到客户端')
    await button(settings,'完成').click()
  }
  stage('新建强隔离对话后另建普通空白对话')
  await button(page,'新建对话并要求系统级隔离').filter({visible:true}).click()
  await page.getByText(/本对话要求系统级隔离/).waitFor()
  assert.equal(await text.inputValue(),'')
  await text.fill(scratch)
  await text.press('Enter')
  assert.ok(await button(page,'核对发送内容').isDisabled())
  await shot(1280,'系统隔离仅保稿')
  await button(page,'新建空白对话').filter({visible:true}).click()
  await page.locator('main h2').filter({hasText:'新对话 1'}).waitFor()
  assert.equal(await text.inputValue(),'')
  await button(page,'本机草稿 1').click()
  await page.getByText(/本对话要求系统级隔离/).waitFor()
  assert.equal(await text.inputValue(),scratch)
  await button(page,'快捷进入对话').click()
  await page.locator('main h2').filter({hasText:'主会话'}).waitFor()
  assert.equal(await text.inputValue(),baseline)
  report.首页={三档:true,深浅主题:true,引擎切换:clients,离线保稿:true,强隔离禁发:true,空白对话:true}
}

/** 普通冷启按原聊天编号回查。可用性通过本人操作路径检查，不能只看 SQLite 表存在。 */
async function restored(ui,clients) {
  const {page,report,stage}=ui
  stage('独立保稿后冷启回查')
  if(clients)await page.locator('.agentDesk').waitFor()
  assert.equal(await field(page).inputValue(),baseline)
  await button(page,'本机草稿 1').click()
  await page.getByText(/本对话要求系统级隔离/).waitFor()
  assert.equal(await field(page).inputValue(),scratch)
  await button(page,'新对话 1').click()
  await page.locator('main h2').filter({hasText:'新对话 1'}).waitFor()
  assert.equal(await field(page).inputValue(),'')
  report.首页.重启一致=true
}

/** 在空白工作区实测，每次实际请求须在同版明确选择一个范围，常规命令和通配全量均零发送。 */
async function check(mode,installed,send) {
  const count=mode.startsWith('context-')?Number(mode.slice(8)):0
  const clients=!['empty','projects','queue','boundary'].includes(mode)
  const w=await workspaceWindow({clients,installed})
  const {report,run}=w
  report.检查项=mode
  report.允许真实发送=send
  /** 诊断仅返回固定类别。可能出现客户原文的阶段不收集页面文案。 */
  async function visit(work) {
    return run(async ui=>{
      try {return await work(ui)}
      catch(error) {
        if(!send)console.log(await screen(ui.page))
        throw error
      }
    })
  }
  try {
    if(mode==='soak')await checkWorkspaceSoak(w,installed)
    else if(mode==='isolation')await checkWorkspaceIsolation(w)
    else if(mode==='boundary')await checkWorkspaceBoundary(w)
    else if(mode==='new-chats')await checkNewMemoryChats(w,chooseEngine)
    else if(mode==='queue')await checkWorkspaceQueue(w)
    else if(mode.startsWith('load-'))await checkWorkspaceLoad(w,Number(mode.slice(5)),{send})
    else if(mode==='chat'){
      const item=await visit(ui=>checkWorkspaceChat(ui,{send}))
      if(item)await visit(ui=>restoredChat(ui,item))
    }
    else if(mode==='flow'){
      const items=await visit(checkWorkspaceFlow)
      await visit(ui=>restoredFlow(ui,items))
    }
    else if(mode==='clients')await checkWorkspaceClients(w)
    else if(mode==='projects')await visit(async ui=>{
      const {page,app}=ui
      report.项目=await checkWorkspaceProjects(page,app,{...ui,reload:true})
      report.组织=await checkWorkspaceBrief(page,app,ui)
    })
    else if(mode==='engines'||mode==='empty') {
      await visit(ui=>first(ui,clients))
      await visit(ui=>restored(ui,clients))
    } else if(mode==='development'||mode==='undo') {
      const undo=mode==='undo'
      const request=await visit(async ui=>{
        const request=await prepareDevelopment(ui,{undo})
        if(send)await (undo?checkUndo:checkDevelopment)(ui,request,{send})
        return request
      })
      if(send)await visit(ui=>restoredDevelopment(ui,request,undo))
    } else {
      // 长历史只写零调用的既往虚构材料。记忆离线替身只补一条来源，真实问答则完全从空白页开始。
      const memory=mode==='memory'
      if(count||memory&&!send)await run(async()=>{})
      if(count)await seedWorkspaceContext({root:w.root,count})
      if(memory&&!send)await prepareWorkspaceMemory({root:w.root})
      const work=count?checkWorkspaceContext:memory?checkWorkspaceMemory:checkWorkspaceDocument
      const reload=count?checkWorkspaceContextRestored:memory?checkWorkspaceMemoryRestored:checkWorkspaceDocumentRestored
      await visit(async ui=>{
        await chooseEngine(ui)
        report.首轮=await work(ui.page,ui.app,{...ui,count,send})
      })
      await visit(async ui=>{report.冷启=await reload(ui.page,ui.app,{...ui,count})})
    }
    w.save()
  } catch(error) {
    w.save(error)
    process.exitCode=1
    // 真实失败后不继续下一题，也不在原题重试。离线批次保留失败，其他不相干场景仍继续。
    if(send)throw Error('本次真实核对停止，按阶段回查原回合。')
  }
}

const args=process.argv.slice(2)
const installed=args.includes('--installed'),send=args.includes('--send')
const modes=args.filter(arg=>!['--installed','--send'].includes(arg))
const supported=['empty','engines','clients','projects','queue','flow','chat','development','document','memory','context-10','context-100','context-1000']
assert.ok(new Set(args).size===args.length&&modes.every(mode=>supported.includes(mode)||['soak','isolation','boundary','new-chats','undo','load-0','load-1','load-4'].includes(mode)))
// 三档历史必须在同一控制器中连续核对，其他真实调用一次只接受一项具名场景。
if(send)assert.ok(installed&&(modes.join(',')==='context-10,context-100,context-1000'||
  modes.length===1&&['development','undo','document','memory','load-1','load-4','chat'].includes(modes[0])))
for(const mode of modes.length?modes:supported)await check(mode,installed,send)

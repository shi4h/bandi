import assert from 'node:assert/strict'
import {setupPair,fileRecorder,selectCheckout} from './file-window.mjs'
import {start,sample,normalExit} from './file-terminal.mjs'
import {resize,inWindow} from './win-window.mjs'
import {trialHome} from './win-input.mjs'

/** 按程序类型核实主窗后选中虚构前端。集成包必须具备完整演练权限，独立文件包不应带入模拟队列。 */
export async function checkout(ui,trial) {
  const {page,field,click}=ui
  if(trial)await trialHome(ui,true)
  else assert.ok(await page.evaluate(()=>!!window.manualTerminal&&!window.queueTrial&&!window.actionApproval&&!window.reviewDelivery))
  await setupPair(ui)
  // 两项勾选仅授权浏览，页面不应替用户选择终端初始目录。
  await click('文件与终端')
  assert.equal(await field('当前目录').inputValue(),'')
  // 选择完成必须同时看到目录、文件层和工具探测结果，不能误在前一个检出启动命令。
  await selectCheckout(page,'前端')
  // 选中的前端带有虚构仓库标记。工具不可用时仍能打开手动终端，不能把探测异常当成无工具。
  if(trial)assert.equal(await page.locator('.checkoutBrowser [data-git]').getAttribute('data-git'),'unavailable')
  assert.equal(await page.locator('.manualScreen').count(),0)
}

/** 订阅本窗的终端事件，仅保留首个会话身份用于只读复核。返回的探针不暴露路径、会话号或命令正文。 */
async function observe(page) {
  return page.evaluateHandle(()=>{
    let first
    const off=window.onManualTerminal(({session})=>{
      if(first)return
      // 授权检查用首个范围即可，后续不能因换了终端就悄悄更换比较基准。
      first={id:session.sessionId,scope:session.scopeId}
    })
    // 列表来自宿主真实会话。仅比较页面像素无法发现终端内核没有同步缩放的问题。
    return async()=>{
      if(!first)return
      const reply=await window.manualTerminal({kind:'list',scopeId:first.scope})
      const current=reply.sessions?.[0]
      if(reply.sessions?.length!==1||current.sessionId!==first.id)throw Error('会话被替换或重复启动')
      // 收到结束回执才撤销监听，保留退出码用于和页面显示互证。
      if(current.status==='ended')off()
      return {状态:current.status,列:current.cols,行:current.rows,退出码:current.exitCode}
    }
  })
}

/** 在当前内容宽度等宿主列数变化、前端行数一致，再用固定回显复核仍能输入。保存经 W14 遮罩的截图。 */
async function measure({ui,probe,width,previous,output}) {
  const {page}=ui
  const at=performance.now()
  if(previous)await resize(ui,width)
  // 窄屏收起第三栏后可用宽度可能反增，不能预设列数一定递减。
  await page.waitForFunction(async({probe,previous})=>{
    const view=await probe()
    const rows=document.querySelectorAll('.manualScreen .xterm-rows>div').length
    return view?.状态==='running'&&view.列!==previous&&view.行===rows
  },{probe,previous})
  const elapsed=Math.round(performance.now()-at)
  // 缩放后必须能重新输入，不能只看到旧输出。仅允许内置命令和固定虚构标记出现在终端截图里。
  if(previous)await sample(page,'win-'+width)
  const view=await probe.evaluate(read=>read())
  // 文件页仅能展示本轮根目录。已有遮罩覆盖根路径，若出现第二处来源则中止截图。
  const visible=(await page.locator('body').innerText()).replaceAll(ui.root,'')
  assert.ok(!/[a-z]:[\\/]|bandi-org-|bandi-win-|样本标记-/i.test(visible))
  const record=fileRecorder({...ui,width,git:false},output)
  await record.shot('便携包终端')
  return {宽度:width,高度:900,列:view.列,行:view.行,调整至宿主同步毫秒:previous?elapsed:undefined,截图:record.files}
}

/** 在给定隔离包内启动一个真实 cmd，三档共用同一会话。只向目标目录写遮罩截图，返回宿主尺寸和退出结果。 */
export async function terminal(pack,output) {
  return inWindow(pack,async ui=>{
    const {page}=ui
    await resize(ui,1440)
    await checkout(ui,pack.trial===true)
    // 先监听手动打开的第一条会话，才能核对 cd、echo 和后续缩放属于同一次启动。
    const probe=await observe(page)
    const startAt=performance.now()
    await start({page,dock:page.locator('.manualTerminal')},'前端','win-1440')
    const started=Math.round(performance.now()-startAt)
    // 不随宽度另开进程，每次在既有窗口调整，最后一次回显后主动请求正常退出。
    const checks=[]
    for(const width of [1440,1280,1024])checks.push(await measure({ui,probe,width,previous:checks.at(-1)?.列,output}))
    await normalExit(page)
    // 命令主动正常退出后，界面状态与宿主状态必须同时成立。
    const end=await probe.evaluate(read=>read())
    assert.equal(end.状态,'ended')
    assert.equal(end.退出码,0)
    await probe.dispose()
    return {点击启动至定位并回显毫秒:started,同一终端连续缩放:true,三档:checks,退出码:end.退出码}
  })
}

import assert from 'node:assert/strict'
import {join} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {button} from './home-check.mjs'

/** 在给定宽度的独立检出包替代系统选框，只能选择本轮虚构根。双引擎预检不注入模拟队列或测试探针。 */
export async function startFiles(width,noGit=false,plugins=[],{dualFiles=false}={}) {
  const data=await fixture({queue:!dualFiles,checkout:true,noGit,plugins,dualFiles})
  const {app,sample,profile,root}=data
  const page=await app.firstWindow()
  const errors=[]
  page.on('pageerror',error=>errors.push(error.name))
  page.setDefaultTimeout(10000)
  await app.evaluate(({app,dialog,BrowserWindow},{width,sample,profile})=>{
    if (app.getPath('userData')!==profile) throw Error('演练根不匹配')
    dialog.showOpenDialog=async(_owner,options)=>options.properties.includes('openDirectory')?
      {canceled:false,filePaths:[sample]}:{canceled:true,filePaths:[]}
    dialog.showSaveDialog=async()=>({canceled:true})
    const win=BrowserWindow.getAllWindows()[0]
    win.setContentSize(width,900)
  },{width,sample,profile})
  await page.waitForFunction(width=>innerWidth===width&&innerHeight===900,width)
  // 只读文件包没有独立动作和交付入口。手动终端不能隐式加载另一个包的许可或复核通道。
  assert.equal(await page.evaluate(()=>!!(window.reviewDelivery||window.actionApproval||window.onActionChange)),false)
  // 主窗只允许固定业务操作，旧的命令解释器、Bot 消息及组织接口不能提交终端按键。
  const denied=await page.evaluate(async()=>{
    const intent={op:'input',data:'虚构输入'}
    const results=await Promise.all([window.bandi.request(intent),window.organization(intent),window.checkout(intent),
      window.manualTerminal({...intent,kind:'input'})])
    return results.map(result=>result.error)
  })
  assert.deepEqual(denied,Array(4).fill('INVALID_REQUEST'))
  /** 只对可见按钮操作。过期结果、后台终端和同名项目不能成为当前主窗确认目标。 */
  const click=name=>button(page,name).click()
  const field=name=>page.getByLabel(name,{exact:true})
  return {...data,page,width,root,errors,click,field,select:name=>selectCheckout(page,name),denied}
}

/** 在本窗 page 通过下拉选取 name 对应的检出，等路径、文件层与资源编号均属于新目录，避免读到上一个检出。 */
export async function selectCheckout(page,name) {
  await page.getByLabel('当前目录',{exact:true}).selectOption({label:name})
  await page.waitForFunction(name=>{
    const path=document.querySelector('.fileToolbar .checkoutPath')?.textContent
    const id=document.querySelector('#checkout-root')?.value
    const browser=document.querySelector('.checkoutBrowser')
    // 工具探测可能晚于目录下拉变化，未完成时不能据此判断工具和差异是否可用。
    return !!path?.endsWith('\\'+name)&&browser?.getAttribute('data-resource')===id&&
      !!browser?.querySelector('.fileCrumb')&&!!browser?.querySelector('[data-git]:not([data-git="busy"])')
  },name)
}

/** 通过本轮窗口建立只含前端与服务的导出项目。复核检出撤下后必须重做预览，不能因共享主仓自动纳入。 */
export async function setupPair(ui) {
  const {page,field,click}=ui
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill('导出服务')
  await field('专属 Bot 名称').fill('小林')
  await click('选择父目录')
  for (const name of ['前端','服务','复核']) await field(name).check()
  assert.equal(await field('小程序').isChecked(),false)
  await click('预览目录')
  await page.getByText('已预览 3 个目录',{exact:true}).waitFor()
  // 已预览时取消单项，创建必须先失效。只允许重新核对余下的勾选后再提交。
  await field('复核').uncheck()
  assert.equal(await button(page,'创建并进入').isDisabled(),true)
  await click('预览目录')
  await page.getByText('已预览 2 个目录',{exact:true}).waitFor()
  const modal=page.getByRole('dialog',{name:'新建项目'})
  const preview=await modal.locator('.source').allInnerTexts()
  assert.ok(preview.join('').includes('已跳过密钥'))
  assert.doesNotMatch(preview.join(''),/project\.config\.json|node_modules|\.env|Cargo\.toml|外接/)
  await click('创建并进入')
  await page.getByText('项目目录 · 2',{exact:true}).waitFor()
  assert.equal(await button(page,'查看复核的文件').count(),0)
}

/** 仅文件专项继续为项目添加独立检出，检查实际勾选权限并由用户选择首先查看的目录。 */
export async function setupFiles(ui) {
  const {page,field,click}=ui
  await setupPair(ui)
  // 已选项提示重叠。复核属于同仓独立工作树，只有主动重新勾选后才会成为可访问资源。
  await click('关联目录')
  await click('选择父目录')
  await field('复核').check()
  assert.equal(await page.getByText('目录重叠，请核对',{exact:true}).count(),2)
  await click('预览目录')
  await page.getByText('已预览 1 个目录',{exact:true}).waitFor()
  await click('确认关联')
  await page.getByText('项目目录 · 3',{exact:true}).waitFor()
  assert.ok(!(await page.locator('main').innerText()).includes('小程序'))
  await click('文件与终端')
  await field('当前目录').waitFor()
  assert.equal(await field('当前目录').inputValue(),'')
  await ui.select('前端')
}

/** 核验实际主窗内容、各可滚动区与窄屏抽屉。原生目录根和个人临时路径做截图遮罩，证据不复制原始回执。 */
export function fileRecorder(ui,output) {
  const {page,root,width,errors}=ui
  const files=[]
  /** 只归档已核对的场景，在截图前确认控件没有横向溢出或被滚动容器截去。 */
  async function shot(label){
    const problems=await page.evaluate(width=>{
      const selector='.feed,.side,.top,.fileTree,.fileStatus,.manualTools,.fileName,.fileRows,.fileDocument,.fileRoot,.fileRow,.checkoutDetails,.fileChooser,.fileSplit'
      const bad=[...document.querySelectorAll(selector)].filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1)
      return [innerWidth!==width||document.documentElement.scrollWidth>width?'整窗':'',...bad.map(el=>el.className)].filter(Boolean)
    },width)
    assert.deepEqual(problems,[],label)
    assert.deepEqual(errors,[],label)
    const name=(ui.git?'检出-':'无工具-')+label+'-'+width+'.png'
    // 遮罩仅处理路径所在元素，不改应用文本或文件。终端正文另在截取前以固定虚构标记逐行校验。
    await page.screenshot({path:join(output,name),scale:'css',maskColor:'#d9dbe6',
      mask:[page.getByText(root),page.locator('.checkoutLocation>span:first-child')]})
    files.push(name)
  }
  return {files,shot}
}

/** 本次演练结束只释放当前应用及其终端。异常时也须从关闭确认退出，不能留下失控的输入进程。 */
export async function finishFiles({app,profile}) {
  if (!app.windows().length) return
  await app.evaluate(({app,dialog},profile)=>{
    if (app.getPath('userData')!==profile) throw Error('演练根不匹配')
    dialog.showMessageBoxSync=()=>1
  },profile)
  await app.close()
}

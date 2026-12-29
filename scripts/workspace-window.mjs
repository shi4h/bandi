import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import electron from 'electron'
import {_electron} from 'playwright'
import {localGitTool} from './file-tools.mjs'
import {application} from './live-build.mjs'
import {nativeEnvironment} from './live-runtime.mjs'
import {inspectWorkspace} from './win-accept-state.mjs'
import {resize,watchMainWindow} from './win-window.mjs'
import {safeJson} from './win-report.mjs'

/** 每次检查独占一份本机物理目录，冷启复用这一份资料。默认隐藏客户端，只开放 Git 和系统工具。 */
export async function workspaceWindow({installed=false,clients=false}={}) {
  assert.equal(process.platform,'win32')
  const root=realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()),'native-check-')))
  const profile=join(root,'profile'),folder=join(root,'app'),git=localGitTool()
  const output=resolve('release',basename(root)),env=nativeEnvironment(root)
  mkdirSync(output)
  mkdirSync(profile)
  writeFileSync(join(profile,'fiction.scope'),'bandi-workspace-isolated-1',{flag:'wx'})
  // 开发构建用同一前端。安装件不可借开发服务、预置业务数据或改写任何程序文件。
  if(!installed)await application(folder,profile,true)
  if(!clients) {
    Object.assign(env,{USERPROFILE:root,APPDATA:root,PATH:[git&&dirname(git),join(env.SystemRoot,'System32')].filter(Boolean).join(';')})
    if(!installed)env.LOCALAPPDATA=root
    delete env.NVM_HOME
    delete env.NVM_SYMLINK
  }
  const report={版本:installed?'0.2.1 当前用户实装':'开发工作台',方式:'独立新库，实窗脚本操作',截图:[],启动:[]}
  let current='准备'
  /** 阶段名只允许测试中定义的文字，不含用户输入、目录及任职实例号。 */
  function stage(label) {
    current=label
    console.log('检查',safeJson(label).trim())
  }
  /** 只归档固定字段。脚本失败时不打印可能携带客户资料的定位器、错误详情和截图。 */
  function save(error) {
    const detail=error?{阶段:current,位置:[...String(error.stack).matchAll(/(workspace-[a-z-]+\.mjs):(\d+):/g)].map(m=>m[1]+' '+m[2]),
      错误:['AssertionError','TimeoutError'].includes(error.name)?error.name:'其他'}:undefined
    const text=safeJson({...report,失败:detail})
    writeFileSync(join(output,error?'failed.json':'summary.json'),text,{flag:'wx'})
    console.log(basename(root),text)
  }
  /** 每次重开前复核完整安装树。只替退出提示作答，业务审批需调用场景单独核对，绝不统一放行。 */
  async function run(work) {
    const build=installed?inspectWorkspace():undefined
    if(build) {
      const proof={安装包:build.report.校验.msiSha256,业务:build.report.构建.sha256,清单:build.report.清单摘要,登记:build.installed}
      if(report.原件)assert.deepEqual(report.原件,proof)
      report.原件=proof
    }
    const at=performance.now(),errors=[]
    const app=await _electron.launch({executablePath:build?.executablePath??electron,cwd:root,env,
      args:['--user-data-dir='+profile,...installed?[]:[folder]]})
    try {
      const page=await app.firstWindow()
      page.setDefaultTimeout(15000)
      page.on('pageerror',()=>errors.push(true))
      assert.ok(await app.evaluate(({app,dialog},opts)=>{
        dialog.showMessageBoxSync=(_owner,options)=>Number(options.title==='关闭工作空间')
        // 检查实际落库与程序身份，避免在日常数据区、其他安装版本或开发程序上代点。
        return app.getPath('userData')===opts.profile&&app.getPath('sessionData')===opts.profile&&
          (!opts.exe||app.isPackaged&&app.getVersion()==='0.2.1'&&process.execPath===opts.exe)
      },{profile,exe:build?.executablePath}))
      // 初次主会话的编辑区与项目入口分别计时。回到历史项目时无个人输入框，不能把该项记成 0 毫秒。
      await page.waitForFunction(()=>{
        const editor=document.querySelector('textarea[aria-label="草稿"]')
        return editor&&!editor.disabled&&!editor.readOnly&&editor.offsetHeight>0||document.querySelector('.organization')
      })
      const opened=performance.now()-at
      const draftMs=await page.locator('textarea[aria-label="草稿"]').isVisible()?Math.round(opened):undefined
      await page.waitForFunction(()=>document.querySelector('button[aria-label="添加项目"]')?.disabled===false)
      report.启动.push(Math.round(performance.now()-at))
      assert.ok(await page.evaluate(()=>!!window.bandi.tools&&!!window.organization&&!window.bandi.codex&&!window.bandi.projectRun))
      const monitor=watchMainWindow({app,page})
      try {
        const ui={page,app,root,output,stage,git,report,profile,launchAt:at,draftMs}
        const value=await work({...ui,shot:(width,label)=>capture(ui,width,label)})
        monitor.check()
        assert.equal(errors.length,0)
        return value
      } finally {monitor.end()}
    } finally {await app.close()}
  }
  return {run,root,output,report,save}
}

/** 只保留可核对布局的画面。路径、正文、终端输出、外部回答、业务单号都不能作为公开视觉证据。 */
async function capture({app,page,output,report},width,label) {
  assert.ok([1440,1280,1024].includes(width)&&/^[\p{L}\d_ -]+$/u.test(label))
  await resize({app,page},width)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const selector=['textarea','input','.user','.markdown','.projectPath','.localProject','.questionBody','.taskContext',
    '.jobSteps','.taskStrip','.agentHint[role="alert"]','.permissionBox','.jobLink','.checkoutPath','.checkoutLocation',
    '.orgPick .small','.organization .details>p.small','.manualOrigin','.manualScreen','.fileName small','[data-git]',
    '.terminalScreen','.xterm','.fileDocument','.filePatch',
    '.chatText','.historyBody','.messageBody','.fileContent','.agentTools select','.projectChoices','.reference .small',
    '.source p','.source .small','.decision .msg','.decision .excerpt','.decision .source','.releaseDecision bdi',
    '.releaseRecord p','.docActions [title]','.footer [title]','.taskOffer .delivery .excerpt','.decision .docNote + span',
    '.taskOffer .spread b','.history .user','.taskOffer .excerpt','.reviewBox:not(.queueCard)','.queueCard [title]','.queueOwner','.queueExcerpt','.queueItem .excerpt',
    '.queueDetails .excerpt','.nativeRun [aria-label="本步回报"]','.docPaper','.docRefs','.releaseDecision',
    '.releaseRecord','.docActions .small','.versionBar','.originals','pre','code','bdi','.nativeRunBody','.nativeRunReceipt'].join(',')
  // 只对可见且不在遮罩内的文字检查路径与敏感字段。漏罩时直接失败，不能先落原图再遮盖。
  const modal=page.locator('dialog[open]:modal')
  const count=await modal.count()
  // 背景卡片的遮罩会覆盖上层队列。只在唯一模态框上缩小遮罩范围，背景原页面改用不透明遮挡。
  const panel=count===1?modal:page.locator('body')
  const visible=await panel.evaluate((panel,selector)=>{
    const walker=document.createTreeWalker(panel,NodeFilter.SHOW_TEXT),texts=[]
    for(let word=walker.nextNode();word;word=walker.nextNode()) {
      const node=word.parentElement
      if(node&&!node.closest(selector)&&node.getClientRects().length)texts.push(word.nodeValue)
    }
    return texts.join('\n')
  },selector)
  safeJson(visible)
  const file=label+'-'+width+'.png'
  // 截图期间若弹窗变化，拒绝落盘。仅在截图瞬间遮住弹窗背后的工作区，不改变应用样式和交互。
  const style=count===1?'dialog[open]:modal::backdrop{background:#d9dbe6!important;backdrop-filter:none!important}':undefined
  const png=await page.screenshot({style,scale:'css',maskColor:'#d9dbe6',
    mask:[panel.locator(selector).filter({visible:true})]})
  assert.equal(await modal.count(),count)
  writeFileSync(join(output,file),png,{flag:'wx'})
  report.截图.push(file)
}

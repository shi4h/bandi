import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs'
import {join,basename,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import electron from 'electron'
import {_electron} from 'playwright'
import {nativeEnvironment} from './live-runtime.mjs'
import {application} from './live-build.mjs'
import {resize,watchMainWindow} from './win-window.mjs'
import {inspectNativeWorkbench} from './win-accept-state.mjs'
import {safeJson} from './win-report.mjs'

const args=process.argv.slice(2)
const installed=args.at(-1)==='--installed'
if(installed)args.pop()
assert.ok(process.platform==='win32'&&(!args.length||args.length===1&&['--agy','--codex','--project','--files','--materials','--stop','--stop-agy','--continue','--edit','--memory','--document','--document-full'].includes(args[0])))
const project=args[0]==='--project',files=args[0]==='--files',materials=args[0]==='--materials'
// 只允许显式指定一个已获授权的客户端。未指定时只检查本机设置和草稿，不能触发题目投递。
const documentRun=args[0]==='--document'||args[0]==='--document-full'
const memory=args[0]==='--memory'
const editing=args[0]==='--edit'
const continuing=args[0]==='--continue'
const stopping=args[0]==='--stop'||args[0]==='--stop-agy'
const real=args.length===1&&!files
const engine=args[0]==='--agy'||args[0]==='--stop-agy'?'Antigravity':'Codex'
// 将数据库和自建项目放在物理临时根，避免原生 Git 或客户端向上走入实际开发仓库。仅脱敏文件可进证据目录。
const root=realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()),'native-check-')))
const output=resolve('release',basename(root))
mkdirSync(output)
const profile=join(root,'profile'),folder=join(root,'app')
const sample=randomBytes(4).toString('hex').toUpperCase()
const draft='虚构晨岚馆有十二个蓝杯子，送走五个。请只回复编号 '+sample+'、一个空格和剩余数量，用中文数字及量词“个”表示。'
const report={版本:installed?'本机工作台实装':'本机工作台开发',方式:'隔离新库，脚本操作',
  外部:project||editing?'Codex 与 Antigravity 本机登录':real?engine+' 本机登录':'无',次数:0,截图:[]}
let originalAnswer,reloadScenario
let stage='构建'
mkdirSync(profile)

/** 访问当前窗口的唯一按钮。固定名称只匹配对应意图，避免同名标题干扰。 */
function button(page,name) {
  return page.getByRole('button',{name,exact:true})
}

/** 按 width 改变同一主窗，确认宽度、可见按钮及脱敏条件后留原图。严禁打印前端正文和本机路径。 */
async function shot(ui,width,label) {
  stage=label
  await resize(ui,width)
  const {page,app}=ui
  assert.equal(app.windows().length,1)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  // 本题与回答只在内存中逐字校对，不在图中展示随机标记和客户端原文。
  const privateAreas=['textarea','.user','.markdown','.projectPath','.localProject','.questionBody','.taskContext',
    '.jobSteps','.taskStrip','.agentHint[role="alert"]','.permissionBox','.jobLink','.checkoutPath','.checkoutLocation',
    '.manualOrigin','.manualScreen','.fileName small','[data-git]','.terminalScreen','.xterm','.fileDocument','.filePatch',
    '.chatText','.historyBody','.messageBody','.fileContent','.agentTools select','.projectChoices','.reference .small','.source p','.source .small','.decision .msg','.decision .excerpt','.decision .source']
  if(project||editing||files||stopping)privateAreas.push('.jobFoot','.agentAside .projectPath','.agentJob [role=alert]')
  if(editing)privateAreas.push('.agentAside')
  // 文档核对、版本退回和导出均有独立正文、任务标识与真实位置。遮罩与身份拒绝在每次实际截图前同时生效。
  if(documentRun)privateAreas.push('.releaseDecision bdi','.releaseRecord p','.docActions [title]','.footer [title]',
    '.taskOffer .delivery .excerpt','.decision .docNote + span','.docPaper .warm','.taskOffer .spread b','.history .user',
    '.taskOffer .excerpt','.reviewBox','.docPaper','.docRefs','.releaseDecision','.releaseRecord','.docActions .small','.versionBar','.originals')
  const selector=privateAreas.join(','),mask=[page.locator(selector).filter({visible:true})]
  // 只对遮罩以外的可见文本执行敏感字段拒绝，真实路径、聊天原文与终端内容始终留在隔离窗口。
  const publicText=await page.evaluate(selector=>{
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
    const visible=[]
    for(let text=walker.nextNode();text;text=walker.nextNode()) {
      const el=text.parentElement
      if(el&&!el.closest(selector)&&el.getClientRects().length)visible.push(text.nodeValue)
    }
    return visible.join('\n')
  },selector)
  safeJson(publicText)
  const file=label+'-'+width+'.png'
  writeFileSync(join(output,file),await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'}),{flag:'wx'})
  report.截图.push(file)
}

/** 在隔离 profile 打开真实应用，冷启重用该新库。只代答退出提示，业务操作均通过原窗口。 */
async function inspect(work) {
  const build=installed?inspectNativeWorkbench():undefined
  if(build) {
    const proof={安装包:build.report.校验.msiSha256,业务:build.report.构建.sha256,清单:build.report.清单摘要,登记:build.installed}
    if(report.原件)assert.deepEqual(report.原件,proof)
    report.原件=proof
  }
  // 每次冷启动都先查验对应安装树。工作台代码一致，不注入驱动、代答模型或预置业务数据。
  const app=await _electron.launch({executablePath:build?.executablePath??electron,
    args:['--user-data-dir='+profile,...installed?[]:[folder]],cwd:root,env:nativeEnvironment(root)})
  try {
    const page=await app.firstWindow()
    page.setDefaultTimeout(23000)
    const errors=[]
    page.on('pageerror',()=>errors.push(true))
    // 禁止碰到现有业务库。旧中转桥和控制器在本机工作台都不应存在。
    assert.ok(await app.evaluate(({app,dialog},dir)=>{
      dialog.showMessageBoxSync=(_owner,options)=>Number(options.title==='关闭工作空间')
      return app.getPath('userData')===dir&&app.getPath('sessionData')===dir
    },profile))
    await button(page,'设置').waitFor()
    assert.ok(await page.evaluate(()=>!!window.bandi.tools&&!window.bandi.codex&&!window.bandi.projectRun))
    const monitor=watchMainWindow({app,page})
    try {await work({app,page});monitor.check()}
    catch(error) {
      // 仅取固定布尔状态诊断，启动或退出失败时也不记录任何聊天、账号、目录和客户端输出。
      const status=await page.evaluate(()=>({
        草稿:!!document.querySelector('textarea[aria-label="草稿"]'),设置:!!document.querySelector('dialog.engineSettings[open]'),
        检测中:document.body.innerText.includes('正在检测'),无引擎:document.body.innerText.includes('选择本机客户端'),
        失联:document.body.innerText.includes('失联'),工作台:!!document.querySelector('.agentAside')
      })).catch(()=>({}))
      console.log(safeJson({...status,渲染错误:errors.length}))
      throw error
    } finally {monitor.end()}
    assert.equal(errors.length,0)
    assert.equal(app.windows().length,1)
  } finally {await app.close()}
}

/** 仅核对用户确实可操作的入口。未选目标时按回车仍保留原稿，应用不能抢选任一客户端或回退。 */
async function first(ui) {
  const {page}=ui
  stage='未选客户端'
  // 关闭的设置弹窗也保留同一段缺省提示。首项曾是隐藏节点，必须检查实际可见的主窗提示。
  await page.getByText(/请在右上角设置中选择本机客户端/).filter({visible:true}).first().waitFor()
  const field=page.getByRole('textbox',{name:'草稿',exact:true})
  await field.fill(draft)
  await field.press('Enter')
  assert.equal((await field.inputValue()).trim(),draft)
  // 未选客户端时仅显示本机稿及禁用的核对按钮，真实发送与确认入口均不得出现。
  assert.ok(await button(page,'核对发送内容').isDisabled())
  assert.equal(await button(page,'发送').count(),0)
  assert.equal(await button(page,'确认发送').count(),0)
  await field.fill(draft)
  await shot(ui,1440,'未选保稿')
  stage='本机设置'
  await button(page,'设置').click()
  const dialog=page.getByRole('dialog',{name:'AI 引擎设置'})
  await dialog.waitFor()
  assert.equal(await dialog.getByText(/第三方|中转/).count(),0)
  // 只核对客户端版本号。设置窗口不含账号、密钥及本机程序位置。
  const versions=await page.evaluate(async()=>{const s=await window.bandi.tools('list');return s.choice===''?s.versions:null})
  assert.ok(versions&&versions[engine])
  for(const [k,v] of Object.entries(versions))assert.ok(['Codex','Antigravity','Gemini'].includes(k)&&/^[0-9.]+(?:-[\w.-]+)?$/.test(v))
  report.客户端=versions
  await shot(ui,1280,'本机设置')
  await button(dialog,'模型分工').click()
  assert.equal(await dialog.locator('select').count(),6)
  await shot(ui,1024,'六角色')
  await button(dialog,'本机客户端').click()
  stage='选择默认'
  await button(dialog,'设为默认 '+engine).click()
  await dialog.getByText('默认引擎',{exact:true}).waitFor()
  await button(dialog,'完成').click()
  await page.locator('.agentAside').waitFor({state:'attached'})
  assert.equal(await field.inputValue(),draft)
  await shot(ui,1440,'原生主会话')
  const scope={...ui,root,report,shot:(width,label)=>shot(ui,width,label)}
  // 各模式互斥，每道授权的虚构问题最多提交一次。终端回归不启用任何客户端问答。
  if(project){
    stage='项目分工'
    const {projectCheck}=await import('./native-project-check.mjs')
    await projectCheck(scope)
    return
  }
  if(editing){
    stage='逐项文件许可'
    const {editCheck}=await import('./native-edit-check.mjs')
    reloadScenario=await editCheck(scope)
    return
  }
  if(stopping){
    stage='停止与重开'
    const {stopCheck}=await import('./native-stop-check.mjs')
    reloadScenario=await stopCheck({...scope,mode:args[0]})
    return
  }
  if(files){
    stage='文件与终端'
    const {filesCheck}=await import('./native-files-check.mjs')
    reloadScenario=await filesCheck(scope)
    return
  }
  if(documentRun){
    stage='本机资料成文'
    const {documentCheck}=await import('./native-document-check.mjs')
    reloadScenario=await documentCheck({...scope,full:args[0]==='--document-full'})
    return
  }
  if(memory){
    stage='个人记忆'
    const {memoryCheck}=await import('./native-memory-check.mjs')
    reloadScenario=await memoryCheck(scope)
    return
  }
  if(materials){
    stage='资料核对'
    const {materialCheck}=await import('./native-materials-check.mjs')
    reloadScenario=await materialCheck(scope)
    return
  }
  if(real) {
    // 首问单独点击一次。只有显式选择连续问答，且已核实首问，才会提出另一条不同的虚构问题。
    stage='原生收件'
    report.次数=1
    await button(page,'发送').click()
    await page.locator('.agentJob .pill.ended,.agentJob .pill.failed,.agentJob .pill.attention').first().waitFor({timeout:120000})
    await answer(ui)
    await shot(ui,1280,'真实收件')
    if(continuing){stage='明确引用';reloadScenario=await followUp(ui)}
  }
}

/** 在当前 ui 核对唯一终态、同题随机标记与客户端。只保留固定结论，不记录未知费用为零。 */
async function answer({page}) {
  const job=page.locator('.agentJob')
  assert.equal(await job.count(),1)
  assert.equal(await job.locator('.pill.ended').count(),1)
  const body=await job.locator('.markdown').innerText()
  assert.ok(body.includes(sample)&&body.includes('七个'))
  assert.ok((await job.locator('.agentMeta').innerText()).includes(engine))
  // 只在进程内核对首次回执与冷启后的原文。未报告完整用量时保持未知，不由答案长度推算。
  if(originalAnswer!==undefined)assert.equal(body,originalAnswer)
  originalAnswer=body
  const usage=(await job.locator('.jobFoot small').innerText()).match(/客户端报告用量 · ([\d,]+) tokens/u)
  report.实报Token=usage?Number(usage[1].replaceAll(',','')):null
  assert.equal(await job.locator('.permissionBox').count(),0)
  report.原题匹配=true
  report.费用=null
}

/** 为本次 ui 创建另一道不含原编号的新问题，先移除一次引用再选回，确保没有多余发送。返回只读冷启检查。 */
async function followUp(ui) {
  const {page}=ui,jobs=page.locator('.agentJob')
  const field=page.getByRole('textbox',{name:'草稿',exact:true})
  const next='请沿用刚才的编号。如果再送走两个，还剩多少？只回复原编号、一个空格、中文数字与量词“个”。'
  assert.equal(await page.locator('.taskList .jobLink').count(),0)
  await button(page,'接着问').click()
  await field.fill(next)
  await button(page,'移除引用').click()
  // 移除引用不能清稿或自动发题，第二题没有显式提供编号或题目数量。
  assert.equal(await field.inputValue(),next)
  assert.equal(await jobs.count(),1)
  await button(page,'接着问').click()
  await button(page,'移除引用').waitFor()
  await shot(ui,1024,'本次引用')
  report.次数=2
  await button(page,'发送').click()
  const second=jobs.nth(1)
  await second.locator('.pill.ended,.pill.failed,.pill.attention').waitFor({timeout:120000})
  assert.equal(await second.locator('.pill.ended').count(),1)
  const body=await second.locator('.markdown').innerText()
  assert.ok(body.includes(sample)&&body.includes('五个'))
  assert.equal(await second.locator('.user').textContent(),next)
  assert.equal(await second.getByText('已引用上一轮问答',{exact:true}).count(),1)
  // 两问分别累计用量，未知独立保留。不能以两次界面受理推算远端供应商的内部次数或费用。
  const usage=(await second.locator('.jobFoot small').first().innerText()).match(/客户端报告用量 · ([\d,]+) tokens/u)
  report.追问={本次选择:true,取消保稿:true,原编号与余数:true,实报Token:usage?Number(usage[1].replaceAll(',','')):null,费用:null}
  assert.equal(await page.locator('.taskList .jobLink,.permissionBox').count(),0)
  assert.equal(await button(page,'移除引用').count(),0)
  await shot(ui,1440,'追问收件')
  /** 冷启只读校对本批两份完整正文。原答仍存，引用资格和投递意图不得自动恢复。 */
  return async({page,shot})=>{
    const entries=page.locator('.agentJob')
    await entries.nth(1).locator('.pill.ended').waitFor()
    assert.equal(await entries.count(),2)
    assert.equal(await entries.first().locator('.markdown').innerText(),originalAnswer)
    assert.equal(await entries.last().locator('.markdown').innerText(),body)
    assert.equal(await button(page,'接着问').count(),0)
    assert.equal(await page.locator('.taskList .jobLink,.permissionBox').count(),0)
    report.追问.冷启引用失效=true
    await shot(1024,'两轮重开')
  }
}

/** 冷启原隔离库。确认选择、草稿或已答复的原题可重载，拒绝将重新请求计为恢复。 */
async function reload(ui) {
  const {page}=ui
  // 资料问答冷启保留当前资料页，等待可用的工作台，不能要求任务栏必须显示。
  if(!materials&&!documentRun&&!memory)await page.locator('.agentAside').waitFor({state:'attached'})
  else await page.waitForFunction(()=>!!window.bandi?.tools)
  assert.ok(await page.evaluate(async name=>(await window.bandi.tools('list')).choice===name,engine))
  if(reloadScenario){
    await reloadScenario({...ui,shot:(width,label)=>shot(ui,width,label)})
    report.冷启一致=true
    return
  }
  if(project){
    const jobs=page.locator('.agentJob')
    await jobs.locator('.pill.ended').waitFor()
    assert.equal(await jobs.count(),1)
    assert.equal(await page.locator('.taskList .jobLink').count(),1)
    assert.ok((await jobs.locator('.markdown').innerText()).includes('代码审核 · Antigravity'))
  } else if(real){
    await page.locator('.agentJob .pill.ended').waitFor()
    await answer(ui)
  } else {
    assert.equal(await page.getByRole('textbox',{name:'草稿',exact:true}).inputValue(),draft)
    assert.equal(await page.locator('.agentJob').count(),0)
  }
  await shot(ui,1024,'同库重开')
  report.冷启一致=true
}

try {
  if(installed)writeFileSync(join(profile,'fiction.scope'),'bandi-native-isolated-1',{flag:'wx'})
  else await application(folder,profile,true)
  stage='专用启动'
  await inspect(first)
  stage='独立重开'
  await inspect(reload)
  writeFileSync(join(output,'summary.json'),safeJson(report),{flag:'wx'})
  console.log(basename(root),safeJson(report))
} catch(error) {
  // 原始报错可能含客户端输出或私有目录。只记脚本行、外发阶段及是否已经点击，不执行恢复重试。
  const line=String(error.stack).match(/native-workbench-smoke\.mjs:(\d+):/)?.[1]
  const failed={阶段:stage,行号:Number(line)||null,已点发送:report.次数,错误:['AssertionError','TimeoutError'].includes(error.name)?error.name:'其他'}
  if(report.原件)failed.原件=report.原件
  if(report.项目)failed.项目=report.项目
  if(report.文件)failed.文件=report.文件
  if(report.资料)failed.资料=report.资料
  if(report.停止)failed.停止=report.停止
  if(report.编辑)failed.编辑=report.编辑
  if(report.记忆)failed.记忆=report.记忆
  if(report.文档)failed.文档=report.文档
  if(report.追问)failed.追问=report.追问
  writeFileSync(join(output,'failed.json'),safeJson(failed),{flag:'wx'})
  console.log(basename(root),safeJson(failed))
  process.exitCode=1
}

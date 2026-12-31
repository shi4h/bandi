import assert from 'node:assert/strict'
import {once} from 'node:events'
import {copyFileSync,mkdirSync,existsSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {DatabaseSync} from 'node:sqlite'
import {application} from './live-build.mjs'
import {developmentWorkspace,liveMode,macElectron,nativeEnvironment,userProfile} from './live-runtime.mjs'
import {createTestDirectory} from './test-directory.mjs'
import {button} from './home-check.mjs'
import {interruptService} from './smoke-service.mjs'

assert.equal(process.platform,'darwin')
const checkFailure=process.argv[2]==='--check-failure'
const args=['--workbench']
for(const arch of ['x64','arm64'])assert.deepEqual(liveMode(args,'darwin',arch),
  {mode:'--workbench',workbench:true,verify:false})
for(const mode of [[],['--verify'],['--long'],['--stop'],['--verify-workbench'],[...args,'--verify']])
  assert.throws(()=>liveMode(mode,'darwin','x64'),/UNSUPPORTED/)
assert.ok(liveMode(['--verify-workbench'],'darwin','arm64').verify)
assert.ok(liveMode([],'win32','x64').workbench)
assert.throws(()=>liveMode(['--verify-workbench'],'win32','x64'),/UNSUPPORTED/)
assert.throws(()=>liveMode(args,'linux','x64'),/UNSUPPORTED/)

// 独立测试进程。先限定 HOME 和 Playwright 临时文件，再通过正式目录检查创建工作台。
process.env.TMPDIR=realpathSync.native('.')
const {root,env,cleanup}=createTestDirectory('bandi-mac-check-',{alwaysIsolate:true})
const home=join(root,'home'),project=join(home,'晨岚示例')
const mainDraft='虚构的主会话草稿',projectDraft='虚构的项目草稿'
try {
  mkdirSync(join(home,'Library','Application Support'),{recursive:true})
  mkdirSync(project)
  writeFileSync(join(project,'README.md'),'离线示例')
  Object.assign(process.env,env,{HOME:home,CFFIXED_USER_HOME:home,BANDI_DISABLE_CLI:'1'})
  assert.equal(homedir(),home)
  const {_electron}=await import('playwright')
  const {mode,workbench,verify}=liveMode(args)
  const daily=userProfile(true)
  assert.equal(daily,join(home,'Library/Application Support/Bandi-Workbench-Fiction-v1'))
  const run=join(root,'trial')
  mkdirSync(run)
  const executablePath=macElectron(run),isolated=nativeEnvironment(run)
  assert.ok(!('BANDI_DISABLE_CLI' in isolated))
  let checkDaily
  for(let round=0;round<3;round++) {
    const folder=join(run,'app-'+round)
    const {profile,offline}=developmentWorkspace(run,mode)
    assert.ok(offline&&profile===join(run,'Library/Application Support/Bandi-Offline'))
    await application(folder,profile,workbench,verify,offline)
    const ui=await _electron.launch({executablePath,args:['--user-data-dir='+profile,folder],cwd:run,env:isolated,timeout:15000})
    const child=ui.process()
    let service
    try {
      service=await exercise(ui,{profile,folder,first:round===0})
    } catch(error) {
      await closeFailedWindow(ui,child,{executablePath,profile,folder})
      throw error
    }
    assert.equal(child.exitCode,0)
    // 只用信号 0 查询本次服务是否退出，不向其他进程发送终止信号。
    for(let attempt=0;attempt<20;attempt++) {
      try {process.kill(service,0)} catch(error) {
        if(error.code!=='ESRCH')throw error
        break
      }
      await wait(50)
    }
    assert.throws(()=>process.kill(service,0),{code:'ESRCH'})
    checkRecords(profile)
    if(!checkDaily)checkDaily=seedDaily(profile,daily)
    else checkDaily()
    console.log('Mac 工作台实窗通过',round+1,'项目 1，草稿 2，尝试 0，任务 0')
  }
} finally {cleanup()}

/** 只处理本次 Playwright 启动的 Electron 子进程。主线程被系统弹框阻塞时也要限时收尾。 */
async function closeFailedWindow(ui,child,{executablePath,profile,folder}) {
  const exited=()=>child.exitCode!==null||child.signalCode!==null
  if(exited())return
  assert.ok(child.spawnfile===executablePath&&child.spawnargs.at(-1)===folder&&
    child.spawnargs.at(-2)==='--user-data-dir='+profile,'测试进程归属异常')
  const close=async()=>{
    await ui.evaluate(({app,dialog},{profile,folder,pid})=>{
      if(process.pid!==pid||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||app.getAppPath()!==folder)
        throw Error('退出窗口归属错误')
      dialog.showMessageBoxSync=(_owner,options)=>Number(options.title==='关闭工作空间')
    },{profile,folder,pid:child.pid})
    await ui.close()
  }
  try {
    await Promise.race([close(),wait(6000,undefined,{ref:false})])
  } finally {
    if(!exited()) {
      const stopped=once(child,'exit',{signal:AbortSignal.timeout(2000)})
      child.kill('SIGKILL')
      await stopped
    }
  }
}

/** 在独立合成日常库放入已选引擎和到期计划。体验重扫、重开后核对原库及偏好。 */
function seedDaily(profile,daily) {
  const names=['bandi-p2.sqlite','local-projects-v1.sqlite','personal-engine.json']
  const files=names.map(name=>join(daily,name))
  for(const name of names.slice(0,2))copyFileSync(join(profile,name),join(daily,name))
  writeFileSync(files[2],JSON.stringify({choice:'Codex'}),{flag:'wx'})
  const db=new DatabaseSync(files[1])
  try {
    const policy={permission:'ask',memory:'',review:false,test:false,fixes:1,interval:'hourly',schedule:'虚构检查',skill:'',mcp:false}
    assert.equal(db.prepare('INSERT INTO options(project,settings,due) SELECT chat,?,1 FROM folders').run(JSON.stringify(policy)).changes,1)
  } finally {db.close()}
  const before=files.map(file=>readFileSync(file))
  return ()=>assert.ok(files.every((file,i)=>readFileSync(file).equals(before[i])),'体验改写了日常库或偏好')
}

/** 仅代选新建的虚构目录，项目关联、客户端状态、草稿和主题均由原窗口处理。 */
async function exercise(ui,{profile,folder,first}) {
  const page=await ui.firstWindow({timeout:10000})
  page.setDefaultTimeout(6000)
  const draft=page.getByRole('textbox',{name:'草稿',exact:true})
  await draft.waitFor()
  const service=await ui.evaluate(({app,dialog,BrowserWindow},{profile,folder,project})=>{
    const windows=BrowserWindow.getAllWindows()
    if(app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||app.getAppPath()!==folder||
      windows.length!==1||!windows[0].isVisible())throw Error('工作台窗口归属异常')
    const services=app.getAppMetrics().filter(p=>p.type==='Utility'&&p.name==='OnCue 本地服务')
    if(services.length!==1)throw Error('工作台服务数量异常')
    dialog.showOpenDialog=async(owner,options)=>{
      if(owner!==windows[0]||options.title!=='添加本地项目'||!options.properties.includes('openDirectory'))
        throw Error('意外选框')
      return {canceled:false,filePaths:[project]}
    }
    return services[0].pid
  },{profile,folder,project})
  assert.ok(Number.isSafeInteger(service)&&service>1)
  assert.ok(await page.evaluate(()=>!!window.bandi.tools&&!!window.organization&&!window.bandi.codex&&
    !window.bandi.projectRun&&!window.bandi.nativeRun&&!window.bandi.nativeDelivery&&!window.checkout))
  await button(page,'设置').click()
  await page.locator('.engineRow').filter({hasText:'未检测到'}).nth(2).waitFor()
  assert.equal(await page.locator('.engineRow button:disabled').count(),3)
  const scan=await page.evaluate(()=>window.bandi.tools('scan'))
  assert.ok(!scan.choice&&!Object.keys(scan.versions).length)
  await button(page,'关闭设置').click()

  async function checkDraft(body) {
    await page.getByText('当前只保存草稿',{exact:true}).waitFor()
    if(first) {
      assert.equal(await draft.inputValue(),'')
      await draft.fill(body)
      await page.getByText('草稿已同步',{exact:true}).waitFor()
    }
    assert.ok(await button(page,'发送').isDisabled())
    await draft.press('Enter')
    assert.equal(await draft.inputValue(),body)
  }
  if(first)await button(page,'切换浅色或深色主题').click()
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
  await button(page,'主会话').click()
  await page.locator('h2').getByText('主会话',{exact:true}).waitFor()
  await checkDraft(mainDraft)
  if(first)await button(page,'添加项目').click()
  else await button(page,'晨岚示例').click()
  await page.locator('.localProject .active').getByText('晨岚示例').waitFor()
  await checkDraft(projectDraft)
  if(checkFailure) {
    await interruptService(ui,profile)
    await button(page,'重新连接').waitFor()
    throw Error('模拟服务失联后的实窗断言失败')
  }
  await Promise.all([ui.waitForEvent('close',{timeout:10000}),button(page,'退出应用').click()])
  return service
}

/** 退出后只读核对同一对库，排除个人预览、误投递和后台任务。 */
function checkRecords(profile) {
  assert.ok(!existsSync(join(profile,'bandi-p1.sqlite')))
  const main=new DatabaseSync(join(profile,'bandi-p2.sqlite'),{readOnly:true})
  try {
    assert.equal(main.prepare('SELECT count(*) n FROM attempts').get().n,0)
    for(const body of [mainDraft,projectDraft])assert.equal(main.prepare('SELECT count(*) n FROM chats WHERE body=?').get(body).n,1)
  } finally {main.close()}
  const local=new DatabaseSync(join(profile,'local-projects-v1.sqlite'),{readOnly:true})
  try {
    assert.equal(local.prepare('SELECT count(*) n FROM jobs').get().n,0)
    assert.deepEqual(local.prepare('SELECT path FROM folders').all().map(row=>row.path),[project])
  } finally {local.close()}
}

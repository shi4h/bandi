import assert from 'node:assert/strict'
import {lstatSync,realpathSync} from 'node:fs'
import {relative} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {_electron} from 'playwright'
import {button} from './home-check.mjs'

/** 监视当前应用的主窗及其后续开窗事件。只看结束时的数量会漏掉瞬时弹窗和换窗，必须同时核对对象。 */
export function watchMainWindow({app,page}) {
  let opened=0
  /** 主窗必须从头至尾是同一实例，关掉原窗口后再造一扇同名窗口也不能通过。 */
  function primary(){
    const windows=app.windows()
    if(windows.length!==1||windows[0]!==page)throw Error('当前主窗身份或数量不符')
  }
  primary()
  const record=()=>{opened++}
  app.on('window',record)
  return {
    /** 在操作中和结束时复核同一实例。单窗产品没有临时弹窗例外，成功返回本轮观测的零次新增。 */
    check() {
      primary()
      if(opened!==0)throw Error('实窗核对出现额外窗口')
      return opened
    },
    /** 当前场景结束立即解除本次监听，不影响宿主的其他窗口处理。 */
    end(){app.off('window',record)}
  }
}

/** 仅自动化操作期间跟踪开窗。实装版和未安装版按同一单窗约束检查，任何结束路径都解除监听。 */
async function exerciseWindow(ui,work) {
  const monitor=watchMainWindow(ui)
  try {
    const result=await work({...ui,checkWindows:monitor.check})
    monitor.check()
    return result
  } finally {
    monitor.end()
  }
}

/** 用 Electron 的 app 对照本轮 pack 核实程序、会话与工具路径，返回版本号。manual 手动入口另查选框锁定。 */
export async function verify(app,pack,manual) {
  const {appDir,root,profile,executablePath,sample,isolatedEntry}=pack
  const version=await app.evaluate(({app,dialog},expected)=>{
    // 安装输入树的入口不接受外部资料位置，必须在本次临时根内另开全新环境。普通包仍核对原路径。
    const root=process.env.PATH
    if(expected.isolatedEntry&&(!root?.startsWith(expected.root+'\\')||
       !/^bandi-w19-[a-zA-Z0-9]{6}$/.test(root.slice(expected.root.length+1))))throw Error('预览未创建独立环境')
    const profile=expected.isolatedEntry?root+'\\profile':expected.profile
    // 开发模式同样能显示首页，必须从主进程检查包体身份和实际会话路径。
    if(!app.isPackaged||app.getAppPath()!==expected.appDir||process.execPath!==expected.executablePath||
      app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
      !expected.isolatedEntry&&root!==expected.root)throw Error('预检程序或隔离环境不匹配')
    // 退出仅确认本次工作空间。不得用统一确认代替审批，也不允许打开本机用户的文件选框。
    if(!expected.manual)dialog.showMessageBoxSync=(_owner,options)=>Number(options.title==='关闭工作空间')
    if(expected.trial) {
      // 实窗包在显示窗口前已限定选框。这里只验锁定状态，不能在事后补装而掩盖包内限制缺失。
      for(const name of ['showOpenDialog','showSaveDialog','showOpenDialogSync','showSaveDialogSync']){
        const rule=Object.getOwnPropertyDescriptor(dialog,name)
        if(typeof rule?.value!=='function'||rule.writable||rule.configurable)throw Error('试验选框未锁定')
      }
    } else {
      // 早期独立目录包只用于自动化，沿用各自的样本，不能借此获得手动试用能力。
      dialog.showSaveDialog=async()=>({canceled:true})
      dialog.showOpenDialog=async(_owner,options)=>expected.sample&&options.properties.includes('openDirectory')?
        {canceled:false,filePaths:[expected.sample]}:{canceled:true,filePaths:[]}
    }
    // 只返回核对过的版本，不传出本机目录、环境或程序参数。
    const {electron,node,chrome}=process.versions
    return {electron,node,chrome,application:app.getVersion()}
  },{appDir,root,profile,executablePath,sample,isolatedEntry,manual,trial:pack.trial===true})
  // 环境匹配不能替代版本确认，防止测到同目录中另一个正在运行的构建。
  assert.equal(version.electron,pack.versions.engine)
  assert.equal(version.application,pack.versions.version)
  return version
}

/** 用启动时留存的子进程核对退出状态。断连同样可能触发关窗通知，状态未知或异常终止一律中止本轮重开。 */
export function confirmTrialExit(child) {
  if(child?.exitCode!==0||child.signalCode!==null)throw Error('试用程序未确认正常退出，本轮停止')
}

/** 打包实窗只接受本轮空配置。独立实窗产品另须逐次消费启动号，确认原库后才允许业务观察与下次重开。 */
export async function inWindow(pack,work,{manual=false}={}) {
  if(manual&&pack.trial!==true)throw Error('手工体验只接收本次实窗测试包')
  const {profile,executablePath,env,root}=pack
  for(const dir of [root,profile]) {
    if(!lstatSync(dir).isDirectory()||relative(dir,realpathSync.native(dir)))throw Error('预检目录已变化')
  }
  // 不提供开发入口参数，程序只能装载 resources 下的正式 Electron 打包入口。
  const launch=pack.trial===true?{...env,...pack.authorize()}:env
  const at=performance.now()
  const app=await _electron.launch({executablePath,args:['--user-data-dir='+profile],env:launch,cwd:root,timeout:20000})
  // 控制连接结束后实例可能失效，须先保留当前进程。仅对独立实窗包校验，不改变原目录包的退出约定。
  const child=pack.trial===true?app.process():null
  try {
    const version=await verify(app,pack,manual)
    const page=await app.firstWindow(),errors=[]
    page.on('pageerror',error=>errors.push(error.name))
    page.setDefaultTimeout(10000)
    // 页面真实载入后才开始操作；计时包含自动化附着，避免当作纯原生冷启动时间。
    const field=name=>page.getByLabel(name,{exact:true})
    const click=name=>button(page,name).click()
    // 不能等到下次打开才认领旧库。需在本次服务已完成新建和加载后，立即固定该文件的物理身份。
    if(pack.trial===true) {
      // 恢复项目后个人输入框未必可见。等待已加载工作区的主导航，避免为捕获库身份强行切回个人会话。
      await button(page,'主会话').waitFor()
      pack.capture()
    }
    // 只把本轮夹具用途传给断言。是否具备对应桥和验证状态仍须从窗口读取，不能根据版本号推断。
    const ui={app,page,click,field,errors,root,at,acceptance:pack.acceptance}
    const result=manual?await work(ui):await exerciseWindow(ui,work)
    // 各专项结束时只允许主窗留存。不允许意外新窗被忽略。
    assert.deepEqual(errors,[])
    // 手动体验的调用方会等待本人退出。不得借退出清理替用户确认提示，或将空窗口数量记成单窗验收。
    if(manual){
      confirmTrialExit(child)
      return result
    }
    assert.equal(app.windows().length,1)
    if(pack.acceptance==='base')await checkBaseLedger(app,pack)
    return {运行版本:version,打包入口和隔离目录已核实:true,主窗数量:1,...result}
  } finally {
    if(!manual||app.windows().length)await app.close()
    // 自动化场景也会在同库重开。关闭请求完成后核实进程，避免误把失联当成一次正常重启。
    if(!manual&&pack.trial===true)confirmTrialExit(child)
  }
}

/** 基础演练结束时只读本次交付库的计数。即使界面未显示回执，后台发生领取、排队或附加资料也须拒绝。 */
async function checkBaseLedger(app,pack) {
  const {database,profile}=pack
  assert.equal(pack.trial,true)
  assert.equal(relative(profile,database),'bandi-p3-review.sqlite')
  assert.deepEqual(await app.evaluate(({app},{profile,database})=>{
    // 目录与库身份仍由本次许可核实。此处只开只读连接，不触发历史尝试的恢复逻辑。
    const fs=process.getBuiltinModule('node:fs')
    const file=fs.lstatSync(database)
    if(app.getPath('userData')!==profile||!file.isFile()||file.nlink!==1||fs.realpathSync.native(database)!==database)
      throw Error('本次交付库位置不符')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try {
      // 主会话与项目队列使用不同领取表，须同时为空，不能只检查其中一类。
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
        db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('本次交付库版本不符')
      return db.prepare(`SELECT (SELECT count(*) FROM attempts) asks,(SELECT count(*) FROM sources) sources,
        (SELECT count(*) FROM local_tasks) tasks,(SELECT count(*) FROM lead_tasks) assignments,
        (SELECT count(*) FROM queue_attempts) runs,(SELECT count(*) FROM queue_calls) calls`).get()
    } finally {db.close()}
  },{profile,database}),{asks:0,sources:0,tasks:0,assignments:0,runs:0,calls:0})
}

/** 按内容区而非外框宽度调整同一扇窗口。等待页面布局完成，避免窄屏误判为宽屏。 */
export async function resize({app,page},width) {
  await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,900),width)
  await page.waitForFunction(width=>innerWidth===width&&innerHeight===900,width)
}

/** 仅采集本应用各进程的 Electron 公开指标。首次读数预热，后续按实测间隔记 CPU 和工作集，不记录 PID。 */
export async function idle(app) {
  await wait(1000)
  await app.evaluate(({app})=>{app.getAppMetrics()})
  const samples=[]
  let last=performance.now()
  // 同为 Utility 的进程按已知服务名区分，公开记录只写角色，不带系统提供的任意名称。
  for(let i=0;i<3;i++) {
    await wait(1000)
    const processes=await app.evaluate(({app})=>app.getAppMetrics().map(({type,name,serviceName,cpu,memory})=>({
      角色:name==='班底本地服务'?'本地服务':serviceName==='network.mojom.NetworkService'?'网络服务':type,
      类型:type,CPU百分比:cpu.percentCPUUsage,工作集KiB:memory.workingSetSize,峰值工作集KiB:memory.peakWorkingSetSize
    })))
    // CPU 为 Electron 自身统计值。渲染进程和本地服务必须真实在场，不能以只有主进程的空壳作为基线。
    for(const role of ['Browser','Tab','本地服务'])assert.ok(processes.some(proc=>proc.角色===role))
    assert.ok(processes.every(proc=>Number.isFinite(proc.CPU百分比)&&proc.工作集KiB>0))
    // 保留实际采样间隔，避免将自动化通道延迟误当成固定整秒。
    samples.push({间隔毫秒:Math.round(performance.now()-last),进程:processes})
    last=performance.now()
  }
  return samples
}

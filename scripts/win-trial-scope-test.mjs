import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {linkSync,mkdirSync,readFileSync,readdirSync,renameSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {testArea} from './win-test-area.mjs'
import {test} from 'node:test'
import {consumeTrial,freshTrial,restrictTrialDialogs} from './win-trial-scope.mjs'
import {confirmTrialExit} from './win-window.mjs'

/** 每例独占一个真实临时根，只清理由本例创建且物理身份未变的目录。库用虚构文本占位，不连接 SQLite。 */
function sample(t) {
  return testArea(t,'trial')
}

/** 合并本次额外许可，模拟新建子进程的最小环境，不复制当前用户的任何环境键。 */
function launch(trial) {
  return {...trial.env,...trial.authorize()}
}

/** 用原入口的单次许可建立本轮占位库，在原窗就绪时点固定身份，便于检验后续同名替换。 */
function opened(t) {
  const trial=sample(t)
  consumeTrial(launch(trial),trial.profile)
  writeFileSync(trial.database,'虚构原库',{flag:'wx'})
  trial.capture()
  return trial
}

/** 用必定抛错的虚构选框代替系统入口。即使限制漏装或代码回退，测试也绝不会拉起本机选择器。 */
function lockedSample(t) {
  const trial=sample(t),scope=consumeTrial(launch(trial),trial.profile)
  const unexpected=()=>assert.fail('实窗包不得调用系统选框')
  const dialog={showOpenDialog:unexpected,showSaveDialog:unexpected,showOpenDialogSync:unexpected,showSaveDialogSync:unexpected}
  restrictTrialDialogs(dialog,scope)
  return {dialog,scope,request:{title:'选择虚构项目父目录',properties:['openDirectory','dontAddToRecent']}}
}

test('加载主程序前锁定试用选框，只有虚构项目父目录可用，任何文件和另存请求均取消',async t=>{
  const {dialog,scope,request}=lockedSample(t)
  const folder=await dialog.showOpenDialog({},request)
  assert.deepEqual(folder,{canceled:false,filePaths:[scope.sample]})
  // 不识别的用途、多选、文件、漏参等都不得借一次虚构目录选择开放系统选框。
  for(const options of [undefined,{}, {...request,title:'选择资料'}, {...request,properties:['openFile']},
    {...request,properties:[...request.properties,'multiSelections']}])
    assert.deepEqual(await dialog.showOpenDialog({},options),{canceled:true,filePaths:[]})
  assert.deepEqual(await dialog.showSaveDialog({},request),{canceled:true})
  // 同步入口和后来接管的外部驱动都不得绕过限制。原生退出确认仍交给窗口本身。
  assert.equal(dialog.showOpenDialogSync({},request),undefined)
  assert.equal(dialog.showSaveDialogSync({},request),undefined)
  for(const key of Object.keys(dialog))assert.throws(()=>{dialog[key]=()=>{}},TypeError)
})

test('运行中同名重建虚构父目录时选框失效，不沿新目录继续授权',async t=>{
  const {dialog,scope,request}=lockedSample(t)
  renameSync(scope.sample,join(scope.root,'本轮旧样本'))
  mkdirSync(scope.sample)
  // 即使目录结构和名称完全相同，也必须核对原样本的物理身份。
  for(const part of ['前端','服务','小程序','复核'])mkdirSync(join(scope.sample,part))
  assert.deepEqual(await dialog.showOpenDialog({},request),{canceled:true,filePaths:[]})
})

test('收到关窗事件只在原进程确已正常退出后允许重开，失联、异常和信号终止均拒绝',()=>{
  for(const child of [undefined,{}, {exitCode:null,signalCode:null},{exitCode:1,signalCode:null},
    {exitCode:null,signalCode:'SIGTERM'},{exitCode:0,signalCode:'SIGTERM'}])
    assert.throws(()=>confirmTrialExit(child),/未确认正常退出/)
  confirmTrialExit({exitCode:0,signalCode:null})
})

test('只用全新商城样本启动，首次由服务创建库，之后每轮单独授权并核准原库',t=>{
  const trial=sample(t),{root,profile,sample:home,database,env,authorize,capture}=trial
  const paths={root,profile,sample:home,database}
  assert.equal(database,join(profile,'bandi-p2.sqlite'))
  assert.deepEqual(readdirSync(profile),[])
  // 保留旧夹具的无 Git 双目录、排除项与同名说明，绝不触碰现有工作区。
  assert.deepEqual(readdirSync(join(home,'前端','.git')),[])
  assert.match(readFileSync(join(home,'服务','字段说明.md'),'utf8'),/服务乙/)
  assert.match(readFileSync(join(home,'前端','字段说明.md'),'utf8'),/前端甲/)
  const grant=authorize()
  assert.deepEqual(Object.keys(grant),['BANDI_W19_TRIAL'])
  assert.deepEqual(consumeTrial({...env,...grant},profile),paths)
  // 第一次核准时仍须无库。首窗准备好才确认文件身份，后续沿用此物理文件。
  writeFileSync(database,'虚构原库',{flag:'wx'})
  capture()
  const next=authorize()
  assert.notEqual(grant.BANDI_W19_TRIAL,next.BANDI_W19_TRIAL)
  assert.deepEqual(consumeTrial({...env,...next},profile),paths)
  capture()
  assert.equal(readFileSync(database,'utf8'),'虚构原库')
})

for(const relay of [false,true])test((relay?'经中间进程':'直接子进程')+'启动时只接受本轮首次许可',t=>{
  const trial=sample(t),{root,profile}=trial,env=launch(trial)
  const entry=new URL('./win-trial-scope.mjs',import.meta.url)
  const source='import {consumeTrial} from '+JSON.stringify(entry.href)+';consumeTrial(process.env,process.argv[1])'
  // 仅调用本测试的 Node 入口及同一份模块，不启动窗口、服务、终端或客户端。子进程不输出环境或路径。
  // Windows 上 Playwright 会多一层进程。用同一 Node 转发固定参数，不读外部脚本或调用命令解释器。
  const forward="const {spawnSync}=require('node:child_process');process.exitCode=spawnSync(process.execPath,process.argv.slice(1),{stdio:'ignore',windowsHide:true,timeout:5000}).status??2"
  const args=['--input-type=module','-e',source,profile]
  if(relay)args.unshift('-e',forward,'--')
  const run=()=>spawnSync(process.execPath,args,{
    cwd:root,env,windowsHide:true,stdio:'ignore',timeout:8000
  }).status
  assert.equal(run(),0)
  assert.equal(run(),1)
})

test('缺号、旧号、另一轮许可或任意一个隔离路径不符均拒绝，失败不回显路径和单号',t=>{
  const trial=sample(t),other=sample(t),{root,profile,env}=trial
  const keys=['PATH','TEMP','TMP','USERPROFILE','HOME','APPDATA','LOCALAPPDATA']
  assert.deepEqual(Object.keys(env).sort(),[...keys,'SystemRoot','WINDIR'].sort())
  assert.ok(keys.every(key=>env[key]===root))
  // 防止参数成为旧目录入口；同一轮待消费期间不能再签发第二个号。
  assert.throws(()=>freshTrial(other.root))
  assert.throws(()=>trial.capture())
  assert.throws(()=>consumeTrial(env,profile))
  const current=launch(trial)
  assert.throws(()=>trial.authorize())
  for(const key of keys) assert.throws(()=>consumeTrial({...current,[key]:other.root},profile),/环境不匹配/)
  // 复制一个合法单号到另一份同形状的全新目录，不能授予该轮读取资格。
  assert.throws(()=>consumeTrial({...other.env,BANDI_W19_TRIAL:current.BANDI_W19_TRIAL},other.profile),/许可无效/)
  assert.throws(()=>consumeTrial(current,other.profile),/环境不匹配/)
  assert.throws(()=>trial.capture())
  consumeTrial(current,profile)
  assert.throws(()=>consumeTrial(current,profile),/许可无效/)
  assert.throws(()=>trial.capture(),/原库未核实/)
})

test('首次只能为空，申请后介入的同名库与附属日志均保留原样且不能进入业务入口',t=>{
  const old=sample(t)
  writeFileSync(old.database,'虚构占位',{flag:'wx'})
  assert.throws(()=>old.authorize(),/非空/)
  for(const suffix of ['','-wal','-shm','-journal']) {
    const trial=sample(t),env=launch(trial)
    // 仅在授权后创建一份虚构文件，排除父端已经拒绝的情况。
    const file=trial.database+suffix
    writeFileSync(file,'本次模拟旧文件',{flag:'wx'})
    assert.throws(()=>consumeTrial(env,trial.profile))
    assert.equal(readFileSync(file,'utf8'),'本次模拟旧文件')
  }
})

for(const stage of ['授权前','消费前','确认前']) {
  test('重开'+stage+'出现同名同内容的其他库不能改变首次记录的原库身份',t=>{
    const trial=opened(t),{database,profile}=trial
    const env=stage==='授权前'?null:launch(trial)
    if(stage==='确认前') consumeTrial(env,profile)
    // 始终在本次真实临时根中保留原件，新建独立文件，不能只靠库名、长度或正文判断同一份。
    renameSync(database,join(profile,'虚构原件'))
    writeFileSync(database,'虚构原库',{flag:'wx'})
    if(stage==='授权前') assert.throws(()=>trial.authorize(),/原库已替换/)
    if(stage==='消费前') assert.throws(()=>consumeTrial(env,profile),/许可无效/)
    if(stage==='确认前') assert.throws(()=>trial.capture(),/原库未核实/)
  })
}

test('重开时拒绝库硬链接、同名新目录与指向其他位置的父目录',t=>{
  const linked=opened(t)
  linkSync(linked.database,join(linked.root,'虚构别名'))
  assert.throws(()=>linked.authorize(),/库形态/)
  const changed=sample(t)
  renameSync(changed.profile,join(changed.root,'旧位置'))
  mkdirSync(changed.profile)
  assert.throws(()=>changed.authorize(),/目录已替换/)
  // 仅在本轮将商城根临时改为指向原目录的联接，实际内容相同也不能通过。
  const trial=sample(t),env=launch(trial)
  const target=join(trial.root,'本轮对照')
  renameSync(trial.sample,target)
  symlinkSync(target,trial.sample,'junction')
  assert.throws(()=>consumeTrial(env,trial.profile),/目录形态/)
})

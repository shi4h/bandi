import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readdirSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {checkEvidence} from './win-msi.mjs'
import {complete,fileDigest,receiptBytes,verifySummary} from './win-msi-files.mjs'
import {checkImage,safeJson} from './win-report.mjs'

// 固定在仓内的脱敏记录，不接收外部路径。更换实窗候选时必须同时切换静态记录和各批实测。
const root=fileURLToPath(new URL('../docs/evidence/',import.meta.url))
const previewDir=join(root,'p4-win-msi-checked')
const trialDir=join(root,'p4-win-msi-trial-checked')
const workDir=join(root,'p4-win-trial-checked')
const inputDir=join(root,'p4-win-trial-input-checked')
const navDir=join(root,'p4-win-trial-navigation'),navFile='同窗切换与取消退出.json'
const workFile='实窗包复核.json',inputFile='实窗键盘复核.json'
const widths=[1440,1280,1024]

/** 只读固定小型归档。先核实普通单链接文件和脱敏格式，再把清单的实际读取字节与已验回执绑定。 */
function readRecord(folder,name,expectedHash) {
  const bytes=receiptBytes(join(folder,name))
  let record
  try {record=JSON.parse(bytes.toString('utf8'))} catch {throw Error('归档格式异常')}
  // 禁止以重复键、隐藏原文或非规范排版混入另一份资料。报错不回显正文。
  assert.ok(bytes.equals(Buffer.from(safeJson(record))),'脱敏记录与原始字节不同')
  if(expectedHash)assert.equal(createHash('sha256').update(bytes).digest('hex'),expectedHash,'归档原件发生变化')
  return record
}

/** 核对清单与静态回执，已固定整份原件时传入 expected。包体摘要来自回执，离线检查不打开 MSI 或柜。 */
function product(folder,trial,expected) {
  const report=checkEvidence(folder,expected),ok=report.校验
  const manifest=readRecord(folder,'manifest.json',report.清单摘要)
  const {files}=manifest
  assert.deepEqual(manifest,complete(files,trial))
  // Windows 目标不区分大小写，原始顺序还决定柜内编号。不能单靠总数认定同一份程序。
  const seen=new Set()
  for(const [i,file] of files.entries()){
    assert.ok(!i||files[i-1].path<file.path,'安装清单顺序错误')
    seen.add(file.path.toLowerCase())
    // 正整数和摘要格式取自现有组包约束，不在此比对未随归档提交的运行文件。
    assert.ok(Number.isSafeInteger(file.size)&&file.size>0&&file.size<=512*1024*1024)
    assert.match(file.sha256,/^[a-f0-9]{64}$/)
  }
  assert.equal(seen.size,files.length,'出现大小写重复的目标')
  // 复用静态核验端对平台、产品根、文件数量、总字节、表及动作的要求。
  const {msiBytes,msiSha256}=ok
  assert.ok(Number.isSafeInteger(msiBytes)&&msiBytes>0)
  verifySummary({ok,files,digest:{msiBytes,msiSha256},trial})
  return {report,files}
}

/** 仅比较旧版普通预览和副窗测试包共用的页面和运行时。五个文件区分入口与能力，新单窗包另验。 */
function compareProducts(preview,trial) {
  const a=preview.report,b=trial.report
  assert.notEqual(a.校验.msiSha256,b.校验.msiSha256)
  assert.notEqual(a.清单摘要,b.清单摘要)
  assert.equal(a.构建.engine,b.构建.engine)
  // 不能让浏览器端依赖差异混进产品权限差异。终端的精确运行文件由 complete 限定。
  const {'node-pty':pty,...shared}=b.构建.dependencies
  assert.ok(pty?.version&&pty.license==='MIT')
  assert.deepEqual(a.构建.dependencies,shared)
  const rest=new Map(trial.files.map(file=>[file.path,file]))
  const distinct=new Set(['entry.mjs','main.cjs','preload.cjs','service.cjs','package.json'].map(name=>'resources/app/'+name))
  for(const file of preview.files){
    const next=rest.get(file.path)
    assert.ok(next,'实窗包缺少普通预览的共用文件')
    // 失去专用入口或服务会改变可访问范围。页面分块、许可和运行时则须逐字节复用。
    if(distinct.delete(file.path))assert.notEqual(next.sha256,file.sha256,'产品专属文件被混用')
    else assert.deepEqual(next,file,'共用文件内容不同')
    rest.delete(file.path)
  }
  assert.equal(distinct.size,0)
  assert.ok(rest.delete('licenses/node-pty.txt')&&rest.size>0)
  for(const name of rest.keys())assert.ok(name.startsWith('resources/app/node_modules/node-pty/'),'非终端文件混入实窗包')
}

/** 将不同场景的启动记录展开成每次可核实的视图。重开也有单独的观察时，要与首启一并核实。 */
function group(data,kind) {
  if(kind==='工作')return {counts:[4,7],views:[data.终端,...data.双回报]}
  if(kind==='输入')return {counts:[1,2],views:[data.个人输入]}
  if(kind==='同窗')return {counts:[3,6],views:data.同窗.flatMap(row=>[row,row.重开])}
  if(kind==='恢复')return {counts:[3,6],views:data.队列恢复.flatMap(row=>[row,row.重开])}
  throw Error('缺少实窗核对场景')
}

/** origin 按归档目录指定。两代实装的产品名、版本和位置相同，须分别核对来源、登记及对应的清单。 */
function checkOrigin(run,report,origin) {
  const names={副本:'实窗测试 MSI 同清单的未安装程序副本',实装:'当前用户实际安装的实窗测试程序',
    单窗:'当前用户实际安装的单窗测试程序'}
  assert.ok(Object.hasOwn(names,origin),'运行来源未知')
  assert.equal(run.范围,names[origin]+'，固定虚构目录，未调用真实引擎','运行来源不符')
  const installed=origin!=='副本'
  assert.equal(Object.hasOwn(run,'安装核对'),installed,'运行来源与登记不符')
  if(!installed)return
  // 相同版本、标题或产品目录不能代替本地功能、组件登记和试用前后的逐件核实。
  const ok=report.校验
  assert.deepEqual(run.安装核对,{产品:'Bandi W19 Trial',版本:ok.version,当前用户:true,产品状态:5,本地功能状态:3,
    组件标记:ok.verified,文件数:ok.verified,总字节:ok.bytes,安装位置:ok.root,运行前后逐件一致:true},'登记与清单不符')
}

/** 按 msiexec 退出码、系统登记、原件和菜单实测核对本机安装。不以存在卸载登记推断已实际测试卸载。 */
function checkInstallation(record,report) {
  const {安装:run,查验:post}=record,ok=report.校验
  assert.deepEqual([record.安装包摘要,record.清单摘要],[ok.msiSha256,report.清单摘要])
  assert.deepEqual([run.安装前,run.安装退出码,run.安装后,run.功能状态,run.安装上下文],[-1,0,5,3,'0'],'安装结果不符')
  assert.deepEqual([run.产品名称,run.产品版本,run.组件登记,run.目标目录],['Bandi W19 Trial',ok.version,true,true])
  // 当前用户的兼容卸载子项可能不存在，应以实际记录到的两处系统登记与安装器上下文合看。
  assert.deepEqual([post.当前用户,post.正确载荷,post.总字节,post.正确标记],[true,ok.verified,ok.bytes,ok.verified])
  for(const key of [post.机器卸载项,post.用户应用登记])
    assert.deepEqual(key,{存在:true,未禁止移除:true,卸载命令匹配:true,名称匹配:true,未隐藏:true})
  assert.ok(record.菜单.副本一致&&!record.菜单.开机启动)
  // 普通菜单和系统最小搜索目录都必须能实际打开安装程序，不能只核对快捷方式的静态参数。
  for(const item of [record.菜单开启,record.仅系统搜索目录开启]){
    assert.deepEqual([item.开始菜单打开,item.安装位置核对,item.可响应主窗,item.正常请求关闭,item.已退出,item.控制器退出码],
      [true,true,1,true,true,0],'入口状态不符')
    assert.ok(Date.parse(run.开始)<Date.parse(run.结束)&&Date.parse(run.结束)<Date.parse(item.时间))
  }
}

/** 按 kind 核对本批配置和启动数。来源 origin 由调用方指定，禁止用普通包、旧实装或仅试跑的记录补位。 */
function checkRun(run,report,kind,origin='副本') {
  safeJson(run)
  assert.equal(run.安装包摘要,report.校验.msiSha256,'实窗安装包摘要不符')
  assert.equal(run.清单摘要,report.清单摘要,'实窗清单摘要不符')
  assert.equal(run.逐件一致,report.校验.verified)
  checkOrigin(run,report,origin)
  // 报告的产品和版本均要与独立核验记录相符，不能只看页面上的名称。
  assert.deepEqual(run.构建,report.构建,'实窗构建不符')
  const {counts,views}=group(run.实测,kind)
  assert.deepEqual([run.新建配置,run.启动次数],counts)
  for(const view of views){
    // 运行版本取自实窗，不能用另一个版本的自动化结果拼出同一产品。
    assert.ok(view.打包入口和隔离目录已核实===true&&view.主窗数量===1)
    assert.equal(view.运行版本.electron,report.构建.engine)
    assert.equal(view.运行版本.application,report.构建.version)
  }
}

/** 对每档同窗实测核对原文件和终端归属、拒绝范围、取消后的状态及重开空列表。返回预先限定的三张图名。 */
function checkNavigation(data) {
  assert.equal(data.同窗.length,widths.length)
  const names=widths.map(width=>'无工具-回到原项目-'+width+'.png')
  for(const [i,row] of data.同窗.entries()) {
    assert.deepEqual([row.宽度,row.高度,row.额外窗口,row.重开.重开额外窗口],[widths[i],900,0,0],'同窗导航额外开窗')
    assert.deepEqual(row.离开时旧终端拒绝,['A 商城','B 订单','主会话'])
    // 同名原文须来自不同根。工作目录通过原会话真实回显验证，不能跟随当前文件选择一起改变。
    assert.deepEqual(row.同名文件,['前端甲原文','服务乙原文'])
    assert.deepEqual([row.文件目录,row.终端目录,row.取消退出后保持原会话,row.退出码],['服务','前端',true,0],'终端被替换')
    assert.deepEqual([row.重开.重新打开原项目,row.重开.未附着旧终端,row.重开.宿主会话数],[true,true,0],'重开后会话异常')
    assert.deepEqual(row.截图,[names[i]])
  }
  assert.deepEqual(data.截图,names)
  return names
}

/** 仅验证毫秒读数有效。没有获准的性能预算，不固定某一轮时延，也不擅自判定是否达标。 */
function elapsed(value) {
  assert.ok(Number.isFinite(value)&&value>=0,'缺少有效耗时')
}

/** 终端需在同一会话完成三档缩放并正常退出。窄屏会收起侧栏，列数应变化但不要求单调下降。 */
function checkTerminal(terminal) {
  assert.equal(terminal.同一终端连续缩放,true)
  assert.equal(terminal.退出码,0)
  elapsed(terminal.点击启动至定位并回显毫秒)
  assert.equal(terminal.三档.length,widths.length)
  for(const [i,row] of terminal.三档.entries()){
    // 只有后两档发生缩放，首档启动用时另计。
    assert.deepEqual([row.宽度,row.高度],[widths[i],900])
    assert.ok([row.列,row.行].every(n=>Number.isSafeInteger(n)&&n>0))
    if(i) {
      assert.notEqual(row.列,terminal.三档[i-1].列,'缩放后仍为原列数')
      elapsed(row.调整至宿主同步毫秒)
    }
  }
}

/** 由归档批次指定 single。窗口和计时口径必须配套，重开还要核对同一任务、原额度及未发稿。 */
function checkPair(row,width,single=false) {
  // 旧包的 1 代表副窗数，新包的 1 代表全部窗口数。如果只核对数值，旧包结果会被误认作单窗。
  const [count,extra]=single?['窗口数','显式组织副窗数']:['显式组织副窗数','窗口数']
  assert.ok(row[count]===1&&!Object.hasOwn(row,extra),'窗口记录与归档批次不符')
  assert.deepEqual([row.宽度,row.高度],[width,900])
  const focused={合成中:true,焦点:true,对象:true,预编辑:true,光标:true}
  assert.deepEqual(row.事件核对,{开始:1,结束:1,回报时:[focused,focused],失焦:false,对象变化:false},'回报打断预编辑')
  // 两个不同项目依次通知，不能拿同一项目重复回报凑数。
  assert.deepEqual(row.模拟回报.map(item=>[item.项目,item.已完成项数]),[['A 商城',1],['B 订单',2]])
  // 模拟回执与副窗按钮起点不同，不能同时出现，也不按缺失字段回退到另一种读数。
  const timing=single?'模拟回执至主窗可见毫秒':'模拟按钮至主窗可见毫秒'
  for(const item of row.模拟回报){
    assert.ok(Object.hasOwn(item,timing)&&Object.keys(item).length===3,'回报计时与归档批次不符')
    elapsed(item[timing])
  }
  assert.deepEqual(row.队列,{任务数:2,名额:2,逐项各一次完成:true,剩余占用:0,模拟启动:2,模拟完成:2})
  // 队列计数相同还不足以证明任务没有换号，必须同时核对实窗记录中的身份和草稿断言。
  assert.deepEqual(row.重开队列,row.队列,'重开队列变化')
  assert.ok(row.原任务与额度不变===true&&row.重开保留未发稿===true,'原任务或未发稿未恢复')
  assert.ok(row.键盘往返和会话隔离===true&&row.新库无旧稿与旧卡===true,'会话或新库隔离不符')
}

/** 校对个人输入、三次静置以及原进程退出后的草稿恢复，避免将普通预览每次新开库当作持久化证据。 */
function checkPersonal(input) {
  assert.equal(input.双客户端入口,'隔离搜索路径均未检测到')
  assert.equal(input.组织和终端入口关闭,false)
  assert.equal(input.原进程退出后同包恢复末档草稿,true,'末档草稿未恢复')
  elapsed(input.启动至草稿可编辑毫秒)
  // 空闲样本必须有实际进程记录。此处不把不同进程共享页的工作集之和当作独占用量。
  assert.equal(input.空闲采样.length,3)
  for(const sample of input.空闲采样){
    assert.ok(sample.间隔毫秒>0&&sample.进程.length>0)
    assert.ok(sample.进程.every(p=>Number.isFinite(p.工作集KiB)&&p.工作集KiB>0))
  }
  // 1024 档专门核实抽屉关闭后焦点返回，不允许拿大窗口的三栏记录替代。
  assert.equal(input.三档.length,widths.length)
  for(const [i,row] of input.三档.entries()){
    assert.deepEqual([row.宽度,row.高度,row.键盘往返和会话草稿隔离],[widths[i],900,true])
    assert.equal(row.详情,row.宽度===1024?'抽屉关闭并还原焦点':'三栏收放')
    elapsed(row.合成至读回毫秒)
    elapsed(row.末次输入至显示已同步毫秒)
  }
}

/** 从固定用途构造文件名，核对各档和总表后返回两批图片。报告中的任何路径都不得直接交给文件接口。 */
function pictures(work,input) {
  const consoleShots=[],draftShots=[]
  for(const [i,width] of widths.entries()){
    const terminal=['无工具-便携包终端-'+width+'.png']
    const pair=['双回报-预编辑-'+width+'.png','双回报-未发稿-'+width+'.png']
    const personal=['实窗包-中文草稿-'+width+'.png']
    if(width===1024)personal.unshift('实窗包-详情抽屉-1024.png')
    // 即使总清单正确，分档调换仍会让错误的窗口状态被当成通过。
    assert.deepEqual(work.终端.三档[i].截图,terminal,'终端截图不符')
    assert.deepEqual(work.双回报[i].截图,pair,'双回报截图不符')
    assert.deepEqual(input.个人输入.三档[i].截图,personal,'个人输入截图不符')
    consoleShots.push(...terminal,...pair)
    draftShots.push(...personal)
  }
  assert.deepEqual(work.截图,consoleShots)
  assert.deepEqual(input.截图,draftShots)
  return {consoleShots,draftShots}
}

/** 只读本批报告列明的固定截图。归档后同宽图片仍可能被替换，需逐图核对原始字节，不对界面内容作自动判断。 */
function checkPictures(folder,record,names,hashes) {
  const expected=new Set([record,...names])
  // 文件名可能含分隔字符。逐项比集合，不把陌生名称带进错误提示。
  assert.ok(expected.size===names.length+1&&isDeepStrictEqual(new Set(readdirSync(folder)),expected),'实窗归档清单不符')
  const actual={}
  for(const name of names){
    // 路径由分档白名单产生。宽高来自本档，不根据报告中的摘要决定读取范围。
    const file=join(folder,name)
    checkImage(file,Number(name.match(/-(\d+)\.png$/)[1]))
    actual[name]=fileDigest(file).sha256
  }
  assert.deepEqual(actual,hashes,'实窗原图摘要不符')
}

// 所有反例仅修改内存克隆。整个测试不生成安装包、启动实窗、创建临时库或改写任何证据。
const preview=product(previewDir,false),trial=product(trialDir,true)
const work=readRecord(workDir,workFile),input=readRecord(inputDir,inputFile)
const nav=readRecord(navDir,navFile)
// 两种来源有相同文件名和图片尺寸。以首次归档的整份报告固定各自的场景、时间与原图摘要。
const state=readRecord(join(root,'p4-win-installed-state'),'安装核对.json',
  'f3fadff5343333a134a4aa6245f2c0928b4a6e2f9255dc374e5612e390892aee')
const placed=join(root,'p4-win-installed'),typed=placed+'-input',switched=placed+'-navigation'
const actual=readRecord(placed,workFile,'7dad40eb9d75ab7828d06ce83971a4817fe29c1966d1dcae0b7426f1d55955b0')
const keys=readRecord(typed,inputFile,'b6e002d4f3fc24c91be157c01c4efcce53a42d6c522d28471cf165fe8dee4ec3')
const route=readRecord(switched,navFile,'f79da2e5632b27b94cca092602c06417cbae8f96234e4a94955227aa4759ec73')
const queueDir=placed+'-queue',queueFile='未决队列与迟到回报.json'
const pending=readRecord(queueDir,queueFile,'2ef89318ebb93a4e3ebe420d473e56ac88a53766566f3d6d4019f2ae51da290b')

test('普通预览和旧副窗测试包各自符合静态回执，页面复用，入口和终端能力分离',()=>{
  compareProducts(preview,trial)
  assert.throws(()=>complete(preview.files,true),/缺少必需/)
  assert.throws(()=>complete(trial.files,false),/产品范围/)
})

test('三批实窗报告均绑定同一实窗测试包，合计八份新配置、十五次启动',()=>{
  checkRun(work,trial.report,'工作')
  checkRun(input,trial.report,'输入')
  checkRun(nav,trial.report,'同窗')
})

test('同一终端连续三档缩放，两项回报不打断输入，重开仍为原任务',()=>{
  checkTerminal(work.实测.终端)
  assert.equal(work.实测.双回报.length,widths.length)
  for(const [i,width] of widths.entries())checkPair(work.实测.双回报[i],width)
})

test('三档个人输入和键盘隔离、窄屏焦点及末档原稿重开有完整记录',()=>{
  checkPersonal(input.实测.个人输入)
})

test('三批共十六张截图均匹配用途、档位、原图摘要及 PNG 尺寸',()=>{
  const {consoleShots,draftShots}=pictures(work.实测,input.实测)
  const navShots=checkNavigation(nav.实测)
  assert.equal(new Set([...consoleShots,...draftShots,...navShots]).size,16)
  checkPictures(workDir,workFile,consoleShots,work.截图摘要)
  checkPictures(inputDir,inputFile,draftShots,input.截图摘要)
  checkPictures(navDir,navFile,navShots,nav.截图摘要)
  // 只在内存错配一个有效摘要，不写入或修改已归档的图片。
  const wrong={...input.截图摘要,[draftShots[0]]:work.截图摘要[consoleShots[0]]}
  assert.throws(()=>checkPictures(inputDir,inputFile,draftShots,wrong),/原图摘要/)
})

test('拒绝普通预览回执冒用、清单错配以及实窗报告夹带敏感路径',()=>{
  assert.throws(()=>checkRun(work,preview.report,'工作'),/实窗安装包摘要/)
  assert.throws(()=>checkRun({...input,清单摘要:preview.report.清单摘要},trial.report,'输入'),/实窗清单摘要/)
  assert.throws(()=>checkRun({...input,路径:'C:/虚构目录'},trial.report,'输入'),/不可归档/)
})

test('拒绝切项目短暂开窗、终端随文件改位置以及重开后自动启动',()=>{
  const changed=structuredClone(nav.实测),first=changed.同窗[0]
  first.额外窗口=1
  assert.throws(()=>checkNavigation(changed),/额外开窗/)
  // 每次只放一个错误，避免前一个异常掩盖后续核对条件。
  first.额外窗口=0
  first.终端目录='服务'
  assert.throws(()=>checkNavigation(changed),/终端被替换/)
  first.终端目录='前端'
  first.重开.宿主会话数=1
  assert.throws(()=>checkNavigation(changed),/重开后会话异常/)
})

test('拒绝预编辑失焦、重开占用未释放和跨档借图',()=>{
  const first=work.实测.双回报[0],changed=structuredClone(first)
  changed.事件核对.回报时[1].焦点=false
  assert.throws(()=>checkPair(changed,widths[0]),/回报打断预编辑/)
  // 只动重开结果和分档截图，保留其余真值，保证反例在对应的核对步骤失败。
  assert.throws(()=>checkPair({...first,重开队列:{...first.重开队列,剩余占用:1}},widths[0]),/重开队列变化/)
  const other=structuredClone(input.实测)
  other.个人输入.三档[0].截图=other.个人输入.三档[1].截图
  assert.throws(()=>pictures(work.实测,other),/个人输入截图不符/)
})

test('实际安装使用核准的实窗包，登记及两次开始菜单启动均有完整记录',()=>{
  checkInstallation(state,trial.report)
  assert.throws(()=>checkInstallation({...state,安装:{...state.安装,安装退出码:1}},trial.report),/安装结果/)
  assert.throws(()=>checkInstallation({...state,仅系统搜索目录开启:{...state.菜单开启,可响应主窗:2}},trial.report),/入口状态/)
})

test('实装三批共八个新库、十五次启动，原件与当前用户登记均已核实',()=>{
  for(const [run,kind] of [[actual,'工作'],[keys,'输入'],[route,'同窗']]){
    checkRun(run,trial.report,kind,'实装')
    assert.ok(Date.parse(state.安装.结束)<Date.parse(run.时间),'安装前的实测不能作为安装证据')
  }
})

/** 核对同代实装的三份报告及各自目录下的原图。single 只切换窗口与回执的核对口径，不能省略既有断言。 */
function installedViews(base,{work,input,nav},single) {
  checkTerminal(work.实测.终端)
  assert.equal(work.实测.双回报.length,widths.length)
  for(const [i,width] of widths.entries())checkPair(work.实测.双回报[i],width,single)
  checkPersonal(input.实测.个人输入)
  // 报告绑定本批原图，即使程序版本与未安装副本相同且窗口等宽，也不得从另一目录借图。
  const {consoleShots,draftShots}=pictures(work.实测,input.实测)
  const navShots=checkNavigation(nav.实测)
  assert.equal(new Set([...consoleShots,...draftShots,...navShots]).size,16)
  checkPictures(base,workFile,consoleShots,work.截图摘要)
  checkPictures(base+'-input',inputFile,draftShots,input.截图摘要)
  checkPictures(base+'-navigation',navFile,navShots,nav.截图摘要)
}

test('实装同一终端、双回报、草稿、同窗切换与取消退出均有对应的十六张原图',()=>{
  installedViews(placed,{work:actual,input:keys,nav:route},false)
})

test('拒绝未安装副本和实装混用、登记变化、终检遗漏或少件',()=>{
  assert.throws(()=>checkRun(work,trial.report,'工作','实装'),/运行来源/)
  assert.throws(()=>checkRun(actual,trial.report,'工作','单窗'),/运行来源/)
  assert.throws(()=>checkRun(keys,trial.report,'输入'),/运行来源/)
  for(const change of [{当前用户:false},{本地功能状态:1},{文件数:103},{运行前后逐件一致:false}]){
    const changed={...route,安装核对:{...route.安装核对,...change}}
    assert.throws(()=>checkRun(changed,trial.report,'同窗','实装'),/登记与清单/)
  }
})

/** 按同一组原回合和八个观察点复核占用、启动与额度。释放名额的旧回报和本人实际调度必须分开。 */
function checkRecovery(row,width) {
  const stages=['首次并行','暂停未决','重开核对占用','核停商城','旧回执不调度','刷新保留原步骤','主动调度清单','清单完成']
  assert.deepEqual([row.宽度,row.高度,row.执行端,row.同库重开,row.保留原三项],[width,900,'本机模拟',true,true])
  assert.deepEqual([row.并发名额,row.迟到回执新增启动,row.显式调度新增启动],[2,0,1])
  assert.deepEqual(row.阶段.map(item=>item.阶段),stages)
  // 等待调度的清单即使有额度也不得占名额。主动调度之后只多一次，最终不占用任何名额。
  assert.deepEqual(row.阶段.map(item=>item.占用),[2,2,2,1,0,0,1,0],'恢复后占用不符')
  assert.deepEqual(row.阶段[2].回合.map(item=>item.状态),['待核实','待核实','等待名额'])
  for(const [i,stage] of row.阶段.entries()){
    assert.deepEqual(stage.回合.map(item=>item.任务),['A 商城新增登录','B 订单修复分页','个人空间列清单'])
    const used=i<6?0:1
    // 逐步对照真实事件数，防止仅沿用汇总的新增启动字段掩盖补发或重复扣减。
    assert.deepEqual(stage.回合.map(item=>item.启动次数),[1,1,used],'清单提前启动或原项重复执行')
    assert.equal(stage.回合[2].用量,'已用 '+used+' / 1 次　预留 0 次')
    if(i===4||i===5)assert.equal(stage.回合[2].状态,'等待调度')
  }
  assert.deepEqual(row.阶段.at(-1).回合.map(item=>item.状态),['已停止','已完成','已完成'])
  const names=[1,2,4,6].map(i=>stages[i]+'-'+width+'.png')
  assert.deepEqual(row.截图,names)
  return names
}

/** 逐档复核本次恢复报告及其目录中的原图，返回原始观察点供内存反例复用。 */
function recoveryViews(folder,run) {
  const rows=run.实测.队列恢复
  assert.equal(rows.length,widths.length)
  const names=widths.flatMap((width,i)=>checkRecovery(rows[i],width))
  assert.deepEqual(run.实测.截图,names)
  checkPictures(folder,queueFile,names,run.截图摘要)
  return rows
}

test('实装队列三库六次启动，十二张原图分别覆盖暂停、重开、迟到回报与主动调度',()=>{
  checkRun(pending,trial.report,'恢复','实装')
  assert.ok(Date.parse(pending.时间)>Date.parse(state.安装.结束))
  const rows=recoveryViews(queueDir,pending)
  // 反例仅修改内存。迟到回报时抢跑，或重开时提前归还占用，都必须单独触发拒绝。
  const changed=structuredClone(rows[0])
  changed.阶段[4].回合[2].启动次数=1
  assert.throws(()=>checkRecovery(changed,1440),/清单提前启动/)
  changed.阶段[4].回合[2].启动次数=0
  changed.阶段[2].占用=0
  assert.throws(()=>checkRecovery(changed,1440),/恢复后占用/)
})

test('单窗与旧副窗回报不能互相替代，窗口计数及计时字段均不得混用',()=>{
  const first=actual.实测.双回报[0]
  assert.throws(()=>checkPair(first,1440,true),/窗口记录/)
  assert.throws(()=>checkPair({...first,窗口数:1},1440),/窗口记录/)
  // 只在内存构造矛盾样本。即使改了窗口数，也不得借用旧包的按钮耗时，或同时填入两种耗时。
  const {显式组织副窗数,...rest}=first
  const mixed={...rest,窗口数:1}
  assert.throws(()=>checkPair(mixed,1440,true),/回报计时/)
  mixed.模拟回报=first.模拟回报.map(item=>({...item,模拟回执至主窗可见毫秒:0}))
  assert.throws(()=>checkPair(mixed,1440,true),/回报计时/)
})

// 固定单窗原件的六份报告。静态回执再绑定安装包与清单，四份实测分别绑定各自的原图。
const singleDir=join(root,'p4-win-single')
const singleHashes={
  静态:'7ec0c5640835a85e6e88afcfcfd49e5e01baa28a1a9f113a5a5deb1783ddd679',
  安装:'d6b9e0f2e565fda674efb17ce0d0f0399528e398c44015cb48ca9fa7903a1473',
  工作:'9c7da0d5d2f7f337c328c0380dcc7c763d701c602e275f4721b44561322dc02e',
  输入:'f8655bb1886539b4896ad5d2c130341d3e4c4e64748328dcdfc7c0f2a3251a01',
  同窗:'5cc72d37ff0b74ce6993cff57d8159bf2fa1cf111db2fdd56dfe24ad6445bb2e',
  恢复:'d7f6ab0ac4ce8d34015e69ad0fc28e5d337eb655136ea7c14dbc44e2fdf28144'
}

/** 只接受仓内本次核定的六份记录。场景由测试自身选择，任何待核对的摘要均不得作为可省略的参数传入。 */
function singleRecord(folder,name,kind) {
  const hash=singleHashes[kind]
  assert.match(hash,/^[a-f0-9]{64}$/,'单窗'+kind+'归档尚未核定原件摘要')
  return readRecord(folder,name,hash)
}

/** 核对新包静态回执及其绑定的完整清单。新版页面重新构建，不能沿用旧实窗包与普通包页面相同的结论。 */
function singleProduct() {
  const folder=join(root,'p4-win-msi-single-checked')
  const fixed=singleRecord(folder,'静态核验.json','静态')
  const {report,files}=product(folder,true,fixed)
  const ui=file=>file.path.startsWith('resources/app/ui/')
  // 安装位置和版本号沿用旧版。用实际页面、安装包与清单三者区分版本，避免只换回执或重新封装旧程序。
  for(const earlier of [preview,trial]){
    assert.notEqual(report.校验.msiSha256,earlier.report.校验.msiSha256)
    assert.notEqual(report.清单摘要,earlier.report.清单摘要)
    assert.ok(!isDeepStrictEqual(files.filter(ui),earlier.files.filter(ui)),'单窗页面沿用旧档')
  }
  return report
}

/** 用本轮安装记录限定实测的最早时间。每个场景均要核对程序身份、清单、窗口、配置及启动次数。 */
function singleRuns(report,installed) {
  const work=singleRecord(singleDir,workFile,'工作')
  const input=singleRecord(singleDir+'-input',inputFile,'输入')
  const nav=singleRecord(singleDir+'-navigation',navFile,'同窗')
  const queue=singleRecord(singleDir+'-queue',queueFile,'恢复')
  // 仅窗口内容相近并不足以区分试跑与实装；旧的原位安装记录也不能用来补足新包安装前的观察。
  for(const [run,kind] of [[work,'工作'],[input,'输入'],[nav,'同窗'],[queue,'恢复']]){
    checkRun(run,report,kind,'单窗')
    assert.ok(Date.parse(installed.安装.结束)<Date.parse(run.时间),'单窗安装前的观察不能计入实测')
  }
  return {work,input,nav,queue}
}

/** 核实 record 只移除了前一轮安装的旧包。新旧 MSI 大小相同，必须分别依据两次的实装和静态摘要识别。 */
function checkReplacement(record,report) {
  const {换装:removed,安装:next}=record
  assert.ok(removed.仅本轮旧产品===true&&removed.旧包摘要===state.安装包摘要&&
    removed.旧包摘要===trial.report.校验.msiSha256&&removed.旧包摘要!==report.校验.msiSha256,'换装旧包来源不符')
  // 卸载返回成功不等于旧组件已移除。同名产品先确认原位置无占用，随后才允许解释新包的安装结果。
  assert.deepEqual([removed.卸载退出码,removed.旧版原状态,removed.旧版现状态,removed.长短目录均无占用,
    removed.旧组件标记已移除,removed.原包保留,removed.产品号不同],[0,5,-1,true,true,true,true],'旧版卸载结果不符')
  const times=[state.安装.结束,report.时间,removed.开始,removed.结束,next.开始,next.结束].map(Date.parse)
  assert.ok(times.every((time,i)=>!i||times[i-1]<time),'换装时序不符')
  // 输入摘要描述当次构建、试跑及安装期间的源码。离线只验证脱敏回执，不拿后来变化的工作区推断当时的状态。
  assert.deepEqual(record.构建输入,{文件数:192,摘要:'0da1892f6ac61e93199e3ac0de4f444a7e694000198f5064133925577721f68c',
    构建及试跑前后一致:true,安装前复核一致:true,安装后复核一致:true},'单窗构建输入变化')
}

/** 只检查单窗安装记录的菜单配置和控制器实测。正常重开与异常退出是独立用例，均不计入四批场景启动数。 */
function checkSingleEntry(record) {
  const {查验:post,菜单:menu}=record
  assert.deepEqual([post.组件数量,post.本地功能,post.用户产品登记,post.用户功能登记],[post.正确标记,3,true,true])
  assert.deepEqual([menu.菜单,menu.参数复核],['当前用户程序',true])
  // 只有上一次原件正常退出才允许自动重开一次，异常进程的非零状态必须传递给控制器。
  assert.deepEqual(record.控制器,{测试代为确认关闭:true,正常重开读回原稿:true,独立再开为空:true,合计启动:3,
    异常退出测试:{应用退出码:19,控制器拒绝重开:true,控制器退出码:1,启动次数:1}},'控制器重开结果不符')
}

const single=singleProduct()
const replacement=singleRecord(singleDir+'-state','安装核对.json','安装')

/** 按换装时的顺序汇总 index 中的相对路径和文件摘要，返回构建输入的 SHA-256，绝不按索引打开文件。 */
function inputDigest(index) {
  const hash=createHash('sha256')
  for(const path of Object.keys(index).sort()){
    // 解码不完整的十六进制会被静默截断。先核实完整摘要，再用零字节分隔路径与定长内容。
    assert.match(index[path],/^[a-f0-9]{64}$/,'构建输入摘要格式异常')
    hash.update(path).update('\0').update(Buffer.from(index[path],'hex'))
  }
  return hash.digest('hex')
}

test('单窗版的每个构建输入都能追溯到安装时记录的摘要，换名或改内容均被识别',()=>{
  // 只读已定稿的相对路径和摘要。其他会话继续开发，不能让当前工作区的内容替代出包时的证据。
  const index=readRecord(singleDir+'-state','构建输入.json','2b3cf033fb318ccddef071697e6d6a95f1c42cc37efc3336079334a4f81c48de')
  const {摘要,文件数}=replacement.构建输入
  assert.equal(Object.keys(index).length,文件数)
  assert.equal(inputDigest(index),摘要)
  // 保持条目数及其余文件不变，分别验证入口改名和同名改写不会得到相同的构建身份。
  const {'index.html':html,...rest}=index
  assert.notEqual(inputDigest({...rest,'previous.html':html}),摘要)
  assert.notEqual(inputDigest({...rest,'index.html':index['package.json']}),摘要)
  assert.throws(()=>inputDigest({...rest,'index.html':html.slice(0,-1)}),/构建输入摘要格式异常/)
})

test('原位换装先移除已核准的旧程序，再安装同名新程序，构建输入前后一致',()=>{
  checkReplacement(replacement,single)
  // 旧版和新版都是同名产品，仅靠正常退出和登记成功无法发现卸载对象错误或换装次序颠倒。
  const changed=change=>({...replacement,换装:{...replacement.换装,...change}})
  assert.throws(()=>checkReplacement(changed({旧包摘要:replacement.安装包摘要}),single),/旧包来源/)
  assert.throws(()=>checkReplacement(changed({旧版现状态:5}),single),/卸载结果/)
  assert.throws(()=>checkReplacement(changed({结束:replacement.安装.结束}),single),/换装时序/)
  // 安装后输入漂移也要拒绝，不能以先前构建和试跑一致为由放行。
  const drift={...replacement.构建输入,安装后复核一致:false}
  assert.throws(()=>checkReplacement({...replacement,构建输入:drift},single),/构建输入/)
})

test('单窗登记、两次菜单启动、正常重开及异常退出均有单独记录',()=>{
  checkInstallation(replacement,single)
  checkSingleEntry(replacement)
  // 即使正常重开读回成功，也不能掩盖异常退出后仍重启应用的情况。
  const changed=structuredClone(replacement)
  changed.控制器.异常退出测试.启动次数=2
  assert.throws(()=>checkSingleEntry(changed),/控制器重开/)
})

test('单窗新包实装、四批十一库二十一次启动及二十八张原图均与本轮静态回执相符',()=>{
  // 同名程序重装后仍要分开核对各批次的整套证据，不能只检查其中一个窗口的回报。
  const runs=singleRuns(single,replacement)
  installedViews(singleDir,runs,true)
  recoveryViews(singleDir+'-queue',runs.queue)
})

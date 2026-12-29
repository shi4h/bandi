import {spawnSync} from 'node:child_process'
import {lstatSync,realpathSync} from 'node:fs'
import {dirname,join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {verifyInstalledFiles} from './win-installed-files.mjs'
import {acceptanceArchive} from './win-msi.mjs'
import {msiFolder,msiSwitch} from './win-msi-files.mjs'
import {acceptanceApp,acceptanceRoles,productVersion} from './win-portable.mjs'

const here=dirname(fileURLToPath(import.meta.url))


/** 将安装器登记与静态原件交叉核对。只认当前用户、本地功能及这一包的组件数，拒绝多余字段。 */
export function validateAcceptanceRegistration(registration,{report,manifest},trial='accept') {
  if(!acceptanceRoles.includes(trial))throw Error('未知验收用途')
  const folder=msiFolder(trial),product=acceptanceApp(trial).productName
  const proof=report.校验
  const {msiSha256,version}=proof,components=manifest.files.length
  const expected={product,version,msiSha256,productState:5,featureState:3,perUser:true,components}
  // 同版号的试用包不能凭件数一致借用登记。版本、目录、完整摘要和实际组件标记须同时对应。
  if(version!==productVersion(trial)||version!==manifest.version||proof.root!=='LocalAppDataFolder/'+folder||
     typeof msiSha256!=='string'||!/^[a-f0-9]{64}$/.test(msiSha256)||components<1||components>1024||
     proof.files!==components||proof.verified!==components||!isDeepStrictEqual(registration,expected))
    throw Error('当前用户验收登记与原包不符')
  return true
}

/** 用系统自带的 64 位 PowerShell 只读原包产品登记。用途固定，不继承开发工具或任何引擎配置。 */
function readRegistration(trial) {
  const env=Object.fromEntries(['SystemRoot','WINDIR','ProgramFiles','LOCALAPPDATA','TEMP','TMP'].map(key=>[key,process.env[key]]))
  // 实装驱动的用户目录另行隔离。系统目录核对仅在本次只读查询中恢复当前用户位置，防止误判登记丢失。
  env.USERPROFILE=process.env.BANDI_REGISTRATION_HOME??process.env.USERPROFILE
  env.PATH=join(env.SystemRoot,'System32')
  const executable=join(env.PATH,'WindowsPowerShell','v1.0','powershell.exe')
  const script=join(here,'win-installed-state.ps1')
  // 校验入口也不能使用重定向或搜索替身。只向脚本传用途，不接受外部路径、产品编号和组件数。
  for(const file of [executable,script])if(!lstatSync(file).isFile()||relative(file,realpathSync.native(file)))
    throw Error('验收查验入口异常')
  const result=spawnSync(executable,['-NoProfile','-NonInteractive','-File',script,msiSwitch(trial)],
    {cwd:here,env,windowsHide:true,encoding:'utf8',maxBuffer:4096,timeout:30000})
  if(result.error||result.status!==0||result.stderr)throw Error('当前用户验收登记不符')
  return JSON.parse(result.stdout)
}

/** 只取固定主程序的本机物理标识。换件后即便内容未变，也不能沿用先前的启动核验。 */
function executableIdentity(file) {
  const stat=lstatSync(file,{bigint:true})
  if(!stat.isFile()||stat.nlink!==1n||relative(file,realpathSync.native(file)))throw Error('验收主程序原件异常')
  return [stat.dev,stat.ino,stat.birthtimeNs]
}

/** 按固定用途 trial 核实并排产品。只允许 installed 进入回执，绝对位置与物理身份仅用于宿主比对，不授予运行许可。 */
function inspectProduct(trial) {
  try {
    if(process.platform!=='win32'||process.arch!=='x64')throw Error('验收环境不符')
    const folder=msiFolder(trial),evidence=acceptanceArchive(trial)
    const registration=readRegistration(trial)
    validateAcceptanceRegistration(registration,evidence,trial)
    // 系统目录已由查验脚本与当前用户真实位置比对。先检查根及其重定向，再取主程序身份。
    const {report,manifest}=evidence
    const root=join(process.env.LOCALAPPDATA,folder),executablePath=join(root,'Bandi.exe')
    if(!lstatSync(root).isDirectory()||relative(root,realpathSync.native(root)))throw Error('安装位置不符')
    const identity=executableIdentity(executablePath)
    // 每次调用都重读完整安装树，磁盘文件数和字节数独立于静态回执及组件登记。
    const {files,bytes}=verifyInstalledFiles(root,manifest,trial)
    if(files!==registration.components||bytes!==report.校验.bytes||!isDeepStrictEqual(identity,executableIdentity(executablePath)))
      throw Error('验收安装文件发生变化')
    const installed={产品:registration.product,版本:registration.version,当前用户:true,产品状态:registration.productState,
      本地功能状态:registration.featureState,组件标记:registration.components,文件数:files,总字节:bytes,安装位置:report.校验.root}
    return {root,executablePath,identity,installed,report,manifest}
  } catch {
    // 缺件、登记异常与路径变化都不能回退到试用版。系统错误可能带身份或路径，不直接回传。
    throw Error('并排验收版核验失败，请核对当前用户登记、交付原件和安装文件')
  }
}

/** 原 W19 无参核验接口不得借参数查别的产品，成功返回本机原件与受限登记。 */
export function inspectAcceptance() {
  if(arguments.length)throw Error('验收核验不接受外部参数')
  return inspectProduct('accept')
}

/** 首包复验保留原目标，只读查验，不向下一批启动器签发运行许可。 */
export function inspectFirstCandidate() {
  if(arguments.length)throw Error('首包核验不接受外部参数')
  return inspectProduct('w20')
}

/** 旧接口仅查第二候选，缺包、缺登记及摘要变化均中断，不随新候选切换核验目标。 */
export function inspectCandidate() {
  if(arguments.length)throw Error('候选核验不接受外部参数')
  return inspectProduct('w20-r2')
}

/** 仅查第三候选，成功返回原件和受限登记。缺件时中断，禁止以参数切换候选或借旧包启动。 */
export function inspectThirdCandidate() {
  if(arguments.length)throw Error('第三候选核验不接受外部参数')
  return inspectProduct('w20-r3')
}

/** 独立只读查验第四候选。产品由固定入口选择，失败时不回退到已安装的旧候选或历史工作区。 */
export function inspectFourthCandidate() {
  if(arguments.length)throw Error('第四候选核验不接受外部参数')
  return inspectProduct('w20-r4')
}

/** 只读第五候选的独立原件和登记。拒绝传参或切换目录，查验失败不转用第四包。 */
export function inspectFifthCandidate() {
  if(arguments.length)throw Error('第五候选核验不接受外部参数')
  return inspectProduct('w20-r5')
}

/** 第六候选独立核对固定交付和当前用户登记。拒绝外部传入原件，任何缺件不得转到第五包。 */
export function inspectSixthCandidate() {
  if(arguments.length)throw Error('第六候选核验不接受外部参数')
  return inspectProduct('w20-r6')
}

/** 第七候选独立核对固定交付和当前用户登记。拒绝外部传入原件，任何缺件不得转到第六包。 */
export function inspectSeventhCandidate() {
  if(arguments.length)throw Error('第七候选核验不接受外部参数')
  return inspectProduct('w20-r7')
}

/** 第八候选独立核对固定交付和当前用户登记。拒绝外部传入原件，任何缺件不得转到第七包。 */
export function inspectEighthCandidate() {
  if(arguments.length)throw Error('第八候选核验不接受外部参数')
  return inspectProduct('w20-r8')
}

/** 只读取当前用户本机工作台的原包、登记和安装树。版本号与旧版相同，不能用历史候选顶替。 */
export function inspectNativeWorkbench() {
  if(arguments.length)throw Error('本机工作台核验不接受外部参数')
  return inspectProduct('native')
}

/** 第三阶段只接受当前用户并排安装的本件产品。旧登记、清单或历史启动参数均不能代替。 */
export function inspectWorkspace(){
  if(arguments.length)throw Error('工作台核验不接受外部参数')
  return inspectProduct('workspace')
}

// 只读命令的目标固定绑定到各自入口，新增代次不能通过数组次序改变已有核验对象。
const inspections=new Map([
  ['--w20',inspectFirstCandidate],['--w20-r2',inspectCandidate],['--w20-r3',inspectThirdCandidate],
  ['--w20-r4',inspectFourthCandidate],['--w20-r5',inspectFifthCandidate],['--w20-r6',inspectSixthCandidate],
  ['--w20-r7',inspectSeventhCandidate],['--w20-r8',inspectEighthCandidate],['--native',inspectNativeWorkbench],
  ['--workspace',inspectWorkspace]
])

/** 只解析命令行用途 flags，返回固定核验函数。无参保留 W19，任何不明或混合用途都在查登记前拒绝。 */
export function inspectionFor(flags) {
  if(Array.isArray(flags)){
    if(!flags.length)return inspectAcceptance
    const inspect=flags.length===1&&inspections.get(flags[0])
    if(inspect)return inspect
  }
  throw Error('验收核验不接受外部参数')
}

// 独立执行仅输出脱敏查验结果，安装、卸载、修复与启动均不在本入口内。
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const inspect=inspectionFor(process.argv.slice(2))
    console.log(JSON.stringify(inspect().installed))
  } catch(error) {
    console.error(error.message)
    process.exitCode=1
  }
}

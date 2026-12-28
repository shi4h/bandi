import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {lstatSync,realpathSync} from 'node:fs'
import {dirname,join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {checkEvidence} from './win-msi.mjs'
import {receiptBytes,verifySummary} from './win-msi-files.mjs'
import {verifyInstalledFiles} from './win-installed-files.mjs'
import {createSessions} from './win-trial-sessions.mjs'

const here=dirname(fileURLToPath(import.meta.url))
const source=join(dirname(here),'docs','evidence','p4-win-msi-single-checked')
const msiSha256='c0580c103a9f1dbdc8ce8879f1d95c710ac72c763a7538b005476190309acc4f'
const expectedList='c66b785e8195ba143e81284cfee582843357fe0905787b2a7bcdcca7651ca5d9'
const installedSessions=new WeakSet()

/** 仅按本次实装样本对象的身份识别已核准原件。复制全部字段、版本号或传入同名开关都不继承资格。 */
export function isInstalledSession(pack) {
  return installedSessions.has(pack)
}

/** 把一次工作 work 绑定到本轮新样本工厂 fresh。成功、抛错或失联均销毁登记，禁止滞留的工厂继续签发。 */
async function runInstalled(work,fresh) {
  const batch=new Set()
  let active=true
  /** 每个样本只能用自己的原始对象请求签发，防止对象展开复制签发方法后修改程序或库位置。 */
  function create() {
    if(!active)throw Error('本轮实装已结束')
    const session=fresh()
    const pack=Object.freeze({...session,
      /** 先核对调用者仍是本轮同一个样本，再由原有控制器核对安装原件与原库。 */
      authorize(){
        if(this!==pack||!isInstalledSession(pack))throw Error('实装样本身份不符')
        return session.authorize()
      }})
    batch.add(pack)
    installedSessions.add(pack)
    return pack
  }
  try {return await work(create)}
  finally {
    active=false
    for(const pack of batch)installedSessions.delete(pack)
    batch.clear()
  }
}

/** 仅从已验固定版本读取实窗清单。重建的同名包具有不同产品号，不能借本次安装记录领取启动许可。 */
export function installedEvidence() {
  const report=checkEvidence(source)
  const bytes=receiptBytes(join(source,'manifest.json'))
  if(report.校验.msiSha256!==msiSha256||report.清单摘要!==expectedList||
     createHash('sha256').update(bytes).digest('hex')!==expectedList)throw Error('实装核验原件不符')
  // 清单原始字节与解析只用同一份读取结果。产品根、架构、计数和动作表沿用验包约束。
  const manifest=JSON.parse(bytes.toString('utf8'))
  verifySummary({ok:report.校验,files:manifest.files,digest:{msiBytes:159805440,msiSha256},trial:true})
  return {report,manifest}
}

/** 将只读登记结果与同版静态记录相互核对。系统已登记并不代表功能已在本机落地，两个状态缺一不可。 */
export function validateRegistration(registration,report) {
  const expected={product:'Bandi W19 Trial',version:'0.1.0',msiSha256,productState:5,featureState:3,perUser:true,components:104}
  if(report?.校验?.msiSha256!==msiSha256||report.校验.verified!==expected.components||
     report.校验.version!==expected.version||!isDeepStrictEqual(registration,expected))
    throw Error('当前用户实窗登记与原包不符')
  return true
}

/** 在仓内只读脚本核实当前用户的系统目录、产品和标记。只传查验必需的环境，不把实际路径或安装编号写入证据。 */
function registrationOf(report) {
  const script=join(here,'win-installed-state.ps1')
  if(!lstatSync(script).isFile()||relative(script,realpathSync.native(script)))throw Error('安装查验脚本位置变化')
  const env=Object.fromEntries(['SystemRoot','WINDIR','ProgramFiles','LOCALAPPDATA','TEMP','TMP'].map(key=>[key,process.env[key]]))
  env.PATH=join(env.SystemRoot,'System32')
  // 开始菜单不继承开发工具附加的 PowerShell 7 搜索路径。只用系统随附的 64 位程序，不改执行策略。
  const executable=join(env.PATH,'WindowsPowerShell','v1.0','powershell.exe')
  if(!lstatSync(executable).isFile()||relative(executable,realpathSync.native(executable)))throw Error('系统查验程序位置异常')
  // 只读核实已经安装的产品。缺失时必须拒绝，不能隐式开安装会话、尝试修复、改用开发程序或目录包。
  const result=spawnSync(executable,['-NoProfile','-NonInteractive','-File',script],
    {cwd:here,env,windowsHide:true,encoding:'utf8',maxBuffer:4096,timeout:30000})
  if(result.error||result.status!==0||result.stderr)throw Error('请核对本机实窗版安装状态和原包位置')
  let state
  try {state=JSON.parse(result.stdout)} catch {throw Error('安装登记返回异常')}
  validateRegistration(state,report)
  return state
}

/** 从登记已确认的系统目录构造唯一根，逐件核验后返回脱敏状态。前后两次检查都不借用临时程序副本。 */
function inspect({report,manifest}) {
  const registration=registrationOf(report)
  const root=join(process.env.LOCALAPPDATA,'BandiW19Trial')
  const {files,bytes}=verifyInstalledFiles(root,manifest)
  if(files!==registration.components||bytes!==report.校验.bytes)throw Error('安装文件数量或字节不符')
  // 原程序名称相同并不保证同一件。只在本机内存保存物理标识，防止途中被另一份同字节程序替换。
  const executablePath=join(root,'Bandi.exe'),stat=lstatSync(executablePath,{bigint:true})
  const identity=[stat.dev,stat.ino,stat.birthtimeNs]
  const installed={产品:registration.product,版本:registration.version,当前用户:true,产品状态:registration.productState,
    本地功能状态:registration.featureState,组件标记:registration.components,文件数:files,总字节:bytes,安装位置:report.校验.root}
  return {root,executablePath,identity,installed}
}

/** work 接收只会创建新样本的工厂，返回场景实测。安装原件只查验，不创建、替换、释放或卸载。 */
export async function withInstalledTrial(work) {
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('实装试用仅限本机系统')
  const evidence=installedEvidence(),before=inspect(evidence)
  /** 整轮结束和再次签发前都要核实登记、逐件摘要与程序身份。中途被更换时拒绝继续运行或出具通过回执。 */
  function recheck() {
    if(!isDeepStrictEqual(inspect(evidence),before))throw Error('试用期间安装程序或登记有变化')
  }
  const {counts,fresh}=createSessions({appDir:join(before.root,'resources','app'),
    executablePath:before.executablePath,versions:evidence.report.构建},recheck)
  // 与未安装版共用单号、原库身份和主进程检查，但没有任何针对已安装目录的清理入口。
  const runs=await runInstalled(work,fresh)
  recheck()
  const installed={...before.installed,运行前后逐件一致:true}
  return {runs,counts,files:installed.文件数,report:evidence.report,installed}
}

// 单独核对登记和原件无需启动窗口。禁止从命令行指定任意程序、任意用户目录或数据库。
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    if(process.argv.length!==2)throw Error('核验不接受外部参数')
    console.log(JSON.stringify(inspect(installedEvidence()).installed))
  } catch {
    console.error('核验失败，请检查本机实窗版、原包和当前用户登记。')
    process.exitCode=1
  }
}

import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {constants,copyFileSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,isAbsolute,join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {acceptanceRoles,acceptanceSpec,installerTree,productVersion} from './win-portable.mjs'
import {checkDelivery,complete,fileDigest,manifestBytes,manifestOf,msiFolder,msiSwitch,receiptBytes,verifyAcceptanceApp,verifySummary} from './win-msi-files.mjs'
import {safeJson} from './win-report.mjs'
import {acceptanceInputs} from './win-accept-inputs.mjs'

const source=dirname(fileURLToPath(import.meta.url)),repo=dirname(source)
const list='manifest.json',record='静态核验.json'
const published=join(repo,'release')
/** 安装目的决定固定的程序名与档案，不能从输入清单、回执或命令行任意指定目录。 */
export function productOf(trial) {
  msiFolder(trial)
  // 验收和现有试用版并排保留，交付、证据与安装登记均不能复用旧版身份。
  if(acceptanceRoles.includes(trial)){
    const {product,prefix,archive}=acceptanceSpec(trial)
    return {product,prefix,archived:join(repo,'docs','evidence',archive)}
  }
  const product=trial?'Bandi-W19-trial.msi':'Bandi-W19-preview.msi'
  // 实窗版按用户决定切换为单窗构建。以往清单只供离线追踪，重建及实装不得覆盖或借用旧包记录。
  const archived=join(repo,'docs','evidence',trial?'p4-win-msi-single-checked':'p4-win-msi-checked')
  const prefix=trial?'Bandi-W19-Trial-':'Bandi-W19-'
  return {product,archived,prefix}
}

/** 为组包和静态复验定位程序目录内的 PowerShell 7。只返回已核准的绝对路径，不接受本地脚本替换。 */
function shell() {
  const allowed=realpathSync.native(process.env.ProgramFiles)
  for(const dir of process.env.PATH.split(';')) {
    if(!isAbsolute(dir))continue
    const exe=join(dir,'pwsh.exe'),next=relative(allowed,exe)
    if(isAbsolute(next)||next.startsWith('..'))continue
    // 仅选当前搜索路径上的本机安装项，拒绝重定向，不下载缺失依赖。
    if(lstatSync(exe,{throwIfNoEntry:false})?.isFile()&&!relative(exe,realpathSync.native(exe)))return exe
  }
  throw Error('缺少程序目录中的本机 PowerShell 7')
}

/** 只运行固定建库脚本或只读验包脚本，无安装会话。传入单一临时根，异常只显示允许的阶段说明。 */
export function invoke(root,verify,trial=false) {
  msiFolder(trial)
  if(typeof verify!=='boolean'||!/^bandi-msi-[a-z0-9]{6}$/i.test(basename(root))||
    relative(realpathSync.native(tmpdir()),dirname(root))||relative(root,realpathSync.native(root)))throw Error('非本轮打包位置')
  const script=join(source,verify?'win-msi-verify.ps1':'win-msi-build.ps1')
  if(!lstatSync(script).isFile()||relative(script,realpathSync.native(script)))throw Error('验包入口变化')
  const executable=shell()
  // 环境清空后 PowerShell 曾把 makecab.exe 当文档，导致压缩失败。只恢复 EXE 识别，不继承脚本搜索项。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,ProgramFiles:process.env.ProgramFiles,PATHEXT:'.EXE',
    TMP:tmpdir(),TEMP:tmpdir(),PATH:join(process.env.SystemRoot,'System32'),POWERSHELL_TELEMETRY_OPTOUT:'1'}
  // 脚本不加载个人配置。不允许将外部配置、下载器、私有模块或桌面服务认证信息传给打包进程。
  const args=['-NoProfile','-NonInteractive','-File',script,'-Stage',root]
  if(trial)args.push(msiSwitch(trial))
  const run=spawnSync(executable,args,
    {cwd:root,windowsHide:true,timeout:240000,maxBuffer:16384,env,encoding:'utf8'})
  if(run.error||run.status!==0) {
    // PowerShell 彩色标记会隔断文件名与行号，先剔除终端格式，再只接收下列固定形状。
    const diagnostic=run.stderr?.replace(/\x1b\[[0-9;]*m/g,'').trim()
    const phase=diagnostic?.match(/^Windows 测试包静态核验失败（[\u4e00-\u9fffa-zA-Z0-9 ]{1,36}）$/u)
    // 仅保留脚本行号或系统错误枚举。原始 COM 错误可能带本机路径，不能原样写入构建日志。
    const line=diagnostic?.match(/win-msi-(?:build|verify)\.ps1:(\d{1,4})/i)?.[1]
    const why=run.error?.code||line||run.status
    throw Error((phase?.[0]??(verify?'静态核验未完成':'生成测试安装包失败'))+'（'+why+'）')
  }
  // 成功的检查端只能返回一条精简的结果，任意额外输出不进入最终交付。
  if(!verify)return
  try {return JSON.parse(run.stdout)} catch {throw Error('静态核验结果格式不符')}
}

/** 对比建包前的清单、只读程序实际打开的 CAB 和最终 MSI 本体。产物不匹配时停止交付。 */
function inspect(root,manifest,trial) {
  const {product}=productOf(trial)
  const ok=invoke(root,true,trial)
  const {size:msiBytes,sha256:msiSha256}=fileDigest(join(root,product))
  // 验证脚本不能靠更改输入清单使错误产物自洽，原件和响应须分别向控制器证明。
  if(!isDeepStrictEqual(JSON.parse(readFileSync(join(root,list),'utf8')),manifest))throw Error('清单在验包期间发生变化')
  return verifySummary({ok,files:manifest.files,digest:{msiBytes,msiSha256},trial})
}

/** 只在新建时提供临时根及清理方法，反例和复查端不能传入旧目录要求清理。 */
export function emptyStage(trial=false) {
  const {product}=productOf(trial)
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-msi-'))
  return {root,finish:finalizer(root,product)}
}

/** 给系统临时根的本轮子目录绑定文件身份。只回收自己生成的固定名字，不递归扫描或清理任何资料区。 */
function finalizer(root,product) {
  const parent=realpathSync.native(tmpdir()),created=lstatSync(root,{bigint:true})
  if(!/^bandi-msi-[a-z0-9]{6}$/i.test(basename(root))||relative(parent,dirname(root))||
     !created.isDirectory()||relative(root,realpathSync.native(root)))throw Error('无效的测试安装包构建区')
  /** 每个临时文件和工作目录先核实实际位置，遇到未知文件或链接立即保留现场。 */
  function clear(dir,names) {
    if(!lstatSync(dir).isDirectory()||relative(dir,realpathSync.native(dir)))throw Error('临时目录变化')
    const targets=readdirSync(dir)
    for(const name of targets) {
      const path=join(dir,name),info=lstatSync(path)
      if(!names.includes(name)||!info.isFile()||info.nlink!==1||relative(path,realpathSync.native(path)))throw Error('构建区有未识别的内容')
    }
    // 这里只会逐个移除本次构建里的普通文件。空目录移除失败保留现场，不扩大范围。
    for(const name of targets)unlinkSync(join(dir,name))
    rmdirSync(dir)
  }
  return ()=>{
    const current=lstatSync(root,{bigint:true})
    if(created.ino!==current.ino||created.dev!==current.dev||relative(root,realpathSync.native(root)))throw Error('测试构建区变化')
    const work=join(root,'msi-work'),profile=join(root,'profile')
    if(lstatSync(work,{throwIfNoEntry:false}))clear(work,['Bandi.cab','package.msi','payload.ddf','payload.inf','payload.rpt'])
    if(lstatSync(profile,{throwIfNoEntry:false}))clear(profile,[])
    clear(root,[list,product])
  }
}

/** 核对指定目录的回执和清单，返回已核实的记录。仅复验首次读取归档时允许省略内存原件。 */
export function checkEvidence(folder,expected,trial=false) {
  const bytes=receiptBytes(join(folder,record))
  let report=expected
  // 首次读取归档只解析经过物理位置核对的字节。解析错误不能把原始内容带到日志中。
  if(report===undefined) {
    try {report=JSON.parse(bytes.toString('utf8'))} catch {throw Error('静态核验回执格式不符')}
  }
  // 过去复验忽略交付回执，丢失或修改范围仍会通过。限定历史输出格式并逐字节比对，不能只比包摘要。
  if(!bytes.equals(Buffer.from(safeJson(report),'utf8')))throw Error('静态核验回执与原件不符')
  const hashes=[report?.校验?.msiSha256,report?.清单摘要]
  if(report?.校验?.version!==productVersion(trial)||report?.构建?.version!==report.校验.version||
    !hashes.every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash)))throw Error('静态核验回执缺少有效版本或摘要')
  // 两份清单分别向同一回执证明内容，防止归档时从已被替换的交付位置抄入另一份清单。
  if(fileDigest(join(folder,list)).sha256!==report.清单摘要)throw Error('清单与静态核验回执不符')
  return report
}

/** 只写出通过独立验证的离线测试包。复制后按原证明和本次冻结的清单核对，未核实前不落档。 */
function deliver(pack,manifest,proof,{archive,trial,inputs}) {
  const {product,archived,prefix}=productOf(trial)
  if(!lstatSync(published,{throwIfNoEntry:false}))mkdirSync(published)
  if(!lstatSync(published).isDirectory()||relative(published,realpathSync.native(published)))throw Error('交付路径变化')
  const name=prefix+proof.version+'-'+proof.msiSha256.slice(0,12)
  const out=join(published,name)
  mkdirSync(out)
  // 防止原件在验包后至交付前被替换。即使源与副本一致，也必须与本次验包值相符。
  for(const file of [product,list])copyFileSync(join(pack.root,file),join(out,file),constants.COPYFILE_EXCL)
  const checked=checkDelivery({msi:join(out,product),index:join(out,list),manifest,proof})
  const label=acceptanceRoles.includes(trial)?acceptanceSpec(trial).label:
    trial?'Windows x64 独立实窗测试包':'Windows x64 测试安装包'
  const report={时间:new Date().toISOString(),范围:label+'，仅静态核验，未安装、升级、卸载或签名',
    构建:pack.versions,清单摘要:checked,校验:proof}
  const text=safeJson(report)
  writeFileSync(join(out,record),text,{flag:'wx'})
  checkEvidence(out,report,trial)
  if(archive) {
    // 验收只保留脱敏清单和校验结果，安装包不写入仓库追踪范围，禁止覆盖历史报告。
    if(relative(dirname(archived),realpathSync.native(dirname(archived))))throw Error('归档父目录变化')
    mkdirSync(archived)
    // 从内存原件独立写出两份记录，归档不能受交付后发生的文件替换影响。
    writeFileSync(join(archived,list),manifestBytes(manifest),{flag:'wx'})
    writeFileSync(join(archived,record),text,{flag:'wx'})
    // 本轮单独保存可复查的输入摘要，不改变其他产品的静态回执或现有文件布局。
    if(inputs)writeFileSync(join(archived,'构建输入.json'),safeJson(inputs),{flag:'wx'})
    checkEvidence(archived,report,trial)
  }
  console.log('已生成并逐件核对',proof.verified,'个文件，未安装。位置',relative(repo,join(out,product)))
}

/** 静态验包和装机查验共用两份档案与交付原件。只核实固定目录、回执和完整摘要，不提取或启动程序。 */
function archivedDelivery(trial) {
  const {product,archived,prefix}=productOf(trial)
  // 换包期间或只复制了部分仓库时，文件异常只会显示内部位置。明确缺少原始证据，不能转用旧版。
  if(![record,list].every(name=>lstatSync(join(archived,name),{throwIfNoEntry:false})?.isFile()))
    throw Error('缺少对应版本的静态核验记录或清单。请核对仓内证据。')
  const report=checkEvidence(archived,undefined,trial)
  const hash=report.校验.msiSha256
  const out=join(published,prefix+productVersion(trial)+'-'+hash.slice(0,12))
  if(![product,list,record].every(name=>lstatSync(join(out,name),{throwIfNoEntry:false})?.isFile()))
    throw Error('缺少本机归档指定的测试安装包、清单或核验回执。请使用完整的原包目录。')
  // 交付和归档必须各自具有匹配的两份记录，任一处缺失就不再复制大包。
  checkEvidence(out,report,trial)
  const actual=fileDigest(join(out,product))
  if(actual.sha256!==hash||actual.size!==report.校验.msiBytes)throw Error('交付内容与归档不同')
  return {report,out,product,hash}
}

/** 只读已静态核实的验收原件。装机侧无需重建或解包，本轮运行资格仍由上层核对固定摘要后决定。 */
export function acceptanceArchive(trial='accept') {
  // W20 和 W19 的产品版本均为 0.1.0，不能只按版本查包，必须匹配独立用途的原包与清单。
  if(!acceptanceRoles.includes(trial))throw Error('验收用途不明')
  const {report,out}=archivedDelivery(trial)
  const bytes=receiptBytes(join(out,list))
  if(createHash('sha256').update(bytes).digest('hex')!==report.清单摘要)throw Error('验收清单已变化')
  // 同一份字节完成摘要和结构核对，防止一边读清单一边调换原件。
  const manifest=JSON.parse(bytes.toString('utf8'))
  if(!isDeepStrictEqual(manifest,complete(manifest.files,trial))||!bytes.equals(manifestBytes(manifest)))
    throw Error('并排验收包原件不符')
  const {msiBytes,msiSha256}=report.校验
  verifySummary({ok:report.校验,files:manifest.files,digest:{msiBytes,msiSha256},trial})
  return {report,manifest}
}

/** 仅复验本仓库已归档的确切包，无需重建。先核对摘要，再交给静态程序读取表和压缩柜。 */
export function recheck(trial=false) {
  const {report,out,product,hash}=archivedDelivery(trial)
  const {root,finish}=emptyStage(trial)
  try {
    for(const [file,digest] of [[list,report.清单摘要],[product,hash]]) {
      copyFileSync(join(out,file),join(root,file),constants.COPYFILE_EXCL)
      if(fileDigest(join(root,file)).sha256!==digest)throw Error('重新核对时内容变化')
    }
    // 固定版本只能对比同一清单和同一件交付，历史核验本身并不授予运行权限。
    const manifest=JSON.parse(readFileSync(join(root,list),'utf8'))
    // 不仅比较文件数量，还须独立验证当前用途的完整载荷和安装目录，不能让普通预览与实窗版借用回执。
    if(!isDeepStrictEqual(manifest,complete(manifest.files,trial))||
      !isDeepStrictEqual(inspect(root,manifest,trial),report.校验))throw Error('归档与当前核验不一致')
    // 已装机复验也会走这条路径。静态动作不查询安装状态，不能误报本机尚未安装。
    console.log('已再次核实安装包、回执、表结构与所有压缩成员。本次只做静态核验，未更改安装状态。')
    return {report,manifest}
  } finally {finish()}
}

/** 按唯一目标装配测试版本。验收版先等计数插件完成，再核对整套自身标识及清单，旧同步入口保持不变。 */
async function build({archive,trial}) {
  const {product}=productOf(trial)
  const source=acceptanceRoles.includes(trial)?acceptanceSpec(trial).source:undefined
  const inputs=source?acceptanceInputs(source):undefined
  const pack=await installerTree(trial),finish=finalizer(pack.root,product)
  try {
    const manifest=complete(manifestOf(dirname(pack.executablePath),trial),trial)
    if(inputs)verifyAcceptanceApp(dirname(pack.executablePath),manifest,trial)
    if(pack.versions.version!==manifest.version)throw Error('当前版本尚未核准此安装包规则')
    writeFileSync(join(pack.root,list),manifestBytes(manifest),{flag:'wx'})
    // 生成期间仅操作临时目录。不会将测试库、真实用户目录、驱动脚本或安装副作用放入构建。
    invoke(pack.root,false,trial)
    const proof=inspect(pack.root,manifest,trial)
    // 并行开发时旧页面可能在打包中途被新文件替换。安装包发布前再次比对来源，变化时中止归档。
    if(inputs&&!isDeepStrictEqual(inputs,acceptanceInputs(source)))throw Error('同版验收构建期间发生源码变更')
    deliver(pack,manifest,proof,{archive,trial,inputs})
  } finally {
    pack.release()
    finish()
  }
}

/** 只解析互斥的用途和操作，不创建任何文件。验收版允许用 --check 复验，不能因拼写错误意外开始组包。 */
export function msiOptions(flags) {
  const roles=['--trial',...acceptanceRoles.map(name=>'--'+name)]
  if(!Array.isArray(flags))throw Error('不支持的安装包操作')
  const selected=roles.filter(role=>flags.includes(role))
  // 仅空用途和试用保留旧布尔接口，验收用途一律从白名单取值。
  const trial=selected.length===0?false:selected[0]==='--trial'?true:selected[0].slice(2)
  const archive=flags.includes('--report'),check=flags.includes('--check'),verify=flags.includes('--verify')
  // 只接受互斥的生成与原包复验。重复标志或未登记参数不得默认为重新打包。
  if(new Set(flags).size!==flags.length||selected.length>1||
    check&&typeof trial!=='string'||[check,verify,archive].filter(Boolean).length>1||
    flags.some(flag=>![...roles,'--report','--verify','--check'].includes(flag)))
    throw Error('不支持的安装包操作')
  return {trial,archive,verify:verify||check}
}

// 导入离线反例时不触发正式组包，只有仓库根的显式命令可以选择创建或复验。
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.platform!=='win32'||process.arch!=='x64'||process.cwd()!==repo)throw Error('仅支持仓库根目录下的 Windows x64 本机打包')
  const {trial,archive,verify}=msiOptions(process.argv.slice(2))
  if(verify)recheck(trial)
  else await build({archive,trial})
}

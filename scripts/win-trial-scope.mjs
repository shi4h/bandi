import {createHash,randomBytes} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,realpathSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {prepareFileSample} from './file-sample.mjs'
import {localGitTool} from './file-tools.mjs'
import {documentDialogs,newDocuments} from './w20-dialogs.mjs'
import {candidateRoles,deskRole,needsGit,runtimeMatches} from './w20-roles.mjs'
import {isolatedPaths,orgSample} from './org-sample.mjs'

/** 内部校验失败只给出固定类别，不能把操作系统异常中的本机路径或一次性标记交给启动日志。 */
class TrialError extends Error {}

/** 用调用方提供的固定类别收敛文件系统异常，保留已经明确判断的路径、许可或原库错误。 */
function checked(category,work) {
  try {return work()} catch (error) {
    if(error instanceof TrialError) throw error
    throw new TrialError(category)
  }
}

/** 只允许 Windows 本机盘符下未被重定向的临时目录。父驱动造样和子进程消费前均核实真实位置。 */
function temporary() {
  const parent=tmpdir()
  if(!/^[a-z]:\\[^:*?"<>|]+$/i.test(parent)||realpathSync.native(parent)!==parent)
    throw new TrialError('试验临时目录异常')
  return parent
}

/** 路径只由本次固定根推导。传入参数、窗口和许可均无权另行指定目录或库名。 */
function paths(root,accept=false,login=false) {
  const profile=join(root,'profile')
  // 实装同窗始终使用交付库。P2 许可不能用于打开同名目录下的交付记录，反向也不允许。
  const file=login?'bandi-p3-auth.sqlite':accept?'bandi-p3-review.sqlite':'bandi-p2.sqlite'
  return {root,profile,sample:join(root,'商城研发'),database:join(profile,file)}
}

/** 仅按本机物理身份核对，不打开任何数据库。目录重建和同名库替换会改变身份，正常写入不会。 */
function identity(path,file=false) {
  const stat=lstatSync(path,{bigint:true,throwIfNoEntry:false})
  if(file&&!stat) return ''
  if(file?(!stat.isFile()||stat.nlink!==1n||!stat.size):!stat?.isDirectory())
    throw new TrialError(file?'试验库形态异常':'试验目录形态异常')
  // 末级不是链接也可能由祖先重定向。完整真实路径必须与本次根下的固定路径一致。
  if(realpathSync.native(path)!==path) throw new TrialError('试验位置发生重定向')
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/')
}

/** 核实父目录与四个独立资料目录。前端中预置的外接对照仍由文件服务拒绝，不沿链接枚举其内容。 */
function locations({root,profile,sample,desk}) {
  // 本人工作区允许移动已授权的项目子目录。固定资料根与原库，子目录的失效和新选取由组织服务重新核权。
  const children=desk?['虚构资料','文档导出'].map(name=>join(root,name)):
    ['前端','服务','小程序','复核'].map(name=>join(sample,name))
  const dirs=[root,profile,sample,...children]
  return dirs.map(path=>identity(path)).join('|')
}

/** 首次选择时才有本轮虚构选段。绑定文件与父目录，后续回查只能返回原物理件，版本内容由资料服务复核。 */
function restrictExcerpt(scope,original) {
  const folder=join(scope.root,'personal-question'),path=join(folder,'灯会清单.md')
  const filters=[{name:'文本和表格',extensions:['md','txt','xlsx']}]
  const pick={title:'选择本地资料（最多 8 份）',filters,properties:['openFile','multiSelections','dontAddToRecent']}
  const check={title:'选择当时引用的原件，仅核对该版本和位置',filters,properties:['openFile','dontAddToRecent']}
  let first
  /** 只认主进程现用两种选择用途。错误用途、换件和首次选取前回查都按取消处理。 */
  return options=>{
    const choosing=isDeepStrictEqual(options,pick)
    if(!choosing&&(!first||!isDeepStrictEqual(options,check)))return
    // 只按扩展名和路径检查时，同名重建可以绕过限制。目录及原件各自固定，拒绝链接和跨根替换。
    if(locations(scope)!==original)return
    const parent=identity(folder),file=identity(path,true)
    if(!file)return
    first??={parent,file}
    if(parent===first.parent&&file===first.file)return path
  }
}

/** 仅在实窗包消费过许可后调用。固定本轮样本的物理身份，选框只返回该父目录或已核实的选段原件。 */
export function restrictTrialDialogs(dialog,scope) {
  const original=locations(scope)
  const excerpt=/^(?:bench|h10|h100|h1000)$/.test(scope.acceptance)?restrictExcerpt(scope,original):undefined
  // T01 移走某个子目录后，旧选框把整个父目录视为无效，无法主动重选。只在此用途固定父根，子项另由服务逐次核验。
  const parent=scope.acceptance==='roots'?[scope.root,scope.profile,scope.sample].map(path=>identity(path)):undefined
  /** 只认可组织绑定的固定用途，任何其他请求或样本被替换都按用户取消处理，不能回退到系统选框。 */
  async function choose(_owner,options) {
    const {title,properties}=options??{}
    const refuse={canceled:true,filePaths:[]}
    // 同窗选区验收只认当批固定的虚构灯会文件，拒绝链接、目录替换、文件另存和其他选择。
    if(excerpt&&Array.isArray(properties)&&properties.includes('openFile')){
      try {
        const file=excerpt(options)
        if(file)return {canceled:false,filePaths:[file]}
      } catch {return refuse}
      return refuse
    }
    if(title!=='选择虚构项目父目录'||!Array.isArray(properties)||properties.length!==2||
       properties[0]!=='openDirectory'||properties[1]!=='dontAddToRecent')return refuse
    // 手动终端可以改名或换掉目录。不能只比较路径，也不能在原目录缺失时尝试其他候选。
    try {
      const same=parent?isDeepStrictEqual(parent,[scope.root,scope.profile,scope.sample].map(path=>identity(path))):
        locations(scope)===original
      if(same)return {canceled:false,filePaths:[scope.sample]}
    } catch {return refuse}
    return refuse
  }
  // 以前只在外部驱动接管后替换选框，首窗抢先交互时可能打开系统位置。现在先锁四个选框，再载入主程序。
  // 只有专用文档验收和新建手动工作区可选择资料。两种选择器在主窗口出现前锁定，不能从调试脚本调换。
  const documents=scope.acceptance==='paper'||deskRole(scope.acceptance)?documentDialogs(dialog,scope):{}
  const controls={showOpenDialog:choose,showSaveDialog:async()=>({canceled:true}),...documents,
    showOpenDialogSync:()=>undefined,showSaveDialogSync:()=>undefined}
  // 不干预真实的退出或审批确认。属性若不能锁定就让启动失败，避免把驱动是否及时连接当作权限边界。
  for(const [name,value] of Object.entries(controls))
    Object.defineProperty(dialog,name,{value,writable:false,configurable:false})
}

/** 只接受本次服务关闭后的独立库。历史日志、共享内存与回滚文件不能在首启或重开时参与 SQLite 恢复。 */
function closedDatabase(database) {
  for(const suffix of ['-wal','-shm','-journal']) {
    if(lstatSync(database+suffix,{throwIfNoEntry:false})) throw new TrialError('试验库仍有附属文件')
  }
  return identity(database,true)
}

/** 绑定单次随机号、目录和原库的物理身份。磁盘不存随机号、启动参数或可读取的资料。 */
function ticket({root,nonce,origin,original,binding}) {
  // Windows 下 Playwright 经外壳拉起程序，父进程号会改变。身份依据保持为本轮凭据与原件，许可仍只能改名消费一次。
  const inputs=[root,nonce,origin,original]
  // 绑定同版模式、通道和运行位置的摘要，不把配置或程序位置写入标记。旧包许可仍是原四项。
  if(binding)inputs.push(binding)
  return join(root,'.w19-'+createHash('sha256').update(JSON.stringify(inputs)).digest('hex'))
}

/** 只接受无参数调用，核准系统临时目录后才建立夹具，创建失败也不允许外部路径或旧库补位。 */
export function freshTrial() {
  if(arguments.length) throw new TrialError('试验不接受外部目录')
  const {root,env}=checked('试验样本创建失败',()=>{
    const parent=temporary(),base=orgSample()
    if(dirname(base.root)!==parent) throw new TrialError('试验样本不在临时目录')
    // 只沿用既有无 Git 文件夹具，不探测本机工具或创建仓库。
    prepareFileSample({sample:base.sample,root:base.root,git:''})
    return base
  })
  return checked('试验样本核验失败',()=>controller(root,env))
}

/** 仅核对固定模式和本机随机通道。返回真实传给服务的启动项，后续任何一项被替换都会使本次许可失效。 */
function acceptance(env,w20=false) {
  const {BANDI_PROJECT_CHANNEL:channel,BANDI_WORKBENCH_GIT:git,BANDI_CODEX_RUNTIME:runtime}=env
  const mode=/^([a-z][a-z0-9]{1,12}):[a-f0-9]{48}\.[a-f0-9]{48}$/.exec(channel)?.[1]
  if(!mode||typeof runtime!=='string'||!runtime||runtime.length>8192)throw new TrialError('同窗宿主不符')
  // 各组独立核准宿主位置。历史对照没有 Git，目录组没有引擎，W19 旧票不得用于 W20。
  // 扩展白名单时曾改变旧非法角色的失败分类。仍按旧约定拒绝未知宿主，只有当前 W20 构建认新增角色。
  if(!/^(base|bench|p[0124])$/.test(mode)&&!(w20===true&&candidateRoles.includes(mode)))throw new TrialError('同窗宿主不符')
  if(needsGit(mode)!==!!git||!runtimeMatches(mode,runtime))throw new TrialError('同窗用途不符')
  const inputs=[mode,channel,git||'',runtime]
  return {mode,binding:w20===true?['w20',...inputs]:inputs}
}

/** 实装同窗只从新系统临时根创建目录和库，mode 指定固定使用范围。仅双仓交付需要 Git 与问答运行位置。 */
export function freshAcceptance({mode,channel,runtime='{}'},w20=false) {
  const git=needsGit(mode)?localGitTool():''
  const additions={BANDI_PROJECT_CHANNEL:mode+':'+channel,BANDI_WORKBENCH_GIT:git,BANDI_CODEX_RUNTIME:runtime}
  const {binding}=acceptance(additions,w20)
  return checked('同窗样本创建失败',()=>{
    const parent=temporary(),{root,sample,env}=orgSample()
    if(dirname(root)!==parent)throw new TrialError('同窗样本不在临时目录')
    // 基础与只读并发只使用无工具样本，不能从审批样本复制待批准的操作。
    const bench=needsGit(mode)
    const delivery=bench&&mode!=='login'
    const files=prepareFileSample({root,sample,git,approval:bench,delivery,projectDelivery:delivery})
    if(w20&&(mode==='paper'||deskRole(mode)))newDocuments(root)
    return {...controller(root,{...env,...additions},binding),paths:files,git:!!git,acceptance:mode}
  })
}

/** 仅父驱动持有本次根及原库的身份。binding 只在同窗构建传入，用来阻止同名程序交换启动用途。 */
function controller(root,env,binding,prior='') {
  const scope=boundPaths(root,binding),origin=locations(scope)
  let pending,original=''
  // 非首次只接受上次已认领的同一库与同一目录。核验元数据时不读 SQL，不迁移、不补表、不回退查找旧库。
  if(prior){
    const found=closedDatabase(scope.database)
    if(!scope.desk||!found||deskStamp(origin,found)!==prior)throw new TrialError('工作区身份已变化')
    original=found
  }

  /** 每次启动前签发一个新号。首启必须为空，后续只接受已在上次实窗就绪时确认的物理库。 */
  function authorize() {
    if(arguments.length||pending) throw new TrialError('试验启动尚未确认')
    return checked('试验授权失败',()=>{
      if(locations(scope)!==origin) throw new TrialError('试验目录已替换')
      if(!original&&readdirSync(scope.profile).length) throw new TrialError('首次试验目录非空')
      if(closedDatabase(scope.database)!==original) throw new TrialError('试验原库已替换')
      // 只用上次确认的身份制作许可，不能在检查后重新读入刚被换掉的库。旧号在主进程改名后即失效。
      const nonce=randomBytes(24).toString('hex')
      const marker=ticket({root,nonce,origin,original,binding})
      mkdirSync(marker)
      pending={marker,id:identity(marker)}
      return {BANDI_W19_TRIAL:nonce}
    })
  }

  /** 窗口就绪后确认已消费的原标记与刚创建的库。这里允许本轮服务写入，不将正在运行误作安全重开。 */
  function capture() {
    if(arguments.length||!pending) throw new TrialError('试验没有待确认的启动')
    checked('试验启动确认失败',()=>{
      if(locations(scope)!==origin||identity(pending.marker+'.used')!==pending.id) throw new TrialError('试验启动凭据不符')
      const current=identity(scope.database,true)
      if(!current||original&&current!==original) throw new TrialError('试验原库未核实')
      // 原件只在首窗就绪时认领。此后即使文件名和内容相同，也不能替换首次确认的身份。
      original=current
      pending=undefined
    })
  }
  /** 仅在业务服务已成功消费单次启动许可后保留物理身份摘要，禁止把启动号、账号或路径写入下次凭据。 */
  function deskIdentity() {
    if(!scope.desk||pending||!original||identity(scope.database,true)!==original||locations(scope)!==origin)
      throw new TrialError('工作区尚未认领')
    return deskStamp(origin,original)
  }
  return scope.desk?{...scope,env,authorize,capture,deskIdentity}:{...scope,env,authorize,capture}
}

/** 根据已核准的宿主分离数据库。只有个人长期工作区固定资料根，不要求上次已选的子项目仍在原位。 */
function boundPaths(root,binding) {
  const mode=binding?.[0]==='w20'?binding[1]:''
  const scope=paths(root,!!binding,mode==='login')
  return deskRole(mode)?{...scope,desk:true}:scope
}

/** 仅对本机文件身份做摘要。本地索引只认本轮认领的库，不保存或授予任何引擎、目录或审批能力。 */
function deskStamp(origin,database) {
  return createHash('sha256').update(JSON.stringify(['W20',origin,database])).digest('hex')
}

/** 从本机已验证工作区重开。只接受一个短目录名和原摘要，不允许传入用户目录、数据库路径或旧资料位置。 */
export function resumeDesk({folder,seal,channel,runtime}) {
  if(!/^bandi-org-[a-zA-Z0-9]{6}$/.test(folder)||!/^[a-f0-9]{64}$/.test(seal))
    throw new TrialError('工作区登记异常')
  const root=join(temporary(),folder)
  // 重开时 Git 可能已不在搜索路径。原来固定要求双仓用途会把个人周报也锁住，按本次工具重新限权，库仍只认原登记。
  const git=localGitTool(),mode=git?'desk':'desktext'
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,
    BANDI_PROJECT_CHANNEL:mode+':'+channel,BANDI_CODEX_RUNTIME:runtime,BANDI_WORKBENCH_GIT:git}
  for(const key of isolatedPaths)env[key]=root
  const {binding}=acceptance(env,true)
  return {...controller(root,env,binding,seal),acceptance:mode,git:!!git}
}

/** 主进程在加载业务模块前核准本次许可。只读取七个固定环境项和随机号，不传递环境、缓存或原始错误。 */
export function consumeTrial(env,profile) {
  return consume(env,profile)
}

/** 专用入口从本次环境重算凭证绑定。只有当前用途和路径完全一致才返回原件范围，不读 P2 库。 */
export function consumeAcceptance(env,profile,w20=false) {
  const {mode,binding}=acceptance(env,w20)
  return {...consume(env,profile,binding),acceptance:mode}
}

/** 票据及目录只能共同消费一次。原临时根、原文件身份或运行参数中任一项不符均禁止加载服务。 */
function consume(env,profile,binding) {
  const nonce=env?.BANDI_W19_TRIAL
  if(typeof nonce!=='string'||!/^[a-f0-9]{48}$/.test(nonce)) throw new TrialError('缺少本次试验许可')
  if(typeof profile!=='string') throw new TrialError('缺少试验资料目录')
  const root=dirname(profile),scope=boundPaths(root,binding)
  // 先核对输入形状，再对固定位置取元数据。传入用户目录、共享路径或其他应用的库时不作探测。
  if(!/^[a-z]:\\[^:*?"<>|]+$/i.test(root)||!/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))||
     profile!==scope.profile||isolatedPaths.some(key=>env[key]!==root)) throw new TrialError('试验环境不匹配')
  return checked('试验许可消费失败',()=>{
    // 子进程的临时目录已缩至本轮根。同一进程内的离线核对则须位于系统临时目录的直属子级。
    const parent=temporary()
    if(root!==parent&&dirname(root)!==parent) throw new TrialError('试验根不属于本轮临时目录')
    const origin=locations(scope),original=closedDatabase(scope.database)
    const marker=ticket({root,nonce,origin,original,binding})
    // 不从标记中读取任何路径或身份。缺失及已消费的标记均不得触发后续业务构造。
    const used=marker+'.used'
    if(!lstatSync(marker,{throwIfNoEntry:false})||lstatSync(used,{throwIfNoEntry:false}))
      throw new TrialError('试验许可无效或已使用')
    // 同号两个进程只有一个能改名成功。核对前后身份，任何失败都不再返回资料位置。
    const before=identity(marker)
    renameSync(marker,used)
    if(identity(used)!==before||locations(scope)!==origin||closedDatabase(scope.database)!==original)
      throw new TrialError('试验许可或原件被替换')
    return scope
  })
}

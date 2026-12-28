import {createHash,randomBytes} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,realpathSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {prepareFileSample} from './file-sample.mjs'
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
function paths(root) {
  const profile=join(root,'profile')
  return {root,profile,sample:join(root,'商城研发'),database:join(profile,'bandi-p2.sqlite')}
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
function locations({root,profile,sample}) {
  const dirs=[root,profile,sample,...['前端','服务','小程序','复核'].map(name=>join(sample,name))]
  return dirs.map(path=>identity(path)).join('|')
}

/** 仅在实窗包消费过许可后调用。固定本轮样本的物理身份，选框只返回该父目录，不接触系统的最近资料。 */
export function restrictTrialDialogs(dialog,scope) {
  const original=locations(scope)
  /** 只认可组织绑定的固定用途，任何其他请求或样本被替换都按用户取消处理，不能回退到系统选框。 */
  async function choose(_owner,options) {
    const {title,properties}=options??{}
    const refuse={canceled:true,filePaths:[]}
    if(title!=='选择虚构项目父目录'||!Array.isArray(properties)||properties.length!==2||
       properties[0]!=='openDirectory'||properties[1]!=='dontAddToRecent')return refuse
    // 手动终端可以改名或换掉目录。不能只比较路径，也不能在原目录缺失时尝试其他候选。
    try {
      if(locations(scope)===original)return {canceled:false,filePaths:[scope.sample]}
    } catch {return refuse}
    return refuse
  }
  // 以前只在外部驱动接管后替换选框，首窗抢先交互时可能打开系统位置。现在先锁四个选框，再载入主程序。
  const controls={showOpenDialog:choose,showSaveDialog:async()=>({canceled:true}),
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
function ticket({root,nonce,origin,original}) {
  // Windows 下 Playwright 经外壳拉起程序，父进程号会改变。身份依据保持为本轮凭据与原件，许可仍只能改名消费一次。
  const inputs=[root,nonce,origin,original]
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

/** 仅父驱动持有本次根及原库的身份，不能在重开控制器后恢复许可。每次授权必须由同轮窗口确认。 */
function controller(root,env) {
  const scope=paths(root),origin=locations(scope)
  let pending,original=''

  /** 每次启动前签发一个新号。首启必须为空，后续只接受已在上次实窗就绪时确认的物理库。 */
  function authorize() {
    if(arguments.length||pending) throw new TrialError('试验启动尚未确认')
    return checked('试验授权失败',()=>{
      if(locations(scope)!==origin) throw new TrialError('试验目录已替换')
      if(!original&&readdirSync(scope.profile).length) throw new TrialError('首次试验目录非空')
      if(closedDatabase(scope.database)!==original) throw new TrialError('试验原库已替换')
      // 只用上次确认的身份制作许可，不能在检查后重新读入刚被换掉的库。旧号在主进程改名后即失效。
      const nonce=randomBytes(24).toString('hex')
      const marker=ticket({root,nonce,origin,original})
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
  return {...scope,env,authorize,capture}
}

/** 主进程在加载业务模块前核准本次许可。只读取七个固定环境项和随机号，不传递环境、缓存或原始错误。 */
export function consumeTrial(env,profile) {
  const nonce=env?.BANDI_W19_TRIAL
  if(typeof nonce!=='string'||!/^[a-f0-9]{48}$/.test(nonce)) throw new TrialError('缺少本次试验许可')
  if(typeof profile!=='string') throw new TrialError('缺少试验资料目录')
  const root=dirname(profile),scope=paths(root)
  // 先核对输入形状，再对固定位置取元数据。传入用户目录、共享路径或其他应用的库时不作探测。
  if(!/^[a-z]:\\[^:*?"<>|]+$/i.test(root)||!/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))||
     profile!==scope.profile||isolatedPaths.some(key=>env[key]!==root)) throw new TrialError('试验环境不匹配')
  return checked('试验许可消费失败',()=>{
    // 子进程的临时目录已缩至本轮根。同一进程内的离线核对则须位于系统临时目录的直属子级。
    const parent=temporary()
    if(root!==parent&&dirname(root)!==parent) throw new TrialError('试验根不属于本轮临时目录')
    const origin=locations(scope),original=closedDatabase(scope.database)
    const marker=ticket({root,nonce,origin,original})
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

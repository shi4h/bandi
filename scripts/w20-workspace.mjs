import {randomBytes} from 'node:crypto'
import {closeSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,readSync,realpathSync,rmdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {freshAcceptance,resumeDesk} from './win-trial-scope.mjs'
import {localGitTool} from './file-tools.mjs'

/** 单独核实本机工作区登记位置。首次创建的父目录由本机启动器提供，不能用旧客户端、临时演练或任意路径指定资料库。 */
function location() {
  const parent=tmpdir()
  if(!lstatSync(parent).isDirectory()||realpathSync.native(parent)!==parent)throw Error('DESK_ROOT')
  const index=join(parent,'workspace-w20.json')
  const info=lstatSync(index,{throwIfNoEntry:false})
  // 登记只允许短目录编号与物理身份摘要。重开时先验证文件形态，拒绝硬链、异常体积和重定向。
  if(info&&(!info.isFile()||info.nlink!==1||info.size>300||realpathSync.native(index)!==index))
    throw Error('DESK_INDEX')
  return {parent,index,exists:!!info}
}

/** 取本轮原件的物理编号。目录改名重建、链接改道或换盘都不再属于本次独占，不能清理或据此登记新库。 */
function directory(path) {
  const stat=lstatSync(path,{bigint:true})
  if(!stat.isDirectory()||realpathSync.native(path)!==path)throw Error('DESK_DIRECTORY')
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/')
}

/** 独占本次首次创建权。以前缺 Git 或造样失败会永久占位，只许释放刚刚取得且仍为空的原目录。 */
function claim(parent,index) {
  const base=directory(parent),marker=join(parent,'.w20-created')
  mkdirSync(marker)
  const first=directory(marker)
  let active=true
  /** 父目录和独占标记都须未换件。若已有索引，任何延迟失败回调也不得释放本轮独占。 */
  function check() {
    if(!active||directory(parent)!==base||directory(marker)!==first||lstatSync(index,{throwIfNoEntry:false}))
      throw Error('DESK_OCCUPIED')
  }
  /** 只尝试一次非递归移除。任何身份异常、占用或非空都保留现场，不动样本、资料目录或其他索引。 */
  function release() {
    try {check(); rmdirSync(marker); return true}
    catch {return false}
    finally {active=false}
  }
  return {check,release}
}

/** 新库初始化用回滚日志。存在附属件时事务可能尚未提交，不能将其登记成可独立重开的工作区。 */
function writing(path) {
  return ['-journal','-wal','-shm'].some(suffix=>lstatSync(path+suffix,{throwIfNoEntry:false}))
}

/** 只查看本次消费过许可的新库首 100 字节。SQLite 写入非空页早于建表提交，须同时核实 BDR3 版本、页数及提交计数。 */
function initialized(path) {
  if(writing(path))return false
  const file=lstatSync(path,{bigint:true})
  if(!file.isFile()||file.nlink!==1n||realpathSync.native(path)!==path)throw Error('DESK_FILE')
  const fd=openSync(path,'r')
  try {
    // 先核对打开的句柄，拒绝在校验和读取之间换件。只读固定头，不经 SQLite 打开或修复任何库。
    const stat=fstatSync(fd,{bigint:true})
    if(stat.ino!==file.ino||stat.dev!==file.dev||stat.birthtimeNs!==file.birthtimeNs||stat.nlink!==1n)
      throw Error('DESK_CHANGED')
    const head=Buffer.alloc(100)
    if(readSync(fd,head,0,100,0)!==100||!head.subarray(0,16).equals(Buffer.from('SQLite format 3\0')))return false
    // 对齐 desktop/records.ts 的交付库初始化事务。审批库及尚未提交版本的新文件均不能占用登记。
    if(head.readUInt32BE(68)!==0x42445233||head.readUInt32BE(60)!==1||!head.readUInt32BE(40))return false
    const value=head.readUInt16BE(16),size=value===1?65536:value,pages=head.readUInt32BE(28)
    if(size<512||(size&(size-1))||pages<2||BigInt(size*pages)!==stat.size)return false
    // SQLite 只有在文件变更号与页数有效号相同时保证头部页数有效。写入期间观察到的瞬态留给下一轮。
    return head.readUInt32BE(24)===head.readUInt32BE(92)&&!writing(path)
  } finally {closeSync(fd)}
}

/** 为本次新工作区绑定独占与原件。只在首次成功登记前查新库头，同一控制器后续重开仍复用原来的许可和身份检查。 */
function firstDesk({current,lock,index}) {
  const {root,profile,database}=current,base=directory(root),home=directory(profile)
  let captured=false,registered=false
  /** 样本和资料根都必须仍是本次创建的目录，禁止在失效目录下探查库文件。 */
  function check() {
    lock.check()
    if(directory(root)!==base||directory(profile)!==home)throw Error('DESK_CHANGED')
  }
  /** 启动器只在未拉起程序或已确定退出时调用。即使有零字节新库也保留，避免在恢复前另建一份。 */
  function releaseUnstarted() {
    try {
      check()
      if(captured||lstatSync(database,{throwIfNoEntry:false})||writing(database))return false
      return lock.release()
    } catch {return false}
  }
  /** 首启轮询返回登记是否完成。先让原控制器核验已消费的一次许可，再观察同一物理件，未提交时只能等原件。 */
  function registerDesk() {
    check()
    if(!captured){
      if(!lstatSync(database,{throwIfNoEntry:false})?.size)return false
      current.capture()
      captured=true
    }
    // 先后两次核实原件，读头失败不触发其他路径或重建。只写短目录名和不可复用的物理身份摘要。
    const seal=current.deskIdentity()
    if(!initialized(database))return false
    check()
    if(current.deskIdentity()!==seal)throw Error('DESK_CHANGED')
    const entry=JSON.stringify({version:1,folder:basename(root),seal})
    writeFileSync(index,entry,{flag:'wx',encoding:'utf8'})
    registered=true
    return true
  }
  /** 已释放的标记不能再次签发许可；尚未完成登记也不能通过重复授权绕开建库核验。 */
  function authorize(...args) {
    if(!registered)check()
    if(captured&&!registered)throw Error('DESK_UNINITIALIZED')
    return current.authorize(...args)
  }
  /** 实窗驱动已等待主窗加载，首窗仍须满足同一登记判据。后续重开不再登记或读取已用库头。 */
  function capture() {
    if(registered)return current.capture()
    if(!registerDesk())throw Error('DESK_UNINITIALIZED')
  }
  return {...current,freshDesk:true,authorize,capture,registerDesk,releaseUnstarted}
}

/** 只在本次独占的隔离用户根内准备 Windows 选框使用的空桌面。签发一次启动许可前重查原件，不触碰系统桌面。 */
function isolatedShell(scope) {
  const {root,env}=scope
  if(env.USERPROFILE!==root||env.HOME!==root)throw Error('DESK_ENV')
  const origin=directory(root),desktop=join(root,'Desktop')
  // 原生选框会在切往默认项目目录前解析用户桌面。隔离根缺这一层会先弹位置不可用，不能交给用户消除弹窗。
  if(!lstatSync(desktop,{throwIfNoEntry:false}))mkdirSync(desktop)
  const expected=directory(desktop)
  // 不跟随重定向，不扫描目录，不把桌面加入项目授权。固定的原库和本次会话仍由底层控制器核验。
  function authorize(...args) {
    if(directory(root)!==origin||directory(desktop)!==expected)throw Error('DESK_CHANGED')
    return scope.authorize(...args)
  }
  return {...scope,authorize}
}

/** 同版工作区首启只建一次，重开只取当初认领的库。runtime 由原生控制器定位，未配置可以本地使用，不会补发或猜测账号。 */
export function workspace(runtime='{}') {
  const {parent,index,exists}=location()
  const channel=randomBytes(24).toString('hex')+'.'+randomBytes(24).toString('hex')
  if(exists){
    const prior=JSON.parse(readFileSync(index,'utf8'))
    if(prior?.version!==1||Object.keys(prior).length!==3||
      typeof prior.folder!=='string'||typeof prior.seal!=='string')throw Error('DESK_INDEX')
    // 调用方不提供现存目录或数据库。原库丢失或被替换立即停用，绝不再次尝试生成新库。
    const current=resumeDesk({folder:prior.folder,seal:prior.seal,channel,runtime})
    return isolatedShell({...current,freshDesk:false})
  }
  // 缺少 Git 曾阻止首次打开个人文档。仅将本次用途切到无工具工作区，不冒充有效 Git 或套用脚本选材。
  if(typeof runtime!=='string'||!runtime||runtime.length>8192)throw Error('DESK_OPTIONS')
  const mode=localGitTool()?'desk':'desktext'
  const lock=claim(parent,index)
  try {
    lock.check()
    const current=freshAcceptance({mode,channel,runtime},true)
    return isolatedShell(firstDesk({current,lock,index}))
  } catch(error) {
    // 尚未交出启动许可，不会产生业务库。即使造样失败，也只交还本次独占空目录。
    lock.release()
    throw error
  }
}

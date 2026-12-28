import {createHash} from 'node:crypto'
import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs'
import {dirname,join,parse,relative} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

// 文件名和证据位置均固定。这里只核对已知的程序字节，不能据此推断默认命令、登录、模型或操作权限。
const root=dirname(dirname(fileURLToPath(import.meta.url)))
const archive=join(root,'docs','P0-20261226-双引擎终审.json')
const clients={Codex:['codex.exe','CDX'],Antigravity:['agy.exe','AGY']}
const limit=512*1024*1024
const rejected=/^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)|[. ]$|~\d+(?:\.|$)|[\\:*?"<>|\x00-\x1f\x7f]/iu
const codexResources=/^C:\\Program Files\\WindowsApps\\OpenAI\.Codex_[\w.]+\\app\\resources$/i
const systemPackages='C:\\Program Files\\WindowsApps\\'

/** 沿用本机 Git 的绝对路径限制。仅返回仓库所在盘的合格目录及专属安装标记，排除短名、设备、别名和网络路径。 */
function directories() {
  const drive=parse(root).root.toUpperCase()
  if (process.platform!=='win32'||!/^[A-Z]:\\$/.test(drive)) return []
  const allowed=new Map()
  for (const entry of (process.env.PATH??'').split(';')) {
    // 不展开变量、去引号或调用系统查找器。不沿另一盘符访问可能映射的网络位置。
    const path=entry.replaceAll('/','\\').replace(/\\$/,'')
    if (path.slice(0,3).toUpperCase()!==drive||path.length>4096) continue
    const parts=path.slice(3).split('\\')
    if (parts.some(part=>!part||rejected.test(part))) continue
    // 全部排除 WindowsApps 会漏掉桌面版的实际程序。只接受已确认的安装资源目录，仍不查询用户应用别名。
    const packaged=parts.some(part=>/^WindowsApps$/i.test(part))
    if (packaged&&!codexResources.test(path)) continue
    allowed.set(path,packaged)
  }
  return [...allowed]
}

/** 沿固定路径逐级排除链接并核实规范位置。只返回普通文件身份，目标不存在或目录不合格时跳过，不枚举目录。 */
function snapshot(path) {
  // 系统可能允许核实具体应用包却拒绝单查 WindowsApps。仅此固定安装路径以系统维护的父目录为根。
  // 两次核验仍从应用包自身开始，任一级拒绝即停止；归档及其他程序继续从本地盘符逐级检查。
  const packaged=path.endsWith('\\codex.exe')&&codexResources.test(dirname(path))
  let current=packaged?path.slice(0,systemPackages.length):parse(path).root
  for (const part of path.slice(current.length).split('\\')) {
    current=join(current,part)
    const info=lstatSync(current,{bigint:true,throwIfNoEntry:false})
    if (!info) return
    // 跳过不合格的搜索目录，不把同名目录、硬链接、空别名或特殊设备当作程序。
    if (current!==path) {
      if (!info.isDirectory()||info.isSymbolicLink()||relative(current,realpathSync.native(current))) return
      continue
    }
    if (!info.isFile()||info.isSymbolicLink()||info.nlink!==1n||!info.ino||!info.size||
        relative(path,realpathSync.native(path))) throw Error('无法确认普通文件身份')
    return info
  }
}

/** 原路径、打开的句柄和读后路径都需指向同一版本。同名替换及读取期间编辑一律放弃本次结论。 */
function unchanged(before,now) {
  if (!now?.isFile()||['dev','ino','birthtimeNs','ctimeNs','mtimeNs','size','nlink'].some(key=>before[key]!==now[key]))
    throw Error('文件身份或版本已变化')
}

/** 用读取前的文件身份和大小上限约束只读句柄。仅当读取后核对一致时返回回调结果，不传递本机路径。 */
function checkedRead(path,before,max,read) {
  if (!before||before.size>BigInt(max)) throw Error('无法确认文件大小')
  const fd=openSync(path,'r')
  try {
    unchanged(before,fstatSync(fd,{bigint:true}))
    const result=read(fd,Number(before.size))
    // 先确认原句柄，再回查路径。失败不保留部分摘要，也不自动重试读取其他副本。
    unchanged(before,fstatSync(fd,{bigint:true}))
    unchanged(before,snapshot(path))
    return result
  } finally {closeSync(fd)}
}

/** 只取本仓 P0 第八轮的公开版本与程序摘要。缺失、冲突或格式变化时不推导版本，不加载任何本机配置。 */
function reference() {
  const bytes=checkedRead(archive,snapshot(archive),65536,(fd,size)=>{
    const data=Buffer.alloc(size)
    if (readSync(fd,data,0,size,0)!==size) throw Error('归档不完整')
    return data
  })
  const data=JSON.parse(bytes.toString('utf8'))
  if (data.policyRevision!=='P0-WIN-08') throw Error('归档批次不符')
  // 多个范围共用同一版本。只取两款明确指定的主程序，助手和其他二进制不能冒充客户端。
  return Object.fromEntries(Object.entries(clients).map(([name,[exe,id]])=>{
    const versions=new Set(data.profiles.filter(row=>row.agentId===id).map(row=>row.clientVersion))
    const [version]=versions,sha=data.binaries[exe]
    if (versions.size!==1||typeof version!=='string'||!/^\d+\.\d+\.\d+$/.test(version)||
        typeof sha!=='string'||!/^[0-9a-f]{64}$/.test(sha)) throw Error('归档版本或摘要不完整')
    return [name,{version,sha}]
  }))
}

/** 仅读常规 Windows 可执行映像的摘要。先查 DOS、PE、节表边界和可执行标记，不将改名脚本或 DLL 当作入口。 */
function digest(fd,size) {
  const buffer=Buffer.alloc(Math.min(size,1024*1024))
  if (size<1024||readSync(fd,buffer,0,64,0)!==64||buffer.readUInt16LE(0)!==0x5a4d) throw Error('无有效程序头')
  const offset=buffer.readUInt32LE(60)
  if (offset<64||offset>65536||readSync(fd,buffer,0,26,offset)!==26) throw Error('无有效程序头')
  // 限定普通 PE32 或 PE32+ 映像。即使结构有效，也只有完整摘要吻合时才标记归档版本。
  const machine=buffer.readUInt16LE(4),sections=buffer.readUInt16LE(6)
  const length=buffer.readUInt16LE(20),flags=buffer.readUInt16LE(22),magic=buffer.readUInt16LE(24)
  const known=magic===0x20b?[0x8664,0xaa64].includes(machine):magic===0x10b&&machine===0x14c
  if (buffer.readUInt32LE(0)!==0x4550||!sections||sections>96||(flags&0x2002)!==2||
      !known||length<(magic===0x20b?112:96)||
      offset+24+length+sections*40>size) throw Error('程序头不符')
  // 只顺序读取已核准长度，短读时不能用部分内容推测客户端版本。
  const hash=createHash('sha256')
  for (let at=0;at<size;at+=buffer.length) {
    const count=Math.min(size-at,buffer.length)
    if (readSync(fd,buffer,0,count,at)!==count) throw Error('程序读取不完整')
    hash.update(buffer.subarray(0,count))
  }
  return hash.digest('hex')
}

/** 按客户端限定可查目录，再与本款归档比对。重复目录可归并，两个普通副本即使内容相同也不能替用户选择。 */
function inspect(name,paths,proof) {
  const result={status:'unverified',version:null,referenceVersion:proof?.version??null,sha256:null,
    defaultEntry:'unknown',admitted:false}
  // 只剩 Codex 安装目录时，另一客户端未做查询。先按客户端过滤，防止把空检查范围误记为未找到。
  const candidates=paths.filter(([,packaged])=>!packaged||name==='Codex')
  if (!proof||!candidates.length) return result
  try {
    const matches=new Map()
    for (const [folder] of candidates) {
      // 只检查精确文件名，不读包装脚本、命令别名或历史。默认命令最终指向哪个文件始终未知。
      const path=join(folder,clients[name][0]),info=snapshot(path)
      if (!info) continue
      matches.set(String(info.dev)+':'+String(info.ino),{path,info})
      if (matches.size>1) return {...result,status:'ambiguous'}
    }
    if (!matches.size) return {...result,status:'missing'}
    // 当前文件与旧档案吻合只支持版本对照，不构成当前环境已验证或获准运行的依据。
    const [{path,info}]=matches.values()
    const sha256=checkedRead(path,info,limit,digest)
    return sha256===proof.sha?{...result,status:'matched',version:proof.version,sha256}:{...result,status:'different',sha256}
  } catch {return result}
}

/** 只读检查本地限定范围中的两款程序，结果不包含目录、账号或错误原文。未核实与限定范围未找到分开报告。 */
export function inspectClients() {
  const paths=directories()
  let evidence
  if (paths.length) {
    try {evidence=reference()}
    catch { /* 受控归档不可用时不读取任何待比较的程序。 */ }
  }
  return Object.fromEntries(Object.keys(clients).map(name=>[name,inspect(name,paths,evidence?.[name])]))
}

// 导入模块不触发检查。直接运行也只向标准输出返回脱敏 JSON，不写证据、不启动客户端。
if (process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  console.log(JSON.stringify(inspectClients()))

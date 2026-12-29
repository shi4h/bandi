import {createHash} from 'node:crypto'
import {closeSync,fstatSync,lstatSync,openSync,readSync,readdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,relative} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {acceptanceApp,acceptanceRoles,acceptanceSpec,markdownModules,previewModules,productVersion,runtimeFiles} from './win-portable.mjs'
import {terminalFiles} from './terminal-runtime.mjs'

const app='resources/app'
const folders=new Set(['','locales','licenses','resources',app,app+'/ui',app+'/ui/assets'])
const allowed=new Set(['Bandi.exe',...runtimeFiles,...previewModules.map(name=>'licenses/'+name.replace('/','-')+'.txt'),
  ...['entry.mjs','package.json','main.cjs','preload.cjs','service.cjs','ui/index.html'].map(name=>app+'/'+name)])

// 终端运行库只允许进入实窗或验收产品。必须从固定运行文件反推目录，不能放行整棵 node_modules。
const terminal=new Set(['licenses/node-pty.txt',...terminalFiles('x64').map(name=>app+'/node_modules/node-pty/'+name)])
const nativeNotices=new Set(markdownModules.map(name=>'licenses/'+name+'.txt'))
const terminalFolders=new Set()
for(const path of terminal){
  const parts=path.split('/')
  for(let i=1;i<parts.length;i++)terminalFolders.add(parts.slice(0,i).join('/'))
}

/** 按显式用途返回固定的安装末级目录。旧布尔值语义不变，禁止把其他真值误作独立实窗。 */
export function msiFolder(trial) {
  // 各批 W20 同为 0.1.0。固定映射中的独立物理目录不得与另一批组件混用。
  if(acceptanceRoles.includes(trial))return acceptanceSpec(trial).folder
  if(typeof trial!=='boolean')throw Error('安装包类型不明')
  return trial?'BandiW19Trial':'BandiW19Preview'
}

/** 对固定用途 trial 返回唯一脚本开关，组包、复验和查询必须同向，未知用途不可降级为试用版。 */
export function msiSwitch(trial) {
  msiFolder(trial)
  if(typeof trial==='boolean')return trial?'-Trial':null
  return acceptanceSpec(trial).flag
}

/** 固定安装清单的 UTF-8 字节，交付端与首次构造端共用，禁止用同名的另一份内容替代原件。 */
export function manifestBytes(manifest) {
  return Buffer.from(JSON.stringify(manifest,null,2)+'\n','utf8')
}

/** 依据已核验的包体证明和内存清单重核交付位置。只在两份副本都匹配时交回清单摘要。 */
export function checkDelivery({msi,index,manifest,proof}) {
  // 仅比对复制当下的源与副本，会让验包后被等长替换的源文件冒用旧回执。必须直接对比独立验包值。
  const actual=fileDigest(msi)
  if(actual.sha256!==proof.msiSha256||actual.size!==proof.msiBytes)throw Error('交付安装包与静态核验结果不符')
  const expected=manifestBytes(manifest),list=fileDigest(index)
  // 输出清单必须与打包前冻结的路径、大小、次序和每件摘要一致，防止源和副本同时变化。
  if(list.size!==expected.length||list.sha256!==createHash('sha256').update(expected).digest('hex'))
    throw Error('交付清单与原输入不符')
  return list.sha256
}

/** 安装输入限定为普通构建、运行时及其许可证。按整段名称识别语言与页面资源，不从用户目录递归补文件。 */
function permitted(name,trial) {
  return allowed.has(name)||trial&&terminal.has(name)||(trial==='native'||trial==='workspace')&&nativeNotices.has(name)||/^locales\/[a-z0-9-]+\.pak$/i.test(name)||
    /^resources\/app\/ui\/assets\/[\w.-]+\.(js|css)$/.test(name)
}

/** 只对已核实的单链接普通文件调用读取器。传入句柄及原长度，前后身份相同时才返回其读取结果。 */
function readStable(file,reader) {
  const before=lstatSync(file,{bigint:true})
  if(!before.isFile()||before.nlink!==1n||before.size<=0n||before.size>536870912n||relative(file,realpathSync.native(file)))
    throw Error('安装输入文件不是本轮普通副本')
  const fd=openSync(file,'r')
  try {
    // 回执若先按路径读取、事后才做摘要，路径被替换时解析值和核对值可能来自不同文件。
    const same=stat=>['dev','ino','size','mtimeNs','ctimeNs','nlink'].every(key=>stat[key]===before[key])
    if(!same(fstatSync(fd,{bigint:true})))throw Error('打开安装输入时原件变化')
    const result=reader(fd,Number(before.size))
    // 打开后路径或链接数改变，丢弃整份结果。回执与大文件摘要共用同一身份约束。
    if(!same(fstatSync(fd,{bigint:true}))||!same(lstatSync(file,{bigint:true})))throw Error('核对安装文件时原件变化')
    return result
  } finally {closeSync(fd)}
}

/** 读取静态回执的原始字节。仅接受小型脱敏记录，限制读取量，读不完整时不得用部分信息选择交付目录。 */
export function receiptBytes(file) {
  return readStable(file,(fd,size)=>{
    if(size>65536)throw Error('静态核验回执过大')
    const bytes=Buffer.alloc(size)
    // 使用原长度限制每次读取，文件在读取期间增长也不能继续追读。
    for(let offset=0;offset<size;) {
      const n=readSync(fd,bytes,offset,size-offset,null)
      if(!n)throw Error('静态核验回执不完整')
      offset+=n
    }
    return bytes
  })
}

/** 顺序读取当前已打开的普通文件，返回长度和摘要。变更期间不能用路径上另一个文件替换原件。 */
export function fileDigest(file) {
  return readStable(file,(fd,expected)=>{
    const digest=createHash('sha256'),block=Buffer.allocUnsafe(262144)
    let size=0
    // 逐块限制读数，避免同时驻留整个 Electron、压缩柜和 MSI 或追读增长中的文件。
    while(size<expected) {
      const bytes=readSync(fd,block,0,Math.min(block.length,expected-size),null)
      if(!bytes)throw Error('安装输入不完整')
      digest.update(block.subarray(0,bytes))
      size+=bytes
    }
    return {size,sha256:digest.digest('hex')}
  })
}

/** 对照指定版本 trial 的名称与入口。外层安装目录不同仍可能错包，核实 bin 中元信息的摘要与清单后再比内容。 */
export function verifyAcceptanceApp(bin,manifest,trial='accept') {
  const path=app+'/package.json'
  const bytes=receiptBytes(join(bin,path))
  const entry=manifest.files.find(file=>file.path===path)
  if(entry?.size!==bytes.length||entry.sha256!==createHash('sha256').update(bytes).digest('hex'))
    throw Error('验收程序入口与原件不符')
  // 不能让主进程名称或依赖解析落回试用产品，非法元信息也不能通过解析错误进入日志。
  const expected={...acceptanceApp(trial),version:productVersion(trial),main:'entry.mjs'}
  let current
  try {current=JSON.parse(bytes.toString('utf8'))} catch {throw Error('验收程序入口格式不符')}
  if(!isDeepStrictEqual(current,expected))throw Error('验收程序身份不符')
}

/** 只遍历本轮新建的 Bandi 目录。实窗和验收产品接纳同一份固定终端清单，其余规则与普通预览一致。 */
export function manifestOf(bin,trial=false) {
  msiFolder(trial)
  const root=dirname(bin)
  if(basename(bin)!=='Bandi'||!/^bandi-msi-[a-z0-9]{6}$/i.test(basename(root))||
    relative(realpathSync.native(tmpdir()),dirname(root))||relative(root,realpathSync.native(root)))throw Error('安装输入目录无效')
  const names=[],seen=new Set()
  /** 拒绝未声明目录和目录链接，只有当前清单中的普通文件可以成为内嵌压缩柜的成员。 */
  function visit(prefix) {
    const dir=join(bin,prefix)
    if(!(folders.has(prefix)||trial&&terminalFolders.has(prefix))||!lstatSync(dir).isDirectory()||relative(dir,realpathSync.native(dir)))throw Error('安装目录异常')
    for(const entry of readdirSync(dir,{withFileTypes:true})) {
      const name=prefix?prefix+'/'+entry.name:entry.name
      if(entry.isDirectory()) {visit(name);continue}
      // Windows 不区分文件名大小写，同名两份会使实际安装取决于顺序，应在组包前拒绝。
      if(!entry.isFile()||!permitted(name,trial)||seen.has(name.toLowerCase()))throw Error('安装输入超出清单')
      seen.add(name.toLowerCase())
      names.push(name)
    }
  }
  visit('')
  return names.sort().map(path=>({path,...fileDigest(join(bin,path))}))
}

/** 按本次目标核实所有依赖齐全且唯一。某一包缺少终端组件不可退回普通预览，反向也禁止夹带终端。 */
export function complete(files,trial=false) {
  msiFolder(trial)
  const found=new Set(files.map(file=>file.path))
  if(found.size!==files.length||files.some(file=>!permitted(file.path,trial)))
    throw Error('安装输入超出本次产品范围')
  // 按目标确定是否必须包含终端运行库。额外的命令脚本、未授权运行库或重复文件不能冒充必需项。
  const required=trial?[...allowed,...terminal]:[...allowed]
  // 新工作台的渲染依赖与旧版不同，缺任一许可不可混用旧清单。
  if(trial==='native'||trial==='workspace')required.push(...nativeNotices)
  if(!required.every(name=>found.has(name))||!found.has('locales/zh-CN.pak')||
    !files.some(file=>file.path.startsWith(app+'/ui/assets/')&&file.path.endsWith('.js')))
    throw Error('测试安装包缺少必需的运行文件')
  return {version:productVersion(trial),files}
}

/** 独立只读验包成功后将结果与本次输入及本机重新读取的 MSI 比较。多余字段和额外操作一律拒绝。 */
export function verifySummary({ok,files,digest,trial=false}) {
  const root='LocalAppDataFolder/'+msiFolder(trial)
  const bytes=files.reduce((n,file)=>n+file.size,0)
  if(!ok||!Number.isSafeInteger(ok.cabinetBytes)||ok.cabinetBytes<=0||ok.cabinetBytes>=digest.msiBytes||
    typeof ok.cabinetSha256!=='string'||!/^([0-9a-f]{64})$/.test(ok.cabinetSha256))throw Error('内嵌压缩柜未核实')
  // 原九表未描述当前用户组件标记或卸载时的空目录。新包须由验包器逐行核对两张新增表及标准动作。
  const expected={ok:true,version:productVersion(trial),arch:'x64',scope:'per-user',root,
    files:files.length,bytes,verified:files.length,cabinetBytes:ok.cabinetBytes,cabinetSha256:ok.cabinetSha256,
    // 新版额外核实开始菜单表和两个标准动作。其他产品仍按各自原件核对，禁止通过放宽表数量换包。
    ...digest,tables:trial==='workspace'?12:11,actions:trial==='workspace'?18:16,customActions:0}
  if(!isDeepStrictEqual(ok,expected))throw Error('独立验包结果与本轮原件不匹配')
  return expected
}

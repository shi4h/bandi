import {constants,copyFileSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {basename,dirname,join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {copyTerminalRuntime} from './terminal-runtime.mjs'
import {trialSources} from './win-trial-build.mjs'

const require=createRequire(import.meta.url)
/** 仅从已定位的本地安装清单提取版本和许可，不执行包入口或安装脚本。 */
const loadJson=file=>JSON.parse(readFileSync(file,'utf8'))
const binary='Bandi.exe'

// 只有此处列出的验收用途能进入编译、组包和实装核对。旧批次的名字及开关均固定，不能从任意命令行后缀推算。
const products=new Map([
  ['accept',{name:'bandi-w19-acceptance',productName:'Bandi W19 Acceptance',folder:'BandiW19Acceptance',
    flag:'-Accept',product:'Bandi-W19-accept.msi',prefix:'Bandi-W19-Acceptance-',archive:'p4-win-msi-accept-checked',
    label:'Windows x64 并排验收包',source:'accept'}],
  ['w20',{name:'bandi-w20-candidate',productName:'Bandi W20 Candidate',folder:'BandiW20Candidate',
    flag:'-Candidate',product:'Bandi-W20-candidate.msi',prefix:'Bandi-W20-Candidate-',archive:'p4-w20-msi-checked',
    label:'Windows x64 W20 完整产品验收候选',source:'w20'}],
  ...[[2,'二'],[3,'三'],[4,'四'],[5,'五'],[6,'六'],[7,'七'],[8,'八']].map(([n,cn])=>['w20-r'+n,{
    name:'bandi-w20-candidate-'+n,productName:'Bandi W20 Candidate '+n,folder:'BandiW20Candidate'+n,
    flag:'-Candidate'+n,product:'Bandi-W20-r'+n+'.msi',prefix:'Bandi-W20-R'+n+'-',archive:'p4-w20-r'+n+'-msi-checked',
    label:'Windows x64 W20 第'+cn+'候选',source:'w20'}]),
  // 沿用本机客户端的工作台有独立目录和构建入口，不得携带原演练的任何许可或启动控制器。
  ['native',{name:'bandi-native-workbench',productName:'Bandi Native Workbench',folder:'BandiNativeWorkbench',
    flag:'-Native',product:'Bandi-Native.msi',prefix:'Bandi-Native-',archive:'p4-native-msi-checked',
    label:'Windows x64 本机多引擎工作台',source:'native'}],
  // 新程序、安装产品与数据区均独立。旧版只按现有原件复核，不能将本次业务代码封回原产品。
  ['workspace',{name:'bandi-workspace',productName:'Bandi Workspace',folder:'BandiWorkspace',
    flag:'-Workspace',product:'Bandi-Workspace.msi',prefix:'Bandi-Workspace-',archive:'p4-workspace-021-msi-checked',
    label:'Windows x64 班底工作台第三阶段',source:'workspace'}]
])
export const acceptanceRoles=Object.freeze([...products.keys()])

/** 按独立安装身份固定版本。历史包永远用原版号核对，不从当前开发根包继承新版本。 */
export function productVersion(trial) {
  return trial==='workspace'?'0.2.1':'0.1.0'
}

/** 只接受固定 trial 用途。返回独立副本，避免验收工具修改共享身份后影响下一次查验。 */
export function acceptanceSpec(trial) {
  if(!products.has(trial))throw Error('验收产品用途不明')
  return {...products.get(trial)}
}

/** 按用途 trial 固定 Electron 身份，供封包和复验独立读取。拒绝外部产品名与未知用途，防止把旧版当成本轮。 */
export function acceptanceApp(trial) {
  const {name,productName}=acceptanceSpec(trial)
  return {name,productName}
}

// 目录包和 W19、W20 安装包共用这份运行时清单，验包时不接受开发样例、下载缓存或额外二进制。
export const runtimeFiles=Object.freeze(['LICENSE','LICENSES.chromium.html','version','chrome_100_percent.pak','chrome_200_percent.pak',
  'd3dcompiler_47.dll','dxcompiler.dll','electron_wer.dll','ffmpeg.dll','icudtl.dat','resources.pak',
  'snapshot_blob.bin','v8_context_snapshot.bin','vk_swiftshader_icd.json','vk_swiftshader.dll','vulkan-1.dll'])
export const previewModules=Object.freeze(['react','react-dom','scheduler','lucide-react','@xterm/xterm','@xterm/addon-fit','zod'])

/** 复制白名单里的本地普通文件。禁止链接、空文件和覆盖，避免拼入别的包或一半的构建。 */
function copy(source,target) {
  const info=lstatSync(source)
  if(!info.isFile()||!info.size)throw Error('缺少完整的本地运行文件')
  mkdirSync(dirname(target),{recursive:true})
  copyFileSync(source,target,constants.COPYFILE_EXCL)
}

/** 只定位本地已经安装的 Electron，在加载会尝试补装的开发夹具之前确认程序完整。 */
export function installedRuntime() {
  // Electron 的 Node 入口在缺少程序时可能自动补装。直接解析已有清单，缺失则本地失败。
  const installed=dirname(require.resolve('electron/package.json'))
  const source=join(installed,'dist'),electron=join(source,'electron.exe')
  if(readFileSync(join(installed,'path.txt'),'utf8').trim()!=='electron.exe'||!lstatSync(electron).isFile())
    throw Error('缺少已安装的 Windows 运行时')
  return {installed,source,electron}
}

/** 按锁定的 Electron 运行文件布置独立目录。原生程序改名使 Electron 走打包入口，不带默认示例应用。 */
function runtime(bin) {
  const {installed,source,electron}=installedRuntime()
  // 保留完整原始许可和 Chromium 公告，清单之外的默认示例或扩展不进入包。
  copy(electron,join(bin,binary))
  for(const file of runtimeFiles)copy(join(source,file),join(bin,file))
  // 保留运行时自带语言，不能从本机其他安装补齐缺文件。
  for(const file of readdirSync(join(source,'locales'))) {
    if(!/^[a-z0-9-]+\.pak$/i.test(file))throw Error('本地语言资源超出预期')
    copy(join(source,'locales',file),join(bin,'locales',file))
  }
  // 运行目录可能与锁定包不一致，不能只读 package.json 就宣称版本匹配。
  const version=readFileSync(join(bin,'version'),'utf8').trim()
  const pkg=loadJson(join(installed,'package.json'))
  if(version!==pkg.version||pkg.license!=='MIT')throw Error('运行时与本地版本或许可不符')
  return version
}

// 与 Mac 的 Markdown 预览共用三项依赖。独立验包仍按用途逐件核对，不能给旧构建追加新许可。
export const markdownModules=Object.freeze(['react-markdown','remark-gfm','highlight.js'])

/** 向 bin 复制实际解析到的依赖许可，返回版本和许可。terminal 选择终端依赖，native 另须附 Markdown 与代码高亮许可。 */
export function notices(bin,terminal,native=false) {
  const names=[...previewModules]
  const versions={}
  if(terminal)names.push('node-pty')
  if(native)names.push(...markdownModules)
  // 调用方不能通过运行时参数给许可证名称或目录换源。
  for(const name of names) {
    const parent=name==='scheduler'?createRequire(require.resolve('react-dom')):require
    let dir=dirname(parent.resolve(name))
    // 只向上查找当前包，不能遗漏原许可，也不能将依赖包源码和测试一并发行。
    while(!lstatSync(join(dir,'package.json'),{throwIfNoEntry:false})&&dirname(dir)!==dir)dir=dirname(dir)
    const pkg=loadJson(join(dir,'package.json'))
    const licenses=name==='highlight.js'?['BSD-3-Clause']:markdownModules.includes(name)?['MIT']:['MIT','ISC']
    if(pkg.name!==name||!licenses.includes(pkg.license))throw Error('请重核本地运行依赖和许可')
    // 保存原许可全文，避免在区分大小写的文件系统上把小写 license 误判为缺件。
    const notice=['react-markdown','remark-gfm'].includes(name)?'license':'LICENSE'
    copy(join(dir,notice),join(bin,'licenses',name.replace('/','-')+'.txt'))
    versions[name]={version:pkg.version,license:pkg.license}
  }
  return versions
}

/** 核实仓内源文件。硬链接被复制后会成为普通文件，必须在首次读取前拒绝；依赖缓存不套用此约束。 */
function builtFile(path) {
  const file=lstatSync(path)
  if(!file.isFile()||!file.size||file.nlink!==1||relative(realpathSync.native(path),path))throw Error('构建来源变化')
  return path
}

/** 从本次 Vite 入口追踪静态引用、延迟加载与样式，返回确定顺序的相对路径，清单本身不随包交付。 */
export function pageAssets(ui) {
  const entries=loadJson(builtFile(join(ui,'build-map.json')))
  const names=readdirSync(join(ui,'assets')).sort().map(name=>'assets/'+name)
  // 额外文件和硬链接同时存在时，提前探测会掩盖清单错误。先确认引用闭包，再只核验获准文件的身份。
  const assets=checkedAssets(entries,names)
  for(const name of names)builtFile(join(ui,name))
  return assets
}

/** 同版内存构建与旧目录构建共用入口和资源闭包规则。所有静态引用必须在本次唯一输出集合内。 */
function checkedAssets(entries,names) {
  if(entries['index.html']?.isEntry!==true)throw Error('缺少页面构建入口')
  const wanted=new Set(),visited=new Set(),pending=['index.html']
  while(pending.length) {
    const id=pending.pop()
    // 页面分块可能再导入入口，按构建标识去重。元数据中的源路径不能直接转成文件路径。
    if(visited.has(id))continue
    visited.add(id)
    if(!Object.hasOwn(entries,id))throw Error('构建清单缺少引用')
    const {file,css=[],imports=[],dynamicImports=[]}=entries[id]
    if(![css,imports,dynamicImports].every(Array.isArray))throw Error('页面引用格式不符')
    for(const name of [file,...css]) {
      // 旧做法会打入 assets 中任意新增脚本。即使清单包含路径也不得跨出已声明的单层资源目录。
      if(typeof name!=='string'||!/^assets\/[\w.-]+\.(js|css)$/.test(name))throw Error('页面资源名称不符')
      wanted.add(name)
    }
    pending.push(...imports,...dynamicImports)
  }
  if(names.length!==wanted.size||names.some(name=>!wanted.has(name)))throw Error('页面资源清单与实际文件不符')
  return names.map(name=>'ui/'+name)
}

/** 只读本轮 Vite 的内存输出，已有页面与其他构建的增量文件均不能补齐本轮缺件。 */
function compiledAssets(compiled) {
  const entries=JSON.parse(compiled.get('ui/build-map.json').toString('utf8'))
  const names=[...compiled.keys()].filter(path=>path.startsWith('ui/assets/')).sort().map(path=>path.slice(3))
  if(compiled.size!==names.length+6||!compiled.has('ui/index.html'))throw Error('验收页面来源不完整')
  return checkedAssets(entries,names)
}

/** 所有用途使用同一资源核对规则。accept 只允许同批内存构建，返回相对路径及应用文件内容的摘要。 */
function application(folder,target,compiled,accept) {
  mkdirSync(target,{recursive:true})
  if(accept)mkdirSync(join(target,'ui','assets'),{recursive:true})
  const pages=accept?compiledAssets(compiled):pageAssets(join(folder,'ui'))
  const files=['main.cjs','preload.cjs','service.cjs','ui/index.html',...pages]
  const digest=createHash('sha256')
  // 页面用相对路径加载的资源必须都在副本内。打包不清空 dist，也不等待另一轮构建。
  for(const name of files) {
    const targetFile=join(target,name)
    // 实窗程序从内存直接入包，不能回退到不带组织或终端的普通构建。页面仍只从仓内核准资源取件。
    if(accept||compiled&&!name.startsWith('ui/'))writeFileSync(targetFile,compiled.get(name),{flag:'wx'})
    else copy(builtFile(join(folder,name)),targetFile)
    digest.update(name).update(readFileSync(targetFile))
  }
  // 以目标副本核实所有直接资源，避免源构建恰在复制期间切换。
  const html=readFileSync(join(target,'ui/index.html'),'utf8')
  const refs=[...html.matchAll(/(?:src|href)="\.\/(assets\/[\w.-]+)"/g)].map(([,ref])=>'ui/'+ref)
  if(!refs.some(name=>name.endsWith('.js'))||refs.some(name=>!files.includes(name)))throw Error('页面入口或资源缺失')
  return digest.digest('hex')
}

/** 普通预览只取本仓构建，使用新建的空资料目录，不接受用户指定的旧配置。 */
export function preparePreview() {
  return newProfile('bandi-win-')
}

/** 只由两种预览打包器提供固定前缀，避免将任何既有用户目录当成新建的构建区。 */
function newProfile(prefix) {
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),prefix))
  const profile=join(root,'profile')
  mkdirSync(profile)
  return {root,profile,folder:resolve('dist')}
}

/** 按入口核对本轮物理范围和空库。安装包固定使用普通构建，禁止附带演练数据或编译期专用桥。 */
function checkSource({root,folder,profile,sample,queue,git},localQueue,installer=false,accept=false) {
  const expected=installer?/^bandi-msi-[a-z0-9]{6}$/i:sample?/^bandi-org-[a-z0-9]{6}$/i:/^bandi-win-[a-z0-9]{6}$/i
  if(installer&&(sample||queue||localQueue))throw Error('安装包仅支持普通预览')
  if(process.platform!=='win32'||relative(tmpdir(),dirname(root))||!expected.test(basename(root))||!!queue!==localQueue||git)
    throw Error('仅限本机新建的 Windows 独立试验包')
  // 文件夹具中的编译期根不可换成外部路径。普通包只允许本仓 dist，不能传入任意程序。
  if(folder!==(sample?join(root,'app'):resolve('dist')))throw Error('构建来源不匹配')
  if(profile!==join(root,'profile')||sample&&sample!==join(root,'商城研发'))throw Error('预检资料目录不匹配')
  // 路径文字相同并不保证指向本轮位置，还需逐级排除目录链接和已有的资料。
  // 同版页面没有共享的输出目录，复查磁盘只能验证本轮安装树，旧版仍检查 dist 或独占夹具。
  const sources=accept?[]:[folder,join(folder,'ui'),join(folder,'ui','assets')]
  for(const dir of [root,profile,...sources,...(sample?[sample]:[])])
    if(!lstatSync(dir).isDirectory()||relative(dir,realpathSync.native(dir)))throw Error('预检目录发生变化')
  if(readdirSync(profile).length)throw Error('预检仅支持空资料目录')
}

/** 普通预览和文件夹具仍拒绝所有队列开关；第三种专用包不改变原入口的授权范围。 */
export function checkStage(stage) {
  checkSource(stage,false)
}

/** 仅封装 W12 模拟回报夹具，拒绝带检出、审批、交付或其它数据库的输入。打包时不带终端运行库。 */
export function packLocalQueue(stage) {
  if(!stage.sample||stage.paths||stage.queue!==true||stage.database!==join(stage.profile,'bandi-p2.sqlite'))
    throw Error('双回报需要无目录授权的独立模拟队列包')
  checkSource(stage,true)
  // 组织夹具始终预建一份虚构父目录。双回报不向系统选框交付它，也不允许从中选择项目。
  return buildPackage({...stage,sample:undefined})
}

/** 绑定当前刚新建的程序目录。退出后仅释放该副本，身份或物理位置变化时保留现场，绝不清理上级资料目录。 */
function cleanup(bin) {
  const created=lstatSync(bin,{bigint:true})
  return ()=>{
    const current=lstatSync(bin,{bigint:true})
    if(!current.isDirectory()||created.ino!==current.ino||created.dev!==current.dev||relative(bin,realpathSync.native(bin)))
      throw Error('本轮预检包位置已变化，停止释放副本')
    // bin 是新建根目录内的固定 Bandi 子目录，不含用户目录、终端资料或虚构样本。
    if(basename(bin)!=='Bandi'||relative(tmpdir(),dirname(dirname(bin))))throw Error('预检包超出临时范围')
    rmSync(bin,{recursive:true,maxRetries:3})
  }
}

/** 将已核对的普通构建或 W14 文件夹具装入独立目录；返回仅供本轮实窗使用的程序、环境和脱敏版本。 */
export function packWindows(stage) {
  checkStage(stage)
  return buildPackage(stage)
}

/** 只选择内置构建。新同版包需等待原审批观察插件，旧两种构建仍同步返回，不接收外来程序。 */
export function installerTree(trial=false) {
  // 验收版本的全部业务件均由内存构建，不可借用工作区里其他会话生成的页面。
  if(acceptanceRoles.includes(trial)){
    // W20 各批共用同一组受控编译入口。最终产品元信息仍按实装目标单独确定。
    const {source}=acceptanceSpec(trial)
    // 原生包只从本机工作台和空库入口构建，不能从旧版演练控制器降级启动。
    if(source==='native')throw Error('旧版构建已封存。请用 --native --check 复核原包，或用 --workspace 生成新工作台。')
    if(source==='workspace')return import('./win-native-build.mjs').then(async module=>installation(await module.nativeSources(),trial))
    return import('./win-accept-build.mjs').then(async module=>installation(await module.acceptSources(source),trial))
  }
  if(typeof trial!=='boolean')throw Error('安装包类型不明')
  return installation(trial?trialSources():undefined,false)
}

/** 总在编译成功后才创建独占安装树。accept 只影响产品名，样本与用户文件一律不能打包。 */
function installation(compiled,accept) {
  const stage=newProfile('bandi-msi-')
  checkSource(stage,false,true,accept)
  return buildPackage(stage,{installer:true,compiled,accept})
}

/** 只装配已经核过的目录。安装包入口由本模块选择，不能由目录包的外来 stage 指定。 */
function buildPackage(stage,mode={}) {
  const bin=join(stage.root,'Bandi')
  mkdirSync(bin)
  const release=cleanup(bin)
  // 部分文件缺失也可能已复制大体积运行时。失败时只回收本轮新目录，避免长期累积副本。
  try {return assemble(stage,bin,release,mode)}
  catch(error) {
    release()
    throw error
  }
}

/** 按内部构建模式组装空白程序。只有文件包与独立实窗包携带手动终端，任何测试数据均不随安装包交付。 */
function assemble({root,profile,folder,sample},bin,release,{installer,compiled,accept}) {
  const appDir=join(bin,'resources','app'),terminal=!!(sample||compiled)
  const engine=runtime(bin),dependencies=notices(bin,terminal,accept==='native'||accept==='workspace')
  const {name,productName,version:sourceVersion}=loadJson(resolve('package.json'))
  const version=accept?productVersion(accept):sourceVersion
  const sha256=application(folder,appDir,compiled,accept)
  // 严格按用途选择入口，路径固定在仓内。两个安装产品的启动条件不同，均不能接触日常用户目录。
  if(terminal)copyTerminalRuntime(appDir)
  const target=join(appDir,'entry.mjs')
  if(compiled)writeFileSync(target,compiled.get('entry.mjs'),{flag:'wx'})
  else {
    const entry=installer?'./win-msi-entry.mjs':'./win-entry.mjs'
    copy(builtFile(fileURLToPath(new URL(entry,import.meta.url))),target)
  }
  // 预览和实窗安装包使用不同程序标识。即使外部误用同一启动参数，也不会因此共享资料。
  let info={name,productName}
  if(installer)info=compiled?{name:'bandi-w19-trial',productName:'Bandi W19 Trial'}:
    {name:'bandi-w19-preview',productName:'Bandi W19 Preview'}
  // 与旧试用程序并排安装，用独立标识阻止开始菜单或系统目录混淆两版。
  if(accept)info=acceptanceApp(accept)
  writeFileSync(join(appDir,'package.json'),JSON.stringify({...info,version,main:'entry.mjs'}),{flag:'wx'})
  // 环境按允许项重建。两种包都不继承工作站已配置的客户端、用户目录或认证信息。
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:root,TEMP:root,TMP:root,
    USERPROFILE:root,HOME:root,APPDATA:root,LOCALAPPDATA:root}
  return {root,profile,sample,appDir,executablePath:join(bin,binary),env,release,versions:{version,engine,dependencies,sha256}}
}

// 单独打包不启动任何程序。需要实际验证时，由 smoke:win 另建两套隔离环境、按模式启动。
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const preview=packWindows(preparePreview())
  console.log('已生成仅限隔离预检的 Windows 目录包',dirname(preview.executablePath))
}

import {createHash} from 'node:crypto'
import {lstatSync,opendirSync,realpathSync,type Dirent} from 'node:fs'
import {basename,isAbsolute,join,parse,relative,resolve,sep} from 'node:path'
import type {Candidate,DirectoryIndex,IndexedModule} from '../shared/projectIndex'

// 识别依据限定为清单名称，不能解析项目脚本、读取凭据、运行 Git 或跟随工作树的外部指针。
export const manifests:ReadonlyMap<string,string>=new Map([
  ['package.json','Node.js'],['tsconfig.json','TypeScript'],['vue.config.js','Vue'],
  ['pom.xml','Java · Maven'],['build.gradle','Gradle'],['build.gradle.kts','Gradle'],
  ['go.mod','Go'],['Cargo.toml','Rust'],['pyproject.toml','Python'],['requirements.txt','Python'],
  ['composer.json','PHP'],['Gemfile','Ruby'],['CMakeLists.txt','CMake'],['project.config.json','小程序']
])
const dependencies=/^(node_modules|bower_components|vendor|venv|__pycache__|site-packages|target|dist|build|out|coverage|bin|obj)$/i
const sensitive=/(^|[._ -])(private|secrets?|credentials?|tokens?|keys?|passwords?|id_rsa|id_ed25519|certs?|env|pem|pfx|p12|jks|keystore)($|[._ -])|密钥|凭据/i
const code=/\.(?:[mc]?[jt]sx?|vue|java|kt|py|rb|go|rs|php|cs|[ch](?:pp)?|html|css)$/i
type Budget={entries:number;folders:number}
type Scan={budget:Budget;excluded:Map<string,number>;root:Candidate;modules:Facts[]}
type Facts={dir:Candidate;path:string;marks:string[];repository:IndexedModule['repository'];stamps:string[]}

/** 对结构化元数据生成稳定版本，避免同名目录和不同检出位置共用缓存。 */
function digest(data:unknown){
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

/** 按本地绝对路径取得目录身份，供导入、文件预览与终端重验同一位置。拒绝设备、替代数据流及祖先重定向。 */
export function directory(path:string):Candidate{
  if(!isAbsolute(path)||resolve(path)===parse(path).root||
    (process.platform==='win32'&&!/^[a-z]:[\\/][^:]+$/i.test(path)))throw Error('SOURCE_CHANGED')
  const info=lstatSync(path,{bigint:true})
  // 目录改名后按原名称重建时对象身份不同。普通子项编辑不改变根身份，留给模块级版本判断。
  if(!info.isDirectory()||relative(path,realpathSync.native(path))!=='')throw Error('SOURCE_CHANGED')
  const identity=digest([path,String(info.dev),String(info.ino),String(info.birthtimeNs)])
  return {path,name:basename(path),identity}
}

/** 只核对先前签发的本机目录身份。移动、同名替换、临时不可读都不能据路径继续使用原选择。 */
export function sameDirectory(original:Candidate) {
  try {return directory(original.path).identity===original.identity}
  catch {return false}
}

/** 在剩余目录和条目预算内只枚举传入目录的一层，超限时拒绝整份结果，避免把截断预览当作完整授权。 */
export function entries(dir:Candidate,budget:Budget){
  if(--budget.folders<0)throw Error('SOURCE_LIMIT')
  if(directory(dir.path).identity!==dir.identity)throw Error('SOURCE_CHANGED')
  const stream=opendirSync(dir.path)
  const items:Dirent[]=[]
  try{
    // 流式计数限制大目录的内存开销。未勾选的目录从不在此展开。
    for(let item=stream.readSync();item;item=stream.readSync()){
      if(--budget.entries<0)throw Error('SOURCE_LIMIT')
      items.push(item)
    }
  }finally{stream.closeSync()}
  // 不依赖磁盘枚举顺序，复扫时只因数据变化产生新版本。
  return items.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
}

/** 同一个名称在索引、文件列表和差异里共用排除规则。先判断名称，避免直接请求隐藏路径时探测其存在性。 */
export function excludedName(name:string){
  if(dependencies.test(name))return '依赖或构建产物'
  if(sensitive.test(name))return '敏感项'
  if(name.startsWith('.'))return '隐藏项'
}

/** 链接和敏感项先按目录项排除。只有索引能识别 .git 标记的类型，不能据此枚举它的内容。 */
function exclusion(item:Dirent){
  if(item.isSymbolicLink())return '链接'
  const reason=excludedName(item.name)
  if(reason&&item.name!=='.git')return reason
  if(!item.isFile()&&!item.isDirectory())return '特殊文件'
}

/** 只枚举父目录下一级，连同枚举前后核实的父目录身份交给服务。候选不能授予索引权。 */
export function directorySelection(parent:string){
  try{
    const root=directory(resolveLocal(parent))
    const candidates:Candidate[]=[]
    // 直接选择依赖或隐藏目录作为父目录也不能绕过排除规则。
    for(const entry of entries(root,{entries:4096,folders:1})){
      if(!entry.isDirectory()||entry.name==='.git'||exclusion(entry))continue
      if(candidates.length>=128)throw Error('SOURCE_LIMIT')
      candidates.push(directory(join(root.path,entry.name)))
    }
    // 枚举时父目录若已替换，整批候选失效，不能留下部分授权。
    if(directory(root.path).identity!==root.identity)throw Error('SOURCE_CHANGED')
    return {root,candidates}
  }catch(error){throw failure(error)}
}

/** 不签发选择许可的只读清单仍只返回候选。父目录身份只在服务内使用，不进入页面、记录或模型。 */
export function listCandidates(parent:string):Candidate[]{
  return directorySelection(parent).candidates
}

/** 只核对此次选择在 Windows 上经过的路径。先查上级再查末级，防止旧仓被移走后沿目录联接探测替身。 */
function checkAncestors(local:string){
  let current=parse(local).root
  for(const part of local.slice(current.length).split(sep)) {
    current=join(current,part)
    const info=lstatSync(current,{throwIfNoEntry:false})
    if(!info?.isDirectory()||info.isSymbolicLink())throw Error('SOURCE_CHANGED')
  }
}

/** 拒绝相对目录和被排除的祖先。Windows 原生选择与索引重扫共用逐级检查，返回经核对的本地绝对路径。 */
export function resolveLocal(path:string){
  if(!isAbsolute(path)||(process.platform==='win32'&&!/^[a-z]:[\\/][^:]+$/i.test(path)))throw Error('SOURCE_CHANGED')
  const local=resolve(path)
  const names=local.slice(parse(local).root.length).split(sep)
  if(names.some(excludedName))throw Error('SOURCE_CHANGED')
  // 旧逻辑在 realpath 前先读取末级；上级被换成联接时，即使最终拒绝也已越过选定范围。
  if(process.platform==='win32')checkAncestors(local)
  return local
}

/** 只保留超量和来源失效两种业务原因，窗口看不到原生路径或访问错误细节。 */
function failure(error:unknown){
  return Error(error instanceof Error&&error.message==='SOURCE_LIMIT'?'SOURCE_LIMIT':'SOURCE_CHANGED')
}

/** 只取本模块相关代码和清单的文件元数据。替换、重写和移动都会使旧版本失效。 */
function fileStamp(dir:Candidate,name:string){
  const stat=lstatSync(join(dir.path,name),{bigint:true})
  if(!stat.isFile())throw Error('SOURCE_CHANGED')
  return digest([dir.identity,name,stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].map(String))
}

/** 按根目录、首层目录、嵌套清单和独立检出位置分组，更深的普通源码归入最近的上级模块。 */
function moduleOwner(scan:Scan,dir:Candidate,items:Dirent[],parent?:Facts):Facts{
  const git=items.find(item=>item.name==='.git')
  const marks=items.filter(item=>item.isFile()&&manifests.has(item.name)).map(item=>item.name)
  // 未识别的首层子目录也要可见，让用户发现没有清单的模块。
  if(parent&&parent.path!=='.'&&!git&&!marks.length)return parent
  const path=relative(scan.root.path,dir.path).split(sep).join('/')||'.'
  const repository=git?(git.isDirectory()?'Git':'Git 工作树'):'未知'
  // 工作树指针被改写时要使旧版本失效。仅检查文件元数据，不沿指针打开外部仓库。
  const stamps=git?[git.isDirectory()?directory(join(dir.path,'.git')).identity:fileStamp(dir,'.git')]:[]
  const owner:Facts={dir,path,marks,repository,stamps}
  scan.modules.push(owner)
  return owner
}

/** 限深枚举已获授权的子树，剔除敏感内容后按模块归集元数据。 */
function collect(scan:Scan,dir:Candidate,depth:number,parent?:Facts){
  if(depth>8)throw Error('SOURCE_LIMIT')
  const items=entries(dir,scan.budget).filter(item=>{
    // 排除项只保留分类计数，既可向用户解释缺项，也不会泄露名称或目标。
    const reason=exclusion(item)
    if(reason)scan.excluded.set(reason,(scan.excluded.get(reason)??0)+1)
    return !reason
  })
  const owner=moduleOwner(scan,dir,items,parent)
  for(const item of items){
    // .git 文件可能指向其他检出位置，不打开该文件，不沿指针扩展授权。
    if(item.name==='.git')continue
    if(item.isDirectory())collect(scan,directory(join(dir.path,item.name)),depth+1,owner)
    else if(manifests.has(item.name)||code.test(item.name))owner.stamps.push(fileStamp(dir,item.name))
  }
  // 扫描中途被调换的目录不能留下部分可复用的结果。
  if(directory(dir.path).identity!==dir.identity)throw Error('SOURCE_CHANGED')
}

/** 仅在元数据变化时重建模块。保留相同模块对象及索引时间，来源路径从所选目录起算。 */
function indexModule(facts:Facts,previous?:IndexedModule):IndexedModule{
  const {dir,path,repository,marks,stamps}=facts
  const version=digest([dir.identity,repository,marks,stamps])
  if(previous?.version===version)return previous
  // 仅展示可由清单名推断的栈，不能从项目名猜测语言或依赖版本。
  const stack=[...new Set(marks.map(name=>manifests.get(name)!))]
  const names=repository==='未知'?marks:[...marks,'.git']
  const sources=names.map(name=>path==='.'?name:path+'/'+name)
  return {name:dir.name,path,repository,version,updatedAt:new Date().toISOString(),
    stack:stack.length?stack:['未知'],sources:sources.length?sources:[path]}
}

/** 来自同一有效绑定的候选与可选旧档案。调用方必须先核验当前任职、范围和资源授权。 */
export function scanDirectory(candidate:Candidate,previous?:DirectoryIndex):DirectoryIndex{
  try{
    const root=directory(resolveLocal(candidate.path))
    if(root.identity!==candidate.identity||root.name!==candidate.name)throw Error('SOURCE_CHANGED')
    // 只接受当前检出位置的旧档案，不能用同名路径的缓存填补已失效的来源。
    if(previous&&previous.candidate.identity!==root.identity)throw Error('SOURCE_CHANGED')
    const scan:Scan={root,budget:{entries:4096,folders:128},excluded:new Map(),modules:[]}
    collect(scan,root,0)
    // 先重查来源，再按相对位置复用未变化的模块。删除、移走的模块不进入新索引。
    const known=new Map(previous?.modules.map(row=>[row.path,row]))
    const modules=scan.modules.map(row=>indexModule(row,known.get(row.path)))
    const excluded=Array.from(scan.excluded,([reason,count])=>reason+' × '+count)
    const version=digest([root.identity,modules.map(row=>row.version),excluded])
    // 整体未变也不推进更新时间，调用方可按版本跳过写库。
    if(previous?.version===version)return previous
    return {candidate:root,modules,excluded,version,updatedAt:new Date().toISOString()}
  }catch(error){throw failure(error)}
}

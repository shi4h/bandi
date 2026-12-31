import {createHash} from 'node:crypto'
import {closeSync,fstatSync,lstatSync,openSync,readSync,type BigIntStats} from 'node:fs'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {unsafePart} from './checkoutFiles'
import {directory,entries} from './projectIndex'

// 输入只能由主进程组装。目录、工具和复核回调均不接受窗口传递的同名字段。
export type GitInput={
  root:string,allowedRoots:string[],verify:()=>void,allow:(path:string)=>boolean,git?:string
}
export type GitScope=NonNullable<ReturnType<typeof gitScope>>

/** 分支名、索引及检出身份共同标记一次读取。摘要只用于拒绝过期结果，不能替代授权。 */
export function digest(value:string|Buffer) {
  return createHash('sha256').update(value).digest('hex')
}

/** 只认本地绝对路径，拒绝设备路径、共享盘与备用数据流。不可用的分支和元数据不猜测。 */
function local(path:string) {
  return isAbsolute(path)&&!path.startsWith('//')&&(process.platform!=='win32'||/^[a-z]:[\\/][^:]+$/i.test(path))
}

/** 兼容 Git 的相对登记与本地绝对登记。拒绝设备路径、网络路径和依赖进程当前盘符解释的半绝对路径。 */
function pointer(base:string,value:string) {
  if (!value||isAbsolute(value)&&!local(value)) throw Error('SCOPE_DENIED')
  const body=process.platform==='win32'?value.replace(/^[a-z]:[\\/]/i,''):value
  if (body.split(/[\\/]/).some(part=>part!=='.'&&part!=='..'&&unsafePart(part))) throw Error('SCOPE_DENIED')
  return resolve(base,value)
}

/** 由对象身份、大小和高精度变更时间核对元数据原件，避免只用字节数接受等长替换。 */
function fileState(stat:BigIntStats) {
  if (!stat.isFile()||stat.nlink!==1n) throw Error('SCOPE_DENIED')
  return [stat.dev,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].join('/')
}

/** Git 自行查找忽略和属性规则，显式路径过滤无法阻挡硬链接。只核对本层指定元数据，不读取规则正文。 */
export function rules(dir:string,root:boolean) {
  const names=root?['.gitignore','.gitattributes','.gitmodules']:['.gitignore','.gitattributes']
  return names.map(name=>{
    const stat=lstatSync(join(dir,name),{bigint:true,throwIfNoEntry:false})
    return stat?fileState(stat):null
  })
}

/** 只加载 Git 所需的普通文件。缺少可选索引或分支与损坏、链接及超限分别处理。 */
export function metadata(file:string,max:number,optional=false) {
  const stat=lstatSync(file,{bigint:true,throwIfNoEntry:false})
  if (!stat&&optional) return
  if (!stat) throw Error('SOURCE_UNSUPPORTED')
  const version=fileState(stat)
  if (stat.size>max) throw Error('SOURCE_LIMIT')
  // 元数据可能在检查后被替换或增长。按已核实的大小有界读取，打开后先确认同一对象，避免直接读到未知内容。
  const fd=openSync(file,'r')
  try {
    if (fileState(fstatSync(fd,{bigint:true}))!==version) throw Error('SOURCE_CHANGED')
    const bytes=Buffer.alloc(Number(stat.size))
    if (readSync(fd,bytes)!==bytes.length) throw Error('SOURCE_CHANGED')
    // 句柄和目录项均须稳定，文件仍可从旧句柄读取不能证明当前分支、索引或指针仍有效。
    if (fileState(fstatSync(fd,{bigint:true}))!==version||fileState(lstatSync(file,{bigint:true}))!==version)
      throw Error('SOURCE_CHANGED')
    return bytes
  } finally {closeSync(fd)}
}

/** 指针与 HEAD 必须为单行有效文本。换行、截断或错误解码都不能拼接为另一个路径。 */
function line(file:string) {
  const value=new TextDecoder('utf-8',{fatal:true}).decode(metadata(file,8192)).replace(/\r?\n$/,'')
  if (!value||/[\0\r\n]/.test(value)) throw Error('SOURCE_UNSUPPORTED')
  return value
}

/** 工作树指针先做纯字符串归属检查。仅允许同项目已核实主仓下的一层登记，不追踪未知主仓。 */
export function linked(input:Pick<GitInput,'root'|'allowedRoots'>,marker:string) {
  const value=line(marker)
  if (!value.startsWith('gitdir: ')) throw Error('SOURCE_UNSUPPORTED')
  const admin=pointer(input.root,value.slice(8))
  const common=dirname(dirname(admin))
  // 必须先匹配允许的根，再接触目标的元数据；禁止仅凭工作树里的反向声明扩大目录权限。
  const root=input.allowedRoots.find(path=>local(path)&&relative(join(path,'.git'),common)==='')
  if (!root||relative(join(common,'worktrees'),dirname(admin))!==''||!local(admin))
    throw Error('SCOPE_DENIED')
  for (const path of [root,common,dirname(admin),admin]) directory(path)
  // 手工伪造单向指针不会得到其他检出的索引。只接受 Git 标准的共享库与反向注册。
  if (relative(pointer(admin,line(join(admin,'gitdir'))),marker)!==''||
    relative(pointer(admin,line(join(admin,'commondir'))),common)!=='') throw Error('SCOPE_DENIED')
  return {common,admin}
}

/** 仅按 HEAD 指定的本地分支取当前对象号。拒绝转发到其他引用、越界段或平台特有路径。 */
function branchHead(common:string,ref:string) {
  const parts=ref.split('/')
  if (!ref.startsWith('refs/heads/')||/[ ~^\[]/.test(ref)||ref.includes('@{')||parts.some(part=>
    !part||unsafePart(part)||part.startsWith('.')||part.endsWith('.lock')||part.includes('..'))) throw Error('SCOPE_DENIED')
  let current=common
  // 逐层排除目录链接；尚无提交时分支目录和分支文件均可能不存在。
  for (const part of parts.slice(0,-1)) {
    current=join(current,part)
    if (!lstatSync(current,{throwIfNoEntry:false})) break
    directory(current)
  }
  const file=join(common,ref)
  if (lstatSync(file,{throwIfNoEntry:false})) return line(file)
  // 分支可能已打包。仅返回精确匹配的一条，不把其他分支或提交记录传入窗口。
  const packed=metadata(join(common,'packed-refs'),4_000_000,true)
  const lines=new TextDecoder('utf-8',{fatal:true}).decode(packed).split(/\r?\n/)
  return lines.find(text=>text.slice(text.indexOf(' ')+1)===ref)?.split(' ')[0]??null
}

/** 子进程之间可能新增替代库。只重验原对象目录及固定的跳转入口，避免为每条命令重新遍历对象。 */
export function objectStore(objects:string) {
  const {identity}=directory(objects)
  const info=join(objects,'info')
  if (!lstatSync(info,{throwIfNoEntry:false})) return identity
  directory(info)
  // 即使替代库文件只有一行或声明了无效位置，也不允许 Git 尝试打开它。
  for (const name of ['alternates','http-alternates'])
    if (lstatSync(join(info,name),{throwIfNoEntry:false})) throw Error('SCOPE_DENIED')
  return identity
}

/** Git 可直接读原对象库，但不可通过替代库、链接或共享对象跳到另一来源。只核身份与类型，限制遍历量。 */
function checkObjects(objects:string) {
  const pending=[objects]
  const budget={entries:16384,folders:259}
  while (pending.length) {
    const parent=pending.pop()!
    for (const item of entries(directory(parent),budget)) {
      // 元数据中只需普通对象、打包目录与本地索引。替代对象、链接及非常规设备一律停止。
      if (unsafePart(item.name)||item.isSymbolicLink()) throw Error('SCOPE_DENIED')
      if (item.isFile()) {
        // 硬链接在目录项中仍是普通文件。仅检查原有遍历遇到的对象，不沿链接推测另一个路径的许可。
        const stat=lstatSync(join(parent,item.name))
        if (!stat.isFile()||stat.nlink!==1) throw Error('SCOPE_DENIED')
        continue
      }
      if (parent!==objects||!item.isDirectory()||!/^(info|pack|[a-f0-9]{2})$/.test(item.name))
        throw Error('SOURCE_UNSUPPORTED')
      pending.push(join(parent,item.name))
    }
  }
}

/** 解析已绑定的独立检出。未发现标记不向祖先查找；只读取 HEAD、分支对象号与本检出的索引。 */
export function gitScope(input:GitInput) {
  input.verify()
  directory(input.root)
  const marker=join(input.root,'.git'),stat=lstatSync(marker,{throwIfNoEntry:false,bigint:true})
  if (!stat) return
  if (!stat.isFile()&&!stat.isDirectory()) throw Error('SCOPE_DENIED')
  const {common,admin}=stat.isFile()?linked(input,marker):{common:marker,admin:marker}
  if (lstatSync(join(common,'reftable'),{throwIfNoEntry:false})) throw Error('SOURCE_UNSUPPORTED')
  // 两份工作树可以共用对象、分支，不能共用当前 HEAD、索引及本地工作区身份。
  const raw=line(join(admin,'HEAD'))
  const ref=raw.startsWith('ref: ')?raw.slice(5):''
  const branch=ref?ref.slice('refs/heads/'.length):'分离头指针'
  const head=ref?branchHead(common,ref):raw
  if (head!==null&&!/^[0-9a-f]{40}$/.test(head)) throw Error('SOURCE_UNSUPPORTED')
  // 本轮明确只支持标准本地对象格式；异常或无法判定的索引不能被错标为全部新增。
  const objects=join(common,'objects')
  checkObjects(objects)
  const store=objectStore(objects)
  const index=metadata(join(admin,'index'),8_000_000,true)
  // 此处只识别检出、提交和暂存内容；根及子目录规则随获准路径一起核对，避免拆开维护两套凭据。
  const identity=digest(JSON.stringify([input.root,admin,String(stat.ino),String(stat.birthtimeNs),branch,head,
    store,index&&digest(index)]))
  return {branch,head,objects,store,index,identity}
}

/** 工具只能来自主进程已经选择的本机绝对位置；拒绝项目树内程序和经由 shell 解释的包装脚本。 */
export function executable(input:GitInput) {
  const path=input.git
  if (!path||!local(path)||process.platform==='win32'&&!/\.exe$/i.test(path)) return
  for (const root of [input.root,...input.allowedRoots]) {
    const part=relative(root,path)
    if (!isAbsolute(part)&&!part.startsWith('..'+sep)) return
  }
  if (lstatSync(path,{throwIfNoEntry:false})?.isFile()) return path
}

import {nativeWindows} from './nativeMode'
import {createHash,randomUUID} from 'node:crypto'
import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync,type BigIntStats} from 'node:fs'
import {basename,extname,join,relative,resolve} from 'node:path'
import {codeExtensions} from '../shared/local'
import {workbook,type Part} from './xlsx'
import type {Address} from './records'
import type {DatabaseSync} from 'node:sqlite'

export type Preview={id:string;name:string;version:string;parts:Part[];error?:string}
type Resource={id:string;path:string;version:string;location:string}
export type Reference=Omit<Resource,'path'>&{name:string;error?:string}
const limit=1024*1024

/** 核实宿主选择的绝对路径 path（string），返回原件元数据（BigIntStats）。拒绝链接、特殊文件和路径重定向。 */
export function sourceStat(path:string):BigIntStats {
  // Mac 的选框给出 POSIX 路径。先拒绝双斜线、点段及相对路径，再按本机规则比较真实位置。
  const local=process.platform==='darwin'
    ? path.startsWith('/')&&!path.startsWith('//')&&resolve(path)===path
    : process.platform==='win32'&&/^[a-z]:[\\/][^:]+$/i.test(path)
  if (!local) throw Error('SOURCE_CHANGED')
  const info=lstatSync(path,{bigint:true})
  if (!info.isFile() || relative(path,realpathSync.native(path))!=='') throw Error('SOURCE_CHANGED')
  return info
}

/** 读取 path（string）指定的原件，返回字节与来源版本。可选 verify（元数据核验函数）在读取前后检查同一文件句柄。 */
export function readLocalFile(path:string,verify?:(info:BigIntStats)=>void) {
  const selected=sourceStat(path)
  const fd=openSync(path,'r')
  try {
    const info=fstatSync(fd,{bigint:true})
    if (info.dev!==selected.dev || info.ino!==selected.ino) throw Error('SOURCE_CHANGED')
    // 文件展示与打开之间若发生替换，必须在读取任何正文前比对对象身份，不能只凭同名路径放行。
    verify?.(info)
    if (!info.isFile() || info.size>limit) throw Error()
    const bytes=Buffer.alloc(Number(info.size))
    // 读取前后核对句柄状态，替换为同内容新文件也视作需要重选。
    if (readSync(fd,bytes)!==bytes.length) throw Error()
    const after=fstatSync(fd,{bigint:true})
    verify?.(after)
    // 原件移走后旧句柄依然可读，必须复查当前路径，避免把旧正文展示为同名新文件的内容。
    const current=sourceStat(path)
    if (current.dev!==info.dev || current.ino!==info.ino || after.mtimeNs!==info.mtimeNs ||
        current.mtimeNs!==info.mtimeNs || current.size!==info.size) throw Error('SOURCE_CHANGED')
    const version=createHash('sha256').update([info.dev,info.ino,info.birthtimeNs,info.mtimeNs].join('/')).update(bytes).digest('hex')
    return {bytes,version}
  } finally {closeSync(fd)}
}

/** 重新打开已授权的准确版本；失败只给出文件名，不泄露绝对路径或替换后的正文。 */
export function preview(path:string,id:string=randomUUID(),expected=''):Preview {
  const base={id,name:basename(path),version:expected,parts:[]}
  try {
    const format=extname(path).toLowerCase()
    // 扩展格式只开放给实际具备源码选材能力的工作台。旧 Windows 问答保持原格式白名单。
    const code=(nativeWindows||process.platform==='darwin')&&(codeExtensions.includes(format.slice(1))||base.name==='go.mod')
    if (!['.md','.txt','.xlsx'].includes(format)&&!code)
      return {...base,error:'不支持此格式'}
    const {bytes,version}=readLocalFile(path)
    if (expected && expected!==version) return {...base,error:'资料已变化，请重新选择'}
    // UTF-8 文本以空行分段。拒绝无法解码的资料，不静默截断。
    const parts:Part[]=format==='.xlsx'?workbook(bytes):paragraphs(bytes)
    if (!parts.length || parts.length>1000) return {...base,error:'内容为空或超过 1000 段或行'}
    return {...base,version,parts}
  } catch {
    return {...base,error:'不可读，请核对位置、大小、编码或表格格式'}
  }
}

/** 空行分隔原始段落，保留段内换行和 Markdown 标记，禁止自动解析远程内容。 */
function paragraphs(bytes:Buffer) {
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  if (text.includes('\0') || text.length>120000) throw Error()
  return text.split(/\r?\n(?:[ \t]*\r?\n)+/).filter(s=>s.trim())
    .map((text,i)=>({location:'第 '+(i+1)+' 段',text}))
}

/** 选材与问答共用同一定位规则，禁止用新版本、同名资源或整份文件代替失效片段。 */
export function resolveSelection({path,id,version,location}:Resource) {
  // 预览允许首次读取不带版本，已选引用不得借此绕过真实文件的版本比对。
  if (!version) throw Error('SOURCE_CHANGED')
  const item=preview(path,id,version)
  if (item.error || item.version!==version) throw Error('SOURCE_CHANGED')
  const parts=location==='整个文件'?item.parts:item.parts.filter(p=>p.location===location)
  // 即使明确选了整份，遇到公式或不确定值也不能静默略过、转交缓存或推断其含义。
  if (!parts.length || parts.some(p=>p.uncertain)) throw Error('SOURCE_CHANGED')
  return {id,name:item.name,version,location,parts:parts.map(p=>({location:p.location,text:p.text}))}
}

/** 限定范围和聊天。只有明确引用的资源写入本地记录，未确认预览仅在当前视图有效。 */
export class Sources {
  private candidates=new Map<string,Resource>()
  /** 数据库用于核对引用归属，绝对路径始终留在本地服务。 */
  constructor(private db:DatabaseSync) {}

  /** 视图变化后丢弃待选清单，禁止旧视图继续提交。 */
  clear() {this.candidates.clear()}

  /** 读取系统选框 paths（string[]），project（boolean）表示只检查所选目录的固定说明和清单。返回 Preview[] 并暂存候选句柄。 */
  pick(paths:string[],project=false) {
    this.clear()
    if (project&&paths.length) {
      if(paths.length!==1)throw Error('INVALID_REQUEST')
      const [root]=paths
      // 不遍历子目录。每份原件仍由 preview 校验链接、实际位置、大小和版本。
      const names=['README.md','README.txt','package.json','pyproject.toml','Cargo.toml','pom.xml','go.mod','Package.swift']
      try {
        paths=names.map(name=>join(root,name)).filter(path=>lstatSync(path,{throwIfNoEntry:false})?.isFile())
      } catch {throw Error('SOURCE_CHANGED')}
      if(!paths.length)return [{id:randomUUID(),name:'项目目录',parts:[],version:'',error:'未找到项目说明或清单，请用“选择资料”指定文件。'}]
    }
    if (paths.length>8) throw Error('SOURCE_LIMIT')
    return paths.map(path=>{
      const item=preview(path)
      if (!item.error) this.candidates.set(item.id,{path,id:item.id,version:item.version,location:''})
      return item
    })
  }

  /** 只取当前聊天的引用，不按名称合并不同来源。 */
  saved(a:Address) {
    return this.db.prepare('SELECT id,path,version,location FROM sources WHERE scope=? AND chat=? ORDER BY position')
      .all(a.scopeId,a.chatId) as Resource[]
  }

  /** 重开和预览时校验真实内容，不允许新文件冒用旧位置。 */
  list(a:Address,verify:boolean):Reference[] {
    return this.saved(a).map(({path,id,version,location})=>{
      if (!verify) return {id,name:basename(path),version,location}
      const {name,error}=preview(path,id,version)
      return {id,name,version,location,error}
    })
  }

  /** 回查仅允许已选或当前视图选择器授予的资源。 */
  lookup(a:Address,id:string) {
    const resource=this.candidates.get(id)??this.saved(a).find(row=>row.id===id)
    if (!resource) throw Error('SCOPE_DENIED')
    return resource
  }

  /** 保存前复验位置，不接受渲染层传来的正文；移除失效引用不需要重新获得文件权限。 */
  prepare(a:Address,items:{id:string;location:string}[]) {
    const rows=items.map(({id,location})=>{
      const row=this.lookup(a,id)
      // 原引用可以显式保留失效状态，新增或改位置必须通过当前版本校验。
      if (row.location===location && location) return row
      resolveSelection({...row,location})
      return {...row,location}
    })
    if (new Set(rows.map(row=>row.id)).size!==rows.length) throw Error('REQUEST_CONFLICT')
    return rows
  }

  /** 在提交修订的短事务内同步整份清单，草案与聊天共用同一事实来源。 */
  replace(a:Address,rows:Resource[]) {
    this.db.prepare('DELETE FROM sources WHERE scope=? AND chat=?').run(a.scopeId,a.chatId)
    // UUID 主键扫描顺序随机，恢复后会错置首个出处。显式保存用户选取顺序，移除后连续重排。
    const insert=this.db.prepare('INSERT INTO sources VALUES(?,?,?,?,?,?,?)')
    rows.forEach((row,index)=>insert.run(a.scopeId,a.chatId,row.id,row.path,row.version,row.location,index))
    this.clear()
  }
}

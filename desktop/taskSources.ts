import {lstatSync,realpathSync} from 'node:fs'
import {basename,resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import type {Address,Records} from './records'
import {preview} from './sources'
import {checkTask,type TaskDraft} from './task'

type Version={attemptId:string;revision:number}
type Excerpt={number:number;text:string}

/** 同名文件必须按完整版本区分。多个位置共用一次重选，但同一位置不能借不同资源编号重复带入。 */
function groupSources(sources:TaskDraft['sources']) {
  const groups=new Map<string,Map<string,number>>()
  for (const [index,{name,version,location}] of sources.entries()) {
    const key=JSON.stringify([name,version])
    const positions=groups.get(key)??new Map<string,number>()
    // 保留草案顺序，不能按系统选择器顺序或原文件内出现的位置重新编号。
    if (positions.has(location)) throw Error('SOURCE_CHANGED')
    positions.set(location,index)
    groups.set(key,positions)
  }
  return groups
}

/** 核实本机常规文件且无链接。版本由共用解析器按原字节计算，这里的状态用于发现多份重选期间的替换。 */
function fileStamp(path:string) {
  if (!/^[a-z]:[\\/][^:]+$/i.test(path)) throw Error('SOURCE_CHANGED')
  const stat=lstatSync(path,{bigint:true})
  if (!stat.isFile() || stat.nlink!==1n || realpathSync.native(path).toLowerCase()!==resolve(path).toLowerCase())
    throw Error('SOURCE_CHANGED')
  // 后一份资料读取期间，先前已读的文件也可能被修改、替换或删除。
  return [stat.dev,stat.ino,stat.birthtimeNs,stat.mtimeNs,stat.ctimeNs,stat.size].join('/')
}

/** 只读当次宿主明确重选的原件，按草案位置逐项装配。未选段落和公式缓存都不得作为确定值传出。 */
function readExcerpts(sources:TaskDraft['sources'],paths:string[]):Excerpt[] {
  const groups=groupSources(sources)
  const names=new Set(sources.map(source=>source.name))
  if (paths.length!==groups.size) throw Error('SOURCE_CHANGED')
  const excerpts:Excerpt[]=[]
  const stamps=new Map<string,string>()
  for (const path of paths) {
    // 先拒绝无关文件名和重复路径。预览不经过聊天的候选区，避免覆盖或保存其他操作的路径。
    if (typeof path!=='string' || !names.has(basename(path)) || stamps.has(path)) throw Error('SOURCE_CHANGED')
    stamps.set(path,fileStamp(path))
    const file=preview(path)
    const key=JSON.stringify([file.name,file.version])
    const positions=groups.get(key)
    // 每个文件版本必须恰好匹配一次。相同文件的多个段落或工作表行共用同一份解析结果。
    if (file.error || !positions) throw Error('SOURCE_CHANGED')
    groups.delete(key)
    const parts=new Map(file.parts.map(part=>[part.location,part]))
    if (parts.size!==file.parts.length) throw Error('SOURCE_CHANGED')
    for (const [location,index] of positions) {
      // 引用仅对应一个可确定的位置，失效时不回退到整份材料或其他行。
      const part=parts.get(location)
      if (!part || part.uncertain || !part.text.trim()) throw Error('SOURCE_CHANGED')
      excerpts[index]={number:index+1,text:part.text}
    }
  }
  // 全部文件都读完再检查，任何变化都废弃整次结果，不返回部分片段。
  for (const [path,stamp] of stamps) if (fileStamp(path)!==stamp) throw Error('SOURCE_CHANGED')
  return excerpts
}

/** 对可信服务已核准的引用逐份核实原件。执行场景由调用方在事务外使用，并在读取前后复验方案和权限。 */
export function verifyOriginals(sources:TaskDraft['sources'],paths:string[]):Excerpt[] {
  if (!Array.isArray(paths) || !Array.isArray(sources)) throw Error('INVALID_REQUEST')
  if (paths.length>8) throw Error('SOURCE_LIMIT')
  try {
    return readExcerpts(sources,paths)
  } catch {
    // 文件系统异常可能包含原件路径。不得把路径、替换后的正文或解析细节交给调用方。
    throw Error('SOURCE_CHANGED')
  }
}

/** 仅供宿主用原回答和草案修订核实本次重选。文件读取不持事务，返回值只供本次使用，不保存路径或授予派发权限。 */
export function verifyTaskSources(records:Records,address:Address,version:Version,paths:string[]) {
  if (records.db.isTransaction) throw Error('INVALID_REQUEST')
  const draft=checkTask(records,address,version)
  const excerpts=verifyOriginals(draft.sources,paths)
  // 重新打开短事务复核定稿、任职和能力。编辑、取消或撤权后不能沿用读取之前的许可。
  if (!isDeepStrictEqual(checkTask(records,address,version),draft)) throw Error('REVISION_CONFLICT')
  return {draft,excerpts}
}

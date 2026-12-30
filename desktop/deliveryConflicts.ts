import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {z} from 'zod'
import type {Candidate} from '../shared/projectIndex'
import {checkedRoot,git} from './agentWorkspace'
import {redactGit} from './redaction'

export type ConflictResolver=(snapshot:string)=>Promise<string>
type Segment={id:number;file:string;before:string;upstream:string;task:string;context:string}
const response=z.strictObject({choices:z.array(z.strictObject({id:z.int().positive(),keep:z.enum(['task','upstream','manual'])})).min(1).max(24)})
const marker=/^(?:<{7}|>{7}|={7}|\|{7})/m
const invalid='冲突无法安全自动整合，请核对重叠改动。'

/** 从 isolated（临时 Git 仓库 Candidate）中读取冲突的三份已校验对象 ids（原文、上游、任务的 string[]）。
 * 只使用固定的临时文件名，返回 Git 已合并非重叠修改的 diff3 文本 Promise<string>。 */
async function mergeText(isolated:Candidate,ids:string[]) {
  const paths:string[]=[]
  for(const id of ids) {
    const text=await git(isolated,['cat-file','blob',id],true)
    if(!text.endsWith('\n')||/[\0\uFFFD]/.test(text)||marker.test(text))throw Error(invalid)
    const path=join(checkedRoot(isolated),'.git','side-'+paths.length)
    writeFileSync(path,text)
    paths.push(path)
  }
  const [ancestor,upstream,task]=paths
  try {
    return await git(isolated,['merge-file','--diff3','-p','-L','upstream','-L','base','-L','task',upstream,ancestor,task],true)
  } catch(error) {
    // merge-file 以正数退出表示冲突段数。其他错误没有可以采信的候选正文。
    const {code,stdout}=error as {code?:number;stdout?:string}
    if(typeof code!=='number'||code<1||code>24||!stdout||stdout.split('<<<<<<< upstream\n').length!==code+1)throw Error(invalid)
    return stdout
  }
}

/** 解析 reply（只读开发回复 string）。只接受本轮 segments（Segment[]）的完整无重复编号，返回各段保留的原文 string[]。 */
function choose(reply:string,segments:Segment[]) {
  const raw=reply.trim().replace(/^```json\s*([\s\S]*?)\s*```$/i,'$1')
  let result:z.infer<typeof response>
  try {result=response.parse(JSON.parse(raw))}catch {throw Error(invalid)}
  const choices=new Map(result.choices.map(item=>[item.id,item.keep]))
  if(choices.size!==segments.length||result.choices.length!==segments.length)throw Error(invalid)
  return segments.map(segment=>{
    const keep=choices.get(segment.id)
    if(!keep)throw Error(invalid)
    if(keep==='manual')throw Error('冲突需要确定业务逻辑：'+segment.file+' 第 '+segment.id+' 段，请说明要保留的行为。')
    return segment[keep]
  })
}

/** 复核 text（合并正文 string）在选边后遗留的跨段引用。chosen（string）是采用的片段，
 * omitted（string）是被替换的上游片段，original 和 task 分别是开发前后正文。返回修正后的候选 string。
 * 仅恢复任务曾使用的纯类型导入，以及清理唯一赋值随冲突段移除、仅剩声明与取消调用的定时器。 */
function reconcileReferences(text:string,chosen:string,omitted:string,original:string,task:string) {
  const lines=new Set(task.split('\n'))
  const imports=original.match(/^import type \{ [A-Za-z_]\w* \} from ['"][^'"\n]+['"];$/gm)??[]
  for(const line of imports) {
    const name=line.split(' ')[3]
    if(lines.has(line)&&new RegExp(':\\s*'+name+'\\b').test(chosen)&&!new RegExp('^import .*\\b'+name+'\\b','m').test(text))
      text=line+'\n'+text
  }
  for(const match of omitted.matchAll(/^\s*([A-Za-z_]\w*)\s*=\s*(?:window\.)?set(Timeout|Interval)\(/gm)) {
    const [,name,kind]=match
    const symbol=new RegExp('\\b'+name+'\\b','g')
    if(original.match(symbol)||task.match(symbol)||text.match(symbol)?.length!==2)continue
    const declaration=new RegExp('^[ \\t]*let '+name+': number;\\r?\\n','m')
    const cleanup=new RegExp('^[ \\t]*(?:window\\.)?clear'+kind+'\\('+name+'\\);\\r?\\n','m')
    if(declaration.test(text)&&cleanup.test(text))text=text.replace(declaration,'').replace(cleanup,'')
  }
  return text
}

/** 限定在 isolated（临时 Candidate）内解决 repository（相对仓库名 string）的普通文本冲突。
 * pending 为已反向验证的任务变更数组，resolve（可选 ConflictResolver）仅对本轮快照做选择。返回 Promise<void>。 */
export async function resolveConflicts(isolated:Candidate,repository:string,pending:{path:string;before:string;blob:string}[],resolve?:ConflictResolver) {
  if(!resolve)throw Error(invalid)
  const unmerged=await git(isolated,['ls-files','--unmerged','-z'])
  const entries=unmerged.split('\0').filter(Boolean)
  if(!entries.length||entries.length%3||entries.length>36)throw Error(invalid)
  const segments:Segment[]=[]
  const files=new Map<string,(string|Segment)[]>()

  for(let i=0;i<entries.length;i+=3) {
    const stages=entries.slice(i,i+3).map(entry=>/^100644 ([0-9a-f]{40}) ([123])\t(.+)$/.exec(entry))
    const file=stages[0]?.[3]
    const change=pending.find(row=>row.path===file)
    if(!file||!change||files.has(file)||stages.some((row,index)=>!row||row[3]!==file||Number(row[2])!==index+1)||
      stages[0]?.[1]!==change.before||stages[2]?.[1]!==change.blob)throw Error(invalid)
    const merged=await mergeText(isolated,stages.map(row=>row![1]))
    if(redactGit(merged)!==merged)throw Error(invalid)
    const parts:(string|Segment)[]=[]
    let start=0
    for(const match of merged.matchAll(/^<<<<<<< upstream\n([\s\S]*?)^\|{7} base\n([\s\S]*?)^=======\n([\s\S]*?)^>>>>>>> task\n/gm)) {
      const prefix=merged.slice(start,match.index)
      start=match.index+match[0].length
      // 同一位置独立追加不同标题的 Markdown 章节时，完整保留两段，避免覆盖已有迁移说明。
      if(file.endsWith('.md')&&!match[2]&&/^## [^\n]+\n\n/.test(match[1])&&/^## [^\n]+\n\n/.test(match[3])&&
        match[1].split('\n',1)[0]!==match[3].split('\n',1)[0]&&match[1].endsWith('\n\n')&&match[3].endsWith('\n\n')) {
        parts.push(prefix,match[1],match[3])
        continue
      }
      const segment={id:segments.length+1,file,upstream:match[1],before:match[2],task:match[3],context:prefix.slice(-280)}
      for(const value of [segment.before,segment.upstream,segment.task,segment.context]) {
        if(redactGit(value)!==value||value.includes('[已隐藏]'))throw Error(invalid)
      }
      segments.push(segment)
      parts.push(prefix,segment)
    }
    parts.push(merged.slice(start))
    if(parts.length===1)throw Error(invalid)
    files.set(file,parts)
  }
  const snapshot=JSON.stringify({repository,segments})
  if(segments.length>24||snapshot.length>32000||redactGit(snapshot)!==snapshot)throw Error(invalid)
  const selected=segments.length?choose(await resolve(snapshot),segments):[]
  for(const [file,parts] of files) {
    const picked=parts.map(part=>typeof part==='string'?part:selected[part.id-1])
    let text=picked.join('')
    if(/\.(?:tsx?|vue)$/.test(file)) {
      const change=pending.find(row=>row.path===file)!
      const applied=segments.filter(row=>row.file===file&&selected[row.id-1]===row.task)
      const [original,task]=await Promise.all([change.before,change.blob].map(id=>git(isolated,['cat-file','blob',id],true)))
      text=reconcileReferences(text,applied.map(row=>row.task).join('\n'),applied.map(row=>row.upstream).join('\n'),original,task)
    }
    if(!text.trim()||marker.test(text))throw Error(invalid)
    const path=join(checkedRoot(isolated),'.git','resolved')
    writeFileSync(path,text)
    const blob=await git(isolated,['hash-object','--no-filters','-w','--',path])
    await git(isolated,['update-index','--add','--cacheinfo','100644,'+blob+','+file])
  }
  if(await git(isolated,['ls-files','--unmerged']))throw Error(invalid)
  await git(isolated,['diff','--cached','--check'])
}

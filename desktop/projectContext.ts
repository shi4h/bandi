import {basename} from 'node:path'
import type {Candidate} from '../shared/projectIndex'
import {checkoutEntries,readCheckoutTextSync} from './checkoutFiles'
import {directory} from './projectIndex'
import {redactReference} from './redaction'

const manifest=/^(?:readme(?:\.(?:md|txt|rst))?|package\.json|pyproject\.toml|cargo\.toml|pom\.xml|go\.mod|build\.gradle(?:\.kts)?|requirements\.txt|composer\.json|package\.swift)$/i
const source=/\.(?:[cm]?[jt]sx?|vue|svelte|swift|kt|java|py|rb|go|rs|php|cs|[ch](?:pp)?|html|css|scss|md|rst)$/i
const entry=/^(?:main|app|index|server|cli|__main__|lib|program|.*Application)\./i
const skip=/(?:^|\/)(?:release|logs?|cache|generated|fixtures?|[^/]+\.app)(?:\/|$)|(?:\.min|\.bundle)\.[jt]s$|(?:^|\/)(?:config|settings|auth|credentials|secrets?)\./i

/** 核实 root（Candidate，系统选框保存的目录身份）。路径被替换、失效或不可读时终止本次问答。 */
function verifyRoot(root:Candidate) {
  try {
    if(directory(root.path).identity===root.identity)return
  } catch { /* 原始系统错误可能包含用户路径。 */ }
  throw Error('PROJECT_CHANGED')
}

/** 在 root（Candidate，已关联目录）内只读枚举，返回首层目录及可选文件相对路径。
 * 先列出浅层文件，限制深度和条目数。切换项目时只向窗口提供文件名。 */
export function projectCatalog(root:Candidate) {
  verifyRoot(root)
  const queue=[''],folders:string[]=[],paths:string[]=[]
  let remaining=1200
  for(let i=0;i<queue.length&&i<40&&remaining>0;i++) {
    const folder=queue[i]
    let rows
    try {rows=checkoutEntries(root.path,folder).entries}
    catch {
      if(!folder)throw Error('PROJECT_CHANGED')
      continue
    }
    for(const {kind,path,name} of rows) {
      if(--remaining<0)break
      if(skip.test(path))continue
      if(kind==='folder') {
        if(!folder)folders.push(name+'/')
        if(path.split('/').length<8)queue.push(path)
        continue
      }
      if(kind==='file'&&(source.test(name)||manifest.test(name)))paths.push(path)
    }
  }
  verifyRoot(root)
  return {folders,paths}
}

/** 在 root（Candidate）内按 question（string，当前问题）提取有限的目录和 UTF-8 选段。
 * purpose（用途）区分本机问答原文复验与跨项目参考。返回项目名、相对路径清单及带起始行号的片段。 */
export function projectContext(root:Candidate,question:string,purpose:'question'|'reference'='question') {
  const {folders,paths}=projectCatalog(root)
  const query=question.replaceAll(root.path+'/','')
  const candidates=new Map<string,number>()
  // 单独提交根目录文件名时也需核实原件，防止隐藏或已删除的目标被其他说明替代。
  const target=query.trim()
  if(/^[\w.-]+$/.test(target)&&(source.test(target)||manifest.test(target))) {
    if(skip.test(target))throw Error('PROJECT_FILE')
    candidates.set(target,100)
  }
  // 明确点名的深层文件可以超出目录预览深度。仍由检出读取器逐段检查，禁止越界和链接。
  const terms=query.replace(/(?:[\w.-]+\/)+[\w.-]+\.[a-z0-9]+/gi,path=>{
    if(candidates.size<8&&!skip.test(path)&&(source.test(path)||manifest.test(basename(path))))candidates.set(path,100)
    return ' '
  })
  // 去掉已匹配路径和扩展名，防止提到一个 .tsx 文件就把同类文件全部排到入口之前。
  const words=terms.toLowerCase().replace(/\.[a-z0-9]+/g,'').match(/[a-z_][a-z0-9_-]{2,}/g)?.slice(0,16)??[]
  for(const path of paths) {
    if(candidates.has(path))continue
    const name=basename(path)
    let priority=0
    if(query.includes(path)||terms.includes(name))priority=90
    else if(!path.includes('/')&&manifest.test(name))priority=80
    else if(words.some(word=>name.toLowerCase().includes(word)))priority=70
    else if(entry.test(name))priority=40
    else if(manifest.test(name)&&!/^readme/i.test(name))priority=30
    else if(/^(src|app|desktop|lib)\//.test(path))priority=10
    candidates.set(path,priority)
  }
  const ranked=[...candidates].sort((a,b)=>b[1]-a[1])
  const files:{path:string;line:number;text:string;partial:boolean}[]=[]
  // 控制单题开销。清单只包含实际枚举到的名称，正文按匹配位置截取，模型可据此区分片段与全文件。
  let budget=32000
  for(const [path,priority] of ranked.slice(0,24)) {
    if(files.length>=8||budget<=0)break
    // 已有项目说明和源码时，不继续补入只按字母顺序排在前面的无关文件。
    if(priority<=10&&files.some(file=>source.test(file.path)&&!manifest.test(basename(file.path))))break
    let text
    try {text=readCheckoutTextSync(root.path,path).text}
    catch {
      // 文件名可以先于内容出现在列表中。点名的文件被删除、过大或非文本时，禁止悄悄改发其他文件。
      if(priority>=90)throw Error('PROJECT_FILE')
      continue
    }
    if(priority>=90&&!text.trim())throw Error('PROJECT_FILE')
    if(!text.trim())continue
    // 参考资料必须在截取和 JSON 转义前识别完整凭据，避免选段只包含无法再次识别的凭据主体。
    if(purpose==='reference')text=redactReference(text)
    const limit=Math.min(budget,priority>=90?12000:5000)
    const lower=text.toLowerCase()
    const term=words.find(word=>!path.toLowerCase().includes(word)&&lower.includes(word))
    const match=term?lower.indexOf(term):0
    const start=Math.max(0,Math.min(text.length-limit,match-1000))
    const excerpt=text.slice(start,start+limit)
    files.push({path,line:text.slice(0,start).split('\n').length,text:excerpt,partial:excerpt.length<text.length})
    budget-=excerpt.length
  }
  verifyRoot(root)
  if(!files.length)throw Error('PROJECT_EMPTY')
  return {name:root.name,structure:[...folders,...paths].slice(0,120),files}
}

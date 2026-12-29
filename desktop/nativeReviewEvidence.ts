import {lstatSync} from 'node:fs'
import {basename,join} from 'node:path'
import {containsWindowsPath} from '../shared/agent'
import type {Candidate} from '../shared/projectIndex'
import {permittedPath,readCheckoutTextSync} from './checkoutFiles'
import {checkoutDiff,checkoutStatus,type GitInput} from './checkoutGit'
import {checkedProject,localGit} from './nativeCheckout'
import {projectCatalog,projectContext} from './projectContext'
import {manifests} from './projectIndex'

const excluded=new Set([...manifests.keys(),'package.swift'].map(name=>name.toLowerCase()))
const settings=/(?:^|[./_-])(?:configs?|settings?|history|sessions?|auth|cookies?|credentials?|secrets?)(?:[./_-]|$)|配置|凭据|会话记录/i
const sensitive=/(?:api[ _-]?key|(?:access|refresh|id)[ _-]?token|password|passwd|secret|credentials?|authorization|bearer\s+|(?:token|cookie|密钥|口令|密码)["']?\s*[:=]|private[ _-]?key|(?:sk-|gh[pousr]_|github_pat_|AKIA)[a-z0-9_-]{8,}|:\/\/[^/\s]+@)/i
const unsafe=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]|\.\.[/\\]|(?:^|[\s'"(/])(?:\.git|\.env|\.ssh|\.codex)(?:[/\\.\s'"]|$)/i

/** 对 text 正文、提问、相对名和两个基准的增删行执行同一检查。疑似凭据或路径抛固定码，不能删改后冒充完整材料。 */
export function safeText(text:string):void {
  if(unsafe.test(text)||containsWindowsPath(text)||sensitive.test(text))throw Error('REVIEW_PRIVATE')
}

/** 从 question 识别本次明确点名的相对文件，只能缩小已有 paths 的范围。空集合表示未点名，歧义或缺件必须中止。 */
function namedFiles(root:Candidate,question:string,paths:string[]) {
  const selected=new Set<string>()
  // 选材器只接受正斜杠。错用反斜杠时不能抛弃前半段目录，改用另一个目录里的同名文件。
  if(question.includes('\\'))throw Error('REVIEW_SELECTION')
  // 文件名含空格时仅接受目录中逐字出现的路径。先取最长匹配，不让后半个文件名扩大本次范围。
  let remaining=question
  for(const path of paths.filter(name=>/\s/.test(name)).sort((a,b)=>b.length-a.length)) {
    if(!remaining.includes(path))continue
    const prefix=remaining.slice(0,remaining.indexOf(path))
    if(/[\w$./-]$/.test(prefix))throw Error('REVIEW_SELECTION')
    selected.add(path)
    remaining=remaining.replaceAll(path,' ')
  }
  // 用户把数组拼接函数写在要求里时，已闭合括号后的 .join(...) 曾被当成缺失文件。
  // 只移除紧随表达式的成员调用，且必须另有明确文件，不允许因此把未点名的目录整批交出。
  const cleaned=remaining.replace(/(?<=[\])])\.[a-z_$][\w$]*(?=\s*\()/gi,' ')
  const memberCall=cleaned!==remaining
  remaining=cleaned
  // 中文名称或缺失的点名项也必须阻止退回整个项目。只写文件名时须查同一目录清单，拒绝跨目录同名歧义。
  const explicit=remaining.match(/(?<![\p{L}\p{N}_$./-])[\p{L}\p{N}_$./-]*(?:\.[a-z][a-z0-9]*|\bREADME\b(?!\.))/giu)??[]
  if(explicit.length>32||memberCall&&!explicit.length&&!selected.size)throw Error('REVIEW_SELECTION')
  if(!explicit.length)return selected
  const catalog=[...new Set([...projectCatalog(root).paths,...paths])]
  for(const term of new Set(explicit)) {
    // 中文指令可与名称紧挨；不允许前面还有其他路径、英文或数字时仅按尾部名称猜测。
    const matches=catalog.filter(path=>{
      const name=term.includes('/')?path:basename(path)
      return term===name||term.endsWith(name)&&/^\p{Script=Han}+$/u.test(term.slice(0,-name.length))
    })
    if(matches.length!==1||!paths.includes(matches[0]))throw Error('REVIEW_SELECTION')
    selected.add(matches[0])
  }
  return selected
}

/** 采用项目问答同一批次的选材排序和长度限制。逐个回读完整原件，返回公开片段及仅留在内存的原件版本。 */
function originals(root:Candidate,question:string) {
  const {files}=projectContext(root,question)
  const named=namedFiles(root,question,files.map(file=>file.path))
  const rows=new Map<string,{path:string,line:number,text:string,partial:false}>(),versions=new Map<string,string>()
  for(const {path,line,text,partial} of files) {
    if(named.size&&!named.has(path))continue
    // 技术栈识别时选中的依赖清单和配置不能随审核发送；明确点名这类文件也不能换成其他内容。
    if(excluded.has(basename(path).toLowerCase())||settings.test(path))continue
    const actual=readCheckoutTextSync(root.path,path)
    if(partial||line!==1||text!==actual.text)throw Error('REVIEW_PARTIAL')
    // 不返回项目名、目录清单或文件身份。片段来自受限原件，行号只表示该文件中的起始位置。
    safeText(path)
    safeText(text)
    rows.set(path,{path,line,text,partial:false})
    versions.set(path,actual.version)
  }
  if(!rows.size||named.size&&named.size!==rows.size)throw Error('REVIEW_SELECTION')
  return {rows,versions}
}

/** 开发提议和独立复核用同一选材边界。返回完整相对路径和正文，避免关闭命令工具后用不可见的额外文件补上下文。 */
export function deliveryFiles(root:Candidate,question:string) {
  safeText(question)
  checkedProject(root.path,root.identity)
  const rows=[...originals(root,question).rows.values()]
  checkedProject(root.path,root.identity)
  return rows
}

/** 固定独立检出及本层 HEAD、索引的物理版本。只取属性，禁止沿工作树指针或链接查询其他位置。 */
function repository(root:Candidate) {
  const marker=join(root.path,'.git'),dir=lstatSync(marker,{bigint:true,throwIfNoEntry:false})
  if(!dir)return ''
  if(!dir.isDirectory()||dir.isSymbolicLink())throw Error('REVIEW_ROOT')
  // Git 状态已绑定分支、对象和索引内容；额外拒绝同内容原位替换，以免将新检出误认成上一次的授权原件。
  const identity=[dir.dev,dir.ino,dir.birthtimeNs]
  for(const name of ['HEAD','index']) {
    const stat=lstatSync(join(marker,name),{bigint:true,throwIfNoEntry:false})
    if(!stat&&name==='index')continue
    if(!stat?.isFile()||stat.nlink!==1n)throw Error('REVIEW_ROOT')
    identity.push(stat.dev,stat.ino,stat.birthtimeNs,stat.ctimeNs,stat.mtimeNs,stat.size)
  }
  return identity.join('/')
}

/** 只绑定本次已登记 root 及本机已发现的 Git。无独立仓库时不查工具，已存在但不可核实则不能视为无仓。 */
function bind(root:Candidate):GitInput {
  checkedProject(root.path,root.identity)
  const identity=repository(root),tool=identity?localGit():undefined
  return {root:root.path,allowedRoots:[],git:tool?.git,allow:path=>permittedPath(root.path,path),verify:()=>{
    checkedProject(root.path,root.identity)
    if(repository(root)!==identity)throw Error('REVIEW_ROOT')
    tool?.verifyGit()
  }}
}

/** 在已核实的单文件差异中仅保留范围、上下文及增删行。文件头、索引摘要和函数标题可能带有元数据，均不投递。 */
function hunks(patch:string) {
  if(!patch.endsWith('\n')||patch.length>65536)throw Error('REVIEW_PATCH')
  const lines=patch.slice(0,-1).split('\n'),start=lines.findIndex(line=>line.startsWith('@@ '))
  if(start<3||!lines[start-2].startsWith('--- ')||!lines[start-1].startsWith('+++ '))throw Error('REVIEW_PATCH')
  const output:string[]=[]
  let old=0,next=0
  for(const line of lines.slice(start)) {
    const header=/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if(header) {
      // 每段均须满足原始行数，不能将截断、异常文本或单纯权限变化报告为完整差异。
      if(old||next)throw Error('REVIEW_PATCH')
      old=Number(header[1]??1)
      next=Number(header[2]??1)
      output.push(header[0])
      continue
    }
    // 原生末行无换行提示保留语义；任何其他格式均不猜测。分行去掉操作符再查路径，避免前置加减号绕过检查。
    if(line!=='\\ No newline at end of file') {
      if(!/^[ +\-]/.test(line))throw Error('REVIEW_PATCH')
      if(line[0]!=='+')old--
      if(line[0]!=='-')next--
      safeText(line.slice(1))
    }
    output.push(line)
  }
  if(old||next)throw Error('REVIEW_PATCH')
  return output.join('\n')+'\n'
}

/** 根据状态列校验对应原始 patch。未跟踪项必须和当前完整正文 body 逐字一致，空列不能由读取失败补齐。 */
function layer(state:string,patch:string|undefined,body:string) {
  if(!state&&patch===undefined)return ''
  if(!patch||!['M','A','?'].includes(state))throw Error('REVIEW_PATCH')
  if(state!=='?')return hunks(patch)
  if(patch!==body.replace(/(^|\n)(?!$)/g,'$1+'))throw Error('REVIEW_PATCH')
  return patch
}

/** 只对获准普通文件查两层变更。先校验所有命中均属本次选材，再逐一取差异，避免在失败前读到越界正文。 */
async function snapshot(root:Candidate,question:string,input:GitInput) {
  input.verify()
  const {rows,versions}=originals(root,question),status=await checkoutStatus(input)
  if(status.state==='unavailable'||status.changes.some(row=>!rows.has(row.path)))throw Error('REVIEW_GIT')
  const changes=[]
  for(const {path,staged,unstaged} of status.changes) {
    const patch=await checkoutDiff(input,path,status.stamp)
    if(patch.path!==path||patch.stamp!==status.stamp||patch.reason||patch.binary)throw Error('REVIEW_PATCH')
    // 两列均为现场核对结果，不能据此断言是本轮产生的改动。历史、原分支及检出元数据一律留在本机。
    const body=rows.get(path)!.text
    changes.push({path,staged:layer(staged,patch.staged,body),unstaged:layer(unstaged,patch.unstaged,body)})
  }
  // Git 的异步读取可能跨越文件修改。最后同步重验原件和物理绑定，再整批限制体积，不截断发送。
  input.verify()
  for(const [path,version] of versions) {
    // 读取结果是含正文的版本，第三个参数却是目录清单的元数据指纹。二者不可混传，否则连未变原件也会拒绝。
    const again=readCheckoutTextSync(root.path,path)
    if(again.version!==version||again.text!==rows.get(path)!.text)throw Error('REVIEW_FILE')
  }
  const materials=JSON.stringify({files:[...rows.values()],git:status.state==='ready',changes})
  if(Buffer.byteLength(materials)>65536)throw Error('REVIEW_LIMIT')
  return {materials,files:[...rows.keys()],identity:JSON.stringify([status.stamp,[...versions]])}
}

/** 为调用方登记的 root 和本次 question 生成独立文本复核材料。调用方另验聊天授权；current 在投递和签收前重算，失效后不能复用。 */
export async function reviewEvidence(root:Candidate,question:string) {
  try {
    safeText(question)
    const bound={...root},input=bind(bound),original=await snapshot(bound,question,input)
    let valid=true
    // 客户端只拿到 materials，不可通过修改返回的文件名、重用同一路径或恢复旧内容重获本轮许可。
    return {materials:original.materials,files:[...original.files],current:async()=>{
      if(!valid)return false
      try {
        const latest=await snapshot(bound,question,input)
        valid=valid&&latest.identity===original.identity&&latest.materials===original.materials
      } catch {valid=false}
      return valid
    }}
  } catch {
    // 文件系统及 Git 错误可能含私人路径；调用方只能展示固定失败原因，不得降级成空白复核。
    throw Error('未能核实本次复核的完整文件和变更，请检查所选文件及项目范围。')
  }
}

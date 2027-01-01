import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {lstatSync} from 'node:fs'
import {join} from 'node:path'
import {promisify} from 'node:util'
import type {Candidate} from '../shared/projectIndex'
import type {AgentCommand,GitCommitRepoResult,GitCommitResult,GitFileChange,GitInspectResult,GitRepoSummary} from '../shared/agent'
import {checkedRoot,git,gitProject} from './agentWorkspace'
import {workbenchGit} from './workbenchGit'
import {digest} from './checkoutGitScope'
import {pendingDelivery,type CommitIntent,type DeliveryJournal} from './deliveryJournal'
import type {EditionFile,WorkbenchEdition} from '../shared/workbenchDelivery'
import {deliveryBaseObjects,deliveryIdentity} from './deliveryEvidence'
import {deliveryMetadata} from './deliveryPreparation'
import {unsafePart} from './checkoutFiles'
import {directory,entries,excludedName} from './projectIndex'
import {redactSecrets} from './redaction'

const execute=promisify(execFile)

/** 允许用于提交清单的相对路径校验：拒绝上级越界、软硬链、.git 内部和敏感文件；允许 .scratch 供用户显式决定。 */
function safeCommitPath(repoRoot:string,path:string):boolean {
  if(!path||path.length>4096||path.startsWith('/')||path.includes('\\'))return false
  const parts=path.split('/')
  if(parts.some(part=>!part||part==='.'||part==='..'||unsafePart(part)||(excludedName(part)&&part!=='.scratch')))return false
  let current=repoRoot
  for(let i=0;i<parts.length;i++) {
    current=join(current,parts[i])
    const info=lstatSync(current,{bigint:true,throwIfNoEntry:false})
    if(!info)return i===parts.length-1
    if(info.isSymbolicLink())return false
    if(i<parts.length-1&&!info.isDirectory())return false
    if(i===parts.length-1&&(!info.isFile()||info.nlink!==1n))return false
  }
  return true
}

/** 扫描项目根或多仓工作区下的全部受信 Git 仓库，返回 {repo, candidate}[]。 */
export function discoverGitRepos(root:Candidate):{repo:string;candidate:Candidate}[] {
  const base=checkedRoot(root)
  if(gitProject(root))return [{repo:'.',candidate:root}]
  const found:{repo:string;candidate:Candidate}[]=[]
  for(const entry of entries(root,{entries:4096,folders:1})) {
    if(!entry.isDirectory()||entry.isSymbolicLink()||excludedName(entry.name)||unsafePart(entry.name))continue
    const childPath=join(base,entry.name)
    if(!lstatSync(join(childPath,'.git'),{throwIfNoEntry:false}))continue
    try {found.push({repo:entry.name,candidate:directory(childPath)})}catch { /* 跳过不可读子目录 */ }
  }
  return found.sort((a,b)=>a.repo.localeCompare(b.repo))
}

/** 在 root（已核实的 Candidate）执行宿主生成的 args（string[]），timeout 为毫秒数，返回 Git 标准输出。
 * 开发启动器使用临时 HOME。仅将宿主核实的 home（可选 string）交给 Git 自行加载用户身份与凭据。 */
async function deliveryGit(root:Candidate,home:string|undefined,args:string[],timeout=30000,action?:string,
  launch?:{paths:string[];authorize:()=>void}) {
  const cwd=checkedRoot(root)
  if(!lstatSync(join(cwd,'.git'),{throwIfNoEntry:false}))throw Error('目标不是有效的 Git 仓库。')
  const tool=workbenchGit(true,home)
  if(launch)args=[...args,'--pathspec-from-file=-','--pathspec-file-nul']
  const running=execute(tool.file,['--no-optional-locks','--literal-pathspecs','-c','color.ui=false','-c','user.useConfigOnly=true',...args],{
    cwd,windowsHide:true,timeout,maxBuffer:2*1024*1024,
    env:{...tool.env,GIT_TERMINAL_PROMPT:'0',LC_ALL:'C',GIT_REFLOG_ACTION:action}
  })
  // Git 已拉起，首个写命令仍须从 stdin 取得清单。宿主在许可消费前退出时，
  // 空输入下 add -N 不选择文件，commit --only 拒绝提交无关暂存项。
  let brokenPipe=false
  if(launch) {
    const child=running.child
    const input=child.stdin
    try {
      if(!child.pid||!input)throw Error('Git 未启动，请重新核实提交。')
      input.once('error',()=>{brokenPipe=true})
      tool.verify()
      checkedRoot(root)
      launch.authorize()
      input.end(launch.paths.join('\0')+'\0')
    } catch(error) {
      input?.destroy()
      await running.catch(()=>undefined)
      throw error
    }
  }
  const {stdout}=await running.finally(()=>{
    if(brokenPipe)throw Error('Git 文件清单传输中断，请核实本地历史。')
  })
  tool.verify()
  checkedRoot(root)
  return stdout.trimEnd()
}

/** 只认一笔普通提交。跟踪引用偏离直接父提交时只允许查回执，绝不据此回推。 */
async function pendingCommit(candidate:Candidate,checkout:Checkout):Promise<GitRepoSummary['pendingPush']> {
  const range=await git(candidate,['rev-list','-1','--parents',checkout.head]).catch(()=>'')
  const [head,parent,...extra]=range.split(/\s+/)
  if(!parent||extra.length||head!==checkout.head)return
  const verifyOnly=checkout.upstreamHead!==parent
  const raw=await git(candidate,['diff','--no-renames','--name-only','-z',parent,head,'--'],true).catch(()=>'')
  const paths=raw.split('\0').filter(Boolean)
  if(paths.length)return verifyOnly?{head,paths,verifyOnly}:{head,paths}
}

const stale='任务、仓库、分支、上游或文件已变化，请重新扫描后确认。'

/** 复用交付核验的工作树和对象库身份。未产生首笔提交的分支以空 HEAD 单独标记。 */
async function checkoutVersion(candidate:Candidate,main?:Candidate,home?:string) {
  const {metadata,objects}=await deliveryMetadata(candidate,main)
  const ref=await git(candidate,['symbolic-ref','HEAD']).catch(()=>'')
  if(!ref.startsWith('refs/heads/'))throw Error('请先切换到本地分支，再重新扫描。')
  const branch=ref.slice('refs/heads/'.length)
  const refs=await git(candidate,['for-each-ref','--format=%(refname)%00%(objectname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',ref])
  const current=refs.split('\n').find(row=>row.startsWith(ref+'\0'))
  const [,head='',tracking='',remote='',target='']=current?.split('\0')??[]
  const upstreamHead=tracking?await git(candidate,['rev-parse','--verify',tracking]).catch(()=>''):''
  const destination=remote?await deliveryGit(candidate,home,['remote','get-url','--push','--all','--',remote]).catch(()=>''):''
  const identity=digest(JSON.stringify([candidate.identity,metadata.identity,objects.identity,ref,tracking,remote,target,destination]))
  return {identity,material:deliveryIdentity(candidate,objects.identity),metadata,branch,head,tracking,upstreamHead,remote,target,
    destination:/[\r\n]/.test(destination)?'':destination}
}

type Checkout=Awaited<ReturnType<typeof checkoutVersion>>
type FileVersion={stamp:string;object:string}
type PreviewRepo={checkout:Checkout;versions:Map<string,FileVersion>;pendingPush?:GitRepoSummary['pendingPush'];retryPrepared?:boolean}
type DeliveryContext={home?:string;journal:ReturnType<DeliveryJournal['quick']>;main?:Candidate;verify:()=>void;edition?:WorkbenchEdition}
export type GitPreview=DeliveryContext&{id:string;repos:Map<string,PreviewRepo>}

/** 按原始字节核对内容，不运行过滤器。索引只绑定本次涉及的路径，其他暂存文件可独立变化。 */
async function fileVersions(candidate:Candidate,paths:string[]) {
  const root=checkedRoot(candidate)
  const versions=new Map<string,FileVersion>()
  for(let i=0;i<paths.length;i+=100) {
    const batch=paths.slice(i,i+100)
    const existing=batch.filter(path=>{
      if(!safeCommitPath(root,path))throw Error(stale)
      return lstatSync(join(root,path),{throwIfNoEntry:false})
    })
    const index=new Map<string,string>()
    const raw=await git(candidate,['--literal-pathspecs','ls-files','--stage','-z','--',...batch],true)
    for(const row of raw.split('\0')) {
      const tab=row.indexOf('\t')
      if(tab>0)index.set(row.slice(tab+1),row.slice(0,tab))
    }
    const hashes=existing.length?(await git(candidate,['hash-object','--no-filters','--',...existing])).split('\n'):[]
    if(hashes.length!==existing.length)throw Error(stale)
    const blobs=new Map(existing.map((path,n)=>[path,hashes[n]]))
    for(const path of batch) {
      const info=lstatSync(join(root,path),{bigint:true,throwIfNoEntry:false})
      if(!!info!==blobs.has(path))throw Error(stale)
      const object=info?((info.mode&0o111n)?'100755 ':'100644 ')+blobs.get(path):''
      const stamp=digest([path,index.get(path),object,info?.dev,info?.ino,info?.mtimeNs,info?.ctimeNs].join('/'))
      versions.set(path,{stamp,object})
    }
  }
  return versions
}

/** 返修的 before 可指向上版，Git 的写前对象始终取自意图所绑定的父提交。 */
async function verifyEditionFiles(candidate:Candidate,checkout:Checkout,parent:string,files:EditionFile[],objects:Map<string,string>) {
  const invalid=Error('请按仓库提交已签收版本的完整文件，核对分支、基线与文件内容。')
  if(!parent||!files.length||files.length!==objects.size||new Set(files.map(file=>file.path)).size!==objects.size||
    files.some(file=>file.identity!==checkout.material||
    file.branch!==checkout.branch||file.head!==parent||objects.get(file.path)!=='100644 '+file.after))throw invalid
  const original=await deliveryBaseObjects(candidate,parent,[...objects.keys()])
  if(files.some(file=>(file.headBefore??file.before)!==(original.get(file.path)??'')))throw invalid
}

async function verifyPreview(preview:GitPreview,repo:string,candidate:Candidate,paths:string[]) {
  const saved=preview.repos.get(repo)
  if(!saved||paths.some(path=>!saved.versions.has(path)))throw Error(stale)
  const current=await checkoutVersion(candidate,preview.main,preview.home)
  if(current.identity!==saved.checkout.identity||current.material!==saved.checkout.material||
    current.head!==saved.checkout.head||current.upstreamHead!==saved.checkout.upstreamHead)throw Error(stale)
  if(paths.length) {
    const versions=await fileVersions(candidate,paths)
    if(paths.some(path=>versions.get(path)?.stamp!==saved.versions.get(path)?.stamp))throw Error(stale)
    if(preview.edition) {
      const files=preview.edition.files.filter(file=>file.repository===repo)
      await verifyEditionFiles(candidate,current,current.head,files,new Map(paths.map(path=>[path,versions.get(path)!.object])))
    }
  }
  preview.verify()
  return current
}

/** 核对原提交而非之后又编辑过的工作区。签收版还须与封存基线和完整文件集一致。 */
async function verifyReceipt(repo:string,candidate:Candidate,preview:GitPreview,checkout:Checkout) {
  const receipt=preview.journal.receipts.get(repo)
  if(!receipt||!checkout.head||receipt.identity!==checkout.identity||receipt.result.branch!==checkout.branch||
    receipt.result.editionId!==preview.edition?.id||preview.edition&&receipt.result.sourceJob!==preview.edition.job)throw Error(stale)
  const {intent,paths,result}=receipt
  const sealed=preview.edition?.files.filter(file=>file.repository===repo)
  if(!intent&&!sealed)return // 旧本地回执仍走原提交号、单亲和路径校验
  const parent=intent?.parent??sealed?.[0]?.head
  const objects=intent?new Map(intent.objects):new Map(sealed?.map(file=>[file.path,'100644 '+file.after]))
  if(parent===undefined||!objects.size||objects.size!==result.files||paths.length!==objects.size||
    paths.some(path=>!objects.has(path))||new Set(paths).size!==objects.size)throw Error(stale)
  if(sealed)await verifyEditionFiles(candidate,checkout,parent,sealed,objects)
  if(intent) {
    if(intent.material!==checkout.material||intent.objects.length!==objects.size)throw Error(stale)
    if(intent.state==='committing') {
      const log=await git(candidate,['reflog','show','-1','--format=%H %gs','refs/heads/'+checkout.branch])
      if(!intent.action||!log.startsWith(checkout.head+' '+intent.action+': '))throw Error(stale)
    } else if(intent.state!=='verified'||intent.commit!==checkout.head)throw Error(stale)
  }
  await verifyCommittedFiles(candidate,parent,objects,checkout.head)
}

/** 本检出的 HEAD 日志在提交、切换和回退时都会变化。缺日志或仍有写锁时不给出可重试凭据。 */
function historyStamp(checkout:Checkout) {
  const admin=checkedRoot(checkout.metadata)
  if(!checkout.head||lstatSync(join(admin,'index.lock'),{throwIfNoEntry:false}))return ''
  return headLogStamp(checkout)
}

/** 启动前和重开时检查索引锁。add -N 读取路径前会自己持锁，此后仍须复验 HEAD 日志。 */
function headLogStamp(checkout:Checkout) {
  const logs=join(checkedRoot(checkout.metadata),'logs')
  if(!lstatSync(logs,{throwIfNoEntry:false})?.isDirectory())return ''
  const log=lstatSync(join(logs,'HEAD'),{bigint:true,throwIfNoEntry:false})
  if(!log?.isFile()||log.nlink!==1n||!log.size)return ''
  return digest([log.dev,log.ino,log.size,log.ctimeNs,log.mtimeNs].join('/'))
}

/** 只有系统明确报告原宿主已经退出才允许重新确认。PID 被复用、无权查询都继续待核实。 */
function ownerExited(pid?:number) {
  if(!pid||!Number.isSafeInteger(pid)||pid<=0)return false
  try {process.kill(pid,0)} catch(error) {return (error as NodeJS.ErrnoException).code==='ESRCH'}
  return false
}

/** 新回执只有原操作的一次性许可仍在时才可重审。旧 committing 缺少此证据。 */
function awaitingLaunch(intent:CommitIntent) {
  return intent.state==='prepared'||intent.state==='committing'&&!!intent.action&&intent.permit===intent.action
}

/** 重开只补本地凭据。证据不足时保留原意图，不能仅凭说明、分支或路径相同认领。 */
async function recoverCommit(repo:string,candidate:Candidate,preview:GitPreview,checkout:Checkout) {
  const receipt=preview.journal.receipts.get(repo)
  const intent=receipt?.intent
  if(!receipt||intent?.state!=='committing'||awaitingLaunch(intent)||checkout.head===intent.parent)return
  try {
    await verifyLocalCommit(repo,candidate,preview,checkout)
  } catch {return}
  preview.verify()
  const result={...receipt.result,commit:checkout.head}
  if(intent.push)result.warning='已在本地提交，推送结果待核实。'
  else delete result.warning
  preview.journal.save(receipt.identity,result,receipt.paths,{...intent,state:'verified',commit:checkout.head})
}

/** 正常返回和中断恢复使用相同证据。核验期间发生切换也不写入已核实的回执。 */
async function verifyLocalCommit(repo:string,candidate:Candidate,preview:GitPreview,checkout:Checkout) {
  await verifyReceipt(repo,candidate,preview,checkout)
  const now=await checkoutVersion(candidate,preview.main,preview.home)
  if(now.identity!==checkout.identity||now.head!==checkout.head||now.material!==checkout.material)throw Error(stale)
}

/** 读取 repo（仓库相对名 string）下 candidate（Candidate）的分支与改动，taskFiles（Set<string>）为任务文件。
 * 返回仓库摘要的 Promise，无改动且无本任务待推送记录时返回 undefined。 */
async function inspectRepo(repo:string,candidate:Candidate,preview:GitPreview,checkout:Checkout,taskFiles?:Set<string>):Promise<GitRepoSummary|undefined> {
  const rootPath=checkedRoot(candidate)
  const rawStatus=await git(candidate,['status','--porcelain=v1','-z','--no-renames','-uall'],true)
  const entriesList=rawStatus.split('\0').filter(Boolean)

  // 统计每个已跟踪文件的增删行数
  const stats=new Map<string,{added:number;removed:number}>()
  const numstat=rawStatus?await git(candidate,['diff','--numstat','HEAD','--']).catch(()=>''):''
  for(const line of numstat.split('\n')) {
    const match=/^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
    if(!match)continue
    stats.set(match[3],{added:match[1]==='-'?0:Number(match[1]),removed:match[2]==='-'?0:Number(match[2])})
  }

  let conflicts=0
  const files:GitFileChange[]=[]
  for(const row of entriesList) {
    if(row.length<4||row[2]!==' ')continue
    const x=row[0],y=row[1],path=row.slice(3)
    const isConflict=x==='U'||y==='U'||(x==='A'&&y==='A')||(x==='D'&&y==='D')
    if(isConflict)conflicts++
    if(!safeCommitPath(rootPath,path))continue
    const status:GitFileChange['status']=isConflict?'U':(x==='?'&&y==='?')?'?':(x==='A'||y==='A')?'A':(x==='D'||y==='D')?'D':'M'
    const staged=x!==' '&&x!=='?'
    const scratch=path.startsWith('.scratch/')||path.includes('/.scratch/')
    const normalized=repo==='.'?path:`${repo}/${path}`
    const fromTask=!!taskFiles?.has(normalized)
    const stat=stats.get(path)
    files.push({repo,path,status,added:stat?.added,removed:stat?.removed,fromTask,scratch,staged})
  }

  // 排序：本任务业务代码 > 本任务笔记 > 其他改动
  files.sort((a,b)=>{
    const rank=(f:GitFileChange)=>f.fromTask&&!f.scratch?0:f.fromTask?1:!f.scratch?2:3
    return rank(a)-rank(b)||a.path.localeCompare(b.path)
  })

  const branch=await git(candidate,['symbolic-ref','--short','HEAD']).catch(()=>git(candidate,['rev-parse','--short','HEAD'])).catch(()=>'HEAD')
  const upstream=await git(candidate,['rev-parse','--abbrev-ref','--symbolic-full-name','@{upstream}']).catch(()=>checkout.tracking)
  let ahead=0,behind=0
  if(checkout.upstreamHead) {
    const counts=await git(candidate,['rev-list','--left-right','--count','HEAD...@{upstream}']).catch(()=>'')
    const [a,b]=counts.trim().split(/\s+/).map(Number)
    if(Number.isFinite(a))ahead=a
    if(Number.isFinite(b))behind=b
  }
  // 文件名只用于预选。仅推送必须有本任务核验过的完整提交号、检出身份和非空路径清单。
  const receipt=preview.journal.receipts.get(repo)
  const pending=upstream&&!conflicts&&receipt?.identity===checkout.identity&&!receipt.result.pushed&&
    receipt.result.branch===checkout.branch&&receipt.result.commit===checkout.head&&receipt.paths.length&&
    receipt.result.files===receipt.paths.length?await pendingCommit(candidate,checkout):undefined
  let pendingPush=pending&&receipt&&pending.head===receipt.result.commit&&pending.paths.length===receipt.paths.length&&
    pending.paths.every(path=>receipt.paths.includes(path))?pending:undefined
  if(pendingPush) {
    try {await verifyReceipt(repo,candidate,preview,checkout)} catch {pendingPush=undefined}
  }
  if(!files.length&&!conflicts&&!pendingPush)return undefined
  return {repo,branch,upstream:upstream||undefined,ahead,behind,conflicts,files,pendingPush}
}

/** 快速扫描项目或工作区内所有含改动的 Git 仓库，结合 taskFiles 标注本次任务改动的业务文件。 */
export async function inspectTaskGit(root:Candidate,taskFiles:Set<string>,context:DeliveryContext,suggestedMessage?:string)
  :Promise<{info:GitInspectResult;preview:GitPreview}> {
  const preview:GitPreview={id:randomUUID(),repos:new Map(),...context}
  const summaries=(await Promise.all(discoverGitRepos(root).map(async({repo,candidate})=>{
    const files=context.edition?.files.filter(file=>file.repository===repo)
    if(files&&!files.length)return
    const checkout=await checkoutVersion(candidate,context.main,context.home)
    await recoverCommit(repo,candidate,preview,checkout)
    const summary=await inspectRepo(repo,candidate,preview,checkout,taskFiles)
    if(!summary)return
    if(files) {
      summary.files=summary.files.filter(item=>files.some(file=>file.path===item.path))
      if(!summary.files.length&&!summary.pendingPush&&!summary.conflicts)return
    }
    if(summary.branch!==checkout.branch)throw Error(stale)
    const versions=await fileVersions(candidate,summary.files.map(file=>file.path))
    const intent=preview.journal.receipts.get(repo)?.intent
    const retryPrepared=intent&&awaitingLaunch(intent)&&ownerExited(intent.ownerPid)&&!!intent.history&&intent.history===historyStamp(checkout)
    preview.repos.set(repo,{checkout,versions,pendingPush:summary.pendingPush,retryPrepared})
    return summary
  })))
    .filter((item):item is GitRepoSummary=>!!item)
  // 把包含本任务业务代码改动的仓库排在最前面
  summaries.sort((a,b)=>{
    const aHas=a.pendingPush||a.files.some(f=>f.fromTask&&!f.scratch)?0:1
    const bHas=b.pendingPush||b.files.some(f=>f.fromTask&&!f.scratch)?0:1
    return aHas-bHas||a.repo.localeCompare(b.repo)
  })
  const receipts=[...context.journal.receipts.values()].map(entry=>entry.result)
  return {info:{repos:summaries,suggestedMessage,preview:preview.id,receipts,editionVersion:context.edition?.version},preview}
}

/** 提取简洁脱敏的 Git 报错文案。 */
function cleanGitError(error:unknown,remote=false):string {
  const raw=error&&typeof error==='object'&&'stderr' in error&&typeof (error as {stderr?:unknown}).stderr==='string'
    ?(error as {stderr:string}).stderr
    :error instanceof Error?error.message:'Git 操作失败'
  if(/auto-detection is disabled|Author identity unknown|Committer identity unknown/i.test(raw))
    return '请先在 Git 中设置提交者姓名和邮箱。'
  if(/author emails? (?:is |are )?not (?:registered|present)|GitLab email cache/i.test(raw))
    return '远端拒收了提交的作者邮箱。请核对 Git 账号与提交身份后再推送。'
  if(/could not read (?:Username|Password)|terminal prompts disabled|Authentication failed|invalid credentials/i.test(raw))
    return 'Git 无法使用已保存的登录信息。请在本机 Git 客户端确认登录后，重新打开提交窗口，选择「仅推送」。'
  // 远端钩子可返回任意文本，Git 的 stderr 还可能包含完整推送地址。
  if(remote)return ''
  return redactSecrets(raw).replace(/\s+/g,' ').trim().slice(0,240)||'Git 操作失败'
}

/** 显式交付才查询唯一推送地址。拒绝地址二次展开、模糊匹配及缺失引用，错误不带出地址。 */
async function remoteHead(candidate:Candidate,home:string|undefined,{destination,target}:Checkout) {
  const args=['ls-remote','--get-url','--',destination]
  if(await deliveryGit(candidate,home,args)!==destination)return
  const output=await deliveryGit(candidate,home,['ls-remote','--refs','--exit-code','--',destination,target])
  const [head,ref]=output.split('\t')
  if(ref===target&&output===head+'\t'+target)return head
}

/** 已达只补回执。仅当真实远端和预览上游均为唯一直接父提交时，才可快进一笔。 */
async function pushCommit(candidate:Candidate,row:GitCommitRepoResult,preview:GitPreview):Promise<GitCommitRepoResult> {
  const {checkout:saved,pendingPush}=preview.repos.get(row.repo)!
  const {remote,target,upstreamHead}=saved
  if((!upstreamHead&&!pendingPush?.verifyOnly)||!remote||!target.startsWith('refs/heads/'))
    return {...row,warning:'缺少上游，已保留本地提交。请核对完整历史和目标后，在 Git 客户端设置上游并手动推送。'}
  if(!saved.destination)return {...row,warning:'无法确认唯一推送地址，请核对远端设置后重新扫描。'}
  try {
    const verify=async(afterPush=false)=>{
      const current=await checkoutVersion(candidate,preview.main,preview.home)
      if(current.identity!==saved.identity||current.material!==saved.material||current.head!==row.commit)throw Error(stale)
      if(current.upstreamHead!==upstreamHead&&!(afterPush&&current.upstreamHead===row.commit))throw Error(stale)
      preview.verify()
      preview.journal.verify(row.repo)
    }
    await verify()
    const actual=await remoteHead(candidate,preview.home,saved).catch(()=>undefined)
    if(!actual)return {...row,warning:'推送结果待核实，无法读取远端分支，请核对后重新扫描。'}
    if(actual===row.commit) {
      await verify()
      return {...row,pushed:true,reconciled:true}
    }
    if(pendingPush?.verifyOnly||actual!==upstreamHead||
      await git(candidate,['rev-list','-1','--parents',row.commit])!==row.commit+' '+upstreamHead)
      return {...row,warning:'远端、上游或提交历史已变化，请核对后重新扫描。'}
    // 再查原始对象，避免本地 graft 改写 rev-list 显示的父关系。
    const header=(await git(candidate,['cat-file','commit',row.commit])).split('\n\n',1)[0]
    const parents=header.split('\n').filter(line=>line.startsWith('parent '))
    if(parents.length!==1||parents[0]!=='parent '+upstreamHead)throw Error(stale)
    await verify()
    // 接收端也必须仍在已核实的唯一直接父提交，防止查询后回退导致一次快进多笔。
    await deliveryGit(candidate,preview.home,['push','--no-force','--no-follow-tags','--recurse-submodules=no',
      '--force-with-lease='+target+':'+upstreamHead,'--',remote,row.commit+':'+target],45000)
    const confirmed=await remoteHead(candidate,preview.home,saved).catch(()=>undefined)
    if(confirmed!==row.commit)return {...row,warning:'推送后未核实目标提交，请核对远端分支后重新扫描。'}
    await verify(true)
    return {...row,pushed:true}
  } catch(error) {
    return {...row,warning:'推送未核实，请核对远端和本地历史后重新扫描。'+cleanGitError(error,true)}
  }
}

/** 对 root（已授权 Candidate）复核 cmd（gitPush 意图）中的仓库、跟踪分支和提交号。
 * preview（GitPreview）由宿主保留。返回 Promise<GitCommitResult>。 */
export async function pushExistingCommit(root:Candidate,cmd:Extract<AgentCommand,{kind:'gitPush'}>,preview:GitPreview):Promise<GitCommitResult> {
  const candidate=discoverGitRepos(root).find(item=>item.repo===cmd.repo)?.candidate
  if(!candidate)throw Error('仓库已变化，请重新扫描。')
  const checkout=await verifyPreview(preview,cmd.repo,candidate,[])
  const current=await inspectRepo(cmd.repo,candidate,preview,checkout)
  const shown=preview.repos.get(cmd.repo)?.pendingPush
  if(shown?.head!==cmd.head||current?.pendingPush?.head!==cmd.head||current.pendingPush.verifyOnly!==shown.verifyOnly||
    current.upstream!==cmd.upstream||current.branch!==cmd.branch)
    throw Error('待推送提交、上游或冲突状态已变化，请重新扫描。')
  const receipt=preview.journal.receipts.get(cmd.repo)!
  const sourceJob=receipt.result.sourceJob
  const intent=receipt.intent&&{...receipt.intent,push:true}
  const row={repo:cmd.repo,branch:cmd.branch,commit:cmd.head,files:current.pendingPush.paths.length,pushed:false,sourceJob,
    ...(preview.edition&&{editionId:preview.edition.id})}
  preview.journal.save(checkout.identity,{...row,warning:'已在本地提交，推送结果待核实。'},current.pendingPush.paths,intent)
  try {
    const result=await pushCommit(candidate,row,preview)
    preview.journal.save(checkout.identity,result,current.pendingPush.paths,intent)
    return {results:[result]}
  } finally {
    // 即便引用未变、回执落盘失败，这次核实或补推的确认也已用过。
    preview.repos.delete(cmd.repo)
  }
}

/** 对 root（Candidate）按 options（提交说明、推送开关和文件列表）逐仓提交，preview（GitPreview）为用户核对的版本。
 * 返回 Promise<GitCommitResult>，只将勾选文件加入本次提交。 */
export async function executeQuickCommit(root:Candidate,options:{
  message:string;push:boolean;files:{repo:string;path:string}[]
},preview:GitPreview):Promise<GitCommitResult> {
  const repoMap=new Map(discoverGitRepos(root).map(item=>[item.repo,item.candidate]))
  const grouped=new Map<string,string[]>()
  for(const item of options.files) {
    const candidate=repoMap.get(item.repo)
    if(!candidate)throw Error(stale)
    const rootPath=checkedRoot(candidate)
    if(!safeCommitPath(rootPath,item.path))throw Error(stale)
    const list=grouped.get(item.repo)??[]
    if(!list.includes(item.path))list.push(item.path)
    grouped.set(item.repo,list)
  }
  if(!grouped.size)throw Error('请至少选择一个要提交的文件。')

  // 推送分支会连同历史一起上传。多仓提交先统一检查，防止夹带此前未推送的配置或其他任务。
  if(options.push)for(const repo of grouped.keys()) {
    const candidate=repoMap.get(repo)!
    const upstream=await git(candidate,['rev-parse','--verify','@{upstream}']).catch(()=>'')
    if(upstream&&await git(candidate,['rev-list','-1',upstream+'..HEAD']))
      throw Error('当前分支还有未推送的本地提交，请先核对已有提交，避免一起推送。')
  }

  for(const [repo,paths] of grouped) {
    const checkout=await verifyPreview(preview,repo,repoMap.get(repo)!,paths)
    const previous=preview.journal.receipts.get(repo)
    if(!previous)continue
    const {intent,result}=previous
    if(intent&&(awaitingLaunch(intent)||intent.state==='failed')) {
      const {versions,retryPrepared}=preview.repos.get(repo)!
      if(intent.state!=='failed'&&(!retryPrepared||!intent.action||intent.commit||intent.history!==historyStamp(checkout)||
        intent.upstreamHead!==checkout.upstreamHead||result.sourceJob!==preview.journal.job||
        result.editionId!==preview.edition?.id||result.branch!==checkout.branch||result.commit||result.pushed||
        result.files!==paths.length||previous.paths.length!==paths.length||paths.some(path=>!previous.paths.includes(path))))
        throw Error('原提交仍待核实，请核对原工作台、仓库和提交历史。')
      const selected=new Set(paths)
      if(checkout.identity!==previous.identity||checkout.material!==intent.material||checkout.head!==intent.parent||
        intent.objects.length!==selected.size||intent.objects.some(([path,object])=>!selected.delete(path)||versions.get(path)?.object!==object))
        throw Error('重试前请核对原仓库、分支、父提交和本次失败的全部文件版本。')
      continue
    }
    if(pendingDelivery(previous))
      throw Error('该仓库还有待核实的交付，请先核实原提交或取消勾选该仓库。')
  }
  // 一旦开始逐仓交付，就消费本次确认。失败或回执落盘中断后也须重新预览。
  const confirmed={...preview,repos:new Map(preview.repos)}
  for(const repo of grouped.keys())preview.repos.delete(repo)
  const results:GitCommitRepoResult[]=[]
  for(const [repo,paths] of grouped) {
    const candidate=repoMap.get(repo)!
    const saved=confirmed.repos.get(repo)!
    const {checkout}=saved
    const intent:CommitIntent={action:'oncue-'+randomUUID(),parent:checkout.head,material:checkout.material,
      objects:paths.map(path=>[path,saved.versions.get(path)!.object]),push:options.push&&!!checkout.remote,state:'committing'}
    const save=(result:GitCommitRepoResult)=>confirmed.journal.save(checkout.identity,result,paths,{...intent})
    let row:GitCommitRepoResult={repo,branch:checkout.branch,commit:'',files:paths.length,pushed:false,sourceJob:confirmed.journal.job,
      ...(confirmed.edition&&{editionId:confirmed.edition.id})}
    const previous=confirmed.journal.receipts.get(repo)?.intent
    const untracked=await verifySelection(candidate,repo,paths,confirmed)
    const history=historyStamp(checkout)
    const retry=previous&&awaitingLaunch(previous)
    if(retry&&(!ownerExited(previous.ownerPid)||!history||previous.history!==history))throw Error(stale)
    const waiting={...row,warning:'提交准备待核实，请在原工作台退出后重新扫描，核对原文件并确认。'}
    const evidence={ownerPid:process.pid,upstreamHead:checkout.upstreamHead,history}
    confirmed.journal.save(checkout.identity,waiting,paths,{...intent,state:'prepared',...evidence})
    if(retry) {
      await verifyPreview(confirmed,repo,candidate,paths)
      if(history!==historyStamp(checkout))throw Error(stale)
    }
    confirmed.journal.save(checkout.identity,waiting,paths,{...intent,...evidence,permit:intent.action})
    if(history&&history!==historyStamp(checkout))throw Error(stale)
    // 复用逐仓事务的原回执比较，许可与重开后的新确认只能有一方成功。
    const authorize=()=>{
      if(confirmed.journal.receipts.get(repo)?.intent?.permit!==intent.action)throw Error(stale)
      confirmed.verify()
      if(history&&history!==headLogStamp(checkout))throw Error(stale)
      save({...row,warning:'提交结果待核实，请检查本地历史。'})
      if(history&&history!==headLogStamp(checkout))throw Error(stale)
    }
    try {
      await commitSelected(candidate,paths,untracked,options.message,confirmed.home,intent.action,authorize)
      const current=await checkoutVersion(candidate,confirmed.main,confirmed.home)
      await verifyLocalCommit(repo,candidate,confirmed,current)
      row={...row,commit:current.head}
      intent.state='verified'
      intent.commit=current.head
    } catch(error) {
      if(confirmed.journal.receipts.get(repo)?.intent?.permit)throw error
      const current=await checkoutVersion(candidate,confirmed.main,confirmed.home).catch(()=>undefined)
      if(current?.identity===checkout.identity&&current.head===checkout.head&&current.material===checkout.material&&
        error instanceof Error&&'code' in error&&typeof error.code==='number'&&error.code>0)intent.state='failed'
      row.warning='提交失败或结果待核实：'+cleanGitError(error)
    }
    if(intent.state==='verified'&&options.push) {
      save({...row,warning:'已在本地提交，推送结果待核实。'})
      row=await pushCommit(candidate,row,confirmed)
    }
    save(row)
    results.push(row)
  }
  return {results}
}

/** 在本地提交和推送之间核实实际对象。钩子、过滤器或外部并发写入改变结果时，只留待核实回执。 */
async function verifyCommittedFiles(candidate:Candidate,parent:string,objects:Map<string,string>,commit:string) {
  const lineage=await git(candidate,['rev-list','-1','--parents',commit])
  if(lineage!==(parent?commit+' '+parent:commit))throw Error(stale)
  const raw=await git(candidate,['diff-tree','--root','-r','--no-commit-id','--no-abbrev','--no-renames','-z',commit,'--'],true)
  const fields=raw.split('\0')
  const remaining=new Set(objects.keys())
  for(let i=0;i<fields.length-1;i+=2) {
    const [,mode,,blob]=fields[i].split(' ')
    const path=fields[i+1]
    const object=mode==='000000'?'':mode+' '+blob
    if(!remaining.delete(path)||objects.get(path)!==object)throw Error(stale)
  }
  if(remaining.size)throw Error(stale)
}

/** 逐仓再核对。预检失败时还没有提交意图，不占用该仓的回执。 */
async function verifySelection(candidate:Candidate,repo:string,paths:string[],preview:GitPreview) {
  const status=await git(candidate,['status','--porcelain=v1','-z','--no-renames','-uall'],true)
  const untracked:string[]=[]
  for(const row of status.split('\0').filter(Boolean)) {
    const code=row.slice(0,2)
    if(code.includes('U')||code==='AA'||code==='DD')throw Error('存在未解决的合并冲突，请先在编辑器解决后再提交。')
    if(code==='??'&&paths.includes(row.slice(3)))untracked.push(row.slice(3))
  }
  await verifyPreview(preview,repo,candidate,paths)
  return untracked
}

/** 保留无关暂存项。仅撤销这次为新文件创建的 intent-to-add。 */
async function commitSelected(candidate:Candidate,paths:string[],untracked:string[],message:string,home:string|undefined,action:string,
  authorize:()=>void) {
  if(untracked.length)await deliveryGit(candidate,home,['add','-N'],30000,undefined,{paths:untracked,authorize})
  try {
    const commit=['commit','--only','-m',message]
    if(untracked.length)await deliveryGit(candidate,home,[...commit,'--',...paths],30000,action)
    else await deliveryGit(candidate,home,commit,30000,action,{paths,authorize})
  } catch(error) {
    if(untracked.length)await deliveryGit(candidate,home,['reset','--',...untracked]).catch(()=>void 0)
    throw error
  }
}

import {execFile} from 'node:child_process'
import {lstatSync} from 'node:fs'
import {join} from 'node:path'
import {promisify} from 'node:util'
import type {Candidate} from '../shared/projectIndex'
import type {AgentCommand,GitCommitRepoResult,GitCommitResult,GitFileChange,GitInspectResult,GitRepoSummary} from '../shared/agent'
import {checkedRoot,git,gitProject} from './agentWorkspace'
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
    if(i===parts.length-1&&!info.isFile()&&!info.isDirectory())return false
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

/** 在 root（已核实的 Candidate）执行宿主生成的 args（string[]），timeout 为毫秒数，返回 Promise<void>。
 * 开发启动器使用临时 HOME。仅将宿主核实的 home（可选 string）交给 Git 自行加载用户身份与凭据。 */
async function gitWrite(root:Candidate,home:string|undefined,args:string[],timeout=30000):Promise<void> {
  const cwd=checkedRoot(root)
  if(!lstatSync(join(cwd,'.git'),{throwIfNoEntry:false}))throw Error('目标不是有效的 Git 仓库。')
  await execute('/usr/bin/git',['--no-optional-locks','--literal-pathspecs','-c','color.ui=false','-c','user.useConfigOnly=true',...args],{
    cwd,timeout,maxBuffer:2*1024*1024,
    env:{HOME:home??process.env.HOME,PATH:'/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
      TMPDIR:process.env.TMPDIR,GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'}
  })
  checkedRoot(root)
}

/** 从 candidate（Candidate）核对只有一笔本地领先的普通提交，返回完整提交号与文件清单。
 * 多笔、合并提交和无上游时返回 undefined，避免把未确认的历史一并推送。 */
async function pendingCommit(candidate:Candidate):Promise<GitRepoSummary['pendingPush']> {
  const range=await git(candidate,['rev-list','--max-count=2','--parents','@{upstream}..HEAD']).catch(()=>'')
  const [head,parent,...extra]=range.split(/\s+/)
  if(!parent||extra.length)return
  const raw=await git(candidate,['diff','--no-renames','--name-only','-z',parent,head,'--'],true).catch(()=>'')
  const paths=raw.split('\0').filter(Boolean)
  if(paths.length)return {head,paths}
}

/** 读取 repo（仓库相对名 string）下 candidate（Candidate）的分支与改动，taskFiles（Set<string>）为任务文件。
 * 返回仓库摘要的 Promise，无改动且无本任务待推送记录时返回 undefined。 */
async function inspectRepo(repo:string,candidate:Candidate,taskFiles:Set<string>):Promise<GitRepoSummary|undefined> {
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
    const fromTask=taskFiles.has(normalized)
    const stat=stats.get(path)
    files.push({repo,path,status,added:stat?.added,removed:stat?.removed,fromTask,scratch,staged})
  }

  // 排序：本任务业务代码 > 本任务笔记 > 其他改动
  files.sort((a,b)=>{
    const rank=(f:GitFileChange)=>f.fromTask&&!f.scratch?0:f.fromTask?1:!f.scratch?2:3
    return rank(a)-rank(b)||a.path.localeCompare(b.path)
  })

  const branch=await git(candidate,['symbolic-ref','--short','HEAD']).catch(()=>git(candidate,['rev-parse','--short','HEAD'])).catch(()=>'HEAD')
  const upstream=await git(candidate,['rev-parse','--abbrev-ref','--symbolic-full-name','@{upstream}']).catch(()=>'')
  let ahead=0,behind=0
  if(upstream) {
    const counts=await git(candidate,['rev-list','--left-right','--count','HEAD...@{upstream}']).catch(()=>'')
    const [a,b]=counts.trim().split(/\s+/).map(Number)
    if(Number.isFinite(a))ahead=a
    if(Number.isFinite(b))behind=b
  }
  // 推送失败后工作区可能已干净。只有当前任务涉及的提交才在该任务下提示。
  const pending=ahead===1&&!conflicts&&branch!=='HEAD'?await pendingCommit(candidate):undefined
  const pendingPush=pending?.paths.every(path=>taskFiles.has(repo==='.'?path:repo+'/'+path))?pending:undefined
  if(!files.length&&!conflicts&&!pendingPush)return undefined
  return {repo,branch,upstream:upstream||undefined,ahead,behind,conflicts,files,pendingPush}
}

/** 快速扫描项目或工作区内所有含改动的 Git 仓库，结合 taskFiles 标注本次任务改动的业务文件。 */
export async function inspectTaskGit(root:Candidate,taskFiles:Set<string>,suggestedMessage?:string):Promise<GitInspectResult> {
  const repos=discoverGitRepos(root)
  const summaries=(await Promise.all(repos.map(item=>inspectRepo(item.repo,item.candidate,taskFiles))))
    .filter((item):item is GitRepoSummary=>!!item)
  // 把包含本任务业务代码改动的仓库排在最前面
  summaries.sort((a,b)=>{
    const aHas=a.pendingPush||a.files.some(f=>f.fromTask&&!f.scratch)?0:1
    const bHas=b.pendingPush||b.files.some(f=>f.fromTask&&!f.scratch)?0:1
    return aHas-bHas||a.repo.localeCompare(b.repo)
  })
  return {repos:summaries,suggestedMessage}
}

/** 提取简洁脱敏的 Git 报错文案。 */
function cleanGitError(error:unknown):string {
  const raw=error&&typeof error==='object'&&'stderr' in error&&typeof (error as {stderr?:unknown}).stderr==='string'
    ?(error as {stderr:string}).stderr
    :error instanceof Error?error.message:'Git 操作失败'
  if(/auto-detection is disabled|Author identity unknown|Committer identity unknown/i.test(raw))
    return '请先在 Git 中设置提交者姓名和邮箱。'
  if(/author emails? (?:is |are )?not (?:registered|present)|GitLab email cache/i.test(raw))
    return '远端拒收了提交的作者邮箱。请核对 Git 账号与提交身份后再推送。'
  if(/could not read (?:Username|Password)|terminal prompts disabled|Authentication failed|invalid credentials/i.test(raw))
    return 'Git 无法使用已保存的登录信息。请在本机 Git 客户端确认登录后，重新打开提交窗口，选择「仅推送」。'
  return redactSecrets(raw).replace(/\s+/g,' ').trim().slice(0,240)||'Git 操作失败'
}

/** 推送 candidate（Candidate）中已确认的提交，row（GitCommitRepoResult）记录分支和结果，home 为宿主用户目录。
 * expected（可选 string）仅供重试绑定完整提交号。返回 Promise<GitCommitRepoResult>，失败时保留本地回执。 */
async function pushCommit(candidate:Candidate,row:GitCommitRepoResult,home?:string,expected?:string):Promise<GitCommitRepoResult> {
  const branch=await git(candidate,['symbolic-ref','--short','HEAD']).catch(()=>'')
  const head=await git(candidate,['rev-parse','HEAD'])
  if(!branch||branch!==row.branch||(expected&&expected!==head))throw Error('分支或提交已变化，请重新扫描。')
  const tracking=await git(candidate,['for-each-ref','--format=%(upstream:remotename)%00%(upstream:remoteref)','refs/heads/'+branch])
  const [remote,ref]=tracking.split('\0')
  if(expected&&(!remote||!ref))throw Error('跟踪分支已变化，请重新扫描。')
  // 固定确认过的提交和目标分支，避免用户的 push.default 或附带标签设置扩大推送范围。
  const args=remote&&ref?['push','--no-follow-tags','--',remote,head+':'+ref]:['push','--no-follow-tags','-u','origin',branch]
  try {
    await gitWrite(candidate,home,args,45000)
    return {...row,pushed:true}
  } catch(error) {
    const message=cleanGitError(error)
    // 只有非快进才同步。登录、作者邮箱和其他远端钩子拒绝不得触发变基。
    if(!remote||!ref||!/non-fast-forward|fetch first|tip of your current branch is behind/i.test(message))
      return {...row,warning:'推送失败：'+message}
  }
  try {
    if(await git(candidate,['rev-parse','HEAD'])!==head||await git(candidate,['symbolic-ref','--short','HEAD'])!==branch)
      return {...row,warning:'分支或提交已变化，请重新扫描。'}
    await gitWrite(candidate,home,['pull','--rebase','--autostash','--',remote,ref],45000)
    const synced=await git(candidate,['rev-parse','HEAD'])
    row={...row,commit:await git(candidate,['rev-parse','--short','HEAD']),rebased:true}
    await gitWrite(candidate,home,['push','--no-follow-tags','--',remote,synced+':'+ref],45000)
    return {...row,pushed:true}
  } catch(error) {
    const message=cleanGitError(error)
    if(!row.rebased&&/CONFLICT|could not apply|merge failed/i.test(message)) {
      const restored=await gitWrite(candidate,home,['rebase','--abort']).then(()=>true,()=>false)
      return {...row,warning:restored?'存在代码冲突，已中止变基，请在编辑器合并后再推送。':'存在代码冲突，请在编辑器核对变基状态。'}
    }
    return {...row,warning:'同步或推送失败：'+message}
  }
}

/** 对 root（已授权 Candidate）复核 cmd（gitPush 意图）中的仓库、跟踪分支和提交号。
 * taskFiles（Set<string>）为宿主确认的任务路径，home（可选 string）是用户目录。返回 Promise<GitCommitResult>。 */
export async function pushExistingCommit(root:Candidate,cmd:Extract<AgentCommand,{kind:'gitPush'}>,taskFiles:Set<string>,home?:string):Promise<GitCommitResult> {
  const candidate=discoverGitRepos(root).find(item=>item.repo===cmd.repo)?.candidate
  if(!candidate)throw Error('仓库已变化，请重新扫描。')
  const current=await inspectRepo(cmd.repo,candidate,taskFiles)
  if(current?.pendingPush?.head!==cmd.head||current.upstream!==cmd.upstream||current.branch!==cmd.branch)
    throw Error('待推送提交、上游或冲突状态已变化，请重新扫描。')
  const row={repo:cmd.repo,branch:cmd.branch,commit:cmd.head.slice(0,8),files:current.pendingPush.paths.length,pushed:false}
  return {results:[await pushCommit(candidate,row,home,cmd.head)]}
}

/** 对 root（Candidate）按 options（提交说明、推送开关和文件列表）逐仓提交，home（可选 string）为宿主用户目录。
 * 返回 Promise<GitCommitResult>，只将勾选文件加入本次提交。 */
export async function executeQuickCommit(root:Candidate,options:{
  message:string;push:boolean;files:{repo:string;path:string}[]
},home?:string):Promise<GitCommitResult> {
  const repoMap=new Map(discoverGitRepos(root).map(item=>[item.repo,item.candidate]))
  const grouped=new Map<string,string[]>()
  for(const item of options.files) {
    const candidate=repoMap.get(item.repo)
    if(!candidate)throw Error(`未找到仓库 ${item.repo}，请刷新后重试。`)
    const rootPath=checkedRoot(candidate)
    if(!safeCommitPath(rootPath,item.path))throw Error(`文件路径不受支持：${item.path}`)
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

  const results:GitCommitRepoResult[]=[]
  for(const [repo,paths] of grouped) {
    const candidate=repoMap.get(repo)!
    const branch=await git(candidate,['symbolic-ref','--short','HEAD']).catch(()=>'HEAD')
    // 1. 核对无未解决合并冲突，并区分未跟踪文件
    const rawStatus=await git(candidate,['status','--porcelain=v1','-z','--no-renames','-uall'],true)
    const untracked:string[]=[]
    for(const row of rawStatus.split('\0').filter(Boolean)) {
      if(row.length<4)continue
      const x=row[0],y=row[1],p=row.slice(3)
      if(x==='U'||y==='U'||(x==='A'&&y==='A')||(x==='D'&&y==='D')) {
        throw Error(`仓库 ${repo==='.'?'当前仓库':repo} 存在未解决的合并冲突，请先在编辑器解决后再提交。`)
      }
      if(x==='?'&&y==='?'&&paths.includes(p))untracked.push(p)
    }

    // 2. 仅对未跟踪的选中文件执行 intent-to-add，再用 --only 精准提交选中文件（完全保留其他暂存区与工作区改动）
    if(untracked.length)await gitWrite(candidate,home,['add','-N','--', ...untracked])
    try {
      await gitWrite(candidate,home,['commit','--only','-m',options.message,'--', ...paths])
    } catch(error) {
      // 提交失败时撤回刚做的 intent-to-add，避免污染状态
      if(untracked.length)await gitWrite(candidate,home,['reset','--', ...untracked]).catch(()=>void 0)
      throw Error(`提交失败：${cleanGitError(error)}`)
    }

    const commit=await git(candidate,['rev-parse','--short','HEAD'])
    const row={repo,branch,commit,files:paths.length,pushed:false}
    results.push(options.push?await pushCommit(candidate,row,home):row)
  }
  return {results}
}

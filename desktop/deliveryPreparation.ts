import {lstatSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {documentPath,filesFromDiff} from '../shared/risk'
import type {Candidate} from '../shared/projectIndex'
import {checkedRoot,git,gitProject} from './agentWorkspace'
import {unsafePart} from './checkoutFiles'
import {gitScope} from './checkoutGitScope'
import {directory,excludedName} from './projectIndex'
import {resolveConflicts,type ConflictResolver} from './deliveryConflicts'
import {redactGit} from './redaction'

export type CandidatePatch={repository:string;identity:string;branch:string;head:string;base:string;files:string[];diff:string}
type Change={path:string;before:string;blob:string;patch:string}

/** 根据完整的 text（string，客户端最终回答）返回唯一的交付预检标记。展示截断、混合结论均不能放行。 */
export function deliveryVerdict(text:string) {
  const markers=text.match(/\[(?:READY|ISOLATE|BLOCKED|UNKNOWN|FAIL)\]/gi)
  if(markers?.length!==1)return
  if(markers[0]==='[BLOCKED]')return 'BLOCKED'
  return /^\s*\[(READY|ISOLATE)\][ \t]*(?:\r?\n|$)/.exec(text)?.[1]
}

/** 解析同一任务的 diff（已脱敏的 string 快照），返回普通文本增改 Change[]。abbreviated（boolean）
 * 只在对账采集时允许短对象号，入账前必须按基线和真实文件展开，交付预检仍要求完整编号。 */
export function deliveryChanges(diff:string,abbreviated=false):Change[] {
  const invalid='缺少完整的原任务文本补丁，请核对要提交的文件。'
  if(!diff.endsWith('\n')||!diff.startsWith('diff --git ')||diff.length>=80000||diff.includes('[已隐藏]')||redactGit(diff)!==diff)throw Error(invalid)
  const parts=diff.split(/(?=^diff --git )/m)
  if(parts.length>80||filesFromDiff(diff).length!==parts.length)throw Error(invalid)
  return parts.map(patch=>{
    const files=filesFromDiff(patch)
    const header=/^diff --git [^\n]+\n(?:new file mode 100644\n)?index ([a-f0-9]{7,40})\.\.([a-f0-9]{7,40})(?: 100644)?\n--- [^\n]+\n\+\+\+ [^\n]+\n@@ /.exec(patch)
    if(files.length!==1||!header||/^0+$/.test(header[2]))throw Error(invalid)
    if(!abbreviated&&(header[1].length!==40||header[2].length!==40))throw Error(invalid)
    // 只允许既有补丁内的普通路径。隐藏工作资料可以核对指纹，Git 元数据、敏感文件和路径跳转均不进入候选。
    const segments=files[0].split('/')
    const note=documentPath.test(files[0])
    for(const part of segments) {
      if(!part||unsafePart(part))throw Error(invalid)
      if(excludedName(part)&&!(part==='.scratch'&&note))throw Error(invalid)
    }
    return {path:files[0],before:header[1],blob:header[2],patch}
  })
}

/** 核实 repo（Candidate 仓库）下 rows（含相对路径的对象数组）对应的普通文件，返回已核验的根路径 string。 */
export function verifyFiles(repo:Candidate,rows:{path:string}[]) {
  const root=checkedRoot(repo)
  for(const row of rows) {
    const file=join(root,row.path)
    const stat=lstatSync(file)
    if(!stat.isFile()||stat.nlink!==1||stat.size>1048576||realpathSync.native(file)!==file)throw Error('任务文件已替换或超出核对范围。')
    let folder=root
    for(const part of row.path.split('/').slice(0,-1)) {
      folder=join(folder,part)
      if(lstatSync(join(folder,'.git'),{throwIfNoEntry:false}))throw Error('任务涉及嵌套仓库，请核对范围。')
    }
  }
  return root
}

/** 在 isolated（临时 Candidate）中验证 rows（Change[]），剥离 depth（number）层路径，返回 Promise<void>。
 * 提供 repo（原仓库 Candidate）时从实际文件反向还原旧对象；隔离整合后的补丁从核实过的基线正向复算。
 * 两种方向都须检查结果的完整对象指纹，避免仅凭 index 头认领无关提交。 */
export async function verifyPatch(isolated:Candidate,repo:Candidate|undefined,rows:Change[],depth:number) {
  if(repo) {
    const root=verifyFiles(repo,rows)
    const blobs=await git(isolated,['hash-object','-w','--no-filters','--',...rows.map(row=>join(root,row.path))])
    if(blobs!==rows.map(row=>row.blob).join('\n'))throw Error('任务文件在开发后有其他改动，请核对要保留的内容。')
  }
  const prior=rows.filter(row=>!/^0+$/.test(row.before))
  const initial=repo?rows:prior
  const args=initial.flatMap(row=>['--cacheinfo','100644,'+(repo?row.blob:row.before)+','+row.path])
  if(args.length)await git(isolated,['update-index','--add',...args])
  const original=join(isolated.path,'.git','original.patch')
  writeFileSync(original,rows.map(row=>row.patch).join(''))
  try {await git(isolated,['apply','--cached',...(repo?['--reverse']:[]),'--whitespace=nowarn','-p'+depth,'--',original])}
  catch {throw Error('原任务补丁与当前内容不一致，请核对改动范围。')}
  const index=new Set((await git(isolated,['ls-files','--stage','-z'])).split('\0').filter(Boolean))
  const expected=repo?prior:rows
  if(index.size!==expected.length||expected.some(row=>!index.has('100644 '+(repo?row.before:row.blob)+' 0\t'+row.path)))
    throw Error('原任务补丁无法还原开发前的文件，请核对改动范围。')
}

/** 仅在临时 Git 元数据内运行 operation（异步回调），返回 Promise<T>，无论成功失败均清理副本。
 * objects（string）为核对过的本地只读对象库，base（string）为完整对象号，index（可选 Buffer）为原索引副本。 */
export async function deliveryCopy<T>(objects:string,base:string,operation:(isolated:Candidate,local:string)=>Promise<T>,index?:Buffer) {
  if(/[\r\n]/.test(objects)||!/^[a-f0-9]{40}$/.test(base))throw Error('无法独立核对 Git 对象库。')
  const temporary=mkdtempSync(join(realpathSync.native(tmpdir()),'oncue-candidate-'))
  try {
    const isolated=directory(temporary)
    const local=join(temporary,'.git')
    mkdirSync(join(local,'refs'),{recursive:true})
    mkdirSync(join(local,'objects','info'),{recursive:true})
    writeFileSync(join(local,'HEAD'),base+'\n')
    writeFileSync(join(local,'objects','info','alternates'),objects+'\n')
    if(index)writeFileSync(join(local,'index'),index,{mode:0o600})
    return await operation(isolated,local)
  } finally {rmSync(temporary,{recursive:true,force:true})}
}

/** 对 repo（Candidate）核实本地 Git 元数据。独立工作树必须由 main（可选主仓 Candidate）双向登记。
 * 返回 Promise<{metadata:Candidate;objects:Candidate}>，区分本检出的索引与共享对象库。 */
export async function deliveryMetadata(repo:Candidate,main?:Candidate) {
  const root=checkedRoot(repo),marker=join(root,'.git')
  if(lstatSync(marker).isDirectory())return {metadata:directory(marker),objects:directory(join(marker,'objects'))}
  if(!main)throw Error('工作树缺少原项目登记，请核对目录。')
  const scope=gitScope({root,allowedRoots:[checkedRoot(main)],verify:()=>{checkedRoot(repo);checkedRoot(main)},allow:()=>false})
  if(!scope)throw Error('工作树登记已变化。')
  const metadata=directory(await git(repo,['rev-parse','--absolute-git-dir']))
  if(dirname(metadata.path)!==join(checkedRoot(main),'.git','worktrees'))throw Error('工作树登记已变化。')
  return {metadata,objects:directory(scope.objects)}
}

/** 为 repo（Candidate）、repository（相对名称 string）和 rows（本库 Change[]）在独立索引中预演。
 * target（可选分支 string）取自用户原话，resolve 为可选的冲突选择回调，main 为可选的主仓 Candidate。
 * 仅用本机可快进的跟踪基线，返回 Promise<CandidatePatch>。 */
async function prepare(repo:Candidate,repository:string,rows:Change[],target?:string,resolve?:ConflictResolver,main?:Candidate):Promise<CandidatePatch> {
  const {metadata,objects}=await deliveryMetadata(repo,main)
  if(['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','index.lock'].some(name=>
    lstatSync(join(metadata.path,name),{throwIfNoEntry:false})))throw Error('仓库中还有未完成的 Git 操作，请先核对当前进度。')
  if(/[\r\n]/.test(objects.path)||lstatSync(join(objects.path,'info','alternates'),{throwIfNoEntry:false}))throw Error('无法独立核对 Git 对象库。')
  const branch=await git(repo,['symbolic-ref','--short','HEAD'])
  if(target&&branch!==target)throw Error('当前分支和指定分支不一致，请核对目标分支。')
  const head=await git(repo,['rev-parse','--verify','HEAD'])
  const tracking=await git(repo,['for-each-ref','--format=%(upstream)','refs/heads/'+branch])
  let base=head
  if(tracking) {
    const match=/^refs\/remotes\/[^/\n]+\/(.+)$/.exec(tracking)
    if(!match||match[1]!==branch)throw Error('跟踪分支不匹配，请核对目标分支。')
    const remote=await git(repo,['rev-parse','--verify',tracking])
    const common=await git(repo,['merge-base',head,remote])
    if(common===head)base=remote
    else if(common!==remote)throw Error('本地和跟踪分支已分叉，请确认整合方式。')
  }
  if(!/^[a-f0-9]{40}$/.test(base)||await git(repo,['ls-files','--unmerged']))throw Error('仓库存在未合并的文件，请先解决冲突。')
  const depth=repository==='.'?1:2
  return deliveryCopy(objects.path,base,async(isolated,local)=>{
    await verifyPatch(isolated,repo,rows,depth)
    await git(isolated,['read-tree',base])
    const files=rows.map(row=>row.path)
    const tree=await git(isolated,['--literal-pathspecs','ls-tree','-z',base,'--',...files])
    const entries=new Set(tree.split('\0'))
    const pending=rows.filter(row=>!entries.has('100644 blob '+row.blob+'\t'+row.path))
    if(pending.length) {
      const patch=join(local,'candidate.patch')
      writeFileSync(patch,pending.map(row=>row.patch).join(''))
      try {await git(isolated,['apply','--cached','--3way','--whitespace=nowarn','-p'+depth,'--',patch])}
      catch(error) {
        if((error as {code?:number}).code!==1)throw Error('无法应用原任务补丁，请核对文件基线。')
        await resolveConflicts(isolated,repository,pending,resolve)
      }
    }
    const args=['diff','--cached','--no-ext-diff','--no-textconv','--no-renames']
    const actual=await git(isolated,[...args,'--name-only','-z',base,'--'])
    const expected=new Set(pending.map(row=>row.path))
    const paths=actual.split('\0').filter(Boolean)
    if(paths.length!==expected.size||paths.some(path=>!expected.has(path)))throw Error('候选文件与原任务范围不符。')
    const diff=actual?await git(isolated,[...args,'--full-index',base,'--'],true):''
    if(redactGit(diff)!==diff||diff.includes('\uFFFD')||filesFromDiff(diff).length!==paths.length)throw Error('候选差异无法完整展示，请核对文件范围。')
    return {repository,identity:repo.identity+metadata.identity,branch,head,base,files:paths,diff}
  })
}

/** 从 root（用户关联的 Candidate）及 diff（原任务 string 快照）准备候选，branch 为用户可选的分支名，resolve（可选 ConflictResolver）只处理隔离副本中的冲突。
 * main（可选 Candidate）仅用于核实独立工作树。返回 Promise<CandidatePatch[]>。父项目仅接受首层独立仓库，全部成功才可继续。 */
export async function prepareDelivery(root:Candidate,diff:string,branch?:string,resolve?:ConflictResolver,main?:Candidate) {
  const groups=new Map<string,Change[]>()
  const single=gitProject(root)
  for(const row of deliveryChanges(diff)) {
    const [first,...parts]=row.path.split('/')
    const name=single?'.':first
    if(!single&&(!parts.length||excludedName(name)))throw Error('请核对项目中要交付的仓库。')
    const entries=groups.get(name)??[]
    entries.push({...row,path:single?row.path:parts.join('/')})
    groups.set(name,entries)
  }
  const patches:CandidatePatch[]=[]
  for(const [name,entries] of groups) {
    const repo=single?root:directory(join(checkedRoot(root),name))
    patches.push(await prepare(repo,name,entries,branch,resolve,single?main:undefined))
  }
  if(!patches.some(item=>item.files.length))throw Error('基线已经包含这些改动，无需重复提交。')
  if(patches.reduce((sum,item)=>sum+item.diff.length,0)>80000)throw Error('整合后的差异过长，请缩小交付范围。')
  return patches
}

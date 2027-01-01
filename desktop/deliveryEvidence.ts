import {lstatSync} from 'node:fs'
import {join} from 'node:path'
import {deliveryBaseline,deliveryEvidence,type DeliveryAudit,type DeliveryBaseline,type DeliveryEvidence,type RepositoryAudit} from '../shared/deliveryEvidence'
import type {EditionFile} from '../shared/workbenchDelivery'
import type {Candidate} from '../shared/projectIndex'
import {documentPath} from '../shared/risk'
import {checkedRoot,git,gitProject} from './agentWorkspace'
import {unsafePart} from './checkoutFiles'
import {digest,gitScope} from './checkoutGitScope'
import {deliveryChanges,deliveryCopy,deliveryMetadata,verifyFiles,verifyPatch,type CandidatePatch} from './deliveryPreparation'
import {directory,entries,excludedName} from './projectIndex'
import {redactGit} from './redaction'

type Repository=DeliveryEvidence['repositories'][number]
type Change=ReturnType<typeof deliveryChanges>[number]
type Checkout=Pick<Repository,'repository'|'identity'|'branch'|'head'>
const empty='0'.repeat(40)
const changed='项目、工作树或分支已变化，请核对原检出。'
const invalid='缺少可核实的任务增量，无法判定本地提交。'
const unsafe='文件归属或内容已变化，请核对原任务改动。'
const history='原基线不可达、历史已改写或超出近期核查范围。'

/** 对 error（unknown 本地读取异常）只暴露已知原因，返回脱敏 string。 */
function reason(error:unknown) {
  if(error instanceof Error&&[changed,invalid,unsafe,history].includes(error.message))return error.message
  return '无法读取完整的本地 Git 证据，请检查仓库、工作树和核查范围。'
}

/** 校验 path（string，仓库相对路径）各段，返回 boolean。只允许既有交付入口支持的已脱敏文件。 */
function allowed(path:string) {
  return path.length<=4096&&redactGit(path)===path&&path.split('/').every(part=>part&&!unsafePart(part)&&
    (!excludedName(part)||part==='.scratch'&&documentPath.test(path)))
}

/** 在 root（已关联 Candidate）下定位 repository（string，根仓或单层子仓），返回再次核实的 Candidate。 */
function locate(root:Candidate,repository:string) {
  if(gitProject(root)) {
    if(repository!=='.')throw Error(changed)
    return root
  }
  if(repository.includes('/')||!allowed(repository))throw Error(changed)
  return directory(join(checkedRoot(root),repository))
}

/** 封存与快捷交付共用检出、对象库和 .git 标记的身份。 */
export function deliveryIdentity(repo:Candidate,store:string) {
  const marker=lstatSync(join(repo.path,'.git'),{bigint:true})
  return digest([repo.identity,store,marker.ino,marker.birthtimeNs].join('/'))
}

/** 在 root（Candidate）的 repository（string 相对仓名）内读取 Git，main（可选 Candidate）只用于工作树归属。
 * read（异步函数）收到固定的检出、只读源仓与隔离副本，返回 Promise<T>。copyIndex（boolean）仅在读取状态时
 * 复制用户索引。操作前后重验分支、对象库及原索引。 */
async function inspect<T>(root:Candidate,repository:string,main:Candidate|undefined,
  read:(current:Checkout,repo:Candidate,copy:Candidate)=>Promise<T>,copyIndex=false) {
  const repo=locate(root,repository)
  const input={root:checkedRoot(repo),allowedRoots:main&&repository==='.'?[checkedRoot(main)]:[],
    verify:()=>{checkedRoot(root);checkedRoot(repo);if(main)checkedRoot(main)},allow:()=>false}
  const scope=gitScope(input)
  if(!scope?.head||scope.branch==='分离头指针'||redactGit(scope.branch)!==scope.branch)throw Error(changed)
  const identity=deliveryIdentity(repo,scope.store)
  const current={repository,identity,branch:scope.branch,head:scope.head}
  const result=await deliveryCopy(scope.objects,scope.head,copy=>read(current,repo,copy),copyIndex?scope.index:undefined)
  if(gitScope(input)?.identity!==scope.identity)throw Error(changed)
  return result
}

/** 用 copy（临时 Git Candidate）中的索引副本读取 repo（原始 Candidate）的状态，返回 Promise<string[]>。
 * 空格和换行不作分隔。禁止原库过滤器、可选锁和子模块递归，不返回未授权的文件内容。 */
async function dirtyPaths(repo:Candidate,copy:Candidate) {
  const status=await git(copy,['--work-tree='+checkedRoot(repo),'status','--porcelain=v1','--no-renames','--ignore-submodules=all','-z','-uall'])
  if(!status)return []
  if(!status.endsWith('\0')||status.includes('\uFFFD'))throw Error(invalid)
  const lines=status.slice(0,-1).split('\0')
  if(lines.some(line=>line.length<4||line[2]!==' '))throw Error(invalid)
  return lines.map(line=>line.slice(3))
}

/** 执行写入前捕获 root（Candidate）本身或第一层仓库的分支、HEAD 与脏路径摘要。
 * main（可选 Candidate）只用于核实工作树。返回 Promise<DeliveryBaseline>，缺少 Git 时保留原因。 */
export async function captureDeliveryBaseline(root:Candidate,main?:Candidate):Promise<DeliveryBaseline> {
  try {
    const names=gitProject(root)?['.']:entries(root,{folders:1,entries:4096})
      .filter(entry=>entry.isDirectory()&&allowed(entry.name)&&lstatSync(join(root.path,entry.name,'.git'),{throwIfNoEntry:false}))
      .map(entry=>entry.name)
    if(!names.length)return {root:root.identity,repositories:[],reason:'当前目录没有可核实的 Git 仓库。'}
    if(names.length>12)throw Error(invalid)
    const repositories:DeliveryBaseline['repositories']=[]
    for(const name of names)repositories.push(await inspect(root,name,main,async(current,repo,copy)=>{
      const paths=await dirtyPaths(repo,copy)
      if(paths.length>512)throw Error(invalid)
      return {...current,dirty:paths.map(digest)}
    },true))
    return deliveryBaseline.parse({root:root.identity,repositories})
  } catch(error) {return {root:root.identity,repositories:[],reason:reason(error)}}
}

/** 在 copy（隔离 Candidate）中批量读取 repo（原仓 Candidate）内 files（相对路径数组）的普通文件对象号。
 * 返回 Promise<string[]>，只读实际文件，不执行仓库配置的过滤器，不写入对象库。 */
async function workingBlobs(repo:Candidate,copy:Candidate,files:{path:string}[]) {
  const root=verifyFiles(repo,files)
  const paths=files.map(file=>join(root,file.path))
  if(paths.some(path=>lstatSync(path).mode&0o111))throw Error(unsafe)
  const hashes=(await git(copy,['hash-object','--no-filters','--',...paths])).split('\n')
  if(hashes.length!==files.length||hashes.some(hash=>!/^[a-f0-9]{40}$/.test(hash)))throw Error(invalid)
  return hashes
}

/** 封存、预存提交意图及补推均从固定父提交读取普通文件原件，缺失的路径表示新增。 */
export async function deliveryBaseObjects(repo:Candidate,base:string,paths:string[]) {
  const tree=await git(repo,['--literal-pathspecs','ls-tree','-z',base,'--',...paths])
  const original=new Map<string,string>()
  for(const entry of tree.split('\0').filter(Boolean)) {
    const match=/^100644 blob ([a-f0-9]{40})\t(.+)$/.exec(entry)
    if(!match)throw Error(unsafe)
    original.set(match[2],match[1])
  }
  return original
}

/** 对 copy（隔离 Candidate）内 base（完整提交号 string）和 rows（Change[] 增量）读取逐文件旧对象。
 * working（string[]）为原始工作区对象，candidate（boolean）允许与已隔离的目标对象不同。返回逐路径指纹。 */
async function fingerprints(copy:Candidate,base:string,rows:Change[],working:string[],candidate:boolean,previous?:EditionFile[]) {
  const original=await deliveryBaseObjects(copy,base,rows.map(row=>row.path))
  return rows.map((row,index)=>{
    // 仅同卡返修传入已封存且写前复验的上版对象，兼容上版增量及完整 HEAD 补丁。
    const prior=previous?.find(file=>file.path===row.path)
    const head=original.get(row.path)??empty
    const before=prior?.after.startsWith(row.before)?prior.after:head
    const blob=candidate?row.blob:working[index]
    if(before===blob||!before.startsWith(row.before)||!blob.startsWith(row.blob))throw Error(unsafe)
    return {path:row.path,before:before===empty?'':'100644 '+before,after:'100644 '+blob,
      ...(head!==before?{headBefore:head===empty?'':'100644 '+head}:{}),
      working:working[index]===blob?undefined:'100644 '+working[index]}
  })
}

/** 在 root（Candidate）执行开发后，核对 baseline（DeliveryBaseline）和 diff（本轮实际补丁 string）。
 * main 指定所属主仓。previous 仅用于交付版本复验，Git 提交对账始终使用原始基线。 */
export async function collectDeliveryEvidence(root:Candidate,baseline:DeliveryBaseline,diff:string,main?:Candidate,
  previous?:EditionFile[]):Promise<DeliveryEvidence> {
  try {
    const prior=deliveryBaseline.parse(baseline)
    if(prior.root!==root.identity)throw Error(changed)
    if(prior.reason)return {root:root.identity,repositories:[],reason:prior.reason}
    if(!diff)throw Error(invalid)
    const groups=new Map<string,Change[]>()
    const single=gitProject(root)
    for(const row of deliveryChanges(diff,true)) {
      const [first,...rest]=row.path.split('/')
      const name=single?'.':first
      const rows=groups.get(name)??[]
      rows.push({...row,path:single?row.path:rest.join('/')})
      groups.set(name,rows)
    }
    const repositories:Repository[]=[]
    for(const [name,rows] of groups)repositories.push(await inspect(root,name,main,async(current,repo,copy)=>{
      const start=prior.repositories.find(row=>row.repository===name)
      if(!start||start.identity!==current.identity||start.head!==current.head||start.branch!==current.branch)throw Error(changed)
      const priorFiles=previous?.filter(file=>file.repository===name&&file.identity===current.identity&&
        file.branch===current.branch&&file.head===current.head)
      if(rows.some(row=>!allowed(row.path)||start.dirty.includes(digest(row.path))&&!priorFiles?.some(file=>file.path===row.path)))throw Error(unsafe)
      const blobs=await workingBlobs(repo,copy,rows)
      const files=await fingerprints(copy,current.head,rows,blobs,false,priorFiles)
      // 使用真实对象号反向应用整份补丁，不能仅凭客户端给出的路径或 index 头认领内容。
      const expanded=rows.map((row,i)=>({...row,before:files[i].before.slice(7)||empty,blob:blobs[i]}))
      await verifyPatch(copy,repo,expanded,single?1:2)
      return {...current,base:current.head,files}
    }))
    return deliveryEvidence.parse({root:root.identity,repositories})
  } catch(error) {return {root:root.identity,repositories:[],reason:reason(error)}}
}

/** 将 prepareDelivery 产生的 patches（CandidatePatch[]）固定到 root（Candidate）的实际分支和候选基线。
 * main（可选 Candidate）指定所属主仓。返回 Promise<DeliveryEvidence>，上游已包含的空候选无需再提交。 */
export async function candidateDeliveryEvidence(root:Candidate,patches:CandidatePatch[],main?:Candidate):Promise<DeliveryEvidence> {
  try {
    if(patches.length>12||new Set(patches.map(row=>row.repository)).size!==patches.length)throw Error(invalid)
    const repositories:Repository[]=[]
    for(const patch of patches) {
      if(!patch.files.length&&!patch.diff)continue
      repositories.push(await inspect(root,patch.repository,main,async(current,repo,copy)=>{
        const {metadata}=await deliveryMetadata(repo,main)
        if(patch.identity!==repo.identity+metadata.identity||current.head!==patch.head||current.branch!==patch.branch||
          !/^[a-f0-9]{40}$/.test(patch.base))throw Error(changed)
        if(patch.base!==patch.head)await git(copy,['merge-base','--is-ancestor',patch.head,patch.base])
        const rows=deliveryChanges(patch.diff)
        if(rows.length!==patch.files.length||rows.some(row=>!patch.files.includes(row.path)))throw Error(invalid)
        const working=await workingBlobs(repo,copy,rows)
        const files=await fingerprints(copy,patch.base,rows,working,true)
        await verifyPatch(copy,undefined,rows,1)
        return {...current,base:patch.base,files}
      }))
    }
    if(!repositories.length)throw Error(invalid)
    return deliveryEvidence.parse({root:root.identity,repositories})
  } catch(error) {return {root:root.identity,repositories:[],reason:reason(error)}}
}

/** 从已保存的 diff（string 原始快照）取出 remaining（未完成仓名 string[]）对应的完整补丁。
 * 返回 string；拒绝重复仓名、缺仓和截断，不允许降级为重放全部内容。 */
export function remainingDeliveryDiff(diff:string,remaining:string[]):string {
  if(!remaining.length||new Set(remaining).size!==remaining.length)return ''
  try {
    const rows=deliveryChanges(diff)
    if(remaining.includes('.'))return remaining.length===1?diff:''
    const missing=new Set(remaining)
    const parts:string[]=[]
    for(const row of rows) {
      const [name,...path]=row.path.split('/')
      if(!path.length)return ''
      if(remaining.includes(name)){missing.delete(name);parts.push(row.patch)}
    }
    return missing.size?'':parts.join('')
  } catch {return ''}
}

/** 查 copy（隔离 Candidate）里从 row.base（Repository 证据）到 head（当前对象号 string）的第一父链。
 * 返回唯一完整匹配的提交号 Promise<string | undefined>。路径、前后对象与模式须整组吻合，合并、回滚、
 * 部分文件或夹带其他改动均不能成为独立交付凭据。最多读取 64 个提交及 git() 限定的 1 MiB。 */
async function matchingCommit(copy:Candidate,row:Repository,head:string) {
  if(head===row.head||head===row.base)return
  const raw=await git(copy,['log','--first-parent','-m','--max-count=64','--format=%H %P','-z','--raw',
    '--no-abbrev','--no-renames','--no-ext-diff','--no-textconv',row.base+'..'+head,'--'])
  if(!raw.endsWith('\0')||raw.includes('\uFFFD'))throw Error(history)
  const fields=raw.slice(0,-1).split('\0')
  const files=new Map(row.files.map(file=>[file.path,file]))
  let parent=head,match:string|undefined
  for(let i=0;i<fields.length;) {
    const [id,...parents]=fields[i++].split(' ')
    if(id!==parent||!parents[0])throw Error(history)
    parent=parents[0]
    let count=0,hits=0
    // --raw -z 将元数据和路径分隔；逐对读取，不能让特殊文件名伪造下一条提交头。
    while(i<fields.length&&/^\n?:/.test(fields[i])) {
      const entry=/^\n?:([0-7]{6}) ([0-7]{6}) ([a-f0-9]{40}) ([a-f0-9]{40}) [A-Z]$/.exec(fields[i++])
      if(!entry||!fields[i])throw Error(history)
      const file=files.get(fields[i++])
      count++
      if(!file)continue
      const before=entry[3]===empty?'':entry[1]+' '+entry[3]
      const after=entry[4]===empty?'':entry[2]+' '+entry[4]
      if((file.headBefore??file.before)!==before||file.after!==after)throw Error(unsafe)
      hits++
    }
    if(!hits)continue
    if(match||parents.length!==1||hits!==files.size||hits!==count)throw Error(unsafe)
    match=id
  }
  if(parent!==row.base)throw Error(history)
  return match
}

/** 在 root（Candidate）核验保存的 evidence（可选 DeliveryEvidence）和 main（可选工作树主仓 Candidate）。
 * 返回 Promise<DeliveryAudit>。每仓独立核验，任一仓无法确认时禁止重试剩余仓库。完全离线，不推断推送。 */
export async function reconcileDelivery(root:Candidate,evidence?:DeliveryEvidence,main?:Candidate):Promise<DeliveryAudit> {
  const audit:DeliveryAudit={state:'unknown',checkedAt:Date.now(),push:'unknown',repositories:[],remaining:[]}
  const parsed=deliveryEvidence.safeParse(evidence)
  if(!parsed.success)return {...audit,reason:invalid}
  const stored=parsed.data
  if(stored.root!==root.identity)return {...audit,reason:changed}
  if(stored.reason||!stored.repositories.length)return {...audit,reason:stored.reason||invalid}
  const names=new Set(stored.repositories.map(row=>row.repository))
  if(names.size!==stored.repositories.length||names.size>1&&names.has('.'))return {...audit,reason:invalid}
  for(const row of stored.repositories) {
    const {repository,branch,base}=row
    const report:RepositoryAudit={repository,branch,base}
    try {
      const paths=new Set(row.files.map(file=>file.path))
      if(paths.size!==row.files.length||row.files.some(file=>!allowed(file.path)||file.before===file.after))throw Error(invalid)
      const finding=await inspect(root,repository,main,async(current,repo,copy)=>{
        if(current.identity!==row.identity||current.branch!==branch)throw Error(changed)
        const commit=await matchingCommit(copy,row,current.head)
        if(!commit) {
          const blobs=await workingBlobs(repo,copy,row.files)
          if(row.files.some((file,i)=>(file.working??file.after)!=='100644 '+blobs[i]))throw Error(unsafe)
        }
        const dirty=(await dirtyPaths(repo,copy)).length>0
        return {commit,dirty}
      },true)
      Object.assign(report,finding)
    } catch(error) {report.reason=reason(error)}
    audit.repositories.push(report)
  }
  const done=audit.repositories.filter(row=>row.commit).length
  const unknown=audit.repositories.find(row=>row.reason)
  if(unknown)audit.reason=unknown.reason
  else audit.remaining=audit.repositories.filter(row=>!row.commit).map(row=>row.repository)
  audit.state=done===audit.repositories.length?'verified':done?'partial':unknown?'unknown':'pending'
  audit.checkedAt=Date.now()
  return audit
}

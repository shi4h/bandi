import {randomUUID} from 'node:crypto'
import {lstatSync} from 'node:fs'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {agentRoles,proposalBody,type CallTrace,type Job} from '../shared/agent'
import {z} from 'zod'
import {checkedDependencies,flowChoice,type FlowStep,type ModuleReceipt} from '../shared/ownerFlow'
import type {Candidate} from '../shared/projectIndex'
import {checkedRoot,git,gitChangedFiles,gitProject,sameChangedFiles} from './agentWorkspace'
import {digest,gitScope,linked} from './checkoutGitScope'
import {queryOptions} from './workbenchGit'
import {readCheckoutTextSync,resolveCheckoutItem} from './checkoutFiles'
import {directory} from './projectIndex'
import {parseProposal,proposalValue} from './proposal'
import {fingerprint} from './queueRecords'

const modules=[
  {label:'前端',intent:/前端|\bfrontend\b/i,folders:['frontend','front-end','web','client']},
  {label:'后端',intent:/后端|服务端|\bbackend\b/i,folders:['backend','back-end','server','api']},
  {label:'移动端',intent:/移动端|手机端/,folders:['mobile','app']},
  {label:'管理端',intent:/管理端|管理后台/,folders:['admin','console']}
]

// 只认并列的开发对象或逐项明确的修改要求。调用已有接口、查阅或联调提及的模块不取得写入分工。
const moduleList=new RegExp('(?:'+modules.map(item=>item.intent.source).join('|')+')','gi')
function developmentTargets(text:string,scope=false) {
  const targets=new Set<string>()
  // “这部分别核实”仍有否定含义。只在判断限制时排除明确的“分别核实”。
  const restrictions=text.replace(/(?<!部)分别核实/g,' ')
  if(/不|无须|无需|别|勿|禁止|保持|排除|仅|只|参考|参照|对照|对比|沿用|基于|除外|\b(?:not|only|except|without|ignore|reference)\b/i.test(restrictions))return targets
  for(const clause of text.split(scope?/[、，,。；;\n]/:/[，,。；;\n]/)) {
    if(/调用|既有|现有|已有|复用|对接|依赖|读取|查询|使用|消费|接入|联调|只读|\b(?:existing|use|call|consume)\b/i.test(clause))continue
    // 核实对象和“修改情况”等描述不构成开发授权，保留前面已明确要求的开发。
    const [part]=clause.split(/(?:分别|逐项)核实/,1)
    const development=/开发|新增|修改|改造|实现|更新|调整|修复|增加/.test(part)
    if(!development&&part!==clause)continue
    const between=part.split(moduleList).slice(1,-1)
    if(between.length) {
      if(!between.every(word=>/^(?:和|与|及|、|\+|&|and)$/i.test(word.trim())))continue
    } else if(!scope&&!development)continue
    for(const item of modules)if(item.intent.test(part))targets.add(item.label)
  }
  return targets
}

/** 在 root（项目 Candidate）下按 task（本轮用户原话）绑定独立子仓或同仓模块。input 为方案回合 UUID。
 * 只使用宿主枚举的首层目录，重名、嵌套、外部 Git 指针或不完整时交给常规执行器串行处理。 */
export function flowCandidates(root:Candidate,task:string,input:string,worktrees=false):FlowStep[]|undefined {
  const targets=developmentTargets(task)
  const requested=modules.filter(item=>targets.has(item.label))
  if(requested.length<2||gitProject(root)!==worktrees)return
  const steps:FlowStep[]=[]
  for(const {label,folders} of requested) {
    const choices=folders.filter(name=>lstatSync(join(checkedRoot(root),name),{throwIfNoEntry:false})?.isDirectory())
    if(choices.length!==1)return
    const folder=choices[0],child=directory(join(root.path,folder))
    const marker=lstatSync(join(child.path,'.git'),{throwIfNoEntry:false})
    if(worktrees?!!marker:!marker?.isDirectory())return
    steps.push({number:steps.length+1,id:randomUUID(),input,identity:child.identity,role:'development',label,folder,after:[],status:'pending'})
  }
  steps.push({number:steps.length+1,id:randomUUID(),input,identity:root.identity,role:'test',label:'联测',after:steps.map(step=>step.number),status:'pending'})
  return steps
}

/** 复用 Windows 的保守配置检查，拒绝过滤器和外部配置。 */
export function flowScope(root:Candidate,main?:Candidate) {
  const path=checkedRoot(root)
  const marker=join(path,'.git')
  const input={root:path,allowedRoots:main?[checkedRoot(main)]:[],verify:()=>checkedRoot(root),allow:()=>false}
  const admin=main?linked(input,marker).admin:directory(marker).path
  if(['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','index.lock','sequencer'].some(name=>
    lstatSync(join(admin,name),{throwIfNoEntry:false})))throw Error('存在未结束的 Git 操作，请核对冲突现场。')
  queryOptions(path,['status'],main?.path)
  const scope=gitScope(input)
  if(!scope?.head||scope.branch==='分离头指针')throw Error('并行工作树需要可核实的原分支和提交。')
  return {...scope,head:scope.head}
}

/** 同仓只从普通主检出的已知干净提交分工。 */
export async function flowBase(root:Candidate) {
  const scope=flowScope(root)
  const index=await git(root,['ls-files','-v','--stage','-z'],true)
  if(!index||index.includes('\uFFFD')||index.split('\0').some(row=>row&&!/^H 100(?:644|755) [0-9a-f]{40} 0\t/.test(row))||
    (await gitChangedFiles(root))?.length!==0||flowScope(root).identity!==scope.identity)
    throw Error('并行工作树需要干净且可核实的原分支和提交。')
  return {head:scope.head,branch:scope.branch,identity:scope.identity}
}

/** 按 steps（本轮可选 FlowStep[]）生成依赖提示，返回字符串。角色、路径与权限均由宿主绑定。 */
export function flowPrompt(steps?:FlowStep[]) {
  if(!steps)return ''
  return '\n本轮候选：'+JSON.stringify(steps.map(({number,label})=>({number,label})))+
    '。允许在四项方案外增加 steps 数组，仅用本轮编号声明先后依赖，末项联测须覆盖全部上游。相互独立的职责可以并行。默认依赖：'+
    JSON.stringify(steps.map(({number,after})=>({number,after})))
}

/** 严格解析 text（完整分析回复），仅对 steps（本轮已绑定候选）接受依赖建议，返回原始四项方案和已验证分工。 */
export function flowProposal(text:string,steps?:FlowStep[]) {
  if(!steps)return {body:parseProposal(text)}
  try {
    const parsed=proposalBody.extend({steps:z.array(flowChoice).max(5).optional()}).parse(proposalValue(text))
    const {steps:choices,...proposal}=parsed
    const body=parseProposal(JSON.stringify(proposal))
    if(choices)for(const choice of checkedDependencies(choices,steps.length))steps[choice.number-1].after=choice.after
    // 方案只能收窄用户原话。原独立子仓的旧方案允许仅以功能名描述范围。
    if(steps.at(-1)?.base||modules.some(item=>item.intent.test(body.scope))) {
      const targets=developmentTargets(body.scope,true)
      if(steps.some(step=>step.folder&&!targets.has(step.label)))return {body}
    }
    return {body,steps}
  }catch {throw Error('方案或子步骤格式无效，请重新分析。')}
}

/** 核对 root（已授权项目）与 step（宿主子步骤）的绑定，返回实际 Candidate。拒绝目录更换与非白名单路径。 */
export function stepRoot(root:Candidate,step:FlowStep,moduleIdentity?:string|null) {
  if(step.unit&&step.folder&&moduleIdentity!==undefined) {
    const base=checkedRoot(root)
    const child=directory(resolveCheckoutItem(base,step.folder))
    if(moduleIdentity!==null&&child.identity!==moduleIdentity)throw Error('模块目录已更换，请重新核实方案。')
    for(const read of step.unit.reads) {
      const current=directory(resolveCheckoutItem(base,read.folder))
      if(moduleIdentity===step.identity&&current.identity!==read.identity)throw Error('只读目录已变化，请重新分析。')
    }
    return child
  }
  if(!step.folder||!modules.some(item=>item.label===step.label&&item.folders.includes(step.folder!)))throw Error('子仓范围无效。')
  const child=directory(join(checkedRoot(root),step.folder))
  const marker=lstatSync(join(child.path,'.git'),{throwIfNoEntry:false})
  if(moduleIdentity===undefined) {
    if(child.identity!==step.identity||!marker?.isDirectory())throw Error('子仓已更换，请重新核实方案。')
  } else if(marker||moduleIdentity!==null&&child.identity!==moduleIdentity)throw Error('模块目录已更换，请重新核实方案。')
  return child
}

/** 根据模块原始回合、尝试及调用编号查证完整档案。暂停继续时同一回合会有多个尝试。 */
function moduleCall(db:DatabaseSync,scope:string,job:Job,step:FlowStep,source:string,id:string) {
  if(!job.taskId||!job.confirmedPlan||!step.folder||!step.version||step.input!==job.confirmedPlan.job)return
  const row=db.prepare(`SELECT t.body,j.body AS original FROM local_projects.agent_traces t JOIN local_projects.jobs j ON j.id=t.job
    WHERE t.job=? AND t.id=? AND j.scope=? AND j.project=? AND json_extract(j.body,'$.taskId')=?
      AND json_extract(j.body,'$.confirmedPlan.job')=? AND json_extract(j.body,'$.confirmedPlan.execution')=?`)
    .get(source,id,scope,job.project,job.taskId,step.input,job.confirmedPlan.execution)
  if(!row)return
  const trace:CallTrace=JSON.parse(String(row.body))
  if(!trace?.finished||!trace.reply||!trace.attempt||trace.failed||trace.stopped||trace.truncated||trace.id!==id||
    step.unit&&trace.unit!==step.id||trace.role!==agentRoles[step.role]||trace.stage!==trace.role+' · '+step.folder)return
  const seal=fingerprint([source,step.input,step.id,step.version,step.output,step.checkout,trace])
  return {trace,seal,original:row.original}
}

export function moduleReceipt(db:DatabaseSync,scope:string,job:Job,step:FlowStep,id:string):ModuleReceipt|undefined {
  const call=moduleCall(db,scope,job,step,job.id,id)
  if(call&&job.attempt&&call.trace.attempt===job.attempt&&step.version)
    return {job:job.id,attempt:job.attempt,trace:id,version:step.version,seal:call.seal}
}

/** 返回原始开发调用（含当时的客户端身份），缺档、截断或绑定不符时不提供复用依据。 */
export function moduleTrace(db:DatabaseSync,scope:string,job:Job,step:FlowStep):CallTrace|undefined {
  const receipt=step.receipt
  if(step.status!=='done'||!receipt||receipt.version!==step.version)return
  const call=moduleCall(db,scope,job,step,receipt.job,receipt.trace)
  if(!call||call.trace.attempt!==receipt.attempt||call.seal!==receipt.seal)return
  if(step.unit&&step.after.some(number=>{
    const source=job.flow?.[number-1]
    const receipt=source?.receipt
    return !receipt||!call.trace.dependencies?.some(dep=>dep.from===source.id&&dep.to===step.id&&
      dep.version===receipt.version&&dep.trace===receipt.trace&&dep.attempt===receipt.attempt)
  }))return
  // 复用和签收都回查来源回合。暂停继续可换尝试，原模块仍须指向落盘时的同一份回执。
  const original:Job=JSON.parse(String(call.original))
  const completed=original.flow?.find(item=>item.id===step.id)
  if(original.id!==receipt.job||original.origin!==job.origin||original.tree!==job.tree||original.cwd!==job.cwd||
    original.commandWriteDenied||completed?.status!=='done'||completed.version!==step.version||completed.input!==step.input||
    !completed.receipt||fingerprint(completed.receipt)!==fingerprint(receipt))return
  return call.trace
}

/** 只给确认的直接下游汇总一次。受托返修必须以最新模块回执重建通知。 */
export function dependencyNotice(db:DatabaseSync,scope:string,job:Job,recipient:FlowStep|undefined,
    products:Map<string,()=>boolean>|undefined) {
  if(!recipient?.after.length||job.verification?.attempt&&!job.flow?.[0].unit)return
  const sources=recipient.after.map(number=>job.flow![number-1])
  const dependencies=sources.map(source=>{
    if(!source.receipt)throw Error('上游回执不完整，请重新核实。')
    const {version,attempt,trace}=source.receipt
    return {from:source.id,to:recipient.id,label:source.label,version,attempt,trace}
  })
  const prompt='\n依赖完成通知（仅供核对，不授予操作权限）：'+
    dependencies.map(entry=>entry.label+' · '+entry.version).join('、')
  // 通知只列直接来源。联测或多级分工还要核实其全部上游的实际检出，不能用旧回执代替现场。
  const required=new Set(sources)
  for(const source of required)for(const number of source.after)required.add(job.flow![number-1])
  const receipts=[...required].map(source=>({source,trace:source.receipt?.trace,version:source.version}))
  const current=(sending:boolean)=>{
    if(sending&&recipient.role==='test'&&recipient.checkout&&!products?.get(recipient.id)?.())return false
    return receipts.every(({source,trace,version})=>trace&&source.version===version&&
      moduleTrace(db,scope,job,source)?.id===trace&&(!sending||products?.get(source.id)?.()))
  }
  return {dependencies,prompt,current}
}

/** 核实 root（Candidate）当前分支、索引和所有可见增量的内容版本，返回 Promise<string | undefined>。
 * 不完整、特殊文件和并发变更均放弃复用。只持久化摘要，原文件内容留在本机。 */
export async function workspaceVersion(root:Candidate,remember?:(current:()=>boolean)=>void):Promise<string|undefined> {
  try {
    if(!gitProject(root))return
    const scope=remember?flowScope(root):undefined
    const ref=await git(root,['rev-parse','--verify','HEAD'])
    const files=await gitChangedFiles(root)
    if(!files||files.length>80)return
    const index=await git(root,['ls-files','--stage','-z'],true)
    if(index.includes('\uFFFD')||/^160000 /m.test(index.replaceAll('\0','\n')))return
    const changes=()=>files.map(path=>{
      if(!lstatSync(join(checkedRoot(root),path),{throwIfNoEntry:false}))return [path,null]
      const file=readCheckoutTextSync(root.path,path)
      return [path,file.version,digest(file.text)]
    })
    const changed=changes()
    if(ref!==await git(root,['rev-parse','--verify','HEAD'])||JSON.stringify(files)!==JSON.stringify(await gitChangedFiles(root)))return
    const branch=await git(root,['symbolic-ref','HEAD'])
    const version=(rows:ReturnType<typeof changes>)=>digest(JSON.stringify([root.identity,ref,branch,index,rows]))
    const saved=version(changed)
    if(remember&&scope) {
      if(scope.head!==ref||'refs/heads/'+scope.branch!==branch||flowScope(root).identity!==scope.identity)return
      remember(()=>flowScope(root).identity===scope.identity&&sameChangedFiles(root,files)&&version(changes())===saved)
    }
    return saved
  }catch {return}
}

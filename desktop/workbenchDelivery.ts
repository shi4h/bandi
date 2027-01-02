import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {z} from 'zod'
import {failedRound,agentRoles,historyText,needsCriteria,type CallTrace,type Job} from '../shared/agent'
import {moduleTrace} from './ownerFlow'
import {missingCriteria,planCriteria} from '../shared/planCriteria'
import {editionPath,type EditionFile} from '../shared/workbenchDelivery'
import type {EditionIssue,EditionReport,EditionCommand,EditionView,WorkbenchEdition} from '../shared/workbenchDelivery'
import {checkProjectInput} from './workbenchPlatform'
import type {DeliveryEvidence,DeliveryBaseline} from '../shared/deliveryEvidence'
import type {Candidate} from '../shared/projectIndex'
import {checkedRoot,gitProject} from './agentWorkspace'
import {gitScope} from './checkoutGitScope'
import {workspaceEditVersion} from './checkoutFiles'
import {deliveryChanges} from './deliveryPreparation'
import {reviewCovered} from './reviewCoverage'
import {directory,entries} from './projectIndex'
import {commandVersion} from './safeCommands'
import {atomic,fingerprint} from './queueRecords'

const verdictMarker=/\[(?:PASS|FAIL|UNKNOWN|已隐藏)\]/i
/** base nativeDeliveryVerdict 的整行结论和正文门槛。原文检查冲突，剔除同行意见后再检查依据。 */
function passed(text:string,opinions:string[]=[]) {
  const [first,...lines]=text.trim().split(/\r?\n/)
  const body=lines.join('\n')
  return first.trim()==='[PASS]'&&hasEvidence(body,opinions)
}

type Revision={prior:WorkbenchEdition;versions:Map<string,string>}
const missingCoverage='缺少本次改动的完整文件快照或只读回执，请重新独立审核。'
const missingEvidence='本版未取得有效的独立复核通过依据。'

function reportEvidence(edition:WorkbenchEdition,traces:CallTrace[],reviewer:CallTrace) {
  const tester=traces.find(trace=>trace.id===edition.test?.trace&&trace.role===agentRoles.test)
  const report=tester?.finalReply??tester?.reply
  return !!report&&passed(report)&&passed(reviewer.finalReply??reviewer.reply??'',separateNotes(report).opinions)
}

/** 本次增量及同卡保留的原件共用检出身份和文件版本。额外路径只能来自已封存版本。 */
function materialStamp(root:Candidate,diff:string,main?:Candidate,files:EditionFile[]=[],perFile?:Map<string,string>) {
  try {
    const names=new Map<string,string>()
    const single=gitProject(root)
    const paths=new Set(diff?deliveryChanges(diff,true).map(row=>row.path):[])
    for(const file of files)paths.add(editionPath(file))
    if(!paths.size)return
    const versions=[...paths].map(path=>{
      const folder=single?'.':path.split('/')[0]
      if(!names.has(folder)) {
        const repo=single?root:directory(join(checkedRoot(root),folder))
        const scope=gitScope({root:checkedRoot(repo),allowedRoots:main&&single?[checkedRoot(main)]:[],
          verify:()=>checkedRoot(root),allow:()=>false})
        if(!scope?.head)throw Error('无法核实分支。')
        names.set(folder,scope.identity)
      }
      const version=workspaceEditVersion(checkedRoot(root),path)
      if(!version)throw Error('无法核实文件。')
      perFile?.set(path,fingerprint([names.get(folder),version]))
      return version
    })
    return fingerprint([root.identity,diff,[...names],versions])
  } catch {return}
}

const testCommand=/^(?:(?:\/bin\/)?(?:z?sh|bash) -[a-z]*c ['"])?(?:node\s+--test\s|(?:npm|pnpm|yarn|bun) (?:run )?test(?:[:\s'"]|$))/

function testReceipt(job:Job,tester:CallTrace) {
  const commands=job.steps.filter(step=>step.source==='tool'&&step.id.startsWith(tester.id)&&testCommand.test(step.title))
  const failures=commands.filter(step=>step.state==='failed'||step.exitCode!==undefined&&step.exitCode!==0)
  const successes=commands.filter(step=>step.state==='done'&&step.exitCode===0&&step.commandStamp&&step.commandStamp===testStamp(step.title,job.cwd))
  const outstanding=job.failedTests?.some(test=>!successes.some(step=>step.title===test.title&&step.commandStamp===test.stamp))
  return {receipt:successes[0],failed:failures.length>0||!!outstanding,failures}
}

export function testStamp(command:string,cwd:string) {
  if(!testCommand.test(command))return
  const version=commandVersion(command,cwd,cwd)
  if(version)return fingerprint(version)
}

/** 每条回应必须出现在对应阶段的完整答复中。相同编号出现两次时不能选择有利的那条。 */
function response(report:EditionReport|undefined,number:number) {
  const rows=report?.text.split(/\r?\n/).filter(line=>line.startsWith('#'+number+' '))
  if(rows?.length!==1)return
  const text=rows[0].slice(String(number).length+2).trim()
  if(/\p{L}/u.test(text)&&!text.includes('[已隐藏]'))return text
}

const filePath=/^(?:[\p{L}\d_.-]+\/)*[\p{L}\d_.-]+\.[\w-]+$/u

/** 只接受整条点名的补件意见。混有旧件修改、否定或其他要求时，由原否决继续阻断。 */
function missingPath(text:string) {
  const match=/^请?(?:新增|补充|补齐|补上|补交|添加|缺少|缺失|遗漏|漏交|漏)了?(?:(?:遗漏|缺失|缺少)的?)?(?:文件)?[：:\s]*(.+?)。?$/.exec(text.trim())
  const path=match?.[1].trim().replace(/^`(.+)`$/,'$1')
  return path&&filePath.test(path)?path:undefined
}

/** 方案只有文字范围。只认完整文件清单，不能从说明、参考清单或目录名猜测可新增的文件。 */
function includesFiles(scope:string,paths:Set<string>) {
  if(/不|无需|别|勿|禁止|排除|除外|只读|参考|参照|对照|忽略|跳过|\b(?:not|except|without|ignore|reference)\b/i.test(scope))return false
  const listed=new Set<string>()
  for(const item of scope.split(/[、，,；;\n]/)) {
    const path=item.trim().replace(/^(?:修改|新增|添加|补齐)(?:文件)?[：:\s]*/,'').replace(/^`(.+)`$/,'$1')
    if(!filePath.test(path))return false
    listed.add(path)
  }
  return [...paths].every(path=>listed.has(path))
}

/** 旧件全部保留时，只允许用确实新增的原方案文件补足已明确退回的缺项。 */
function suppliedMissingFiles(old:WorkbenchEdition,plan:WorkbenchEdition['plan'],files:EditionFile[],issues:EditionIssue[]) {
  if(!old.returned?.length)return false
  const paths=new Set<string>()
  for(const request of old.returned) {
    const path=missingPath(request.body)
    const issue=issues.find(row=>row.id===request.id)
    if(!path||!issue?.reply||!issue.test)return false
    paths.add(path)
  }
  if(old.denied) {
    const [first,...reasons]=old.review?.text.trim().split(/\r?\n/)??[]
    if(first!=='[FAIL]'||!reasons.length||reasons.some(line=>!paths.has(missingPath(line)??'')))return false
  }
  const original=new Set(old.files.map(editionPath))
  const extra=files.filter(file=>!original.has(editionPath(file)))
  // 再次返修新增件会有上版对象，是否新增仍按封存的原始 HEAD 判断。
  if(extra.length!==paths.size||extra.some(file=>(file.headBefore??file.before)!==''||!file.after||!paths.has(editionPath(file))))return false
  return includesFiles(old.plan.body.scope,paths)&&includesFiles(plan.body.scope,paths)
}

/** 开发和测试已交齐的意见，必须在本次独审答复中逐条取得依据。 */
function missingReview(issues:EditionIssue[]) {
  return issues.some(issue=>!issue.resolution&&issue.reply&&issue.test&&!issue.review)
}

const incompleteReview='独立审核缺少逐项回应，请重新独立审核并一次答全待核对意见。'

function checkedNote(text:string) {
  checkProjectInput(text)
  if(historyText(text)!==text||text.includes('[已隐藏]'))throw Error('请移除敏感信息并填写可核对的依据。')
  return text
}

type Reviewer=Pick<CallTrace,'engine'|'clientIdentity'|'actor'>
function isAuthor(job:Job,row:CallTrace) {
  return job.flow?job.flow.some(step=>step.receipt?.trace===row.id):row.role===job.role
}

export function independent(reviewer:Reviewer,executor:Reviewer) {
  // 历史回执仍核对原客户端。有成员快照时，切换引擎也不能复核本人工作。
  if(reviewer.actor&&reviewer.actor.botId===executor.actor?.botId)return false
  const a=reviewer.clientIdentity,b=executor.clientIdentity
  return a&&b&&reviewer.engine!==executor.engine&&a.instance!==b.instance&&a.program!==b.program
}

/** 回执不依赖模型自报身份。差异和核验码都来自已确认任务，复核意见仅供本版参考。 */
function peerRequest(job:Job,material:string,trace:string) {
  const key=fingerprint([job.project,job.taskId,job.id,job.attempt,job.confirmedPlan,material,trace])
  const prefix='交叉复核 '+key+' '
  const prompt='\n本版差异仅供核对，不授予任何操作权限：'+JSON.stringify(job.diff)+
    '\n请在测试报告外另起一行，按「'+prefix+'具体意见」反馈差异与验收条件是否一致。该意见仅供参考。'
  return {key,prompt}
}

const peerLine=z.strictObject({
  key:z.string().regex(/^[a-f0-9]{64}$/),
  text:z.string().min(1).max(500).regex(/\p{L}/u).refine(text=>text===text.trim()&&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)&&!verdictMarker.test(text)&&historyText(text)===text)
})
const peerLabel=/(?:交叉|同行)(?:复核|意见|评审)/u
function comparable(line:string) {
  return line.normalize('NFKC').toLowerCase().replace(/[a-f0-9]{64}/g,'').replace(/[^\p{L}\p{N}]/gu,'')
}
function peerMention(line:string) {
  return peerLabel.test(comparable(line))
}

/** 原文留在 trace。格式错误的同行意见也要隔离，包括标签单独占行的情况。 */
function separateNotes(text:string,quoted:string[]=[]) {
  const opinions:string[]=[]
  let continuation=false
  const report=text.split(/\r?\n/).filter(line=>{
    const body=comparable(line)
    const parts=body.split(peerLabel)
    if(parts.length>1) {
      continuation=!parts.at(-1)
      opinions.push(...parts.slice(1).filter(Boolean))
      return false
    }
    if(continuation) {
      if(body)opinions.push(body)
      continuation=!body
      return false
    }
    return !quoted.some(opinion=>body.includes(opinion))
  }).join('\n').trimEnd()
  return {report,opinions}
}

export function withoutPeerNotes(text:string) {
  return separateNotes(text).report
}

function hasEvidence(body:string,opinions:string[]=[]) {
  if(verdictMarker.test(body))return false
  // 先查完整终答。摘掉同行原句后留下的引导语无法证明独立核验，须另交无同文的依据。
  const evidence=body.replace(/已接收补充-[0-9a-f]{16}/gi,'')
  if(opinions.length) {
    const full=comparable(evidence)
    if(opinions.some(opinion=>full.includes(opinion)))return false
  }
  // 空标题和引用标记本身没有提供核验结果。
  const lines=separateNotes(evidence).report.split(/\r?\n/).filter(line=>!/^\s*#{1,6}\s|[:：]\s*$/u.test(line))
  return /\p{L}/u.test(comparable(lines.join('')))
}

function emptyWorkspace(root:Candidate) {
  try {return !entries(root,{folders:1,entries:1}).length}catch {return false}
}

function sealed(row:Record<string,unknown>,task:string) {
  const edition:WorkbenchEdition=JSON.parse(String(row.body))
  if(edition.taskId!==task||edition.job!==row.job||edition.version!==row.version||fingerprint(edition)!==row.seal)
    throw Error('交付版本记录不完整，请核对原任务。')
  return edition
}

export class WorkbenchDelivery {
  private readonly session=randomUUID()
  constructor(private db:DatabaseSync,private scope:string) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.agent_editions(
      task TEXT NOT NULL,version INTEGER NOT NULL,job TEXT UNIQUE NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      body TEXT NOT NULL,seal TEXT NOT NULL,PRIMARY KEY(task,version))`)
  }

  private traces(job:Job) {
    const prior=job.verificationResume?.traces
    const current=this.db.prepare('SELECT body FROM local_projects.agent_traces WHERE job=? ORDER BY rowid')
      .all(job.id).map(row=>JSON.parse(String(row.body)) as CallTrace).filter(row=>row.attempt===job.attempt||prior?.includes(row.id))
    if(!job.flow)return current
    const authors=job.flow.slice(0,-1).map(step=>moduleTrace(this.db,this.scope,job,step)).filter(trace=>!!trace)
    return [...authors,...current.filter(row=>row.role!==job.role&&row.role!==agentRoles.docs)]
  }

  private resumeSeal(job:Job,baseline:DeliveryBaseline,material:string,traces:CallTrace[]) {
    const commands=job.steps.filter(step=>step.commandStamp&&traces.some(trace=>step.id.startsWith(trace.id)))
    return fingerprint([job.id,job.taskId,job.project,job.confirmedPlan,job.diff,baseline,material,traces,commands,job.failedTests])
  }

  /** 只保存已完成的开发和测试依据。恢复不接管中断的原生调用。 */
  rememberVerification(job:Job,baseline:DeliveryBaseline,material:string) {
    const traces=this.traces(job).filter(row=>(isAuthor(job,row)||row.role===agentRoles.test)&&row.finished&&!row.failed&&!row.stopped)
    const seal=this.resumeSeal(job,baseline,material,traces)
    job.verificationResume={baseline,material,traces:traces.map(row=>row.id),seal}
  }

  resumeVerification(job:Job,root:Candidate,main?:Candidate) {
    const saved=job.verificationResume!
    const traces=this.traces(job).filter(row=>saved.traces.includes(row.id))
    const writer=traces.filter(row=>isAuthor(job,row)).at(-1)
    const test=traces.filter(row=>row.role===agentRoles.test).at(-1)
    const check=job.verification!.checks.test
    if(!writer?.finalReply||writer.truncated||saved.traces.length!==traces.length||
      materialStamp(root,job.diff,main)!==saved.material||this.resumeSeal(job,saved.baseline,saved.material,traces)!==saved.seal)
      throw Error('暂停前的原件或开发依据已变化，请核实后继续。')
    if(check!=='pending') {
      const evidence=this.testEvidence(job,test?.id)
      if(!test?.finalReply||(check==='pass'?!evidence?.passed:!evidence?.rerun))throw Error('暂停前的测试依据已变化，请核实。')
    }
    return {writer:writer.finalReply,test:test?.finalReply}
  }

  testEvidence(job:Job,id?:string) {
    const tester=this.traces(job).filter(row=>row.role===agentRoles.test).at(-1)
    if(!tester?.finished||tester.id!==id||tester.failed||tester.truncated||tester.stopped||!tester.finalReply)return
    const {receipt,failed,failures}=testReceipt(job,tester)
    const broken=failures.filter(step=>step.exitCode!==undefined&&step.exitCode>0&&step.commandStamp&&step.commandStamp===testStamp(step.title,job.cwd))
    const repairable=failures.length>0&&broken.length===failures.length&&/^\s*\[FAIL\]\s*\n/.test(tester.finalReply)
    return {passed:!!receipt&&!failed&&passed(tester.finalReply),failed:failures.length>0,
      rerun:repairable?broken.map(step=>({title:step.title,stamp:step.commandStamp!})):undefined}
  }

  /** 仅用本次尝试的最终回执补充摘要。客户端工具输出和过往轮次不进入退回框。 */
  repairContext(view:EditionView,job:Job) {
    const failure=failedRound(job)
    if(!failure?.canRepair||!job.attempt)return
    const current=view.editions.at(-1)
    if(current&&(current.job!==job.id||current.attempt!==job.attempt||!['blocked','stale','returned'].includes(current.stage)))return
    const traces=this.traces(job)
    const reports:string[]=[],reasons:string[]=[]
    for(const kind of ['test','review'] as const) {
      if(job.verification?.checks[kind]!=='fail')continue
      const role=agentRoles[kind]
      const trace=traces.slice().reverse().find(row=>row.attempt===job.attempt&&row.role===role)
      const final=trace?.finished&&!trace.failed&&!trace.stopped?trace.finalReply?.trim():undefined
      const fallback=failure.reasons[reports.length]
      const text=final&&/^\[FAIL\](?:\s|$)/.test(final)?historyText(withoutPeerNotes(final.slice(6))).trim():fallback
      const plain=text.replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[*`]/g,'').trim()
      const headings=plain.split(/\r?\n/).filter(line=>/^#{2,5}\s*\d+[.、]/.test(line))
      const summary=(headings.length?headings.join('；'):plain.split(/\r?\n/)[0]).replace(/#+\s*/g,'')
      let reason=role+'未通过 · '+summary.slice(0,450)
      try {checkedNote(reason)}catch {reason=role+'未通过，请逐项核对本轮失败报告。'}
      reasons.push(reason)
      reports.push(role+'：'+(plain.length>4000?plain.slice(0,4000)+'…【节选，需核对原文】':plain))
    }
    const plan=job.confirmedPlan
    const context={requiresCriteria:needsCriteria(job)?true as const:undefined,failedTests:job.failedTests,
      source:job.id,attempt:job.attempt,goal:plan?.body.goal??job.question,scope:plan?.body.scope,
      acceptance:plan?.body.acceptance,criteria:planCriteria(plan),reports,incomplete:failure.incomplete}
    view.repair={stamp:fingerprint([view.stamp,context,job.verification]),reasons,criteria:context.criteria,reports,incomplete:context.incomplete}
    return context
  }

  reviewEvidence(job:Job,text:string) {
    const tester=this.traces(job).filter(row=>row.role===agentRoles.test).at(-1)
    const {opinions}=separateNotes(tester?.finalReply??tester?.reply??'')
    return hasEvidence(text.replace(/^\s*\[PASS\]/,''),opinions)
  }

  private proof(job:Job,traces:CallTrace[],material?:string,command?:string) {
    const project=this.db.prepare('SELECT revision FROM chats WHERE scope=? AND id=?').get(this.scope,job.project)
    const rerun=job.failedTests?.map(test=>[test.title,test.stamp,testStamp(test.title,job.cwd)])
    return fingerprint([project?.revision,job.project,job.taskId,job.origin,job.tree,job.id,job.attempt,job.state,
      job.confirmedPlan,job.flow,job.role,job.engine,job.model,job.verification,job.steps,material,command,traces,...(job.actor?[job.actor,job.deliveryOwner]:[]),...(rerun?[rerun]:[])])
  }

  /** 仅在原执行终态的事务内封存。同一任务沿用版号顺序，重开只读已保存的证据。 */
  prepare(job:Job,root:Candidate,evidence?:DeliveryEvidence,before?:string,main?:Candidate,revision?:Revision,original?:WorkbenchEdition) {
    const {taskId,attempt,confirmedPlan:plan}=job
    if(!taskId||!attempt||!plan||plan.delivery)return
    // 空目录内未使用工具也没有改动的纯文字答复仍可归档。
    if(!job.delegation&&!job.diff&&job.state==='ended'&&!job.steps.some(step=>step.source==='tool')&&emptyWorkspace(root))return
    const traces=this.traces(job)
    const report=(row?:CallTrace)=>{
      const text=row?.finalReply??row?.reply
      if(row?.finished&&text&&!row.failed&&!row.stopped&&!row.truncated)
        return {trace:row.id,at:row.finished,engine:row.engine,model:row.model,text}
    }
    const files=original?.files??evidence?.repositories.flatMap(({repository,identity,branch,head,files})=>files.map(file=>({
      repository,identity,branch,head,path:file.path,before:file.before.slice(7),headBefore:file.headBefore?.slice(7),after:file.after.slice(7)})))??[]
    const retained=this.retained(job,root,main,revision)
    const authors=traces.filter(row=>isAuthor(job,row)&&row.stage!=='执行交付')
    const modules=job.flow?.slice(0,-1).flatMap(step=>{
      const source=step.receipt
      const evidence=report(authors.find(row=>row.id===source?.trace&&row.attempt===source.attempt))
      return source&&evidence&&step.version?[{id:step.id,label:step.label,version:step.version,
        job:source.job,attempt:source.attempt,report:evidence}]:[]
    })
    const author=authors.at(-1)
    const tester=traces.filter(row=>row.role===agentRoles.test).at(-1)
    const reviewer=traces.filter(row=>row.role===agentRoles.review&&row.stage!=='资料补审').at(-1)
    const execution=report(author),test=report(tester),review=report(reviewer)
    const {report:cleanTest,opinions}=separateNotes(test?.text??'')
    const coordinated=needsCriteria(job)
    const testPassed=test&&passed(test.text)&&(!coordinated||!missingCriteria(plan,cleanTest).length)
    const reviewPassed=review&&passed(review.text,opinions)&&(!coordinated||!missingCriteria(plan,separateNotes(review.text,opinions).report).length)
    if(review)review.text=separateNotes(review.text,opinions).report
    if(test)test.text=cleanTest
    const {receipt,failed}=tester?testReceipt(job,tester):{receipt:undefined,failed:false}
    const command=receipt?.title
    const stable=before&&before===materialStamp(root,job.diff,main,files)
    const proof=this.proof(job,traces,before,receipt?.commandStamp)
    const denied=traces.some(row=>row.role===agentRoles.review&&/^\s*\[FAIL\](?:\s|$)/.test(row.finalReply??row.reply??''))
    const inherited=this.inherited(job,retained,revision)
    const issues:EditionIssue[]=original?original.issues.map(issue=>issue.resolution?issue:{...issue,review:response(review,issue.number)}):
      this.issues(taskId).map(issue=>inherited.get(issue.id)??{...issue,
      reply:response(execution,issue.number),test:response(test,issue.number),review:response(review,issue.number)})
    const previouslyDenied=files.length&&this.unresolvedDenial(taskId,plan,files,issues)
    const checks=job.verification?.checks
    const blocked=!stable||!files.length?'缺少可核实的实际改动。':
      denied||previouslyDenied?'本版已被否决或未覆盖退回文件，请按意见修改后重新验证。':
      !author||!execution||authors.some(row=>row.role===job.role&&row.engine!==job.engine)||job.commandWriteDenied||
      job.flow&&(modules?.length!==job.flow.length-1||job.flow.some(step=>step.status!=='done'))?'缺少本版开发回执。':
      !tester||!testPassed||checks?.test!=='pass'||!command||failed?
        '缺少本版测试命令成功回执或有效报告。':
      traces.indexOf(author)>=traces.indexOf(tester)?'无法核实开发与测试顺序。':undefined
    const priorVersion=original?original.version-1:revision?.prior.version
    const reason=blocked??(!reviewer||!review?'未取得完整独审答复，请核对审核客户端和执行记录。':
      missingReview(issues)?incompleteReview:
      !tester||reviewer.permission!=='read'||authors.some(row=>!independent(reviewer,row))||!independent(reviewer,tester)||
      !this.retainedIndependent(job,files,priorVersion,reviewer)?
        '请选用独立于开发和测试的只读审核客户端重新核验。':
      !reviewCovered(job,reviewer,before,files)?missingCoverage:
      !reviewPassed||checks?.review!=='pass'||job.state!=='ended'||!job.verification?.verified||
      traces.indexOf(tester)>=traces.indexOf(reviewer)?missingEvidence:undefined)
    return {blocked,taskId,job:job.id,attempt,plan,criteria:planCriteria(plan),issues,denied,output:receipt?.detail,
      material:stable?before:undefined,author:job.engine,execution,modules,files,command,test,review,reason,proof}
  }

  /** 倒序按每次退回核对直接返修版，扣除已核实的补件。旧否决仍对照当前内容，防止原样重交。 */
  private unresolvedDenial(task:string,plan:WorkbenchEdition['plan'],files:EditionFile[],issues:EditionIssue[]) {
    const rows=this.db.prepare(`SELECT * FROM local_projects.agent_editions
      WHERE task=? AND (json_extract(body,'$.denied')=1 OR json_extract(body,'$.stage')='returned') ORDER BY version DESC`).all(task)
    let remaining=files
    let successor:WorkbenchEdition|undefined
    for(const row of rows) {
      const old=sealed(row,task)
      const next=successor?.parent===old.id?successor:undefined
      successor=old
      if(!old.files.length)continue
      const matching=old.files.map(file=>remaining.find(item=>item.repository===file.repository&&item.path===file.path))
      if(!matching.every(file=>!!file))return true
      const unchanged=matching.every((file,index)=>file.after===old.files[index].after)
      const omission=old.returned?.every(request=>{
        const path=missingPath(request.body)
        return path&&!old.files.some(file=>editionPath(file)===path)
      })
      if(!unchanged&&!omission)continue
      if(!suppliedMissingFiles(old,plan,remaining,issues))return true
      if(next&&!suppliedMissingFiles(old,next.plan,next.files,next.issues))return true
      remaining=matching
    }
    return false
  }

  record(prepared:ReturnType<WorkbenchDelivery['prepare']>) {
    if(!prepared)return
    const {blocked,...fields}=prepared
    const {taskId,job,reason}=fields
    const last=this.last(taskId)
    const edition:WorkbenchEdition={id:randomUUID(),parent:last?.id,version:(last?.version??0)+1,created:Date.now(),
      ...fields,stage:reason?'blocked':'ready'}
    this.db.prepare('INSERT INTO local_projects.agent_editions VALUES(?,?,?,?,?)')
      .run(taskId,edition.version,job,JSON.stringify(edition),fingerprint(edition))
  }

  last(task:string) {
    const row=this.db.prepare('SELECT * FROM local_projects.agent_editions WHERE task=? ORDER BY version DESC LIMIT 1').get(task)
    if(row)return sealed(row,task)
  }

  /** 开发前只提供意见原文，避免把上版核销依据当成本版答复。 */
  issues(task:string) {
    const last=this.last(task)
    if(!last)return []
    return [...last.issues,...last.returned??[]].map(({id,number,from,body})=>({id,number,from,body}))
  }

  /** 只有同卡上版已核实的原件才允许作为返修起点。原先属于其他工作的脏文件仍拒绝认领。 */
  revisionFiles(job:Job,root:Candidate,main?:Candidate) {
    if(!job.taskId||!job.confirmedPlan)return
    const prior=this.last(job.taskId)
    if(!prior?.material||!prior.files.length)return
    const row=this.db.prepare('SELECT body FROM local_projects.jobs WHERE id=? AND scope=? AND project=?')
      .get(prior.job,this.scope,job.project)
    if(!row)return
    const previous:Job=JSON.parse(String(row.body))
    const versions=new Map<string,string>()
    if(previous.tree!==job.tree||previous.taskId!==job.taskId||previous.attempt!==prior.attempt||
      materialStamp(root,previous.diff,main,prior.files,versions)!==prior.material)return
    return {prior,versions}
  }

  private retained(job:Job,root:Candidate,main?:Candidate,revision?:Revision) {
    if(!revision)return []
    try {
      const touched=new Set(deliveryChanges(job.diff,true).map(row=>row.path))
      const versions=new Map<string,string>()
      const untouched=revision.prior.files.filter(file=>!touched.has(editionPath(file)))
      if(!materialStamp(root,'',main,untouched,versions))return []
      return untouched.filter(file=>{
        const path=editionPath(file),version=revision.versions.get(path)
        return version&&version===versions.get(path)
      })
    } catch {return []}
  }

  /** 返修交付按完整文件集对账，保留相对 HEAD 和上版的两份对象号。 */
  completeEvidence(job:Job,root:Candidate,main:Candidate|undefined,revision:Revision|undefined,evidence:DeliveryEvidence) {
    if(!revision||evidence.reason||!evidence.repositories.length)return evidence
    const object=(hash:string)=>hash?'100644 '+hash:''
    for(const file of this.retained(job,root,main,revision)) {
      const {repository,identity,branch,head,path,before,headBefore,after}=file
      let repo=evidence.repositories.find(row=>row.repository===repository)
      if(!repo) {
        repo={repository,identity,branch,head,base:head,files:[]}
        evidence.repositories.push(repo)
      }
      if(repo.identity!==identity||repo.branch!==branch||repo.head!==head||repo.files.length>=80||evidence.repositories.length>12)
        return {root:root.identity,repositories:[],reason:'返修文件超出已核实的仓库或交付范围。'}
      repo.files.push({path,before:object(before),headBefore:headBefore===undefined?undefined:object(headBefore),after:object(after)})
    }
    return evidence
  }

  /** 同卡原版的调用、命令与本机项目绑定由核销和保留文件共同复核。 */
  private sourceVersion(job:Job,version:number) {
    const row=this.db.prepare(`SELECT e.*,j.body AS source FROM local_projects.agent_editions e
      JOIN local_projects.jobs j ON j.id=e.job WHERE e.task=? AND e.version=? AND j.project=? AND j.scope=?`)
      .get(job.taskId!,version,job.project,this.scope)
    if(!row)return
    const old=sealed(row,job.taskId!),source:Job=JSON.parse(String(row.source))
    if(!old.material||source.cwd!==job.cwd||source.tree!==job.tree||source.taskId!==job.taskId||source.id!==old.job)return
    const traces=this.traces(source)
    if(this.proof(source,traces,old.material,old.command&&testStamp(old.command,job.cwd))===old.proof)
      return {old,source,traces}
  }

  /** 多次局部返修时逐版追到每份保留原件的开发调用，不能仅核对最后一次返修人的身份。 */
  private retainedIndependent(job:Job,files:EditionFile[],version:number|undefined,reviewer:Reviewer) {
    const pending=new Map(files.map(file=>[editionPath(file),file]))
    for(const row of deliveryChanges(job.diff,true))pending.delete(row.path)
    while(pending.size) {
      if(!version)return false
      const prior=this.sourceVersion(job,version)
      if(!prior)return false
      version--
      const {old,source,traces}=prior
      const changed=new Set(deliveryChanges(source.diff,true).map(row=>row.path))
      for(const [path,file] of pending) {
        const original=old.files.find(item=>editionPath(item)===path)
        if(!original||fingerprint(original)!==fingerprint(file))return false
        if(!changed.has(path))continue
        const step=source.flow?.find(item=>item.role!=='test'&&
          (item.checkout?item.checkout.files?.includes(path):item.folder===file.repository))
        const id=source.flow?step?.receipt?.trace:old.execution?.trace
        const author=traces.find(trace=>trace.id===id&&isAuthor(source,trace))
        if(!author||!independent(reviewer,author))return false
        pending.delete(path)
      }
    }
    return true
  }

  /** 原版凭据丢失仍使版本失效。凭据完整时，按核销当时的回执逐项找出缺证意见。 */
  private uncoveredIssues(job:Job,issues:EditionIssue[],current?:WorkbenchEdition,traces?:CallTrace[]) {
    const uncovered:EditionIssue[]=[]
    const coverage=new Map<string,boolean>()
    for(const issue of issues) {
      const decision=issue.resolution
      if(!decision)continue
      const version=decision.version??current?.version
      if(!version)return
      const key=version+':'+decision.review
      if(!coverage.has(key)) {
        const origin=version===current?.version?{source:job,old:current,traces:traces??this.traces(job)}:this.sourceVersion(job,version)
        if(!origin?.old.command)return
        const trace=origin.traces.find(row=>row.id===decision.review&&row.role===agentRoles.review)
        coverage.set(key,!!trace&&reportEvidence(origin.old,origin.traces,trace)&&
          reviewCovered(origin.source,trace,origin.old.material,origin.old.files))
      }
      if(!coverage.get(key))uncovered.push(issue)
    }
    return uncovered
  }

  /** 只迁移明确勾选的完整未改范围，验收文字必须在新旧方案内分别唯一。 */
  private inherited(job:Job,retained:EditionFile[],revision?:Revision) {
    const inherited=new Map<string,EditionIssue>()
    if(!revision||!retained.length)return inherited
    const {prior}=revision
    const previous=prior.plan.body,current=job.confirmedPlan?.body
    if(previous.scope!==current?.scope||previous.goal!==current.goal||previous.logic!==current.logic)return inherited
    const criteria=planCriteria(job.confirmedPlan)
    const paths=new Set(retained.map(editionPath))
    for(const issue of prior.issues) {
      const resolution=issue.resolution
      if(!resolution?.files?.length||!resolution.version||!resolution.files.every(path=>paths.has(path)))continue
      const text=prior.criteria.find(item=>item.id===resolution.criterion)?.text
      const matching=criteria.filter(item=>item.text===text)
      if(!text||matching.length!==1||prior.criteria.filter(item=>item.text===text).length!==1)continue
      inherited.set(issue.id,{...issue,resolution:{...resolution,criterion:matching[0].id}})
    }
    const uncovered=this.uncoveredIssues(job,[...inherited.values()])
    if(!uncovered)inherited.clear()
    else for(const issue of uncovered)inherited.delete(issue.id)
    return inherited
  }

  verification(job:Job,root:Candidate,main?:Candidate,revision?:Revision) {
    const retained=this.retained(job,root,main,revision)
    const material=materialStamp(root,job.diff,main,retained)
    return {material,inherited:this.inherited(job,retained,revision),
      current:()=>!!material&&material===materialStamp(root,job.diff,main,retained)}
  }

  peerPrompt(job:Job,material:string,trace:string,member:Reviewer) {
    if(!job.confirmedPlan||job.usedReference||job.incompleteDiff||job.commandWriteDenied||job.flow&&job.verification?.attempt||
      historyText(job.diff)!==job.diff)return ''
    const authors=this.traces(job).filter(row=>isAuthor(job,row))
    if(!authors.length||job.flow&&authors.length!==job.flow.length-1||
      authors.some(author=>!independent(member,author)))return ''
    return peerRequest(job,material,trace).prompt
  }

  /** 仅投影当前版的原始终答。即便独审缺失，同行意见也不改变任何验收状态。 */
  peer(view:EditionView,job:Job,root:Candidate,main:Candidate|undefined,member:Reviewer&{model:string}):EditionView['peer'] {
    const edition=view.editions.at(-1)
    if(!edition?.test||!edition.material||edition.job!==job.id||edition.attempt!==job.attempt||
      !['blocked','ready','pending'].includes(edition.stage)||!edition.files.length)return
    const traces=this.traces(job)
    const tester=traces.find(row=>row.id===edition.test!.trace&&row.role===agentRoles.test)
    if(!tester?.finalReply||tester.truncated||tester.stopped||tester.failed||!tester.finished)return
    if(tester.actor&&tester.actor.configuration!==member.actor?.configuration)return
    if(tester.model!==member.model||tester.engine!==member.engine||!member.clientIdentity||!tester.clientIdentity||
      fingerprint(tester.clientIdentity)!==fingerprint(member.clientIdentity))return
    const {key,prompt}=peerRequest(job,edition.material,tester.id)
    if(!tester.prompt.includes(prompt))return
    const lines=tester.finalReply.split(/\r?\n/).filter(peerMention)
    if(lines.length!==1)return
    const opinion=peerLine.safeParse(/^交叉复核 (?<key>\S+) (?<text>.+)$/u.exec(lines[0])?.groups)
    if(!opinion.success||opinion.data.key!==key||peerMention(opinion.data.text)||
      this.proof(job,traces,materialStamp(root,job.diff,main,edition.files),edition.command&&testStamp(edition.command,job.cwd))!==edition.proof||
      !this.retainedIndependent(job,edition.files,edition.version-1,tester))return
    return {...edition.test,edition:edition.id,text:opinion.data.text}
  }

  accepted(task:string) {
    return !!this.db.prepare(`SELECT 1 FROM local_projects.agent_editions WHERE task=? AND json_extract(body,'$.stage')='accepted'`).get(task)
  }

  /** 只允许补齐原版独审。复用封版核对，旧版缺少原件、命令或完整回执时不能补造。 */
  reviewBlock(job:Job,root:Candidate,main:Candidate|undefined,edition:WorkbenchEdition,reviewer:Reviewer) {
    if(edition.stage!=='blocked'||edition.job!==job.id||edition.attempt!==job.attempt||edition.denied||
      !job.finished||!['failed','attention','ended','stopped'].includes(job.state)||job.lostCalls?.length||
      job.deliveryRequest||job.usedReference||job.incompleteDiff||job.verification?.checks.review==='fail')
      return '本版不能单独重审，请核对执行状态和退回意见。'
    const checked=this.prepare(job,root,undefined,edition.material,main,undefined,edition)
    if(checked?.blocked)return checked.blocked
    if(!checked||checked.proof!==edition.proof||this.uncoveredIssues(job,edition.issues,edition)?.length!==0)
      return '原件、调用记录或测试依据已变化，请退回原卡重新验证。'
    const participants=this.traces(job).filter(row=>isAuthor(job,row)||row.role===agentRoles.test)
    if(participants.some(row=>!independent(reviewer,row))||!this.retainedIndependent(job,edition.files,edition.version-1,reviewer))
      return '请在项目设置选择独立于开发和测试的代码审核客户端。'
  }

  /** 复核前的完整回执须仍在，新增的只读调用只能更新同版审核依据。 */
  prepareReview(job:Job,root:Candidate,original:WorkbenchEdition,prior:Job,trace?:string,main?:Candidate) {
    const traces=this.traces(job)
    const last=traces.at(-1)
    const added=last&&last.id===trace&&last.role===agentRoles.review&&last.permission==='read'&&last.finished
    const proof=this.proof(prior,traces.slice(0,-1),original.material,original.command&&testStamp(original.command,prior.cwd))
    const next=this.prepare(job,root,undefined,original.material,main,undefined,original)
    const seal=fingerprint(original)
    if(!added||!next||proof!==original.proof||next.material!==original.material||job.diff!==prior.diff||
      this.uncoveredIssues(prior,original.issues,original,traces)?.length!==0) {
      original.stage='stale'
      original.reason='原件或执行依据已变化，请退回原卡重新验证。'
      original.denied||=!!next?.denied
    } else {
      const {review,reason,issues,proof,denied}=next
      Object.assign(original,{review,reason,issues,proof,denied,stage:reason?'blocked':'ready'})
    }
    return ()=>this.save(original,seal)
  }

  /** 只更新本次读出的副本。总管列表与交付入口共用资格判断，持久化换票只在交付入口执行。 */
  recheck(latestEdition:WorkbenchEdition,job:Job,root:Candidate,main?:Candidate) {
    if(latestEdition.job===job.id&&(latestEdition.stage==='ready'||latestEdition.stage==='pending'||latestEdition.stage==='blocked')) {
      const blocked=latestEdition.stage==='blocked'
      const command=latestEdition.command
      const traces=this.traces(job)
      const reviewer=traces.find(trace=>trace.id===latestEdition.review?.trace)
      const uncovered=this.uncoveredIssues(job,latestEdition.issues,latestEdition,traces)
      const proof=blocked?undefined:this.proof(job,traces,materialStamp(root,job.diff,main,latestEdition.files),command&&testStamp(command,job.cwd))
      if(!blocked&&(proof!==latestEdition.proof||!uncovered||!reviewer||
        !this.retainedIndependent(job,latestEdition.files,latestEdition.version-1,reviewer))) {
        latestEdition.stage='stale'
        latestEdition.reason='原件或测试依据已变化，请重新执行、测试和独立复核。'
        return true
      }
      // 旧版可能只凭整体通过进入待签收。先核对原件覆盖和逐项答复，再换票开放同版独审。
      const covered=reviewer&&reviewCovered(job,reviewer,latestEdition.material,latestEdition.files)
      const evidence=reviewer&&reportEvidence(latestEdition,traces,reviewer)
      if(uncovered&&(uncovered.length||!blocked&&(!covered||!evidence||missingReview(latestEdition.issues)))) {
        for(const issue of uncovered) {
          delete issue.resolution
          delete issue.review
        }
        delete latestEdition.submittedAt
        latestEdition.stage='blocked'
        latestEdition.reason=!covered||uncovered.length?missingCoverage:!evidence?missingEvidence:incompleteReview
        return true
      }
    }
    return false
  }

  handle(cmd:EditionCommand,job:Job,root:Candidate,main?:Candidate) {
    const {action,latest,taskId,project}=cmd
    const snapshot=this.read(cmd)
    const latestEdition=snapshot.editions.at(-1)
    if(latestEdition?.job===latest) {
      const prior=fingerprint(latestEdition)
      if(this.recheck(latestEdition,job,root,main)) {
        this.save(latestEdition,prior)
        if(action.op!=='read')throw Error(latestEdition.reason)
        return this.read(cmd)
      }
    }
    if(action.op==='review') {
      if(snapshot.stamp!==action.stamp||latestEdition?.id!==action.edition||latestEdition.job!==latest||latestEdition.stage!=='blocked')
        throw Error('本版状态或凭据已变化，请重新核对。')
      return snapshot
    }
    if(action.op==='read')return snapshot
    return atomic(this.db,()=>{
      const view=this.read(cmd)
      const current=view.editions.at(-1)
      const invalid='本版状态或凭据已变化，请重新核对。'
      const target=this.db.prepare(`SELECT 1 FROM local_projects.agent_tasks t JOIN local_projects.jobs j ON t.latest=j.seq
        WHERE t.id=? AND t.scope=? AND t.project=? AND t.closed=0 AND j.id=? AND j.running=0 AND j.body=?`)
        .get(taskId,this.scope,project,latest,JSON.stringify(job))
      if(!target||snapshot.stamp!==view.stamp)throw Error(invalid)
      if(!current||current.id!==action.edition||current.job!==latest||action.stamp!==view.stamp||
        current.stage==='accepted'||current.stage==='returned')throw Error(invalid)
      const prior=fingerprint(current)
      if(action.op==='return') {
        const {reasons}=action
        if(new Set(reasons).size!==reasons.length)throw Error('请分别填写不同的退回意见。')
        current.returned=reasons.map((body,index)=>{
          return {id:randomUUID(),number:current.issues.length+index+1,from:current.version,body:checkedNote(body)}
        })
        current.stage='returned'
        current.decidedAt=Date.now()
      } else if(action.op==='resolve') {
        const issue=current.issues.find(row=>row.id===action.issue)
        if(current.stage!=='ready'||!issue?.reply||!issue.test||!issue.review||issue.resolution||!current.test||!current.review||
          !current.criteria.some(row=>row.id===action.criterion))throw Error(invalid)
        const {files}=action
        if(files&&(new Set(files).size!==files.length||files.some(path=>!current.files.some(file=>editionPath(file)===path))))throw Error(invalid)
        issue.resolution={at:Date.now(),criterion:action.criterion,note:checkedNote(action.note),test:current.test.trace,
          review:current.review.trace,files,version:current.version}
      } else if(action.op==='submit') {
        if(current.stage!=='ready'||current.issues.some(row=>!row.resolution))throw Error(invalid)
        current.stage='pending'
        current.submittedAt=Date.now()
      } else {
        if(current.stage!=='pending')throw Error(invalid)
        current.stage='accepted'
        current.decidedAt=Date.now()
        const changed=this.db.prepare(`UPDATE local_projects.agent_tasks SET closed=1 WHERE id=? AND scope=? AND project=?
          AND closed=0 AND latest=(SELECT seq FROM local_projects.jobs WHERE id=? AND running=0)`)
          .run(taskId,this.scope,project,latest)
        if(!changed.changes)throw Error(invalid)
      }
      this.save(current,prior)
      return this.read(cmd)
    })
  }

  private save(current:WorkbenchEdition,prior:string) {
    const saved=this.db.prepare('UPDATE local_projects.agent_editions SET body=?,seal=? WHERE job=? AND seal=?')
      .run(JSON.stringify(current),fingerprint(current),current.job,prior)
    if(!saved.changes)throw Error('交付版本已变化，请重新核对。')
  }

  private read(cmd:EditionCommand):EditionView {
    const {taskId,project,latest}=cmd
    const rows=this.db.prepare(`SELECT e.* FROM local_projects.agent_editions e JOIN local_projects.jobs j ON j.id=e.job
      WHERE e.task=? AND j.scope=? AND j.project=? ORDER BY e.version`).all(taskId,this.scope,project)
    const editions=rows.map(row=>sealed(row,taskId))
    if(editions.some((edition,index)=>edition.version!==index+1||edition.parent!==editions[index-1]?.id))
      throw Error('交付版本历史不完整，请核对原任务。')
    const revision=this.db.prepare('SELECT revision FROM chats WHERE scope=? AND id=?').get(this.scope,project)
    return {editions,stamp:fingerprint([this.session,taskId,project,revision?.revision,latest,rows.map(row=>row.seal)])}
  }
}

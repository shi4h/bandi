import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {agentRoles,historyText,type CallTrace,type Job} from '../shared/agent'
import type {FlowStep} from '../shared/ownerFlow'
import {planCriteria} from '../shared/planCriteria'
import {editionPath,type EditionFile} from '../shared/workbenchDelivery'
import type {EditionIssue,EditionReport,EditionCommand,EditionView,WorkbenchEdition} from '../shared/workbenchDelivery'
import {checkProjectInput} from './workbenchPlatform'
import type {DeliveryEvidence} from '../shared/deliveryEvidence'
import type {Candidate} from '../shared/projectIndex'
import {checkedRoot,gitProject} from './agentWorkspace'
import {gitScope} from './checkoutGitScope'
import {workspaceEditVersion} from './checkoutFiles'
import {deliveryChanges} from './deliveryPreparation'
import {directory,entries} from './projectIndex'
import {commandVersion} from './safeCommands'
import {atomic,fingerprint} from './queueRecords'

/** base nativeDeliveryVerdict 的整行结论和正文门槛。拒绝重复、冲突、过滤及单纯收件。 */
function passed(text:string) {
  const [first,...lines]=text.trim().split(/\r?\n/)
  const body=lines.join('\n').replace(/已接收补充-[0-9a-f]{16}/gi,'')
  return first.trim()==='[PASS]'&&!/\[(?:PASS|FAIL|UNKNOWN|已隐藏)\]/i.test(body)&&/\p{L}/u.test(body)
}

type Revision={prior:WorkbenchEdition;versions:Map<string,string>}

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

function checkedNote(text:string) {
  checkProjectInput(text)
  if(historyText(text)!==text||text.includes('[已隐藏]'))throw Error('请移除敏感信息并填写可核对的依据。')
  return text
}

function independent(reviewer:CallTrace,executor:CallTrace) {
  const a=reviewer.clientIdentity,b=executor.clientIdentity
  return a&&b&&reviewer.engine!==executor.engine&&a.instance!==b.instance&&a.program!==b.program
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

  /** 模块完成后把宿主实测的产物版本写回原调用，禁止仅凭角色或步骤名挑选旧答复。 */
  bindModule(job:Job,step:FlowStep,trace:string) {
    if(!job.attempt||!step.version)return
    const module={id:step.id,input:step.input,version:step.version}
    const result=this.db.prepare(`UPDATE local_projects.agent_traces SET body=json_set(body,'$.module',json(?))
      WHERE job=? AND id=? AND json_extract(body,'$.attempt')=? AND json_extract(body,'$.finished') IS NOT NULL`)
      .run(JSON.stringify(module),job.id,trace,job.attempt)
    if(result.changes)step.source={job:job.id,attempt:job.attempt,trace}
  }

  private moduleTrace(job:Job,step:FlowStep) {
    const source=step.source
    if(!source||!step.version||step.status!=='done'||step.input!==job.confirmedPlan?.job)return
    const row=this.db.prepare(`SELECT t.body,j.body AS original FROM local_projects.agent_traces t JOIN local_projects.jobs j ON j.id=t.job
      WHERE t.job=? AND t.id=? AND j.scope=? AND j.project=? AND json_extract(j.body,'$.taskId')=?
        AND json_extract(j.body,'$.origin')=? AND json_extract(j.body,'$.confirmedPlan.job')=?`)
      .get(source.job,source.trace,this.scope,job.project,job.taskId!,job.origin,step.input)
    if(!row)return
    const original:Job=JSON.parse(String(row.original))
    const completed=original.flow?.find(item=>item.id===step.id)
    if(!completed||completed.status!=='done'||completed.version!==step.version||completed.input!==step.input||
      original.tree!==job.tree||original.cwd!==job.cwd||original.commandWriteDenied||
      !completed.source||fingerprint(completed.source)!==fingerprint(source))return
    const trace:CallTrace=JSON.parse(String(row.body))
    if(trace.id===source.trace&&trace.attempt===source.attempt&&trace.role===job.role&&trace.module?.id===step.id&&
      trace.module.input===step.input&&trace.module.version===step.version)return trace
  }

  private traces(job:Job) {
    const current=this.db.prepare('SELECT body FROM local_projects.agent_traces WHERE job=? ORDER BY rowid')
      .all(job.id).map(row=>JSON.parse(String(row.body)) as CallTrace).filter(row=>row.attempt===job.attempt)
    if(!job.flow)return current
    const authors=job.flow.slice(0,-1).map(step=>this.moduleTrace(job,step)).filter(trace=>!!trace)
    return [...authors,...current.filter(row=>row.role!==job.role)]
  }

  private proof(job:Job,traces:CallTrace[],material?:string,command?:string) {
    const project=this.db.prepare('SELECT revision FROM chats WHERE scope=? AND id=?').get(this.scope,job.project)
    return fingerprint([project?.revision,job.project,job.taskId,job.origin,job.tree,job.id,job.attempt,job.state,
      job.confirmedPlan,job.flow,job.role,job.engine,job.model,job.verification,job.steps,material,command,traces])
  }

  /** 仅在原执行终态的事务内封存。同一任务沿用版号顺序，重开只读已保存的证据。 */
  prepare(job:Job,root:Candidate,evidence?:DeliveryEvidence,before?:string,main?:Candidate,revision?:Revision) {
    const {taskId,attempt,confirmedPlan:plan}=job
    if(!taskId||!attempt||!plan||plan.delivery)return
    // 空目录内未使用工具也没有改动的纯文字答复仍可归档。
    if(!job.diff&&job.state==='ended'&&!job.steps.some(step=>step.source==='tool')&&emptyWorkspace(root))return
    const traces=this.traces(job)
    const report=(row?:CallTrace)=>{
      const text=row?.finalReply??row?.reply
      if(row?.finished&&text&&!row.failed&&!row.stopped&&!row.truncated)
        return {trace:row.id,at:row.finished,engine:row.engine,model:row.model,text}
    }
    const files=evidence?.repositories.flatMap(({repository,identity,branch,head,files})=>files.map(file=>({
      repository,identity,branch,head,path:file.path,before:file.before.slice(7),headBefore:file.headBefore?.slice(7),after:file.after.slice(7)})))??[]
    const retained=this.retained(job,root,main,revision)
    const authors=traces.filter(row=>row.role===job.role&&row.stage!=='执行交付')
    const modules=job.flow?.slice(0,-1).flatMap(step=>{
      const source=step.source
      const evidence=report(authors.find(row=>row.module?.id===step.id))
      return source&&evidence&&step.version?[{id:step.id,label:step.label,version:step.version,
        job:source.job,attempt:source.attempt,report:evidence}]:[]
    })
    const author=authors.at(-1)
    const tester=traces.filter(row=>row.role===agentRoles.test).at(-1)
    const reviewer=traces.filter(row=>row.role===agentRoles.review).at(-1)
    const execution=report(author),test=report(tester),review=report(reviewer)
    const commands=job.steps.filter(step=>tester&&step.source==='tool'&&step.id.startsWith(tester.id)&&testCommand.test(step.title))
    const receipt=commands.find(step=>step.state==='done'&&step.exitCode===0&&step.commandStamp&&step.commandStamp===testStamp(step.title,job.cwd))
    const command=receipt?.title
    const stable=before&&before===materialStamp(root,job.diff,main,files)
    const proof=this.proof(job,traces,before,receipt?.commandStamp)
    const denied=traces.some(row=>row.role===agentRoles.review&&/^\s*\[FAIL\](?:\s|$)/.test(row.finalReply??row.reply??''))
    const previouslyDenied=files.length&&this.db.prepare(`SELECT * FROM local_projects.agent_editions
      WHERE task=? AND (json_extract(body,'$.denied')=1 OR json_extract(body,'$.stage')='returned')`).all(taskId).some(row=>{
        const old=sealed(row,taskId)
        // 已否决的文件必须有本次增量或复验过的上版原件，整套内容原样重交仍拒绝。
        if(!old.files.length)return false
        const matching=old.files.map(file=>files.find(next=>next.repository===file.repository&&next.path===file.path))
        return matching.some(file=>!file)||matching.every((file,index)=>file?.after===old.files[index].after)
      })
    const checks=job.verification?.checks
    const reason=!stable||!files.length?'缺少可核实的实际改动。':
      denied||previouslyDenied?'本版已被否决或未覆盖退回文件，请按意见修改后重新验证。':
      !author||!execution||authors.some(row=>row.engine!==job.engine)||job.commandWriteDenied||
      job.flow&&(modules?.length!==job.flow.length-1||job.flow.some(step=>step.status!=='done'))?'缺少本版开发回执。':
      !tester||!test||!passed(test.text)||checks?.test!=='pass'||!command||commands.some(step=>step.state==='failed')?
        '缺少本版测试命令成功回执或有效报告。':
      !reviewer||!review||reviewer.permission!=='read'||authors.some(row=>!independent(reviewer,row))||!independent(reviewer,tester)?
        '请选用独立于开发和测试的只读审核客户端重新核验。':
      !passed(review.text)||checks.review!=='pass'||job.state!=='ended'||!job.verification?.verified||
      traces.indexOf(author)>=traces.indexOf(tester)||traces.indexOf(tester)>=traces.indexOf(reviewer)?'本版未取得有效的独立复核通过依据。':undefined
    const inherited=this.inherited(job,retained,revision)
    const issues:EditionIssue[]=this.issues(taskId).map(issue=>inherited.get(issue.id)??{...issue,
      reply:response(execution,issue.number),test:response(test,issue.number),review:response(review,issue.number)})
    return {taskId,job:job.id,attempt,plan,criteria:planCriteria(plan),issues,denied,output:receipt?.detail,
      material:stable?before:undefined,author:job.engine,execution,modules,files,command,test,review,reason,proof}
  }

  record(prepared:ReturnType<WorkbenchDelivery['prepare']>) {
    if(!prepared)return
    const {taskId,job,reason}=prepared
    const last=this.last(taskId)
    const edition:WorkbenchEdition={id:randomUUID(),parent:last?.id,version:(last?.version??0)+1,created:Date.now(),
      ...prepared,stage:reason?'blocked':'ready'}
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

  /** 复核原核销版的调用、命令与本机项目绑定。原件由本版完整文件清单复核。 */
  private sourcesValid(job:Job,issues:EditionIssue[],current?:number) {
    const versions=new Set(issues.map(issue=>issue.resolution?.version))
    for(const version of versions) {
      if(!version||version===current)continue
      const row=this.db.prepare(`SELECT e.*,j.body AS source FROM local_projects.agent_editions e
        JOIN local_projects.jobs j ON j.id=e.job WHERE e.task=? AND e.version=? AND j.project=? AND j.scope=?`)
        .get(job.taskId!,version,job.project,this.scope)
      if(!row)return false
      const old=sealed(row,job.taskId!),source:Job=JSON.parse(String(row.source))
      if(!old.command||!old.material||source.cwd!==job.cwd||source.tree!==job.tree||
        this.proof(source,this.traces(source),old.material,testStamp(old.command,job.cwd))!==old.proof)return false
    }
    return true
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
    if(!this.sourcesValid(job,[...inherited.values()]))inherited.clear()
    return inherited
  }

  verification(job:Job,root:Candidate,main?:Candidate,revision?:Revision) {
    const retained=this.retained(job,root,main,revision)
    return {material:materialStamp(root,job.diff,main,retained),inherited:this.inherited(job,retained,revision)}
  }

  accepted(task:string) {
    return !!this.db.prepare(`SELECT 1 FROM local_projects.agent_editions WHERE task=? AND json_extract(body,'$.stage')='accepted'`).get(task)
  }

  handle(cmd:EditionCommand,job:Job,root:Candidate,main?:Candidate) {
    const {action,latest,taskId,project}=cmd
    const snapshot=this.read(cmd)
    const latestEdition=snapshot.editions.at(-1)
    if(latestEdition?.job===latest&&(latestEdition.stage==='ready'||latestEdition.stage==='pending')) {
      const command=latestEdition.command
      const proof=this.proof(job,this.traces(job),materialStamp(root,job.diff,main,latestEdition.files),command&&testStamp(command,job.cwd))
      if(proof!==latestEdition.proof||!this.sourcesValid(job,latestEdition.issues,latestEdition.version)) {
        const prior=fingerprint(latestEdition)
        latestEdition.stage='stale'
        latestEdition.reason='原件或测试依据已变化，请重新执行、测试和独立复核。'
        this.save(latestEdition,prior)
        if(action.op!=='read')throw Error(latestEdition.reason)
        return this.read(cmd)
      }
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

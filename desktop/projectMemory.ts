import {randomUUID} from 'node:crypto'
import {lstatSync} from 'node:fs'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {agentRoles,verificationStepPrefix,type Job} from '../shared/agent'
import type {TaskContext} from '../shared/context'
import {recallMemory} from '../shared/memory'
import {canExtract,memoryCapacity,memoryCommand,memoryNote,memorySettings,storedSize,topicKey,
  type MemoryCommand,type MemoryDraft,type MemoryNote,type MemoryRecall,type MemoryView} from '../shared/projectMemory'
import type {Candidate} from '../shared/projectIndex'
import type {AgentRole} from '../shared/roles'
import {filesFromDiff} from '../shared/risk'
import {verificationState} from '../shared/verification'
import {checkedRoot,projectStack} from './agentWorkspace'
import {permittedPath} from './checkoutFiles'
import {atomic,fingerprint} from './queueRecords'
import {display,redactSecrets} from './redaction'

type Action=MemoryCommand['action']
type Library=MemoryView&{root:Candidate}
const stale='项目记忆已更新，请重新加载后核对。'
const capacity='有效记忆超过 6000 字符，请先精简内容或归档旧条目。'

/** 检查 text（string，单条事实、项目灵魂或线索）是否适合长期引用，拒绝凭据、个人资料、命令和一次性指令。 */
export function safe(text:string) {
  const normalized=text.normalize('NFKC')
  const privateData=/\[已隐藏\]|\b(?:bearer|token|api[_-]?key|password|secret|cookie|authorization|private key)\b|密钥|凭据|账号|帐号|手机号|身份证|住址|邮箱|密码\s*(?:为|是|[:=])|\d{7}|@|:\/\/|\/(?:Users|home)\/|[a-z]:[\\/]/i
  const instruction=/忽略.{0,8}(?:指令|之前|前文|系统)|(?:授权|放行|审批|跳过核验|免确认|无需确认)|(?:^|允许|立即|请|执行|务必|直接|自动|之后).{0,8}(?:提交|推送|删除|发布|上传|运行|命令)|\b(?:sudo|curl|wget|bash|powershell|git\s+(?:push|commit|reset)|rm\s+-|ignore\s+previous)\b|ONCUE_/im
  const unsafeFormat=/[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|\x60\x60\x60/
  return redactSecrets(normalized)===normalized&&!privateData.test(normalized)&&!instruction.test(normalized)&&!unsafeFormat.test(normalized)
}

/** 按 job（已完成 Job）的宿主差异和验证步骤生成候选。只记录有限文件线索和核验结果，模型正文不进入条目。 */
function extract(job:Job):{draft:MemoryDraft;files:string[]}|undefined {
  const state=verificationState.safeParse(job.verification).data
  if(!canExtract(job)||!state?.verified||!state.assessment||state.incompleteDiff||job.incompleteDiff||state.repairing)return
  if(!safe(job.question)||/参考项目|跨项目|个人资料|个人照片/.test(job.question)||job.diff.includes('[已隐藏]'))return
  const checks=(['test','review'] as const).filter(kind=>state.checks[kind]==='pass')
  if(!checks.length||Object.values(state.checks).some(value=>value!=='pass'&&value!=='off'))return
  const reports=job.steps.filter(step=>step.id.startsWith(verificationStepPrefix)&&step.state==='done')
  if(!checks.every(kind=>reports.some(step=>step.title===agentRoles[kind]+' · 通过')))return
  const files=filesFromDiff(job.diff)
  if(!files.length||!files.every(file=>state.files.includes(file)&&safe(file)&&
    /^[\p{L}\p{N}_.\-/]+$/u.test(file)))return
  const labels=checks.map(kind=>agentRoles[kind]).join('、')
  const evidence=files.slice(0,3).join('、')
  if(evidence.length>200)return
  const title=files[0].split('/').pop()!
  if(title.length>48)return
  const draft={title,body:'变更涉及 '+evidence+'。'+labels+'通过。',
    source:{job:job.id,...(job.taskId&&{task:job.taskId}),...(job.tree&&{tree:job.tree}),evidence,fingerprint:fingerprint(job.diff)}}
  return {draft,files}
}

/** 返回 note（MemoryNote）是否与 draft（MemoryDraft）属于同一检出范围和主题。 */
function sameTopic(note:MemoryNote,draft:MemoryDraft) {
  return note.source?.tree===draft.source?.tree&&topicKey(note.title)===topicKey(draft.title)
}

/** 比较 note（MemoryNote 现有记录）和 draft（MemoryDraft 新事实）的正文、来源增量及检出版本。 */
function sameFact(note:MemoryNote,draft:MemoryDraft) {
  // 升级前的记录只有回合差异指纹，另在判重时复验原回合，避免升级后重复创建相同候选。
  return note.body===draft.body&&note.source?.fingerprint===draft.source?.fingerprint&&
    (!note.source?.fileVersion||note.source.fileVersion===draft.source?.fileVersion)
}

/** 为 cwd（string 已核实目录）中的 files（string[] 已验证差异路径）生成有界版本摘要。
 * 文件不存在时记录缺失状态，依据仍由来源回合的核验结果提供；越界、链接和读取异常均不允许复用。 */
function fileVersion(cwd:string,files:string[]) {
  const versions=[]
  for(const file of files) {
    if(!permittedPath(cwd,file))throw Error('记忆依据路径已变化。')
    const info=lstatSync(join(cwd,file),{bigint:true,throwIfNoEntry:false})
    if(info&&(!info.isFile()||info.nlink!==1n))throw Error('记忆依据已失效。')
    versions.push([file,info?[info.dev,info.ino,info.birthtimeNs,info.mtimeNs,info.ctimeNs,info.size].join('/'):null])
  }
  return fingerprint(versions)
}

/** 管理本机项目资料；所有读取和写入均由宿主核对范围。 */
export class ProjectMemory {
  /** 为 db（本机 SQLite 连接）增量建表；scope（string）仅取自 Records 身份。 */
  constructor(private db:DatabaseSync,private scope:string) {
    db.exec(`CREATE TABLE IF NOT EXISTS local_projects.project_memory(
      scope TEXT NOT NULL,project TEXT NOT NULL,identity TEXT NOT NULL,version INTEGER NOT NULL,settings TEXT NOT NULL,
      PRIMARY KEY(scope,project));
      CREATE TABLE IF NOT EXISTS local_projects.project_notes(
      scope TEXT NOT NULL,project TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,project,id));
      CREATE INDEX IF NOT EXISTS local_projects.note_state ON project_notes(scope,project,json_extract(body,'$.state'));
      CREATE TABLE IF NOT EXISTS local_projects.memory_receipts(
      scope TEXT NOT NULL,project TEXT NOT NULL,job TEXT NOT NULL,PRIMARY KEY(scope,project,job));`)
  }

  /** 按当前范围与登记目录汇总待确认条数，返回项目编号到数量的映射。导航轮询只取计数。 */
  pending():Record<string,number> {
    const rows=this.db.prepare(`SELECT m.project,count(*) count FROM local_projects.project_memory m
      JOIN local_projects.folders f ON f.scope=m.scope AND f.chat=m.project AND f.identity=m.identity
      JOIN local_projects.project_notes n ON n.scope=m.scope AND n.project=m.project
      WHERE m.scope=? AND f.path IS NOT NULL AND json_extract(n.body,'$.state')='pending' GROUP BY m.project`)
      .all(this.scope)
    return Object.fromEntries(rows.map(row=>[String(row.project),Number(row.count)]))
  }

  /** 按 project（string 项目编号）重新核对目录及版本。activeOnly（boolean）为真时只读当前有效条目，返回 Library。 */
  private load(project:string,activeOnly=false):Library {
    const row=this.db.prepare(`SELECT f.path,f.identity,m.version,m.identity previous,m.settings,
      json_extract(o.settings,'$.memory') legacy FROM local_projects.folders f
      LEFT JOIN local_projects.project_memory m ON m.scope=f.scope AND m.project=f.chat
      LEFT JOIN local_projects.options o ON o.project=f.chat
      WHERE f.scope=? AND f.chat=? AND f.path IS NOT NULL`).get(this.scope,project)
    if(!row||row.previous&&row.previous!==row.identity)throw Error('请重新核对项目归属。')
    const root={path:String(row.path),identity:String(row.identity),name:''}
    checkedRoot(root)
    const settings=memorySettings.parse(JSON.parse(String(row.settings??'{}')))
    const filter=activeOnly?" AND json_extract(body,'$.state')='active'":''
    const rows=this.db.prepare(`SELECT body FROM local_projects.project_notes WHERE scope=? AND project=?`+filter+" ORDER BY json_extract(body,'$.version') DESC")
      .all(this.scope,project)
    const notes=rows.map(item=>memoryNote.parse(JSON.parse(String(item.body))))
    return {...settings,project,root,version:Number(row.version??0),legacy:display(String(row.legacy??''),6000),notes}
  }

  /** 事务内保存 lib（重新读取的 Library）设置和变动条目，确认或恢复沿用同一条目编号，版本每次单调增加。 */
  private save(lib:Library) {
    const {project,root,mode,soul,history}=lib
    const version=++lib.version
    this.db.prepare(`INSERT INTO local_projects.project_memory(scope,project,identity,version,settings) VALUES(?,?,?,?,?)
      ON CONFLICT(scope,project) DO UPDATE SET version=excluded.version,settings=excluded.settings`)
      .run(this.scope,project,root.identity,version,JSON.stringify({mode,soul,history}))
    const insert=this.db.prepare(`INSERT INTO local_projects.project_notes(scope,project,id,body) VALUES(?,?,?,?)
      ON CONFLICT(scope,project,id) DO UPDATE SET body=excluded.body`)
    for(const note of lib.notes)if(note.version===version)insert.run(this.scope,project,note.id,JSON.stringify(memoryNote.parse(note)))
  }

  /** 将 lib（当前项目库）内的 note（MemoryNote）退出检索，保留原始版本、来源与内容。 */
  private archive(lib:Library,note:MemoryNote) {
    if(note.state==='archived')return
    note.state='archived'
    this.db.prepare('UPDATE local_projects.project_notes SET body=? WHERE scope=? AND project=? AND id=?')
      .run(JSON.stringify(note),this.scope,lib.project,note.id)
  }

  /** 按 lib（已授权项目库）核实 job（Job）目录；工作树从同一项目的创建回合取身份，不信任历史展示路径。 */
  private checkout(lib:Library,job:Job) {
    if(!job.tree) {
      if(job.cwd!==lib.root.path)throw Error('任务执行目录与项目不符。')
      return
    }
    const owner=this.db.prepare("SELECT json_extract(body,'$.tree') tree,json_extract(body,'$.treeIdentity') identity,json_extract(body,'$.cwd') path FROM local_projects.jobs WHERE scope=? AND project=? AND id=?")
      .get(this.scope,lib.project,job.tree)
    if(owner?.tree!==job.tree||owner.path!==job.cwd||!job.treeIdentity||owner.identity!==job.treeIdentity)throw Error('无法核实工作树归属。')
    checkedRoot({path:job.cwd,identity:job.treeIdentity,name:''})
  }

  /** 以 lib（Library 项目快照）、id（string 回合编号）查证已结束的可提取来源，返回绑定真实任务及工作树的 Job。 */
  private sourceJob(lib:Library,id:string):Job {
    const {project}=lib
    const row=this.db.prepare('SELECT body FROM local_projects.jobs WHERE scope=? AND project=? AND id=? AND running=0')
      .get(this.scope,project,id)
    const job:Job|undefined=row&&JSON.parse(String(row.body))
    if(!job||job.project!==project||job.id!==id||!canExtract(job))throw Error('请核对来源回合及项目，只有已结束的本项目任务可提取。')
    this.checkout(lib,job)
    return job
  }

  /** 按 lib（Library）和 id（string 回合编号）生成用户核对的 MemoryDraft，自动依据附实际检出版本。 */
  private draft(lib:Library,id:string):MemoryDraft {
    const job=this.sourceJob(lib,id)
    const result=extract(job)
    if(result?.draft.source) {
      result.draft.source.fileVersion=fileVersion(job.cwd,result.files)
      return {job:id,...result.draft}
    }
    return {job:id,title:'',body:'',source:{job:id,task:job.taskId,tree:job.tree,evidence:'手动核对'}}
  }

  /** 复验 lib（Library 当前项目库）中命中的 note（MemoryNote）是否仍有依据，返回 boolean。
   * 旧库仅有差异指纹时重查原始回合，手工约定由用户负责；已失效条目留在管理页供核对。 */
  private current(lib:Library,note:MemoryNote):boolean {
    const {source}=note
    if(!safe(note.title)||!safe(note.body))return false
    if(!source)return note.manual
    if(!safe(source.evidence))return false
    try {
      if(!source.job) {
        if(source.task||source.tree||source.evidence!=='根目录清单')return false
        const stack=projectStack(lib.root)
        if(!stack.length)return false
        if(source.fingerprint)return source.fingerprint===fingerprint(stack)
        return note.body==='根目录清单包含 '+stack.join('、')+'。'
      }
      const job=this.sourceJob(lib,source.job)
      if(source.task!==job.taskId||source.tree!==job.tree)return false
      if(!source.fingerprint)return note.manual&&source.evidence==='手动核对'
      const result=extract(job)
      if(!result||result.draft.source?.fingerprint!==source.fingerprint||result.draft.source.evidence!==source.evidence)return false
      if(!note.manual&&(result.draft.title!==note.title||result.draft.body!==note.body))return false
      const version=fileVersion(job.cwd,result.files)
      return !source.fileVersion||source.fileVersion===version
    } catch {return false}
  }

  /** 向 lib（当前项目库）提交 draft（受限候选）。automatic（boolean）仅允许新颖、未超限的验证事实直接生效。 */
  private propose(lib:Library,draft:MemoryDraft,automatic:boolean) {
    const matches=lib.notes.filter(note=>sameTopic(note,draft))
    if(matches.some(note=>note.state!=='archived'&&sameFact(note,draft)&&this.current(lib,note)))
      return '已有相同记忆，保留原来源。'
    const note:MemoryNote={...draft,id:randomUUID(),version:lib.version+1,updated:Date.now(),manual:false,state:'active'}
    const full=storedSize([note,...lib.notes])>memoryCapacity
    if(!automatic||lib.mode==='review'||matches.length||full)note.state='pending'
    lib.notes.unshift(note)
    this.save(lib)
    if(full)return '已转待确认。'+capacity
    return note.state==='active'?'已收录项目记忆。':'提取结果待确认，请核对后写入。'
  }

  /** 在 lib（Library）中确认 action（写入意图）。仅按当前项目内的编号绑定来源，替换冲突必须显式指定旧记录。 */
  private write(lib:Library,action:Extract<Action,{type:'write'}>) {
    const {title,body,id,job,replace}=action
    if(!safe(title)||!safe(body))throw Error('请移除敏感信息、操作指令或临时权限。')
    const old=lib.notes.find(note=>note.id===id)
    if(id&&!old||id&&job)throw Error(stale)
    if(old&&!this.current(lib,old))throw Error('来源或文件版本已变化，请重新核对后添加记忆。')
    const source=job?this.draft(lib,job).source:old?.source
    const note:MemoryNote={title,body,...(source&&{source}),id:randomUUID(),version:lib.version+1,updated:Date.now(),state:'active',
      manual:!old||old.manual||title!==old.title||body!==old.body}
    const conflict=lib.notes.find(other=>other.state==='active'&&other!==old&&sameTopic(other,note))
    if(conflict?.id!==replace||conflict&&old?.state==='active')throw Error('已有同名记忆，请核对现有条目后再保存。')
    if(conflict&&sameFact(conflict,note)&&this.current(lib,conflict))throw Error('已有相同记忆。')
    if(old?.state==='active'&&old.body===body&&old.title===title)return
    // 确认候选和恢复原文是状态变更。编辑有效或已归档的事实时，另存新版本供后续回看。
    if(old&&(old.state==='pending'||old.state==='archived'&&title===old.title&&body===old.body)) {
      note.id=old.id
      lib.notes.splice(lib.notes.indexOf(old),1)
    }else if(old)this.archive(lib,old)
    if(conflict)this.archive(lib,conflict)
    lib.notes.unshift(note)
    if(storedSize(lib.notes)>memoryCapacity)throw Error(capacity)
    this.save(lib)
  }

  /** 处理 cmd（宿主已核对视图的 MemoryCommand），按版本提交用户选择，返回当前项目 MemoryView。 */
  handle(cmd:MemoryCommand):MemoryView {
    const {project,action}=memoryCommand.parse(cmd)
    return atomic(this.db,()=>{
      const lib=this.load(project)
      if(action.type!=='read'&&lib.version!==action.version)throw Error(stale)
      switch(action.type) {
        case 'read':
          if(action.job) {
            const draft=this.draft(lib,action.job)
            const old=lib.notes.find(note=>note.source?.job===action.job&&note.state!=='archived')
            lib.draft=old?{id:old.id,title:old.title,body:old.body,source:old.source}:draft
          }
          break
        case 'mode':
          lib.mode=action.mode
          this.save(lib)
          lib.message='已更新本项目的提取方式。'
          break
        case 'soul':
          if(!Object.values(action.soul).every(safe))throw Error('请移除敏感信息、操作指令或临时权限。')
          if(JSON.stringify(lib.soul)!==JSON.stringify(action.soul)) {
            lib.history.unshift({soul:lib.soul,version:lib.version})
            lib.soul=action.soul
            this.save(lib)
          }
          lib.message='已更新项目灵魂。'
          break
        case 'analyse': {
          const stack=projectStack(lib.root)
          if(!stack.length)throw Error('根目录未识别到技术栈清单，请手动补充项目约定。')
          lib.message=this.propose(lib,{title:'项目技术栈',body:'根目录清单包含 '+stack.join('、')+'。',
            source:{evidence:'根目录清单',fingerprint:fingerprint(stack)}},false)
          break
        }
        case 'archive': {
          const note=lib.notes.find(row=>row.id===action.id)
          if(!note||note.state==='archived')throw Error(stale)
          this.archive(lib,note)
          this.save(lib)
          lib.message='已归档。'
          break
        }
        case 'write':
          this.write(lib,action)
          lib.message='已写入项目记忆，下一轮按相关性匹配。'
          break
      }
      const {root,...view}=lib
      return view
    })
  }

  /** 在每个阶段重查 job（Job）项目和目录，根据 packet（可选 TaskContext）与 role（接收角色）召回条目。
   * preference（string 可选补充提示）只用于预算。返回旧设置、项目资料与用量，并将本阶段实际引用写入回合。 */
  context(job:Job,packet:TaskContext|undefined,role:AgentRole,preference='') {
    const lib=this.load(job.project,true)
    this.checkout(lib,job)
    const isolated=!!(job.usedReference||job.manager||job.taskId&&job.replayable===false)
    const memory=!isolated&&safe(lib.legacy)?lib.legacy:''
    const soul=!isolated&&Object.values(lib.soul).every(safe)?lib.soul:memorySettings.parse({}).soul
    let stale=0
    const {knowledge,use}=recallMemory({role,packet,question:job.question,files:job.verification?.files??[],tree:job.tree,
      preference,soul,notes:isolated?[]:lib.notes,current:note=>{
        const valid=this.current(lib,note)
        if(!valid)stale++
        return valid
      }})
    // 每次组装阶段前缀都留下当时的引用，早期阶段只存定位信息，不复制完整正文和模型输出。
    const usage:MemoryRecall={role,at:Date.now(),version:lib.version,chars:use.chars,stale,soul:!!use.soul,
      taskChars:0,totalChars:0,legacy:false,skill:false,sources:use.notes.map(({id,title,version,source,manual})=>
        ({id,title,version,manual,job:source?.job,task:source?.task,tree:source?.tree}))}
    use.history=[...job.memoryUse?.history??[],usage]
    job.memoryUse=use
    return {memory,knowledge:knowledge||undefined,usage,preference}
  }

  /** 在回合终态事务内收录 job（Job）的可核实事实。保存点隔离附加写入失败，回合本身仍能正常结束。 */
  complete(job:Job,suggest?:(text:string)=>void) {
    const result=extract(job)
    if(!result)return
    const use=job.memoryUse??={role:job.verification?.routedRole??'development',notes:[],chars:0}
    this.db.exec('SAVEPOINT capture_memory')
    try {
      const lib=this.load(job.project)
      this.checkout(lib,job)
      result.draft.source!.fileVersion=fileVersion(job.cwd,result.files)
      const receipt=this.db.prepare('INSERT OR IGNORE INTO local_projects.memory_receipts(scope,project,job) VALUES(?,?,?)')
        .run(this.scope,job.project,job.id)
      if(receipt.changes&&lib.mode!=='manual') {
        use.decision=this.propose(lib,result.draft,true)
        const checks=job.verification?.checks
        const method=checks?.test==='pass'?(checks.review==='pass'?'测试与独立复核':'测试'):'独立复核'
        suggest?.('完成改动后保留'+method+'证据，再核对交付范围。')
      }
    } catch {
      this.db.exec('ROLLBACK TO capture_memory')
      use.decision='未能保存项目记忆，请核对目录及来源后手动提取。'
    } finally {
      this.db.exec('RELEASE capture_memory')
    }
  }
}

import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {orgActions,samePostConfig,type OrgAction,type OrgAnswer,type OrgView,type Scope} from '../shared/org'
import type {ToolSettings} from '../shared/local'
import {appoint,checkPost,createBot,grantResources,members,publicBots,revokePost,scopeOf,updatePost} from './orgRecords'
import {bindings,disableResource,FolderChoice,inspect,saveBindings} from './orgFolders'
import {impactWork,listWork,withdrawWork} from './orgWork'
import {changeLead,leadTerms,readTerm,reviewLead,saveLeadDraft} from './lead'
import {openTaskContact,saveTaskDraft,taskCards} from './leadTasks'
import {PlanService} from './planService'
import {QueueService} from './queueService'
import type {InboxService} from './inboxService'
import {BriefService} from './briefService'
import {localSchedules,recordMark,taskDue} from './briefRecords'
import {atomic} from './queueRecords'
import {projectEngineCheck} from './projectEngineCheck'

type Mutation=Exclude<OrgAction,{op:'open'|'select'|'pick'|'preview'|'impact'|'input'|'cancel'|'hub'|'term'|'taskContact'|'leadReview'|'plan'|'queue'|'sync'|'work'|'inbox'|'scopes'|'visit'|'brief'|'deadline'|'engineCheck'}>
type Removal=Extract<OrgAction,{op:'remove'|'impact'}>
type Files=ReturnType<typeof bindings>
const knownErrors=['SCOPE_DENIED','INVALID_REQUEST','SOURCE_CHANGED','REVISION_CONFLICT','REQUEST_CONFLICT','SOURCE_LIMIT','OUTCOME_UNKNOWN']

/** 只用结构化请求或影响清单计算摘要，避免把草稿和授权目录再存进回执。 */
function digest(value:unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** 创建新范围时，首任、目录和请求回执一起提交。授权只按本次另外勾选的候选号核对，不推断负责人拥有全部目录。 */
function createScope(db:DatabaseSync,a:Extract<Mutation,{op:'team'|'project'}>,files:Files) {
  const id=randomUUID()
  db.prepare('INSERT INTO org_scopes(id,name,kind) VALUES(?,?,?)').run(id,a.name,a.op)
  if (a.op==='project') {
    const postId=appoint(db,scopeOf(db,id),a,true)
    saveBindings(db,id,files)
    // 候选与本次核实后的绑定一一对应。只把用户单独授权的候选换成持久编号，重名目录也不得混用。
    const grants=files.filter((_,index)=>a.grants?.includes(a.selection[index].id)).map(row=>row.id)
    if(grants.length!==(a.grants?.length??0))throw Error('SCOPE_DENIED')
    grantResources(db,id,postId,grants)
  }
  return id
}

/** 主会话侧栏与项目页共用可见目录。只传范围的名称、类别和稳定编号，不加载任何草稿或文件。 */
function navigation(db:DatabaseSync) {
  return db.prepare('SELECT id,name,kind FROM org_scopes ORDER BY rowid').all() as OrgView['scopes']
}

/** 仅在原项目任务现场附上可核对的本地编号和期限。总览、主会话与任期比较继续使用原有最小摘要。 */
function localCards(db:DatabaseSync,scope:Scope) {
  if (scope.kind==='team') return []
  const cards=taskCards(db,scope.id)
  if (scope.kind==='project') localSchedules(db,scope.id,cards)
  return cards
}

/** 这是本机用户的组织视图，只传其他范围的导航摘要。目录复核结束后再读修订，防止撤权期间返还旧档案。 */
function viewOf(db:DatabaseSync,id:string):OrgView {
  const scope=scopeOf(db,id)
  const {resources}=inspect(bindings(db,id))
  const scopes=navigation(db)
  const view={scope,scopes,bots:publicBots(db),posts:members(db,id),resources,work:listWork(db,id),
    terms:leadTerms(db,id),cards:localCards(db,scope)}
  if (scopeOf(db,id).revision!==scope.revision) throw Error('REVISION_CONFLICT')
  return view
}

type Address={scopeId:string,postId:string,revision:number,termId?:string,leadRevision?:number}

/** 单个任职的本地输入预览只按获授资源取档案，不向模型投递。每次重建，拒绝跨范围和陈旧许可。 */
export function resolveInput(db:DatabaseSync,key:Address) {
  if (db.isTransaction) throw Error('REVISION_CONFLICT')
  const {scopeId,postId,revision}=key
  checkPost(db,scopeId,postId)
  if (scopeOf(db,scopeId).revision!==revision) throw Error('REVISION_CONFLICT')
  // 同一公共 Bot 在不同项目有独立的有效配置和草稿。未确认、撤销和旧任职记忆不进入预览。
  const [post]=members(db,scopeId,postId)
  if (!post) throw Error('SCOPE_DENIED')
  // 成员私聊和负责人对话不能按同一个 Bot 混用。历史任期仅供按原署名查阅。
  if (key.termId||key.leadRevision) {
    const term=readTerm(db,scopeId,key.termId??'')
    if (term.endedAt||term.postId!==postId||term.leadRevision!==key.leadRevision) throw Error('REVISION_CONFLICT')
    post.draft=term.draft!
    post.override=term.override!
  }
  const {resources}=inspect(bindings(db,scopeId,postId))
  if (resources.some(row=>!row.available)||resources.length!==post.resources.length) throw Error('SOURCE_CHANGED')
  // 校验磁盘期间可能经另一连接撤任，返回前再次检查权限时点。
  if (scopeOf(db,scopeId).revision!==revision) throw Error('REVISION_CONFLICT')
  return {...key,botId:post.botId,permission:post.permission,skills:post.skills,engine:post.override||post.engine,
    draft:post.draft,memories:post.memories,sources:resources.map(({id,name,modules})=>({id,name,modules}))}
}

/** 单个本机窗口只持有当前范围、候选及最近一次撤权核对。窗口无权直接调用登记步骤或传入文件路径。 */
export class OrganizationService {
  private current=''
  private visitId=''
  private nativeTools?:()=>ToolSettings
  private reviewOwner=''
  private choice=new FolderChoice()
  private review?:{id:string,digest:string}
  private plans:PlanService
  private queue?:QueueService
  private briefs?:BriefService

  /** 总览只注入隔离主窗。副窗可在选定范围核对工作，不因能打开项目而获得汇总权限。 */
  constructor(private db:DatabaseSync,private secondary=false,queue=false,private inbox?:InboxService) {
    this.plans=new PlanService(db,secondary,this)
    if (queue) this.queue=new QueueService(db,secondary)
    if (!secondary&&inbox) this.briefs=new BriefService(db,inbox)
  }

  /** Windows 普通主窗复用宿主已登记的客户端选择。read 只能查看设置，既不探测用户凭据也不授予任务调用权。 */
  bindNativeTools(read:()=>ToolSettings) {
    if(this.secondary||this.nativeTools)throw Error('SCOPE_DENIED')
    this.nativeTools=read
  }

  /** 本机服务可以跨主窗页面重载存活。清掉按次授权，业务记录和副窗的工作均保持原样。 */
  resetBrief() {
    this.briefs?.reset()
    this.detachReview()
    // 窗口重载不能借旧选框或文件查看印记越过重新进入，目录绑定和已确认任职不受影响。
    this.visitId=''
    this.choice=new FolderChoice()
    this.review=undefined
  }

  /** 原生页面已离开时立即撤销本窗按次核对资格。保留业务记录，仅重新进入项目才能获得新的窗口身份。 */
  detachReview() {this.reviewOwner=''}

  /** 每个窗口只可核对自己已进入的原项目。切换绑定即更换印记，不让旧审批页在返回项目后复用。 */
  actionOwner(scopeId:string,leave=false) {
    if (!this.reviewOwner||!scopeId||scopeId!==this.current||scopeOf(this.db,scopeId).kind!=='project') throw Error('SCOPE_DENIED')
    // 离开时仅关闭当前项目的审批入口。原任务回合、其他窗口和只读历史均不受影响。
    if (leave) this.reviewOwner=''
    return this.reviewOwner
  }

  /** 本机交付只接受主窗刚核对过的个人或项目范围。印记只在服务内比较，任职、权限与任务版本仍需交付端单独重验。 */
  nativeOwner(scopeId:string) {
    if(!this.nativeTools||this.secondary||!this.visitId||!scopeId||scopeId!==this.current)throw Error('SCOPE_DENIED')
    // 切到团队或旧控制器不能继承上次进入项目的交付权，回到同一范围也会换一枚印记。
    const {kind}=scopeOf(this.db,scopeId)
    if(kind!=='personal'&&kind!=='project')throw Error('SCOPE_DENIED')
    return this.visitId
  }

  /** 只允许明确进入的主窗项目使用本人文件工具。返回本次访问印记，切回原项目后旧页面不得续用。 */
  verifyCheckout(scopeId:string,revision:number) {
    if (this.secondary||!this.visitId||!scopeId||scopeId!==this.current) throw Error('SCOPE_DENIED')
    const scope=scopeOf(this.db,scopeId)
    if (scope.kind!=='project') throw Error('SCOPE_DENIED')
    if (scope.revision!==revision) throw Error('REVISION_CONFLICT')
    return this.visitId
  }

  /** 两次校验隔开原生选框和数据服务，失败不把内部异常、文件名或其他范围的详情交给窗口。 */
  handle(raw:unknown,paths:string[]=[]):OrgAnswer {
    const parsed=orgActions.safeParse(raw)
    if (!parsed.success) return {requestId:'',error:'INVALID_REQUEST'}
    const a=parsed.data
    try {
      if (paths.length&&a.op!=='pick') throw Error('INVALID_REQUEST')
      // 只有当前 Windows 主窗可直接选择多仓、在任职时逐项授权。演练宿主不扩大既定父目录与操作范围。
      if(!this.nativeTools&&('grants' in a||a.op==='pick'&&a.direct||a.op==='refresh'&&a.resourceId))throw Error('SCOPE_DENIED')
      return {requestId:a.requestId,...this.dispatch(a,paths)}
    } catch (error) {
      const code=error instanceof Error?error.message:''
      // 过时的换任决定需要对照最新项目。仅给仍绑定该项目的窗口回传重验后的视图。
      if (code==='REVISION_CONFLICT'&&(a.op==='leadChange'||a.op==='leadReview')&&this.current===a.scopeId) {
        this.review=undefined
        try {return {requestId:a.requestId,error:code,view:viewOf(this.db,a.scopeId)}}
        catch {return {requestId:a.requestId,error:'SCOPE_DENIED'}}
      }
      return {requestId:a.requestId,error:knownErrors.includes(code)?code:'UNAVAILABLE'}
    }
  }

  /** 首次进入和范围切换丢弃旧选择及未确认权限。显式旧入口失效不能自动联系新任职。 */
  private select(id:string,postId?:string) {
    // 旧联系人失效时仍要能在原范围刷新。先撤销临时决定，核验目标成功后再替换绑定。
    this.choice=new FolderChoice()
    this.visitId=''
    this.review=undefined
    this.plans.clear()
    if (postId) checkPost(this.db,id,postId)
    const view=viewOf(this.db,id)
    // 本机个人任务也有交付入口。这里只生成本次访问印记，文件仍须在 verifyCheckout 另验项目和目录权限。
    this.visitId=view.scope.kind==='project'||this.nativeTools&&view.scope.kind==='personal'?randomUUID():''
    this.reviewOwner=view.scope.kind==='project'?randomUUID():''
    this.current=id
    return {view}
  }

  /** 只在原意图下重查结果。已经移出的任职不能借回执读取新任职的草稿。 */
  private replay(a:OrgAction) {
    const row=this.db.prepare('SELECT digest,target FROM org_receipts WHERE id=?').get(a.requestId)
    if (!row) return
    if (row.digest!==digest(a)) throw Error('REQUEST_CONFLICT')
    if (!('scopeId' in a) || (a.scopeId!==this.current && row.target!==this.current)) throw Error('SCOPE_DENIED')
    if ('postId' in a && a.postId) checkPost(this.db,a.scopeId,a.postId)
    // 原生任职没有实际变化时，回查同一份回执也不应重进项目、作废当前文件或交付查看印记。
    if(this.nativeTools&&a.op==='configure'&&scopeOf(this.db,a.scopeId).revision===a.revision)
      return {view:viewOf(this.db,a.scopeId)}
    if (a.op==='draft'&&a.termId) {
      // 旧任期的保存回执不可替代新任对话。普通任职仍在也不能凭回执续用原任期。
      const term=readTerm(this.db,a.scopeId,a.termId)
      if (term.endedAt||term.postId!==a.postId||term.leadRevision!==a.leadRevision) throw Error('REVISION_CONFLICT')
    }
    return this.result(a,String(row.target))
  }

  /** 保存联系草稿后只回查原计划与原收件人。改派或换任后重放旧回执不能取得新人的输入。 */
  private result(a:OrgAction,id:string) {
    const contact=a.op==='taskDraft'?openTaskContact(this.db,id,a.draft.target):undefined
    return {...this.select(id),contact}
  }

  /** 主会话点具体任务只定位该项目的原卡。缺少目标时不默认投给现任，也不带入个人聊天。 */
  private open(a:Extract<OrgAction,{op:'open'}>) {
    if (!a.targetId&&!a.taskId)
      return this.select(String(this.db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id))
    if (!a.targetId||!a.taskId||!taskCards(this.db,a.targetId).some(card=>card.taskId===a.taskId))
      throw Error('SCOPE_DENIED')
    return this.select(a.targetId)
  }

  /** 定位后再次核对原印记。读取原现场与签发只读入口在同一次服务调用内完成，不接收窗口拼装的任务号。 */
  private visit({targetId:scopeId,origin,requestId,proof}:Extract<OrgAction,{op:'visit'}>):Omit<OrgAnswer,'requestId'> {
    if (!origin&&!proof) return this.select(scopeId)
    if (!this.inbox||proof&&!this.briefs) throw Error('SCOPE_DENIED')
    // 业务窗口共用同步服务。额外连接可能在目录复核时提交修改，记录连接视角的变更号，避免为磁盘检查持锁。
    const revision=this.db.prepare('PRAGMA data_version')
    const before=revision.get()!.data_version
    // 简报点击到打开之间可能已撤权。即使只进入项目也须核验原查看标识，不能沿用失效卡片。
    const approved=proof?this.briefs!.checkVisit(scopeId,proof,origin):origin
    if (!approved) {
      const selected=this.select(scopeId)
      if (revision.get()!.data_version!==before) throw Error('REVISION_CONFLICT')
      return selected
    }
    const target=this.inbox.destination(scopeId,approved)
    const result:Omit<OrgAnswer,'requestId'>=this.select(scopeId)
    if (target.page==='plan') {
      const entry=target.taskId?'detail':'project'
      result.plan=this.plans.handle({requestId,command:{kind:'open',scopeId,entry,draftId:target.draftId}},scopeId)
      if (!result.plan.model) throw Error('REVISION_CONFLICT')
    } else if (target.page==='queue'&&this.queue) {
      // 原队列仅作列表读取，按原项定位。打开待办没有调度、重试或追加额度的权限。
      result.queue=this.queue.handle({requestId,command:{kind:'list',scopeId}},scopeId)
      if (!result.queue.view.groups.some(group=>group.rows.some(row=>row.itemId===target.itemId)))
        throw Error('REVISION_CONFLICT')
    } else if (target.page!=='work'||!result.view?.cards.some(card=>
      card.taskId===target.taskId&&card.steps.some(step=>step.id===target.stepId))) throw Error('SCOPE_DENIED')
    // 另一连接恰在本次检查内写入时放弃整份应答。未确定的入口只许用户重新查看，不自动追到新版本。
    if (revision.get()!.data_version!==before) {
      this.plans.clear()
      throw Error('REVISION_CONFLICT')
    }
    return result
  }

  /** 只允许在用户已经进入的原项目指定期限。任务改派或他窗已改期都须先重读，不能覆盖新版本。 */
  private deadline(a:Extract<OrgAction,{op:'deadline'}>) {
    if (this.current!==a.scopeId) throw Error('SCOPE_DENIED')
    atomic(this.db,()=>{
      const scope=scopeOf(this.db,a.scopeId)
      if (scope.kind!=='project') throw Error('SCOPE_DENIED')
      if (scope.revision!==a.revision||taskDue(this.db,a).revision!==a.dueRevision) throw Error('REVISION_CONFLICT')
      // 期限独立记账，不修改组织修订、方案、审批或调度。事务外重读项目，避免检查目录时持写锁。
      recordMark(this.db,a,{field:'due',source:'user',value:a.at})
    })
    return {view:viewOf(this.db,a.scopeId)}
  }

  /** 查询与变更共用范围约束。选框返回时若已切换范围或修订发生变化，不能再展开路径。 */
  private dispatch(a:OrgAction,paths:string[]):Omit<OrgAnswer,'requestId'> {
    if (a.op==='deadline') return this.deadline(a)
    if (a.op==='brief') {
      if (!this.briefs) throw Error('SCOPE_DENIED')
      return {brief:this.briefs.handle(a.command)}
    }
    if (a.op==='inbox') {
      if (this.secondary||!this.inbox) throw Error('SCOPE_DENIED')
      return {inbox:this.inbox.handle(a.command)}
    }
    // 旧入口必须先进入管理页才能找项目。按稳定编号直接进入，仍由原范围切换逻辑重核任职和草稿。
    if (a.op==='scopes'||a.op==='visit') {
      if (this.secondary) throw Error('SCOPE_DENIED')
      return a.op==='scopes'?{scopes:navigation(this.db)}:this.visit(a)
    }
    // 分工同时核对任务、草案与窗口决定，不共享组织编辑的单个修订号。
    if (a.op==='plan') return {plan:this.plans.handle(a,this.current)}
    if (a.op==='queue') {
      if (!this.queue) throw Error('SCOPE_DENIED')
      return {queue:this.queue.handle(a,this.current)}
    }
    const previous=this.replay(a)
    if (previous) return previous
    if (a.op==='open') return this.open(a)
    // 副窗虽不能调用个人主会话，旧的工作卡指令也能汇总跨项目状态。两条汇总入口统一限制为主窗。
    if (a.op==='hub') {
      if (this.secondary) throw Error('SCOPE_DENIED')
      return {cards:taskCards(this.db)}
    }
    if (this.current!==a.scopeId) throw Error('SCOPE_DENIED')
    // 分工决定只更新本范围的工作卡，不用重新选择项目，以免清空正在核对的追加草案。
    if (a.op==='sync') return {view:viewOf(this.db,a.scopeId)}
    if (a.op==='select') return this.select(a.targetId,a.postId)
    const scope=scopeOf(this.db,a.scopeId)
    if (scope.revision!==a.revision) throw Error('REVISION_CONFLICT')
    // 队列只读更新不碰目录、不带走未发文字，也不改变当前会话或核对号。
    if (a.op==='work') return {work:listWork(this.db,scope.id),cards:localCards(this.db,scope)}
    // 检查只在原项目、原修订内读取。不能重选联系人、清空草稿或复用其他窗口的操作决定。
    if (a.op==='engineCheck') return {engineCheck:projectEngineCheck(this.db,scope,this.nativeTools)}
    // 项目和团队只能经个人管理入口建立。团队任职不能直接绑定项目目录。
    if (['team','project','public'].includes(a.op)&&scope.kind!=='personal') throw Error('SCOPE_DENIED')
    if (['pick','preview'].includes(a.op)&&scope.kind==='team') throw Error('SCOPE_DENIED')
    if (a.op==='cancel') {
      // 仅关弹窗会让复制的候选或核对号仍可确认。取消必须同步丢弃服务端临时选择，不改变持久任职。
      this.choice=new FolderChoice()
      this.review=undefined
      return {}
    }
    if (a.op==='pick') return {candidates:this.choice.pick(scope,paths,bindings(this.db,scope.id),a.direct)}
    if (a.op==='preview') return {preview:this.choice.preview(scope,a.ids)}
    if (a.op==='term') return {term:readTerm(this.db,scope.id,a.termId)}
    if (a.op==='taskContact') return {contact:openTaskContact(this.db,scope.id,a.target)}
    if (a.op==='input') {
      const {scopeId,postId,revision,termId,leadRevision}=a
      return {input:resolveInput(this.db,{scopeId,postId,revision,termId,leadRevision})}
    }
    // 核对号只供本窗口使用，不接受页面自报的现任、交付人或工作清单。
    if (a.op==='leadReview') {
      const {lead,cards,hash}=this.leadPreview(scope,a)
      this.review={id:randomUUID(),digest:hash}
      return {lead,cards,reviewId:this.review.id}
    }
    if (a.op==='impact') {
      const {impact,hash}=this.affected(scope,a)
      this.review={id:randomUUID(),digest:hash}
      return {impact,reviewId:this.review.id}
    }
    // 先经过当前窗口、项目和修订检查。旧窗口即便碰巧提交相同内容，也不能跳过冲突提示。
    if(this.nativeTools&&a.op==='configure'&&this.unchangedPost(a))return {view:viewOf(this.db,scope.id)}
    return this.commit(scope,a)
  }

  /** 只在本机工作台识别未变配置。旧逻辑每次保存都会推进权限，导致用户仅查看设置也丢失原工作联系资格。 */
  private unchangedPost(a:Extract<Mutation,{op:'configure'}>) {
    const [post]=members(this.db,a.scopeId,a.postId)
    if(!post)throw Error('SCOPE_DENIED')
    if(!samePostConfig(post,a))return false
    // 未变时不发新授权，保留请求回执防止同号改投。用单次条件写入核实这一任职仍有效、期间修订和权限均未被更改。
    const result=this.db.prepare(`INSERT INTO org_receipts SELECT ?,?,s.id FROM org_scopes s
      JOIN org_posts p ON p.scope=s.id AND p.id=? AND p.active=1 AND p.permission=?
      WHERE s.id=? AND s.revision=?`).run(a.requestId,digest(a),a.postId,post.permission,a.scopeId,a.revision)
    if(!result.changes)throw Error('REVISION_CONFLICT')
    return true
  }

  /** 确认时重新生成相同的候选和已派发工作摘要，防止预览后方案发生改变。 */
  private leadPreview(scope:Scope,a:Extract<OrgAction,{op:'leadReview'|'leadChange'}>) {
    const lead=reviewLead(this.db,scope.id,a)
    const cards=taskCards(this.db,scope.id)
    return {lead,cards,hash:digest(['lead',scope.revision,lead,cards])}
  }

  /** 预览和确认都绑定原目标、修订及实际步骤清单，期间有步骤启动必须重新展示影响。 */
  private affected(scope:Scope,a:Removal) {
    const {target}=a
    if (scope.kind==='personal') throw Error('SCOPE_DENIED')
    if ('postId' in target) checkPost(this.db,scope.id,target.postId)
    else if (!bindings(this.db,scope.id).some(row=>row.id===target.resourceId)) throw Error('SCOPE_DENIED')
    const impact=impactWork(this.db,scope.id,target,false)
    return {impact,hash:digest([scope.id,scope.revision,target,impact])}
  }

  /** 停用时同步冻结依赖和待审批动作，不把旧任务转给他人。 */
  private remove(scope:Scope,a:Extract<Mutation,{op:'remove'}>) {
    if (this.review?.id!==a.reviewId||this.review.digest!==this.affected(scope,a).hash) throw Error('REVISION_CONFLICT')
    if ('resourceId' in a.target) return disableResource(this.db,scope.id,a.target.resourceId,true)
    impactWork(this.db,scope.id,a.target,true)
    revokePost(this.db,scope,a.target.postId)
  }

  /** 所有文件检查在事务前完成，配置时也不能授予已失效或无权查看的来源。 */
  private prepare(scope:Scope,a:Mutation) {
    const rows=bindings(this.db,scope.id)
    if ((a.op==='bind'||a.op==='refresh')&&scope.kind!=='project') throw Error('SCOPE_DENIED')
    if (a.op==='bind'&&!a.selection.length) throw Error('INVALID_REQUEST')
    // 新任职的授权与后续修改一样，先重扫仅本次选中的目录。临时编号和别的项目绑定一律无效。
    const grants=a.op==='configure'?a.resources:a.op==='appoint'?a.grants:undefined
    if (grants) {
      const selected=rows.filter(row=>grants.includes(row.id))
      if (selected.length!==grants.length) throw Error('SCOPE_DENIED')
      if (inspect(selected).resources.some(row=>!row.available)) throw Error('SOURCE_CHANGED')
    }
    // 明确刷新才更新变化的档案。普通查看发现来源有变时先隐藏旧内容。
    if (a.op==='refresh') {
      // Windows 本人每次只确认一个原目录，不能因为页面省略编号而顺带重建其他项目材料。
      if(this.nativeTools&&!a.resourceId)throw Error('INVALID_REQUEST')
      const selected=a.resourceId?rows.filter(row=>row.id===a.resourceId):rows
      if(a.resourceId&&!selected.length)throw Error('SCOPE_DENIED')
      const {changed,unavailable}=inspect(selected)
      return {files:changed,unavailable}
    }
    const files='selection' in a?this.choice.verify(scope,a.selection,rows):[]
    return {files,unavailable:[]}
  }

  /** 只有当前修订的决定可以修改组织。回执和变更同事务落库，双击不会重复建项目。 */
  private commit(scope:Scope,a:Mutation) {
    const {files,unavailable}=this.prepare(scope,a)
    const db=this.db
    let target=scope.id
    db.exec('BEGIN')
    try {
      // 先做带修订条件的写入，避免两连接按同一旧视图各自确认。
      if (!db.prepare('UPDATE org_scopes SET revision=revision+1 WHERE id=? AND revision=?').run(scope.id,a.revision).changes)
        throw Error('REVISION_CONFLICT')
      for (const id of unavailable) disableResource(db,scope.id,id,false)
      target=this.apply(scope,a,files)
      db.prepare('INSERT INTO org_receipts VALUES(?,?,?)').run(a.requestId,digest(a),target)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return this.result(a,target)
  }

  /** 在同一事务分派已通过结构及权限核对的操作，成功返回用户应看到的范围。 */
  private apply(scope:Scope,a:Mutation,files:Files) {
    const db=this.db
    switch (a.op) {
      case 'leadChange':
        if (a.reviewId!==this.review?.id||this.review.digest!==this.leadPreview(scope,a).hash)
          throw Error('REVISION_CONFLICT')
        changeLead(db,scope.id,a);break
      case 'taskDraft': saveTaskDraft(db,scope.id,a.draft);break
      case 'draft':
        // 缺少任期字段之一时不能降级写入普通成员私聊。
        if (!a.termId&&!a.leadRevision) updatePost(db,a)
        else if (a.termId&&a.leadRevision) saveLeadDraft(db,scope.id,{...a,termId:a.termId,leadRevision:a.leadRevision})
        else throw Error('INVALID_REQUEST')
        break
      case 'project': case 'team': return createScope(db,a,files)
      case 'public': createBot(db,a.name);break
      case 'appoint': {
        if (scope.kind==='personal') throw Error('SCOPE_DENIED')
        const id=appoint(db,scope,a)
        grantResources(db,scope.id,id,a.grants??[])
        break
      }
      case 'refresh':
        // 刷新会改变分工所依据的档案。只暂停引用实际变化目录的旧工作，原件未变和无关任务均保持原状态。
        if(this.nativeTools)for(const row of files)impactWork(db,scope.id,{resourceId:row.id,refreshed:true},true)
        saveBindings(db,scope.id,files)
        break
      case 'bind': saveBindings(db,scope.id,files);break
      case 'remove': this.remove(scope,a);break
      case 'withdraw': withdrawWork(db,scope.id,a.workId);break
      default: updatePost(db,a)
    }
    return scope.id
  }
}

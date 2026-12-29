import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {PlanAnswer,PlanCommand,PlanEdit,PlanModel} from '../shared/plan'
import type {PlanForm,PlanReview} from '../shared/planRules'
import {asUser,checkDestination,conflict,createBatch,loadDraft,planContext,planList,splitMessage,startModel} from './planDesk'
import {PlanRuleError,reviewPlan,validateDraft} from './planRules'
import {publishPlan,readPlanHistory,recordChange,rejectChange} from './planWork'
import {scopeOf} from './orgRecords'
import {readManagerAnswer} from './nativePlanSource'
import {lastBatch} from './planProgress'
import {prepareLoginCheck} from './loginForm'
import {nativeDeliveryFeedback,nativeDeliveryStatus} from './nativeDeliverySource'
import type {OrganizationService} from './organization'
import {guardSource,recordSource,recoverSource,resolveAnswer,selectedAnswer,type AnswerLink} from './planAnswer'

type EditRequest=Extract<PlanCommand,{kind:'edit'}>
type Action={requestId:string,command:PlanCommand}
type Reply=Pick<PlanAnswer,'notice'|'draftIds'|'taskId'|'version'|'changed'>

/** 按严格解析后的意图和服务器核对清单比较。只存摘要与稳定编号，不把输入全文复制到回执。 */
function digest(value:unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** 仅绑定本版对应的实际工作。工作撤回、审批改变或开始后，旧核对不能把已撤回项再次登记为等待。 */
function workStamp(db:DatabaseSync,m:PlanModel) {
  if (!m.taskId) return ''
  // 同一运行步骤追加排队文字时，工作状态仍为执行中。带入会话修订，避免沿用未列出后续项的旧预览。
  const rows=db.prepare(`SELECT w.id,w.state,w.active,w.approvalId,w.expired,w.reason,w.queueHold,
    (SELECT sum(i.revision) FROM queue_items i WHERE i.scope=w.scope AND i.step=w.id) AS queueRevision FROM plan_versions p
    JOIN org_work w ON w.scope=p.scope AND w.plan=p.workGroup AND w.active=1
    WHERE p.scope=? AND p.taskId=? AND p.version=? ORDER BY w.id`)
    .all(m.context.scope.id,m.taskId,m.baseVersion)
  // 任职、目录与引擎另按参与人快照校验。其他任务即使在同一项目，也不属于本次用户决定。
  return digest(rows)
}

/** 本地写事务只保护草案、方案、冻结与幂等回执。目录核验、展示和用户决定均在外部完成。 */
function commit(db:DatabaseSync,a:Action,scope:string,apply:()=>Reply) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result=apply()
    db.prepare('INSERT INTO plan_receipts(requestId,digest,scope,result) VALUES(?,?,?,?)')
      .run(a.requestId,digest(a.command),scope,JSON.stringify(result))
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** 草案独立版本与任务版本分开比较。旧编辑不得覆盖新稿，也不能将已取消或已确认的记录重新打开。 */
function storeDraft(db:DatabaseSync,m:PlanModel,status:'open'|'cancelled'|'confirmed') {
  const {draftId,revision,baseVersion,taskId,entry,form,body,recorded}=m
  const scope=m.context.scope.id
  if (!revision) {
    if (status!=='open') throw Error('REVISION_CONFLICT')
    db.prepare(`INSERT INTO plan_drafts(draftId,scope,taskId,baseVersion,revision,entry,body,form,recorded)
      VALUES(?,?,?,?,1,?,?,?,?)`).run(draftId,scope,taskId,baseVersion,entry,body,JSON.stringify(form),Number(recorded))
    return
  }
  // 窗口只能提交自己原先打开的对象。重设基线也须保留原任务和关联的补充记录。
  const saved=db.prepare(`UPDATE plan_drafts SET baseVersion=?,form=?,body=?,recorded=?,revision=revision+1,status=?
    WHERE scope=? AND draftId=? AND revision=? AND taskId=? AND status='open'`)
    .run(baseVersion,JSON.stringify(form),body,Number(recorded),status,scope,draftId,revision,taskId)
  if (saved.changes!==1) throw Error('REVISION_CONFLICT')
}

/** 追加仅给所选步骤纳入文字，后序只暂停待核对。原任务与已确认的其他步骤保持原值。 */
function supplement(m:PlanModel,edit:Extract<PlanEdit,{kind:'record'}>) {
  if (!m.taskId||m.recorded||!m.body||new Set(edit.affected).size!==edit.affected.length)
    throw Error('INVALID_REQUEST')
  // 补充阶段只能勾选原版步骤。若沿用重比时窗口自报的表单，其他范围的任职也会混入本地记录。
  const original=m.history.versions.at(-1)?.review.snapshot.form
  if (!original) throw Error('SCOPE_DENIED')
  const steps=original.steps.map(step=>{
    if (!edit.affected.includes(step.key)) return step
    const input=[step.input,edit.body].filter(Boolean).join('\n')
    if (input.length>8000) throw new PlanRuleError('补充后步骤输入超过 8000 字，请缩短内容。')
    return {...step,input}
  })
  return {...m,body:edit.body,recorded:true,form:{...asUser(original),steps}}
}

/** 基线变化时保留本窗口明确调整的字段。未修改字段和未碰过的步骤采用最新值，避免静默撤销已生效的改派。 */
function mergeForm(original:PlanForm,local:PlanForm,latest:PlanForm):PlanForm {
  const result=asUser({...latest})
  for (const key of ['goal','acceptance','basis','feedback','deliveryId','deliverySkill'] as const) {
    if (original[key]!==local[key]) Object.assign(result,{[key]:local[key]})
  }
  // 仅按本任务中步骤的稳定键合并。重名、删除冲突都保留为此次待比较的显式差异。
  const prior=new Map(original.steps.map(s=>[s.key,s]))
  const own=new Map(local.steps.map(s=>[s.key,s]))
  const merged=new Map(latest.steps.map(s=>[s.key,s]))
  for (const key of prior.keys()) if (!own.has(key)) merged.delete(key)
  for (const [key,step] of own) {
    const base=prior.get(key),current=merged.get(key)
    if (digest(step)===digest(base??null)) continue
    if (!base||!current) {merged.set(key,step);continue}
    // 以字段为单位带入用户修改，执行者或依赖变化后仍须重新做权限与环路校验。
    const next={...current}
    for (const field of Object.keys(step) as (keyof typeof step)[])
      if (digest(base[field])!==digest(step[field])) Object.assign(next,{[field]:step[field]})
    merged.set(key,next)
  }
  return {...result,steps:[...merged.values()]}
}

/** 重新比较只生成本窗口候选，不发布或自动重试。同一稿已有新修订时另起独立副本。 */
function rebase(db:DatabaseSync,m:PlanModel,form?:PlanForm):PlanModel {
  if (form&&(m.readOnly||m.body&&!m.recorded)) throw Error('INVALID_REQUEST')
  // 同份草案已经确认时，旧稿已只读，不能反复尝试覆盖或再建首版任务。
  if (m.revision) {
    const target=db.prepare('SELECT taskId FROM plan_versions WHERE scope=? AND draftId=?').get(m.context.scope.id,m.draftId)
    if (target) {
      const taskId=String(target.taskId)
      const history=readPlanHistory(db,m.context.scope.id,taskId)
      const latest=history.versions.at(-1)!
      // 用户选择重新比较后只起一份无确认权的变更。原稿若登记过补充，也不能再提交同一条接收证据。
      return {...m,draftId:randomUUID(),revision:0,taskId,history,baseVersion:latest.version,
        form:mergeForm(m.form,form??m.form,latest.review.snapshot.form),review:undefined,reviewId:undefined,
        body:'',recorded:false,warning:undefined}
    }
    const row=db.prepare('SELECT status FROM plan_drafts WHERE scope=? AND draftId=?').get(m.context.scope.id,m.draftId)
    if (row?.status==='cancelled') throw new PlanRuleError('该草案已经取消，不能再次确认。请保留输入，关闭后另拟。')
  }
  const latest=m.history.versions.at(-1)
  const base=m.history.versions.find(row=>row.version===m.baseVersion)
  const local=form??m.form
  const next=base&&latest&&latest.version!==base.version?
    mergeForm(base.review.snapshot.form,local,latest.review.snapshot.form):asUser(local)
  const fresh={...m,form:next,readOnly:false,baseVersion:latest?.version??0,review:undefined,reviewId:undefined,warning:undefined}
  if (m.readOnly||!m.revision) return fresh
  const current=loadDraft(db,m.context.scope.id,m.draftId)
  if (current.revision===m.revision) return fresh
  // 两窗同时修改同一条已记录补充，不能复制其冻结与接收依据。须回到该条最新草案处理。
  if (m.recorded||current.recorded) throw new PlanRuleError('该补充已有更新，请保留输入并重开原记录。')
  return {...fresh,draftId:randomUUID(),revision:0}
}

/** 按当前权限和原版重新生成对照。记录补充后须保留相应新要求，不能用一次无关修改谎报纳入。 */
function compare(db:DatabaseSync,m:PlanModel):PlanReview {
  if (m.recorded) {
    // 一项补充可以选中多步。只检查任意输入含原文会误把移入其他步骤的要求标为已纳入。
    const row=db.prepare(`SELECT proof FROM plan_events WHERE scope=? AND taskId=? AND draftId=? AND kind='recorded'`)
      .get(m.context.scope.id,m.taskId,m.draftId)
    const selected:string[]=row?JSON.parse(String(row.proof)).selected:[]
    const steps=new Map(m.form.steps.map(step=>[step.key,step.input]))
    if (!selected.length||selected.some(key=>!steps.get(key)?.includes(m.body)))
      throw new PlanRuleError('原选步骤须分别保留已记录的补充。请核对要求，或取消草案并说明原因。')
  }
  return reviewPlan(m.context,m.form,m.history.versions.at(-1)?.review.snapshot)
}

/** 当前视图与确认核对号只存在一个窗口。换入口或关闭即放弃未决定的预览，重新打开不自动确认。 */
export class PlanService {
  private active?:PlanModel
  private reviewedWork=''
  private source?:AnswerLink

  /** 共用组织事务连接，不读外部配置。受限调用只能按当前组织范围办理本地分工。 */
  constructor(private db:DatabaseSync,private secondary=false,private owner?:OrganizationService) {}

  /** 页面切换会令旧核对号失效，已存草案和已受理请求仍可以原编号复查。 */
  clear() {this.active=undefined;this.reviewedWork='';this.source=undefined}

  /** 只接受本人从当前项目记录主动选中的单条原答复。沿用原提议人判定，目标和验收条件留给本人填写。 */
  private fromAnswer(cmd:Extract<PlanCommand,{kind:'answer'}>) {
    if(this.secondary||!this.owner)throw Error('SCOPE_DENIED')
    const {view,link,postId}=selectedAnswer(this.db,this.owner,cmd)
    const model=startModel(this.db,{kind:'new',scopeId:cmd.scopeId,entry:cmd.entry,
      body:'',postId,leadRevision:view.leadRevision})
    // 未选的私聊与记录不会成为交付人摘要，所选文字只放进首步输入。多步和本次覆盖仍须逐项选择。
    if(model.context.scope.revision!==cmd.address.revision)throw Error('REVISION_CONFLICT')
    model.form.goal=''
    model.form.steps[0].title='处理选中答复'
    model.form.steps[0].input=view.text.trim()
    model.source=view
    this.source=link
    return model
  }

  /** 仅主会话可以拆单或汇总。其他入口按本窗口实际选择核验，不接受假冒的任务或项目范围。 */
  private check(cmd:PlanCommand,current:string) {
    if (cmd.kind==='close') return
    if (cmd.kind==='edit') {
      if (!this.active||this.active.sessionId!==cmd.sessionId||this.active.context.scope.id!==cmd.scopeId)
        throw Error('SCOPE_DENIED')
      return
    }
    if ('entry' in cmd?cmd.entry==='hub':!('scopeId' in cmd&&cmd.scopeId)) {
      if (this.secondary) throw Error('SCOPE_DENIED')
    } else if (!('scopeId' in cmd)||!current||cmd.scopeId!==current) throw Error('SCOPE_DENIED')
  }

  /** 受理结果只含原任务、版本、草案号和说明。重送不能重建窗口核对号或找回已撤销内容。 */
  private replay(a:Action,current:string):Reply|undefined {
    const row=this.db.prepare('SELECT * FROM plan_receipts WHERE requestId=?').get(a.requestId)
    if (!row) return
    if (row.digest!==digest(a.command)) throw Error('REQUEST_CONFLICT')
    if (this.secondary&&row.scope!==current) throw Error('SCOPE_DENIED')
    return JSON.parse(String(row.result))
  }

  /** 只映射经过审核的规则提示。任何数据库错误、路径或原始输入都不直接暴露给窗口。 */
  handle(a:Action,current:string):PlanAnswer {
    try {
      // 受限调用在个人空间也不能重放主会话的拆单，先核对入口再返回任何跨项目受理摘要。
      const cmd=a.command
      if (cmd.kind!=='edit') this.check(cmd,current)
      const prior=this.replay(a,current)
      if (prior) return prior
      if (cmd.kind==='edit') this.check(cmd,current)
      // 仅主会话按正式任务号回到原问答。只读查阅不改变编辑中的草案，不能续接、重新发送或取得投递授权。
      if (cmd.kind==='original') return {original:readManagerAnswer(this.db,cmd.taskId)}
      if (cmd.kind==='list') return {list:planList(this.db,cmd.scopeId)}
      if (cmd.kind==='checkLoginForm') {
        // 新版模拟检查必须由主窗口原任务单独发起。原件核查在事务外，证据与防重回执一并提交。
        if(this.secondary||this.active)throw Error('SCOPE_DENIED')
        const persist=prepareLoginCheck(this.db,cmd,a.requestId)
        return commit(this.db,a,cmd.scopeId,persist)
      }
      if (cmd.kind==='split') {
        // 只在主会话本地按原文提示已有拆单，不能把另一意图按相似词合并；真正重送仍按原请求号回查。
        const previous=lastBatch(this.db,cmd.message)
        return {parts:splitMessage(this.db,cmd.message),list:planList(this.db),...(previous?{previous}:{})}
      }
      if (cmd.kind==='batch') {
        const personal=String(this.db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id)
        return commit(this.db,a,personal,()=>createBatch(this.db,a.requestId,cmd))
      }
      if (cmd.kind==='close') {
        if (this.active?.sessionId===cmd.sessionId) this.clear()
        return {}
      }
      // 打开时不向任何执行器投递。仅在成功生成新模型时才将其绑定到当前窗口。
      if (cmd.kind==='edit') return this.edit(a,cmd)
      this.clear()
      const model=cmd.kind==='answer'?this.fromAnswer(cmd):startModel(this.db,cmd)
      // 只在打开具体草案或回查任务时读取来源；批量列表、追加和改派不加载任职历史。
      if(cmd.kind==='open'||cmd.kind==='inspect')this.source=recoverSource(this.db,model,this.secondary)
      this.active=model
      return {model}
    } catch (error) {
      // 预览后失去任职或目录时原核对号应立即作废。恢复权限后也必须重新展示依据，不能继续点原确认。
      if (error instanceof PlanRuleError&&a.command.kind==='edit'&&a.command.edit.kind==='confirm'&&this.active)
        return this.stale(this.active,error.message)
      if (error instanceof PlanRuleError) return {problem:error.message}
      if (error instanceof Error&&error.message==='REVISION_CONFLICT'&&a.command.kind==='edit'&&this.active)
        return this.stale(this.active)
      throw error
    }
  }

  /** 冲突保留原选择供比较。返回最新署名和历史，不从用户未确认的新版本自动生成可提交决定。 */
  private stale(m:PlanModel,reason?:string):PlanAnswer {
    const updated=this.refresh(m)
    const published=this.db.prepare('SELECT version FROM plan_versions WHERE scope=? AND draftId=?')
      .get(m.context.scope.id,m.draftId)
    const warning=published?'此草案已确认为 v'+published.version+'。重新比较将基于原任务另拟变更。':
      reason??conflict(updated)??'原草案、工作状态或审批依据已变化，请重新比较。'
    this.active={...updated,reviewId:undefined,warning}
    return {model:this.active,problem:warning}
  }

  /** 目录核验、任职查询、历史与原操作回执均在短事务之前复查，确认阶段再校验并发修订。 */
  private refresh(m:PlanModel) {
    const scope=m.context.scope.id
    // 冲突分支也会回显模型。若原件已不可读，先撤下旧核对资格，不能因“重新比较”而泄露原任职文字。
    if(this.source){
      try {resolveAnswer(this.db,scope,this.source)}
      catch {this.clear();throw Error('SOURCE_CHANGED')}
    }
    const context=planContext(this.db,scope)
    const history=m.taskId?readPlanHistory(this.db,scope,m.taskId):m.history
    if(context.native&&m.taskId)context.returned=nativeDeliveryFeedback(this.db,scope,m.taskId,m.baseVersion)
    return {...m,context,history}
  }

  /** 只读方案只能显式另拟变更。除重新比较、取消外，草稿、任期和任务基线不符一律拒绝。 */
  private edit(a:Action,cmd:EditRequest):PlanAnswer {
    const previous=this.active!
    const {edit}=cmd
    if (previous.draftId!==cmd.draftId||previous.revision!==cmd.revision||previous.baseVersion!==cmd.baseVersion)
      throw Error('REVISION_CONFLICT')
    const m=this.refresh(previous)
    // 已验收成果的责任与证据固定在原版，后续需求应单独建任务。取消旧草稿仍然允许。
    if(m.context.native&&m.taskId&&edit.kind!=='cancel'&&
      nativeDeliveryStatus(this.db,m.context.scope.id,m.taskId,m.baseVersion)==='accepted')
      throw new PlanRuleError('这项交付已经验收。请另拟一项工作，原分工和依据将保留。')
    if (edit.kind==='rebase') {
      this.active=rebase(this.db,m,edit.form)
      // 已确认的首版历史只读。下一次变更不能以原选择号转入另一份新稿或继承签发资格。
      if(this.active.taskId){this.source=undefined;delete this.active.source}
      return {model:this.active}
    }
    if (m.readOnly) throw Error('SCOPE_DENIED')
    if (edit.kind!=='cancel'&&(m.warning||conflict(m))) return this.stale(m)
    if (edit.kind==='cancel'||edit.kind==='confirm'||edit.kind==='record')
      return this.decide(a,m,edit)
    // 保存和核对分别做身份校验。把预览本身与草案修订绑定，任一后续编辑都会丢弃原号。
    if (m.body&&!m.recorded) throw new PlanRuleError('请先记录补充，或返回任务。')
    const next={...m,form:edit.form,review:undefined as PlanReview|undefined,reviewId:undefined as string|undefined}
    // 用户可以手工重写拆单后的步骤，必须和初次拆单一样复查去向，避免把另一项目的要求夹进投递。
    if(next.context.native)for(const text of [next.form.goal,next.form.acceptance,...next.form.steps.map(s=>s.input)])
      checkDestination(this.db,next.context.scope.id,text)
    if (edit.kind==='review') {
      next.review=compare(this.db,next)
      next.reviewId=randomUUID()
    } else validateDraft(next.context,next.form)
    return this.persist(a,next,edit.kind==='review'?'已保存并核对分工。':'草案已保存。')
  }

  /** 在同一写事务内检查范围和正式任务版本，关闭目录核对后到事务开始前的并发修改窗口。 */
  private guard(m:PlanModel,advance:boolean) {
    const {id,revision}=m.context.scope
    // 先检查原答复，再更新项目修订。并发撤权、换任、回执更换不能借用预览时的旧许可。
    if(this.source)guardSource(this.db,m,this.source)
    if (advance) {
      const update=this.db.prepare('UPDATE org_scopes SET revision=revision+1 WHERE id=? AND revision=?')
      if (!update.run(id,revision).changes) throw Error('REVISION_CONFLICT')
    } else if (scopeOf(this.db,id).revision!==revision) throw Error('REVISION_CONFLICT')
    if (!m.taskId) return
    const row=this.db.prepare('SELECT max(version) AS v FROM plan_versions WHERE scope=? AND taskId=?').get(id,m.taskId)
    if (row?.v!==m.baseVersion) throw Error('REVISION_CONFLICT')
  }

  /** 草案落库和受理回执一起提交。只有明确的追加会冻结现有工作，普通编辑不触及正在办理的方案。 */
  private persist(a:Action,m:PlanModel,notice:string,affected?:string[]) {
    const scope=m.context.scope.id
    let stamp=''
    const reply=commit(this.db,a,scope,()=>{
      this.guard(m,!!affected)
      storeDraft(this.db,m,'open')
      if(this.source&&!m.revision)recordSource(this.db,m.draftId,this.source)
      if (m.reviewId) stamp=workStamp(this.db,m)
      if (affected) recordChange(this.db,scope,{...decision(m,a),entry:m.entry,body:m.body,affected})
      return {notice,draftIds:[m.draftId],changed:affected?scope:undefined}
    })
    this.reviewedWork=stamp
    this.active={...(affected?this.refresh(m):m),revision:m.revision+1}
    return {...reply,model:this.active}
  }

  /** 明确取消、记录和发布各有独立决定。旧许可、旧核对号与文字中的同意均不能替代本次确认。 */
  private decide(a:Action,m:PlanModel,edit:Extract<PlanEdit,{kind:'cancel'|'record'|'confirm'}>):PlanAnswer {
    const scope=m.context.scope.id
    if (edit.kind==='record') {
      checkDestination(this.db,scope,edit.body)
      return this.persist(a,supplement(m,edit),'已记录，等待接收',edit.affected)
    }
    if (edit.kind==='confirm') {
      if (!m.review||m.reviewId!==edit.reviewId||digest(compare(this.db,m))!==digest(m.review)) throw Error('REVISION_CONFLICT')
    }
    const reply=commit(this.db,a,scope,()=>{
      if (edit.kind==='cancel') {
        storeDraft(this.db,m,'cancelled')
        if (m.recorded) rejectChange(this.db,scope,{...decision(m,a),reason:edit.reason})
        return {notice:'已取消草案，旧许可不会恢复。',changed:m.recorded?scope:undefined}
      }
      // 一次确认只创建一个当前版本。任一工作、历史或回执写入失败，整项决定都回滚。
      this.guard(m,true)
      if (workStamp(this.db,m)!==this.reviewedWork) throw Error('REVISION_CONFLICT')
      storeDraft(this.db,m,'confirmed')
      const taskId=m.taskId||randomUUID(),version=m.baseVersion+1
      publishPlan(this.db,scope,{...decision(m,a),taskId,review:m.review!})
      const notice='已确认分工 v'+version+(m.context.native?'。请打开执行队列，逐步核对后发送。':'，仅登记本地工作，未启动引擎。')
      return {taskId,version,changed:scope,notice}
    })
    this.clear()
    return reply
  }
}

/** 将窗口决定映射到已核实的原任务与方案，调用方不能用表单替换任务标识。 */
function decision(m:PlanModel,a:Action) {
  return {taskId:m.taskId,draftId:m.draftId,baseVersion:m.baseVersion,requestId:a.requestId}
}

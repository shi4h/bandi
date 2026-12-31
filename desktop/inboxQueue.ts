import type {DatabaseSync} from 'node:sqlite'
import type {InboxKind} from '../shared/inbox'
import type {TaskCard} from '../shared/leadTasks'
import type {ReviewStatus} from '../shared/review'
import {actionEvent} from './authProjection'
import {projectKey,shortName,titleOf,type Area} from './inboxPlan'
import type {InboxSource} from './inboxSource'
import {meterView} from './queueMeter'
import {descendants} from './queueImpact'
import {fingerprint,items,type Item} from './queueRecords'
import {checkSource} from './queueSource'
import {barrier,blockedRetry,frozen,isIsolatedProject,nativeReady,options,stepWithdrawn} from './queueState'
import {isNativeWorkStore,isReviewStore} from './records'
import {nativeQueuePorts} from './nativeQueueBridge'
import {nativeQueueSummary} from './nativeQueueSummary'

type Meter=ReturnType<typeof meterView>
type Status={kind:InboxKind,reason:string,decision:string}
type Task={version?:number,title:string,meter:Meter,card?:TaskCard}
type Work={id:string,postId:string,deliveryPostId:string|null,approvalId:string|null,
  kind:'approval'|'accept'|'external'|null,since:string|null,taskId:string|null,version:number|null}

/** 同会话多条输入的权限依据相同，每次快照只核验一次相同工作。失效时不保留原文、目录或旧执行现场。 */
function authorized(db:DatabaseSync,item:Item) {
  try {
    checkSource(db,item.source,false)
    return true
  } catch (error) {
    if (error instanceof Error&&['SCOPE_DENIED','REVISION_CONFLICT','SOURCE_CHANGED'].includes(error.message)) return false
    throw error
  }
}

/** 只认原执行者及明确依赖的交付任职。无队列来源的组织演练也要独立核对本步骤所需授权。 */
function approvalOwner(db:DatabaseSync,area:Area,work:Work) {
  const {posts,resources}=area.context
  const actor=posts.find(p=>p.id===work.postId)
  const owner=posts.find(p=>p.id===work.deliveryPostId)
  if (!actor||work.deliveryPostId&&!owner) return
  // 同一公共 Bot 在其他范围获批的目录不能补足这里缺失的许可。
  const refs=db.prepare('SELECT resource FROM org_work_resources WHERE scope=? AND step=?').all(area.scopeId,work.id)
  if (refs.some(r=>!actor.resources.includes(String(r.resource))||!resources.some(s=>s.id===r.resource&&s.available))) return
  return {actor,stamp:fingerprint([actor.id,actor.permission,owner?.id,owner?.permission])}
}

/** 申请、验收和外部交接共用原步骤核权。仅凭已完成、排队或历史交接不签发新的用户决定。 */
function stepRequests(db:DatabaseSync,area:Area,denied:Set<string>,inputs:Map<string,Item['source']>):InboxSource[] {
  const {cards,scopeId,scopeName}=area
  const pending=db.prepare(`SELECT w.id,w.postId,w.deliveryPostId,w.approvalId,h.kind,h.since,h.taskId,h.version
    FROM org_work w LEFT JOIN task_waits h ON h.scope=w.scope AND h.step=w.id AND h.endedAt IS NULL
    WHERE w.scope=? AND w.active=1 AND w.state='waiting' AND w.expired=0
    AND (w.approvalId IS NOT NULL OR h.kind IN ('accept','external'))`).all(scopeId) as Work[]
  const indexed=new Map(pending.map(work=>[work.id,work]))
  const result:InboxSource[]=[]
  for (const {taskId,title,version,steps} of cards.values()) for (const step of steps) {
    // 复用工作卡对拒绝记录和当前方案的判断。已发起回合只显示执行状态，不再次索取批准。
    const work=indexed.get(step.id)
    if (!work||denied.has(step.id)) continue
    // 原任务换版后可能保留步骤号。旧等待起点不可继承，原始有效申请可以单独存在且时长未知。
    const current=work.taskId===taskId&&work.version===version
    if (work.approvalId?step.approval!=='待授权':!current) continue
    const auth=approvalOwner(db,area,work)
    if (!auth) continue
    const {actor,stamp}=auth
    // 独立组织样本可没有队列。经拆单确认的任务则必须过滤由消息自动生成的标题。
    const input=inputs.get(work.id)
    const selected=input?[input]:[]
    if (!work.approvalId) {
      // 交接来自独立凭据，外部等待不增加待决定数。与任务同名的自由文本不参与计数和定位。
      const external=work.kind==='external'
      result.push({scopeId,scopeName,version,botId:actor.botId,botName:shortName(actor.name,'执行者'),
        title:shortName(title,area.taskLabel),at:work.since!,kind:external?'running':'accept',group:external?'running':'pending',
        briefWait:external?'external':'user',reason:external?'已记录外部依赖，等待外部确认。':'原步骤已提交验收，请回到原任务核对。',
        decision:projectKey(scopeId,'handoff:'+fingerprint([taskId,version,step.id,work.kind,work.since])),
        revision:fingerprint([taskId,version,step.id,stamp,work.since]),target:{page:'work',taskId,stepId:step.id}})
      continue
    }
    const at=current&&work.kind==='approval'?work.since??'':''
    result.push({scopeId,scopeName,version,botId:actor.botId,botName:shortName(actor.name,'执行者'),
      title:titleOf(title,area.taskLabel,selected)+' · '+titleOf(step.title,'待核对步骤',selected),at,kind:'approval',group:'pending',
      reason:'原步骤等待独立授权，仅可查看本地申请。',decision:projectKey(scopeId,'approval:'+work.approvalId),
      revision:fingerprint([taskId,version,step.id,stamp]),target:{page:'work',taskId,stepId:step.id}})
  }
  return result
}

/** 名额、会话、依赖只解释排队。额度与调度分别合并为本任务的一次决定，避免多名执行者重复计数。 */
function waiting(db:DatabaseSync,item:Item,meter:Meter):Status|undefined {
  if (item.approvalId) return
  const decision='queue:'+item.id
  const reason=blockedRetry(db,item)
  if(reason)return {kind:'unknown',decision,reason}
  const block=barrier(db,item)
  if (block==='approval'||block==='held'||block==='session') return
  // 本机工作须逐步核对完整输入，不能合并多步为一次授权。首次确认可同时设定额度，耗尽后则须另行追加。
  if(isNativeWorkStore(db)&&!item.armed&&block!=='dependency'){
    if(meter.limit>0&&meter.used+meter.held>=meter.limit)return {kind:'budget',
      decision:'budget:'+item.taskId+':'+meter.revision,reason:'本任务调用次数已用完或已预留，请核对后按需追加。'}
    return {kind:'dispatch',decision:'dispatch:'+item.id,reason:'请逐步核对执行者、客户端、输入和所需权限。'}
  }
  // 调度先查名额，满员时会遮住已经耗尽的任务额度。只在此处补出这份用户决定，不能越过前序、授权或暂停。
  const exhausted=block==='capacity'&&item.taskId&&meter.limit>0&&meter.used+meter.held>=meter.limit
  if (block==='budget'||exhausted) return {kind:'budget',decision:'budget:'+item.taskId+':'+meter.revision,
    reason:meter.limit?'可用调用次数不足，追加后仍需调度。':'尚未设置任务调用次数。'}
  // 没有配置并发名额时也不能误报任务已启动。正在被其他工作占用时等待释放，不凭空创建用户决定。
  if (block==='capacity') return {kind:'running',decision,reason:meter.capacity?'等待空闲并发名额。':'等待设置并发名额。'}
  if (block==='directory') return {kind:'running',decision,reason:'等待共用目录释放。'}
  if (block==='dependency') return {kind:'running',decision,reason:'等待前置步骤完成。'}
  // 待核实项已补结时不替别项触发调度。给出同一条目可用的重核入口，不让总览把未领取描述成运行中。
  if(isNativeWorkStore(db)&&item.armed&&(!block||block==='ready'))
    return {kind:'dispatch',decision:'dispatch:'+item.id,reason:nativeReady}
  if (block==='ready') return {kind:'dispatch',decision:'dispatch:'+item.taskId,reason:'已确认分工，等待主动调度。'}
  return {kind:'running',decision,reason:'已排队，尚未启动。'}
}

/** 使用服务当前允许的恢复与重试条件。补充、撤任等外部冻结由原流程解释，不能重复产生下游待办。 */
function state(db:DatabaseSync,item:Item,meter:Meter):Status|undefined {
  if (frozen(item)||stepWithdrawn(item)||item.state==='withdrawn') return
  if (item.state==='queued') return waiting(db,item,meter)
  const decision='attempt:'+item.id+':'+item.attemptId
  if (item.state==='unknown') return {kind:'unknown',decision,reason:isNativeWorkStore(db)&&options(db,item).actions.includes('reconcile')?
    '可回原队列核对本机回执。未核实前保留占用，不重发。':'原尝试待核实，保留占用，不自动重试。'}
  if((item.state==='running'||item.state==='claimed')&&isNativeWorkStore(db)){
    // 只投影宿主仍在等待的当前问题或申请。多次连续审批以条目修订区分，旧提醒不能代替本次授权。
    const stage=nativeQueuePorts.get(db)?.stage(item)
    if(stage==='approval')return {kind:'approval',decision,reason:'本步等待操作授权，请核对本次请求。'}
    if(stage==='question')return {kind:'answer',decision,reason:'本步有问题待回答，请查看原回合。'}
    if(item.state==='running')return {kind:'running',decision,reason:'本机客户端已启动，正在等待回报。'}
  }
  // 在途或请求停止均不构成新的授权、失败或验收决定。
  // 同一展示函数也用于受控提议。以当前连接的调度来源区分，不能把在途提议写成模拟执行。
  if (item.state==='running') return {kind:'running',decision,reason:isIsolatedProject(db)?'受控步骤执行中。':'模拟执行中。'}
  if (item.state==='claimed') return {kind:'running',decision,reason:'已预留，尚未核实启动。'}
  if (item.state==='stopping') return {kind:'running',decision,reason:'已请求停止，等待回执。'}
  if (item.state==='done') return
  // 失败和停止沿用真实尝试，未能自行恢复的下游仍由前序解释。
  if (item.state==='paused'&&!options(db,item).actions.includes('resume')) return
  const status=item.state==='failed'?'执行失败':item.state==='stopped'?'已停止':'已暂停'
  return {kind:'failure',decision,reason:status+'，请回原队列核对。'}
}

/** 待调度时还没有本轮尝试号。用原排队事件的位置标记决定，追加额度不改变这次排队的身份。 */
function dispatchRevision(item:Item,version:number|undefined,seq:number) {
  return fingerprint([item.id,item.source.stamp,version,seq])
}

/** 只投影可读的短标题和本机计量。源快照、后续文字、执行凭据、目录和事件详情都不出服务。 */
function source(db:DatabaseSync,area:Area,task:Task,item:Item,status:Status):InboxSource {
  const {scopeId,scopeName}=area
  const {decision,kind,reason}=status
  const {taskId}=item
  const {version,meter}=task
  const actor=area.context.posts.find(p=>p.id===item.source.postId)!
  const group=kind==='recent'?'recent':kind==='running'?'running':'pending'
  // 普通问题不归任何任务。任务重试和换版共用本机额度，未知预留与已用次数分列。
  const counter=isIsolatedProject(db)||isNativeWorkStore(db)?'本机计量已用 ':'本机模拟已用 '
  const progress=taskId?counter+meter.used+' / '+meter.limit+' 次，预留 '+meter.held+' 次，剩余 '+
    (meter.limit-meter.used-meter.held)+' 次。真实用量和费用未知。':undefined
  const common=kind==='budget'||kind==='dispatch'&&!isNativeWorkStore(db)||kind==='recent'
  const title=common||!taskId?task.title:task.title+' · '+titleOf(item.source.title,'任务步骤',[item.source])
  // 旁支消耗不使其他项的通知失效。预算判断才绑定本次额度修订与占用。
  const budget=kind==='budget'?[meter.revision,meter.used,meter.held]:undefined
  // 仅对已经合并的待调度项取定位依据，不能把同任务另一条回合的启动当作本条的回执。
  const revision=kind==='dispatch'?dispatchRevision(item,version,Number(db.prepare(
    "SELECT max(seq) AS seq FROM queue_events WHERE itemId=? AND label<>'用户追加额度'").get(item.id)?.seq)):
    fingerprint([version,item.id,item.revision,item.source.stamp,kind,reason,budget])
  // 本机首次无依赖的分工在用户确认后即等本人核对。后续追问、追加额度、暂停或重派都不能借用旧入列时间。
  const initial=kind==='dispatch'&&isNativeWorkStore(db)&&item.revision===1&&!item.attemptId&&
    !item.source.follow&&item.source.version===version&&meter.revision===0&&
    !db.prepare('SELECT 1 FROM org_work_edges WHERE scope=? AND child=? LIMIT 1').get(item.scope,item.step)
  const at=kind==='budget'||kind==='dispatch'&&!initial?'':item.at
  return {scopeId,scopeName,botId:actor.botId,botName:shortName(actor.name,'执行者'),title,at,version,displayRevision:item.revision,
    decision:projectKey(scopeId,decision),revision,group,kind,reason,progress,target:{page:'queue',itemId:item.id,...(taskId?{taskId}:{})}}
}

/** 本机操作在模拟回合内提出。以同一份原卡摘要替代笼统的执行中，只有未答复的有效申请才计为待授权。 */
function operationSource(db:DatabaseSync,area:Area,task:Task,item:Item):InboxSource|undefined {
  if (!item.taskId||!item.step||!task.card) return
  const step=task.card.steps.find(row=>row.id===item.step)
  if (!step?.actionLabel) return
  // 服务重开后原回合可能也失联。只显示通用队列会把人带离缺回执的命令，即使核实了回合停止，仍须核实实际效果。
  const unresolved=step.approval==='结果待核实'
  if (item.state!=='running'&&!unresolved) return
  // 只靠工作号会把同一会话的后续回合也标为待批。原操作和真实尝试须相同，重提申请独立计数。
  const pending=step.approval==='待授权'
  const event=actionEvent(db,item,task.card.version,pending)
  if (!event) return
  // 保留任务计量但只定位原步骤，任何决定都须在原项目重新取得当前核对页。
  const kind=pending?'approval':unresolved?'unknown':'running'
  const row=source(db,area,task,item,{kind,decision:event.decision,reason:step.reason})
  return {...row,at:event.at,target:{page:'work',taskId:item.taskId,stepId:item.step}}
}

/** 同一会话后续排队项必然等待前项。只跳过无需决定的等待项，失败、暂停和已开始的尝试仍单独核实。 */
function candidates(entries:Item[]) {
  const waiting=new Set<string>()
  return entries.filter(item=>{
    if (item.state==='queued'&&waiting.has(item.lane)) return false
    // 条目按受理顺序返回。遇到第一个等待项即足以阻断后续排队，无须重复查询每个前序和原输入。
    if (item.state==='queued') waiting.add(item.lane)
    return true
  })
}

/** 仅说明停止后同一任务仍暂停的后续。用户需要在总览区分同会话与依赖，不能把独立工作也算作受阻。 */
function stoppedReason(db:DatabaseSync,item:Item,paused:Item[]) {
  if (!item.taskId||!paused.length) return
  const same=paused.some(row=>row.lane===item.lane&&row.ordinal>item.ordinal)
  const downstream=descendants(db,item)
  const dependency=paused.some(row=>row.step&&downstream.has(row.step))
  // 原总览过滤不可恢复的后续，只剩“已停止”。用可见活动工作补充事实，未核实停止和已恢复的项都不推断。
  if (!same&&!dependency) return
  const held=same&&dependency?'同会话后续和依赖步骤':same?'同会话后续':'依赖步骤'
  return '已停止，'+held+'已暂停。请回原队列核对。'
}

/** 正式交付的提醒绑定本版、阶段和封存号。姓名相同、改派或再次送验都不能用旧通知决定。 */
function deliveryDecision(taskId:string,version:number,kind:InboxKind,edition?:string){
  return 'delivery:'+fingerprint([taskId,version,kind,edition])
}

/** 已结束的本机回合按本版交付归并。待核对、已提交、退回、已验收均指向有权回看的原队列，不传原件内容。 */
function nativeResult(db:DatabaseSync,area:Area,task:Task,last:Item):InboxSource[] {
  const {card}=task
  if(!card||!card.delivery.active)return []
  const {scopeId,taskId,version,delivery}=card
  const owner=area.context.posts.find(post=>post.id===delivery.postId&&post.permission===delivery.permission)
  if(!owner)return []
  // 已结束后仍可登记补充。变更尚未决定时由原草案负责提醒，不能同时诱导验收已经过期的旧要求。
  if(db.prepare(`SELECT 1 FROM plan_events e WHERE e.scope=? AND e.taskId=? AND e.kind='recorded' AND NOT EXISTS
    (SELECT 1 FROM plan_events x WHERE x.scope=e.scope AND x.taskId=e.taskId AND x.draftId=e.draftId
      AND x.kind IN ('included','rejected'))`).get(scopeId,taskId))return []
  const summary=nativeQueueSummary(db,scopeId,taskId,version)
  if(!summary)return []
  const {kind,reason,at,edition,seal}=summary
  const decision=deliveryDecision(taskId,version,kind,edition)
  const row=source(db,area,task,last,{kind,reason,decision})
  // 用交付任职署名，定位仍回到具体执行记录。退回、验收和提交的时点不能借最后一个客户端的结束时间。
  const revision=fingerprint([row.revision,seal,owner.id,owner.permission])
  return [{...row,title:task.title,botId:owner.botId,botName:shortName(owner.name,'交付人'),revision,
    wholeTask:true,at:at??(kind==='collect'?last.at:''),briefWait:kind==='recent'?undefined:'user'}]
}

/** 每组只读取一次额度，按实际工作与尝试区分决定。整项结束后仅展示一条近期结果，不能充当成果验收。 */
function projectTask(db:DatabaseSync,area:Area,entries:Item[],denied:Set<string>) {
  const {taskId,scope}=entries[0]
  const card=taskId?area.cards.get(taskId):undefined
  if (taskId&&!card) return []
  const title=card?titleOf(card.title,area.taskLabel,entries.map(row=>row.source)):'普通问答'
  const task={meter:meterView(db,scope,taskId),version:card?.version,title,card}
  const sources=new Map<string,InboxSource>()
  const checked=new Map<string,boolean>()
  let paused:Item[]|undefined
  let last:Item|undefined,complete=!!taskId
  for (const item of candidates(entries)) {
    // 对同一已确认步骤去重核验，普通问题的独立输入仍逐条复核。
    const key=item.step??item.id
    if (!checked.has(key)) checked.set(key,authorized(db,item))
    if (!checked.get(key)) {
      if (item.step) denied.add(item.step)
      complete=false
      continue
    }
    // 过去整步撤回也被当成撤回一条追发，旁支完成时就误报交付。仅检查当前版活动工作，已改版移除的步骤不参与。
    if (stepWithdrawn(item)) {complete=false;continue}
    if (item.state==='withdrawn') continue
    if (item.state==='done'&&!frozen(item)) {
      if (!last||item.at>=last.at) last=item
      continue
    }
    complete=false
    const status=state(db,item,task.meter)
    if (!status||sources.has(status.decision)) continue
    const output=operationSource(db,area,task,item)??source(db,area,task,item,status)
    if (item.state==='stopped'&&output.kind!=='unknown') {
      // 仅按原队列可见项解释，不生成新决定或修改已有提醒印记，撤权暂停不得冒充前序暂停。
      paused??=entries.filter(row=>row.state==='paused'&&row.queueHold===1&&authorized(db,row))
      output.reason=stoppedReason(db,item,paused)??output.reason
    }
    sources.set(status.decision,output)
  }
  // 所有原生回合结束后再查本版交付。仅准备好材料时提示提交，不得把准备、执行完成或退回当成本人验收。
  if(complete&&last&&isNativeWorkStore(db))return nativeResult(db,area,task,last)
  // 所有项均撤回时没有可核对的成果；仅发生模拟完成也不意味着用户验收通过。
  if (complete&&last) return [source(db,area,task,last,{kind:'recent',decision:'result:'+taskId+':'+task.version,
    reason:isIsolatedProject(db)?'受控步骤已完成，成果仍待核对。':'模拟步骤已完成，成果仍待核对。'})]
  return [...sources.values()]
}

// 同一次取证只有一个当前阶段。仅正式提交等待本人验收，交接、取得复核回执和逐项核对不替代提交。
const stages:Record<ReviewStatus,Pick<InboxSource,'kind'|'group'|'reason'>>={
  unknown:{kind:'unknown',group:'pending',reason:'当前证据不完整，请核实原尝试，不能直接验收。'},
  blocked:{kind:'unknown',group:'pending',reason:'交付步骤暂时无法继续，请回原任务核对。'},
  testing:{kind:'running',group:'running',reason:'等待本版测试，尚无本版执行证据。'},
  ready:{kind:'running',group:'running',reason:'请核对交接清单，等待独立复核。'},
  reviewed:{kind:'running',group:'running',reason:'已取得复核记录，尚未提交验收。'},
  submitted:{kind:'accept',group:'pending',reason:'已提交验收，请核对本版依据。'},
  returned:{kind:'answer',group:'pending',reason:'已退回，请在原任务处理意见。'},
  stale:{kind:'unknown',group:'pending',reason:'原依据已失效，请重新核对来源。'},
  accepted:{kind:'recent',group:'recent',reason:'本人已验收这一版成果。'}
}

/** 逐项查是否曾准备本版成果，不读取差异或回执。已准备却因撤权失去摘要时，也不能改为展示过时的队列项。 */
function preparedTasks(db:DatabaseSync,area:Area,denied:Set<string>){
  const prepared=new Set<string>()
  if (!isReviewStore(db)) return prepared
  const rows=db.prepare('SELECT DISTINCT taskId,planVersion FROM review_versions WHERE scope=?').all(area.scopeId)
  for (const row of rows) {
    // 换分工后，同任务的历史验收不能遮住新版原本的调度、许可或步骤决定。
    const card=area.cards.get(String(row.taskId))
    if (!card||card.version!==row.planVersion) continue
    prepared.add(card.taskId)
    for (const step of card.steps) denied.add(step.id)
  }
  return prepared
}

/** 只投影获准的本版交付状态。用分工版定位原步骤，成果版只作展示，两者在退回和重取同版证据时可能不同。 */
function reviewSource(area:Area,card:TaskCard,entries:Item[]):InboxSource[] {
  const {taskId,version,delivery,review}=card
  if (!review||!delivery.active||!card.steps.some(row=>row.id===review.stepId)) return []
  const owner=area.context.posts.find(post=>post.id===delivery.postId&&post.permission===delivery.permission)
  if (!owner) return []
  // 卡片已在当前范围核验复核者和资料。这里只用交付人署名，不复述退回意见、程序、路径或测试输出。
  const {scopeId,scopeName}=area
  const {id,stage,stepId,at}=review
  if (!Object.hasOwn(stages,stage)) return []
  const title=titleOf(card.title,area.taskLabel,entries.map(row=>row.source))+' · 成果 v'+review.version
  const status=stages[stage]
  // 接收重复通知、查看和逐项核对不能重复计数。同一成果版重取时有新记录号，旧通知也不能复活。
  const decision=projectKey(scopeId,'review:'+id+':'+stage)
  const revision=fingerprint([taskId,version,stepId,id,review.version,stage,owner.id,owner.permission])
  return [{...status,scopeId,scopeName,version,botId:owner.botId,botName:shortName(owner.name,'交付人'),
    title,at,decision,revision,briefWait:status.group==='pending'?'user':undefined,target:{page:'work',taskId,stepId}}]
}

/** 按范围、任务归并，不按名称猜测归属。队列与原工作卡共享同一授权检查，不从事件条数推导待办。 */
export function queueSources(db:DatabaseSync,area:Area) {
  const grouped=new Map<string|null,Item[]>(),denied=new Set<string>()
  const inputs=new Map<string,Item['source']>()
  for (const item of items(db,area.scopeId)) {
    if (item.step&&item.approvalId) inputs.set(item.step,item.source)
    const group=grouped.get(item.taskId)??[]
    group.push(item)
    grouped.set(item.taskId,group)
  }
  // 仅专用复核库有已准备的成果。未准备时沿用首步独立审批，其他项目和普通问题也保留原来的分组。
  const prepared=preparedTasks(db,area,denied)
  const reviews=[...prepared].flatMap(id=>reviewSource(area,area.cards.get(id)!,grouped.get(id)??[]))
  const rows=[...grouped].flatMap(([taskId,group])=>taskId&&prepared.has(taskId)?[]:projectTask(db,area,group,denied))
  return [...stepRequests(db,area,denied,inputs),...reviews,...rows]
}

/** 旧调度没有预先绑定尝试号，直接查当前尝试会错认重试。只取该次排队紧接的原预留，是否启动仍由尝试表判定。 */
function dispatchedAttempt(db:DatabaseSync,item:Item,prior:InboxSource) {
  const native=isNativeWorkStore(db)
  if (!item.taskId||prior.decision!==projectKey(item.scope,'dispatch:'+(native?item.id:item.taskId))) return
  // 仅额度登记不改变排队状态。中间发生过暂停或撤回时，不跳过它去找后续恢复或重试。
  const events=db.prepare(`SELECT seq,lead(attemptId) OVER (ORDER BY seq) AS attempt,
    lead(label) OVER (ORDER BY seq) AS action FROM queue_events WHERE itemId=? AND label<>'用户追加额度'
      AND (?=0 OR label<>'已确认执行')`).all(item.id,Number(native))
  const event=events.find(row=>dispatchRevision(item,prior.version,Number(row.seq))===prior.revision)
  if (event?.action!=='已预留'||!event.attempt) return
  // 正式工作只查原队列和实际预留，不借用演练端的签收记录。跳过本次确认事件，但绝不跨越暂停和重试。
  if(native)return db.prepare(`SELECT a.state,a.startedAt,a.endedAt FROM queue_attempts a
    JOIN queue_calls c ON c.attemptId=a.id AND c.scope=? AND c.taskId=? AND c.sessionId=?
    WHERE a.itemId=? AND a.id=?`).get(item.scope,item.taskId,item.lane,item.id,event.attempt)
  // 实际工作可能沿用旧编号。先核实当前版，再按该步骤的确认来源核对执行端绑定的原尝试。
  return db.prepare(`SELECT a.state,a.startedAt,a.endedAt FROM queue_attempts a JOIN plan_sample_attempts p
    ON p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId
    WHERE a.itemId=? AND a.id=? AND p.scope=? AND p.taskId=? AND p.version=? AND p.step=?`)
    .get(item.id,event.attempt,item.scope,item.taskId,item.source.version,item.step)
}

/** 已超额项只按后续额度修订回查。旧尝试只有独立终态可说明已结束，重试、撤权或换版不能冒充完成。 */
export function queueOutcome(db:DatabaseSync,area:Area,prior:InboxSource):string|undefined {
  const {target,scopeId}=prior
  if (target.page!=='queue') return
  const item=items(db,scopeId).find(row=>row.id===target.itemId)
  if (!item||item.taskId!==(target.taskId??null)||!authorized(db,item)||frozen(item)) return
  if (item.taskId&&area.cards.get(item.taskId)?.version!==prior.version) return
  // 旧交付提醒只允许在原任务、当前版、同一交付和全部步骤仍获准时回查，不能横跨退回后的另一次提交。
  if(isNativeWorkStore(db)&&item.taskId&&prior.version&&['submit','accept','collect'].includes(prior.kind)){
    const card=area.cards.get(item.taskId)
    if(!card?.delivery.active||!area.context.posts.some(post=>post.id===card.delivery.postId))return
    if(items(db,scopeId).some(row=>row.taskId===item.taskId&&!authorized(db,row)))return
    const now=nativeQueueSummary(db,scopeId,item.taskId,prior.version)
    if(!now?.edition)return
    const key=deliveryDecision(item.taskId,prior.version,prior.kind,prior.kind==='collect'?undefined:now.edition)
    if(prior.decision!==projectKey(scopeId,key))return
    // 已处理的旧提醒只说明实际结果，不再签发可操作的目标。
    if(now.kind==='recent')return '本人已验收原版成果。'
    if(now.kind==='returned')return '本人已退回原版成果。'
    if(now.kind==='accept'&&prior.kind!=='accept')return '原版成果已提交验收。'
    if(now.kind==='submit'&&prior.kind==='collect')return '原版回报已整理，尚未提交验收。'
    return
  }
  // 每次追加只有一条持久化预算记录。仅因原预留证实未启动而恢复额度时，不得谎报追加。
  if (prior.kind==='budget'&&item.taskId) {
    const rows=db.prepare('SELECT revision FROM queue_budgets WHERE scope=? AND taskId=?').all(scopeId,item.taskId)
    if (rows.some(r=>prior.decision===projectKey(scopeId,'budget:'+item.taskId+':'+(Number(r.revision)-1)))) return '该任务已追加调用次数。'
  }
  // 只有已核实的原调度可以从排队记录查尝试。其他决定仍须与原尝试逐项匹配，不用同任务旁支补证。
  const dispatch=prior.kind==='dispatch'
  if (!dispatch&&(!item.attemptId||prior.decision!==projectKey(scopeId,'attempt:'+item.id+':'+item.attemptId))) return
  const attempt=dispatch?dispatchedAttempt(db,item,prior):
    db.prepare('SELECT state,startedAt,endedAt FROM queue_attempts WHERE itemId=? AND id=?').get(item.id,item.attemptId)
  // 预留不算启动；未核实终态时只能证明原调度启动过，其他未知提醒不能提前给出处理结论。
  if (!attempt?.startedAt) return !dispatch&&attempt?.endedAt&&attempt.state==='notStarted'?'原尝试已核实未启动。':undefined
  const label=isNativeWorkStore(db)?'本机':isIsolatedProject(db)?'受控':'模拟'
  if (!attempt.endedAt) return dispatch?'原调度对应的'+label+'回合已启动，尚未核实结束。':undefined
  if (attempt.state==='done') return '原尝试已完成，仍需核对成果。'
  if (attempt.state==='stopped') return '原尝试已停止。'
  if (attempt.state==='failed') return '原尝试已核实失败。'
}

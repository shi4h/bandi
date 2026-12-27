import type {DatabaseSync} from 'node:sqlite'
import type {InboxKind} from '../shared/inbox'
import {projectKey,shortName,titleOf,type Area} from './inboxPlan'
import type {InboxSource} from './inboxSource'
import {meterView} from './queueMeter'
import {fingerprint,items,type Item} from './queueRecords'
import {checkSource} from './queueSource'
import {barrier,frozen,options,stepWithdrawn} from './queueState'

type Meter=ReturnType<typeof meterView>
type Status={kind:InboxKind,reason:string,decision:string}
type Task={version?:number,title:string,meter:Meter}
type Work={id:string,postId:string,deliveryPostId:string|null,approvalId:string}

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

/** 审批只读回到原卡。撤权可能只改变工作状态，不能仅凭旧编号仍在或队列提示等待授权就计入。 */
function approvals(db:DatabaseSync,area:Area,denied:Set<string>,inputs:Map<string,Item['source']>):InboxSource[] {
  const {cards,scopeId,scopeName}=area
  const pending=db.prepare(`SELECT id,postId,deliveryPostId,approvalId FROM org_work
    WHERE scope=? AND active=1 AND state='waiting' AND expired=0 AND approvalId IS NOT NULL`).all(scopeId) as Work[]
  const indexed=new Map(pending.map(work=>[work.id,work]))
  const result:InboxSource[]=[]
  for (const {taskId,title,version,steps} of cards.values()) for (const step of steps) {
    // 复用工作卡对拒绝记录和当前方案的判断。已发起回合只显示执行状态，不再次索取批准。
    const work=indexed.get(step.id)
    if (!work||step.approval!=='待授权'||denied.has(step.id)) continue
    const auth=approvalOwner(db,area,work)
    if (!auth) continue
    const {actor,stamp}=auth
    // 独立组织样本可没有队列。经拆单确认的任务则必须过滤由消息自动生成的标题。
    const input=inputs.get(work.id)
    const selected=input?[input]:[]
    result.push({scopeId,scopeName,version,botId:actor.botId,botName:shortName(actor.name,'执行者'),
      title:titleOf(title,area.taskLabel,selected)+' · '+titleOf(step.title,'待核对步骤',selected),at:'',kind:'approval',group:'pending',
      reason:'原步骤等待独立授权，仅可查看本地申请。',decision:projectKey(scopeId,'approval:'+work.approvalId),
      revision:fingerprint([taskId,version,step.id,stamp]),target:{page:'work',taskId,stepId:step.id}})
  }
  return result
}

/** 名额、会话、依赖只解释排队。额度与调度分别合并为本任务的一次决定，避免多名执行者重复计数。 */
function waiting(db:DatabaseSync,item:Item,meter:Meter):Status|undefined {
  if (item.approvalId) return
  const block=barrier(db,item)
  const decision='queue:'+item.id
  if (block==='approval'||block==='held'||block==='session') return
  // 调度先查名额，满员时会遮住已经耗尽的任务额度。只在此处补出这份用户决定，不能越过前序、授权或暂停。
  const exhausted=block==='capacity'&&item.taskId&&meter.limit>0&&meter.used+meter.held>=meter.limit
  if (block==='budget'||exhausted) return {kind:'budget',decision:'budget:'+item.taskId+':'+meter.revision,
    reason:meter.limit?'可用调用次数不足，追加后仍需调度。':'尚未设置任务调用次数。'}
  // 没有配置并发名额时也不能误报任务已启动。正在被其他工作占用时等待释放，不凭空创建用户决定。
  if (block==='capacity') return {kind:'running',decision,reason:meter.capacity?'等待空闲并发名额。':'等待设置并发名额。'}
  if (block==='directory') return {kind:'running',decision,reason:'等待共用目录释放。'}
  if (block==='dependency') return {kind:'running',decision,reason:'等待前置步骤完成。'}
  if (block==='ready') return {kind:'dispatch',decision:'dispatch:'+item.taskId,reason:'已确认分工，等待主动调度。'}
  return {kind:'running',decision,reason:'已排队，尚未启动。'}
}

/** 使用服务当前允许的恢复与重试条件。补充、撤任等外部冻结由原流程解释，不能重复产生下游待办。 */
function state(db:DatabaseSync,item:Item,meter:Meter):Status|undefined {
  if (frozen(item)||stepWithdrawn(item)||item.state==='withdrawn') return
  if (item.state==='queued') return waiting(db,item,meter)
  const decision='attempt:'+item.id+':'+item.attemptId
  if (item.state==='unknown') return {kind:'unknown',decision,reason:'原尝试待核实，保留占用，不自动重试。'}
  // 在途或请求停止均不构成新的授权、失败或验收决定。
  if (item.state==='running') return {kind:'running',decision,reason:'模拟执行中。'}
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
  const progress=taskId?'本机模拟已用 '+meter.used+' / '+meter.limit+' 次，预留 '+meter.held+' 次，剩余 '+
    (meter.limit-meter.used-meter.held)+' 次。真实用量和费用未知。':undefined
  const common=kind==='budget'||kind==='dispatch'||kind==='recent'
  const title=common||!taskId?task.title:task.title+' · '+titleOf(item.source.title,'任务步骤',[item.source])
  // 旁支消耗不使其他项的通知失效。预算判断才绑定本次额度修订与占用。
  const budget=kind==='budget'?[meter.revision,meter.used,meter.held]:undefined
  // 仅对已经合并的待调度项取定位依据，不能把同任务另一条回合的启动当作本条的回执。
  const revision=kind==='dispatch'?dispatchRevision(item,version,Number(db.prepare(
    "SELECT max(seq) AS seq FROM queue_events WHERE itemId=? AND label<>'用户追加额度'").get(item.id)?.seq)):
    fingerprint([version,item.id,item.revision,item.source.stamp,kind,reason,budget])
  // 排队时点并不等于额度不足或等待调度的起点。无法证明的时间不参与排序。
  const at=kind==='budget'||kind==='dispatch'?'':item.at
  return {scopeId,scopeName,botId:actor.botId,botName:shortName(actor.name,'执行者'),title,at,version,displayRevision:item.revision,
    decision:projectKey(scopeId,decision),revision,group,kind,reason,progress,target:{page:'queue',itemId:item.id,...(taskId?{taskId}:{})}}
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

/** 每组只读取一次额度，按实际工作与尝试区分决定。整项结束后仅展示一条近期结果，不能充当成果验收。 */
function projectTask(db:DatabaseSync,area:Area,entries:Item[],denied:Set<string>) {
  const {taskId,scope}=entries[0]
  const card=taskId?area.cards.get(taskId):undefined
  if (taskId&&!card) return []
  const title=card?titleOf(card.title,area.taskLabel,entries.map(row=>row.source)):'普通问答'
  const task={meter:meterView(db,scope,taskId),version:card?.version,title}
  const sources=new Map<string,InboxSource>()
  const checked=new Map<string,boolean>()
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
    if (status&&!sources.has(status.decision)) sources.set(status.decision,source(db,area,task,item,status))
  }
  // 所有项均撤回时没有可核对的成果；仅发生模拟完成也不意味着用户验收通过。
  if (complete&&last) return [source(db,area,task,last,{kind:'recent',decision:'result:'+taskId+':'+task.version,
    reason:'模拟步骤已完成，成果仍待核对。'})]
  return [...sources.values()]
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
  const rows=[...grouped.values()].flatMap(group=>projectTask(db,area,group,denied))
  return [...approvals(db,area,denied,inputs),...rows]
}

/** 旧调度没有预先绑定尝试号，直接查当前尝试会错认重试。只取该次排队紧接的原预留，是否启动仍由尝试表判定。 */
function dispatchedAttempt(db:DatabaseSync,item:Item,prior:InboxSource) {
  if (!item.taskId||prior.decision!==projectKey(item.scope,'dispatch:'+item.taskId)) return
  // 仅额度登记不改变排队状态。中间发生过暂停或撤回时，不跳过它去找后续恢复或重试。
  const events=db.prepare(`SELECT seq,lead(attemptId) OVER (ORDER BY seq) AS attempt,
    lead(label) OVER (ORDER BY seq) AS action FROM queue_events WHERE itemId=? AND label<>'用户追加额度'`).all(item.id)
  const event=events.find(row=>dispatchRevision(item,prior.version,Number(row.seq))===prior.revision)
  if (event?.action!=='已预留'||!event.attempt) return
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
  if (!attempt.endedAt) return dispatch?'原调度对应的模拟回合已启动，尚未核实结束。':undefined
  if (attempt.state==='done') return '原尝试已完成，仍需核对成果。'
  if (attempt.state==='stopped') return '原尝试已停止。'
  if (attempt.state==='failed') return '原尝试已核实失败。'
}

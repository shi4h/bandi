import type {DatabaseSync} from 'node:sqlite'
import type {QueueEvent,QueueGroup,QueueRow,QueueView} from '../shared/queue'
import {canReceive} from './queueFacts'
import {meterView} from './queueMeter'
import {checkSource} from './queueSource'
import {fingerprint,items,type Item} from './queueRecords'
import {describe,isIsolatedProject,options,stepWithdrawn} from './queueState'
import {impacts,type Preview} from './queueImpact'
import {readingPorts} from './queueReadingBridge'

/** 项目负责人随任期更新，交付人取最后确认版。普通提问在主会话独立成组，不形成任务卡。 */
function heading(db:DatabaseSync,item:Item) {
  const row=db.prepare(`SELECT s.name,s.kind,s.leadId,b.name AS lead FROM org_scopes s
    LEFT JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId AND p.active=1
    LEFT JOIN org_bots b ON b.id=p.botId WHERE s.id=?`).get(item.scope)
  if (!row) throw Error('SCOPE_DENIED')
  // 个人空间没有项目负责人。普通问答独立显示，不借用最近一份任务的交付人。
  const scope=String(row.name),lead=row.kind==='project'?String(row.lead??'待指定'):''
  if (!item.taskId) return {scope,lead,goal:'普通问答',delivery:'',version:0,sameOwner:false}
  // 任务签名和原会话输入分开。仅因项目换任不得切换当前执行配置。
  const task=db.prepare(`SELECT title,deliveryName,deliveryId,version FROM lead_tasks
    WHERE scope=? AND taskId=? ORDER BY version DESC LIMIT 1`).get(item.scope,item.taskId)
  if (!task) throw Error('SCOPE_DENIED')
  // 同名执行者可能来自不同任职，只有确为同一项目任职时合并署名。
  return {scope,lead,goal:String(task.title),delivery:String(task.deliveryName),version:Number(task.version),
    sameOwner:row.kind==='project'&&row.leadId===task.deliveryId}
}

/** 本人编辑的后续文字与普通问题用于区分同名回合。撤回、失权或已被替换的输入不再回显。 */
function preview(db:DatabaseSync,item:Item) {
  if (item.step&&item.body===item.source.input||item.state==='withdrawn'||item.workState==='withdrawn') return
  try {
    checkSource(db,item.source,false)
    const chars=Array.from(item.body)
    return chars.length>120?chars.slice(0,119).join('')+'…':item.body
  } catch {return}
}

/** 按当前条目、方案版本和影响预览组装队列行。保留实际等待原因和动作核对号，不向窗口下发尝试凭证。 */
function rowOf(db:DatabaseSync,item:Item,version:number,summary:Preview):QueueRow {
  const controls=options(db,item)
  // 追加后原生接收必须有单独的真实证据。普通演练才允许从队列手动补充模拟结果。
  if (!isIsolatedProject(db)&&canReceive(db,item)) controls.signals.push('received')
  const {position,title,withdrawImpact}=summary
  const actionable=controls.actions.some(action=>action==='stop'||action==='pause'||action==='withdraw')
  const impact=actionable?summary.impact:[]
  // 另一窗追加后，旧打断预览未含新增项，必须重新展示。无关项目的变化不让此决定失效。
  const token=fingerprint([item.id,item.revision,item.workState,item.queueHold,item.workReason,item.approvalId,
    item.expired,version,controls,actionable?summary.stamp:''])
  // 有过预留但未确认启动的行不计入尝试次数。另用等待原因解释尚未释放的占用。
  const attempts=Number(db.prepare('SELECT count(*) AS n FROM queue_attempts WHERE itemId=? AND startedAt IS NOT NULL')
    .get(item.id)?.n)
  const detail=describe(db,item)
  // 资源就绪只说明排队条件满足。原提示会让缺少只读入口的步骤看似能开工，仅在真实桥上更正说明。
  const port=readingPorts.get(db),reading=port?.visible(item)
  if (port&&!reading&&detail.status==='等待调度') {
    // 入口不透露核权失败细节，不能猜测具体哪项未通过。名额、前序、授权和专用复核等已有原因保持不变。
    detail.reason=(item.taskId?'此步骤':'此问题')+'不能从只读队列启动，请核对引擎、目录和分工。'
  }
  return {itemId:item.id,revision:item.revision,token,lane:item.lane,title,executor:item.source.executor,engine:item.source.engine,
    ...detail,since:item.at,position,attempts,impact,withdrawImpact,...controls,inputPreview:preview(db,item),...(reading&&{reading})}
}

/** 先按可见行说明真正进行中的工作，再用同版活动项区分追发与整步撤回。普通问题不形成任务成果。 */
function statusOf(rows:QueueRow[],entries:Item[]) {
  if (rows.some(row=>['执行中','正在启动','停止中'].includes(row.status))) return '执行中'
  if (rows.some(row=>row.status==='等待调度')) return '待调度'
  if (rows.some(row=>row.status==='待核实')) return '待核实'
  if (rows.some(row=>['等待前序','等待目录','等待名额','等待依赖'].includes(row.status))) return '排队中'
  // 全部撤回没有成果可验，须在混合终态之前单独判定。
  if (rows.some(row=>row.status==='已撤回')&&rows.every(row=>row.status==='已撤回')) return '已撤回'
  if (!rows.every(row=>['已完成','已撤回'].includes(row.status))) return '等待处理'
  if (!entries[0].taskId) return '已结束'
  // 仅看行名会把整步撤回和撤回追发混在一起，旁支完成后误报成果。只核对现行步骤，改版移除的旧步不再阻挡。
  return entries.some(stepWithdrawn)?'部分撤回':'待核对成果'
}

/** 任务次数由全部参与者共享。按最新方案组合展示，保留每一步实际配置和工作号。 */
export function groupView(db:DatabaseSync,entries:Item[]):QueueGroup {
  const first=entries[0]
  const {scope:scopeId,taskId}=first
  const head=heading(db,first)
  const summaries=impacts(db,entries)
  const rows=entries.map(item=>rowOf(db,item,head.version,summaries.get(item.id)!))
  // 整项暂停按用户刚核对的完整清单生效，漏看新增后续项时拒绝原决定。
  const token=fingerprint([taskId,head.version,rows.map(row=>row.token)])
  const {limit,used,held,revision}=meterView(db,scopeId,taskId)
  // 正在停止或未核实的项不会被整项暂停重复打断，其他等待项仍可统一暂停。
  const canPause=!!taskId&&rows.some(row=>row.actions.includes('pause')||row.actions.includes('stop'))
  return {scopeId,taskId,...head,rows,token,canPause,status:statusOf(rows,entries),budget:{limit,used,held,revision}}
}

/** 任务版本只能在原范围操作。主会话遇到多个相同任务标识也不猜测归属。 */
export function taskGroup(db:DatabaseSync,scope:string|undefined,id:string,version:number) {
  const list=items(db,scope).filter(item=>item.taskId===id)
  if (!list.length||new Set(list.map(item=>item.scope)).size!==1) throw Error('SCOPE_DENIED')
  const group=groupView(db,list)
  if (group.version!==version) throw Error('REVISION_CONFLICT')
  return {list,group}
}

/** 按服务写入次序倒排本范围最近事件。跨范围主会话也只展示任务名、动作和状态原因。 */
function events(db:DatabaseSync,scope?:string) {
  return db.prepare(`SELECT e.seq,e.at,e.label,e.detail,
    s.name||' · '||json_extract(i.source,'$.title') AS title
    FROM queue_events e JOIN queue_items i ON e.itemId=i.id JOIN org_scopes s ON s.id=i.scope
    WHERE (? IS NULL OR i.scope=?) ORDER BY e.seq DESC LIMIT 80`).all(scope??null,scope??null) as QueueEvent[]
}

/** 一个快照内按归属分组，时间、额度与工作状态必须来自同一批本地事实。 */
function snapshot(db:DatabaseSync,scope?:string):QueueView {
  const visible=new Map<string,Item[]>()
  for (const item of items(db,scope)) {
    const key=JSON.stringify([item.scope,item.taskId])
    if (!visible.has(key)) visible.set(key,[])
    visible.get(key)!.push(item)
  }
  // 每组只读取自己的额度。跨范围共用的只有全局名额计数，不能把其他任务的用量带入项目。
  const groups=[...visible.values()].map(rows=>groupView(db,rows))
  const home=scope??String(db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id)
  const {capacity,occupied}=meterView(db,home,null)
  // 同一套预载可连接不同的专用服务。仅以当前库连接实际进行派发核权的判定描述模拟能力，不从页面猜测。
  return {capacity,occupied,groups,events:events(db,scope),simulated:!isIsolatedProject(db),
    ...(readingPorts.has(db)?{reading:true as const}:{})}
}

/** 并发领取时容易先读到等待、后读到已占用。短只读快照避免拼出矛盾状态，不在事务中核验磁盘。 */
export function queueView(db:DatabaseSync,scope?:string):QueueView {
  if (db.isTransaction) return snapshot(db,scope)
  db.exec('BEGIN')
  try {return snapshot(db,scope)}
  finally {db.exec('ROLLBACK')}
}

/** 复用同一投影校验行动范围。迟到按钮即使保留原编号也无法跳过依赖或对新尝试发送停止。 */
export function checkedRow(db:DatabaseSync,item:Item,token:string) {
  const entries=items(db,item.scope).filter(row=>row.taskId===item.taskId)
  const row=rowOf(db,item,heading(db,item).version,impacts(db,entries).get(item.id)!)
  if (row.token!==token) throw Error('REVISION_CONFLICT')
  return row
}

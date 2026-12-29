import type {DatabaseSync} from 'node:sqlite'
import type {QueueEvent,QueueGroup,QueueRow,QueueView} from '../shared/queue'
import {canReceive} from './queueFacts'
import {managerOccupied,meterReader,meterView} from './queueMeter'
import {checkSource,queueSourceReader} from './queueSource'
import {fingerprint,items,type Item} from './queueRecords'
import {describe,frozen,isIsolatedProject,occupied,options,parentReader,stepWithdrawn,type QueueReading} from './queueState'
import {isNativeWorkStore} from './records'
import {nativeQueueSummary} from './nativeQueueSummary'
import {impacts,type Preview} from './queueImpact'
import {readingPorts} from './queueReadingBridge'

/** 只在一次列表中复用查询。项目负责人随任期更新，交付人取最后确认版，普通提问不形成任务卡。 */
function headingReader(db:DatabaseSync) {
  const project=db.prepare(`SELECT s.name,s.kind,s.leadId,b.name AS lead FROM org_scopes s
    LEFT JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId AND p.active=1
    LEFT JOIN org_bots b ON b.id=p.botId WHERE s.id=?`)
  const latest=db.prepare(`SELECT title,deliveryName,deliveryId,version FROM lead_tasks
    WHERE scope=? AND taskId=? ORDER BY version DESC LIMIT 1`)
  return (item:Item)=>{
    const row=project.get(item.scope)
    if(!row)throw Error('SCOPE_DENIED')
    // 个人空间没有项目负责人。普通问答独立显示，不借用最近一份任务的交付人。
    const scope=String(row.name),lead=row.kind==='project'?String(row.lead??'待指定'):''
    if(!item.taskId)return {scope,lead,goal:'普通问答',delivery:'',version:0,sameOwner:false}
    const task=latest.get(item.scope,item.taskId)
    if(!task)throw Error('SCOPE_DENIED')
    // 同名执行者可能来自不同任职，只有确为同一项目任职时合并署名。
    return {scope,lead,goal:String(task.title),delivery:String(task.deliveryName),version:Number(task.version),
      sameOwner:row.kind==='project'&&row.leadId===task.deliveryId}
  }
}

/** 本人编辑的后续文字与普通问题用于区分同名回合。撤回、失权或已被替换的输入不再回显。 */
function preview(db:DatabaseSync,item:Item,readable:boolean) {
  if (item.step&&!item.source.follow&&item.body===item.source.input||item.state==='withdrawn'||item.workState==='withdrawn') return
  try {
    if(!readable)return
    if(!isNativeWorkStore(db))checkSource(db,item.source,false)
    const chars=Array.from(item.body)
    return chars.length>120?chars.slice(0,119).join('')+'…':item.body
  } catch {return}
}

/** 按当前条目、方案版本和影响预览组装队列行。保留实际等待原因和动作核对号，不向窗口下发尝试凭证。 */
function rowOf(db:DatabaseSync,item:Item,version:number,summary:Preview,context?:{readable:boolean,reading:QueueReading}):QueueRow {
  const readable=context?.readable??nativeReadable(db,item)
  const controls=options(db,item)
  // 追加后原生接收必须有单独的真实证据。普通演练才允许从队列手动补充模拟结果。
  const native=isNativeWorkStore(db)
  if (!native&&!isIsolatedProject(db)&&canReceive(db,item)) controls.signals.push('received')
  // 规则撤销未必改变组织工作状态，仍须撤下追发、恢复和重试。只允许停止在途调用或撤回尚未投递的项。
  if(native&&!readable){
    controls.canFollow=false
    controls.actions=controls.actions.filter(action=>action==='stop'||action==='withdraw')
  }
  const {position,title,withdrawImpact}=summary
  const actionable=controls.actions.some(action=>action==='stop'||action==='pause'||action==='withdraw')
  const impact=actionable?summary.impact:[]
  // 另一窗追加后，旧打断预览未含新增项，必须重新展示。无关项目的变化不让此决定失效。
  const token=fingerprint([item.id,item.revision,item.workState,item.queueHold,item.workReason,item.approvalId,
    item.expired,version,controls,actionable?summary.stamp:''])
  // 有过预留但未确认启动的行不计入尝试次数。另用等待原因解释尚未释放的占用。
  const attempts=item.attemptId?Number(db.prepare('SELECT count(*) AS n FROM queue_attempts WHERE itemId=? AND startedAt IS NOT NULL')
    .get(item.id)?.n):0
  const detail=queueStatus(db,item,readable,context?.reading)
  // 只有仍有效的前序成果才能组成下一步输入。已领取的原生回合另开结果/审批页，绝不提供模拟补证。
  const mode=native&&readable?nativeMode(item,detail.status):undefined
  // 资源就绪只说明排队条件满足。原提示会让缺少只读入口的步骤看似能开工，仅在真实桥上更正说明。
  const port=readingPorts.get(db),reading=port?.visible(item)
  if (port&&!reading&&detail.status==='等待调度') {
    // 入口不透露核权失败细节，不能猜测具体哪项未通过。名额、前序、授权和专用复核等已有原因保持不变。
    detail.reason=(item.taskId?'此步骤':'此问题')+'不能从只读队列启动，请核对引擎、目录和分工。'
  }
  return {itemId:item.id,revision:item.revision,token,lane:item.lane,title,executor:item.source.executor,engine:item.source.engine,
    ...detail,since:item.at,position,attempts,impact,withdrawImpact,...controls,inputPreview:preview(db,item,readable),...(reading&&{reading}),
    ...(mode&&{native:mode})}
}

/** 列表只验证当前工作号和本机授权，不扫描磁盘。已失权时不开放回报或发送预览，事务外投递仍需重验原件。 */
function nativeReadable(db:DatabaseSync,item:Item,reader?:ReturnType<typeof queueSourceReader>){
  if(!isNativeWorkStore(db))return true
  if(item.source.scope!==item.scope||item.source.taskId!==item.taskId||item.source.step!==item.step)return false
  try{
    if(reader)reader(item.source)
    else checkSource(db,item.source,false)
    return true
  }
  catch{return false}
}

/** 任职或规则失效可能发生在入队之后。主会话和工作卡也要撤下等待本人执行的提示，不能再显示旧核对入口。 */
function queueStatus(db:DatabaseSync,item:Item,readable:boolean,reading?:QueueReading){
  if(!readable&&item.state==='queued'&&!stepWithdrawn(item))
    return {status:'已暂停',reason:'原任职、资料或规则已失效，请回原任务重新核对分工。'}
  // 撤权与客户端停止回执可能相隔数秒。不能在这段时间沿用旧的“执行中”或把占用误报为已释放。
  if(!readable&&occupied(item))
    return {status:'待核实',reason:'原任职、资料或规则已变化，保留本次占用，等待核对原回合。'}
  if(!readable&&item.state==='done')
    return {status:'待核实',reason:'原回合已结束，任职、资料或规则已变化，请核对原分工。'}
  return describe(db,item,reading)
}

/** 调用方按原项目、任务、工作号传入受理顺序的活动队列。同一会话以最早未结项为准，撤回追问不会抹去原回报。 */
function stepEntry(entries:Item[]){
  const first=entries[0]
  if(!first?.taskId||!first.step)return
  // 与 syncStep 同源。即使调用方误把同名步骤合在一起，也不允许向别项借状态、授权或等待原因。
  if(entries.some(row=>row.scope!==first.scope||row.taskId!==first.taskId||row.step!==first.step||row.lane!==first.lane))
    throw Error('REVISION_CONFLICT')
  const current=entries.find(row=>row.state!=='done'&&row.state!=='withdrawn')
  return current??entries.slice().reverse().find(entry=>entry.state==='done')??first
}

/** 两个入口共用一组当前回合。追问还在等前序时，不得掩盖原回合的暂停、失败、额度或停止决定。 */
function currentSteps(entries:Item[],version:number) {
  const first=entries[0],grouped=new Map<string,Item[]>()
  if(!first?.taskId)throw Error('REVISION_CONFLICT')
  for(const item of entries){
    // 保留原会话次序，禁止从另一个项目或未确认版本借用工作状态。
    if(!item.step||item.scope!==first.scope||item.taskId!==first.taskId||item.source.version>version)
      throw Error('REVISION_CONFLICT')
    if(!grouped.has(item.step))grouped.set(item.step,[])
    grouped.get(item.step)!.push(item)
  }
  return Array.from(grouped,([id,items])=>({id,item:stepEntry(items)!}))
}

type Progress=Pick<QueueRow,'native'|'status'>

/** 正式工作有多项同时进行时，待本人决定的原回合优先于另一分支的新待派发项和普通执行进度。 */
function urgentRow<T extends Progress>(rows:T[]){
  const active=rows.filter(row=>row.native==='activity')
  return active.find(row=>row.status==='等待授权')??active.find(row=>row.status==='等待用户')??
    active.find(row=>row.status==='待核实')
}

/** 正式任务标题和定位共用顺序。预留与停止回执尚未核实时不能先报执行中，等资源也要说明实际缺口。 */
function nativeProgress<T extends Progress>(rows:T[]){
  const priority=['待核实','已失败','已停止','等待额度','执行中','停止中','正在启动','等待授权','等待用户',
    '等待目录','等待名额','已暂停','等待前序','等待依赖','等待调度']
  const due=urgentRow(rows)??rows.find(row=>row.native==='preview')
  if(due)return due
  for(const status of priority){
    const row=rows.find(value=>value.status===status)
    if(row)return row
  }
}

/** 从本任务的已核权行定位用户最需要处理的一项。先处理正在等本人的决定，随后才是新派发、进行中和原回报。 */
function focusRow(rows:QueueRow[]){
  // 没有可查看的回合时只聚焦可恢复或需要追加次数的原条目，不借旧回报打开撤权步骤。
  const live=rows.filter(row=>row.native||row.actions.includes('resume')||row.status==='等待额度')
  return (nativeProgress(live)??live[0])?.itemId
}

/** 仅给原任务发放查看入口。实际正文与执行确认必须在用户选中后重新核验，不能从列表直接派发。 */
function nativeMode(item:Item,status:string):QueueRow['native'] {
  if(!item.taskId||!item.step||stepWithdrawn(item)||frozen(item))return
  if(item.state==='queued'){
    // 追发要等当前回合结束再核对后续输入。额度被占时先单独解决次数，不能签发不能执行的票。
    if(!item.armed)return status==='待派发'?'preview':undefined
    if(!item.approvalId&&!['等待前序','等待依赖','等待额度','已暂停'].includes(status))return 'armed'
    return
  }
  if(item.attemptId&&item.state!=='withdrawn')return 'activity'
}

/** 先按可见行说明真正进行中的工作，再用同版活动项区分追发与整步撤回。普通问题不形成任务成果。 */
function statusOf(rows:Progress[],entries:Item[]) {
  // 保留旧演练的合并标题。正式任务的活动原因由 nativeProgress 直接投影，只有终态沿用下方整版判断。
  if (rows.some(row=>['执行中','正在启动','停止中'].includes(row.status))) return '执行中'
  if (rows.some(row=>row.status==='等待授权')) return '等待授权'
  if (rows.some(row=>row.status==='等待用户')) return '等待用户'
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

/** 已有明确的本版验收记录时不再笼统提示核对成果。上版交付、已失权工作均不能推进本版。 */
function taskStatus(db:DatabaseSync,entries:Item[],rows:Progress[],version:number,readable:boolean){
  const {scope,taskId}=entries[0]
  const progress=taskId&&isNativeWorkStore(db)?nativeProgress(rows):undefined
  if(progress)return progress.status
  const current=statusOf(rows,entries)
  if(!taskId||current!=='待核对成果'||!isNativeWorkStore(db))return current
  if(!readable)return '待核实'
  return nativeQueueSummary(db,scope,taskId,version)?.status??current
}

/** 一次只读列表只核对一次相同的来源，校验结果不会带到后续预览、更新或调度。 */
function taskAccess(db:DatabaseSync,reader?:ReturnType<typeof queueSourceReader>){
  const checked=new Map<string,boolean>()
  return (item:Item)=>{
    if(!isNativeWorkStore(db))return true
    const key=JSON.stringify([item.scope,item.taskId,item.step,item.source])
    if(!checked.has(key))checked.set(key,nativeReadable(db,item,reader))
    return checked.get(key)!
  }
}

/** 主会话只需要每步当前状态和原因。跳过操作令牌、影响预览、事件、尝试次数和原输入，避免逐卡构建整个队列。 */
export function nativeCardReader(db:DatabaseSync){
  if(!db.isTransaction||!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
  const read=queueSourceReader(db),meter=meterReader(db),needsParent=parentReader(db)
  return (entries:Item[],version:number)=>{
    const current=currentSteps(entries,version),first=entries[0],access=taskAccess(db,read)
    const steps=new Map<string,Pick<QueueRow,'status'|'reason'>>(),rows:Progress[]=[]
    const reading={prior:false,meter:meter(first.scope,first.taskId),needsParent}
    for(const {id,item} of current){
      // 当前首个未结项一定没有尚未结束的同会话前序。待本人回答、等待授权与静态待派发使用相同状态规则。
      const readable=access(item)
      const detail=queueStatus(db,item,readable,reading)
      steps.set(id,detail)
      rows.push({status:detail.status,native:readable?nativeMode(item,detail.status):undefined})
    }
    const status=taskStatus(db,entries,rows,version,entries.every(access))
    return {status,steps}
  }
}

/** 聚合队列时批量准备同一快照的只读查询，避免任务数增长时重复编译相同 SQL。授权结果不跨列表或事务。 */
function listReader(db:DatabaseSync){
  return {head:headingReader(db),meter:meterReader(db),needsParent:parentReader(db),
    source:isNativeWorkStore(db)?queueSourceReader(db):undefined}
}

/** 任务次数由全部参与者共享。按最新方案组合展示，保留每一步实际配置和工作号。 */
export function groupView(db:DatabaseSync,entries:Item[],reader=listReader(db)):QueueGroup {
  const first=entries[0]
  const {scope:scopeId,taskId}=first
  const head=reader.head(first)
  const summaries=impacts(db,entries)
  const permissions=taskAccess(db,reader.source)
  const meter=reader.meter(scopeId,taskId)
  const rows=entries.map(item=>{
    // 同会话前序数和本任务额度已经由本次列表算出，不能逐条重扫同一批记录。
    const summary=summaries.get(item.id)!
    const reading={prior:summary.position>1,meter,needsParent:reader.needsParent}
    return rowOf(db,item,head.version,summary,{readable:permissions(item),reading})
  })
  // 整项暂停按用户刚核对的完整清单生效，漏看新增后续项时拒绝原决定。
  const token=fingerprint([taskId,head.version,rows.map(row=>row.token)])
  const {limit,used,held,revision}=meter
  // 正在停止或未核实的项不会被整项暂停重复打断，其他等待项仍可统一暂停。
  const canPause=!!taskId&&rows.some(row=>row.actions.includes('pause')||row.actions.includes('stop'))
  // 各步骤只用正在处理的一条归并标题。完整队列仍显示每次回合，且所有实际影响都进入决定印记。
  const native=!!taskId&&isNativeWorkStore(db)
  const targets=new Map(rows.map(row=>[row.itemId,row]))
  const current=native?currentSteps(entries,head.version).map(({item})=>targets.get(item.id)!):rows
  const status=taskStatus(db,entries,current,head.version,entries.every(permissions))
  const focusId=native?focusRow(current):undefined
  return {scopeId,taskId,...head,rows,token,canPause,status,budget:{limit,used,held,revision},
    ...(focusId&&{focusId})}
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
  const reader=listReader(db)
  const groups=[...visible.values()].map(rows=>groupView(db,rows,reader))
  const home=scope??String(db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id)
  const {capacity,occupied}=meterView(db,home,null)
  // 同一套预载可连接不同的专用服务。仅以当前库连接实际进行派发核权的判定描述模拟能力，不从页面猜测。
  const native=isNativeWorkStore(db)
  return {capacity,occupied,groups,events:events(db,scope),simulated:!native&&!isIsolatedProject(db),
    ...(native?{native:true as const}:{}),
    // 项目仅看本机总占用，不泄露私人问答是否正在进行。两项计数均在同一只读快照中产生。
    ...(native&&!scope?{managerOccupied:managerOccupied(db)}:{}),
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
  const row=rowOf(db,item,headingReader(db)(item).version,impacts(db,entries).get(item.id)!)
  if (row.token!==token) throw Error('REVISION_CONFLICT')
  return row
}

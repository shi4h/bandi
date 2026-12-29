import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {QueueAnswer,QueueCommand} from '../shared/queue'
import {checkDestination} from './planDesk'
import {scopeOf} from './orgRecords'
import {addBudget,setCapacity} from './queueMeter'
import {atomic,enqueue,fingerprint,itemOf,items,logEvent,move,type Item} from './queueRecords'
import {checkSource,questionSource} from './queueSource'
import {arm,frozen,isIsolatedProject,pauseLater,pauseOne,syncStep} from './queueState'
import {checkedRow,queueView,taskGroup} from './queueView'
import {checkReceivers,interrupt,sample} from './queueFacts'
import {schedule} from './queueSchedule'
import {readingPorts} from './queueReadingBridge'
import {isNativeWorkStore} from './records'
import {nativeQueuePorts,NativeQueueIssue,type NativeConfirm,type NativeQueuePort} from './nativeQueueBridge'

type Request={requestId:string,command:QueueCommand}
type Write=Exclude<QueueCommand,{kind:'list'|'reading'|'nativePreview'|'nativeConfirm'}>
type ItemCommand=Extract<Write,{itemId:string}>
type Result={notice:string,restored?:string|null,drive?:boolean,scope?:string,releaseCapacity?:boolean}

/** 仅在当前选定的执行目标内继续对话。正文显式指向其他项目时留在草稿，不能越过分工入口。 */
function destination(db:DatabaseSync,scope:string,body:string) {
  try {checkDestination(db,scope,body)}
  catch {throw Error('SCOPE_DENIED')}
}

/** 恢复、重试和追发都需重新核对实际输入。原件检查在事务外进行，取得写权后单独核对数据库。 */
function preflight(db:DatabaseSync,c:Write,files:boolean) {
  if (c.kind==='sample'&&c.signal==='received') return checkReceivers(db,itemOf(db,c.itemId,c.scopeId),files)
  const follow=c.kind==='follow'
  if (!follow&&!(c.kind==='act'&&(c.action==='retry'||c.action==='resume'))) return
  const item=itemOf(db,c.itemId,c.scopeId)
  // 只有追发带入新文字。重试与恢复仍用原输入，三者均不得沿用已失效的来源。
  if (follow) destination(db,item.scope,c.body)
  checkSource(db,item.source,files)
}

/** 任务预算只追加次数。暂停针对当前版本可暂停项逐个生效，仍须等待各自的打断结果。 */
function changeTask(db:DatabaseSync,c:Extract<Write,{kind:'taskPause'|'budget'}>):Result {
  const {group,list}=taskGroup(db,c.scopeId,c.taskId,c.version)
  const scope=group.scopeId
  if (c.kind==='budget') {
    // 额度修订独立于步骤修订，同一批次的两个窗口不能重复增加相同的可调用次数。
    addBudget(db,scope,c.taskId,c.amount,c.revision)
    logEvent(db,list[0],'用户追加额度','增加 '+c.amount+' 次，不改变原授权。')
    return {scope,notice:'已追加任务调用次数，未启动或批准任何操作。'}
  }
  if (group.token!==c.token||!group.canPause) throw Error('REVISION_CONFLICT')
  // 打断一个回合可能已经暂停排在它后面的项。逐次重取，不能将已暂停项当作旧排队项重复写入。
  for (const entry of list) {
    const item=itemOf(db,entry.id)
    if (frozen(item)||item.workState==='withdrawn') continue
    if (item.state==='running'||isNativeWorkStore(db)&&item.state==='claimed') interrupt(db,item)
    if (item.state==='queued') pauseOne(db,item,'用户暂停了本任务，继续前须分别核对。')
  }
  return {scope,notice:'已暂停本任务的等待项。仍在运行的回合须核实停止结果。'}
}

/** 撤回和领取使用同一条目修订。只回传原未发正文，已有草稿的去留由原入口用户决定。 */
function control(db:DatabaseSync,item:Item,action:Extract<Write,{kind:'act'}>['action']):Result {
  const scope=item.scope
  if(action==='reconcile'){
    // 核对和本次决定回执使用同一个本地事务。没有结论也保留原请求结果，再查必须由用户新作决定。
    const port=nativeQueuePorts.get(db)
    if(!port||!isNativeWorkStore(db))throw Error('SCOPE_DENIED')
    const {notice,resolved}=port.reconcile(item)
    return {notice,scope:resolved?scope:undefined}
  }
  if (action==='stop') {
    interrupt(db,item)
    return {scope,notice:'已请求打断，原名额仍在占用。'}
  }
  // 暂停未启动项没有占用需要回收，但其后序仍依赖这一条，须同步暂停。
  if (action==='pause') {
    pauseOne(db,item,'用户已暂停，继续前重新核对。')
    pauseLater(db,item)
    return {scope,notice:'已暂停本条和受影响的后续工作。'}
  }
  // 只有确认尚未启动的项可撤回。正文由回执读取时按最新权限决定能否交还。
  if (action==='withdraw') {
    const next=move(db,item,'withdrawn','用户已撤回，未启动。')
    logEvent(db,next,'已撤回','没有新增调用。')
    syncStep(db,next)
    // 同步工作卡之后才知道整步是否撤回。若只撤回运行中的下一条，不暂停依赖原步骤的其他工作。
    if (!item.taskId||itemOf(db,next.id).workState==='withdrawn') pauseLater(db,next)
    return {scope,notice:'已撤回，未发起本次调用。',restored:item.id}
  }
  // 受控普通问题的恢复仅撤掉暂停；若沿用模拟恢复的 arm 和 drive，会在核对前错误留下调度标记。
  if (action==='resume'&&isIsolatedProject(db)) {
    const next=move(db,item,'queued','')
    logEvent(db,next,'用户确认恢复','保留原配置，等待本人核对普通问题。')
    return {scope,notice:'已恢复原问题。尚未验证或发送，请重新核对。'}
  }
  // 工作台的恢复、重试只允许重新进入核对页。失联项无此入口，旧授权不能复活，已消耗的次数也不退还。
  if (isNativeWorkStore(db)) {
    const ready=move(db,item,'queued','请重新核对本次发送。')
    db.prepare('UPDATE queue_items SET armed=0 WHERE id=?').run(item.id)
    logEvent(db,ready,action==='retry'?'准备重试':'已恢复排队')
    syncStep(db,ready)
    return {scope,notice:'已回到原步骤，请重新核对执行内容。尚未发送。'}
  }
  // 历史尝试不删除。用户主动重试才进入下一轮，旧回执无法覆盖新尝试，已消耗额度不退还。
  const ready=move(db,item,'queued','')
  arm(db,ready)
  logEvent(db,ready,action==='retry'?'用户确认重试':'用户确认恢复')
  syncStep(db,ready)
  return {scope,drive:true,notice:'已按原配置重新排队，启动前仍要核对名额。'}
}

/** 所有动作绑定本窗口刚看过的条目。审批、任职和顺序变化后不能凭旧按钮作出另一项决定。 */
function changeItem(db:DatabaseSync,c:ItemCommand):Result {
  const item=itemOf(db,c.itemId,c.scopeId)
  const row=checkedRow(db,item,c.token)
  if (c.kind==='act') {
    if (!row.actions.includes(c.action)) throw Error('REVISION_CONFLICT')
    return control(db,item,c.action)
  }
  // 同一服务核停仍可继续已调度队列。重开前的尝试已撤下标记，先补到启动再补到结束也只核实原回合。
  if (c.kind==='sample') {
    if (!row.signals.includes(c.signal)) throw Error('REVISION_CONFLICT')
    const drive=item.armed>0&&['stopped','done','failed','notStarted'].includes(c.signal)
    return {scope:item.scope,notice:sample(db,item,c.signal),drive}
  }
  // 下一条只沿用本步骤，不能靠聊天追加参与者或改变分工。运行中的回合仍占第一位。
  if (!row.canFollow) throw Error('REVISION_CONFLICT')
  // 按来源区分只读追问，不能按正文是否相同判断。用户重提完全相同的问题也不得再次取得开发资格。
  const source=isNativeWorkStore(db)?{...item.source,follow:true as const}:item.source
  const next=enqueue(db,source,c.body,item.lane)
  if(isNativeWorkStore(db))return {scope:item.scope,notice:'已登记同一步骤的下一条，需另行核对后只读发送。'}
  arm(db,next)
  return {scope:item.scope,notice:'已加入同一会话，等待前序。'}
}

/** 分别保存名额、用户调度与普通提问。原 requestId 绑定本次单独受理的文字，不赋予启动权限。 */
function apply(db:DatabaseSync,c:Write,requestId:string):Result {
  switch (c.kind) {
    case 'capacity':
      setCapacity(db,c.capacity,c.expected)
      return {notice:'已设置本机并发名额。现有占用保留到核实结束。',releaseCapacity:c.capacity>c.expected}
    case 'budget':case 'taskPause': return changeTask(db,c)
    case 'dispatch':
      // 用户只授权本次可见且未冻结的排队项。后来才加入的任务仍需独立确认。
      for (const item of items(db,c.scopeId)) {
        if (item.state==='queued'&&!frozen(item)&&item.workState!=='withdrawn') arm(db,item)
      }
      return {notice:'已核对就绪项，可在队列中查看实际启动结果。',drive:true,scope:c.scopeId}
    case 'question': return question(db,c.body,requestId)
    default: return changeItem(db,c)
  }
}

/** 普通问题取个人总管当前配置和独立会话。受控主窗将 requestId 留给出站核对，不产生任务或授权。 */
function question(db:DatabaseSync,body:string,requestId:string):Result {
  const scope=String(db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").get()?.id)
  destination(db,scope,body)
  const source=questionSource(db,scope,body)
  // 旧演练只认模拟调度，不能在受控库内复用其自动启动分支。没有匹配的只读端口时直接拒绝并保稿。
  if (isIsolatedProject(db)) {
    if (!readingPorts.has(db)||source.engine!=='Codex') throw Error('SCOPE_DENIED')
    source.questionReceipt=requestId
  }
  // 任职和权限修订必须同时一致，仅凭总管同名不能续接原提问。
  const prior=db.prepare(`SELECT lane FROM queue_items WHERE scope=? AND taskId IS NULL
    AND json_extract(source,'$.permission')=? AND json_extract(source,'$.postId')=? ORDER BY ordinal DESC LIMIT 1`)
    .get(scope,source.permission,source.postId)
  // 同一配置的个人问答遵循原队列。新配置不接管旧问答的线程或输入。
  const item=enqueue(db,source,body,prior?String(prior.lane):randomUUID())
  if (source.questionReceipt) return {scope,notice:'普通问题已单独受理，没有创建任务。请核对后再发送。'}
  arm(db,item)
  return {scope,notice:'普通问题已单独受理，没有创建任务。',drive:true}
}

/** 回执只记录决定和定位，不缓存旧范围的视图或正文。同号重查不再驱动模拟端。 */
function replay(db:DatabaseSync,a:Request):Result|undefined {
  const receipt=db.prepare('SELECT * FROM queue_receipts WHERE requestId=?').get(a.requestId)
  if (!receipt) return
  if (receipt.digest!==fingerprint(a.command)) throw Error('REQUEST_CONFLICT')
  // 已有结论只准按同号回查，不得再补结或调度。撤权之后连旧核对结论也不从回执缓存回显。
  if(a.command.kind==='act'&&a.command.action==='reconcile')
    checkSource(db,itemOf(db,a.command.itemId,a.command.scopeId).source,false)
  return {notice:String(receipt.notice),restored:receipt.restored as string|null}
}

/** 所有写入先落本地意图，运行时只消费本次新指令。重启后必须核实占用，不从待执行列表自动重送。 */
function accept(db:DatabaseSync,requestId:string,c:Write) {
  const prior=replay(db,{requestId,command:c})
  if (prior) return prior
  preflight(db,c,true)
  return atomic(db,()=>{
    // 核实文件期间另一连接可能已经受理此请求。先回查再复核，避免重复扣减或撤回。
    const duplicate=replay(db,{requestId,command:c})
    if (duplicate) return duplicate
    preflight(db,c,false)
    const result=apply(db,c,requestId)
    db.prepare('INSERT INTO queue_receipts VALUES(?,?,?,?)')
      .run(requestId,fingerprint(c),result.notice,result.restored??null)
    return result
  })
}

/** 只对本次由服务预览的输入建立调度资格。核权失败不增名额、不扣调用；同号重查即使已经重开也不重新投递。 */
function acceptNative(db:DatabaseSync,requestId:string,command:NativeConfirm,port:NativeQueuePort):Result {
  const previous=replay(db,{requestId,command})
  if(previous)return previous
  // 磁盘与客户端检查放在写事务外，提交时只重比数据库版本、原请求与本机票。
  const permit=port.authorize(command)
  const result=atomic(db,()=>{
    const duplicate=replay(db,{requestId,command})
    if(duplicate)return duplicate
    const scope=permit.record(),notice='本步已确认，等待名额和执行回执。具体操作仍需单独授权。'
    db.prepare('INSERT INTO queue_receipts VALUES(?,?,?,NULL)').run(requestId,fingerprint(command),notice)
    return {scope,notice,drive:true}
  })
  // 落库后才可领取。若此时服务退出，预览资格随进程撤销，重开只回查原决定。
  if(result.drive)permit.activate()
  return {scope:result.scope,notice:result.notice}
}

/** 按原入口和撤回项定位草稿。首次响应和同号重查都先核权，换步或撤权后不返回原文。 */
function restored(db:DatabaseSync,scope:string|undefined,id?:string|null) {
  if (!id) return
  try {
    const item=itemOf(db,id,scope)
    checkSource(db,item.source,false)
    return {lane:item.lane,body:item.body,question:!item.taskId}
  } catch {return}
}

export class QueueService {
  /** 由组织服务按实际工作库构造。副窗口保留项目核对能力，没有主会话与全局名额设置权。 */
  constructor(private db:DatabaseSync,private secondary=false) {}

  /** 核对窗口范围后再处理请求。只读列表、重开窗口或重复请求不推进队列。 */
  handle(a:Request,current:string):QueueAnswer {
    const {db}=this,c=a.command
    const scope='scopeId' in c?c.scopeId:undefined
    if (scope?(scope!==current||scopeOf(db,scope).kind==='team'):this.secondary) throw Error('SCOPE_DENIED')
    if (c.kind==='list') return {view:queueView(db,scope)}
    const native=isNativeWorkStore(db)
    // 生产连接即使运行器尚未装配，也不开放演练、普通模拟问答或一次启动全部任务。
    const port=nativeQueuePorts.get(db)
    if(native&&(this.secondary||!port||['dispatch','question','sample','reading'].includes(c.kind)))throw Error('SCOPE_DENIED')
    if(c.kind==='nativePreview'){
      if(!port||!native)throw Error('SCOPE_DENIED')
      try {
        const execution=port.preview(c)
        return {view:queueView(db,scope),execution}
      } catch(error) {
        // 只有运行器标为可公开的提示能显示给用户，不能泄露底层程序地址和凭据。
        if(error instanceof NativeQueueIssue)return {view:queueView(db,scope),executionIssue:error.message}
        throw error
      }
    }
    // 文字核对仅限受控主窗。核验号和投递号各自只能消费一次，不能交给模拟派发或普通写入回放。
    const reading=readingPorts.get(db)
    if (c.kind==='reading') {
      if (this.secondary||!reading||!isIsolatedProject(db)) throw Error('SCOPE_DENIED')
      const result=reading.handle(c)
      return {view:queueView(db,scope),reading:result}
    }
    // 原窗口也不能手工拼接演练投递、追发或终态。预算和停止意图本身不会创建或结算真实调用。
    // 受控主窗只开放普通问题的本地登记、未启动撤回与手动恢复。原条目修订与 options 仍阻断已启动、未知及任务。
    const personal=reading&&!scope&&!this.secondary&&(c.kind==='question'||c.kind==='act'&&['withdraw','resume'].includes(c.action))
    if (isIsolatedProject(db)&&!personal&&!['capacity','budget','taskPause'].includes(c.kind)&&!(c.kind==='act'&&c.action==='stop'))
      throw Error('SCOPE_DENIED')
    if(c.kind==='nativeConfirm'&&(!native||!port))throw Error('SCOPE_DENIED')
    const result=c.kind==='nativeConfirm'?acceptNative(db,a.requestId,c,port!):accept(db,a.requestId,c)
    // 仅本次新设的空闲名额能唤醒已核对的在队项。读取旧回执和单独增加任务次数不驱动取件。
    if(result.releaseCapacity)port?.capacityChanged()
    // 暂停或打断落库后仅停掉已不再匹配原状态的本机管道。其他任职的在途答复仍按各自凭证核销。
    if (c.kind==='act'||c.kind==='taskPause') {
      reading?.check()
      port?.check()
    }
    // 仅本轮服务允许接续的回执才推动全局调度。手动调度只能推进所选范围，旧回执重查不驱动任何项。
    const changed=result.drive?schedule(db,c.kind==='sample'?undefined:scope):new Set<string>()
    if (result.scope) changed.add(result.scope)
    // 旧回执重查时若原任职已经失效，告知撤回已落实，避免客户端把禁止回显误当成尚未撤回并反复请求。
    const draft=restored(db,scope,result.restored),restoreBlocked=!!result.restored&&!draft
    const notice=restoreBlocked?'已撤回，原权限或分工已变，不再回显旧输入。':result.notice
    // 单项目释放名额时可能推进其他范围，原窗口只需获知本范围变化，不能通过回执枚举其他项目。
    const visible=scope?[...changed].filter(id=>id===scope):[...changed]
    return {view:queueView(db,scope),notice,changed:visible,restored:draft,restoreBlocked}
  }
}

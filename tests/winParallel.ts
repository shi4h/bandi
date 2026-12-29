import {createConnection,type Socket} from 'node:net'
import {isDeepStrictEqual} from 'node:util'
import {verifyLinks} from '../desktop/projectProof'
import {trialEngines} from '../desktop/providers/policy'
import type {ProposalPort} from '../desktop/providers/registry'
import {finish} from '../desktop/queueFacts'
import {atomic,fingerprint,itemOf,items,logEvent,type Item} from '../desktop/queueRecords'
import {allocate,applyStart,original,type Ticket} from '../desktop/queueSchedule'
import {checkSource} from '../desktop/queueSource'
import {arm,barrier,frozen,isIsolatedProject} from '../desktop/queueState'
import {isReviewStore} from '../desktop/records'
import {exportHeader} from '../desktop/reviewChecks'
import type {ReviewAnswer,ReviewCommand} from '../shared/review'
import {fresh,plans,windowFor} from './authFixture'
import type {projectReviewWire} from './projectReviewWire'

type Host=Parameters<typeof projectReviewWire>[0]
type Session=Pick<Host,'db'|'home'|'providers'>&{auth:Pick<Host['auth'],'changed'>}
type Batch={session:Session,cases:Set<string>,identities:Set<string>}
type Lane={batch:Batch,work:Item,socket:Socket}
const input='仅核对虚构旧表头与已确认的姓名、房间、电话顺序。不得读取文件、写入或执行命令。'

/** 对每个序号用独立任职确认单步任务。返回服务入队的唯一工作，既无目录绑定，也无审批或交付步骤。 */
function prepare(db:Host['db'],index:number) {
  const send=windowFor(db),root=send({op:'open'}).view!.scope
  const tag=String(index+1).padStart(2,'0')
  const project=send({op:'project',scopeId:root.id,revision:root.revision,name:'表头核对 '+tag,selection:[],
    botName:'小林'+tag,engine:trialEngines.proposal,skills:['项目跟进']}).view!
  // 分工只给出核对目标。控制端不得借同一工作号改变接收人、扩充输入或追加第二次调用。
  const scopeId=project.scope.id,{submit,edit}=plans(send,scopeId)
  const draft=submit({kind:'new',scopeId,entry:'project',body:'只读核对表头 '+tag}).model!
  const step={...draft.form.steps[0],key:'columns',title:'核对列顺序',input,resourceIds:[]}
  const form={...draft.form,steps:[step],acceptance:'仅核实本题三列顺序与检查类别，不执行操作。'}
  // 预算只用于这一项任务。确认分工与授权启动分别办理，不调用会自动登记模拟结果的调度命令。
  const checked=edit(draft,{kind:'review',form}).model!
  const {taskId,version}=edit(checked,{kind:'confirm',reviewId:checked.reviewId!})
  if (!taskId||version!==1) throw Error('REVISION_CONFLICT')
  send({op:'queue',command:{kind:'budget',scopeId,taskId,version,revision:0,amount:1}})
  // 先取真实确认版的工作快照，等待管道期间改派或换版不能让下一份授权落在新工作上。
  const [work,...others]=items(db,scopeId)
  if (!work||others.length||work.taskId!==taskId||work.source.version!==version||work.source.paths.length||
      work.source.engine!==trialEngines.proposal||work.source.input!==input) throw Error('SCOPE_DENIED')
  return work
}

/** 仅为原工作预留一次。事务内复核来源、版本、额度和名额，任一检查失败时回滚调度标记。 */
function reserve(db:Host['db'],work:Item) {
  checkSource(db,work.source,true)
  return atomic(db,()=>{
    const item=itemOf(db,work.id,work.scope)
    if (item.revision!==work.revision||item.attemptId||item.state!=='queued'||
        !isDeepStrictEqual(item.source,work.source)) throw Error('REVISION_CONFLICT')
    // 只允许本轮交给该实例的这一项占用，禁止顺带启动其他已排队的任务。
    checkSource(db,item.source,false)
    arm(db,item)
    const ready=itemOf(db,item.id)
    if (barrier(db,ready)) throw Error('REVISION_CONFLICT')
    return allocate(db,ready)
  })
}

/** 核对原调用与分工登记。返回本机授权时的不可变依据，不读取任何目录、原生历史或其他尝试的正文。 */
function origin(db:Host['db'],ticket:Ticket) {
  // 原活动条目、真实领取、原任职和分工必须指向同一回合。仅有相同题号不构成接收资格。
  const row=db.prepare(`SELECT a.id,a.threadId,a.turnId,a.startedAt,c.reservedAt,c.revision,c.sessionId,
      i.ordinal,i.source,i.body,r.scope,r.taskId,r.step,r.version,v.workGroup,v.mapping,v.review,p.botId
    FROM queue_live i JOIN queue_attempts a ON i.attemptId=a.id AND i.id=a.itemId AND i.state=a.state
    JOIN queue_calls c ON c.attemptId=a.id AND c.scope=i.scope AND c.taskId=i.taskId AND c.sessionId=i.lane
    JOIN plan_sample_attempts r ON r.attemptId=a.id AND r.scope=i.scope AND r.taskId=i.taskId AND r.step=i.step
      AND a.threadId=r.threadId AND a.turnId=r.turnId
    JOIN plan_versions v ON v.scope=r.scope AND v.taskId=r.taskId AND v.version=r.version
    JOIN org_work w ON w.scope=i.scope AND w.id=i.step AND w.plan=v.workGroup AND w.hasAttempt=1
    JOIN org_posts p ON p.scope=i.scope AND p.id=w.postId AND p.active=1
    WHERE i.id=? AND a.id=? AND c.state='started' AND c.paths='[]' AND r.version=1
      AND a.startedAt IS NOT NULL AND a.endedAt IS NULL
      AND NOT EXISTS(SELECT 1 FROM auth_actions x WHERE x.attemptId=a.id OR (x.scope=i.scope AND x.step=i.step))`)
    .get(ticket.itemId,ticket.id)
  if(!row)throw Error('SCOPE_DENIED')
  return row
}

/** 在许可前和收件事务内分别核对原工作、任职与启动记录。只允许原工作在中间多一次本人打断决定。 */
function current(lane:Lane,ticket:Ticket,prior?:{stamp:string,revision:number}) {
  const {session:{db}}=lane.batch
  const {item,attempt}=original(db,ticket),work=lane.work
  const stopping=item.state==='stopping'
  if(attempt.state!==item.state||item.state!=='running'&&!(prior&&stopping)||
      item.workState!=='running'||frozen(item)||item.queueHold!==0||item.expired!==0||item.approvalId!==null)
    throw Error('SCOPE_DENIED')
  // 调用来源须与启动前的实际选中项相同，不能凭当前同名任职、队列项的最新版本或另一条后续消息补证。
  if(item.scope!==work.scope||item.id!==work.id||item.lane!==work.lane||item.body!==input||
      item.taskId!==work.taskId||item.step!==work.step||!isDeepStrictEqual(item.source,work.source))
    throw Error('SCOPE_DENIED')
  checkSource(db,item.source,false)
  const stamp=fingerprint(origin(db,ticket))
  // 只读确认期间冻结的工作不能接收。使用本次启动前后两次核对的指纹，拒绝同号下被替换的计量或分工依据。
  if(prior&&(stamp!==prior.stamp||item.revision!==prior.revision+Number(stopping)))throw Error('REVISION_CONFLICT')
  return {item,stamp,revision:item.revision,stopping}
}

/** 仅在已解析并逐字核对成功后消费当前原管道的响应。返回是否完成，迟到回报只在本事务留下唯一拒收记录。 */
function settle(lane:Lane,ticket:Ticket,prior:ReturnType<typeof current>) {
  const {db}=lane.batch.session
  if(!db.isTransaction)throw Error('INVALID_REQUEST')
  const {item,stopping}=current(lane,ticket,prior)
  if(stopping){
    // 原先把已解析的迟到回报和错帧、断管都记成失联。只有真实打断事件紧跟该次启动才能解释拒收原因。
    const history=db.prepare('SELECT label,detail FROM queue_events WHERE itemId=? AND attemptId=? ORDER BY seq')
      .all(item.id,ticket.id)
    if(!isDeepStrictEqual(history.map(row=>row.label),['已预留','只读核对已启动','已请求打断'])||
        history[2].detail!==item.reason)throw Error('REVISION_CONFLICT')
    logEvent(db,item,'迟到回报未采纳','已请求打断，原回报不用于完成结算。')
  }
  // 新事件与待核实状态同时提交或回滚。未知不结束已启动计量，绝不把停止决定当作远端终态。
  finish(db,ticket,stopping?'unknown':'done','readonly')
  return !stopping
}

/** 启动回执缺失时保留预留，已启动后失联保留已用次数。重开另走原恢复逻辑，不生成替代尝试。 */
function lost(db:Host['db'],ticket:Ticket) {
  if (!db.isOpen) return
  atomic(db,()=>{
    const {attempt,item}=original(db,ticket)
    // 重开可能已先登记重连前的失联，重复核销会改写原通知和额度。
    if (item.state==='unknown') return
    if (attempt.startedAt) finish(db,ticket,'unknown','readonly')
    else applyStart(db,ticket,'unknown','readonly')
  })
}

/** 每次握手仅接收一行规范对象。拒绝重复键、提前附带下一阶段授权及超长数据，不回显任何原文。 */
async function read(socket:Socket):Promise<Record<string,unknown>> {
  let line=''
  for await (const chunk of socket.iterator({destroyOnReturn:false})) {
    line+=chunk
    // 分包时也限制总长度，避免等待换行期间无界累积。
    if (Buffer.byteLength(line)>2048) throw Error('INVALID_REQUEST')
    if (!line.includes('\n')) continue
    // 与 W17 的规范编码保持一致，答复包含中文，跨包的多字节字符由套接字解码器合并。
    const data=JSON.parse(line)
    if (!data||Array.isArray(data)||typeof data!=='object'||JSON.stringify(data)+'\n'!==line)
      throw Error('INVALID_REQUEST')
    return data
  }
  throw Error('OUTCOME_UNKNOWN')
}

/** 只有注册表选中的本路实例可交付预留号与单题许可。超时或注销会关闭本连接，没有重连或补发路径。 */
function routeFor({batch,work,socket}:Lane,caseId:string) {
  const {providers,db}=batch.session,scopeId=work.scope,instanceId='readonly-'+caseId
  const port:ProposalPort={
    open:attemptId=>{socket.write(JSON.stringify({reserved:attemptId})+'\n');return read(socket)},
    permitted:()=>{socket.write('{"permitted":true}\n');return read(socket)}
  }
  // 每个独立项目只装载一个提议端口。结束回包由宿主核对后再关管，不让注销操作截断已确认的结束消息。
  providers.register({scopeId,instanceId,engine:work.source.engine,driverKind:'codex-app-server',ports:{proposal:port},
    available:()=>db.isOpen&&!socket.destroyed&&!socket.readableEnded,dispose:()=>{if (!socket.writableEnded) socket.destroy()}})
  providers.select(scopeId,instanceId,'proposal')
  const route=providers.resolve({scopeId,engine:work.source.engine},'proposal')
  // 连接可能在首个握手后即关闭，未发放授权也要及时撤出注册表。
  if (!route) {
    providers.remove(scopeId,instanceId)
    throw Error('CAPABILITY_UNVERIFIED')
  }
  return route
}

/** 原生临时安装、线程和回合摘要在本批内各用一次。先记已核实的启动，再检查当前许可，最后只核本题结果。 */
async function exchange(lane:Lane,ticket:Ticket,caseId:string,route:ReturnType<typeof routeFor>) {
  const {identities,session:{db,auth}}=lane.batch
  const proof=verifyLinks(await route.port.open(ticket.id),ticket.id,caseId)
  const links=Object.values(proof.links)
  if (links.some(value=>identities.has(value))) throw Error('REVISION_CONFLICT')
  // 三项标识来自独立临时原生工作区。标识冲突不能放行，同一模型配置无须另行传入此处。
  for (const value of links) identities.add(value)
  atomic(db,()=>applyStart(db,ticket,'started','readonly'))
  auth.changed(lane.work.scope)
  if (!route.current()) throw Error('SCOPE_DENIED')
  const prior=current(lane,ticket)
  // 只接受原题、尝试、全部关联值与确定的表头结果。额外正文、按钮决定或命令参数均不能成为回报。
  const reply=await route.port.permitted()
  const answer={case:caseId,columns:exportHeader.split(','),test:'columns'}
  if (!route.current()||!isDeepStrictEqual(reply,{...proof,answer})) throw Error('OUTCOME_UNKNOWN')
  return prior
}

/** 单路仅接一题。完成和失联都通知原范围，主会话和执行队列重查同库事实，不向窗口发送原生标识。 */
async function serve(lane:Lane,nonce:string) {
  const {socket,work,batch:{cases,session:{db,providers,auth}}}=lane
  socket.write(JSON.stringify({hello:nonce})+'\n')
  const message=await read(socket),caseId=message.case
  if (typeof caseId!=='string'||!/^W17-[a-f0-9]{16}$/.test(caseId)||cases.has(caseId)||
      !isDeepStrictEqual(message,{case:caseId})) throw Error('INVALID_REQUEST')
  // 手动输入可能等待较久。收到本题前不启用执行超时或预留名额，之后失联时不回收题号。
  socket.setTimeout(110_000,()=>socket.destroy())
  cases.add(caseId)
  const route=routeFor(lane,caseId)
  let ticket:Ticket|undefined
  try {
    // 登记原尝试后再送出预留号，等待本路独立回执期间不持有数据库写锁。
    const reserved=reserve(db,work)
    ticket=reserved
    auth.changed(work.scope)
    const prior=await route.run(()=>exchange(lane,reserved,caseId,route))
    // 注销、换实例或撤权可与回报同时发生。重新核实后原子结算，不得把只读提议标为写入或交付成功。
    const completed=atomic(db,()=>{
      if (!route.current()) throw Error('SCOPE_DENIED')
      return settle(lane,reserved,prior)
    })
    // 结算已经提交，通知断开不再回写未知。其他未结束的路径始终保留唯一尝试和占用。
    ticket=undefined
    if(completed)socket.end('{"settled":"done"}\n')
    else socket.end()
  } finally {
    providers.remove(work.scope,route.instanceId)
    if (ticket) lost(db,ticket)
    // 窗口收到无正文通知后才会重查本路结算与所有任务的剩余名额。
    if (db.isOpen) auth.changed(work.scope)
  }
}

/** 仅由本批全新双仓服务调用。固定频道及 1、2、4 档只读任务来自宿主，返回的交接入口始终拒绝复核。 */
export function winParallel(session:Session,channel:string,count:number) {
  const {db,home}=session
  if (!isReviewStore(db)||!isIsolatedProject(db)||![1,2,4].includes(count)||typeof channel!=='string'||
      !/^[a-f0-9]{48}\.[a-f0-9]{48}$/.test(channel)) throw Error('SCOPE_DENIED')
  fresh(db,home)
  // 所有工作在首次握手前同步准备，避免后到的项目因刷新改写早先的答复。未收到独立题号不领取。
  const batch:Batch={session,cases:new Set(),identities:new Set()}
  const jobs=Array.from({length:count},(_,index)=>prepare(db,index))
  windowFor(db)({op:'queue',command:{kind:'capacity',capacity:count,expected:0}})
  const [name,nonce]=channel.split('.')
  // 每个管道只服务固定序号，超时按失联处理。异常只断开本路，不将路径、管道名或报文传给前端。
  for (const [index,work] of jobs.entries()) {
    const socket=createConnection('\\\\.\\pipe\\bandi-'+name+'-'+index)
    socket.setEncoding('utf8')
    socket.on('error',()=>socket.destroy())
    void serve({batch,work,socket},nonce).catch(()=>socket.destroy())
  }
  // 服务复用双仓构建接口，本档任务只读，任何交接请求均无签发依据。
  return async({requestId}:ReviewCommand):Promise<ReviewAnswer>=>({requestId,error:'SCOPE_DENIED'})
}

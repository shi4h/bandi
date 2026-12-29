import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {createServer,type Socket} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createInterface} from 'node:readline'
import {test,type TestContext} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {AuthService} from '../desktop/authService'
import {taskCards} from '../desktop/leadTasks'
import {directory} from '../desktop/projectIndex'
import {ProviderInstances} from '../desktop/providers/registry'
import {items} from '../desktop/queueRecords'
import {recoverQueue,schedule} from '../desktop/queueSchedule'
import {isolateProject} from '../desktop/queueState'
import {queueView} from '../desktop/queueView'
import {Records} from '../desktop/records'
import {initializeReview} from '../desktop/reviewRecords'
import {windowFor} from './authFixture'
import {winParallel} from './winParallel'

const options={skip:process.platform!=='win32',timeout:15_000}

/** 仅占用本轮随机命名管道。测试对端代替本机控制器，使用真实握手，不启动客户端、不读取任何个人设置。 */
async function listen(t:TestContext,name:string,index:number) {
  const server=createServer()
  const accepted=once(server,'connection')
  server.listen('\\\\.\\pipe\\bandi-'+name+'-'+index)
  await once(server,'listening')
  // 每路只取第一个真实连接，重新连接不能恢复老许可。
  t.after(()=>server.close())
  return async()=>{
    const [socket]=await accepted as [Socket]
    t.after(()=>socket.destroy())
    const lines=createInterface({input:socket})[Symbol.asyncIterator]()
    /** 只读一条规范响应。断管必须明确返回空值，不能复用上一笔许可。 */
    async function read() {
      const line=await lines.next()
      return line.done?undefined:JSON.parse(line.value)
    }
    /** 合成端不主动补发。各阶段是否允许继续由测试根据服务的实际应答判断。 */
    function send(data:unknown) {socket.write(JSON.stringify(data)+'\n')}
    return {socket,read,send}
  }
}

/** 每例新开一个临时复核库，检查关闭和目录身份后只清理本例。返回与宿主共用的单连接和通知观察。 */
function isolated(t:TestContext) {
  const base=realpathSync.native(tmpdir()),root=mkdtempSync(join(base,'bandi-parallel-'))
  const home=join(root,'虚构目录'),identity=directory(root).identity
  mkdirSync(home)
  const {db}=new Records(root,{delivery:true,initialize:initializeReview})
  isolateProject(db,'delivery')
  // 与实际服务使用同一通知入口。不允许只读提议访问任何审批目标，收集主会话重读到的步骤状态。
  const providers=new ProviderInstances(),updates=new Map<string,string[]>()
  const auth=new AuthService({db,home,owner:()=>{throw Error('SCOPE_DENIED')},notify:scope=>{
    const step=taskCards(db).find(card=>card.scopeId===scope)?.steps[0]
    if (step) updates.set(scope,[...updates.get(scope)??[],step.status])
  }})
  // 先注销实例再关库，以免仍在等待的读操作占用本例临时文件。
  t.after(()=>{
    providers.close()
    auth.close()
    db.close()
    // 临时库只由本测试创建，路径或目录身份被替换时绝不递归清除。
    assert.ok(dirname(root)===base&&directory(root).identity===identity)
    rmSync(root,{recursive:true,maxRetries:3})
  })
  return {db,home,providers,auth,updates}
}

/** 全部管道先监听再起同一服务，收到真实预留才构造本机虚构标识；停在许可前以核验总占用和断管行为。 */
async function opened(t:TestContext,count:number) {
  const session=isolated(t),name=randomBytes(24).toString('hex'),nonce=randomBytes(24).toString('hex')
  const endpoints=await Promise.all(Array.from({length:count},(_,index)=>listen(t,name,index)))
  const channel=name+'.'+nonce
  winParallel(session,channel,count)
  // 只认可本批随机握手。所有管道都准备好后再按序号分配各自的虚构题。
  const clients=await Promise.all(endpoints.map(async connect=>{
    const peer=await connect()
    assert.deepEqual(await peer.read(),{hello:nonce})
    return peer
  }))
  // 系统输入法试验要先在空闲工作台打字。管道握手不能视作发送许可，等待输入期间不占用实例或次数。
  const waiting=queueView(session.db)
  assert.equal(waiting.occupied,0)
  assert.ok(waiting.groups.every(g=>!g.budget.held&&!g.budget.used&&!session.providers.list(g.scopeId).length))
  assert.equal(session.db.prepare('SELECT count(*) n FROM queue_attempts').get()!.n,0)
  // 发题号只预留，不提供启动依据，后续测试可在凭证缺失时直接断管。
  const peers=await Promise.all(clients.map(async peer=>{
    const caseId='W17-'+randomBytes(8).toString('hex')
    peer.send({case:caseId})
    const {reserved}=await peer.read()
    // 不向服务提供目标任务或配置。仅用返回的尝试号及本路三个独立摘要组成回执。
    assert.match(reserved,/^[a-f0-9-]{36}$/)
    const links={thread:randomBytes(32).toString('hex'),turn:randomBytes(32).toString('hex'),installation:randomBytes(32).toString('hex')}
    const proof={case:caseId,attemptId:reserved,links}
    const answer={case:caseId,columns:['姓名','房间','电话'],test:'columns'}
    return {...peer,proof,answer}
  }))
  return {session,peers,channel}
}

type Peer=Awaited<ReturnType<typeof opened>>['peers'][number]

/** 仅原生三项摘要均获服务接纳后才允许构造本轮回包。 */
async function permit(peer:Peer) {
  peer.send(peer.proof)
  assert.deepEqual(await peer.read(),{permitted:true})
}

for (const count of [1,2,4]) test('W19 同窗只读核对 '+count+' 路独立预留、并行启动、倒序收件与结算',options,async t=>{
  const {session,peers,channel}=await opened(t,count),{db,providers,updates}=session
  const held=queueView(db)
  assert.equal(held.capacity,count)
  assert.equal(held.occupied,count)
  assert.equal(held.groups.length,count)
  // 等到所有独立回合占用名额后再回报，排除串行重放冒充同时运行；每个实例只收本范围的一题。
  assert.equal(new Set(peers.map(p=>p.proof.attemptId)).size,count)
  assert.equal(new Set(held.groups.map(g=>g.scopeId)).size,count)
  assert.ok(held.groups.every(g=>g.budget.held===1&&g.budget.used===0&&providers.list(g.scopeId)[0]?.busy))
  await Promise.all(peers.map(permit))
  // 已收到许可须全部从预留转成已用，未回报前不得释放任一占用。
  const running=queueView(db)
  assert.equal(running.occupied,count)
  assert.ok(running.groups.every(g=>g.rows[0].status==='执行中'&&g.budget.used===1&&g.budget.held===0))
  assert.equal(taskCards(db).length,count)
  // 后到的早结束。每次只释放本路名额，主会话重读同一张原卡，不通过手工回填队列伪造成功。
  for (let index=count-1;index>=0;index--) {
    const peer=peers[index]
    peer.send({...peer.proof,answer:peer.answer})
    assert.deepEqual(await peer.read(),{settled:'done'})
    assert.equal(queueView(db).occupied,index)
    // 主会话和执行队列须能用同一任务号交叉定位，核对后实例不留给下一题。
    const group=held.groups[index],card=taskCards(db).find(row=>row.taskId===group.taskId)!
    assert.equal(card.title,'只读核对表头 '+String(index+1).padStart(2,'0'))
    assert.equal(card.steps[0].status,'已完成')
    assert.deepEqual(updates.get(group.scopeId),['执行中','执行中','已完成'])
    assert.deepEqual(providers.list(group.scopeId),[])
  }
  // 不出现模拟启动、审批、交付或重复计量，重开、重新挂载和普通调度均不得补发。
  const done=queueView(db)
  assert.ok(done.groups.every(g=>g.budget.used===1&&g.rows[0].status==='已完成'&&g.rows[0].signals.length===0))
  assert.ok(done.groups.every(g=>g.rows[0].reason.includes('姓名、房间、电话')))
  assert.equal(done.events.filter(e=>e.label==='只读提议已核对').length,count)
  assert.doesNotMatch(JSON.stringify(done.events),/模拟|写入和测试各有|交付成功/)
  // 真实账本必须没有操作申请与交付记录，旧任务不能通过服务重开或重复装载获得新的尝试。
  assert.equal(db.prepare('SELECT count(*) n FROM auth_actions').get()!.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM review_tasks').get()!.n,0)
  recoverQueue(db)
  assert.throws(()=>winParallel(session,channel,count))
  assert.equal(schedule(db).size,0)
  assert.equal(db.prepare('SELECT count(*) n FROM queue_attempts').get()!.n,count)
})

test('W19 预留断管、跨路摘要、错题和注销均待核实，保留原占用且不补投',options,async t=>{
  const {session:{db,providers},peers}=await opened(t,4)
  const [missing,duplicate,wrong,closed]=peers
  missing.socket.end()
  assert.equal(await missing.read(),undefined)
  // 两题先获独立许可，用于区分已启动失联和未获启动凭证的两笔预留。
  await permit(wrong)
  await permit(closed)
  // 与已许可的另一题复用临时安装，即使线程和回合不同也不能得到第二份许可。
  duplicate.send({...duplicate.proof,links:{...duplicate.proof.links,installation:wrong.proof.links.installation}})
  assert.equal(await duplicate.read(),undefined)
  wrong.send({...wrong.proof,answer:closed.answer})
  assert.equal(await wrong.read(),undefined)
  // 撤销已占用的实例后必须断开原承诺；不得改投其他实例，亦不可凭断开推断未启动。
  const source=items(db).find(row=>row.attemptId===closed.proof.attemptId)!
  providers.remove(source.scope,'readonly-'+closed.proof.case)
  assert.equal(await closed.read(),undefined)
  // 失联前是否确证启动决定已用或预留，二者都仍然占用并发名额。
  const current=queueView(db)
  assert.equal(current.occupied,4)
  assert.ok(current.groups.every(g=>g.rows[0].status==='待核实'))
  assert.equal(current.groups.filter(g=>g.budget.used===1).length,2)
  assert.equal(current.groups.filter(g=>g.budget.held===1).length,2)
  // 服务重开只能重查原尝试。没有任何确认结果，也没有释放的名额可供模拟调度恢复。
  recoverQueue(db)
  assert.equal(schedule(db).size,0)
  assert.deepEqual(queueView(db).events,current.events)
  assert.equal(queueView(db).occupied,4)
})

test('W19 隔离库拒绝额外档位和不规范频道，不产生待发任务',options,t=>{
  const session=isolated(t)
  const channel='a'.repeat(48)+'.'+'b'.repeat(48)
  for (const invalid of [0,3,5,1.5]) assert.throws(()=>winParallel(session,channel,invalid))
  for (const invalid of ['','x'+channel,channel+'.']) assert.throws(()=>winParallel(session,invalid,1))
  assert.equal(items(session.db).length,0)
})

test('W19 一路夹带操作决定只冻结自己的尝试，不妨碍另一题收件',options,async t=>{
  const {session:{db},peers}=await opened(t,2)
  await Promise.all(peers.map(permit))
  const [extra,other]=peers
  // 即使题号、列顺序与摘要均对，附带写入决定也无法变成本机授权。另一条路仍须取得自己的回报。
  extra.send({...extra.proof,answer:{...extra.answer,allow:true}})
  assert.equal(await extra.read(),undefined)
  other.send({...other.proof,answer:other.answer})
  assert.deepEqual(await other.read(),{settled:'done'})
  // 两路分别结算，验证异常内容无法污染其他任务或绕过本机审批。
  const view=queueView(db)
  assert.equal(view.occupied,1)
  assert.deepEqual(view.groups.map(g=>g.rows[0].status),['待核实','已完成'])
  assert.equal(db.prepare('SELECT count(*) n FROM auth_actions').get()!.n,0)
})

/** 只在本例新库发出真实队列打断意图。在原工作仍运行、条目和尝试均已停止中时交还同一有权管道。 */
async function stopping(t:TestContext) {
  const {session:{db},peers:[peer]}=await opened(t,1)
  await permit(peer)
  const {itemId,token}=queueView(db).groups[0].rows[0]
  windowFor(db)({op:'queue',command:{kind:'act',action:'stop',itemId,token}})
  // 先证明原始条件确实可以接收有效迟到帧，再单独引入一个不应登记迟到原因的变化。
  const [item]=items(db)
  assert.equal(item.state,'stopping')
  assert.equal(item.workState,'running')
  assert.equal(db.prepare('SELECT state FROM queue_attempts WHERE id=?').get(item.attemptId)!.state,'stopping')
  return {db,peer,frame:{...peer.proof,answer:peer.answer}}
}

/** 已消费额度不退款。无论哪种无效回报，都不能得到有效回包的迟到原因或释放原占用。 */
async function unverified({db,peer}:Awaited<ReturnType<typeof stopping>>) {
  assert.equal(await peer.read(),undefined)
  // 本端截断时行读取器可能先结束，服务端尚未提交失联事务。仅有界等待原项变化，不重试交接。
  for(let i=0;i<100&&items(db)[0].state==='stopping';i++)await wait(10)
  const view=queueView(db)
  assert.equal(view.occupied,1)
  assert.equal(view.groups[0].budget.used,1)
  assert.equal(view.groups[0].rows[0].status,'待核实')
  // 只有通用失联事实，不能把拒绝不合规回包误计为已解析的本次合法答复。
  assert.equal(view.events.filter(e=>e.label==='迟到回报未采纳').length,0)
  assert.equal(view.events.filter(e=>e.label==='结果待核实').length,1)
  assert.equal(db.prepare("SELECT count(*) n FROM queue_calls WHERE state='started'").get()!.n,1)
}

for(const kind of ['错题','错误原生关联','错列','多余字段','重复帧','截断帧']) {
  test('T12 已打断后收到'+kind+'只记未决，不取得迟到拒收证据',options,async t=>{
    const lane=await stopping(t),{peer,frame}=lane
    const line=JSON.stringify(frame)+'\n'
    // 不更换已核实的原管道，分别验证协议边界、原生身份和结构化候选。
    if(kind==='错题')peer.send({...frame,case:'W17-'+randomBytes(8).toString('hex')})
    if(kind==='错误原生关联')peer.send({...frame,links:{...frame.links,turn:randomBytes(32).toString('hex')}})
    if(kind==='错列')peer.send({...frame,answer:{...frame.answer,columns:['姓名','电话','房间']}})
    if(kind==='多余字段')peer.send({...frame,approved:true})
    // 一个载荷里不能附上第二次响应，截断也不能凭 EOF 推断服务已接受。
    if(kind==='重复帧')peer.socket.write(line+line)
    if(kind==='截断帧')peer.socket.end(line.slice(0,-2))
    await unverified(lane)
  })
}

const changes={
  任职变权:'UPDATE org_posts SET permission=permission+1 WHERE scope IN (SELECT scope FROM queue_items)',
  冻结原工作:"UPDATE org_work SET state='paused',queueHold=0",
  新增审批:"UPDATE org_work SET approvalId='虚构待核对'",
  尝试未打断:"UPDATE queue_attempts SET state='running'",
  条目未打断:"UPDATE queue_items SET state='running'",
  原启动替换:"UPDATE queue_attempts SET startedAt='2000-01-01T00:00:00.000Z'",
  原计量替换:"UPDATE queue_calls SET reservedAt='2000-01-01T00:00:00.000Z'",
  工作输入替换:"UPDATE queue_items SET body='其他虚构任务'",
  伪造状态缺决定:"DELETE FROM queue_events WHERE label='已请求打断'",
  // 在持久化待核实的最后一步人为触发异常。整个结算事务必须回滚，然后仅由失联机制单独保留占用。
  结算写入失败:`CREATE TEMP TRIGGER stop_result BEFORE INSERT ON queue_events WHEN NEW.label='结果待核实'
    AND EXISTS(SELECT 1 FROM queue_events WHERE label='迟到回报未采纳') BEGIN SELECT RAISE(ABORT,'断点'); END`
}
for(const [name,sql] of Object.entries(changes)){
  test('T12 完整帧遇到'+name+'不登记已采信的原帧',options,async t=>{
    const lane=await stopping(t)
    // 全部故障只影响本例新建的单个虚构工作，首发授权和未决的业务动作均由正式处理器执行。
    lane.db.exec(sql)
    lane.peer.send(lane.frame)
    await unverified(lane)
  })
}

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import type {TestContext} from 'node:test'
import {recoverAuth} from '../desktop/authRecords'
import {AuthService} from '../desktop/authService'
import {InboxService} from '../desktop/inboxService'
import {OrganizationService} from '../desktop/organization'
import {reserveProject} from '../desktop/projectCodex'
import {atomic} from '../desktop/queueRecords'
import {recoverQueue} from '../desktop/queueSchedule'
import {isolateProject} from '../desktop/queueState'
import {Records} from '../desktop/records'
import {exportExample} from '../desktop/reviewChecks'
import {binding,initializeReview} from '../desktop/reviewRecords'
import {ReviewService} from '../desktop/reviewService'
import type {ActionKind,AuthDesk} from '../shared/auth'
import type {ReviewAction,ReviewAnswer,ReviewCommand,ReviewDesk} from '../shared/review'
import {decide,desk} from './authHarness'
import {seedDelivery,seedReview} from './reviewFixture'
import {reviewRepo} from './reviewRepo'

export {options} from './reviewRepo'

/** 从本人已经看过的原页生成一次决定，value 只用作退回意见或逐条核对号，方便原样重放与跨窗验证。 */
export function command(view:ReviewDesk,op:ReviewAction,value=''):ReviewCommand {
  const seen={target:view.target,stamp:view.stamp,requestId:randomUUID()}
  if (op==='return') return {...seen,op,reason:value}
  if (op!=='resolve') return {...seen,op}
  if (value!=='01'&&value!=='02') throw Error('需要指定原意见编号')
  return {...seen,op,item:value}
}

/** 只有已获确切回执的操作才交给下一步，不把空状态或调用错误解释为成功。 */
export function checked(answer:ReviewAnswer):ReviewDesk {
  assert.equal(answer.error,undefined)
  assert.ok(answer.desk)
  return answer.desk
}

/** 在同一服务内分别绑定两窗。只延后处理模拟调度回调，命令进程、文件写入和授权消耗均使用正式实现。 */
function connected(records:Records,repo:ReturnType<typeof reviewRepo>,scopeId:string) {
  const {db}=records,{home,input}=repo
  const primary=new OrganizationService(db,false,true,new InboxService(records))
  const companion=new OrganizationService(db,true,true)
  const windows=[primary,companion] as const
  // 主窗走原项目入口，副窗必须单独打开和选择。共用记录不共用核对号。
  assert.equal(primary.handle({op:'visit',targetId:scopeId,requestId:randomUUID()}).view?.scope.id,scopeId)
  const first=companion.handle({op:'open',requestId:randomUUID()}).view!.scope
  const next=companion.handle({op:'select',scopeId:first.id,revision:first.revision,targetId:scopeId,requestId:randomUUID()})
  assert.equal(next.view?.scope.id,scopeId)
  // 两类服务都使用本次进入标识，离开原项目时能同时撤销旧审批和复核页的提交资格。
  const starts:(()=>Promise<void>)[]=[]
  const owner=(id:string,side:boolean,leave?:boolean)=>windows[side?1:0].actionOwner(id,leave)
  const auth=new AuthService({db,home,owner,notify:()=>{},schedule:run=>starts.push(run)})
  const review=new ReviewService({db,home,git:input.git,owner,notify:id=>auth.changed(id)})
  return {auth,review,windows,starts}
}

/** 为每个用例提供写前双仓、新库、实际任务和两窗服务。原演练包首次建申请，专用包仅预留开发并等候提议。 */
export function exportHarness(t:TestContext,mode:'review'|'delivery'='review') {
  let pair:ReturnType<typeof connected>,records:Records
  /** 先停掉本例服务和连接，再由双仓夹具回收临时包，迟到的执行或读取不得落入新连接。 */
  function close() {
    pair?.review.close()
    pair?.auth.close()
    records?.db.close()
  }
  t.after(close)
  const repo=reviewRepo(t)
  // 复用同一份隔离目录与专用库类型；只有初次打开才造样，防止重开时重复生成用户决定。
  const open=()=>new Records(repo.base,{delivery:true,initialize:initializeReview})
  records=open()
  const delivery=mode==='delivery'
  const key=(delivery?seedDelivery:seedReview)(records.db,repo.home)
  const {scopeId,taskId,version}=key,target={scopeId,taskId,version}
  pair=connected(records,repo,scopeId)
  // 专用包先领取开发，再只读回查同一绑定。两种入口的任务归属不得由测试代码自行填充。
  const proposal=delivery?reserveProject({db:records.db,home:repo.home,key,auth:pair.auth,caseId:'W17-1234567890abcdef'}):undefined
  if (!delivery) pair.auth.seed(key)
  const source=binding(records.db,target)

  /** 仅重开本例的专用库，按原用途重登本连接并恢复，已受理动作和未完成回合均不得补发。 */
  function reopen() {
    close()
    records=open()
    if (delivery) isolateProject(records.db,'delivery')
    atomic(records.db,()=>recoverAuth(records.db))
    recoverQueue(records.db)
    pair=connected(records,repo,scopeId)
  }
  // 每次读取均使用当时的窗口绑定和服务，保留原始提交入口给过期、重送和无权场景。
  const send=(raw:unknown,secondary=false)=>pair.review.handle(raw,secondary)
  const read=async(secondary=false)=>checked(await send({op:'read',target,requestId:randomUUID()},secondary))
  /** 逐个按用户所见页面提交，只有成功取得当前回执才可继续，不用测试代码直接推进数据库状态。 */
  async function act(op:ReviewAction,value?:string,secondary=false) {
    const message=command(await read(secondary),op,value)
    const answer=await send(message,secondary)
    assert.equal(answer.requestId,message.requestId)
    return checked(answer)
  }
  /** 审批只读入口绑定实际开发步骤，不能凭整个交付任务的版本号直接取得新申请。 */
  const approval=()=>desk(pair.auth.handle({op:'read',target:key,requestId:randomUUID()}))
  /** 指定后续操作必须通过原步骤提出新申请。不会在预览时替用户答复。 */
  function propose(kind:ActionKind) {
    return desk(pair.auth.handle({op:'propose',requestId:randomUUID(),target:key,kind,stamp:approval().stamp}))
  }
  /** 只消费本次已看到的批准申请。等待真实异步执行及回执持久化，不能因“已批准”而断言结果。 */
  async function execute(view:AuthDesk) {
    const pending=desk(pair.auth.handle(decide(view))).entries.at(-1)!
    assert.equal(pending.state,'approved')
    assert.equal(pair.starts.length,1)
    await pair.starts.shift()!()
    const result=approval()
    const received=result.entries.at(-1)!
    assert.equal(received.approvalId,pending.approvalId)
    assert.equal(received.state,'succeeded')
    assert.ok(received.receiptId&&received.started)
    return result
  }
  /** 在同一个开发步骤独立批准交换列与固定首行检查；命令成功必须同时有真实启动和确切退出码。 */
  async function approve() {
    await execute(approval())
    const complete=await execute(propose('command'))
    const command=complete.entries.at(-1)!
    assert.deepEqual([command.exitCode,command.output],[0,'字段顺序正确'])
    return complete
  }
  /** 从空白样本推进至本人可决定的首版，尚未退回或验收。 */
  async function v1() {
    await approve()
    await act('prepare')
    await act('handoff')
    return act('submit')
  }
  /** 退回同一任务后由虚构用户单独提供第二版用例，只准备本版输入，不预先运行测试。 */
  async function v2() {
    await v1()
    await act('return','请逐项核对。')
    writeFileSync(repo.extra,exportExample,{flag:'wx'})
    return act('prepare')
  }
  // 交接必须每次重取当前窗口持有的身份。旧服务或重开前的对象不能替新窗口签发本次核对号。
  const owner=(id:string,secondary=false)=>pair.windows[secondary?1:0].actionOwner(id)
  return {...repo,repo,git:repo.input.git,key,target,source,proposal,owner,reopen,read,send,act,approval,propose,execute,approve,v1,v2,
    get db(){return records.db},get records(){return records},get windows(){return pair.windows},
    get auth(){return pair.auth},get review(){return pair.review}}
}

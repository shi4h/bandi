import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test,type TestContext} from 'node:test'
import {readAuthContext,verifyAuthHistory,type AuthKey} from '../desktop/authContext'
import {initializeOrg,scopeOf} from '../desktop/orgRecords'
import {OrganizationService} from '../desktop/organization'
import {directory} from '../desktop/projectIndex'
import {meterView} from '../desktop/queueMeter'
import {atomic,itemOf} from '../desktop/queueRecords'
import {recoverQueue} from '../desktop/queueSchedule'
import {confirmAuthChange,dispatchAuth,increaseAuthBudget,recordAuthChange,seedAuth} from './authFixture'

/** 每例仅使用新建内存库与新建的三个虚构候选根。清理前核对临时父目录和原目录身份，不接触其他样本。 */
function fixture(t:TestContext,scenario:'template'|'login'='template'){
  const db=new DatabaseSync(':memory:')
  const parent=realpathSync.native(tmpdir()),home=mkdtempSync(join(parent,'bandi-auth-'))
  const identity=directory(home).identity
  t.after(()=>{
    db.close()
    assert.ok(dirname(home)===parent&&directory(home).identity===identity)
    rmSync(home,{recursive:true,maxRetries:3})
  })
  // 只在初始化时创建模拟组织所需的空入口，不读取用户资料或现有数据库。
  atomic(db,()=>{
    db.exec('CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
    initializeOrg(db,randomUUID())
  })
  for(const name of ['前端','服务','小程序'])mkdirSync(join(home,name))
  writeFileSync(join(home,'前端','导出模板.csv'),'姓名,电话,房间\n用户备注,保持,原样\n',{flag:'wx'})
  const key=seedAuth(db,home,scenario)
  /** 默认按事务外核验调用，允许测试显式替换某个目标，目录边界不能由窗口变更。 */
  const read=(patch:Partial<AuthKey>={})=>readAuthContext(db,home,{...key,...patch},true)
  const first=read()
  const service=new OrganizationService(db,false,true)
  const {scopeId}=key
  const enter=service.handle({op:'visit',targetId:scopeId,requestId:randomUUID()})
  assert.equal(enter.view?.scope.id,scopeId)
  /** 本轮模拟用户通过同一窗口提交，始终采用当前范围修订，权限变更不直接改数据库。 */
  function act(op:string,fields:object){
    const {revision}=scopeOf(db,scopeId)
    const answer=service.handle({op,scopeId,revision,requestId:randomUUID(),...fields})
    assert.equal(answer.error,undefined)
    return answer
  }
  return {db,home,key,first,read,service,act}
}

/** 模拟审批层设置待批标识的唯一动作，既不建立操作表，也不把它作为执行凭证。 */
function pending(db:DatabaseSync,{scopeId,stepId}:AuthKey){
  const marked=db.prepare(`UPDATE org_work SET approvalId=? WHERE scope=? AND id=?
    AND state='running' AND expired=0 AND approvalId IS NULL`).run(randomUUID(),scopeId,stepId)
  assert.equal(marked.changes,1)
}

test('AUTH-01 只有首版正在执行的实际步骤可申请，临时待批标识和增加次数均不改变归属',t=>{
  const {db,home,key,read,first}=fixture(t)
  const {scopeId,taskId}=key
  assert.deepEqual([first.scopeName,first.botName,first.taskTitle,first.stepTitle,first.engine],
    ['导出服务','小林','核对导出列顺序','调整导出模板','Codex'])
  assert.ok(first.root===join(home,'前端'))
  assert.equal(first.identity,directory(first.root).identity)
  assert.throws(()=>seedAuth(db,home),/空白演练库/)
  // 多个同名对象均不得代替当前项目、已确认任务、版本或尚未实际启动的下游工作。
  const child=db.prepare('SELECT child FROM org_work_edges WHERE scope=? AND parent=?').get(scopeId,key.stepId)
  assert.ok(child)
  for(const wrong of [{version:2},{scopeId:randomUUID()},{taskId:randomUUID()},{stepId:String(child.child)}])
    assert.throws(()=>read(wrong),/REVISION_CONFLICT/)
  assert.throws(()=>readAuthContext(db,join(home,'服务'),key,true),/SCOPE_DENIED/)
  // 预算可以增加，但既不消耗下一次调用也不生成许可。原任务仍只有独立模拟端的一次启动。
  increaseAuthBudget(db,key)
  assert.equal(itemOf(db,first.itemId).approvalId,null)
  assert.deepEqual(meterView(db,scopeId,taskId),{capacity:1,occupied:1,limit:2,used:1,held:0,revision:2})
  pending(db,key)
  assert.deepEqual(read(),first)
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,1)
})

test('AUTH-01 写事务只重查数据库，同名目录替换由事务外原件核验拒绝',t=>{
  const {db,home,key,read,first}=fixture(t)
  renameSync(first.root,join(home,'此前前端'))
  mkdirSync(first.root)
  // 即使原目录已移动，事务内也不做磁盘扫描。只通过数据库比较绝不能表示可以动手写入。
  atomic(db,()=>{
    assert.deepEqual(readAuthContext(db,home,key,false),first)
    assert.throws(()=>read(),/REVISION_CONFLICT/)
  })
  assert.throws(()=>read(),/SOURCE_CHANGED/)
  assert.throws(()=>verifyAuthHistory(db,home,first),/SOURCE_CHANGED/)
})

test('AUTH-01 运行中追加仅模拟短信和验证码五分钟，旧操作与依赖立即失效',t=>{
  const {db,key,first,read,home}=fixture(t,'login')
  pending(db,key)
  recordAuthChange(db,key)
  // 原队列尝试尚未取得停止证据，但工作已待核实。只判断队列 running 会错误沿用先前许可。
  const item=itemOf(db,first.itemId)
  assert.deepEqual([item.state,item.workState,item.expired],['running','unknown',1])
  assert.equal(db.prepare("SELECT count(*) AS n FROM org_work WHERE state='paused'").get()?.n,1)
  assert.throws(()=>read(),/REVISION_CONFLICT/)
  assert.equal(verifyAuthHistory(db,home,first),undefined)
  assert.throws(()=>readAuthContext(db,home,first,false),/REVISION_CONFLICT/)
})

test('AUTH-01 登录采用模拟短信，停止和接收分别核实，确认新版与增加额度均不授权或自动启动',t=>{
  const {db,key,first,read,home}=fixture(t,'login')
  const {scopeId,taskId}=key
  assert.deepEqual([first.scopeName,first.taskTitle,first.stepTitle],['A 商城','开发登录','开发登录表单'])
  pending(db,key)
  const draftId=recordAuthChange(db,key)
  // 补充记录只冻结原工作。独立模拟端尚未确认停止，原回合仍占用一次调用。
  assert.throws(()=>read(),/REVISION_CONFLICT/)
  assert.equal(meterView(db,scopeId,taskId).occupied,1)
  const next=confirmAuthChange(db,key,draftId)
  assert.equal(next.version,2)
  assert.notEqual(next.stepId,key.stepId)
  // 安全停止、模拟接收、新版采纳都有单独记录。这里没有通过验收，也没有获得操作授权。
  const events=db.prepare('SELECT kind FROM plan_events WHERE draftId=? ORDER BY rowid').all(draftId)
  assert.deepEqual(events.map(row=>row.kind),['recorded','stopped','received','included'])
  // 改版后原步骤退出活动队列。此夹具无审批表，按历史工作核对过期位，审批号清理由审批服务另测。
  const old=db.prepare('SELECT active,expired FROM org_work WHERE scope=? AND id=?').get(scopeId,first.stepId)
  assert.deepEqual([old?.active,old?.expired],[0,1])
  assert.throws(()=>itemOf(db,first.itemId),/SCOPE_DENIED/)
  assert.throws(()=>read(),/REVISION_CONFLICT/)
  assert.throws(()=>read(next),/REVISION_CONFLICT/)
  // 原额度耗尽时调度无效。为新版增加一次后仍需显式调度，不允许把业务决定当成写或命令许可。
  dispatchAuth(db,next)
  assert.throws(()=>read(next),/REVISION_CONFLICT/)
  increaseAuthBudget(db,next)
  assert.deepEqual(meterView(db,scopeId,taskId),{capacity:1,occupied:0,used:1,held:0,limit:2,revision:2})
  assert.throws(()=>read(next),/REVISION_CONFLICT/)
  // 显式调度产生新工作和新尝试，但保留原调用计数。即使同一执行者、同一目录也不得带入旧待批号。
  dispatchAuth(db,next)
  const current=read(next)
  assert.notEqual(current.attemptId,first.attemptId)
  assert.equal(itemOf(db,current.itemId).approvalId,null)
  assert.equal(meterView(db,scopeId,taskId).used,2)
  assert.throws(()=>verifyAuthHistory(db,home,first),/REVISION_CONFLICT/)
})

test('AUTH-01 换负责人不转交原申请，撤销原执行任职后即使仍有尝试也不得再授权',t=>{
  const {db,key,first,act,read,home}=fixture(t)
  pending(db,key)
  const view=act('appoint',{botName:'小陆',engine:'Codex',skills:['项目跟进']}).view!
  const lead={postId:view.posts.find(row=>row.name==='小陆')!.id,leadRevision:view.scope.leadRevision}
  const reviewId=act('leadReview',lead).reviewId
  act('leadChange',{...lead,reviewId})
  // 当前负责人不是执行者来源。仅切换项目联系人时，任务、动作及权限仍归小林。
  assert.deepEqual(read(),first)
  const target={postId:first.postId}
  act('remove',{target,reviewId:act('impact',{target}).reviewId})
  // 组织撤任的实际冻结依据是工作状态，独立于方案变更的过期位。原任职失效后历史也不可读。
  assert.equal(itemOf(db,first.itemId).workState,'unknown')
  assert.throws(()=>read(),/REVISION_CONFLICT/)
  assert.throws(()=>verifyAuthHistory(db,home,first),/SCOPE_DENIED/)
})

for(const loss of ['移除目录','收回授权','改执行配置']){
  test('AUTH-01 '+loss+'均不能继续使用原工作配置',t=>{
    const {db,key,first,act,read,home}=fixture(t)
    pending(db,key)
    const {resourceId,postId}=first
    if(loss==='移除目录'){
      const target={resourceId}
      act('remove',{target,reviewId:act('impact',{target}).reviewId})
    }else{
      // 保留目录只改变引擎时，队列仍可能运行，必须检查授权版本和执行配置。
      const config=loss==='收回授权'?{engine:'Codex',resources:[]}:{engine:'Antigravity',resources:[resourceId]}
      act('configure',{postId,skills:['项目跟进'],...config})
    }
    assert.throws(()=>read(),/REVISION_CONFLICT|SCOPE_DENIED/)
    assert.throws(()=>verifyAuthHistory(db,home,first),/SCOPE_DENIED/)
  })
}

test('AUTH-01 排队请求停止后即使工作卡仍显示运行也不能答复，服务重开后不能补发',t=>{
  const {db,service,read,first,home}=fixture(t)
  const list=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'list'}}).queue!.view
  const {itemId,token}=list.groups[0].rows.find(row=>row.itemId===first.itemId)!
  const stopped=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'act',itemId,token,action:'stop'}})
  assert.equal(stopped.error,undefined)
  assert.throws(()=>read(),/REVISION_CONFLICT/)
  // 重启并不说明客户端已经结束。队列占位仍在，缺少正在执行的确证则禁止操作。
  recoverQueue(db)
  assert.equal(itemOf(db,itemId).state,'unknown')
  assert.throws(()=>read(),/REVISION_CONFLICT/)
  // 仍可核对原版回执，不能拿原印记搭配新回合或其他目录历史。
  assert.equal(verifyAuthHistory(db,home,JSON.parse(JSON.stringify(first))),undefined)
  for(const field of ['turnId','threadId','attemptId','resourceId','postId','stamp']){
    assert.throws(()=>verifyAuthHistory(db,home,{...first,[field]:randomUUID()}),/SCOPE_DENIED/)
  }
})

test('AUTH-01 模拟完成后释放占用，仍能查原回执，不能续批或自动追加调用',t=>{
  const {db,service,read,first,home}=fixture(t)
  const list=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'list'}}).queue!.view
  const {itemId,token}=list.groups[0].rows.find(row=>row.itemId===first.itemId)!
  // 本机模拟端只结束原尝试。后续核验需要已结束的计量凭证，不能错误要求原调用继续占位。
  const reply=service.handle({op:'queue',requestId:randomUUID(),command:{kind:'sample',itemId,token,signal:'done'}})
  assert.equal(reply.error,undefined)
  assert.equal(itemOf(db,itemId).state,'done')
  assert.equal(meterView(db,first.scopeId,first.taskId).occupied,0)
  // 历史核验通过不等于执行许可。额度已耗尽，下游也没有获得第二次调用。
  assert.equal(verifyAuthHistory(db,home,first),undefined)
  assert.throws(()=>read(),/REVISION_CONFLICT/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM queue_attempts').get()?.n,1)
})

test('AUTH-01 核验拒绝错回合、错会话、空启动凭证、多根和失效标记',t=>{
  const {db,key,first,read,home}=fixture(t)
  // 仅在隔离库事务中模拟单项证据不完整。每次回滚到真实的模拟启动状态，避免多个拒绝条件互相掩盖。
  const corrupt=[
    "UPDATE queue_attempts SET turnId='虚构错回合'",
    "UPDATE plan_sample_attempts SET threadId='虚构错线程'",
    "UPDATE queue_calls SET sessionId='虚构错会话'",
    "UPDATE queue_attempts SET startedAt=NULL",
    "UPDATE queue_calls SET state='held'",
    "UPDATE org_work SET expired=1 WHERE state='running'",
    "INSERT INTO org_work_resources SELECT scope,'另一根',id FROM org_work WHERE state='running'"
  ]
  for(const statement of corrupt){
    db.exec('BEGIN IMMEDIATE')
    try{
      db.exec(statement)
      assert.throws(()=>readAuthContext(db,home,key,false),/REVISION_CONFLICT/)
    }finally{db.exec('ROLLBACK')}
  }
  assert.deepEqual(read(),first)
})

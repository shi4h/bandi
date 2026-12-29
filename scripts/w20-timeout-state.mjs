import assert from 'node:assert/strict'
import {isDeepStrictEqual as equal} from 'node:util'
import {endedWhilePending,pendingObserver} from './w20-pending-exit-state.mjs'

/** 单题按原管道交换，不改变任何超时。跟踪起点是交出真实候选前，直到等决定的读取遇到原服务关闭。 */
export function trackDeadline({project,build,control}){
  let begin,offered=false
  const original=pendingObserver(control,build)
  const observer={write:original.write,async read(){
    const frame=await original.read()
    if(frame.answer)begin=performance.now()
    return frame
  }}
  // 业务已结算、其他位置断管、105 秒控制器报错均不是本例。立即转为不可通过的零值，避免 UI 处理期间产生未处理拒绝。
  const closed=project.run(observer,build).then(()=>0,error=>{
    if(!offered||!endedWhilePending(error))return 0
    return Math.floor(performance.now()-begin)
  })
  /** 只认获得本次实际待批通知的原尝试。提议前已失败则终止，不能再等或另开题。 */
  async function received(){
    const id=await Promise.race([project.offered,closed.then(()=>{throw Error('NO_OFFER')})])
    assert.ok(!offered&&Number.isFinite(begin))
    const origin=original.offered(id)
    offered=true
    return origin
  }
  return {closed,received}
}

/** 仅通过原审批入口各送一次不支持的意图，不给地址、程序、参数或有效操作凭据。主进程在格式核验处即应拒绝。 */
export async function blockedIntent(page,key,op){
  assert.ok(op==='send'||op==='execute')
  const result=await page.evaluate(async({target,op})=>{
    const reply=await window.actionApproval({op,engine:'Codex',target,requestId:crypto.randomUUID()})
    return reply?.requestId===''&&reply.error==='INVALID_REQUEST'&&Object.keys(reply).length===2
  },{target:key,op})
  assert.equal(result,true)
  return 'INVALID_REQUEST'
}

/** 先由原账本和当前印记确认同一申请已经作废。只重放旧页的拒绝意图，绝不批准、执行或发出真实拒绝回执。 */
export async function staleDenial(page,{key,original,current,expired}){
  assert.ok(expired===true&&current.approvalId===original.approvalId&&original.stamp!==current.stamp)
  const result=await page.evaluate(async({target,stamp,approvalId})=>{
    const requestId=crypto.randomUUID()
    const reply=await window.actionApproval({op:'decide',requestId,target,stamp,approvalId,allow:false,reason:''})
    return reply?.requestId===requestId&&reply.error==='REVISION_CONFLICT'&&Object.keys(reply).length===2
  },{target:key,...original})
  assert.equal(result,true)
  return 'REVISION_CONFLICT'
}

/** 仅在本批实装主进程读取新库，关联原开发尝试、已占用的调用和唯一提前断管事件。只回传摘要与相对毫秒。 */
export function lostLedger({app},{profile,database,key,attempt,approvalId}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
     database!==join(profile,'bandi-p3-review.sqlite'))throw Error('WRONG_SCOPE')
  // 外层在每次读取前后核对文件号。打开前也要排除重定向及多链接，不从系统默认位置选库。
  const {lstatSync,realpathSync}=process.getBuiltinModule('node:fs')
  const stat=lstatSync(database)
  if(!stat.isFile()||stat.nlink!==1||realpathSync.native(database)!==database)throw Error('WRONG_FILE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    const {scopeId,taskId,version,stepId}=key
    // 失联冻结与 auth_drop 在同一事务完成，标记仍指向作废的原号。原先按主动重读移除标记判断，会误拒原触发器。
    const rows=db.prepare("SELECT t.basis,t.createdAt,t.expiresAt,t.finishedAt,t.reason,t.state,q.id,q.lane,q.approvalId,"+
      "a.threadId,a.turnId,a.startedAt,c.reservedAt,e.at lostAt FROM auth_actions t "+
      "JOIN queue_attempts a ON a.id=t.attemptId AND a.state='unknown' AND a.startedAt IS NOT NULL AND a.endedAt IS NULL "+
      "JOIN queue_live q ON q.id=a.itemId AND q.scope=t.scope AND q.taskId=t.taskId AND q.step=t.step AND q.attemptId=a.id "+
      "AND q.state='unknown' AND q.workState='unknown' AND q.queueHold=1 AND q.expired=1 "+
      "JOIN queue_calls c ON c.attemptId=a.id AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane AND c.state='started' "+
      "JOIN plan_sample_attempts p ON p.scope=q.scope AND p.taskId=q.taskId AND p.step=q.step AND p.version=t.version "+
      "AND p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId "+
      "JOIN queue_events e ON e.itemId=q.id AND e.attemptId=a.id AND e.label='提议通道失联' "+
      "WHERE t.id=? AND t.scope=? AND t.taskId=? AND t.version=? AND t.step=? AND t.attemptId=? AND t.originalId IS NULL "+
      "AND json_extract(t.spec,'$.kind')='write' AND t.decidedAt IS NULL AND t.consumedAt IS NULL")
      .all(approvalId,scopeId,taskId,version,stepId,attempt)
    if(rows.length!==1||version!==1)throw Error('WRONG_ATTEMPT')
    const [row]=rows,expired=row.state==='expired'
    // 原期限必须仍在未来。重开、时钟回拨、无权和来源变化等其他状态不能以时间接近冒充等待超时。
    if(!expired||row.approvalId!==approvalId||row.reason!=='步骤或授权已变化，请重新核对。'||!row.finishedAt)
      throw Error('WRONG_INVALIDATION')
    const start=Date.parse(row.createdAt),due=Date.parse(row.expiresAt),loss=Date.parse(row.lostAt)
    const end=Date.parse(row.finishedAt)
    // 仅接受原失联事务的有效期内作废。重开作废或稍后由主动读取触发的失效不具备此项资格。
    if(Math.abs(loss-end)>50)throw Error('WRONG_TIME')
    if(!(start<loss&&loss<due&&due-start===600000&&Date.now()<due&&(!expired||end>=start&&end<due)))throw Error('WRONG_TIME')
    // 一个调用、一份原稿和两步工作。下游不得实际开始，也没有任何决定、执行回执、个人问答或模拟事件。
    const n=name=>db.prepare('SELECT count(*) n FROM '+name).get().n
    if(['auth_actions','queue_calls','queue_attempts','plan_sample_attempts','plan_versions','lead_tasks','review_tasks']
      .some(name=>n(name)!==1)||n('org_work')!==2||n('queue_items')!==2)throw Error('EXTRA_ATTEMPT')
    if(['auth_decisions','auth_results','review_versions','organization_answers','attempts','chat_history','personal_memory','task_runs']
      .some(n)||db.prepare("SELECT 1 FROM queue_events WHERE label LIKE '模拟%'").get())throw Error('EXTRA_EFFECT')
    if(!db.prepare("SELECT 1 FROM queue_live WHERE scope=? AND taskId=? AND step<>? AND attemptId IS NULL "+
      "AND state='paused' AND workState='paused'").get(scopeId,taskId,stepId))throw Error('WRONG_DEPENDENCY')
    // 顺序与 pendingLedger 的首窗身份相同，关掉通道不能通过替换同名任务、版、执行线程或许可伪造失效。
    const identity=[scopeId,taskId,version,stepId,approvalId,attempt,row.basis,row.createdAt,row.expiresAt,
      row.id,row.lane,row.threadId,row.turnId,row.startedAt,row.reservedAt]
    const mark=process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(identity)).digest('hex')
    return {mark,expired,loss:loss-start,end:expired?end-start:null}
  }finally{db.close()}
}

/** 失联后每次只读，逐次与首窗原件和第一次失效时点核对。任何领取、补发或失效记录被重写均失败。 */
export async function loss(work,final=false){
  const {ui:{app,profile,database},key,check,origin,original}=work
  check()
  const row=await app.evaluate(lostLedger,{profile,database,key,attempt:origin.attempt,approvalId:original.approvalId})
  check()
  assert.ok(row.mark===work.mark&&(!final||row.expired))
  if(work.firstLoss)assert.ok(row.loss===work.firstLoss.loss)
  else work.firstLoss=row
  // 第一次读时若服务已经作废原申请，后续仍不能重复写入新的失效时间。
  if(work.expiry)assert.ok(equal(row,work.expiry))
  if(row.expired)work.expiry=row
  return row
}

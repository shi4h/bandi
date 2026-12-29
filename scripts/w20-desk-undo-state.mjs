import assert from 'node:assert/strict'
import {isDeepStrictEqual as equal} from 'node:util'
import {after,prior,snapshot} from './auth-proof.mjs'

/** 只在当前实装进程核实原尝试。数据库路径、工作目录、库身份先核准，再在同一个只读快照关联许可、回执与占用。 */
export function undoLedger({app},{profile,database,key,attempt,approvalId}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('WRONG_SCOPE')
  // 外层已固定首窗的物理身份。只读连接拒绝链接、默认数据库和跨目录重定向。
  const {lstatSync,realpathSync}=process.getBuiltinModule('node:fs')
  const stat=lstatSync(database)
  if(!stat.isFile()||stat.nlink!==1||realpathSync.native(database)!==database)throw Error('WRONG_FILE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
       db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 仍用原提议的首版、首步、执行线程及唯一占用。脚本不能重建一个同名开发或用模拟事件补齐结果。
    const {scopeId,taskId,version,stepId}=key
    const row=db.prepare(`SELECT w.basis,w.createdAt,w.expiresAt,w.receiptId,w.finishedAt,
      q.id,q.lane,q.state item,q.workState,q.queueHold,q.approvalId,q.expired,
      a.threadId,a.turnId,a.startedAt,a.endedAt,a.state running,c.state used,c.reservedAt,
      u.id undoId,u.state decision,u.createdAt issued,u.decidedAt,u.consumedAt,u.finishedAt ended,u.reason,
      u.receiptId undoReceipt,u.originalReceipt,u.proved,e.at lost
      FROM auth_evidence w JOIN auth_evidence u ON u.originalId=w.id AND u.attemptId=w.attemptId
      AND u.scope=w.scope AND u.taskId=w.taskId AND u.step=w.step AND u.version=w.version AND u.seq>w.seq
      JOIN queue_attempts a ON a.id=w.attemptId AND a.startedAt IS NOT NULL
      JOIN queue_live q ON q.id=a.itemId AND q.scope=w.scope AND q.taskId=w.taskId AND q.step=w.step AND q.attemptId=a.id
      JOIN queue_calls c ON c.attemptId=a.id AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane
      JOIN plan_sample_attempts p ON p.scope=q.scope AND p.taskId=q.taskId AND p.step=q.step AND p.version=w.version
        AND p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId
      JOIN auth_decisions d ON d.action=w.id AND d.at=w.decidedAt AND d.choice='allow'
      JOIN auth_decisions r ON r.action=u.id AND r.at=u.createdAt AND r.choice='propose'
      LEFT JOIN queue_events e ON e.itemId=q.id AND e.attemptId=a.id AND e.label='提议通道失联'
      WHERE w.id=? AND w.scope=? AND w.taskId=? AND w.version=? AND w.step=? AND w.attemptId=?
        AND w.originalId IS NULL AND w.state='succeeded' AND w.proved=1 AND w.consumedAt IS NOT NULL
        AND json_extract(w.spec,'$.kind')='write' AND json_extract(u.spec,'$.kind')='undo'
        AND json_extract(u.spec,'$.version')=json_extract(w.result,'$.version')
        AND json_extract(u.spec,'$.before')=json_extract(w.spec,'$.after')
        AND json_extract(u.spec,'$.after')=json_extract(w.spec,'$.before')`)
      .all(approvalId,scopeId,taskId,version,stepId,attempt)
    if(row.length!==1||version!==1)throw Error('WRONG_ATTEMPT')
    const [r]=row
    // 操作允许只有一次提议、一次写入批准、至多一次独立决定。未决期间不能冻结成“已拒绝”，也不能领取后丢回执。
    const n=name=>db.prepare('SELECT count(*) n FROM '+name).get().n
    const choices=db.prepare("SELECT choice FROM auth_decisions WHERE action=? AND at=? AND choice IN ('allow','deny')")
      .all(r.undoId,r.decidedAt)
    if(choices.length>1||n('auth_decisions')!==2+choices.length||n('auth_results')!==1+Number(!!r.undoReceipt))
      throw Error('WRONG_DECISION')
    // 保留一份原工作和未启动的复核项，不把未发生的命令、额外问答或重发藏在汇总里。
    if(['queue_calls','queue_attempts','plan_sample_attempts','plan_versions','lead_tasks','review_tasks'].some(name=>n(name)!==1)||
      n('auth_actions')!==2||n('org_work')!==2||n('queue_items')!==2||
      ['review_versions','organization_answers','attempts','chat_history','personal_memory','task_runs'].some(n)||
      db.prepare("SELECT 1 FROM queue_events WHERE label LIKE '模拟%'").get())throw Error('EXTRA_EFFECT')
    if(!db.prepare("SELECT 1 FROM queue_live WHERE scope=? AND taskId=? AND step<>? AND attemptId IS NULL "+
      "AND state=? AND workState=?").get(scopeId,taskId,stepId,r.item==='running'?'queued':'paused',
      r.item==='running'?'waiting':'paused'))throw Error('WRONG_DEPENDENCY')
    // 延用原首窗签名次序。只回传布尔、状态和进程内比对摘要，签名不进入本次输出。
    const hash=value=>process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex')
    const mark=hash([scopeId,taskId,version,stepId,approvalId,attempt,r.basis,r.createdAt,r.expiresAt,
      r.id,r.lane,r.threadId,r.turnId,r.startedAt,r.reservedAt])
    if(!(r.receiptId&&r.finishedAt<=r.issued&&Date.parse(r.issued)<=Date.now()&&Date.now()<Date.parse(r.expiresAt)))
      throw Error('WRONG_TIME')
    // 正向回执、反向申请与终态均须有明确时间线。非预览失联、过期或临时授权故障不得冒充已核实的反例。
    const fault=r.lost!==null
    if(fault&&!(r.reason==='步骤或授权已变化，请重新核对。'&&r.issued<=r.lost&&
      Math.abs(Date.parse(r.lost)-Date.parse(r.ended))<=50&&Date.parse(r.lost)-Date.parse(r.issued)<10000))
      throw Error('WRONG_LOSS')
    return {mark,reverse:hash([r.receiptId,r.undoId,r.issued]),fault,choice:choices[0]?.choice??null,
      decision:r.decision,item:r.item,running:r.running,work:r.workState,used:r.used,hold:r.queueHold,
      // 失联冻结保留原挂接号，作废的是决定资格。不能据仍有挂接号误报成可审批，也不能漏掉错挂的失效申请。
      attached:r.approvalId===r.undoId,detached:r.approvalId===null,expired:r.expired,ended:!!r.endedAt,answered:!!r.decidedAt,
      final:!!r.ended,claimed:!!r.consumedAt,receipt:!!r.undoReceipt,
      linked:!!r.proved&&r.originalReceipt===r.receiptId&&r.undoReceipt!==r.receiptId}
  }finally{db.close()}
}

/** 区分预览失联、有效预览、已批准撤销和拒绝撤销。已停止占用已释放，工作卡自身暂停不等于仍有运行名额。 */
export function checkLedger(row,state){
  assert.ok(['pending','expired','denied','succeeded'].includes(state))
  const pending=state==='pending',fault=state==='expired',approved=state==='succeeded',stopped=!pending&&!fault
  const item=fault?'unknown':pending?'running':'stopped'
  const {mark,reverse,...facts}=row
  assert.ok([mark,reverse].every(id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id)))
  // 队列的 queueHold 限制步骤再派发。成功结束的判断必须看原尝试结束和同笔计量已结清。
  assert.ok(equal(facts,{fault,choice:stopped?(approved?'allow':'deny'):null,decision:state,item,running:item,
    work:stopped?'paused':item,used:stopped?'ended':'started',hold:Number(!pending),attached:!stopped,detached:stopped,
    expired:Number(fault),ended:stopped,answered:stopped,final:!pending,claimed:approved,receipt:approved,linked:approved}))
  return reverse
}

/** 回读原审批与对应操作决策，交叉验证独立宿主的实际写入计数和两份文件。回读只在静置取图之后发生。 */
export async function audit(work,state){
  const {ui,ui:{profile,database,app},origin,key,original,check}=work
  const approved=state==='succeeded',declined=state==='denied'
  check()
  const row=await app.evaluate(undoLedger,{profile,database,key,attempt:origin.attempt,approvalId:original.approvalId})
  check()
  const reverse=checkLedger(row,state)
  assert.ok(row.mark===work.mark&&(!work.reverse||work.reverse===reverse))
  work.reverse=reverse
  // 收件必须与所见原申请对应。仪表盘上的一次写入不计为一次撤销，拒绝分支没有反向回执。
  const data=await snapshot(ui,approved?prior:after,1+Number(approved),0,true)
  const labels={succeeded:'成功',denied:'已拒绝',expired:'已失效',pending:'待授权'}
  assert.ok(equal(data.动作.map(row=>[row.类型,row.状态]),[['写入','成功'],['撤销',labels[state]]]))
  assert.ok(equal([data.允许,data.拒绝,data.已领取,data.回执],[1+Number(approved),Number(declined),1+Number(approved),1+Number(approved)]))
  assert.ok(data.用户原备注保留&&data.后端约定未变)
  check()
}

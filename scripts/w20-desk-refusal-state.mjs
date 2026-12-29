import assert from 'node:assert/strict'
import {isDeepStrictEqual as equal} from 'node:util'
import {after,prior,snapshot,settledSnapshot} from './auth-proof.mjs'

/** 限本轮主进程和首窗原库，只读关联原提议、同一次拒绝、待批申请及实际结果。仅摘要和固定状态离开进程。 */
export function refusalLedger({app},{profile,database,key,origin,proof}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
     database!==join(profile,'bandi-p3-review.sqlite'))throw Error('WRONG_SCOPE')
  // 外层守卫已绑定首启文件号。开库前再拒绝换链、硬链接和不确定路径。
  const {lstatSync,realpathSync}=process.getBuiltinModule('node:fs')
  const file=lstatSync(database)
  if(!file.isFile()||file.nlink!==1||realpathSync.native(database)!==database)throw Error('WRONG_FILE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    const {scopeId,taskId,version,stepId}=key
    const {next,pending,reason}=proof
    const n=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    // 只认一个原执行者、一个真实回合和一个计量。已有独立复核、补发或者额外动作不是本例。
    if(['queue_calls','queue_attempts','plan_sample_attempts','plan_versions','lead_tasks','review_tasks'].some(name=>n(name)!==1)||
      n('auth_actions')!==2+Number(!!next)||n('org_work')!==2||n('queue_items')!==2||
      ['review_versions','organization_answers','attempts','chat_history','personal_memory','task_runs'].some(n)||
      db.prepare("SELECT 1 FROM queue_events WHERE label LIKE '模拟%' OR label='提议通道失联'").get())throw Error('EXTRA_EFFECT')
    const q=db.prepare(`SELECT i.id,i.lane,i.state,i.workState,i.approvalId,i.expired,a.threadId,a.turnId,
      a.startedAt,a.endedAt,a.state actual,c.state used,c.reservedAt FROM queue_live i
      JOIN queue_attempts a ON a.id=i.attemptId AND a.itemId=i.id AND a.startedAt IS NOT NULL
      JOIN queue_calls c ON c.attemptId=a.id AND c.scope=i.scope AND c.taskId=i.taskId AND c.sessionId=i.lane
      JOIN plan_sample_attempts p ON p.scope=i.scope AND p.taskId=i.taskId AND p.step=i.step AND p.version=?
        AND p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId
      WHERE i.scope=? AND i.taskId=? AND i.step=? AND i.attemptId=?`).get(version,scopeId,taskId,stepId,origin.attempt)
    if(!q||version!==1||q.expired!==0||q.actual!==q.state)throw Error('WRONG_ATTEMPT')
    // 所有后续动作须绑定同一项已写后的版本，重提命令与首条命令规则相同，撤销只能恢复原完整后态。
    const rows=db.prepare(`SELECT id,basis,createdAt,expiresAt,decidedAt,consumedAt,finishedAt,reason,receiptId,proved,
      originalReceipt,originalId,state,json_extract(spec,'$.kind') kind,json_extract(spec,'$.before') prior,
      json_extract(spec,'$.after') expected,json_extract(spec,'$.version') version,json_extract(spec,'$.stamp') stamp,
      json_extract(result,'$.version') actual,json_extract(result,'$.exitCode') code FROM auth_evidence
      WHERE scope=? AND taskId=? AND version=? AND step=? AND attemptId=? ORDER BY seq`)
      .all(scopeId,taskId,version,stepId,origin.attempt)
    const [w,c,f]=rows
    if(rows.length!==n('auth_actions')||w?.id!==origin.first||c?.id!==origin.command||
      w.kind!=='write'||w.originalId!==null||!w.proved||!w.receiptId||w.state!=='succeeded'||!w.consumedAt||
      c.kind!=='command'||c.state!=='denied'||c.reason!==reason||c.consumedAt||c.receiptId||c.finishedAt!==c.decidedAt||
      !(w.finishedAt<=c.createdAt&&c.createdAt<=c.decidedAt))throw Error('WRONG_DENIAL')
    // 关联原操作的版本、完整文件摘要和 600 秒有效期逐份核实。原拒绝仍是终态，不能被新申请覆盖。
    if(rows.some(r=>Date.parse(r.expiresAt)-Date.parse(r.createdAt)!==600000)||
      rows.slice(1).some(r=>r.originalId!==w.id||r.prior!==w.expected||r.version!==w.actual))throw Error('WRONG_VERSION')
    if(next&&(!f||f.id!==origin.follow||f.kind!==next||f.createdAt!==c.decidedAt||
      (next==='command'?f.stamp!==c.stamp:f.expected!==w.prior)))throw Error('WRONG_FOLLOW')
    // 同一次拒绝意图同时生成后续待批，不能再冒出一次提议。只有新号明确批准才能领取并关联另一独立回执。
    const used=!!next&&!pending
    const decision=(r,choice,at)=>db.prepare('SELECT reason FROM auth_decisions WHERE action=? AND choice=? AND at=?')
      .get(r.id,choice,at)?.reason
    if(n('auth_decisions')!==3+Number(used)||n('auth_results')!==1+Number(used)||
      decision(w,'allow',w.decidedAt)!==''||decision(c,'propose',c.createdAt)!==''||
      decision(c,'deny',c.decidedAt)!==reason)throw Error('WRONG_DECISIONS')
    if(pending&&(!f||f.state!=='pending'||f.decidedAt||f.consumedAt||f.receiptId||f.finishedAt||
      q.approvalId!==f.id))throw Error('AUTO_APPROVAL')
    if(used&&(!f.proved||f.state!=='succeeded'||!f.receiptId||f.receiptId===w.receiptId||f.originalReceipt!==w.receiptId||
      decision(f,'allow',f.decidedAt)!==''||!(f.createdAt<=f.decidedAt&&f.decidedAt<=f.consumedAt&&f.consumedAt<=f.finishedAt)||
      f.code!==(next==='command'?0:null)))throw Error('WRONG_RECEIPT')
    // 命令仅限本次规范退出。停止与未决均不能用作完成，成功后也不能自动领取下游。
    const state=pending?'running':next==='command'?'done':'stopped'
    if(q.state!==state||q.workState!==(state==='stopped'?'paused':state)||q.used!==(pending?'started':'ended')||
      !!q.endedAt===pending||!pending&&q.approvalId!==null)throw Error('WRONG_END')
    if(!db.prepare('SELECT 1 FROM queue_live WHERE scope=? AND taskId=? AND step<>? AND attemptId IS NULL AND state=?')
      .get(scopeId,taskId,stepId,state==='stopped'?'paused':'queued'))throw Error('WRONG_DEPENDENCY')
    // 初次签名沿用原 pendingLedger 的顺序。原操作/拒绝/另批三项的身份只留内存，确认后逐次匹配。
    const hash=value=>process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex')
    const mark=hash([scopeId,taskId,version,stepId,w.id,origin.attempt,w.basis,w.createdAt,w.expiresAt,
      q.id,q.lane,q.threadId,q.turnId,q.startedAt,q.reservedAt])
    const link=hash([w.receiptId,c.id,c.basis,c.decidedAt,f?.id,f?.basis,f?.createdAt])
    return {mark,link,state}
  }finally{db.close()}
}

/** 对照服务账本、真实文件及宿主写入与检查器独立观察。命令成功只能用原回执已到的完成路径核验。 */
export async function auditRefusal(work,pending){
  const {ui,ui:{app,profile,database},origin,key,original,command,follow,reason,next,check}=work
  check()
  const row=await app.evaluate(refusalLedger,{profile,database,key,proof:{next,pending,reason},
    origin:{attempt:origin.attempt,first:original.approvalId,command:command.approvalId,follow:follow?.approvalId}})
  check()
  assert.ok(row.mark===work.mark&&(!work.link||work.link===row.link))
  work.link=row.link
  // 重提获准后测试正常退出只算一次。保留和撤销分支均不应有测试进程或下游实际开工。
  const undo=next==='undo'&&!pending,run=next==='command'&&!pending
  const data=run?await settledSnapshot(ui):await snapshot(ui,undo?prior:after,1+Number(undo),0,true)
  const states=[['写入','成功'],['测试','已拒绝']]
  if(next)states.push([next==='undo'?'撤销':'测试',pending?'待授权':'成功'])
  assert.ok(equal(data.动作.map(r=>[r.类型,r.状态]),states))
  const effects=1+Number(undo||run)
  assert.ok(equal([data.允许,data.拒绝,data.已领取,data.回执],[effects,1,effects,effects]))
  assert.ok(data.用户原备注保留&&data.后端约定未变)
  check()
}

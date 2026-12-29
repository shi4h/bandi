import assert from 'node:assert/strict'
import {isDeepStrictEqual as equal} from 'node:util'

/** 在原双仓控制器旁只读记录投递进度。审批未决定时不会收到结算帧，不能用退出事件推断真实收件或项目完成。 */
export function pendingObserver(control,build){
  let phase='begin',question,attempt,frames=0,bytes=0
  /** 只转发原服务握手、预留与进度确认。任何复核、额外投递或重发都会中止。 */
  function write(row){
    if(phase==='begin'){
      assert.ok(equal(row,{begin:true,build}))
      phase='case'
    }else if(phase==='reserved'){
      assert.ok(equal(Object.keys(row),['reserved'])&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.reserved))
      attempt=row.reserved
      phase='permit'
    }else if(phase==='allowed'){
      assert.ok(equal(row,{permitted:true}))
      phase='proposal'
    }else{
      assert.ok(phase==='progress'&&equal(row,{seq:frames,tracking:true}))
      phase='proposal'
    }
    control.write(row)
  }
  /** 原服务负责逐字段核对题号、预留、许可和候选。这里只有最后一次已观察的累计字节，不存正文、认证或原生标识。 */
  async function read(){
    assert.ok(['case','permit','proposal'].includes(phase))
    const row=await control.read()
    if(phase==='case'){
      assert.ok(typeof row.case==='string'&&/^W17-[0-9a-f]{16}$/.test(row.case))
      question=row.case
      phase='reserved'
    }else{
      assert.ok(row.case===question&&row.attemptId===attempt)
      if(phase==='permit'){
        assert.ok(row.links&&!row.answer&&!row.progress)
        phase='allowed'
      }else if(row.progress){
        // 只有收到本轮原服务确认才读取下一块，不能以最后一个控制帧推算完整回复用量。
        const p=row.progress
        assert.ok(!row.answer&&p.seq===frames+1&&p.seq<=32&&Number.isSafeInteger(p.bytes)&&p.bytes>bytes&&p.bytes<=4194304)
        frames=p.seq
        bytes=p.bytes
        phase='progress'
      }else{
        assert.ok(frames>0&&row.answer&&row.links)
        phase='offered'
      }
    }
    return row
  }
  /** 原应用已送达待批后才能取得本次尝试号和观测数字。控制器不处理原决定，不提供额外投递接口。 */
  function offered(id){
    assert.ok(id===question&&phase==='offered')
    phase='complete'
    return {attempt,frames,bytes}
  }
  return {write,read,offered}
}

/** 核对实际主窗退出清单，明确区分在途一次与待授权一项，清单只可有分类和数量，不得泄露本次未提交稿。 */
export function checkPrompt(prompt,marker){
  assert.ok(equal(prompt.buttons,['取消','仍然退出'])&&prompt.defaultId===0&&prompt.cancelId===0)
  assert.ok(prompt.message==='还有 1 个任务回合未结束或待核实，1 项操作待处理或待核实。')
  const details=prompt.detail.split('\n')
  for(const text of ['回合 · 已预留 0，运行中 1，停止中 0，待核实 0','操作 · 待授权 1，已批准待结果 0，待核实 0',
    '主窗口未保存 · 项目草稿 1','关闭后未保存的文字可能丢失。','退出会使未使用的许可失效。',
    '退出后工作不保证继续。重开时请先核对待核实结果，不会自动重跑。'])
    assert.equal(details.filter(value=>value===text).length,1)
  assert.ok(marker&&!JSON.stringify(prompt).includes(marker))
  assert.ok(!/无法核实|未能核实|未返回|尚未收到受理/.test(prompt.detail))
}

/** 原双仓通道要求有决定才结算。明确退出后仅允许正在等决定的原通道读到末尾，普通超时和其他阶段的异常都不算退出。 */
export function endedWhilePending(error){
  return error?.code==='ERR_ASSERTION'&&error.actual===false&&error.expected===true&&
    typeof error.stack==='string'&&/project-channel\.mjs:\d+:\d+/.test(error.stack)&&
    /decision .*w20-desk-project\.mjs:\d+:\d+/.test(error.stack)&&
    typeof error.message==='string'&&error.message.includes('!done&&typeof value')
}

/** 在本轮运行中的原主进程只读关联原申请、原回合、计划和调用占用。待审批与冷启分别验证，返回仅供内存比对的摘要。 */
export function pendingLedger({app},{profile,database,key,attempt,approvalId,cold}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('WRONG_SCOPE')
  // 控制器已固定首窗的物理身份，主进程仍在只读打开前独立排除换链、重定向与多链接。
  const {lstatSync,realpathSync}=process.getBuiltinModule('node:fs')
  const stat=lstatSync(database)
  if(!stat.isFile()||stat.nlink!==1||realpathSync.native(database)!==database)throw Error('WRONG_FILE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  const count=name=>db.prepare('SELECT count(*) n FROM '+name).get().n
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    const {scopeId,taskId,version,stepId}=key
    // 只允许一个首版、一个已开始且未结束的原回合，复核步骤无尝试。支付的调用不得因为关闭窗口被退还。
    const row=db.prepare("SELECT t.basis,t.createdAt,t.expiresAt,t.state,t.finishedAt,t.reason,q.id,q.approvalId,"+
      "q.lane,q.workState,q.state item,a.state running,a.threadId,a.turnId,a.startedAt,c.reservedAt "+
      "FROM auth_actions t JOIN queue_attempts a ON a.id=t.attemptId AND a.startedAt IS NOT NULL AND a.endedAt IS NULL "+
      "JOIN queue_live q ON q.id=a.itemId AND q.scope=t.scope AND q.attemptId=a.id AND q.taskId=t.taskId AND q.step=t.step "+
      "JOIN queue_calls c ON c.attemptId=a.id AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane AND c.state='started' "+
      "JOIN plan_sample_attempts p ON p.scope=q.scope AND p.taskId=q.taskId AND p.step=q.step AND p.version=t.version "+
      "AND p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId "+
      "WHERE t.id=? AND t.scope=? AND t.taskId=? AND t.version=? AND t.step=? AND t.attemptId=? AND t.originalId IS NULL "+
      "AND json_extract(t.spec,'$.kind')='write' AND t.decidedAt IS NULL AND t.consumedAt IS NULL")
      .get(approvalId,scopeId,taskId,version,stepId,attempt)
    const state=cold?'unknown':'running'
    if(version!==1||row?.item!==state||row.running!==state||row.workState!==state||
      row.state!==(cold?'expired':'pending')||row.approvalId!==(cold?null:approvalId))throw Error('WRONG_STATE')
    // 冷启必须是服务恢复造成的提前失效。时间边界、主动拒绝、申请撤销或在执行途中失联都不是本例。
    const now=Date.now(),end=cold?Date.parse(row.finishedAt):now
    if(!(Date.parse(row.createdAt)<=end&&end<=now&&now<Date.parse(row.expiresAt))||
      (cold?row.reason!=='服务已重开，请重新核对操作。':row.finishedAt!==null))throw Error('WRONG_EXPIRY')
    if(['auth_actions','queue_calls','queue_attempts','plan_sample_attempts','plan_versions','lead_tasks','review_tasks']
      .some(name=>count(name)!==1))throw Error('EXTRA_RUN')
    // 重开不能补写、补跑、补发、创建聊天或启动复核。未决调用仅在原尝试上保留。
    if(['auth_decisions','auth_results','review_versions','organization_answers','attempts','chat_history','personal_memory','task_runs']
      .some(count)||count('org_work')!==2||count('queue_items')!==2||
      db.prepare("SELECT 1 FROM queue_events WHERE label LIKE '模拟%'").get())throw Error('EXTRA_EFFECT')
    const identity=[scopeId,taskId,version,stepId,approvalId,attempt,row.basis,row.createdAt,row.expiresAt,
      row.id,row.lane,row.threadId,row.turnId,row.startedAt,row.reservedAt]
    return process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  }finally{db.close()}
}

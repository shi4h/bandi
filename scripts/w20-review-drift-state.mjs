/** 在原主进程中只读核对唯一双仓首版、二版、三笔尝试和原复核预留。返回计数与内存印记，不将编号、原文或路径写入档案。 */
export function driftState({app},{profile,database,review,stale}){
  const {join}=process.getBuiltinModule('node:path')
  const {lstatSync,realpathSync}=process.getBuiltinModule('node:fs')
  const {isDeepStrictEqual:same}=process.getBuiltinModule('node:util')
  const {createHash}=process.getBuiltinModule('node:crypto')
  // 只接受当前实装窗口已认领的本次库。冷启也必须按原目录用只读连接，不初始化或迁移。
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite')||
    typeof stale!=='boolean'||review.planVersion!==1||review.version!==2)throw Error('DRIFT_SCOPE')
  const file=lstatSync(database)
  if(!file.isFile()||file.nlink!==1||realpathSync.native(database)!==database)throw Error('DRIFT_DATABASE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true,allowExtension:false})
  const mark=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const count=table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n
  const key=[review.scopeId,review.taskId]

  /** 重新核对两版原件摘要和审核事件。只把版本状态归一到准备阶段，其余字段连同原 01 核对时间不得变化。 */
  function editions(){
    const task=db.prepare("SELECT * FROM review_tasks WHERE scope=? AND taskId=? AND planVersion=1 AND kind='export'").get(...key)
    if(!task||count('review_tasks')!==1||count('lead_tasks')!==1||count('review_versions')!==2)throw Error('DRIFT_TASK')
    const binding=JSON.parse(task.binding)
    if(task.stamp!==mark(binding)||binding.origin!=='project'||binding.developerPost!==review.developerId||
      binding.reviewerPost!==review.reviewerId||task.reviewer===task.developer)throw Error('DRIFT_BINDING')
    const rows=db.prepare('SELECT * FROM review_versions WHERE scope=? AND taskId=? AND planVersion=1 ORDER BY seq').all(...key)
    const [first,second]=rows
    if(rows.length!==2||first.version!==1||first.stage!=='returned'||second.version!==2||
      second.stage!==(stale?'stale':'ready'))throw Error('DRIFT_STAGE')
    // 旧版有退回决定，二版仅核 01 和补测。任何通过的会话、签收或部分落账的关联均不接受。
    for(const row of rows){
      const record=JSON.parse(row.record)
      if(record.stage!==row.stage||record.id!==row.id||record.version!==row.version||row.seal!==mark([binding,record])||
        record.session||record.attemptId||record.submittedAt||row.receiptId||row.attemptId)throw Error('DRIFT_RECEIPT')
    }
    const stored=JSON.parse(second.record),prior=JSON.parse(first.record)
    if(!prior.decidedAt||!prior.returnProof||stored.decidedAt||stored.test?.attemptId!==review.testId||
      second.testId!==review.testId||stored.stamp!==review.sourceStamp||stored.testStamp!==review.testStamp||
      !same(Object.keys(stored.resolved),['01'])||!stored.resolved['01'])throw Error('DRIFT_STAMP')
    const events=db.prepare('SELECT * FROM review_events ORDER BY rowid').all()
    // 不能把用户的另存登记为一次开发或补测，更不能学原正常路径把第二条意见也自动核销。
    const actions=events.map(row=>[row.edition,row.op,row.item])
    if(!same(actions,[[first.id,'prepare',null],[first.id,'return',null],[second.id,'prepare',null],
      [second.id,'resolve','01'],[second.id,'test',null]]))throw Error('DRIFT_DECISIONS')
    const ready={...stored,stage:'ready'}
    if(events.at(-1).result!==mark(ready)||events[1].result!==mark(prior))throw Error('DRIFT_EVENT')
    return {task,stored,version:mark([task,first,ready,events])}
  }

  /** 只准原第三笔预留转待核实。此时外层已经拿到原生候选，但应用还没有启动或结束凭据，不能擅自释放或补账。 */
  function occupancy({task,stored}){
    const rows=db.prepare("SELECT a.id,a.threadId,a.turnId,a.state,a.startedAt,a.endedAt,q.id item,q.step,q.reason,"+
      "q.workState,q.queueHold,c.state charge,c.sessionId,c.reservedAt,c.revision,c.paths FROM queue_attempts a "+
      "JOIN queue_live q ON q.id=a.itemId AND q.attemptId=a.id AND q.state=a.state "+
      "JOIN queue_calls c ON c.attemptId=a.id AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane "+
      "JOIN plan_sample_attempts p ON p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId AND p.version=1 "+
      "AND p.scope=q.scope AND p.taskId=q.taskId AND p.step=q.step WHERE q.scope=? AND q.taskId=? ORDER BY a.rowid").all(...key)
    if(rows.length!==3||['queue_attempts','queue_calls','plan_sample_attempts'].some(table=>count(table)!==3)||
      count('auth_actions')!==2||count('attempts')!==0)throw Error('DRIFT_COUNT')
    const agent=rows[2]
    // 旧回执和队列统一追溯到原始步骤。补测有独立工作尝试，与交付用例结果号分开。
    if(rows[1].id!==stored.testAttempt||rows.slice(0,2).some(row=>row.step!==task.developer||
      row.state!=='done'||row.charge!=='ended'||!row.startedAt||!row.endedAt))throw Error('DRIFT_DEVELOPER')
    if(agent.step!==task.reviewer||agent.id!==review.attemptId||agent.state!==(stale?'unknown':'claimed')||
      agent.startedAt||agent.endedAt||agent.charge!=='held'||agent.workState!==(stale?'unknown':'running')||
      agent.queueHold!==Number(stale))throw Error('DRIFT_AGENT')
    const unknown=db.prepare("SELECT * FROM queue_events WHERE label='结果待核实' ORDER BY seq").all()
    if(unknown.length!==Number(stale)||stale&&(unknown[0].attemptId!==agent.id||unknown[0].itemId!==agent.item||
      agent.reason!=='启动结果未知，保留占用，禁止重新投递。'))throw Error('DRIFT_UNKNOWN')
    // 模拟回报、增加额度或替换任意一次尝试都不能通过。以原计量的修订和实际预留号比较冷启前后。
    const budgets=db.prepare('SELECT * FROM queue_budgets WHERE scope=? AND taskId=? ORDER BY revision').all(...key)
    const mock=db.prepare("SELECT count(*) n FROM queue_events WHERE label LIKE '模拟%'").get().n
    if(budgets.at(-1)?.ceiling!==3||mock)throw Error('DRIFT_BUDGET')
    const attempts=rows.map(({id,item,threadId,turnId,step,sessionId,reservedAt})=>mark([id,item,threadId,turnId,step,sessionId,reservedAt]))
    const held=rows.filter(row=>row.charge==='held').length,used=rows.filter(row=>row.charge==='ended').length
    const meter={尝试:rows.length,额度:budgets.at(-1).ceiling,已用:used,预留:held,占用:held,模拟事件:mock}
    return {attempts,meter,held:mark([budgets,rows.map(({state,reason,workState,queueHold,...rest})=>rest)]),
      current:mark([rows,unknown]),unknown:unknown.length}
  }

  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('DRIFT_STORE')
    const edition=editions()
    return {version:edition.version,...occupancy(edition)}
  }finally{db.close()}
}

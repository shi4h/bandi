/** 在本批实装主进程只读核对已知原库。stage 区分原阶段，readback 只供冷启后查证本机回执，所有印记只在内存比对。 */
export function ownershipState({app},{profile,database,stage,developer,review,links,readback=false}){
  const {join}=process.getBuiltinModule('node:path')
  const {lstatSync,realpathSync}=process.getBuiltinModule('node:fs')
  const {createHash}=process.getBuiltinModule('node:crypto')
  const {isDeepStrictEqual:equal}=process.getBuiltinModule('node:util')
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
  // 必须先验证本次实际用户目录与固定库名，不能通过回执中夹带的路径打开任意库。
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite')||
    !['proposal','active','reviewed','accepted'].includes(stage)||
    (readback!==false&&(readback!==true||stage!=='accepted')))throw Error('OWNER_SCOPE')
  const file=lstatSync(database)
  if(!file.isFile()||file.nlink!==1||realpathSync.native(database)!==database)throw Error('OWNER_FILE')
  const db=new DatabaseSync(database,{readOnly:true})
  const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
  const mark=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

  /** 一批只能有一个虚构导出任务。按正式分工和两个有效任职复核本地归属，不依赖页面标题。 */
  function taskOf(){
    const tasks=db.prepare(`SELECT r.*,d.postId dev,a.postId agent FROM review_tasks r
      JOIN lead_tasks t ON t.scope=r.scope AND t.taskId=r.taskId AND t.version=r.planVersion
      JOIN org_work d ON d.scope=r.scope AND d.id=r.developer AND d.active=1
      JOIN org_work a ON a.scope=r.scope AND a.id=r.reviewer AND a.active=1
      JOIN org_posts p ON p.scope=r.scope AND p.id=d.postId AND p.active=1
      JOIN org_posts q ON q.scope=r.scope AND q.id=a.postId AND q.active=1
      WHERE r.kind='export' AND r.planVersion=1 AND json_extract(r.binding,'$.origin')='project'`).all()
    if(tasks.length!==1||count('review_tasks')!==1||count('lead_tasks')!==1)throw Error('OWNER_TASK')
    const [task]=tasks,binding=JSON.parse(task.binding)
    if(mark(binding)!==task.stamp||binding.kind!==task.kind||task.scope!==binding.target?.scopeId||
      task.taskId!==binding.target.taskId||task.planVersion!==binding.target.version)throw Error('OWNER_TASK')
    // 一次回执必须命中不同任职的两个不同工作号，不能只凭同任务、同标题判断。
    if(task.dev===task.agent||task.dev!==binding.developerPost||task.agent!==binding.reviewerPost||
       task.developer===task.reviewer||task.developer!==binding.developer||task.reviewer!==binding.reviewer)
      throw Error('OWNER_ROLE')
    return task
  }

  /** 同一事务核对队列、版次尝试、调用用量及本地会话对应。工作台线程号仅作本机标识，不冒充原生号。 */
  function tickets(task){
    const rows=db.prepare(`SELECT a.id,a.threadId,a.turnId,a.startedAt,a.endedAt,a.state,q.id item,q.step,
      c.state charge,c.sessionId,c.reservedAt,json_extract(q.source,'$.engine') engine
      FROM queue_attempts a JOIN queue_items q ON q.id=a.itemId AND q.attemptId=a.id AND q.state=a.state
      JOIN queue_calls c ON c.attemptId=a.id AND c.scope=q.scope AND c.taskId=q.taskId AND c.sessionId=q.lane
      JOIN plan_sample_attempts p ON p.scope=q.scope AND p.taskId=q.taskId AND p.step=q.step
        AND p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId AND p.version=1
      WHERE q.scope=? AND q.taskId=? ORDER BY a.rowid`).all(task.scope,task.taskId)
    const n=stage==='proposal'?1:3
    if(rows.length!==n||['queue_calls','queue_attempts','plan_sample_attempts'].some(key=>count(key)!==n)||
       count('attempts')||count('auth_actions')!==(n===1?0:2))throw Error('OWNER_CALLS')
    // 最先一笔是开发，第二笔是开发本机补测，只有第三笔才是复核。后两笔不得占用首次提议的尝试号。
    const [dev,test,agent]=rows
    if(dev.id!==developer||rows.slice(0,2).some(row=>row.engine!=='Codex'||row.step!==task.developer))
      throw Error('OWNER_DEVELOPER')
    if(n===3&&(agent.id!==review.attemptId||agent.engine!=='Antigravity'||agent.step!==task.reviewer||
      new Set(rows.map(row=>row.turnId)).size!==3))throw Error('OWNER_REVIEWER')
    // 补测既有独立检查结果号，也有实际队列尝试号。两者不同，误把结果号当队列号会拒绝正常二版。
    if(n===3&&db.prepare(`SELECT json_extract(record,'$.testAttempt') id FROM review_versions
      WHERE scope=? AND taskId=? AND planVersion=1 AND version=2`).get(task.scope,task.taskId)?.id!==test.id)
      throw Error('OWNER_RECHECK')
    // 开发先记启动，再收到响应。复核原服务仅在完整候选后记启动，看到首帧时仍须保持预留。
    for(const row of rows){
      const want=stage==='proposal'?['running','started',true,false]:
        stage==='active'&&row===agent?['claimed','held',false,false]:['done','ended',true,true]
      if(!equal([row.state,row.charge,!!row.startedAt,!!row.endedAt],want))throw Error('OWNER_PHASE')
    }
    return rows.map(({id,item,threadId,turnId,step,sessionId,reservedAt})=>mark([id,item,threadId,turnId,step,sessionId,reservedAt]))
  }

  /** 只为已验收的独立二版确定反例范围及核对基准。记录原账印记，禁止把回执原文或资料送到窗口。 */
  function baseline(task,stored){
    const personal=db.prepare("SELECT id FROM org_scopes WHERE kind='personal'").all()
    const own=db.prepare("SELECT id FROM org_scopes WHERE kind='project' AND id=?").get(task.scope)
    if(!own||personal.length!==1||personal[0].id===task.scope||count('review_versions')!==2)throw Error('OWNER_SCOPE')
    // 未决版本的读取可能因资料变化作废原决定。只在本次唯一验收事件和已验收记录一致时才启动查询。
    const events=db.prepare('SELECT requestId,digest,edition,op,item,at,prior,result FROM review_events ORDER BY rowid').all()
    const accepted=events.filter(event=>event.op==='accept')
    if(accepted.length!==1||accepted[0].edition!==stored.id||accepted[0].result!==mark(stored))throw Error('OWNER_DECISION')
    const {sessionId,receiptId,inputStamp,at,passed}=stored.session
    // 缺失值经数组序列化会转为 null，两端同时缺证不能当作同一份完整回执。
    if(!sessionId||!receiptId||passed!==true||!at||!/^[a-f0-9]{64}$/.test(inputStamp))throw Error('OWNER_RECEIPT')
    const seal=mark([stored.id,stored.version,stored.stage,stored.stamp,sessionId,receiptId,inputStamp,at,passed,'Antigravity'])
    // 增减事件、重写结果、改变计量或替换已验收版，都不能被“仍有三次尝试”掩盖。
    const versions=db.prepare('SELECT id,version,stage,seal FROM review_versions ORDER BY seq').all()
    const calls=db.prepare('SELECT attemptId,scope,taskId,revision,sessionId,paths,state,reservedAt FROM queue_calls ORDER BY rowid').all()
    const attempts=db.prepare('SELECT id,itemId,threadId,turnId,startedAt,endedAt,state FROM queue_attempts ORDER BY rowid').all()
    return {otherScope:personal[0].id,seal,ledger:mark([events,versions,calls,attempts])}
  }

  /** 将二版原投影的收件与同一次原生候选比较。必须先看到无回执的预留，再核对已完成的独立复核。 */
  function edition(task){
    if(stage==='proposal'){
      if(count('review_versions'))throw Error('OWNER_EARLY')
      return {}
    }
    const versions=db.prepare(`SELECT * FROM review_versions WHERE scope=? AND taskId=? AND planVersion=1 ORDER BY seq`)
      .all(task.scope,task.taskId)
    const [prior,row]=versions
    if(versions.length!==2||prior.version!==1||prior.stage!=='returned'||row.version!==2||
       row.stage!==(stage==='active'?'ready':stage))throw Error('OWNER_VERSION')
    const stored=JSON.parse(row.record),receipt=stored.session
    if(row.seal!==mark([JSON.parse(task.binding),stored])||stored.id!==row.id||stored.version!==row.version||
       stored.stage!==row.stage||stored.test?.source!=='memory')throw Error('OWNER_SEAL')
    // 逐项核对本次传入的工作区、原本机测试与输入印记。批准和接收不是可直接互换的事实。
    if(!equal(review,{attemptId:review.attemptId,scopeId:task.scope,taskId:task.taskId,planVersion:1,version:2,
      developerId:task.dev,reviewerId:task.agent,testId:row.testId,sourceStamp:stored.stamp,testStamp:stored.testStamp})||
      row.testId!==stored.test?.attemptId||stored.testStamp!==stored.stamp)throw Error('OWNER_INPUT')
    const edition=mark([row.id,row.testId,stored.test,stored.stamp])
    if(stage==='active'){
      if(receipt||row.receiptId||row.attemptId||stored.attemptId)throw Error('OWNER_PREMATURE')
      return {edition}
    }
    const {attemptId}=review
    const ticket=db.prepare('SELECT threadId FROM queue_attempts WHERE id=?').get(attemptId)
    // 只有服务确实按原盐化三摘要接收，且二版只交接一次才能核实。冷启不可再触发一次 handoff。
    if(!receipt?.passed||row.receiptId!==receipt.receiptId||ticket?.threadId!==receipt.sessionId||
      row.attemptId!==attemptId||stored.attemptId!==attemptId||
      !equal(receipt.native,{attemptId,status:'candidate',columns:true,empty:true,links})||
      db.prepare("SELECT count(*) n FROM review_events WHERE edition=? AND op='handoff'").get(row.id).n!==1)
      throw Error('OWNER_RECEIPT')
    return {edition,receipt:mark(receipt),...readback?{baseline:baseline(task,stored)}:{}}
  }

  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
       db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('OWNER_STORE')
    const task=taskOf()
    // 队列、原版与工作号必须处于同一快照，跨进程仅让本机测试器比较，不写入报告。
    const target={scopeId:task.scope,taskId:task.taskId,version:task.planVersion,stepId:task.developer}
    return {target,task:mark(task),attempts:tickets(task),...edition(task)}
  }finally{db.close()}
}

import {directPhases} from './w20-direct-chat-proof.mjs'

/** 主进程仅在已核实的新工作区只读原库。原题与答案用于逐字比较，不把编号、时间戳或正文传入归档。 */
export function directRecords({app},{profile,database,capacity,tasks,answers,personal}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('DIRECT_CHAT_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true,allowExtension:false})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('DIRECT_CHAT_DATABASE')
    const done=answers.length===3,personalCount=Number(!!personal)
    // 只核本批空库。任务数既查分工也查个人交付和草稿，防止主聊天暗中新增另一种任务。
    function counts(n,tables){
      for(const table of tables)if(db.prepare('SELECT count(*) n FROM '+table).get().n!==n)
        throw Error('DIRECT_CHAT_COUNT')
    }
    counts(3,['plan_batches','plan_drafts','plan_versions','lead_tasks','lead_task_steps','org_work','queue_items','queue_budgets'])
    counts(done?3:0,['plan_sample_attempts','queue_read_answers','queue_calls','queue_attempts'])
    // 草稿自动保存也写入 receipts，问答回执只认下方按本题请求号绑定的那一份。
    counts(personalCount,['attempts','chat_history','visible_history'])
    counts(0,['task_drafts','local_tasks','task_runs','auth_actions','organization_answers','org_resources',
      'org_work_edges','org_work_resources','org_rules','personal_memory','plan_sample_artifacts'])
    if(db.prepare('SELECT capacity FROM queue_capacity').get().capacity!==capacity||
      db.prepare("SELECT 1 FROM queue_events WHERE label LIKE '模拟%'").get())throw Error('DIRECT_CHAT_SOURCE')
    // 从提交三份单独草案开始回查。任务、负责人、执行者、源步骤、派发号和终态分别绑定，不能借另一份额度。
    // 终态会覆盖条目的 at。必须取首次“已排队”事件，否则正常结束时间会被误作晚于预留的排队时间。
    const rows=db.prepare(`SELECT i.taskId,i.step,i.body,i.source,i.state,i.scope,w.postId,w.hasAttempt,
      s.kind,s.name,t.title,t.deliveryName,k.executor,d.form,v.review,v.mapping,h.at AS accepted,
      v.confirmedAt,e.at AS queued,c.reservedAt,a.startedAt,a.endedAt,a.state AS final,c.state AS charge,r.text,
      a.id AS attempt,p.attemptId AS assigned
      FROM queue_items i JOIN org_scopes s ON i.scope=s.id
      JOIN queue_events e ON e.itemId=i.id AND e.label='已排队' AND e.attemptId IS NULL
      JOIN lead_tasks t ON t.scope=s.id AND t.taskId=i.taskId AND t.version=1 AND t.deliveryId=s.leadId AND t.proposerId IS NULL
      JOIN plan_versions v ON v.scope=t.scope AND v.taskId=t.taskId AND v.version=t.version
      JOIN plan_drafts d ON d.scope=v.scope AND d.draftId=v.draftId AND d.status='confirmed' AND d.entry='hub'
      JOIN plan_batches b ON b.requestId=d.batch AND b.message=t.title
      JOIN plan_receipts h ON h.requestId=b.requestId
      JOIN lead_task_steps k ON k.scope=t.scope AND k.plan=t.plan AND k.step=i.step AND k.workGroup=v.workGroup
      JOIN org_work w ON w.scope=s.id AND w.plan=k.workGroup AND w.id=k.step AND w.active=1 AND w.postId=s.leadId
      JOIN queue_budgets u ON u.taskId=t.taskId AND u.scope=s.id AND u.revision=1 AND u.ceiling=1 AND u.amount=1
      LEFT JOIN queue_attempts a ON a.itemId=i.id AND a.id=i.attemptId
      LEFT JOIN plan_sample_attempts p ON p.attemptId=a.id AND p.step=k.step AND p.scope=t.scope AND p.taskId=t.taskId
        AND p.threadId=a.threadId AND p.turnId=a.turnId AND p.version=t.version
      LEFT JOIN queue_calls c ON c.attemptId=a.id AND c.scope=t.scope AND c.taskId=t.taskId
        AND c.sessionId=i.lane AND c.paths='[]' AND c.revision=u.revision
      LEFT JOIN queue_read_answers r ON r.attemptId=a.id ORDER BY i.ordinal`).all()
    if(rows.length!==3||new Set(rows.map(x=>x.scope)).size!==3)throw Error('DIRECT_CHAT_TASKS')
    const origin=Date.parse(rows[0].accepted)
    const phases=rows.map((row,i)=>{
      const actor=['小林','小谭','AI 总管'][i],item=tasks[i],source=JSON.parse(row.source)
      if(row.name!==['A 商城','B 订单','个人空间'][i]||row.kind!==(i===2?'personal':'project')||
        row.taskId!==item.id||row.body!==item.question||row.deliveryName!==actor||row.executor!==actor||
        row.title!==row.name+['新增登录','修复翻页','列清单'][i])throw Error('DIRECT_CHAT_OWNER')
      // 核对本人选定的单步、实际服务投影和空依赖，不把主会话或另一项目的资料带进去。
      const {snapshot}=JSON.parse(row.review),[step]=snapshot.form.steps
      if(snapshot.form.steps.length!==1||step.input!==row.body||step.postId!==row.postId||
        step.dependsOn.length||step.resourceIds.length||new Map(JSON.parse(row.mapping)).get(step.key)!==row.step||
        JSON.parse(row.form).steps[0].input!==row.body)throw Error('DIRECT_CHAT_INPUT')
      if(source.scope!==row.scope||source.taskId!==item.id||source.version!==1||source.step!==row.step||
        source.input!==row.body||source.postId!==row.postId||source.engine!=='Codex'||source.paths.length||source.questionReceipt)
        throw Error('DIRECT_CHAT_ROUTE')
      if(!done){
        if(row.state!=='queued'||row.hasAttempt||row.attempt)throw Error('DIRECT_CHAT_EARLY')
        return null
      }
      // 三项必须各有一次真答复，核对登记、原尝试、调用和输入，归零后绝不重建、重投。
      if(!row.hasAttempt||!row.attempt||row.assigned!==row.attempt||row.state!=='done'||row.final!=='done'||
        row.charge!=='ended'||!row.text||row.text!==answers[i])throw Error('DIRECT_CHAT_ATTEMPT')
      const ms=value=>Date.parse(value)-origin
      return {受理毫秒:ms(row.accepted),确认毫秒:ms(row.confirmedAt),排队毫秒:ms(row.queued),
        预留毫秒:ms(row.reservedAt),开始毫秒:ms(row.startedAt),结束毫秒:ms(row.endedAt)}
    })
    if(personal){
      // 个人问答仅有一个回执和一次实际尝试，来源必须是个人空间主会话中的资料 Bot。
      const row=db.prepare(`SELECT h.question,h.text,h.selection,h.sources FROM visible_history h
        JOIN attempts a ON a.id=h.attemptId AND a.scope=h.scope AND a.chat=h.chat
        JOIN receipts r ON r.id=h.requestId AND r.scope=h.scope AND r.chat=h.chat
        JOIN chats c ON c.scope=h.scope AND c.id=h.chat JOIN scopes s ON s.id=h.scope
        JOIN chat_isolation l ON l.scope=h.scope AND l.chat=h.chat AND l.mode='personal'
        WHERE s.kind='personal' AND c.title='主会话' AND h.bot='research' AND h.engine='Codex'
          AND a.state='completed' AND a.calls=1 AND h.seq>0 AND h.requiredSeq IS NULL`).get()
      if(row?.question!==tasks[3].question||row.text!==personal||row.selection!=='[]'||row.sources!=='[]')
        throw Error('DIRECT_CHAT_PERSONAL')
    }
    return done?phases:[]
  }finally{db.close()}
}

/** 每次读账前由主控复核物理原件，输出仅三笔相对时序。现有实答和任务原文只用于本次内存逐字比对。 */
export async function records(work){
  const {ui:{app,profile,database},capacity,mode,tasks,answers,personal}=work
  work.check()
  const phases=await app.evaluate(directRecords,{profile,database,capacity,tasks,answers,personal})
  return answers.length?directPhases(mode,phases):phases
}

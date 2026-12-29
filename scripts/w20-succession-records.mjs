import assert from 'node:assert/strict'

const phases=['首版','换任','撤权','讨论','拟稿','登记','核对','改派','重开']

/** 由已核主进程在同一个只读事务核实新工作区，返回阶段标记和仅供内存相等性比较的摘要，不回传正文或身份。 */
export function records({app},{profile,database,task,item,sample}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  const eq=process.getBuiltinModule('node:util').isDeepStrictEqual
  const hash=value=>process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const count=name=>db.prepare('SELECT count(*) n FROM '+name).get().n
  const {project,next,receiver,privateDraft,discussion,change,basis,title,acceptance}=sample

  /** 原任期发起的提议必须是本人明确选中的原件。改任后原题和任期草稿各自保留，不能把模型定稿当成私聊。 */
  function source(scope,actor,first){
    const terms=db.prepare('SELECT * FROM org_lead_terms WHERE scope=? ORDER BY leadRevision').all(scope.id)
    const original=terms[0]
    if(terms.length!==scope.leadRevision||terms.at(-1).postId!==scope.leadId||original.postId!==actor.id||
      original.draft!==privateDraft||terms.some((t,i)=>!!t.endedAt!==(i<terms.length-1)||t.leadRevision!==i+1||
        t.name!==(i?next:item.name)||i&&t.draft!==''))throw Error('WRONG_TERM')
    // 撤权修订只能增长一次，旧组织问答不得追认到新权限或第二任期上。
    const row=db.prepare(`SELECT a.*,s.stamp FROM organization_answers a JOIN organization_plan_sources s USING(cursor)
      WHERE a.scope=? AND a.postId=? AND a.termId=? AND a.botId=? AND s.draftId=?`)
      .get(scope.id,actor.id,original.termId,actor.botId,first.draftId)
    if(!row||row.question!==item.question||row.permission!==actor.permission-(1-actor.active))throw Error('WRONG_OWNER')
    const reply=JSON.parse(row.answer)
    const stamp=hash([row.cursor,row.scope,row.postId,row.botId,row.permission,row.termId,row.attempt,row.answer])
    if(row.stamp!==stamp||reply.state!=='completed'||reply.text!==item.answer||reply.citations.length||reply.excerpts.length)
      throw Error('WRONG_ORIGINAL')
    return stamp
  }

  /** 原交付人的讨论与现任负责人的正式要求必须分别落在首版联系人下，两条草稿都不转移到第二版。 */
  function contacts(scope,people){
    const saved=db.prepare('SELECT * FROM lead_task_drafts WHERE scope=? AND taskId=? ORDER BY rowid').all(scope.id,task)
    if(count('lead_task_drafts')!==saved.length||saved.length>2)throw Error('EXTRA_CONTACT')
    return saved.map((r,i)=>{
      const actor=people.get(i?next:item.delivery)
      if(r.version!==1||r.postId!==actor.id||r.permission!==actor.permission||r.leadRevision!==(i?2:0)||
        r.role!==(i?'lead':'delivery')||r.mode!==(i?'change':'discuss')||r.revision!==1||
        r.body!==(i?change:discussion))throw Error('WRONG_CONTACT')
      return r.mode
    })
  }

  /** 一项任务只有同一个逻辑步骤。第二版另建工作、另绑授权输入，原版暂停保留，原件和私聊均不能成为新版输入。 */
  function version(row,people){
    const old=row.version===1,executor=people.get(old?item.name:receiver),delivery=people.get(old?item.delivery:receiver)
    const {snapshot,affected,handover}=JSON.parse(row.review),{form}=snapshot
    const proposal=old?{role:'lead',postId:executor.id,leadRevision:1}:{role:'user',postId:'',leadRevision:0}
    if(!eq(form.proposer,proposal)||row.proposerId!==(proposal.postId||null)||row.proposer!==snapshot.proposer||
      row.deliveryId!==delivery.id||row.deliveryName!==snapshot.delivery||row.deliveryId!==form.deliveryId)
      throw Error('WRONG_ROLES')
    const visible=['任务目标　'+item.goal,'验收条件　'+acceptance,'交接依据　'+basis,'待解决意见　未指定',
      '可见目录　无','排除前任私聊、私人记忆、执行线程、未授权目录和原操作许可。']
    if(!eq(handover,visible)||snapshot.resources.length||form.steps.length!==1||row.review.includes('样本标记-')||
      row.review.includes(item.question))throw Error('WRONG_HANDOVER')
    // 以步骤、版本、原工作组、真实队列号多重关联，任何一项另建同名替身均应中止。
    const [step]=form.steps,[[key,id]]=JSON.parse(row.mapping)
    if(key!==step.key||step.title!==title||step.postId!==executor.id||!step.requiresDelivery||step.resourceIds.length||
      step.dependsOn.length||step.input!==(old?item.answer:change)||!eq(affected,[key])||
      !eq(JSON.parse(row.mapping),[[key,id]]))throw Error('WRONG_STEP')
    const work=db.prepare(`SELECT w.active,w.state,q.id,q.source,q.body,l.executor FROM org_work w
      JOIN lead_task_steps l ON l.scope=w.scope AND l.step=w.id AND l.workGroup=w.plan
      JOIN queue_items q ON q.scope=w.scope AND q.step=w.id
      WHERE w.scope=? AND w.plan=? AND w.id=? AND w.title=? AND w.postId=? AND w.deliveryPostId=?
      AND w.hasAttempt=0 AND w.approvalId IS NULL AND q.taskId=? AND q.armed=0 AND q.attemptId IS NULL
      AND l.plan=? AND l.refused=0`).get(row.scope,row.workGroup,id,title,executor.id,delivery.id,task,row.plan)
    const input=JSON.parse(work?.source??'{}')
    if(!work||input.scope!==row.scope||input.step!==id||input.taskId!==task||input.version!==row.version||
      input.postId!==executor.id||input.permission!==executor.permission-(1-executor.active)||input.engine!=='Codex'||
      input.executor!==work.executor||input.paths.length||input.input!==step.input||work.body!==step.input||
      work.source.includes('样本标记-')||!old&&work.source.includes(item.tag))throw Error('WRONG_QUEUE')
    return {delivery:row.deliveryName,proposer:row.proposer,actor:work.executor,active:work.active,state:work.state,
      group:hash([row.scope,row.workGroup,key]),record:hash(row),identity:hash([id,work.id,work.source])}
  }

  /** 追加必须由任务详情明确勾选原步骤。只在确认第二版后接受同一请求的纳入回执，不补造接收或验证。 */
  function events(scope,versions){
    const rows=db.prepare('SELECT * FROM plan_events WHERE scope=? AND taskId=? ORDER BY rowid').all(scope.id,task)
    if(count('plan_events')!==rows.length||rows[0]?.requestId!==versions[0].requestId)throw Error('WRONG_EVENT')
    if(rows.length>1){
      const record=rows[1],body=JSON.parse(record.proof),key=JSON.parse(versions[0].mapping)[0][0]
      if(record.version!==1||body.entry!=='detail'||body.body!==change||body.started.length||
        !eq(body.selected,[key])||!eq(body.affected,[key]))throw Error('WRONG_CHANGE')
      // 只认本次原补充和新确认，严禁用其他步骤或另一条草稿的交付变更代替。
      if(versions.length===2){
        const included=rows[2],proof=JSON.parse(included.proof)
        if(included.version!==2||included.requestId!==versions[1].requestId||included.draftId!==record.draftId||
          proof.original!==record.requestId||proof.baseVersion!==1||!eq(proof.supplement,body))throw Error('WRONG_AMEND')
      }
    }
    return rows.map(row=>row.kind)
  }

  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 本批无审批、执行、模拟、资料或记忆。新增调用不能被误作正常换任或改派的副作用。
    if(['auth_actions','queue_attempts','queue_calls','plan_sample_attempts','attempts','task_runs','chat_history',
      'personal_memory','org_grants','org_resources','org_rules','org_work_edges','queue_budgets'].some(count))
      throw Error('EXTRA_ACTIVITY')
    const scope=db.prepare("SELECT * FROM org_scopes WHERE kind='project' AND name=?").get(project)
    if(!scope||count('org_scopes')!==2||count('organization_answers')!==1||count('organization_plan_sources')!==1)
      throw Error('WRONG_PROJECT')
    const posts=db.prepare(`SELECT p.id,p.botId,p.active,p.permission,b.name FROM org_posts p JOIN org_bots b ON p.botId=b.id
      WHERE p.scope=? AND p.engine='Codex' AND (b.home IS NULL OR b.home=p.scope)`).all(scope.id)
    const people=new Map(posts.map(p=>[p.name,p])),actor=people.get(item.name)
    if(posts.length!==5||people.size!==5||people.get(item.delivery)?.botId!=='research'||
      posts.some(p=>!p.active&&p.id!==actor.id))throw Error('WRONG_MEMBER')
    // 即使两次显示名称或步骤相同，也必须在原库同一任务下分别出现有效确认和唯一对应的交付版本。
    const rows=db.prepare(`SELECT v.*,t.plan,t.deliveryId,t.deliveryName,t.proposerId,t.proposer FROM plan_versions v
      JOIN lead_tasks t USING(scope,taskId,version) JOIN plan_events e USING(scope,taskId,version,draftId,requestId)
      WHERE v.scope=? AND v.taskId=? AND t.title=? ORDER BY v.version`).all(scope.id,task,item.goal)
    if(!rows.length||rows.some((row,i)=>row.version!==i+1)||
      ['lead_tasks','plan_versions','org_work','queue_items','lead_task_steps'].some(name=>count(name)!==rows.length))
      throw Error('EXTRA_VERSION')
    return {term:scope.leadRevision,revoked:actor.active===0,stamp:source(scope,actor,rows[0]),contacts:contacts(scope,people),
      events:events(scope,rows),versions:rows.map(row=>version(row,people))}
  }finally{db.close()}
}

/** 对照最初任期的原件、角色和逻辑步骤，确认前必须始终是原交付人，改派后须另有新工作。 */
function verifyStep(original,view,i){
  const first=original.versions[0],changed=i>=7
  assert.equal(view.term,i?2:1)
  assert.equal(view.revoked,i>=2)
  assert.ok(/^[0-9a-f]{64}$/.test(view.stamp)&&view.stamp===original.stamp)
  // 联系人分开的两份意图只能在记录前后增加。实际行为到正式确认前始终只有原负责人提出的同一单。
  assert.deepEqual(view.contacts,['discuss','change'].slice(0,Math.max(0,i-2)))
  assert.deepEqual(view.events,changed?['initial','recorded','included']:i>=5?['initial','recorded']:['initial'])
  assert.equal(view.versions.length,changed?2:1)
  for(const [v,row] of view.versions.entries()){
    const {delivery,proposer,actor,state,active}=row
    assert.deepEqual([delivery,proposer,actor],v?['小禾','用户','小禾']:['资料 Bot','小林','小林'])
    assert.deepEqual([active,state],v?[1,'waiting']:[Number(!changed),i>=2?'paused':'waiting'])
    // 逻辑工作组必须相同，首版身份必须保留，改派后物理工作和队列来源必须同时不同。
    assert.ok([row.record,row.identity,row.group].every(value=>/^[0-9a-f]{64}$/.test(value)))
    assert.equal(row.group,first.group)
    assert.equal(row.record===first.record,!v)
    assert.equal(row.identity===first.identity,!v)
  }
}

/** 锁定实际观察顺序。中间快照与首版、重开快照分别比对，不能用确认后的历史推定当时尚未改派。 */
export function verifySuccession(chain,phase){
  const i=chain.length-1
  assert.ok(i>=0&&i<phases.length&&phases[i]===phase)
  for(const [position,view] of chain.entries())verifyStep(chain[0],view,position)
  if(phase==='重开')assert.deepEqual(chain[i],chain[i-1])
}

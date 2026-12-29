import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual as equal} from 'node:util'

const goal='A 商城新增登录'
const accepted=/^登录页可提交虚构用户名 · 样本 [a-f0-9]{8}$/

/** 请求只经本窗公开组织协议。返回必须绑定原号；服务失联、中断或其他错误不能冒充业务拒绝。 */
async function send(page,request,error){
  const reply=await page.evaluate(message=>window.organization(message),request)
  assert.ok(reply?.requestId===request.requestId)
  if(error){
    assert.ok(reply.error===error&&!reply.plan&&!reply.queue)
    return reply.error
  }
  assert.ok(!reply.error&&reply[request.op])
  return reply[request.op]
}

/** 只观察本次主会话模拟队列的三个任务。在首版真正能签收时留下原行核对号，不签收、不代替可见按钮。 */
export async function rememberSign({page,step,target,ids}){
  const {view}=await send(page,{op:'queue',requestId:randomUUID(),command:{kind:'list'}})
  assert.ok(view.simulated===true&&view.capacity===3&&view.occupied===2&&view.groups.length===3)
  const ordered=ids.map(id=>view.groups.find(group=>group.taskId===id))
  assert.ok(ordered.every(group=>group?.version===1&&group.rows.length===1))
  assert.ok(equal(ordered.map(group=>group.scope),['A 商城','B 订单','C 报表']))
  // 目标必须是 UI 已选择的同项，与两个对照使用不同的项目和尝试。重放只用原 token，不根据新版拼装。
  const [{scopeId,taskId,rows:[row]}]=ordered
  assert.ok(new Set(ordered.map(group=>group.scopeId)).size===3&&taskId===target)
  assert.ok(row.itemId===await step.getAttribute('data-queue-item')&&row.signals.includes('received'))
  assert.ok(row.attempts===1&&/^[a-f0-9]{64}$/.test(row.token))
  return {scopeId,command:{kind:'sample',itemId:row.itemId,token:row.token,signal:'received'}}
}

/** 变更确认后比对本批同一数据库中的四个版本、工作映射、旧签收和三份尝试。只返回进程内摘要，不写盘和输出。 */
function ledger({app},{profile,database,ids,scopeId,command,decision}){
  const {join}=process.getBuiltinModule('node:path')
  const {createHash}=process.getBuiltinModule('node:crypto')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
       db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 核对每条逻辑步骤对应的实际工作。旧步骤仍有原尝试但已归档，新步骤既没有领取也没有继承旧许可。
    const rows=db.prepare("SELECT v.scope,v.taskId,v.version,v.requestId,v.draftId,t.deliveryId,v.workGroup,"+
      "json_extract(v.mapping,'$[0][0]') logical,w.active,w.approvalId,w.postId,q.id,q.step,q.state,q.attemptId "+
      "FROM plan_versions v JOIN lead_tasks t USING(scope,taskId,version) "+
      "JOIN org_work w ON w.scope=v.scope AND w.id=json_extract(v.mapping,'$[0][1]') AND w.plan=v.workGroup "+
      "JOIN queue_items q ON q.scope=v.scope AND q.taskId=v.taskId AND q.step=w.id "+
      "WHERE json_array_length(v.mapping)=1 ORDER BY v.rowid").all()
    const [first,b,c,next]=rows
    if(rows.length!==4||[first,b,c].some((r,i)=>r.taskId!==ids[i]||r.version!==1||!r.attemptId)||
      new Set(rows.map(r=>r.step)).size!==4||rows.some(r=>r.approvalId||r.postId!==r.deliveryId))
      throw Error('WRONG_VERSION')
    if(first.scope!==scopeId||first.id!==command.itemId||first.active!==0||first.state!=='stopped'||
       next.version!==2||next.active!==1||next.attemptId||next.requestId!==decision.requestId||
       next.draftId!==decision.command.draftId||[b,c].some(r=>r.active!==1||r.state!=='running')||
       ['scope','taskId','logical','workGroup','deliveryId'].some(key=>first[key]!==next[key]))throw Error('WRONG_WORK')
    // 原确认和签收都须在服务受理表有独一对应。签收必须属于确认前可见的原行，而非任意错误 token。
    const signed=db.prepare('SELECT requestId FROM queue_receipts WHERE digest=?').all(digest(command))
    const approved=db.prepare('SELECT digest FROM plan_receipts WHERE scope=? AND requestId=?').get(scopeId,next.requestId)
    if(signed.length!==1||approved?.digest!==digest(decision.command))throw Error('WRONG_DECISION')
    const events=db.prepare('SELECT kind,version,draftId,requestId,proof FROM plan_events WHERE scope=? AND taskId=? ORDER BY rowid')
      .all(scopeId,ids[0])
    if(events.map(r=>r.kind).join(',')!=='initial,recorded,stopped,received,included'||
       events.some((r,i)=>r.version!==(i===4?2:1)||r.draftId!==(i===0?first:next).draftId)||
       events[4].requestId!==next.requestId||JSON.parse(events[4].proof).original!==events[1].requestId)
      throw Error('WRONG_EVENTS')
    // 首版三个回合须与任务、线程和占用逐条匹配。同名任务、新旧版共用工作号或额外尝试不能靠总数掩盖。
    const attempt=db.prepare("SELECT x.state,c.state meter FROM queue_attempts x JOIN queue_calls c ON c.attemptId=x.id "+
      "JOIN plan_sample_attempts p ON p.scope=c.scope AND p.taskId=c.taskId AND p.version=1 AND p.attemptId=x.id "+
      "AND p.threadId=x.threadId AND p.turnId=x.turnId WHERE x.id=? AND x.itemId=? AND p.step=? AND p.taskId=? AND p.scope=?")
    for(const r of [first,b,c]){
      const row=attempt.get(r.attemptId,r.id,r.step,r.taskId,r.scope)
      if(row?.state!==r.state||row.meter!==(r===first?'ended':'started'))throw Error('WRONG_ATTEMPT')
    }
    // 对每次有效重送和拒绝均核全表，避免漏过新许可、B/C 被停、伪验证、无用草案或同号换正文。
    const tables=['plan_versions','plan_drafts','plan_receipts','plan_events','org_work','lead_tasks','lead_task_steps',
      'queue_items','queue_attempts','queue_calls','queue_budgets','queue_receipts','queue_events','plan_sample_attempts',
      'plan_sample_artifacts','auth_actions','attempts','task_runs']
    return digest(tables.map(name=>db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all()))
  }finally{db.close()}
}

/** 复用主会话的打开与核对协议，先逐项比对 UI 所见的原草案，禁止按项目名重新造稿或给另一条补充签发核对号。 */
async function preview({page,target,sign},draftId,body){
  const {scopeId}=sign
  const open={kind:'open',entry:'hub',scopeId,draftId}
  const {model}=await send(page,{op:'plan',requestId:randomUUID(),command:open})
  assert.ok(model?.recorded&&!model.readOnly&&!model.warning&&model.baseVersion===1&&model.taskId===target)
  assert.ok(model.context.scope.id===scopeId&&model.draftId===draftId&&model.body===body&&model.entry==='project')
  // 本批确认只允许在原步骤末尾追加已签收的虚构两条要求，执行人、交付人、目录和实际任务均不能变化。
  const original=model.history.versions[0].review.snapshot.form
  const {form}=model,[step]=form.steps
  assert.ok(model.history.versions.length===1&&original.steps.length===1&&form.steps.length===1)
  assert.ok(form.goal===goal&&accepted.test(form.acceptance)&&form.deliveryId===original.deliveryId)
  assert.ok(step.postId===form.deliveryId&&step.resourceIds.length===0&&original.steps[0].input===goal)
  const changed={...original.steps[0],input:goal+'\n'+body}
  assert.ok(equal(step,changed)&&equal(form,{...original,steps:[changed]}))
  // 只有服务新签发的核对号可用于确认。发往服务的对象顺序与 shared/plan.ts 的原协议一致。
  const {sessionId,revision,baseVersion}=model
  const edit={kind:'edit',scopeId,sessionId,draftId,revision,baseVersion}
  const review=await send(page,{op:'plan',requestId:randomUUID(),command:{...edit,edit:{kind:'review',form}}})
  const checked=review.model
  assert.ok(checked?.reviewId&&!review.problem&&checked.taskId===target&&checked.revision===revision+1)
  assert.ok(checked.sessionId===sessionId&&checked.draftId===draftId&&checked.baseVersion===baseVersion)
  assert.ok(equal(checked.review.affected,[step.key])&&equal(checked.review.snapshot.form,form))
  return {op:'plan',requestId:randomUUID(),command:{...edit,revision:checked.revision,edit:{kind:'confirm',reviewId:checked.reviewId}}}
}

/** 仅在同窗原确认已有回执后尝试重交。每轮独立核对状态，任何一步失败都不能补发或用最终行数抵消中途变化。 */
export async function replayCases({page,target,sign,decision,first,check}){
  assert.ok(first.taskId===target&&first.version===2&&first.changed===sign.scopeId&&!first.problem)
  const original=await check()
  const same=await send(page,decision)
  assert.ok(equal(same,first)&&original===await check())
  // 原请求号不允许换成取消。即使带原核对号，另一个请求也不能二次确认已经关闭的草案。
  const edit={kind:'cancel',reason:'本轮重复确认反例'}
  const mismatch=await send(page,{...decision,command:{...decision.command,edit}},'REQUEST_CONFLICT')
  assert.ok(original===await check())
  const expired=await send(page,{...decision,requestId:randomUUID()},'SCOPE_DENIED')
  assert.ok(original===await check())
  // 用全新请求号重交原签收，强制服务检查已归档的原步骤，而非按旧决定号直接重述原结论。
  const late=await send(page,{op:'queue',requestId:randomUUID(),command:sign.command},'SCOPE_DENIED')
  assert.ok(original===await check())
  return {原版:1,确认版:same.version,有效新版:1,原号确认次数:2,原号异意:mismatch,异号旧确认:expired,
    旧签收:'模拟已接收',迟到签收:late}
}

/** 在同一专用主窗核实原稿再单独确认。脚本直接调用原组织协议以保留原请求号，不能读取渲染器私有状态或拦截 IPC。 */
export async function confirmReplay(work,body){
  const {app,page,field,editor,click,sign,target,profile,database,ids,inspect}=work
  const draftId=await page.locator('[data-plan-draft]').getAttribute('data-plan-draft')
  assert.ok(draftId&&await field('任务目标').inputValue()===goal&&accepted.test(await field('验收条件').inputValue()))
  assert.ok(await field('步骤1输入').inputValue()===goal+'\n'+body)
  await click('关闭任务分工')
  await editor.waitFor({state:'detached'})
  const decision=await preview(work,draftId,body)
  const first=await send(page,decision)
  // 脱敏回查先经过旧夹具的文件身份守卫，再从同一实装进程按本批专用库核对。只有摘要留在驱动内存。
  const check=async()=>{
    const {plans,counts}=inspect()
    assert.ok(plans.length===3&&equal(plans.slice(1),work.other)&&counts.任务===4&&counts.调用===3)
    return app.evaluate(ledger,{profile,database,ids,scopeId:sign.scopeId,command:sign.command,decision})
  }
  const result=await replayCases({page,target,sign,decision,first,check})
  // 协议回执已齐后通过同窗刷新重查。脚本既不写页面状态也不复用旧 React 模型冒充本机持久结果。
  await page.reload()
  await click('主会话')
  return result
}

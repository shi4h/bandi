import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {OrganizationService} from '../desktop/organization'
import {appoint,initializeOrg,scopeOf} from '../desktop/orgRecords'
import {planContext} from '../desktop/planDesk'
import {reviewPlan} from '../desktop/planRules'
import {publishPlan,readPlanHistory} from '../desktop/planWork'
import type {PlanCommand,PlanEdit,PlanModel} from '../shared/plan'
import type {PlanStep} from '../shared/planRules'
import type {QueueCommand,QueueRow,QueueView} from '../shared/queue'

type Context={db:DatabaseSync,service:OrganizationService,scope:string,taskId:string,other:string}
const titles={A:'开发登录',D:'独立复核',C:'整理说明',B:'修复翻页'}
type Key=keyof typeof titles

/** 按本项目有效任职生成首版确认，只有 D 依赖 A。C 与另一任务 B 都没有跨分支的隐式依赖。 */
function initial(db:DatabaseSync,scope:string,keys:Key[],actors:Record<Key,string>) {
  const taskId=randomUUID()
  const steps:PlanStep[]=keys.map(key=>({key,title:titles[key],input:'核对虚构样本',postId:actors[key],
    skill:'项目跟进',override:'',resourceIds:[],dependsOn:key==='D'?['A']:[],independent:key==='D',requiresDelivery:false}))
  const review=reviewPlan(planContext(db,scope,false),{goal:keys.includes('A')?'商城登录':'订单翻页',
    acceptance:'保留逐项核对记录',basis:'',feedback:'',deliveryId:actors[keys[0]],deliverySkill:'项目跟进',
    proposer:{role:'user',postId:'',leadRevision:0},steps})
  // 通过方案发布自动生成队列与署名，不手工修改执行状态、尝试、预算或回执。
  publishPlan(db,scope,{taskId,draftId:randomUUID(),baseVersion:0,requestId:randomUUID(),review})
  return taskId
}

/** 每例使用全新内存库，只开启本地模拟入口。第二项任务可选，故意放在同一个项目以检查暂停边界。 */
function isolated<T>(second:boolean,run:(context:Context)=>T) {
  const db=new DatabaseSync(':memory:'),scope=randomUUID()
  try {
    db.exec('BEGIN IMMEDIATE; CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
    initializeOrg(db,randomUUID())
    db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,'虚构商城','project')").run(scope)
    const project=scopeOf(db,scope)
    /** 任职与执行相互独立，负责人不因后面的改派自动交出原交付责任。 */
    function member(botName:string,lead=false) {
      return appoint(db,project,{botName,engine:'Codex',skills:['项目跟进']},lead)
    }
    const actors={A:member('小林',true),D:member('小禾'),C:member('小谭'),B:member('小徐')}
    const taskId=initial(db,scope,['A','D','C'],actors)
    const other=second?initial(db,scope,['B'],actors):''
    db.exec('COMMIT')
    // 三次额度留给首版 A、首版 C 与新版 A，D 必须等到另行追加才有可用次数。
    const context={db,scope,taskId,other,service:new OrganizationService(db,false,true)}
    queue(context,{kind:'capacity',capacity:second?3:2,expected:0})
    queue(context,{kind:'budget',taskId,version:1,amount:3,revision:0})
    if (other) queue(context,{kind:'budget',taskId:other,version:1,amount:1,revision:0})
    return run(context)
  } finally {db.close()}
}

/** 发送独立队列决定。测试不得把空回执或服务拒绝当作已启动、已停止或已重试。 */
function queue({service}:Context,command:QueueCommand) {
  const result=service.handle({op:'queue',command,requestId:randomUUID()})
  assert.equal(result.error,undefined)
  assert.ok(result.queue)
  return result.queue.view
}

/** 每次核对只读当前样本的唯一同名行。发送仍用持久化条目与版本凭据，历史行不能指定当前回合。 */
function row(view:QueueView,key:Key) {
  const entries=view.groups.flatMap(group=>group.rows).filter(entry=>entry.title===titles[key])
  assert.equal(entries.length,1)
  return entries[0]
}

/** 不把其他展示字段带回本地服务，旧版命令仅用当时保存的旧令牌复测。 */
function ref({itemId,token}:QueueRow) {return {itemId,token}}

/** 服务历史和计量分开检查。当前视图只含活动项，已归档失败尝试仍属于同一任务的历史消耗。 */
function capture({db}:Context,phase:string,view:QueueView) {
  const {occupied,groups}=view
  const taskCount=db.prepare(`SELECT count(*) AS n FROM queue_attempts a JOIN queue_items q
    ON q.id=a.itemId WHERE q.taskId=? AND a.startedAt IS NOT NULL`)
  const active=db.prepare('SELECT count(*) AS n FROM queue_attempts WHERE startedAt IS NOT NULL AND endedAt IS NULL').get()
  assert.equal(occupied,active?.n)
  // 只保留虚构的名称和本地事实，省略版本令牌、线程、目录、步骤编号与回合。
  const tasks=groups.map(({taskId,goal,version,delivery,status,budget,rows})=>{
    assert.equal(taskCount.get(taskId)?.n,budget.used)
    return {目标:goal,版本:version,交付人:delivery,状态:status,已用:budget.used,剩余:budget.limit-budget.used-budget.held,
      步骤:rows.map(r=>({标题:r.title,执行者:r.executor,状态:r.status,模拟启动:r.attempts}))}
  })
  return {阶段:phase,占用:occupied,任务:tasks}
}

/** 独立模拟申请仅用于核查失效边界。A 在运行中有待批请求，D 仍等待前序，均未获得真实执行授权。 */
function pending({db}:Context,view:QueueView) {
  const grant=db.prepare(`UPDATE org_work SET approvalId=? WHERE id=(SELECT step FROM queue_items WHERE id=?)
    AND approvalId IS NULL AND active=1 AND state=?`)
  assert.equal(grant.run('模拟登录申请',row(view,'A').itemId,'running').changes,1)
  assert.equal(grant.run('模拟复核申请',row(view,'D').itemId,'waiting').changes,1)
}

/** 只查看申请是否已失效和工作是否归档；旧凭据在历史记录中保留，不能附着到新工作。 */
function approvals({db}:Context,view:QueueView) {
  const status=db.prepare(`SELECT active,expired,approvalId IS NOT NULL AS present FROM org_work
    WHERE id=(SELECT step FROM queue_items WHERE id=?)`)
  return (['A','D'] as const).map(key=>{
    const item=status.get(row(view,key).itemId)!
    return {步骤:key,活动:!!item.active,曾申请:!!item.present,失效:!!item.expired}
  })
}

/** 经组织入口引入新参与者，项目负责人和任务交付人均保持原任。 */
function appointNew({service,scope}:Context) {
  const home=service.handle({op:'open',requestId:randomUUID()}).view!.scope
  const project=service.handle({op:'select',requestId:randomUUID(),targetId:scope,scopeId:home.id,revision:home.revision}).view!
  const result=service.handle({op:'appoint',requestId:randomUUID(),scopeId:scope,revision:project.scope.revision,
    botName:'小周',engine:'Antigravity',skills:['项目跟进']})
  assert.equal(result.error,undefined)
  return result.view!.posts.find(p=>p.name==='小周')!.id
}

/** 经受限分工协议核对。返回独立副本，避免测试修改本地服务尚未发布的预览。 */
function plan({service}:Context,command:PlanCommand) {
  const answer=service.handle({op:'plan',requestId:randomUUID(),command})
  assert.equal(answer.error,undefined)
  assert.ok(answer.plan)
  return structuredClone(answer.plan)
}

/** 传回原窗口的版本和核对号，不能凭表单自行指定下一版。 */
function edit(context:Context,model:PlanModel,edit:PlanEdit) {
  const {sessionId,draftId,revision,baseVersion}=model
  return plan(context,{kind:'edit',scopeId:context.scope,sessionId,draftId,revision,baseVersion,edit})
}

/** 改派仅替换开发项。核对差异必须包括 A 及 D，并排除不依赖开发结果的 C。 */
function proposal(context:Context) {
  const postId=appointNew(context)
  const current=plan(context,{kind:'inspect',scopeId:context.scope,entry:'project',taskId:context.taskId}).model!
  const draft=edit(context,current,{kind:'rebase'}).model!
  draft.form.steps[0].postId=postId
  const checked=edit(context,draft,{kind:'review',form:draft.form}).model!
  // 新参与者的新引擎必须进入本次核对，不能按旧任的默认值显示。
  assert.deepEqual(checked.review?.affected,['A','D'])
  assert.ok(checked.review?.changes.some(line=>line.includes('小周')&&line.includes('Antigravity')))
  return checked
}

/** C 已完成使刚才的工作快照过时。用户须重新比较再确认，只有最新决定能创建新版。 */
function confirm(context:Context,checked:PlanModel) {
  const stale=edit(context,checked,{kind:'confirm',reviewId:checked.reviewId!})
  assert.ok(stale.problem)
  assert.equal(stale.model?.reviewId,undefined)
  assert.equal(stale.model?.history.versions.length,1)
  // 沿用用户填写的改派内容，同时重新读取工作事实。旧核对号不得在刷新后重新有效。
  const draft=edit(context,stale.model!,{kind:'rebase',form:checked.form}).model!
  const renewed=edit(context,draft,{kind:'review',form:draft.form}).model!
  assert.notEqual(renewed.reviewId,checked.reviewId)
  assert.equal(edit(context,renewed,{kind:'confirm',reviewId:renewed.reviewId!}).version,2)
  return stale.problem
}

/** 新版旧项分别定位实际尝试、线程及回合。名称相同时不能据此将失败历史挂到新人。 */
function assertNewAttempt({db}:Context,old:QueueRow,next:QueueRow) {
  const original=db.prepare('SELECT id,threadId,turnId,state FROM queue_attempts WHERE itemId=?')
  const prior=original.get(old.itemId)!,fresh=original.get(next.itemId)!
  assert.equal(prior.state,'failed')
  assert.equal(fresh.state,'running')
  for (const field of ['id','threadId','turnId']) assert.notEqual(prior[field],fresh[field])
}

/** 重试或回报旧版均必须得到明确拒绝，不接受通用系统故障代替校验。 */
function reject({service}:Context,command:QueueCommand) {
  const reply=service.handle({op:'queue',requestId:randomUUID(),command})
  assert.ok(reply.error==='REVISION_CONFLICT'||reply.error==='SCOPE_DENIED')
  return reply.error
}

/** 重新确认后再次调度，失败消耗仍计入任务。原 C 的已完成事实保留，D 不得绕开额度。 */
function dispatchNew(context:Context,obsolete:QueueView) {
  const before=queue(context,{kind:'list'})
  const old=row(obsolete,'A')
  assert.equal(before.groups[0].version,2)
  assert.equal(row(before,'A').executor,'小周')
  assert.equal(row(before,'A').attempts,0)
  // C 在首版已完成，必须沿用原条目；同名新建会掩盖改版时误清除的历史尝试。
  assert.equal(row(before,'C').itemId,row(obsolete,'C').itemId)
  const history=[capture(context,'已确认第二版，尚未调度新人',before)]
  // 旧失败工作和从未启动的复核均已归档，新工作均没有继承旧申请。
  for (const key of ['A','D'] as const) assert.notEqual(row(before,key).itemId,row(obsolete,key).itemId)
  const expired=approvals(context,obsolete),fresh=approvals(context,before)
  assert.ok(expired.every(r=>r.曾申请&&r.失效&&!r.活动))
  assert.ok(fresh.every(r=>!r.曾申请&&r.活动))
  // 分别在新人启动前提交旧重试、启动后提交旧完成回执，验证两种时序都无法操作新尝试。
  const retry=reject(context,{kind:'act',action:'retry',...ref(old)})
  const started=queue(context,{kind:'dispatch'})
  assertNewAttempt(context,old,row(started,'A'))
  const late=reject(context,{kind:'sample',signal:'done',...ref(old)})
  history.push(capture(context,'新人使用新线程启动，拒绝旧版回执',started))
  // 旧版回报到达后，新 A 必须仍可由自己的回合完成，D 受限于剩余额度。
  const finished=queue(context,{kind:'sample',signal:'done',...ref(row(started,'A'))})
  assert.equal(row(finished,'D').status,'等待额度')
  assert.equal(finished.groups[0].budget.used,3)
  history.push(capture(context,'新版开发完成，复核等待共享额度',finished))
  // 额度修订沿任务延续，不能因方案已到第二版就重置预算或抹掉旧版失败消耗。
  const added=queue(context,{kind:'budget',taskId:context.taskId,version:2,amount:1,revision:1})
  assert.equal(row(added,'D').attempts,0)
  // 追加仅释放额度条件。后续仍由独立调度决定启动，不能把模拟完成当成用户验收。
  const review=queue(context,{kind:'dispatch'})
  assert.equal(row(review,'D').status,'执行中')
  const result=queue(context,{kind:'sample',signal:'done',...ref(row(review,'D'))})
  assert.equal(result.groups[0].budget.used,4)
  assert.ok(result.groups[0].rows.every(step=>step.status==='已完成'&&step.attempts===1))
  assert.equal(result.groups[0].status,'待核对成果')
  return {原申请:expired,新版申请:fresh,旧版重试:retry,旧版迟到回执:late,尝试线程回合均已更换:true,
    过程:[...history,capture(context,'模拟复核完成，未验收',result)],事件:events(result)}
}

/** 只投影队列事件的时点和模拟步骤标题，不写入请求号、凭据、线程或路径。 */
function events(view:QueueView) {
  return [...view.events].reverse().map(event=>({顺序:event.seq,时点:event.at,标题:event.title,事件:event.label}))
}

/** 先按首版运行，再观察失败与独立推进。新参与者的变更必须由用户另行确认。 */
function failure(context:Context) {
  const active=queue(context,{kind:'dispatch'})
  assert.equal(row(active,'D').status,'等待依赖')
  assert.equal(active.occupied,2)
  pending(context,active)
  const before=queue(context,{kind:'list'})
  // 先证明两项待批仍有效，再观察失败事件；不能把未创建过的申请误判为已失效。
  assert.ok(approvals(context,before).every(r=>r.曾申请&&!r.失效))
  const history=[capture(context,'首版开发与独立项并行，复核等待依赖',before)]
  const failed=queue(context,{kind:'sample',signal:'failed',...ref(row(before,'A'))})
  // 失败后 D 暂停且从未启动，C 保留独立执行资格。原操作申请和下游待批均立即失效。
  assert.equal(row(failed,'A').status,'失败')
  assert.equal(row(failed,'D').status,'已暂停')
  assert.equal(row(failed,'D').attempts,0)
  assert.equal(row(failed,'C').status,'执行中')
  assert.ok(approvals(context,failed).every(r=>r.活动&&r.曾申请&&r.失效))
  // 在改派前留存原版失败现场，后续复测使用该版签发的令牌。
  history.push(capture(context,'开发失败，依赖复核暂停，独立项执行中',failed))
  const checked=proposal(context)
  // 旧申请已经失效，不能凭已经核对但尚未确认的改派草案恢复旧操作。
  const denied=reject(context,{kind:'act',action:'retry',...ref(row(failed,'A'))})
  const waiting=queue(context,{kind:'dispatch'})
  // 仅核对或重按调度不会应用变更。C 的独立完成将使预览过期，必须重新核对。
  assert.equal(waiting.groups[0].version,1)
  assert.equal(row(waiting,'A').executor,'小林')
  assert.equal(row(waiting,'A').attempts,1)
  const completed=queue(context,{kind:'sample',signal:'done',...ref(row(waiting,'C'))})
  history.push(capture(context,'未确认变更，独立项完成',completed))
  // 更换执行者不改变项目联系人和任务交付人，旧版记录按原责任人回查。
  const warning=confirm(context,checked)
  const result=dispatchNew(context,completed)
  const {versions}=readPlanHistory(context.db,context.scope,context.taskId)
  assert.deepEqual(versions.map(v=>v.review.snapshot.delivery),['小林','小林'])
  return {旧方案继续:denied,过期核对:warning,差异:checked.review!.changes,影响:checked.review!.affected,
    确认时点:versions.map(v=>v.confirmedAt),...result,过程:[...history,...result.过程]}
}

/** 同一项目的两项任务并行，暂停第一项时分别核实两个活动尝试，另一任务可继续并完成。 */
function pause(context:Context) {
  const active=queue(context,{kind:'dispatch'})
  const task=active.groups.find(g=>g.taskId===context.taskId)!
  assert.equal(active.occupied,3)
  const history=[capture(context,'两项任务独立并行',active)]
  const pausing=queue(context,{kind:'taskPause',taskId:context.taskId,token:task.token,version:task.version})
  assert.equal(pausing.occupied,3)
  // 暂停请求保留 A、C 占用，D 不能继续。B 既没有改派，也没有收到停止动作。
  assert.deepEqual(['A','D','C','B'].map(key=>row(pausing,key as Key).status),['停止中','已暂停','停止中','执行中'])
  assert.equal(row(pausing,'B').itemId,row(active,'B').itemId)
  history.push(capture(context,'仅请求暂停登录任务',pausing))
  // 故意让 B 的完成夹在 A 与 C 的停止回执之间，检查跨任务交错时能否逐次释放正确的名额。
  const one=queue(context,{kind:'sample',signal:'stopped',...ref(row(pausing,'A'))})
  assert.equal(one.occupied,2)
  const other=queue(context,{kind:'sample',signal:'done',...ref(row(one,'B'))})
  // 另一项任务的完成不能代替本任务尚缺的停止终态。
  assert.equal(row(other,'B').status,'已完成')
  assert.equal(other.occupied,1)
  history.push(capture(context,'翻页任务先完成，登录仍有一项待停',other))
  const last=queue(context,{kind:'sample',signal:'stopped',...ref(row(other,'C'))})
  assert.equal(last.occupied,0)
  assert.equal(row(last,'D').attempts,0)
  history.push(capture(context,'两份停止回执齐备',last))
  return {过程:history,事件:events(last)}
}

if (process.env.BANDI_QUEUE_FAILURE==='evidence') {
  // 仅独立脚本显式要求时向父进程输出，常规测试不写项目证据目录。
  process.stdout.write(JSON.stringify({工作项:'QUEUE-01 · T05、T06',运行时:'Electron '+process.versions.electron,
    范围:'全新内存库与本地服务。启动、待批申请、失败及完成均为模拟，未调用真实设备、客户端或授权操作。',
    失败改派:isolated(false,failure),单任务暂停:isolated(true,pause)}))
} else {
  test('T05 开发失败，依赖暂停，独立项推进；改派核对、确认和额度分别生效',()=>{isolated(false,failure)})
  test('T06 整项暂停只影响所选任务，其他任务仍完成且各占用独立释放',()=>{isolated(true,pause)})
}

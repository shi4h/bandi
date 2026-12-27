import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'

const goals=['A 商城新增登录','B 订单修复翻页','C 报表分析慢查询']
const body='仅模拟短信，验证码 5 分钟有效'

/** 只在内存构建此文件及其本地依赖。子进程无业务配置、无客户端路径，正常退出后才保存脱敏报告。 */
function launch() {
  const load=createRequire(resolve('scripts/plan-signals.mjs'))
  const {outputFiles}=load('esbuild').buildSync({entryPoints:['scripts/plan-signals.mjs'],
    bundle:true,platform:'node',target:'node24',write:false})
  const result=spawnSync(load('electron'),['-'],{input:outputFiles[0].contents,encoding:'utf8',
    env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',ELECTRON_RUN_AS_NODE:'1'}})
  // 内部任务、回合和请求编号仅在断言时使用。拒绝写入意外带有主机路径或原始编号的证据。
  assert.equal(result.status,0,result.stderr)
  const report=JSON.parse(result.stdout)
  assert.doesNotMatch(result.stdout,/[a-z]:[\\/]|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|\/(?:home|Users|tmp)\//i)
  mkdirSync('docs/evidence/p2-plan',{recursive:true})
  writeFileSync('docs/evidence/p2-plan/模拟回执.json',JSON.stringify(report,null,2)+'\n')
  for (const row of report.场景) console.log(row.条件,row.事件.map(e=>e.事实).join(' → '))
}

/** 内部样本回执仍须有独立事务。预期拒绝也回滚，避免错误样本给下一次验证留下证据。 */
function write(db,action) {
  db.exec('BEGIN')
  try {
    action()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** 本机组织协议负责拆单、核对和确认。保留本次请求号，以便执行端另行证明收到的是原补充。 */
function request(service,command,expected) {
  const requestId=randomUUID()
  const reply=service.handle({op:'plan',requestId,command})
  assert.equal(reply.requestId,requestId)
  assert.equal(reply.error,expected)
  if (expected) return
  assert.ok(reply.plan)
  return {...structuredClone(reply.plan),requestId}
}

/** 绑定窗口核对号与原草案修订，不能仅凭任务名称或回合编号发布新版本。 */
function edit(service,model,edit,expected) {
  const {sessionId,context,draftId,revision,baseVersion}=model
  return request(service,{kind:'edit',sessionId,scopeId:context.scope.id,draftId,revision,baseVersion,edit},expected)
}

/** 每份场景均重新建内存库和三个独立项目，不绑定文件系统或载入已存在的组织。 */
function projects(db,records) {
  const scopes=goals.map(()=>randomUUID())
  write(db,()=>{
    db.exec('CREATE TABLE bots(id TEXT,name TEXT,enabled INTEGER)')
    records.initializeOrg(db,randomUUID())
    for (const [i,id] of scopes.entries()) {
      // 每个任务只有本项目的首任和步骤，名字与窗口样本一致，但不共用数据库。
      db.prepare("INSERT INTO org_scopes(id,name,kind) VALUES(?,?,'project')").run(id,['A 商城','B 订单','C 报表'][i])
      records.appoint(db,records.scopeOf(db,id),{botName:['小林','小徐','小谭'][i],engine:'Codex',skills:['项目跟进']},true)
    }
  })
  return scopes
}

/** 从混合消息生成三稿并分别确认。登录首项和其下游核对项分开，以便区分已启动和未启动事实。 */
function confirmTasks(service,scopes) {
  const message=goals.join('，')
  const {parts}=request(service,{kind:'split',message})
  assert.deepEqual(parts.map(row=>row.scopeId),scopes)
  const {draftIds}=request(service,{kind:'batch',message,items:parts.map(({index,scopeId})=>({index,scopeId}))})
  return scopes.map((scopeId,i)=>{
    const {model}=request(service,{kind:'open',entry:'hub',scopeId,draftId:draftIds[i]})
    const {form}=model
    assert.equal(form.goal,goals[i])
    assert.equal(form.steps[0].input,goals[i])
    // 将输入和验收绑定到本项目，另外两项从始至终都没有收到 A 的短信要求。
    form.acceptance=['检查登录和有效期','核对翻页边界','核对慢查询范围'][i]
    if (!i) form.steps.push({...form.steps[0],key:'check',title:'核对有效期',dependsOn:[form.steps[0].key]})
    const checked=edit(service,model,{kind:'review',form}).model
    const result=edit(service,checked,{kind:'confirm',reviewId:checked.reviewId})
    assert.equal(result.version,1)
    return {scope:scopeId,taskId:result.taskId,key:form.steps[0].key}
  })
}

/** 在样本表登记单个虚构尝试。只接受明确处于等待的步骤，不向引擎发起调用，也不模拟实际占用额度。 */
function start(db,task,step) {
  const attemptId=randomUUID(),threadId=randomUUID(),turnId=randomUUID()
  write(db,()=>{
    const started=db.prepare("UPDATE org_work SET state='running' WHERE scope=? AND id=? AND active=1 AND state='waiting'")
    assert.equal(started.run(task.scope,step.id).changes,1)
    db.prepare('INSERT INTO plan_sample_attempts VALUES(?,?,?,?,?,?,?)')
      .run(task.scope,task.taskId,1,step.id,attemptId,threadId,turnId)
  })
  return {attemptId,threadId,turnId,receiptId:randomUUID()}
}

/** 每个阶段直接从数据库投影。尝试数和原版工作号用于排除追加时自动重发或误改旁支。 */
function observe(env,phase) {
  const {db,api,tasks,series}=env
  const states=tasks.map(({scope,taskId},index)=>{
    const history=api.readPlanHistory(db,scope,taskId)
    const steps=api.listWork(db,scope)
    const attempts=db.prepare('SELECT count(*) AS n FROM plan_sample_attempts WHERE scope=? AND taskId=?').get(scope,taskId).n
    // 模拟端每项最多启动一次。另一项目未被重建、暂停，也不会在历史中遇到 A 的正文。
    assert.ok(attempts<=1)
    if (index) {
      assert.deepEqual(history,env.original[index])
      assert.equal(steps[0].id,env.initial[index][0].id)
    }
    return {版本:history.versions.at(-1).version,步骤:steps.map(s=>s.status),模拟尝试:attempts}
  })
  series.push({阶段:phase,A:states[0],B:states[1],C:states[2]})
  return states[0]
}

/** 仅本机测试夹具检查五分钟临界点，不连接短信系统。成果、验收口径及两项检查缺一均不得标记已验证。 */
function verify(env,decision) {
  const {db,api,tasks:[a]}=env
  const {form}=api.readPlanHistory(db,a.scope,a.taskId).versions.at(-1).review.snapshot
  assert.ok(form.steps[0].input.includes(body))
  const seconds=[299,300,301].map(elapsed=>({秒:elapsed,模拟有效:elapsed<5*60}))
  assert.deepEqual(seconds.map(row=>row.模拟有效),[true,false,false])
  // 虚构成果版本独立于方案号。只在内存中登记本次检查，不产生真实代码改动或验收。
  const artifactId=randomUUID(),changeRef='模拟登录时效边界'
  db.prepare('INSERT INTO plan_sample_artifacts VALUES(?,?,?,?,?,?)').run(a.scope,a.taskId,2,artifactId,7,changeRef)
  const results=[{key:a.key,passed:true,evidence:body},{key:'check',passed:true,evidence:JSON.stringify(seconds)}]
  const check={...decision,requestId:randomUUID(),baseVersion:2,artifactId,artifactVersion:7,changeRef,results,acceptance:form.acceptance}
  /** 单独提交每组成果证据，失败不得产生验证事件。 */
  function prove(input) {write(db,()=>api.verifySampleChange(db,a.scope,input))}
  assert.throws(()=>prove({...check,artifactVersion:6}),/REVISION_CONFLICT/)
  assert.throws(()=>prove({...check,results:results.slice(0,1)}),/INVALID_REQUEST/)
  assert.equal(api.readPlanHistory(db,a.scope,a.taskId).events.at(-1).label,'已纳入计划')
  prove(check)
  return {模拟成果版本:7,核对项数:results.length,边界:seconds,错成果及缺项均被拒绝:true}
}

/** 第二窗口从同一版另提变更，第一窗口提交后，迟到确认必须冲突，服务不得创建第三版。 */
function publish(env,recorded) {
  const {db,api,main,tasks:[a]}=env
  const other=new api.OrganizationService(db,true)
  const home=other.handle({op:'open',requestId:randomUUID()}).view.scope
  other.handle({op:'select',requestId:randomUUID(),scopeId:home.id,targetId:a.scope,revision:home.revision})
  const current=request(other,{kind:'inspect',entry:'project',scopeId:a.scope,taskId:a.taskId}).model
  const draft=edit(other,current,{kind:'rebase'}).model
  draft.form.feedback='另一个窗口的核对意见'
  const rival=edit(other,draft,{kind:'review',form:draft.form}).model
  // 当前项已有独立接收与安全停止回执。修改验收时完整展示差异，发布前不能写入已纳入事件。
  const form={...recorded.form,acceptance:body}
  const reviewed=edit(main,recorded,{kind:'review',form}).model
  assert.deepEqual(reviewed.review.affected,[a.key,'check'])
  const reply=edit(main,reviewed,{kind:'confirm',reviewId:reviewed.reviewId})
  assert.equal(reply.version,2)
  // 另一窗没有资格用自己的旧核对号覆盖版本 2，即使两窗在同一机器和同一项目中。
  const late=edit(other,rival,{kind:'confirm',reviewId:rival.reviewId})
  assert.ok(late.problem)
  assert.equal(late.model.reviewId,undefined)
  assert.equal(api.readPlanHistory(db,a.scope,a.taskId).versions.length,2)
}

/** 登录已有一个模拟尝试，下游持有模拟待批编号。记录补充后只启动 B 和 C 的独立样本，复查 A 不被重发。 */
function record(env) {
  const {db,api,main,tasks:[a,b,c],initial}=env
  const receipt=start(db,a,initial[0][0])
  db.prepare("UPDATE org_work SET approvalId='模拟待审批' WHERE scope=? AND id=?").run(a.scope,initial[0][1].id)
  assert.equal(api.listWork(db,a.scope)[1].approvalExpired,false)
  observe(env,'三项已确认，登录模拟执行中')
  const model=request(main,{kind:'append',scopeId:a.scope,entry:'hub',taskId:a.taskId,baseVersion:1,body}).model
  const result=edit(main,model,{kind:'record',body,affected:[a.key]})
  assert.equal(api.listWork(db,a.scope)[1].approvalExpired,true)
  assert.deepEqual(observe(env,'已记录，旧模拟申请失效').步骤,['待核实','已暂停'])
  // A 停在待核实期间，B、C 保持原工作并能分别登记模拟尝试。没有实际运行客户端。
  start(db,b,initial[1][0])
  start(db,c,initial[2][0])
  for (const {scope} of [b,c]) assert.equal(api.listWork(db,scope)[0].status,'执行中')
  const checked=edit(main,result.model,{kind:'review',form:result.model.form}).model
  edit(main,checked,{kind:'confirm',reviewId:checked.reviewId},'OUTCOME_UNKNOWN')
  assert.equal(observe(env,'缺回执拒绝发布，另两项独立推进').模拟尝试,1)
  return {receipt,checked,decision:{taskId:a.taskId,draftId:checked.draftId,baseVersion:1,original:result.requestId}}
}

/** 支持时先接收再停止。不支持时不向运行中回合插入，只模拟安全暂停后向原执行者另行核实收到要求。 */
function acknowledge(env,direct,{receipt,checked,decision},signal) {
  const first=direct?'received':'stopped',last=direct?'stopped':'received'
  signal(first,receipt)
  const state=observe(env,direct?'单独接收，停止未核实':'单独核实停止，尚未接收')
  assert.equal(state.步骤[0],direct?'待核实':'已暂停')
  // 接收和安全停止互不替代。任意一份单独的证据都不足以发布，复用同一份回执也要失败。
  const latest=edit(env.main,checked,{kind:'review',form:checked.form}).model
  edit(env.main,latest,{kind:'confirm',reviewId:latest.reviewId},'OUTCOME_UNKNOWN')
  assert.throws(()=>signal(last,receipt),/INVALID_REQUEST/)
  signal(last,{...receipt,receiptId:randomUUID()})
  // 两项齐备也不自动确认新版，更不能拿旧回合更新新版。
  assert.equal(observe(env,'两份独立回执已齐，尚未确认').版本,1)
  publish(env,latest)
  assert.throws(()=>signal('received',{...receipt,receiptId:randomUUID()}),/REVISION_CONFLICT/)
  assert.equal(observe(env,'模拟用户确认新版，旧回合与另一窗旧决定被拒绝').版本,2)
  return {...verify(env,decision),单份回执及重复回执均拒绝:true}
}

/** 仅投影已确认方案的虚构名称、步骤与验收口径，不导出任职编号、请求号或执行器配置。 */
function summary({versions}) {
  assert.equal(versions.length,1)
  const {version,confirmedAt,review:{snapshot:{form,delivery}}}=versions[0]
  return {目标:form.goal,版本:version,确认时点:confirmedAt,交付人:delivery,步骤:form.steps.map(s=>s.title),验收条件:form.acceptance}
}

/** 用一份新的内存库重放指定条件。只注入每种条件有依据的回执，未知条件留在原版，不推测已停止。 */
function scenario(api,condition) {
  const db=new api.DatabaseSync(':memory:')
  try {
    const main=new api.OrganizationService(db)
    const tasks=confirmTasks(main,projects(db,api))
    const original=tasks.map(row=>api.readPlanHistory(db,row.scope,row.taskId))
    const initial=tasks.map(row=>api.listWork(db,row.scope))
    // 先固定三个项目各自的已确认方案，再模拟首个登录尝试和本次追加。
    const env={db,main,api,tasks,initial,original,series:[]}
    const sample=record(env)
    const [{scope,taskId}]=tasks
    /** 每个模拟回执独立持久化，须命中原任务、原补充、尝试、线程和回合。 */
    function signal(kind,row) {
      write(db,()=>api.observeSampleSignal(db,scope,{...sample.decision,kind,requestId:randomUUID(),receipts:[row]}))
    }
    for (const key of ['attemptId','turnId','threadId'])
      assert.throws(()=>signal('received',{...sample.receipt,[key]:randomUUID()}),/REVISION_CONFLICT/)
    // 仅在能模拟可靠接收及安全停止时推进新版。错目标检查不能反过来生成一份有效回执。
    const report={条件:condition,初始方案:original.map(summary),阶段:env.series,旧模拟申请已失效:true,
      目标:'A 登录首版的原模拟尝试、原线程及原回合',错尝试及错线程及错回合均拒绝:true}
    if (condition!=='结果未知') report.验证=acknowledge(env,condition==='支持直接追加',sample,signal)
    const history=api.readPlanHistory(db,scope,taskId)
    const labels=history.events.map(row=>row.label)
    const order=condition==='支持直接追加'?['已接收','已核实停止']:['已核实停止','已接收']
    const expected=condition==='结果未知'?[]:[...order,'已纳入计划','已验证']
    assert.deepEqual(labels,['已确认','已记录，等待接收',...expected])
    // 只导出虚构事实和观察时点。无回执时既不能释放原尝试，也不能新增计划或模拟验证。
    if (!expected.length) assert.deepEqual(observe(env,'未重发，保留待核实'),{版本:1,步骤:['待核实','已暂停'],模拟尝试:1})
    return {...report,事件:history.events.map(e=>({事实:e.label,版本:e.version,时点:e.at}))}
  } finally {db.close()}
}

/** 只在已安装的 Electron Node 进程载入内存构建。导出清单按白名单组织，不含执行器、真实设备或磁盘业务库。 */
async function run() {
  const api={...await import('node:sqlite'),...await import('../desktop/orgRecords.ts'),
    ...await import('../desktop/organization.ts'),...await import('../desktop/orgWork.ts'),...await import('../desktop/planWork.ts')}
  const report={工作项:'PLAN-01',运行时:'Electron '+process.versions.electron,任务:goals,补充:body,
    范围:'仅验证本地服务和模拟回执。B、C 使用原步骤登记独立模拟尝试。模拟执行、审批及成果都在内存中，不代表真实执行或用户验收。',
    未验证:['客户端协议、实际线程及回合','真实代码写入、短信发送及设备','实际队列、额度及费用','用户验收'],
    实际引擎调用:0,实际短信发送:0,真实业务文件改动:0,
    场景:['支持直接追加','明确不支持直接追加','结果未知'].map(condition=>scenario(api,condition))}
  process.stdout.write(JSON.stringify(report))
}

if (process.versions.electron) run().catch(error=>{console.error(error);process.exitCode=1})
else launch()

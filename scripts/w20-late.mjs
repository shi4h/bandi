import assert from 'node:assert/strict'
import {lstatSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {listenLate} from './w20-late-pipe.mjs'
import {offlineRuntime} from './w20-roles.mjs'

const labels={running:'执行中',stopping:'停止中',unknown:'待核实'}

/** 首窗注册过的物理库只能原位重开。每次查证前复核目录和文件身份，拒绝同名替换、链接及其他工作区。 */
function identity({root,profile,database}){
  const parent=tmpdir()
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  return [parent,root,profile,database].map(path=>{
    const info=lstatSync(path,{bigint:true})
    assert.ok(realpathSync.native(path)===path&&(path===database?info.isFile()&&info.nlink===1n:info.isDirectory()))
    return [info.dev,info.ino,info.birthtimeNs].join('/')
  }).join('|')
}

/** 只读原任务的唯一预留、已用额度、分工关联及事件。返回原始身份的本轮摘要，不向验收结果暴露任何标识。 */
export function evidence({app},{profile,database,task,item,attempt,state}){
  const {join}=process.getBuiltinModule('node:path')
  const {createHash}=process.getBuiltinModule('node:crypto')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_STORE')
    const count=name=>db.prepare('SELECT count(*) n FROM '+name).get().n
    // 单题没有目录访问、写测、复核或任何其他执行路径。分工关联在真实领取时就有，不能把它当成已收到模型结果。
    for(const name of ['auth_actions','review_tasks','org_resources','task_runs','attempts','plan_sample_artifacts'])
      if(count(name))throw Error('WRONG_ACTION')
    for(const name of ['queue_calls','queue_budgets','queue_items','queue_attempts','plan_versions','org_work',
      'lead_tasks','plan_sample_attempts','plan_events'])if(count(name)!==1)throw Error('WRONG_COUNT')
    const row=db.prepare(`SELECT i.id,i.step,i.taskId,i.scope,i.source,i.lane,a.id AS attempt,a.threadId,
      a.turnId,a.startedAt,c.reservedAt,v.mapping,v.review,p.botId FROM queue_live i
      JOIN queue_attempts a ON a.itemId=i.id AND a.id=i.attemptId AND a.state=i.state
      JOIN queue_calls c ON c.attemptId=a.id AND c.taskId=i.taskId AND c.scope=i.scope AND c.sessionId=i.lane
      JOIN queue_budgets b ON b.taskId=i.taskId AND b.scope=i.scope AND c.revision=b.revision
      JOIN plan_sample_attempts r ON r.attemptId=a.id AND r.taskId=i.taskId AND r.step=i.step AND r.scope=i.scope
        AND r.threadId=a.threadId AND r.turnId=a.turnId AND r.version=1
      JOIN plan_versions v ON v.taskId=i.taskId AND v.scope=i.scope AND v.version=r.version
      JOIN org_work w ON w.id=i.step AND w.active=1 AND w.scope=i.scope AND w.plan=v.workGroup
      JOIN org_posts p ON p.scope=w.scope AND p.id=w.postId AND p.active=1
        AND p.id=json_extract(i.source,'$.postId') AND p.permission=json_extract(i.source,'$.permission')
      WHERE i.id=? AND i.taskId=? AND a.id=? AND i.state=? AND w.state=? AND w.approvalId IS NULL
        AND b.ceiling=1 AND b.amount=1 AND c.state='started' AND c.paths='[]'
        AND a.startedAt IS NOT NULL AND a.endedAt IS NULL`).get(item,task,attempt,state,state==='unknown'?'unknown':'running')
    if(!row)throw Error('WRONG_ATTEMPT')
    // 源工作和首版分工不因打断改变。重启后撤销调度标记，已用额度和未决尝试仍属原题。
    const source=JSON.parse(row.source)
    if(source.engine!=='Codex'||source.paths.length||source.scope!==row.scope||source.version!==1||
      source.taskId!==task||source.step!==row.step||new Map(JSON.parse(row.mapping)).get('columns')!==row.step)
      throw Error('WRONG_SOURCE')
    const events=db.prepare('SELECT seq,at,itemId,attemptId,label,detail FROM queue_events ORDER BY seq').all()
    const expected=['已排队','用户追加额度','已预留','只读核对已启动']
    if(state==='stopping'||state==='unknown')expected.push('已请求打断')
    if(state==='unknown')expected.push('迟到回报未采纳','结果待核实')
    // 逐项核对事件而不只统计终态，杜绝旧回报先完成再被未知覆盖，以及重开另造预留。
    if(!['running','stopping','unknown'].includes(state)||events.length!==expected.length||events.some((e,i)=>
      e.label!==expected[i]||e.itemId!==item||e.attemptId!==(i<2?null:attempt)))throw Error('WRONG_ORDER')
    // 旧版只收到断管也会进待核实。新验收必须确认原服务登记了拒收原因，且重开前后同一条事件没有变动。
    const late=events.find(e=>e.label==='迟到回报未采纳')
    if(late&&(late.detail!=='已请求打断，原回报不用于完成结算。'||!Number.isSafeInteger(late.seq)||
        !Number.isFinite(Date.parse(late.at))))throw Error('WRONG_REASON')
    const stamp=createHash('sha256').update(JSON.stringify(row)).digest('hex')
    return {stamp,event:late?createHash('sha256').update(JSON.stringify(late)).digest('hex'):null}
  }finally{db.close()}
}

/** 按原窗的公开只读命令复查原卡。未决项没有恢复、重试、模拟信号或其他发送权。 */
async function inspect(work,state){
  const {ui,task,item,attempt}=work
  assert.ok(identity(ui)===work.seal)
  const {app,page,database,profile}=ui
  const view=await page.evaluate(async({task,item})=>{
    const requestId=crypto.randomUUID(),reply=await window.organization({op:'queue',requestId,command:{kind:'list'}})
    if(reply.requestId!==requestId||reply.error||!reply.queue)throw Error('LIST')
    const {capacity,occupied,simulated,groups,reading,events}=reply.queue.view
    const group=groups[0],row=group?.rows[0]
    if(groups.length!==1||group.taskId!==task||group.version!==1||group.rows.length!==1||
      row.itemId!==item||row.engine!=='Codex'||row.reading||reading||row.canFollow||row.signals.length)throw Error('SCOPE')
    const {limit,held,used}=group.budget
    const rejected=events.filter(e=>e.label==='迟到回报未采纳').length
    return {capacity,occupied,simulated,limit,held,used,attempts:row.attempts,status:row.status,actions:row.actions,rejected}
  },{task,item})
  assert.deepEqual(view,{capacity:1,occupied:1,simulated:false,limit:1,held:0,used:1,attempts:1,
    status:labels[state],actions:state==='running'?['stop']:[],rejected:Number(state==='unknown')})
  const observed=await app.evaluate(evidence,{database,profile,task,item,attempt,state})
  // 只在首次准许出站前记录一次摘要，打断前后和重开后均不得修订原身份。
  if(!work.stamp)work.stamp=observed.stamp
  assert.ok(observed.stamp===work.stamp&&identity(ui)===work.seal)
  if(state!=='unknown')return assert.equal(observed.event,null)
  // 还须在本人能看到的队列中逐项回查。首次登记、重开、刷新均须同一事件，不能只凭后台状态推定原因。
  const message=work.panel.locator('.queueDetails .source').filter({hasText:'迟到回报未采纳'})
  await message.getByText('已请求打断，原回报不用于完成结算。',{exact:true}).waitFor()
  assert.equal(await message.count(),1)
  assert.ok(observed.event&&(!work.event||work.event===observed.event))
  work.event=observed.event
}

/** 两次均从主会话可见原卡进入队列。禁止仅按同名任务认领重开后的工作。 */
async function openQueue(work,state){
  const {ui:{page}}=work
  const root=page.locator('main.chat .leadTask[data-task-id]')
  await root.getByRole('heading',{name:'只读核对表头 01',exact:true}).waitFor()
  assert.equal(await root.count(),1)
  const task=await root.getAttribute('data-task-id')
  assert.ok(task&&(!work.task||work.task===task))
  await root.getByText('当前步骤　核对列顺序 · '+labels[state],{exact:true}).waitFor()
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('并发名额　1 / 1',{exact:true}).waitFor()
  const row=panel.locator('[data-queue-task="'+task+'"] [data-queue-item]')
  await row.getByText(labels[state],{exact:true}).waitFor()
  const item=await row.getAttribute('data-queue-item')
  assert.ok(item&&(!work.item||work.item===item))
  Object.assign(work,{task,item,panel,row})
  await inspect(work,state)
}

/** 在回答仍留于本机控制器时核实原条目并明确请求停止。仅停止中且未有终态时交接一次，禁止断管后再接。 */
async function stopAndDeliver(work,deliver){
  const {panel,row}=work
  await inspect(work,'running')
  await button(row,'打断').click()
  const details=panel.locator('.queueDetails')
  await details.getByText('仅当前条目',{exact:true}).waitFor()
  await button(details,'确认打断').click()
  await row.getByText('停止中',{exact:true}).waitFor()
  await inspect(work,'stopping')
  // 服务关闭只证明原管道终止。还要核验原帧的独立拒收事件，不得额外调用、回放或强制收尾。
  await deliver()
  await row.getByText('待核实',{exact:true}).waitFor()
  assert.equal(await row.locator('button').count(),0)
  await inspect(work,'unknown')
}

/** 关闭首窗后只重开原物理库一次。先自动读回，再手动刷新复核，均不签发外发或接收资格。 */
async function reopen(work){
  const app=await work.ui.reopen(),child=app.process()
  let watch
  try{
    const page=await app.firstWindow(),errors=[]
    page.on('pageerror',error=>errors.push(error.name))
    work.ui={...work.ui,app,child,page}
    watch=watchMainWindow(work.ui)
    page.setDefaultTimeout(12000)
    await resize(work.ui,1280)
    await openQueue(work,'unknown')
    await button(work.panel,'刷新队列').click()
    await work.row.getByText('待核实',{exact:true}).waitFor()
    assert.equal(await work.row.locator('button').count(),0)
    await inspect(work,'unknown')
    watch.check()
    assert.deepEqual(errors,[])
  }finally{
    watch?.end()
    await finishFiles({app,profile:work.ui.profile})
    confirmTrialExit(child)
  }
}

/** 仅实装原窗 p1 单题，提议由上层按唯一真实传输取得。应用不注入问答配置，原生预检、收齐和计量均在外层。 */
export async function late({control,launch,runtime}){
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(runtime===process.env.BANDI_CODEX_RUNTIME&&offlineRuntime(runtime))
  const pipe=await listenLate(),work={}
  let watch
  try{
    const ui=work.ui=await launch({mode:'p1',channel:pipe.project})
    watch=watchMainWindow(ui)
    work.seal=identity(ui)
    ui.page.setDefaultTimeout(12000)
    await resize(ui,1280)
    // 原卡必须先于本机握手出现，首个真实投递须等待单一预留、原生绑定和队列已启动全部成立。
    await ui.page.getByRole('heading',{name:'只读核对表头 01',exact:true}).waitFor()
    const deliver=await pipe.wait(control,async attempt=>{
      work.attempt=attempt
      await openQueue(work,'running')
    })
    await stopAndDeliver(work,deliver)
    watch.check()
    assert.deepEqual(ui.errors,[])
  }finally{
    watch?.end()
    pipe.close()
    if(work.ui)await finishFiles(work.ui)
  }
  confirmTrialExit(work.ui.child)
  await reopen(work)
  // 原服务对同一尝试留下独立、可回查的拒收原因。不能把本地打断解释为远端停算。
  return {已核验后打断:true,原管道首次交接:1,服务关闭:true,完成结算:0,待核实:1,占用:1,启动:1,
    已用:1,审批:0,重开:true,原尝试一致:true,重开新增启动:0,自动补发:0,额外窗口:0,
    服务拒绝原因:'已请求打断',原帧已解析:true,迟到未采纳:1,重开原事件一致:true}
}

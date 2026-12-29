import assert from 'node:assert/strict'
import {lstatSync,mkdirSync,readdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {prior,snapshot} from './auth-proof.mjs'
import {attach,locate,panel,read} from './auth-window.mjs'
import {choose,generate,order,row} from './brief-actions.mjs'
import {finishFiles} from './file-window.mjs'
import {button,reference,rows,sameLocation} from './home-check.mjs'
import {verifyTarget} from './project-window.mjs'
import {chooseProject} from './w20-delivery-select.mjs'
import {isolated} from './w20-desk-exercise.mjs'
import {expected,identity} from './w20-project-originals.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {bind} from './w20-transfer.mjs'
import {verifiedFolder} from './win-accept-window.mjs'
import {safeJson,checkImage} from './win-report.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'

const names=['导出服务','乙排班组','丙巡检组'],pair=names.slice(0,2),fields=['待决定数','等待方']
const images=['明选两项','单项待授权','返回原申请'].map(name=>'T15-'+name+'-1280.png')

/** 只接受本轮新建的普通工作区和独占截图目录。文件身份更换、附加窗口、问答计量或旧登记均中止。 */
async function protect(ui,output){
  const root=tmpdir(),before=identity(root)
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root))&&ui.projectDelivery&&ui.project&&ui.git)
  assert.ok(ui.folder===verifiedFolder(ui.app,ui.root)&&ui.sample===join(ui.root,'商城研发'))
  const guard=await bind(ui,output)
  const {template,agreement}=ui.paths
  assert.ok(template===join(ui.sample,'前端','导出模板.csv')&&agreement===join(ui.sample,'服务','字段约定.csv'))
  // 只查本次虚构仓的两份已知小文件，不扫描其他目录。接手后拒绝替身、补样或操作后态。
  const folders=()=>[ui.sample,join(ui.sample,'前端'),join(ui.sample,'服务')].map(path=>identity(path))
  const dirs=folders(),first=identity(template,true),second=identity(agreement,true)
  return ()=>{
    guard()
    assert.ok(isDeepStrictEqual(before,identity(root))&&isDeepStrictEqual(dirs,folders()))
    expected(template,prior,first)
    expected(agreement,'姓名,房间,电话\n',second)
    assert.ok(!lstatSync(join(ui.profile,'meter.jsonl'),{throwIfNoEntry:false}))
  }
}

/** 由原桌面主进程显式安装计数表，结束必销毁。没有页面桥、响应延迟、授权写入或统计文件。 */
async function meter(ui,op,ids=[]){
  const ok=await ui.app.evaluate(({app},{op,profile,ids})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile||'briefProbe' in globalThis)throw Error('WRONG_ROLE')
    const values=globalThis.__T15_READS__
    if(op==='begin'){
      if('__T15_READS__' in globalThis)throw Error('EXTRA_COUNTER')
      Object.defineProperty(globalThis,'__T15_READS__',{value:new Map(),configurable:true})
      return true
    }
    // 只核对实际读取次数。本次以外的任意项目也必须为零，未知编号不能并入未选项。
    if(!(values instanceof Map))throw Error('MISSING_COUNTER')
    if(op==='end'){
      values.clear()
      return delete globalThis.__T15_READS__
    }
    if(op==='empty')return values.size===0
    if(op!=='counts'||ids.length!==2||ids[0]===ids[1]||values.size!==2)return false
    return ids.every(id=>values.get(id)===1)
  },{op,profile:ui.profile,ids})
  assert.equal(ok,true)
}

/** 本机只读原件。联查总览原项、双仓实际任职授权、唯一申请与唯一回合，返回不含正文的短期核对摘要。 */
function approval({app},{profile,database,key,names,ids,denied,approvalId}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
  const eq=process.getBuiltinModule('node:util').isDeepStrictEqual
  const {scopeId,taskId,version,stepId}=key
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 每组只有一个工作项目和两个独立空项目。原项目现任仅有前端，不能据此返回复核人的双仓范围。
    const scopes=db.prepare(`SELECT s.id,s.name,b.name owner,p.id post FROM org_scopes s
      JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId AND p.active=1
      JOIN org_bots b ON b.id=p.botId AND b.home=s.id
      JOIN org_lead_terms t ON t.scope=s.id AND t.postId=p.id AND t.leadRevision=s.leadRevision AND t.endedAt IS NULL
      WHERE s.kind='project' ORDER BY s.rowid`).all()
    if(count('org_scopes')!==4||scopes[0]?.id!==scopeId||!eq(scopes.map(s=>s.name),names)||
      !eq(scopes.map(s=>s.owner),['小林','小竹','小光']))throw Error('WRONG_LEADS')
    // 乙和丙都是空项目。按显示名称或空卡数量比对会漏过二者被调换，必须核对数据库里首任实际所属的原项目。
    if(ids&&!eq(ids,scopes.slice(0,2).map(s=>s.id)))throw Error('WRONG_SELECTION')
    const permissions=db.prepare(`SELECT b.name,r.alias FROM org_grants g JOIN org_resources r
      ON r.id=g.resource AND r.scope=g.scope AND r.active=1 JOIN org_posts p ON p.id=g.postId AND p.scope=g.scope
      JOIN org_bots b ON b.id=p.botId WHERE p.active=1 AND g.scope=?`).all(scopeId)
    if(count('org_grants')!==3||count('org_resources')!==2||
      !eq(permissions.map(r=>r.name+r.alias).sort(),['小林前端','阿宁前端','阿宁服务'].sort()))throw Error('WRONG_GRANTS')
    // 仅此开发步骤用前端。独立复核还需服务目录，不能把不可见的下游当成本次等待授权。
    const selected=db.prepare(`SELECT w.id,w.postId,w.hasAttempt,w.approvalId,r.alias FROM org_work w
      JOIN org_work_resources u ON u.scope=w.scope AND u.step=w.id
      JOIN org_resources r ON r.scope=w.scope AND r.id=u.resource WHERE w.scope=? AND w.active=1`).all(scopeId)
    const pending=selected.filter(row=>row.id===stepId)
    if(selected.length!==3||pending.length!==1||pending[0].alias!=='前端'||pending[0].postId!==scopes[0].post||
      selected.some(row=>row.id!==stepId&&row.hasAttempt!==0))throw Error('WRONG_STEPS')
    // 一次提议只允许一项写入申请，状态只能由用户另行作出的拒绝决定改变。
    const row=db.prepare(`SELECT a.id,a.attemptId,a.basis,a.createdAt,a.expiresAt,a.state,a.decidedAt,
      x.state attempt,x.startedAt,x.endedAt,q.state item,c.state call FROM auth_actions a
      JOIN queue_items q ON q.scope=a.scope AND q.taskId=a.taskId AND q.step=a.step AND q.attemptId=a.attemptId
      JOIN queue_attempts x ON x.id=a.attemptId AND x.itemId=q.id
      JOIN queue_calls c ON c.attemptId=x.id AND c.scope=a.scope AND c.taskId=a.taskId
      JOIN plan_sample_attempts p ON p.attemptId=x.id AND p.scope=a.scope AND p.taskId=a.taskId
        AND p.version=a.version AND p.step=a.step AND p.threadId=x.threadId AND p.turnId=x.turnId
      WHERE a.scope=? AND a.taskId=? AND a.version=? AND a.step=? AND a.consumedAt IS NULL AND a.originalId IS NULL
        AND json_extract(a.spec,'$.kind')='write'`).get(scopeId,taskId,version,stepId)
    if(version!==1||!row?.startedAt||approvalId!==undefined&&approvalId!==row.id||
      !denied&&pending[0].approvalId!==row.id)throw Error('WRONG_ACTION')
    const status=[row.state,!!row.decidedAt,row.attempt,row.item,row.call,!!row.endedAt]
    if(!eq(status,denied?['denied',true,'stopped','stopped','ended',true]:['pending',false,'running','running','started',false]))
      throw Error('WRONG_SETTLEMENT')
    // 不得因汇总或返回原请求增加执行、第二份任务、聊天、记忆、目录、授权或测试回执。
    // 双仓审批也使用分工原始回合表固定线程和轮次。误按模拟路径排除此表会拒绝真实凭据，故与队列逐项对照。
    if(['auth_actions','plan_versions','lead_tasks','queue_calls','queue_attempts','review_tasks','plan_sample_attempts'].some(n=>count(n)!==1)||
      count('org_work')!==2||count('queue_items')!==2||count('auth_decisions')!==Number(denied))throw Error('EXTRA_CALL')
    if(['attempts','task_runs','organization_answers','chat_history','personal_memory','org_rules','auth_results',
      'review_versions'].some(count))throw Error('EXTRA_EFFECT')
    if(denied&&!db.prepare("SELECT 1 FROM auth_decisions WHERE action=? AND choice='deny'").get(row.id))throw Error('NO_DENIAL')
    // 不向外记录任何项目、尝试、操作或任务编号。摘要仅用于本进程内比较前后三个时点。
    const stamp=process.getBuiltinModule('node:crypto').createHash('sha256')
    return stamp.update(JSON.stringify([row.id,row.basis,row.attemptId,row.createdAt,row.expiresAt,scopes])).digest('hex')
  }finally{db.close()}
}

/** 将申请有效期与实际核对时间或拒绝决定时间比对。回到同项不重新计时，到期边界不属于有效期内。 */
export function validAt(action,denied,now=Date.now()){
  const at=denied?Date.parse(action.决定):now
  assert.ok(Date.parse(action.申请)<=at&&at<Date.parse(action.有效至)&&at<=now)
}

/** 在本批应用内查账。原文件、主机写入探针、数据库与实际决定均须一致，不能用“未看到回执”推断未执行。 */
async function inspect(work,denied=false){
  const {ui,key,check,request}=work
  check()
  const ledger=await snapshot(ui,prior,0,0,true)
  assert.deepEqual(ledger.动作.map(row=>[row.类型,row.状态]),[['写入',denied?'已拒绝':'待授权']])
  assert.deepEqual([ledger.允许,ledger.拒绝,ledger.已领取,ledger.回执],[0,Number(denied),0,0])
  validAt(ledger.动作[0],denied)
  // 操作号只从原步骤读取，不信任脚本根据任务名拼装的目标。
  const stamp=await ui.app.evaluate(approval,{profile:ui.profile,database:ui.database,key,names,ids:work.ids,denied,
    approvalId:request?.approvalId})
  if(work.stamp)assert.ok(stamp===work.stamp)
  else work.stamp=stamp
  check()
}

/** 固定截图目录和可见宽度。遮蔽目录、动态题号、局部编号与输入控件；原件摘要保持收起，不留私人资料。 */
async function shot({ui,check,output},index){
  check()
  const {page,root,files}=ui
  assert.equal(index,files.length)
  assert.ok(await page.evaluate(()=>{
    const areas='.feed,.side,.briefSelection,.briefRow,.briefTools,dialog[open],.actionBody,.actionEvidence,.actionPatch'
    return innerWidth===1280&&innerHeight===900&&[document.documentElement,...document.querySelectorAll(areas)]
      .every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
  }))
  const mask=[page.getByText(root),page.getByText(/样本[a-f0-9]{8}|W17-[a-f0-9]{16}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}/i),
    page.locator('.actionLocation,textarea,input[type=text],span[title],.orgPick .small,.source>small,.actionReceiptId')]
  // 顶层弹窗的原生遮罩不一定在最上方。只遮蔽含位置和标记的节点，保留审批状态和明确决定按钮。
  if(index===2)assert.ok(await page.locator('dialog[open] footer button').evaluateAll(nodes=>nodes.length>0&&nodes.every(node=>{
    const b=node.getBoundingClientRect()
    return node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
  })))
  const style='.actionLocation,.actionReceiptId,.actionHeader :is(h3,p,small),.actionEvidence h4 small,.actionVersions summary'+
    '{color:transparent!important;-webkit-text-fill-color:transparent!important;background:#d9dbe6!important}'
  const data=await page.screenshot({scale:'css',animations:'disabled',mask,maskColor:'#d9dbe6',style})
  const path=join(output,images[index])
  check()
  writeFileSync(path,data,{flag:'wx'})
  checkImage(path,1280)
  files.push(images[index])
}

/** 先经过首启双仓的原分工和单题核对，再等提议实际入账。未等到申请时不查询、不另外构造待办。 */
async function propose({ui,session,check}){
  const {page,project}=ui
  check()
  await chooseProject(page)
  await button(page,'核对虚构项目').click()
  const dialog=page.getByRole('dialog',{name:'虚构项目核对',exact:true})
  const text=await dialog.innerText()
  // 仅走常规导出，其他场景额外选择的样例条件不能借本次入口获得授权。
  assert.ok(!text.includes('本机另验原列序')&&text.includes('本工作区保留本轮记录'))
  for(const word of ['小林 · Codex · 本机已选第三方中转','原表头　姓名、电话、房间','约定顺序　姓名、房间、电话',
    '不发送目录、备注和历史','原生只读，写入和测试另行决定','HTTP 明文'])assert.ok(text.includes(word))
  await meter(ui,'empty')
  check()
  await button(dialog,'仅发送本题').click()
  const id=await Promise.race([project.offered,session.then(()=>{throw Error('NO_OFFER')})])
  assert.ok(/^W17-[0-9a-f]{16}$/.test(id))
  await dialog.waitFor({state:'hidden'})
  check()
}

/** 申请落库后才在同窗新建两个空项目。先取工作总览内唯一的真实待办，保留原步骤坐标供简报回跳核实。 */
async function prepare(work){
  const {ui,ui:{page,field}}=work
  const click=name=>button(page,name).click()
  for(const [i,name] of names.slice(1).entries()){
    await click('AI 组织')
    await click('新建项目')
    await field('项目名称').fill(name)
    await field('专属 Bot 名称').fill(i?'小光':'小竹')
    await click('创建并进入')
    await button(page,'更换负责人').waitFor()
  }
  // 快捷导轨不受侧栏筛选影响。只取总览下发的受控定位，不自行拼装任务或申请。
  await button(page.getByRole('toolbar',{name:'快捷导轨',exact:true}),'快捷进入总览').click()
  work.ref=await reference(await rows(page,1))
  const {item,target}=await sameLocation(page,work.ref,'live')
  assert.ok(item.kind==='approval'&&target.page==='work'&&item.version===1)
  work.key={scopeId:item.scopeId,taskId:target.taskId,version:item.version,stepId:target.stepId}
  await inspect(work)
  // 进入简报和勾选均不应触发读数。显示待办的总览和按次授权的简报使用各自入口。
  await click('项目简报')
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  assert.equal(await page.locator('.briefSelection input:checked').count(),0)
  assert.ok(await button(page,'生成简报').isDisabled())
  assert.deepEqual(await page.locator('.briefProjects b').allTextContents(),names)
  await choose(page,pair,fields)
  const labels=await page.locator('.briefSelection input:checked').evaluateAll(nodes=>nodes.map(el=>el.labels[0].textContent.trim()))
  assert.deepEqual(labels.sort(),[...pair,...fields].sort())
  await meter(ui,'empty')
  await shot(work,0)
}

/** 从卡片白名单验证待决定数、等待方与可见范围。未选项目、同一任务的不可见复核步骤和未选字段均不得显示。 */
export function verifyCards(cards){
  assert.equal(cards.length,2)
  const [a,b]=cards
  assert.deepEqual([a.name,a.badge,a.total,a.wait,a.open],['导出服务','仅可见部分','可见范围内 1 项待决定（待授权 1）','代表事项　等我',1])
  assert.deepEqual([b.name,b.badge,b.total,b.wait,b.open],['乙排班组','完整可见','0 项待决定','',0])
  // 使用整行检查附加内容。不能只看标题和计数，防止把任务、目录、未选字段或直接授权入口拼在下方。
  for(const card of cards){
    assert.equal(card.decisions,0)
    assert.ok(!/丙巡检组|小林|小竹|小光|阿宁|独立复核|调整导出|导出模板|字段约定|样本|前端|双仓|房间|电话|姓名/.test(card.text))
    assert.ok(!/影响|截止|已等|时长|阻塞原因|待验收|命令|写入|任务 #|[0-9a-f]{8}-[0-9a-f]{4}-/i.test(card.text))
  }
}

/** 本次只生成一次，复访读取同一对卡片。按卡片原项目号核实主进程读取次数，不把返回时的资格复查误作第二次读取。 */
async function report(work,initial){
  const {ui,ui:{page},key}=work
  if(initial)await generate(page,pair)
  else await row(page,pair[0]).waitFor()
  assert.deepEqual(await order(page),pair)
  const ids=[],cards=[]
  for(const name of pair){
    const card=row(page,name)
    ids.push(await card.getAttribute('data-brief-scope'))
    // 只读取可见事实，避免把用户刚勾选的选择器、详情边栏说明误作卡片返回字段。
    const lines=await card.locator('p:not(.small)').allTextContents()
    assert.ok(lines.length>=1&&lines.length<=2)
    cards.push({name,total:lines[0],wait:lines[1]??'',badge:await card.locator('.pill').innerText(),
      open:await button(card,'查看原请求').count(),text:await card.innerText(),
      decisions:await card.getByRole('button',{name:/批准|授权本次|允许|拒绝|执行|调度|派发|调整影响/}).count()})
  }
  // 原项目取总览所签发的范围，不用同名项目或列表次序伪装命中。
  verifyCards(cards)
  assert.ok(ids[0]===key.scopeId&&ids[1]&&ids[0]!==ids[1])
  if(initial)work.ids=ids
  else assert.ok(isDeepStrictEqual(work.ids,ids))
  await meter(ui,'counts',ids)
  if(initial)await shot(work,1)
}

/** 经简报返回本版原步骤。先确认焦点及任务归属，再打开操作页，核实同一未领取的写入申请与原件差异。 */
async function locateRequest(work){
  const {ui,ui:{page},key}=work
  await button(row(page,names[0]),'查看原请求').click()
  const step=page.locator('main [data-task-id] .taskSteps [data-work-id]').filter({hasText:'调整导出模板'})
  await button(step,'查看操作').waitFor()
  await page.locator('main .top').getByText(names[0],{exact:true}).waitFor()
  // 不能只凭文字命中，要求工作号、任务号、范围、版本与总览原通知同时吻合。
  assert.ok(await step.evaluate((el,k)=>document.activeElement===el&&el.closest('[data-task-id]').dataset.taskId===k.taskId&&
    el.dataset.workId===k.stepId&&el.dataset.inboxScope===k.scopeId&&el.dataset.inboxRevision===String(k.version),key))
  assert.equal(await page.locator('dialog[open]').count(),0)
  assert.ok((await step.innerText()).includes('待授权'))
  const p=panel(page)
  await button(step,'查看操作').click()
  await p.state('write','pending')
  await verifyTarget(ui,p,false)
  work.request=await read(page,key)
  await inspect(work)
  await shot(work,2)
  // 关闭核对页、回到原快照，仅重新核验资格。再次生成或改变原审批均视作副作用。
  await p.click('返回任务')
  await p.dialog.waitFor({state:'hidden'})
  await button(page,'返回简报').click()
  await report(work,false)
  await inspect(work)
}

/** 比较简报入口和重返原总览的两份只读回执。离开项目会撤销前一页的核对号，
 * 原先整份等值会误拒同一申请的新页面。只有申请号相同且两份有效格式的页印记不同才允许继续查账。 */
export function verifyVisit(previous,current){
  for(const view of [previous,current]){
    assert.ok(view&&isDeepStrictEqual(Object.keys(view).sort(),['approvalId','stamp']))
    assert.ok(typeof view.approvalId==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(view.approvalId))
    assert.ok(typeof view.stamp==='string'&&/^[a-f0-9]{64}$/.test(view.stamp))
  }
  // 核对号只在当前绑定下使用。这里不拿失效号回放任何决定，也不允许调换另一份申请。
  assert.ok(previous.approvalId===current.approvalId&&previous.stamp!==current.stamp)
}

/** 结束简报观察后再从原总览重开同一申请，只作明确拒绝。结算由本机服务独立完成，控制器不能发放许可。 */
async function refuse(work){
  const {ui,ui:{page},key,request,session}=work
  const original=await locate(ui)
  assert.ok(isDeepStrictEqual(original.key,key)&&isDeepStrictEqual(work.ref,original.ref))
  const p=panel(page)
  await p.open()
  await verifyTarget(ui,p,false)
  verifyVisit(request,await read(page,key))
  await inspect(work)
  // 必须亲见原流程拒绝，不能以超时或关闭弹层当作拒绝，不能在此补做批准或测试。
  await p.refuse('write','本轮只核对待授权，不改动导出模板')
  await p.evidence.getByText('写入已拒绝，文件未修改。',{exact:true}).waitFor()
  const result=await session
  assert.equal(result.settled,'stopped')
  await sameLocation(page,work.ref,'expired')
  await inspect(work,true)
  await meter(ui,'counts',work.ids)
  return result
}

/** 普通工作区首启复验。只有显式受控的安装模式允许真实通道，安装前仅可用原有离线握手，不做任何审批执行。 */
export async function exerciseBrief({launch,control,stage}){
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&stage===process.env.BANDI_WIN_ACCEPTANCE)
  const runtime=process.env.BANDI_CODEX_RUNTIME
  if(stage==='stage')assert.ok(!control&&offlineRuntime(runtime))
  else assert.ok(stage==='installed'&&control&&!offlineRuntime(runtime)&&runtime&&runtime!=='{}')
  // 只允许本批全新工作区。已有登记即使没有任务，也不能借它测试真实投递。
  for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(tmpdir(),name),{throwIfNoEntry:false}))
  const output=join(tmpdir(),'shots')
  mkdirSync(output)
  const initial=await launch({mode:'desk',runtime,deskProject:true})
  const watch=watchMainWindow(initial)
  let counting=false,receipt
  try{
    const ui=await attach(initial,1280),check=await protect(ui,output)
    ui.page.setDefaultTimeout(12000)
    await meter(ui,'begin')
    counting=true
    assert.ok(await ui.page.evaluate(()=>!('__T15_READS__' in window)))
    // 连接和预留复用普通启动器的项目协议。断开或缺帧时观察承诺只会失败，不求第二份提议。
    const session=ui.project.run(control??isolated(initial.build),initial.build)
    session.catch(()=>{})
    const work={ui,check,session,output}
    await propose(work)
    await prepare(work)
    await report(work,true)
    await locateRequest(work)
    const result=await refuse(work)
    check()
    // 记录仅保留已核实的数字与固定业务状态，不包含题号、任务号、原文、计数表或文件位置。
    assert.deepEqual([...initial.errors,...ui.errors],[])
    assert.deepEqual(readdirSync(output).sort(),[...images].sort())
    const brief={场景:'T15',明选项目:2,查询次数:[1,1,0],字段:fields,甲:'仅可见部分',甲待授权:1,甲等待方:'等我',
      乙待决定:0,丙未选:true,原步骤一致:true,原申请一致:true,待批未执行:true,独立拒绝:1,任务尝试:1,
      开发结算:'已停止',写入:0,命令:0,复核:0,聊天新增:0,记忆新增:0}
    const extra=watch.check()
    receipt=stage==='stage'?{操作:'脚本代点',来源:'本机合成提议',外发:0,结果:brief,截图:ui.files}:
      {...result,brief,images:ui.files,extra}
    safeJson(receipt)
  }finally{
    try{if(counting)await meter(initial,'end')}
    finally{
      watch.end()
      initial.project.close()
      await finishFiles(initial)
    }
  }
  confirmTrialExit(initial.child)
  return receipt
}

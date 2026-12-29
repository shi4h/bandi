import assert from 'node:assert/strict'
import {lstatSync,readdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {openTaskDraft,seedEmptyProjects} from './queue-setup.mjs'
import {identity} from './w20-project-originals.mjs'
import {checkImage,safeJson} from './win-report.mjs'

const widths=[1024,1280,1440],states=['等待名额','等待额度','等待调度']
const labels=['T06-等待名额-1024','T06-等待额度-1280','T06-只读入口-1440']
const unavailable='此步骤不能从只读队列启动，请核对引擎、目录和分工。'
const plans=[
  {scope:'A 商城',owner:'小林',title:'A 商城核对虚构书签',override:'Antigravity'},
  {scope:'B 订单',owner:'小谭',title:'B 订单核对虚构纸船',override:''}
]
export const blockedShots=Object.freeze({'queue-blocked':labels.join(' ')})

/** 只接收两份已确认的零投递证据。允许进入文字预览并不构成验证，更不能拿外部答复替代本机反例。 */
export function blockedProof(mode,data){
  const expected={操作:'脚本代点',来源:'本机业务核对',主窗新增:0,结果:{
    原生角色:'desk',有Git:true,双仓绑定:0,已确认任务:2,任职默认:['Codex','Codex'],本步引擎:['Antigravity','Codex'],
    两单等待顺序:['等待名额','等待额度','等待调度'],并发名额:1,每单额度:1,错误调度按钮:0,首单只读入口:0,
    首单说明:unavailable,次单原文预览:true,未勾选验证:true,验证:0,发送:0,尝试:0,预留:0,已用:0,
    截图:labels.map(name=>name+'.png')}}
  if(mode!=='queue-blocked'||!same(data,expected))throw Error('QUEUE_BLOCKED_PROOF')
  return true
}

/** 从主会话拆分一项虚构任务并确认单步方案。两名执行者默认都是 Codex，仅在第一单明确选择覆盖。 */
async function confirm(page,plan){
  await openTaskDraft(page,plan)
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  const engine=field('步骤1引擎')
  assert.ok(await field('步骤1执行者').locator('option:checked').innerText()===plan.owner)
  assert.ok(await engine.inputValue()===''&&(await engine.locator('option:checked').innerText()).includes('Codex'))
  // 先核对原文，不能在拆单过程中悄悄加上目录或第二步。
  assert.ok(await field('步骤1输入').inputValue()===plan.title&&await field('步骤2名称').count()===0)
  if(plan.override){
    await engine.selectOption(plan.override)
    await dialog.getByText('只覆盖本步骤',{exact:true}).waitFor()
  }
  await field('验收条件').fill('仅供虚构文字核对，本次不执行。')
  await button(dialog,'核对分工').click()
  await button(dialog,'确认分工').waitFor()
  const text=await dialog.innerText()
  assert.ok(text.includes(plan.title)&&text.includes(plan.override?'本次 Antigravity':'默认 Codex')&&/目录\s*无/.test(text))
  // 绑定原任务号，队列复核不得因显示次序变化拿错正反两单。
  await button(dialog,'确认分工').click()
  await dialog.waitFor({state:'hidden'})
  const card=page.locator('[data-task-id]').filter({hasText:plan.title})
  await button(card,'查看分工').waitFor()
  const id=await card.getAttribute('data-task-id')
  assert.ok(id)
  return {...plan,id}
}

/** 按当前名额及每单额度核对两张队列卡。资源不足时没有任何只读入口，补足后仅第二单可预览。 */
async function rows({panel,cards},phase){
  const state=states[phase],ready=phase===2
  await panel.getByText('并发名额　0 / '+Number(phase>0),{exact:true}).waitFor()
  assert.equal(await button(panel,'调度就绪项').count(),0)
  assert.equal(await panel.locator('.queueSignals,[role=alert]').count(),0)
  for(const [i,task] of cards.entries()){
    const item=task.card.locator('[data-queue-item]')
    await task.card.getByText('已用 0 / '+Number(ready)+' 次　预留 0 次',{exact:true}).waitFor()
    await item.getByText(state,{exact:true}).waitFor()
    assert.ok(await item.getAttribute('data-state')===state&&await item.getAttribute('data-queue-item')===task.itemId)
    // 不能以缺按钮推断触发原因，等待额度和等待名额也没有可执行入口。
    const reason=['并发名额未设置或已占满。','任务可用调用次数不足。',i?'可调度，尚未启动。':unavailable][phase]
    assert.ok(await item.locator('.queueReason').textContent()===reason)
    assert.ok((await item.innerText()).includes(task.owner+' · '+(task.override||'Codex')+' · 尝试 0 次'))
    assert.equal(await button(item,'核对只读步骤').count(),Number(ready&&i===1))
    assert.equal(await item.locator('button').count(),Number(ready&&i===1))
  }
  return state
}

/** 正控停在未勾选的只读原文。任何验证或发送按钮处于已授权状态均中止，绝不点击这两种动作。 */
async function preview({cards:[blocked,control],details}){
  await button(control.card,'核对只读步骤').click()
  const verify=button(details,'仅验证本步 4 题')
  await verify.waitFor()
  assert.ok(await details.locator('[data-reading-input]').textContent()===control.title)
  const box=details.getByRole('checkbox',{name:'已核对，输入全为虚构，仅需文字答复',exact:true})
  assert.ok(!await box.isChecked()&&await verify.isDisabled()&&await button(details,'只发送本步一次').count()===0)
  // 长队列滚动后把首项不能启动的原因重新移入视野，不能只拍到正常的第二项。
  await blocked.card.locator('.queueReason').scrollIntoViewIfNeeded()
}

/** 同一窗口按档核实可见说明及截图尺寸。遮盖对话框和背景卡片的完整号、短号、余留草稿及时间信息。 */
async function shot(work,phase){
  const {ui:{page},guard,output}=work,width=widths[phase]
  guard()
  safeJson(await page.locator('body').innerText())
  assert.ok(await page.evaluate(w=>{
    const dialogs=document.querySelectorAll('dialog[open]'),list=document.querySelector('dialog[open] .queueList')
    if(dialogs.length!==1||!list||innerWidth!==w||innerHeight!==900||list.scrollWidth>list.clientWidth+1)return false
    const rect=list.getBoundingClientRect(),reason=list.querySelector('.queueReason').getBoundingClientRect()
    return reason.top>=rect.top-1&&reason.bottom<=rect.bottom+1
  },width))
  // 原生置顶对话框可能遮住普通遮罩，框内另用截图样式盖住编号和时间，不改变产品页面状态。
  const sensitive='textarea,input[type=text],span[title],.source>small,.queueItem small,.queueExcerpt,[data-reading-input]'
  const style=sensitive+'{color:transparent!important;background:#d9dbe6!important;text-shadow:none!important}'
  const bytes=await page.screenshot({scale:'css',mask:[page.locator(sensitive)],maskColor:'#d9dbe6',style})
  const name=labels[phase]+'.png',path=join(output,name)
  guard()
  writeFileSync(path,bytes,{flag:'wx'})
  checkImage(path,width)
  return name
}

/** 用当前实装应用仅核对此轮已固定的物理库，任务号及队列条目号只在本次只读核对中使用。 */
async function inspect({ui,guard,tasks},phase){
  guard()
  const {database,profile,app}=ui
  assert.ok(await app.evaluate(blockedLedger,{database,profile,tasks,phase}))
  guard()
}

/** 首启确认空库，依次检查名额不足、额度不足、补齐后两种入口。每步留图并回查原账，末尾不代点验证。 */
async function exercise(work){
  const {ui,tasks}=work,{page}=ui
  const {open}=await import('./w20-delivery-read.mjs')
  const {resize}=await import('./win-window.mjs')
  await inspect(work,-1)
  page.setDefaultTimeout(16000)
  await resize(ui,1440)
  await seedEmptyProjects(page)
  for(const plan of plans)tasks.push(await confirm(page,plan))
  assert.ok(tasks[0].id!==tasks[1].id)
  const board=await open(page,tasks),{panel,cards}=board
  for(const [i,entry] of cards.entries()){
    const id=await entry.card.locator('[data-queue-item]').getAttribute('data-queue-item')
    assert.ok(id)
    entry.itemId=tasks[i].itemId=id
  }
  // 使用队列实际控件而非数据库加额。每张卡只有一次追加，先等前一张收到额度回执。
  const order=[],files=[]
  for(const [phase,width] of widths.entries()){
    await resize(ui,width)
    if(phase===1){
      await panel.getByLabel('并发名额',{exact:true}).fill('1')
      await button(panel,'设置名额').click()
    }
    if(phase===2)for(const {card} of cards){
      await card.getByLabel('追加调用数',{exact:true}).fill('1')
      await button(card,'追加额度').click()
      await card.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
    }
    order.push(await rows(board,phase))
    if(phase===2)await preview(board)
    await cards[0].card.locator('.queueReason').scrollIntoViewIfNeeded()
    await inspect(work,phase)
    files.push(await shot(work,phase))
  }
  return {order,files}
}

/** 仅准一次本人工作区启动。空运行时、无双仓，关闭后仍查同一原件和计量文件；对外只给固定事实。 */
export async function queueBlocked({mode,launch,stage,output}){
  const bind=fresh({mode,stage,output})
  const {watchMainWindow,confirmTrialExit}=await import('./win-window.mjs')
  const ui=await launch({mode:'desk',runtime:'{}'})
  let watch,guard,seen,opened
  try{
    watch=watchMainWindow(ui)
    guard=bind(ui)
    seen=await exercise({ui,output,tasks:[],guard})
    opened=watch.check()
    assert.equal(ui.errors.length,0)
  }finally{
    watch?.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  guard()
  assert.ok(same(readdirSync(output).sort(),seen.files.slice().sort()))
  const report={操作:'脚本代点',来源:'本机业务核对',主窗新增:opened,结果:{
    原生角色:ui.acceptance,有Git:ui.git,双仓绑定:0,已确认任务:2,任职默认:['Codex','Codex'],本步引擎:['Antigravity','Codex'],
    两单等待顺序:seen.order,并发名额:1,每单额度:1,错误调度按钮:0,首单只读入口:0,
    首单说明:unavailable,次单原文预览:true,未勾选验证:true,验证:0,发送:0,尝试:0,预留:0,已用:0,截图:seen.files}}
  blockedProof(mode,report)
  safeJson(report)
  return report
}

/** 主控只给这一批新库一次机会。锁定空截图目录和临时根，阻止旧控制器、旧工作区和同名替换。 */
function fresh({mode,stage,output}){
  const parent=tmpdir()
  assert.ok(mode==='queue-blocked'&&['stage','installed'].includes(stage)&&stage===process.env.BANDI_WIN_ACCEPTANCE&&
    process.env.BANDI_W20_CANDIDATE==='1'&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  const dirs=()=>[identity(parent),identity(output)],initial=dirs()
  assert.ok(!readdirSync(output).length&&!readdirSync(parent).some(name=>/^bandi-org-/i.test(name)))
  for(const entry of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(parent,entry),{throwIfNoEntry:false}))
  // 仅普通有 Git 工作区，双仓项目通道与单独验收入口均不可替代本次操作。
  return ui=>{
    const {root,profile,database}=ui
    assert.ok(dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&profile===join(root,'profile')&&
      database===join(profile,'bandi-p3-review.sqlite')&&ui.acceptance==='desk'&&ui.git===true&&!ui.project&&ui.projectDelivery===false)
    const anchors=()=>[identity(root),identity(profile),identity(database,true),identity(join(parent,'workspace-w20.json'),true),
      identity(join(parent,'.w20-created'))]
    const before=anchors()
    // 从首次签发到正常退出后都不应产生任何问答计量，不能以总数为零掩盖计量文件被创建。
    return ()=>{
      assert.ok(tmpdir()===parent&&same(dirs(),initial)&&same(anchors(),before))
      assert.ok(!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
    }
  }
}

/** 本批实装主进程只读核账。空库时 tasks 为空，之后每项都必须来自同一任务号和原确认版，计量与回执保持空白。 */
export function blockedLedger({app},{database,profile,tasks,phase}){
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite')||
    ![-1,0,1,2].includes(phase)||tasks.length!==(phase===-1?0:2))throw Error('QUEUE_BLOCKED_SCOPE')
  const db=new DatabaseSync(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||db.prepare('PRAGMA user_version').get().user_version!==1)
      throw Error('QUEUE_BLOCKED_STORE')
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    // 不把没有登记验证误判成未启动。原审批、调用、个人问答和项目尝试表也必须各自为空。
    if(['auth_actions','review_tasks','queue_attempts','queue_calls','queue_read_answers','plan_sample_attempts',
      'attempts','task_runs','organization_answers','org_resources'].some(count))throw Error('QUEUE_BLOCKED_ACTIVITY')
    if(['plan_versions','lead_tasks','plan_events','org_work','queue_items'].some(table=>count(table)!==tasks.length)||
      count('org_scopes')!==1+tasks.length||count('queue_budgets')!==(phase===2?2:0)||
      db.prepare('SELECT capacity FROM queue_capacity WHERE singleton=1').get()?.capacity!==Number(phase>0))
      throw Error('QUEUE_BLOCKED_COUNT')
    // 依据实际任职、原版确认和排队记录交叉复核。标题相同、跨项目换号和默认引擎被改写都要失败。
    const inspect=db.prepare("SELECT v.review,v.mapping,p.id postId,q.id,q.step,q.source,q.body,b.ceiling,b.amount,b.revision "+
      "FROM plan_versions v JOIN lead_tasks t USING(scope,taskId,version) "+
      "JOIN plan_events e USING(scope,taskId,version,draftId,requestId) "+
      "JOIN org_scopes s ON s.id=v.scope AND s.kind='project' JOIN org_posts p ON p.id=s.leadId AND p.scope=s.id "+
      "JOIN org_bots o ON o.id=p.botId AND o.home=s.id JOIN org_work w ON w.scope=s.id AND w.postId=p.id "+
      "JOIN queue_items q ON q.scope=s.id AND q.taskId=t.taskId AND q.step=w.id "+
      "LEFT JOIN queue_budgets b ON b.taskId=q.taskId AND b.scope=s.id "+
      "WHERE v.version=1 AND e.kind='initial' AND t.deliveryId=p.id AND p.engine='Codex' AND p.active=1 "+
      "AND w.active=1 AND w.state='waiting' AND w.hasAttempt=0 AND w.approvalId IS NULL "+
      "AND q.state='queued' AND q.attemptId IS NULL AND q.armed=0 AND s.name=? AND o.name=? AND t.title=? AND t.taskId=?")
    if(new Set(tasks.map(task=>task.id)).size!==tasks.length)throw Error('QUEUE_BLOCKED_DUPLICATE')
    for(const task of tasks){
      const row=inspect.get(task.scope,task.owner,task.title,task.id)
      if(!row||row.id!==task.itemId||(phase===2?[row.ceiling,row.amount,row.revision].some(n=>n!==1):row.ceiling!==null))
        throw Error('QUEUE_BLOCKED_ITEM')
      const {form}=JSON.parse(row.review).snapshot,[step]=form.steps,source=JSON.parse(row.source)
      // 保留默认 Codex，只允许第一单的这个步骤选用另一引擎。两单都必须是无资料、无目录的原输入。
      if(form.steps.length!==1||step.override!==task.override||step.postId!==row.postId||step.resourceIds.length||
        new Map(JSON.parse(row.mapping)).get(step.key)!==row.step||source.step!==row.step||source.postId!==row.postId||
        source.taskId!==task.id||source.engine!==(task.override||'Codex')||source.paths.length||
        [row.body,source.input,step.input].some(text=>text!==task.title))throw Error('QUEUE_BLOCKED_PLAN')
    }
    return true
  }finally{db.close()}
}

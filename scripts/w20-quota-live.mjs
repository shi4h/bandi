import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {openTaskDraft,seedEmptyProjects} from './queue-setup.mjs'
import {verify} from './w20-delivery-read.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const checks=Array(8).fill('verify'),stages=[...checks,'ask']
const title='A 商城核对两条虚构提示'

/** 只认实装控制器新建的本批目录。入口不接受既有工作区，重开仅允许刚在本次签发的新库。 */
function fresh(output){
  const parent=tmpdir()
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&realpathSync.native(parent)===parent)
  assert.ok(output===join(parent,'shots')&&realpathSync.native(output)===output&&!readdirSync(output).length)
  for(const name of ['workspace-w20.json','.w20-created'])
    assert.ok(!lstatSync(join(parent,name),{throwIfNoEntry:false}))
}

/** 两次启动及每次读取前核对窗口实际对应的原件，返回物理摘要仅在本进程比较，禁止登记私人路径。 */
function identity({root,database,profile},output){
  assert.ok(dirname(root)===tmpdir()&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  return [tmpdir(),root,profile,database,output].map(path=>{
    const info=lstatSync(path,{bigint:true})
    assert.ok(info.ino>0n&&path===realpathSync.native(path)&&(path===database?info.isFile()&&info.nlink===1n:info.isDirectory()))
    return [info.dev,info.ino,info.birthtimeNs].join('/')
  }).join('|')
}

/** 两题各自只含本步的虚构词和随机题号。未获预留者没有发送资格，核对答复时也须排除另一题。 */
function prompts(){
  return ['登录','翻页'].map((word,i)=>{
    const tag='QUOTA-'+(i+1)+'-'+randomBytes(6).toString('hex').toUpperCase()
    return {title:word+'提示核对',word,tag,question:'虚构提示核对，请只回复以下题号和词语，不附解释。'+tag+' '+word}
  })
}

/** 从主会话建立一份分工。两项都可独立执行、同属当前任务，排除依赖、任职或目录竞争替代最后一次额度。 */
async function plan(work){
  const {page}=work.ui
  await seedEmptyProjects(page)
  await openTaskDraft(page,{scope:'A 商城',title})
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  await field('验收条件').fill('独立核对两条虚构提示，各次仅回题号和词语，不操作目录、文件或命令')
  for(const [i,step] of work.steps.entries()){
    if(i)await button(dialog,'添加步骤').click()
    const key='步骤'+(i+1)
    assert.equal(await field(key+'执行者').locator('option:checked').innerText(),'小林')
    assert.ok(!await field(key+'独立复核').isChecked())
    // 本次引擎独立指定。不能从第一项复制另一项输入或推定第二步已授权。
    await field(key+'名称').fill(step.title)
    await field(key+'输入').fill(step.question)
    await field(key+'引擎').selectOption('Codex')
  }
  for(const key of ['步骤1依赖步骤2','步骤2依赖步骤1'])assert.ok(!await field(key).isChecked())
  await button(dialog,'核对分工').click()
  await button(dialog,'确认分工').waitFor()
  const boxes=dialog.locator('.planEditor > div.choices > section.reviewBox')
  // 逐步比对服务快照，接手范围另有说明，不能在整窗按关键词计数。
  assert.equal(await boxes.count(),2)
  for(const [i,step] of work.steps.entries()){
    const rows=await boxes.nth(i).locator('p').allTextContents()
    assert.ok(rows.length===4&&rows[0].startsWith('小林 · ')&&rows[0].endsWith(' · 本次 Codex'))
    assert.ok(rows[1]==='目录　无'&&/^前序　无( · 需要交付人参与)?$/.test(rows[2])&&rows[3]==='输入　'+step.question)
  }
  await button(dialog,'确认分工').click()
  await dialog.waitFor({state:'hidden'})
  work.task=await page.locator('[data-task-id]').filter({hasText:title}).getAttribute('data-task-id')
  assert.ok(work.task)
}

/** 每扇主窗重新定位同一任务及两张原卡。重开不追加授权，不使用上次窗口已失效的核验编号。 */
async function locate(work){
  const {page}=work.ui
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('设置名额并追加额度后，逐项核对虚构文字。',{exact:true}).waitFor()
  assert.equal(await panel.locator('.queueSignals').count(),0)
  assert.equal(await panel.locator('[data-queue-task]').count(),1)
  const group=panel.locator('[data-queue-task="'+work.task+'"]')
  assert.equal(await group.locator('[data-queue-item]').count(),2)
  for(const step of work.steps){
    step.card=group.locator('[data-queue-item]').filter({has:page.getByText(step.title,{exact:true})})
    const id=await step.card.getAttribute('data-queue-item')
    assert.ok(id&&(!step.id||step.id===id))
    step.id=id
  }
  assert.notEqual(work.steps[0].id,work.steps[1].id)
  return {panel,group,details:panel.locator('.queueDetails')}
}

/** 在原任务卡确认加一次。二启追加后不得再次使用旧资格，是否启动另查原库、原始传输和卡片。 */
async function add(group,used){
  await group.getByLabel('追加调用数',{exact:true}).fill('1')
  await button(group,'追加额度').click()
  await group.getByText('已用 '+used+' / '+(used+1)+' 次　预留 0 次',{exact:true}).waitFor()
}

/** 同任务两份已核准的原窗决定。界面仅有一块核对栏，故由原组织桥同轮并发提交，不冒充两名用户同时点击。 */
async function compete({ui,task,steps}){
  return ui.page.evaluate(async({task,items})=>{
    /** 原窗逐次核对业务回执。凭据、修订和题面都不离开当前页面，丢失回执不再次提交。 */
    async function request(command){
      const requestId=crypto.randomUUID()
      const reply=await window.organization({op:'queue',requestId,command})
      if(reply.requestId!==requestId||reply.error||!reply.queue)throw Error('QUEUE_RESPONSE')
      const {view}=reply.queue
      if(view.simulated!==false||!view.reading||view.capacity!==2||view.groups.length!==1||
        view.groups[0].taskId!==task||view.groups[0].budget.limit!==1)throw Error('QUEUE_SCOPE')
      return reply.queue
    }
    const {view}=await request({kind:'list'}),group=view.groups[0]
    if(view.occupied||group.budget.used||group.budget.held||group.rows.length!==2)throw Error('PRIOR_USE')
    // 两条修改前核对号均由本人实际核过原文的页面提供。只查询现有资格，不能重新验证或给失败者另发一题。
    const decisions=await Promise.all(items.map(async({id,question})=>{
      const row=group.rows.find(r=>r.itemId===id)
      if(row?.attempts!==0||row.reading!=='preview'||row.engine!=='Codex')throw Error('NOT_READY')
      const target={kind:'reading',itemId:id,token:row.token}
      const {reading}=await request({...target,decision:{action:'status'}})
      if(reading?.state!=='ready'||reading.question!==question||!(reading.expiresAt>Date.now()))throw Error('EXPIRED')
      return {...target,decision:{action:'send',textOnly:true,ticket:reading.ticket}}
    }))
    if(new Set(decisions.map(d=>d.decision.ticket)).size!==2||new Set(group.rows.map(r=>r.lane)).size!==2)
      throw Error('NOT_INDEPENDENT')
    // 两份决定在同一轮发起。服务端按原事务串行领取，每份快照只能有一次额度被占用，第二份必须被阻断。
    const replies=await Promise.all(decisions.map(request))
    const winner=replies.findIndex(reply=>reply.reading?.state==='busy')
    if(winner<0||replies[1-winner].reading?.state!=='blocked')throw Error('QUOTA')
    for(const reply of replies){
      const {rows,budget}=reply.view.groups[0]
      const other=rows.find(r=>r.itemId===items[1-winner].id)
      if(budget.held+budget.used!==1||other?.status!=='等待额度'||other.reading||other.attempts)throw Error('EXCESS')
    }
    return winner
  },{task,items:steps.map(({id,question})=>({id,question}))})
}

/** 只读原窗口刚绑定的本批库。用真实额度修订、预留与回执三者对应原步骤，禁止把重复点击或模拟事件计为争用。 */
async function ledger(work,budget,winner=-1){
  work.check()
  const {app,profile,database}=work.ui
  const state=await app.evaluate(({app},{profile,database,task,steps})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile)throw Error('PROFILE')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233)throw Error('WRONG_DB')
      // 额度修订与会话必须属于同一任务。追加只能新增一条额度记录，不得把原调用迁移到新修订。
      const budgets=db.prepare('SELECT revision,amount,ceiling FROM queue_budgets WHERE taskId=? ORDER BY revision').all(task)
      const rows=db.prepare(`SELECT i.id,i.body,i.state,i.lane,i.step,a.state AS final,c.state AS charge,c.revision,
        a.startedAt,a.endedAt FROM queue_live i LEFT JOIN queue_attempts a ON i.id=a.itemId AND i.attemptId=a.id
        LEFT JOIN queue_calls c ON c.attemptId=a.id AND c.taskId=i.taskId AND c.scope=i.scope AND c.sessionId=i.lane
        WHERE i.taskId=? AND i.approvalId IS NULL`).all(task)
      // 排除替换任务、模糊题名对照，以及任一未绑定到本次唯一受理的额外尝试。
      const n=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
      const count=['plan_versions','queue_items','org_work_edges','queue_budgets','queue_attempts','queue_calls',
        'queue_read_answers','attempts','auth_actions'].map(n)
      const trace=db.prepare(`SELECT i.id,e.label FROM queue_events e JOIN queue_live i
        ON e.itemId=i.id AND e.attemptId=i.attemptId WHERE e.label IN ('已预留','文字核对已启动','文字核对已收件') ORDER BY e.seq`).all()
      const states=steps.map(({id,question})=>{
        const row=rows.find(r=>r.id===id)
        if(!row?.step||row.body!==question)throw Error('MISMATCH')
        return [row.state,row.final,row.charge,row.revision,!!row.startedAt,!!row.endedAt]
      })
      return {count,states,distinct:new Set(rows.map(r=>r.lane)).size,steps:new Set(rows.map(r=>r.step)).size,
        budgets:budgets.map(b=>[b.revision,b.amount,b.ceiling]),
        events:trace.map(e=>[steps.findIndex(s=>s.id===e.id),e.label]),
        mock:db.prepare("SELECT count(*) n FROM queue_events WHERE label LIKE '模拟%'").get().n}
    }finally{db.close()}
  },{profile,database,task:work.task,steps:work.steps.map(({id,question})=>({id,question}))})
  const n=Number(winner!==-1)
  const states=work.steps.map((_,i)=>i===winner?['done','done','ended',1,true,true]:['queued',null,null,null,false,false])
  assert.deepEqual(state,{count:[1,2,0,budget,n,n,n,0,0],states,distinct:2,steps:2,mock:0,
    budgets:[[1,1,1],[2,1,2]].slice(0,budget),events:n?['已预留','文字核对已启动','文字核对已收件'].map(label=>[winner,label]):[]})
  work.check()
}

/** 截图限定本批同窗和固定阶段。原题、外部回答及身份不入图，检查宽度及裁切，禁用覆盖写入。 */
async function shot(work,width,label){
  const {page}=work.ui
  work.check()
  const layout=await page.evaluate(()=>({width:innerWidth,height:innerHeight,
    overflow:[document.documentElement,...document.querySelectorAll('dialog[open],.queueDetails,.queueCard')]
      .some(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1)}))
  assert.deepEqual(layout,{width,height:900,overflow:false})
  const visible=await page.getByRole('dialog',{name:'执行队列',exact:true}).innerText()
  assert.ok(work.steps.every(step=>!visible.includes(step.tag)))
  safeJson(visible)
  const hidden='textarea,input[type=text],span[title],.source>small,[data-reading-input],[data-reading-answer],.queueExcerpt'
  const data=await page.screenshot({scale:'css',mask:[page.locator(hidden),page.getByText(work.task)],maskColor:'#d9dbe6',
    style:hidden+'{visibility:hidden!important}'})
  // 取图期间工作区也不可被替换。只登记已核对的本次文件名。
  work.check()
  const name='额度-'+label+'-'+width+'.png',path=join(work.output,name)
  writeFileSync(path,data,{flag:'wx'})
  checkImage(path,width)
  work.files.push(name)
}

/** 本批唯一收件须命中自己的题号与词语，另一条保持等待额度。仅在控制器内存留原答复供重开比对。 */
async function receipt(work,{panel,details,group},winner){
  const first=work.steps[winner],other=work.steps[1-winner]
  const answer=button(first.card,'查看答复')
  await answer.waitFor({timeout:180000})
  await other.card.getByText('等待额度',{exact:true}).waitFor()
  assert.equal(await other.card.locator('button').count(),0)
  // 即使有第二个空名额，只发一题。回复先核对原输入和排除标记，不能把迟到或交叉答复记在该步。
  await group.getByText('已用 1 / 1 次　预留 0 次',{exact:true}).waitFor()
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  await answer.click()
  const text=await details.locator('[data-reading-answer]').textContent()
  assert.ok(text?.includes(first.tag)&&text.includes(first.word)&&!text.includes(other.tag))
  assert.ok(await details.locator('[data-reading-input]').textContent()===first.question)
  await button(details,'返回队列').click()
  await details.getByText('队列记录',{exact:true}).waitFor()
  await ledger(work,1,winner)
  return text
}

/** 首窗独占所有发送入口。两步分别查看、同意虚构范围并核实四题，齐备后才以各自单次票据提交。 */
async function first(work){
  const {ui}=work
  assert.ok(!lstatSync(join(ui.profile,'meter.jsonl'),{throwIfNoEntry:false}))
  await resize(ui,1440)
  await plan(work)
  const board=await locate(work),{panel,group}=board
  await panel.getByLabel('并发名额',{exact:true}).fill('2')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  await add(group,0)
  // 只有两张卡都可以独立核对才进入竞争组，任务额度始终是一次。
  for(const {card} of work.steps)await button(card,'核对只读步骤').waitFor()
  await ledger(work,1)
  await shot(work,1440,'两步待发')
  await resize(ui,1280)
  for(const step of work.steps){
    work.check()
    await verify(board,step)
    assert.ok(await button(board.details,'只发送本步一次').isEnabled())
  }
  // 两次核验不应扣任务额度，任何提前启动或错误计量都禁止进入单题发送。
  await ledger(work,1)
  const verified=usage(ui.profile,checks)
  const winner=await compete(work)
  await button(panel,'刷新队列').click()
  const text=await receipt(work,board,winner)
  const records=usage(ui.profile,stages)
  assert.deepEqual(records.slice(0,8),verified)
  await shot(work,1280,'仅一项收件')
  return {winner,text,records}
}

/** 二启只读原收件并单独追加一次额度。旧核验必须失效，不点重新核验或投递，不将新增额度解释成任何审批。 */
async function reopen(work,{winner,text,records}){
  const {ui}=work
  await resize(ui,1024)
  const board=await locate(work)
  assert.ok(await receipt(work,board,winner)===text)
  assert.deepEqual(usage(ui.profile,stages),records)
  await shot(work,1024,'重开保留已用')
  // 补额只让未获预留的步骤可选择。打开后必须从虚构勾选与四道题开始，不能使用上次的发送按钮。
  await add(board.group,1)
  const other=work.steps[1-winner]
  await button(other.card,'核对只读步骤').click()
  const checkbox=board.details.getByRole('checkbox',{name:'已核对，输入全为虚构，仅需文字答复',exact:true})
  await checkbox.waitFor()
  assert.ok(!await checkbox.isChecked()&&await button(board.details,'仅验证本步 4 题').isDisabled())
  assert.ok(await board.details.locator('[data-reading-input]').textContent()===other.question)
  assert.equal(await button(board.details,'只发送本步一次').count(),0)
  await button(board.details,'返回队列').click()
  await board.details.getByText('队列记录',{exact:true}).waitFor()
  await board.panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  await shot(work,1024,'追加仍待核对')
  await ledger(work,2,winner)
  assert.deepEqual(usage(ui.profile,stages),records)
}

/** 每次只绑定当前控制器启动的这一窗。第二次以先前的只读凭据复查原件，首窗故障不得进入再发逻辑。 */
async function windowRun(work,{launch,runtime},prior){
  const ui=await launch({mode:'desk',runtime}),observer=watchMainWindow(ui)
  try{
    ui.page.setDefaultTimeout(12000)
    if(!prior)work.seal=identity(ui,work.output)
    work.ui=ui
    work.check()
    const result=prior?await reopen(work,prior):await first(work)
    observer.check()
    assert.deepEqual(ui.errors,[])
    return result
  }finally{
    observer.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
}

/** 由实装主控显式选择最后一次额度组。两份独立核验、并发原窗决定、唯一实际收件及二启追加分开核对。 */
export async function quota({launch,output,runtime}){
  fresh(output)
  const work={output,steps:prompts(),files:[],check:()=>assert.ok(identity(work.ui,output)===work.seal)}
  const prior=await windowRun(work,{launch,runtime})
  await windowRun(work,{launch,runtime},prior)
  // 退出后再复核最终计量。仅报告先获预留的步骤序号，不能把同窗请求并发扩大为两个原生请求同时出站。
  work.check()
  assert.deepEqual(usage(work.ui.profile,stages),prior.records)
  const result={场景:'最后一次额度',方式:'原窗协议并发提交',任务:1,步骤:2,名额:2,独立会话:2,依赖:0,初始额度:1,
    独立核验次数:8,并发决定:2,先占步骤:prior.winner+1,被阻步骤:2-prior.winner,已预留:1,实际启动:1,已收件:1,
    等待额度:1,重开已用:1,重开逐字一致:1,追加额度:1,追加后新增调用:0,操作授权:0,自动补发:0,额外窗口:0,
    实传:prior.records,截图:work.files}
  safeJson(result)
  return result
}

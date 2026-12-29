import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {openTaskDraft,seedEmptyProjects} from './queue-setup.mjs'
import {verify,send} from './w20-delivery-read.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const checks=Array(4).fill('verify'),round=[...checks,'ask']
const timeout=125000

/** 只接受实装控制器本次新建的专用目录。每次核对物理库及照片位置，禁止替身、重定向与手动工作区复用。 */
function identity({root,profile,database},output){
  const parent=realpathSync.native(tmpdir())
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite')&&output===join(parent,'shots'))
  // 内容随队列变化，物理身份在一次执行中必须不变。数据库和截图都不能指向已有业务位置。
  return [parent,root,profile,output,database].map(path=>{
    const info=lstatSync(path,{bigint:true})
    assert.ok(path===realpathSync.native(path)&&(path===database?info.isFile()&&info.nlink===1n:info.isDirectory()))
    return [info.dev,info.ino,info.birthtimeNs].join('/')
  }).join('|')
}

/** 按三步独立生成虚构文本。cut 给打断题稍长回复，parallel 另让对照题解释翻页规则，不延迟或篡改回执。 */
function prompts(cut,parallel=false){
  const specs=[['A1','登录输入核对','虚构登录页只需填代号。请用“代号”说明应填哪一项。','代号'],
    ['A2','登录提示核对','虚构登录页的代号为空时显示“请填写代号”。只需复述这条提示。','请填写代号'],
    ['B1','分页提示核对','虚构订单页翻页时保留筛选。请用“保留”说明筛选条件的处理。','保留']]
  return specs.map(([key,title,prompt,expected])=>{
    const tag='STEP-'+key+'-'+randomBytes(6).toString('hex').toUpperCase()
    const style=parallel&&key==='B1'?'再用约四百字举例解释这个虚构分页规则。':
      cut&&key==='A1'?'再用约三百字解释此虚构输入规则。':'然后仅写简短结论。'
    return {key,title,tag,expected,question:'虚构核对 '+tag+'。'+prompt+' 请先逐字写题号，'+style}
  })
}

/** 通过编辑器声明唯一一条直接依赖。故意补成环以验证未确认时不会创建工作，再解除回边恢复合法草案。 */
async function dependency(dialog,field){
  await field('步骤2依赖步骤1').check()
  const back=field('步骤1依赖步骤2')
  await back.check()
  await dialog.getByText(/循环依赖.*步骤 1 → 步骤 2 → 步骤 1/).waitFor()
  // 阻断期间不得保留可点击的旧核对、分工或保存决定。
  assert.ok(await button(dialog,'核对分工').isDisabled()&&await button(dialog,'保存草案').isDisabled())
  assert.equal(await button(dialog,'确认分工').count(),0)
  await back.uncheck()
  assert.ok(await field('步骤2依赖步骤1').isChecked())
}

/** 只读服务生成的本版快照。原断言在全窗数“目录　无”会叠加右栏的“可见目录　无”，导致无目录的正反例都中止。 */
async function reviewPlan(dialog,steps,owner){
  const plan=dialog.locator('.planEditor > div.choices')
  const boxes=plan.locator(':scope > section.reviewBox')
  assert.equal(await boxes.count(),steps.length)
  const dependency=steps.length===2?'步骤 2 等待 步骤 1':'无'
  assert.ok(await plan.getByText('依赖关系　'+dependency,{exact:true}).isVisible())
  // 接手预览与每步来源均需独立无目录。不能通过允许多匹配掩盖某一步意外授权。
  assert.ok(await dialog.locator('aside.planSummary').getByText('可见目录　无',{exact:true}).isVisible())
  for(const [i,step] of steps.entries()){
    const box=boxes.nth(i)
    assert.ok(await box.getByText('步骤 '+(i+1)+' · '+step.title,{exact:true}).isVisible())
    const rows=await box.locator(':scope > p').allTextContents()
    // 分别核对执行人、当次引擎、前序和完整原文，不能仅凭另一张卡上的题号或引擎文字通过。
    assert.equal(rows.length,4)
    assert.ok(rows[0].startsWith(owner+' · ')&&rows[0].endsWith(' · 本次 Codex'))
    assert.equal(rows[1],'目录　无')
    const prefix=i?'前序　步骤 1':'前序　无'
    assert.ok(rows[2]===prefix||rows[2]===prefix+' · 需要交付人参与')
    assert.ok(rows[3]==='输入　'+step.question)
  }
}

/** 从主会话把本次纯文本步骤交给对应项目现任。确认前核实范围、引擎和无目录，再由原任务卡取得稳定编号。 */
async function plan(work,steps){
  const {page}=work.ui,isA=steps.length===2
  const scope=isA?'A 商城':'B 订单',owner=isA?'小林':'小谭'
  const title=scope+(isA?'核对虚构登录说明':'核对虚构分页说明')
  await openTaskDraft(page,{title,scope})
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true}),field=name=>dialog.getByLabel(name,{exact:true})
  // 每个输入都单独填写，禁止将前题回答、项目历史或资料转入后题。
  await field('验收条件').fill('仅返回各步虚构题号和文字核对结论，不操作账号、目录或命令')
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),owner)
  for(const [i,step] of steps.entries()){
    if(i)await button(dialog,'添加步骤').click()
    const label='步骤'+(i+1)
    // 后续步骤保持同一任务交付人，且属于非独立复核的文字步骤。
    assert.equal(await field(label+'执行者').locator('option:checked').innerText(),owner)
    assert.ok(!await field(label+'独立复核').isChecked())
    await field(label+'名称').fill(step.title)
    await field(label+'输入').fill(step.question)
    await field(label+'引擎').selectOption('Codex')
  }
  if(isA)await dependency(dialog,field)
  await button(dialog,'核对分工').click()
  await button(dialog,'确认分工').waitFor()
  // 只从服务返回的当前快照读回依赖与输入，确认之前不准有尝试或新计量。
  await reviewPlan(dialog,steps,owner)
  await ledger(work,isA?[]:['queued','queued'])
  // 每一份方案都由原入口单独确认，避免用页面标题猜测后续回报的归属。
  await button(dialog,'确认分工').click()
  await dialog.waitFor({state:'hidden'})
  const id=await page.locator('[data-task-id]').filter({hasText:title}).getAttribute('data-task-id')
  assert.ok(id&&steps.every(step=>!step.taskId))
  for(const step of steps)step.taskId=id
}

/** 读取本批专用库的已确认步骤、前序、原尝试和调用。trace 另取同一次尝试的事件顺序，避免把预留当并行。 */
async function facts(work,trace=false){
  const {database,profile,app}=work.ui
  const steps=work.steps.filter(step=>step.taskId).map(({taskId,question})=>({taskId,question}))
  return app.evaluate(({app},{profile,database,steps,trace})=>{
    const {join}=process.getBuiltinModule('node:path')
    if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))throw Error('WRONG_SCOPE')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      // 独立只读事务内检查稳定的排队顺序和任务范围。这里不读取用户会话或模型正文。
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233)throw Error('WRONG_DB')
      const rows=db.prepare(
        'SELECT i.id,i.step,i.taskId,i.scope,i.body,i.state,i.approvalId,i.workState,a.startedAt,a.endedAt,a.state AS final,c.state AS charge '+
        'FROM queue_live i LEFT JOIN queue_attempts a ON a.itemId=i.id AND a.id=i.attemptId '+
        'LEFT JOIN queue_calls c ON c.attemptId=a.id AND c.scope=i.scope AND c.taskId=i.taskId ORDER BY i.ordinal').all()
      // 两项同属 A，独立任务 B 不得引用 A 的授权或等待项。实际工作边必须仅有 A1 到 A2 一条。
      const edges=db.prepare('SELECT parent,child,scope FROM org_work_edges').all()
      const linked=rows.length===0?edges.length===0:edges.length===1&&rows[0].scope===rows[1]?.scope&&
        rows[2]?.scope!==rows[0].scope&&edges[0].scope===rows[0].scope&&edges[0].parent===rows[0].step&&edges[0].child===rows[1].step
      const counted=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
      // 取原引擎启动和文字回报记录，不以按钮显示、面板打开或服务预留替代实际启动。
      const events=label=>db.prepare('SELECT count(*) n FROM queue_events WHERE label=?').get(label).n
      const same=rows.every((row,i)=>row.step&&row.taskId===steps[i]?.taskId&&row.body===steps[i].question&&!row.approvalId)
      const states=rows.map(row=>[row.state,row.workState,row.final,row.charge,!!row.startedAt,!!row.endedAt])
      const summary={same,linked,states,plans:counted('plan_versions'),items:counted('queue_items'),calls:counted('queue_calls'),
        attempts:counted('queue_attempts'),answers:counted('queue_read_answers'),started:events('文字核对已启动'),received:events('文字核对已收件'),
        stops:events('已请求打断'),unknown:events('结果待核实'),other:counted('attempts')+counted('auth_actions'),
        mock:db.prepare("SELECT count(*) n FROM queue_events WHERE label LIKE '模拟%'").get().n}
      if(!trace)return summary
      // 按同一事务的序号判断先后，避开系统时钟回拨和同一毫秒内多个事件。只返回行位与固定事件，不带凭证。
      const order=db.prepare(`SELECT i.id,e.label FROM queue_events e
        JOIN queue_live i ON e.itemId=i.id AND e.attemptId=i.attemptId
        WHERE e.label IN ('文字核对已启动','文字核对已收件','已请求打断','结果待核实') ORDER BY e.seq`).all()
      return order.map(event=>[rows.findIndex(row=>row.id===event.id),event.label])
    }finally{db.close()}
  },{profile,database,steps,trace})
}

/** 核对当前阶段应有的尝试数和计费状态。A1 失联保留启动，A2 暂停时必须始终没有申请、回执和原生尝试。 */
async function ledger(work,states){
  work.check()
  const count=state=>states.filter(s=>s===state).length
  const answers=count('done'),unknown=count('unknown'),attempts=answers+unknown
  const shapes={queued:['queued','waiting',null,null,false,false],paused:['paused','paused',null,null,false,false],
    done:['done','done','done','ended',true,true],unknown:['unknown','unknown','unknown','started',true,false]}
  // 任何多出的一次自动验证、补发或模拟操作都不能被解释成原任务完成。
  assert.deepEqual(await facts(work),{same:true,linked:true,states:states.map(s=>shapes[s]),plans:Math.ceil(states.length/2),
    items:states.length,calls:attempts,attempts,answers,started:attempts,received:answers,stops:unknown,unknown,other:0,mock:0})
  if(!attempts)assert.ok(!lstatSync(join(work.ui.profile,'meter.jsonl'),{throwIfNoEntry:false}))
  work.check()
}

/** 设置并等待空闲或实际占用。补名额只允许 B1 继续，不意味着恢复待核实的 A1 或放行 A2。 */
async function capacity(panel,size,taken){
  await panel.getByLabel('并发名额',{exact:true}).fill(String(size))
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　'+taken+' / '+size,{exact:true}).waitFor()
}

/** 绑定原任务及虚构步骤。重开也须从本次页面重新查找，不能借用关闭窗口的按钮或重新授予额度。 */
async function locate(work){
  const {page}=work.ui
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('设置名额并追加额度后，逐项核对虚构文字。',{exact:true}).waitFor()
  assert.equal(await panel.locator('.queueSignals').count(),0)
  // 只开放本次两个项目。B1 始终有自己的额度，A 的两步共用一次明确追加的两次额度。
  assert.equal(await button(panel,'调度就绪项').count(),0)
  assert.equal(await panel.locator('[data-queue-task]').count(),2)
  assert.equal(await panel.locator('[data-queue-item]').count(),3)
  for(const step of work.steps){
    const group=panel.locator('[data-queue-task="'+step.taskId+'"]')
    step.card=group.locator('[data-queue-item]').filter({has:page.getByText(step.title,{exact:true})})
    await step.card.waitFor()
  }
  return {panel,details:panel.locator('.queueDetails')}
}

/** 首次进入才设置指定名额和两项任务的预算。单名额链条与双名额打断共用同一份核准路径。 */
async function open(work,size=1){
  const board=await locate(work),{panel}=board
  await capacity(panel,size,0)
  for(const step of work.steps){
    // A1 已为同一任务确认两次额度。A2 不能再追加，也不能借用 B1 的调用。
    if(step.key==='A2')continue
    const n=step.key==='A1'?2:1
    const group=panel.locator('[data-queue-task="'+step.taskId+'"]')
    await group.getByLabel('追加调用数',{exact:true}).fill(String(n))
    await button(group,'追加额度').click()
    await group.getByText('已用 0 / '+n+' 次　预留 0 次',{exact:true}).waitFor()
  }
  return board
}

/** 核实本条的真实状态与可见权限。等待、暂停或结果未知时，原卡不提供核验、重试和恢复入口。 */
async function blocked(step,state){
  const {card}=step
  await card.getByText(state,{exact:true}).waitFor()
  assert.equal(await card.locator('button').count(),0)
}

/** 采集原窗当前阶段，不保留题号、外部答案、任务标识或路径。使用独占写入，截取前后复查该批工作区。 */
async function picture(work,width,label){
  const {page}=work.ui
  work.check()
  const layout=await page.evaluate(()=>({width:innerWidth,height:innerHeight,
    overflow:[document.documentElement,...document.querySelectorAll('dialog[open],.queueDetails,.queueCard')]
      .some(node=>node.clientWidth&&node.scrollWidth>node.clientWidth+1)}))
  assert.deepEqual(layout,{width,height:900,overflow:false})
  // 队列中仅显示固定步骤标题与状态。外部文本与项目短号用原控件选择器另加遮罩。
  const visible=await page.getByRole('dialog',{name:'执行队列',exact:true}).innerText()
  assert.ok(!work.steps.some(step=>visible.includes(step.tag)))
  safeJson(visible)
  const hidden='textarea,input[type=text],span[title],.source>small,[data-reading-input],[data-reading-answer],.queueExcerpt'
  const data=await page.screenshot({scale:'css',mask:[page.locator(hidden)],maskColor:'#d9dbe6',
    style:hidden+'{visibility:hidden!important}'})
  // 文件名只含固定场景与当前窗宽，取图不能改变输入或队列状态。
  work.check()
  const name='依赖-'+label+'-'+width+'.png',path=join(work.output,name)
  writeFileSync(path,data,{flag:'wx'})
  checkImage(path,width)
  work.files.push(name)
}

/** 从最终答复本人可见的卡片核对原题。返回的原文只供同批重开逐字比较，退回队列后才取图。 */
async function answer({details},step){
  const view=button(step.card,'查看答复')
  await view.waitFor({timeout})
  await view.click()
  const text=await details.locator('[data-reading-answer]').textContent()
  assert.ok(text?.includes(step.tag)&&text.includes(step.expected))
  assert.ok(await details.locator('[data-reading-input]').textContent()===step.question)
  await button(details,'返回队列').click()
  await details.getByText('队列记录',{exact:true}).waitFor()
  return text
}

/** 在可见的文字核对已启动状态打断 A1。只接受影响 A2 的本人确认，若已完成则本例中止，绝不重新投一题。 */
async function breakFirst(work,board){
  const [a,next,b]=work.steps,{details,panel}=board
  await a.card.getByText('执行中',{exact:true}).waitFor({timeout})
  await button(a.card,'打断').click()
  await details.getByText(next.title,{exact:true}).waitFor()
  assert.ok(!(await details.innerText()).includes(b.title))
  await button(details,'确认打断').click()
  // 服务只确认本机已停止接收。A1 不退已用额度，A2 暂停，B1 仍需等待额外名额。
  await blocked(a,'待核实')
  await blocked(next,'已暂停')
  await blocked(b,'等待名额')
  await panel.getByText('并发名额　1 / 1',{exact:true}).waitFor()
  await ledger(work,['unknown','paused','queued'])
  await picture(work,1280,'打断保留占用')
  await capacity(panel,2,1)
  await button(b.card,'核对只读步骤').waitFor()
}

/** 正向先完成 A1，再让 B1 独占唯一名额。A2 无需与 B1 建依赖，也不能在它占用时提前核验。 */
async function continueChain(work,board){
  const [a,next,b]=work.steps
  await answer(board,a)
  await ledger(work,['done','queued','queued'])
  await button(next.card,'核对只读步骤').waitFor()
  // 此时本人仅授权 B1。它尚在执行时，A2 仍无验证或发送入口。
  await verify(board,b)
  await send(board,b)
  await blocked(next,'等待名额')
  await board.panel.getByText('并发名额　1 / 1',{exact:true}).waitFor()
  await picture(work,1280,'等待名额')
  await answer(board,b)
  // 两个已完成项只能回看，唯一可发送的是现行 A2，仍须四题核验和单独点击。
  await ledger(work,['done','queued','done'])
  await button(next.card,'核对只读步骤').waitFor()
  assert.equal(await button(board.panel,'核对只读步骤').count(),1)
  await verify(board,next)
  await send(board,next)
  await answer(board,next)
}

/** 在同批只读表中复查计量。打断可能截断 A1 的最终计量，缺失时不补零或推断远端是否停下。 */
function meters(profile,cut){
  if(!cut)return {实传:usage(profile,[...round,...round,...round]),A1计量缺失:false}
  // B1 在打断完成后才启动核验，因此第五帧是否存在本题计量可以从同批固定顺序区分。
  const path=join(profile,'meter.jsonl'),info=lstatSync(path)
  assert.ok(info.isFile()&&info.nlink===1&&path===realpathSync.native(path)&&info.size>0&&info.size<65536)
  const rows=readFileSync(path,'utf8').trim().split('\n')
  assert.ok([9,10].includes(rows.length))
  const missing=rows.length===9
  return {实传:usage(profile,[...(missing?checks:round),...round]),A1计量缺失:missing}
}

/** 从零建项到本人逐次核准，包含一次不可保存的循环反例。只返脱敏数字、固定结论与原始计量，不自动重试。 */
async function execute({ui,output},cut){
  const id=identity(ui,output)
  assert.equal(readdirSync(output).length,0)
  const work={ui,output,steps:prompts(cut),files:[],check:()=>assert.ok(identity(ui,output)===id)}
  const [a,next,b]=work.steps
  await ledger(work,[])
  // 两份独立分工全部确认后才允许开启受控队列。初始额度和无目录身份均由本人界面核实。
  await resize(ui,1440)
  await seedEmptyProjects(ui.page)
  await plan(work,[a,next])
  await plan(work,[b])
  await ledger(work,['queued','queued','queued'])
  const board=await open(work)
  // 每步拥有独立会话，实际前序在界面上显示为等待依赖。不得用同会话先后或额度不足替代。
  await blocked(next,'等待依赖')
  await button(a.card,'核对只读步骤').waitFor()
  await button(b.card,'核对只读步骤').waitFor()
  await picture(work,1440,'等待前序')
  await resize(ui,1280)
  await verify(board,a)
  work.check()
  await send(board,a)
  if(cut){
    // 切断后只执行 B1。被影响的两张卡定点复查，不能按某张已完成推断其余两张仍安全。
    await breakFirst(work,board)
    await verify(board,b)
    await send(board,b)
    await answer(board,b)
    await blocked(a,'待核实')
    await blocked(next,'已暂停')
  }else await continueChain(work,board)
  // 容量、终态、费用计量分别核实。计量未知不等于原任务未曾领取。
  const states=cut?['unknown','paused','done']:['done','done','done']
  await board.panel.getByText(cut?'并发名额　1 / 2':'并发名额　0 / 1',{exact:true}).waitFor()
  assert.equal(await button(board.panel,'核对只读步骤').count(),0)
  await ledger(work,states)
  await resize(ui,1024)
  await picture(work,1024,cut?'独立任务完成':'三步完成')
  // 外层另查窗口数及安装原件。这些值只说明受控文字核对，没有写入、测试、验收或远端终止证据。
  await ledger(work,states)
  const result={场景:cut?'前序打断':'前序通过',项目:2,任务:2,步骤:3,依赖:1,循环阻断:true,确认前执行:0,等待依赖:1,等待名额:1,
    启动:cut?2:3,完成:cut?1:3,A1:cut?'待核实':'已完成',A2:cut?'已暂停':'已完成',B1:'已完成',A2调用:cut?0:1,
    最终占用:cut?1:0,验证:cut?8:12,自动补发:0,...meters(ui.profile,cut),远端停止:null,截图:work.files}
  safeJson(result)
  return result
}

/** 由实装父驱动传入新建的本人工作区和受控截图目录。仅核实正向只读步骤，保留父驱动原窗。 */
export async function run(scope){
  return execute(scope,false)
}

/** 使用独立空库验证本机打断、下游暂停和无关继续。没有完整回执时不取得再次发送资格。 */
export async function interrupt(scope){
  return execute(scope,true)
}

/** 两项都已投递才观察原窗。完成和打断竞争时只认原卡事实，绝不因错过时机再投一轮。 */
async function stopTogether(work,{panel,details}){
  const [a,next,b]=work.steps
  // 仅有预留不算启动。等到两张卡都实际开始或已完成再读同一帧，避免把两次不同刷新的状态拼成并发。
  for(const {card} of [a,b])await card.getByText(/^(执行中|已完成)$/).waitFor({timeout})
  const frame=await panel.evaluate(node=>({
    running:node.querySelectorAll('[data-queue-item][data-state="执行中"]').length,
    waiting:node.querySelectorAll('[data-queue-item][data-state="等待依赖"]').length,
    full:node.innerText.includes('2 / 2')
  }))
  const both=frame.running===2&&frame.waiting===1&&frame.full
  // 仅点击 A1，影响范围不含 B1。完成恰好撤下按钮时只回查终态，其他界面异常不能判作自然完成。
  if(await button(a.card,'打断').isVisible()){
    try{
      await button(a.card,'打断').click({timeout:2500})
      await details.getByText(next.title,{exact:true}).waitFor({timeout:2500})
      assert.ok(!(await details.innerText()).includes(b.title))
      await button(details,'确认打断').click({timeout:2500})
    }catch(error){
      if(error.name!=='TimeoutError'||!await button(a.card,'查看答复').isVisible())throw error
    }
  }
  // 只有点击后看到 A1 未决、A2 暂停且 B1 仍在运行，才具备本次同窗观察基础。终态另按事件序号核实。
  await a.card.getByText(/^(待核实|已完成)$/).waitFor({timeout})
  const cut=await a.card.getAttribute('data-state')==='待核实'
  if(cut){
    await blocked(a,'待核实')
    await blocked(next,'已暂停')
  }
  return {both,cut,continued:cut&&await b.card.getAttribute('data-state')==='执行中'}
}

/** 只有同批 A1、B1 的两个启动事件都早于首次终结才计为共同执行。打断先后以队列事务为准，不推断远端已停止。 */
async function chronology(work,cut){
  const events=await facts(work,true)
  const pos=(index,label)=>events.findIndex(([i,name])=>i===index&&name===label)
  const a=pos(0,'文字核对已启动'),b=pos(2,'文字核对已启动'),end=pos(2,'文字核对已收件')
  const stop=pos(0,'已请求打断'),last=pos(0,cut?'结果待核实':'文字核对已收件')
  assert.ok(a>=0&&b>=0&&end>b&&last>a&&events.length===(cut?5:4))
  // 原 A2 不能出现尝试或收件，B1 不能被打断。单次 A1 打断若晚于 B1 收件，照实记录未观测。
  assert.ok(cut?stop>a&&stop<last:stop===-1)
  const together=Math.max(a,b)<Math.min(cut?stop:last,end)
  return {共同执行:together,打断时B1执行中:cut&&b<stop&&stop<end}
}

/** 并发计量按实收顺序核对，两题的验证均须完整。缺 A1 回执时保留本机实际帧数，不能凭先后推定两个 Token 的归属。 */
function parallelMeters(work,cut){
  work.check()
  const path=join(work.ui.profile,'meter.jsonl'),info=lstatSync(path)
  assert.ok(info.isFile()&&info.nlink===1&&realpathSync.native(path)===path&&info.size>0&&info.size<65536)
  const n=readFileSync(path,'utf8').trim().split('\n').length
  assert.ok(n===10||cut&&n===9)
  return usage(work.ui.profile,[...checks,...checks,...Array(n-8).fill('ask')])
}

/** 在首次和重开窗口只查原题答复与控制权。A1 已完成的竞态允许 A2 回到可核对，绝不核验或发送它。 */
async function settled(work,board,cut){
  const [a,next,b]=work.steps
  const text=[await answer(board,b)]
  assert.ok(!text[0].includes(a.tag)&&!text[0].includes(next.tag))
  if(cut){
    await blocked(a,'待核实')
    await blocked(next,'已暂停')
  }else{
    // 仅在打断确实未发生时才应出现首题答复，且不能串入另两题的标识。
    text.push(await answer(board,a))
    assert.ok(!text[1].includes(b.tag)&&!text[1].includes(next.tag))
    await button(next.card,'核对只读步骤').waitFor()
  }
  await board.panel.getByText(cut?'并发名额　1 / 2':'并发名额　0 / 2',{exact:true}).waitFor()
  assert.equal(await button(board.panel,'核对只读步骤').count(),cut?0:1)
  // 计量、终态和事件必须互证。保留原文只供当前控制器内存比对，不写入截图、日志或脱敏回执。
  await ledger(work,cut?['unknown','paused','done']:['done','queued','done'])
  return {text,order:await chronology(work,cut),charges:parallelMeters(work,cut)}
}

/** 单次实传仅在第一窗。新建两份独立计划，分别核准后先投 B1，再投 A1，以原队列按钮申请打断。 */
async function startHold(work){
  const [a,next,b]=work.steps
  await ledger(work,[])
  await resize(work.ui,1440)
  await seedEmptyProjects(work.ui.page)
  await plan(work,[a,next])
  await plan(work,[b])
  // 额度只授权这两份计划，真实出站还需要各自四次核验以及一次明确的单题决定。
  await ledger(work,['queued','queued','queued'])
  const board=await open(work,2)
  await blocked(next,'等待依赖')
  await picture(work,1440,'双名额待发')
  await resize(work.ui,1280)
  for(const step of [b,a]){
    work.check()
    await verify(board,step)
  }
  for(const step of [b,a]){
    work.check()
    await send(board,step)
  }
  // 无论是否赶上并发窗口，都只返回本轮，不能通过再按打断、重投或合成延迟制造成功。
  const observation=await stopTogether(work,board)
  const before=await settled(work,board,observation.cut)
  await picture(work,1280,'并行后核对')
  return {observation,before}
}

/** 同批桌面控制器每次只运行一扇原窗。二启沿用原物理库，且只读回查，禁止再次进入第一窗的外发逻辑。 */
async function holdWindow(work,{launch,runtime},prior){
  const ui=await launch({mode:'desk',runtime}),watch=watchMainWindow(ui)
  try{
    ui.page.setDefaultTimeout(12000)
    if(!prior)work.seal=identity(ui,work.output)
    work.ui=ui
    work.check()
    if(!prior){
      const first=await startHold(work)
      assert.deepEqual(ui.errors,[])
      watch.check()
      return first
    }
    // 新窗口必须重新定位原任务原步骤，先查已收答复再核计量和事件顺序，防止重开自动续发。
    await resize(ui,1024)
    const after=await settled(work,await locate(work),prior.observation.cut)
    assert.ok(after.text.length===prior.before.text.length&&after.text.every((text,i)=>text===prior.before.text[i]))
    assert.deepEqual(after.order,prior.before.order)
    assert.deepEqual(after.charges,prior.before.charges)
    await picture(work,1024,'重开原状态')
    assert.deepEqual(ui.errors,[])
    watch.check()
  }finally{
    watch.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
}

/** 实装专用双名额组。只用外层指定的全新虚构工作区，重开限定同库，返回原窗观察、独立计量与脱敏图片。 */
export async function hold({launch,output,runtime}){
  const parent=realpathSync.native(tmpdir())
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  // 已存在登记意味着控制器可能复用了旧库。只允许首次打开前没有登记的实装临时批次。
  assert.ok(!lstatSync(join(parent,'workspace-w20.json'),{throwIfNoEntry:false}))
  assert.equal(realpathSync.native(output),output)
  assert.equal(readdirSync(output).length,0)
  const work={steps:prompts(true,true),output,files:[],check:()=>assert.ok(identity(work.ui,output)===work.seal)}
  const prior=await holdWindow(work,{launch,runtime})
  await holdWindow(work,{launch,runtime},prior)
  // 判定要求同窗观察与底层真实事件同时成立，未赶上时保留两题实耗和原始结果，不把未知改为已停止。
  const {before:{text,order,charges},observation:{both,continued,cut}}=prior
  const observed=both&&continued&&order.共同执行&&order.打断时B1执行中
  const result={场景:'并行打断',项目:2,任务:2,步骤:3,名额:2,依赖:1,循环阻断:true,确认前执行:0,等待依赖:1,
    启动:2,验证:8,实传:charges,...order,双卡同时执行:both,打断后乙仍在执行:continued,结论:observed?'已观测':'未观测',A1:cut?'待核实':'已完成',
    A2:cut?'已暂停':'可核对',B1:'已完成',A2调用:0,最终占用:cut?1:0,完成:text.length,重开逐字一致:text.length,
    重开新增计量:0,自动补发:0,远端停止:null,额外窗口:0,截图:work.files}
  safeJson(result)
  return result
}

// 运行中补充沿用同一份实装样本、依赖、身份及回执核对。仅导出原有外部操作，不向应用增加入口。
export {identity,prompts,plan,reviewPlan,ledger,facts,capacity,blocked,picture,answer,parallelMeters}

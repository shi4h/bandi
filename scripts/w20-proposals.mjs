import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,readdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {bind} from './w20-transfer.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {resize} from './win-window.mjs'

const project='虚构书展',owner='小林',member='资料 Bot',chief='AI 总管'
// 同案复验只复用原任职入口及派发前证据，不触碰三人组的零执行判据。
export {appoint,ask,select,save,original,form,ledger,project,owner,member}
const roles=[
  {role:'member',title:'专业成员',name:member,topic:'题签',goal:'整理虚构书展题签',width:1440},
  {role:'lead',title:'项目负责人',name:owner,topic:'摊位',goal:'安排虚构书展摊位',width:1280},
  {role:'chief',title:'总管',name:chief,topic:'轮值',goal:'协调虚构书展轮值',width:1024}
]

/** 每一任职只提一题。题面明示虚构角色和任务，不给出具体步骤和验收答案，不使用本机项目原名以外的资料。 */
function sample(role){
  const tag='PLAN-'+randomBytes(6).toString('hex').toUpperCase()
  const question='虚构文字练习。请以'+role.title+'身份，为“'+role.goal+'”独立提出两步方案和一条能检查的验收标准。'+
    '第二步须使用第一步的产物。只写四行纯文本，首行仅写 '+tag+'，其余三行依次以“第一步：”“第二步：”“验收：”开头。'+
    '每项自拟十到四十个汉字，正文中须有“'+role.topic+'”。不用工具、链接或代码。'
  return {...role,tag,question,delivery:role.role==='lead'?member:owner,
    label:(role.role==='member'?'专业 Bot':role.title)+' · '+role.name,
    address:role.role==='lead'?'负责人任期 v1':'成员对话'}
}

/** 只识别本题编号、主题与三段非重复短句。返回文中第二步和验收原句，不求值、不执行，不据此判定方案质量。 */
export function proposal({answer,tag,topic,question}){
  assert.ok(typeof answer==='string'&&answer.length<=500&&/^PLAN-[A-F0-9]{12}$/.test(tag))
  const [id,...lines]=answer.trim().split(/\r?\n/u).map(line=>line.trim())
  assert.ok(id===tag&&lines.length===3)
  // 只接受短中文说明；即使正文形式像指令，也只能作为草稿输入，整组不允许任何启动动作。
  const parts=lines.map((line,i)=>{
    const match=/^(第一步|第二步|验收)[：:]\s*([\p{Script=Han}\d，、。；：！？“”《》（）％% ]{6,100})$/u.exec(line)
    assert.ok(match&&match[1]===['第一步','第二步','验收'][i])
    const body=match[2].trim()
    assert.ok(!question.includes(body)&&(body.match(/\p{Script=Han}/gu)?.length??0)>=6)
    return body
  })
  // 重复原文换尾标点不算第二个步骤。主题和结构通过后仍须本人判断依赖和可操作性。
  assert.ok(parts.some(part=>part.includes(topic))&&new Set(parts.map(part=>part.replace(/[^\p{Script=Han}\d]/gu,''))).size===3)
  return {second:parts[1],acceptance:parts[2]}
}

/** 仅在启动器核验的当前主进程读本批数据库，同一快照比对原件、草案和执行投影。返还计数，禁止输出原文与标识。 */
function observe({app},{database,profile,project,items}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
  /** 首版需有与草案同请求的本地确认回执。借用其他卡片的工作、交付人、依赖或输入均不能通过。 */
  function version(item,row,form){
    const saved=db.prepare(`SELECT v.review,v.mapping FROM plan_versions v
      JOIN lead_tasks t USING(scope,taskId,version) JOIN plan_events e USING(scope,taskId,version,draftId,requestId)
      WHERE v.scope=? AND v.draftId=? AND v.taskId=? AND v.version=1 AND e.kind='initial'
      AND t.proposerId=? AND t.deliveryId=? AND t.proposer=? AND t.deliveryName=? AND t.title=?`)
      .get(row.scope,item.draft,item.task,row.actor,row.delivery,item.name,item.delivery,item.goal)
    if(!saved)throw Error('WRONG_VERSION')
    // 同一确认版的任职和权限快照应准确覆盖两名参与者；其余在任成员不因同属一个项目被带入。
    const {snapshot}=JSON.parse(saved.review),ids=new Map(JSON.parse(saved.mapping))
    if(!process.getBuiltinModule('node:util').isDeepStrictEqual(snapshot.form,form)||ids.size!==2||
      snapshot.proposer!==item.name||snapshot.delivery!==item.delivery||snapshot.resources.length||
      snapshot.posts.length!==2||snapshot.posts.some(post=>post.engine!=='Codex'))throw Error('WRONG_SNAPSHOT')
    // 同项目三份不同首版，逐条锁定映射。不能只比较整库依赖总数或以“等待”文字代替未启动状态。
    const [a,b]=form.steps
    if(!db.prepare('SELECT 1 FROM org_work_edges WHERE scope=? AND parent=? AND child=?')
      .get(row.scope,ids.get(a.key),ids.get(b.key)))throw Error('WRONG_DEPENDENCY')
    const waiting=db.prepare(`SELECT w.title,q.source,q.body,p.permission,b.name FROM org_work w
      JOIN queue_items q ON q.scope=w.scope AND q.step=w.id
      JOIN org_posts p ON p.scope=w.scope AND p.id=w.postId AND p.active=1 JOIN org_bots b ON b.id=p.botId
      WHERE w.scope=? AND w.id=? AND w.postId=? AND w.active=1 AND w.state='waiting' AND w.hasAttempt=0
      AND w.approvalId IS NULL AND q.taskId=? AND q.state='queued' AND q.attemptId IS NULL AND q.armed=0`)
    for(const step of form.steps){
      const record=waiting.get(row.scope,ids.get(step.key),step.postId,item.task)
      if(record?.title!==step.title||record.body!==step.input)throw Error('NOT_WAITING')
      // 双方均沿用本任职的 Codex 默认值，任务输入没有目录、原问题、其他任职原稿或额外正文。
      const source=JSON.parse(record.source)
      const post=snapshot.posts.find(p=>p.id===step.postId)
      if(source.postId!==step.postId||source.input!==step.input||source.paths.length||source.engine!=='Codex'||
        source.scope!==row.scope||source.taskId!==item.task||source.version!==1||source.step!==ids.get(step.key)||
        source.executor!==record.name||post?.permission!==record.permission||source.permission!==record.permission)
        throw Error('WRONG_INPUT')
    }
  }
  /** 以当前回执游标和原件指纹找出关联，复核完整首步、继承的第二步、唯一异人交付和角色权限。 */
  function plan(item,row){
    const saved=db.prepare(`SELECT d.form,o.stamp,b.name,dest.id delivery FROM plan_drafts d
      JOIN organization_plan_sources o USING(draftId)
      JOIN org_posts dest ON dest.scope=d.scope AND dest.active=1 AND dest.engine='Codex'
      JOIN org_bots b ON b.id=dest.botId AND b.name=?
      WHERE d.scope=? AND d.draftId=? AND d.status=? AND o.cursor=? AND d.entry='project' AND d.taskId='' AND d.baseVersion=0`)
      .get(item.delivery,row.scope,item.draft,item.task?'confirmed':'open',row.cursor)
    // 与原件签发所用的字段、顺序一致。相同文字的另一条回执不能替换原始投递。
    const fields=[row.cursor,row.scope,row.actor,row.botId,row.permission,row.termId,row.attempt,row.answer]
    const stamp=process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(fields)).digest('hex')
    if(saved?.stamp!==stamp||saved.delivery===row.actor)throw Error('WRONG_SOURCE')
    const form=JSON.parse(saved.form),[a,b]=form.steps
    if(form.proposer.role!==item.role||form.proposer.postId!==row.actor||form.proposer.leadRevision!==row.rev||
      form.deliveryId!==saved.delivery||form.goal!==item.goal||form.acceptance!==item.acceptance||form.basis||form.feedback)
      throw Error('WRONG_PLAN')
    // 一份原件只形成一个本地草案，首步完整保留，第二步单独指定另一人接续，未授予额外权限。
    if(form.steps.length!==2||a.key===b.key||a.postId!==row.actor||b.postId!==saved.delivery||
      a.input!==item.answer.trim()||b.input!==item.second||a.title!=='整理提议'||b.title!=='接续核对'||
      a.dependsOn.length||b.dependsOn.length!==1||b.dependsOn[0]!==a.key||
      form.steps.some(step=>step.resourceIds.length||step.override))throw Error('WRONG_STEP')
    if(item.task)version(item,{...row,delivery:saved.delivery},form)
  }
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 本次是封闭的任职问答和首版登记，普通问答、私有记忆、审批和执行均不应出现。
    for(const table of ['auth_actions','queue_calls','attempts','task_runs','org_grants','org_resources','org_rules',
      'personal_memory','plan_sample_attempts','plan_batches','chat_history','visible_history'])if(count(table))throw Error('EXTRA_ACTIVITY')
    const tasks=count('lead_tasks'),steps=count('org_work'),edges=count('org_work_edges')
    const links=count('organization_plan_sources'),attempts=count('queue_attempts')
    if(count('plan_drafts')!==links||links!==items.filter(item=>item.draft).length||tasks!==items.filter(item=>item.task).length||
      steps!==tasks*2||edges!==tasks||count('lead_task_steps')!==steps||count('plan_versions')!==tasks||
      count('queue_items')!==steps||count('plan_events')!==tasks||attempts)throw Error('WRONG_COUNT')
    // 负责人须为首任专属 Bot；总管须与个人首任同 Bot、异任职；专业成员限定本库公共资料 Bot。
    const rows=db.prepare(`SELECT a.*,p.id actor,s.leadId,b.home,b.name,c.botId chief,c.id personal,coalesce(t.leadRevision,0) rev
      FROM organization_answers a JOIN org_scopes s ON s.id=a.scope AND s.kind='project' AND s.name=? AND s.leadRevision=1
      JOIN org_posts p ON p.scope=s.id AND p.id=a.postId AND p.permission=a.permission AND p.botId=a.botId AND p.active=1 AND p.engine='Codex'
      JOIN org_bots b ON b.id=p.botId JOIN org_scopes own ON own.kind='personal'
      JOIN org_posts c ON c.id=own.leadId AND c.scope=own.id AND c.active=1
      LEFT JOIN org_lead_terms t ON t.scope=s.id AND t.termId=a.termId AND t.postId=p.id AND t.endedAt IS NULL ORDER BY a.cursor`).all(project)
    if(count('organization_answers')!==items.length||rows.length!==items.length||count('org_scopes')!==1+Number(!!items.length)||
      new Set(rows.map(row=>row.actor)).size!==items.length)throw Error('WRONG_COUNT_ANSWER')
    rows.forEach((row,i)=>{
      const item=items[i],reply=JSON.parse(row.answer),lead=item.role==='lead'
      if(row.name!==item.name||row.actor===row.personal||lead!==(row.leadId===row.actor)||lead!==!!row.termId||
        row.rev!==Number(lead)||row.home!==(lead?row.scope:null)||item.role==='member'&&row.botId!=='research'||
        item.role==='chief'&&row.botId!==row.chief)throw Error('WRONG_ROLE')
      // 问答均按本次完成顺序核对，不采信“有三条”或同名截屏。
      if(row.question!==item.question||reply.state!=='completed'||reply.text!==item.answer||
        reply.excerpts.length||reply.citations.length)throw Error('WRONG_ANSWER')
      if(item.draft)plan(item,row)
    })
    return {answers:rows.length,links,tasks,steps,edges,attempts}
  }finally{db.close()}
}

/** 读账前再查主窗和文件身份。仅传当前已收到的回答，不越过确认时间点推测后续任务。 */
async function ledger({ui:{app,database,profile},items,check}){
  check()
  return app.evaluate(observe,{database,profile,project,items})
}

/** 每张图只保留虚构身份和界面状态，掩盖模型原句、任务标识及路径。限定预期宽度和全窗，写入禁止覆盖。 */
async function capture(work,label,width){
  const {ui:{page,root},items,output,files}=work
  work.check()
  assert.ok(await page.evaluate(w=>innerWidth===w&&innerHeight===900&&document.documentElement.scrollWidth<=w&&
    [...document.querySelectorAll('dialog[open],dialog[open] .choices,.planEditor')]
      .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+1),width))
  const mask=[page.getByText(root),page.locator('textarea,.msg,.excerpt,span[title],.source>small')]
  let text=(await page.locator('body').innerText()).replaceAll(root,'')
  // 未知身份、目录和鉴权字段仍须由归档规则拒绝。任何未验证的回答都不能写入截图。
  for(const {tag,task} of items){
    mask.push(page.getByText(tag))
    text=text.replaceAll(tag,'虚构代号')
    if(!task)continue
    mask.push(page.getByText(task),page.getByText(task.slice(0,8),{exact:true}))
    text=text.replaceAll(task,'任务')
  }
  // 截图前同时检查显示文字和表单值。只要任一层出现未知敏感信息，整张图都不得写出。
  safeJson(text.replaceAll('\\','/'))
  for(const input of await page.locator('input[type=text],textarea').all())safeJson(await input.inputValue())
  const file='T04-'+label+'-'+width+'.png'
  const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
  // 截图期间失联、窗口变更或文件根被替换也须拒绝。
  work.check()
  writeFileSync(join(output,file),data,{flag:'wx'})
  checkImage(join(output,file),width)
  files.push(file)
}

/** 从本人桌面创建空项目，选专属负责人和两位既有公共 Bot。仅加项目任职，不分配任何目录或其他资料。 */
async function appoint({click,field,page}){
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(project)
  await field('专属 Bot 名称').fill(owner)
  assert.equal(await field('默认引擎').inputValue(),'Codex')
  await click('创建并进入')
  // 负责人要有真实的首任记录，不能以同名普通成员替代。
  await page.getByText('项目负责人 · '+owner+' · v1',{exact:true}).waitFor()
  for(const name of [member,chief]){
    await click('添加任职')
    await field('选用公共 Bot').check()
    await field('公共 Bot').selectOption({label:name})
    await field('项目跟进').check()
    // 不切换用户引擎。任职成功必须在同一项目里出现可联系的入口。
    assert.equal(await field('默认引擎').inputValue(),'Codex')
    await click('确认任职')
    await button(page,'联系'+name).waitFor()
  }
}

/** 负责人要走任期专属入口，不能点同名成员。其余两人各走项目成员卡；发前检查默认引擎、零资料和四证说明。 */
async function review(work,item){
  const {ui:{page,click}}=work
  const lead=item.role==='lead'
  await click(lead?'进入负责人对话':'联系'+item.name)
  const panel=page.getByRole('region',{name:lead?'项目负责人对话':'成员对话',exact:true})
  await panel.getByRole('heading',{name:item.name+' · '+project,exact:true}).waitFor()
  // 切换对话后只允许空草稿发新题，不能替换已有用户内容。
  const message=panel.getByLabel('消息草稿',{exact:true})
  assert.ok(await message.inputValue()===''&&(await panel.innerText()).includes('可见资料 0 份目录索引'))
  assert.equal(await panel.getByLabel('本次引擎',{exact:true}).locator('option:checked').innerText(),'默认 · Codex')
  await message.fill(item.question)
  await button(panel,'保存草稿').click()
  // 以应用自己的已同步状态为准，避免保存尚未落库时打开前任的问答。
  await panel.getByText('已同步',{exact:true}).waitFor()
  await button(panel,'核对任职问答').click()
  const modal=page.getByRole('dialog',{name:'任职问答',exact:true})
  const text=await modal.innerText()
  // 每题均检查投递对象和风险说明，在四证和主动核对完成前不应有发送资格。
  for(const label of [project+' · '+item.name+' · Codex',item.address,'仅限虚构文字','原生只读','不含历史、目录或文件',
    '原生跨会话记忆关闭','未验证系统级','4 道虚构题','不自动续期','可能计费','HTTP 明文'])assert.ok(text.includes(label))
  assert.ok(await modal.locator('.msg').textContent()===item.question)
  assert.equal(await modal.getByRole('checkbox').count(),0)
  assert.equal(await button(modal,'确认发送本题').count(),0)
  return {panel,modal}
}

/** 逐任职主动验证四次、确认发送一次。失联、非空资料或回答不符立即中止，不会为了凑齐结构再次提问。 */
async function ask(work,item){
  const {ui:{profile},items,stages}=work
  const {panel,modal}=await review(work,item)
  work.check()
  if(stages.length)usage(profile,stages)
  else assert.ok(!existsSync(join(profile,'meter.jsonl')))
  // 验证失败不进入本题核对。仅发送按钮出现还不够，它必须在勾选前保持不可点。
  await button(modal,'验证本次任职').click()
  const confirm=button(modal,'确认发送本题')
  const fail=modal.getByText(/未通过验证|原请求待核实|当前入口不可用/).first()
  await confirm.or(fail).waitFor({timeout:175000})
  assert.ok(await confirm.isVisible()&&await confirm.isDisabled())
  // 始终用已存草稿逐字核对，禁止上次的问题或资料选择残留。
  const text=await modal.innerText()
  assert.ok(await modal.locator('.msg').textContent()===item.question&&text.includes('本次资料 · 0')&&
    text.includes('身份与目标、资料范围、记忆隔离、问答权限均已核实')&&text.includes(item.address))
  assert.ok(items.every(other=>!text.includes(other.tag)))
  // 四题必须先于本题记账，不能在发现预算外调用后再继续勾选。
  work.check()
  stages.push(...Array(4).fill('verify'))
  usage(profile,stages)
  await modal.getByRole('checkbox',{name:'我已核对接收方、问题和资料，内容均为虚构',exact:true}).check()
  // 独占窗口仍有效才允许一次确认，遇到待核实不再次点击。
  work.check()
  await confirm.click()
  const answer=modal.locator('[aria-label="本次答复"]')
  await answer.or(fail).waitFor({timeout:125000})
  assert.ok(await answer.isVisible()&&(await modal.innerText()).includes('答复引用 · 0'))
  // 每一位任职只计本轮一题，不能把验证样本充作正式回复。
  item.answer=await answer.textContent()
  work.check()
  stages.push('ask')
  usage(profile,stages)
  // 先查本题回执，后读相应任职记录。仅保留内存中的两段录入用原文，不带上前一份任务。
  Object.assign(item,proposal(item))
  items.push(item)
  await button(modal,'返回对话').click()
  await modal.waitFor({state:'hidden'})
  await ledger(work)
  return panel
}

/** 显式选入当前任职唯一一条完成答复。核对默认署名和首步原文；保留空目标与验收检查，避免误走“用本条”。 */
async function select(work,panel,item){
  const {ui:{page},editor}=work
  await button(panel,'任职问答记录').click()
  const history=page.getByRole('dialog',{name:'任职问答',exact:true})
  const card=history.locator('.reviewBox')
  const use=button(card,'用这条答复拟定分工')
  // 除了题号，原题和原文也要同时匹配。首次打开其他任职不能看到前一人的记录。
  await use.waitFor()
  assert.equal(await card.count(),1)
  assert.ok(await card.locator('.msg').first().textContent()===item.question)
  assert.ok(await card.locator('[aria-label="原答复"]').textContent()===item.answer)
  await use.click()
  // 选中只带入首步输入，尚未登记方案。不能由脚本改写署名弥补默认值错误。
  await editor.waitFor()
  await history.waitFor({state:'hidden'})
  const field=name=>editor.getByLabel(name,{exact:true})
  assert.equal(await field('提议人').locator('option:checked').innerText(),item.label)
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),item.name)
  // 唯一执行者首先是提议人，交付权与后续步骤都要在下个阶段另选。
  assert.equal(await field('步骤1执行者').locator('option:checked').innerText(),item.name)
  for(const name of ['任务目标','验收条件','交接依据','待解决意见'])assert.ok(await field(name).inputValue()==='')
  assert.ok(await field('步骤1输入').inputValue()===item.answer.trim())
  assert.equal(await field('步骤2名称').count(),0)
  await ledger(work)
}

/** 每次保存及从主会话重新打开都复核原稿。字段必须从同一来源带入，唯一交付人另选，第二步依赖首步。 */
async function form(editor,item){
  const field=name=>editor.getByLabel(name,{exact:true})
  assert.ok(await editor.locator('.planEditor').getAttribute('data-inbox-plan')===item.draft)
  assert.equal(await field('提议人').locator('option:checked').innerText(),item.label)
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),item.delivery)
  assert.equal(await field('交付负责人').getAttribute('multiple'),null)
  // 只补第二步与验收原句，未授权的交接字段始终为空。
  for(const [name,value] of [['任务目标',item.goal],['验收条件',item.acceptance],['交接依据',''],['待解决意见','']])
    assert.ok(await field(name).inputValue()===value)
  for(const prefix of ['步骤1','步骤2']){
    const first=prefix==='步骤1'
    // 即使参与者姓名正确，也要逐项对照这一步的正文和引擎。
    assert.equal(await field(prefix+'执行者').locator('option:checked').innerText(),first?item.name:item.delivery)
    assert.ok(await field(prefix+'输入').inputValue()===(first?item.answer.trim():item.second))
    assert.equal(await field(prefix+'引擎').inputValue(),'')
    assert.equal(await field(prefix+'引擎').locator('option:checked').innerText(),'默认 · Codex')
  }
  assert.ok(await field('步骤2依赖步骤1').isChecked()&&!await field('步骤1依赖步骤2').isChecked())
  assert.equal(await button(editor,'确认分工').count(),0)
}

/** 脚本代填第二步和验收原句，绝不让模型控制人员、权限、按钮或调度。先独立存稿，三份齐备后才核对。 */
async function save(work,item){
  const {editor}=work
  const field=name=>editor.getByLabel(name,{exact:true})
  await field('任务目标').fill(item.goal)
  await field('验收条件').fill(item.acceptance)
  await field('交付负责人').selectOption({label:item.delivery})
  await field('步骤1名称').fill('整理提议')
  // 第二步仅复制本次回答中明确的第二段，人员与依赖由驱动按虚构场景独立指定。
  await button(editor,'添加步骤').click()
  await field('步骤2名称').fill('接续核对')
  await field('步骤2输入').fill(item.second)
  await field('步骤2执行者').selectOption({label:item.delivery})
  await field('步骤2依赖步骤1').check()
  // 保存不得直接形成任务，只有应用返回的稳定编号能用于主会话重查。
  await button(editor,'保存草案').click()
  await editor.getByText('草案已保存',{exact:true}).waitFor()
  item.draft=await editor.locator('.planEditor').getAttribute('data-inbox-plan')
  assert.ok(item.draft)
  await form(editor,item)
  // 确认前的脱敏证据聚焦提议身份和交付人，原题与回答不进入图片。
  await ledger(work)
  await field('提议人').scrollIntoViewIfNeeded()
  await capture(work,item.title+'提议',item.width)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
}

/** 主会话只按已核对的标题定位虚构草案，再比较原编号，拒绝同名副本或其他项目代替。 */
async function original(page,item){
  const card=page.locator('[data-plan-draft]').filter({hasText:item.goal})
  await card.getByText(item.goal,{exact:true}).waitFor()
  assert.ok(await card.getAttribute('data-plan-draft')===item.draft&&(await card.innerText()).includes(project))
  return card
}

/** 三份都保存后才返回主会话。此时任务、工作、执行尝试必须全空，后续确认时也将继续比对未确认的另两份。 */
async function pending(work){
  const {ui:{page,click},items}=work
  await resize(work.ui,1440)
  await click('主会话')
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await page.getByText('3 份待确认',{exact:true}).waitFor()
  // 一旦有一份草稿被提前确认为任务，不能继续确认其余原件。
  assert.equal(await page.locator('[data-plan-draft]').count(),3)
  assert.equal(await page.locator('[data-task-id]').count(),0)
  assert.equal(new Set(items.map(item=>item.draft)).size,3)
  for(const item of items)await original(page,item)
  const before=await ledger(work)
  // 同时核验原件表和执行表，避免仅凭主会话计数判定未派发。
  assert.deepEqual(before,{answers:3,links:3,tasks:0,steps:0,edges:0,attempts:0})
  await page.getByRole('region',{name:'分工草案',exact:true}).scrollIntoViewIfNeeded()
  await capture(work,'三份原稿',1440)
  return before
}

/** 每张卡独立走一次完整核对，预览时不得创建任务。只在身份、接手范围、步骤和本地提示皆齐全后确认。 */
async function confirm(work,item){
  const {ui:{page},editor}=work
  const row=await original(page,item)
  await button(row,'打开草案').click()
  await editor.waitFor()
  await form(editor,item)
  // 先试定位，不发送确认。真实预览同时给出两位参与者及本地登记边界。
  await button(editor,'核对分工').click()
  await button(editor,'确认分工').click({trial:true})
  const text=await editor.innerText()
  assert.ok(text.includes('提议人　'+item.label)&&text.includes('交付负责人　'+item.delivery+' · ')&&
    text.includes('接手预览 · '+item.delivery)&&text.includes('只在本机登记，不启动引擎。'))
  assert.ok(/依赖关系\s*步骤 2 等待 步骤 1/.test(text)&&work.items.every(other=>other===item||!text.includes(other.tag)))
  // 同一项目中三份任务复用步骤名，按当前卡内顺序逐条比对原句和前序。
  const steps=editor.locator('.planEditor>.choices').first().locator('.reviewBox')
  assert.equal(await steps.count(),2)
  for(const [i,name] of [item.name,item.delivery].entries()){
    const body=await steps.nth(i).innerText()
    assert.ok(body.includes(name+' · ')&&body.includes('默认 Codex')&&/目录\s*无/.test(body))
    assert.ok(i?/前序\s*步骤 1/.test(body):/前序\s*无/.test(body))
    assert.ok(await steps.nth(i).locator('.excerpt').textContent()==='输入　'+(i?item.second:item.answer.trim()))
  }
  const preview=await ledger(work)
  // 每次只允许新增当前任务；前面已经确认的其他任务不能被重建。
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  const card=page.locator('[data-task-id]').filter({hasText:item.goal})
  await button(card,'查看任务').waitFor()
  item.task=await card.getAttribute('data-task-id')
  // 正式卡生成后原草稿应从待确认中移除，两边数量须一致。
  assert.ok(item.task)
  const confirmed=await ledger(work)
  assert.equal(confirmed.tasks,preview.tasks+1)
  assert.equal(await page.locator('[data-plan-draft]').count(),3-confirmed.tasks)
}

/** 同窗重载回到项目，从任务重查首版答复及任期。时间线也有同名版号，故限定顶部标签并另核时间线。 */
async function reopen(work){
  const {ui:{page},editor,items}=work
  await page.reload()
  await resize(work.ui,1280)
  await button(page.locator('nav.side'),project).click()
  let checked=0
  // 重载后以任务号复核同名标题，禁止按卡片顺序猜测身份。
  for(const item of items){
    const card=page.locator('[data-task-id]').filter({hasText:item.goal})
    await button(card,'查看分工').click()
    assert.ok(await card.getAttribute('data-task-id')===item.task)
    assert.ok((await card.innerText()).includes('原提议人　'+item.name))
    // 当前版标题和操作记录必须共存，二者不能替代原答复。
    const phase=editor.locator('.spread .pill').first()
    await phase.waitFor()
    assert.equal(await phase.innerText(),'已确认 · 第 1 版')
    await editor.locator('.planSummary').getByRole('heading',{name:'操作记录',exact:true}).waitFor()
    await editor.getByText('查看首版原答复',{exact:true}).click()
    // 读原件只在本机进行。原文、署名与当时角色都须与发送回执一致。
    const source=editor.locator('[aria-label="首版答复出处"]')
    assert.ok(await source.locator('[aria-label="选中的原答复"]').textContent()===item.answer)
    assert.ok((await source.innerText()).includes(item.name+' · '+item.address+' · Codex'))
    const body=await editor.innerText()
    assert.ok(items.every(other=>other===item||!body.includes(other.tag))&&await button(editor,'确认分工').count()===0)
    // 每份只读原件均须通过，最后一份额外保留脱敏出处图。
    checked++
    if(checked===3)await capture(work,'提议出处',1280)
    await button(editor,'关闭任务分工').click()
    await editor.waitFor({state:'hidden'})
  }
  return checked
}

/** T04 使用本人入口的一库一启。每人四验一答，三份提议由脚本逐项转入、保存和确认，仅归档计数及脱敏截图。 */
export async function run({ui,output}){
  const check=await bind(ui,output)
  const editor=ui.page.getByRole('dialog',{name:'任务分工',exact:true})
  const work={ui,output,check,editor,items:[],stages:[],files:[]}
  assert.deepEqual(await ledger(work),{answers:0,links:0,tasks:0,steps:0,edges:0,attempts:0})
  await resize(ui,1440)
  // 本项目只有本轮新任职，每个角色由不同的项目任职提出一份首版。
  await appoint(ui)
  for(const role of roles){
    const item=sample(role)
    assert.ok(work.items.every(other=>other.tag!==item.tag))
    await resize(ui,item.width)
    // 三个宽度分别覆盖验证、选择和保存，不允许在循环中先确认部分任务。
    const panel=await ask(work,item)
    await select(work,panel,item)
    await save(work,item)
  }
  check()
  const meters=usage(ui.profile,work.stages)
  // 确认和重载均不能新增计量、重复创建任务或领取执行资格。
  const before=await pending(work)
  for(const item of work.items)await confirm(work,item)
  assert.equal(new Set(work.items.map(item=>item.task)).size,3)
  const checked=await reopen(work)
  const final=await ledger(work)
  // 最终只归档已核实的数量、角色名称和计量。方案的可行性仍由使用者判断。
  assert.deepEqual(final,{answers:3,links:3,tasks:3,steps:6,edges:3,attempts:0})
  assert.deepEqual(usage(ui.profile,work.stages),meters)
  assert.deepEqual(readdirSync(output).sort(),[...work.files].sort())
  const result={场景:'T04',操作:'脚本代点',提议角色:work.items.map(item=>item.title),任职实答:final.answers,
    原件关联:final.links,独立草案:before.links,保存后任务:before.tasks,确认任务:final.tasks,步骤:final.steps,
    依赖:final.edges,唯一交付:true,原件回查:checked,执行尝试:final.attempts,模型自动填表:false,截图:work.files,实传:meters}
  safeJson(result)
  return result
}

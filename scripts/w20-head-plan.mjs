import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {prepareQuestion} from './send-smoke.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {resize} from './win-window.mjs'

const project='虚构商城',goal='核对虚构商城的登录提示',chief='AI 总管',owner='小林'
const acceptance='列出两种提示及适用情形',basis='仅依据本地虚构说明'
const steps=[['整理提示','列出密码错误和超时两条提示'],['编排说明','按前一步清单标注适用情形']]
const verification=Array(4).fill('verify')

/** 以卷、编号和创建时刻锁定本批原件。拒绝链接和替换，错误不携带路径或样本正文。 */
function identity(path,file=false){
  const info=lstatSync(path,{bigint:true})
  assert.ok(info.ino>0n&&realpathSync.native(path)===path&&(file?info.isFile()&&info.nlink===1n:info.isDirectory()))
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 外层只启动一次全新 desk 工作区。核实登记、主窗和空输出目录，返回供每次读账、发题和截图前复查的函数。 */
async function bind({app,page,root,folder,profile,database,errors},output){
  const parent=realpathSync.native(tmpdir())
  assert.ok(dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  assert.ok(output===join(parent,'shots')&&!readdirSync(output).length&&!existsSync(join(profile,'meter.jsonl')))
  // 仅检查启动器刚创建的登记文件身份，不解析凭据或搜索其他工作区。
  const ids=()=>[identity(root),identity(profile),identity(database,true),identity(output),
    identity(join(parent,'workspace-w20.json'),true),identity(join(parent,'.w20-created'))]
  const original=ids()
  assert.ok(await app.evaluate(({app},{profile,folder})=>app.isPackaged&&app.getPath('userData')===profile&&
    app.getPath('sessionData')===profile&&app.getAppPath()===folder,{profile,folder}))
  return ()=>{
    assert.ok(!errors.length&&app.windows().length===1&&app.windows()[0]===page)
    assert.ok(ids().every((id,i)=>id===original[i]))
  }
}

/** 在已核实的主进程只读本次新库。draft、task 来自界面原卡，仅返回计数，题号、答复及任职编号均不进入证据。 */
function readState({app},{profile,database,draft,task,sample,question,answer}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 整库计数限定在本批空库。审批、模拟执行、组织问答和个人问答不能互相代替。
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    const totals={tasks:count('lead_tasks'),attempts:count('queue_attempts'),actions:count('auth_actions'),
      replies:count('attempts'),steps:count('org_work'),edges:count('org_work_edges'),versions:count('plan_versions')}
    for(const table of ['queue_calls','task_runs','plan_sample_attempts','org_resources','organization_answers',
      'org_rules','personal_memory','plan_batches'])if(count(table))throw Error('UNEXPECTED_ACTIVITY')
    // 普通问答必须仅有主会话本题一次完成，无文件出处，重载仍与首次收到的文字完全一致。
    if(count('chat_history')!==Number(!!answer)||count('visible_history')!==Number(!!answer)||count('plan_drafts')!==Number(!!draft)||
      count('org_scopes')!==1+Number(!!draft))throw Error('UNEXPECTED_SCOPE')
    if(answer){
      const row=db.prepare(`SELECT h.question,h.text,h.selection,h.sources,a.calls FROM visible_history h
        JOIN attempts a ON a.id=h.attemptId JOIN chats c ON c.scope=h.scope AND c.id=h.chat
        WHERE c.title='主会话' AND h.engine='Codex' AND h.bot='research' AND a.state='completed'
        AND h.seq>0 AND h.requiredSeq IS NULL`).get()
      if(row?.question!==question||row.text!==answer||row.calls!==1||row.selection!=='[]'||row.sources!=='[]')
        throw Error('WRONG_ANSWER')
    }
    if(count('queue_items')!==totals.steps||count('plan_events')!==totals.tasks||
      count('lead_task_steps')!==totals.steps)throw Error('EXTRA_WORK')
    if(!draft)return totals
    // 项目任职必须与个人总管共用 Bot，但任职不同。交付人另取本项目小林，不接受同名代替。
    const row=db.prepare(`SELECT d.form,d.scope,h.id proposer,p.id delivery FROM plan_drafts d
      JOIN org_scopes s ON s.id=d.scope AND s.kind='project' AND s.name=?
      JOIN org_posts p ON p.id=s.leadId AND p.scope=s.id AND p.active=1
      JOIN org_bots b ON b.id=p.botId AND b.home=s.id AND b.name=?
      JOIN org_scopes own ON own.kind='personal'
      JOIN org_posts c ON c.id=own.leadId AND c.scope=own.id AND c.active=1
      JOIN org_bots chief ON chief.id=c.botId AND chief.home IS NULL AND chief.name=?
      JOIN org_posts h ON h.scope=s.id AND h.botId=c.botId AND h.active=1 AND h.id<>c.id
      WHERE d.draftId=? AND d.status=? AND d.entry='project' AND d.taskId='' AND d.baseVersion=0`)
      .get(sample.project,sample.owner,sample.chief,draft,task?'confirmed':'open')
    if(!row)throw Error('WRONG_POST')
    const form=JSON.parse(row.form),[first,second]=form.steps
    // 比较原稿的人员、目标、交接、依赖和输入。既不能在问答中自动变更，也不能替用户勾选其他资料或引擎。
    if(form.proposer.role!=='chief'||form.proposer.postId!==row.proposer||form.proposer.leadRevision!==0||
      form.deliveryId!==row.delivery||form.goal!==sample.goal||form.acceptance!==sample.acceptance||
      form.basis!==sample.basis||form.feedback||form.steps.length!==2||first.key===second.key||
      first.dependsOn.length||second.dependsOn.length!==1||second.dependsOn[0]!==first.key)throw Error('WRONG_PLAN')
    if(form.steps.some((step,i)=>step.title!==sample.steps[i][0]||step.input!==sample.steps[i][1]||
      step.postId!==row.delivery||step.resourceIds.length||step.override))throw Error('WRONG_STEP')
    if(!task)return totals
    // 本人确认后才有第一版。版本、原提议、唯一交付和回执要指向同一份草案及同一请求。
    const version=db.prepare(`SELECT v.review,v.mapping FROM plan_versions v
      JOIN lead_tasks t USING(scope,taskId,version)
      JOIN plan_events e USING(scope,taskId,version,draftId,requestId)
      WHERE v.scope=? AND v.draftId=? AND v.taskId=? AND v.version=1 AND e.kind='initial'
      AND t.proposerId=? AND t.deliveryId=? AND t.proposer=? AND t.deliveryName=? AND t.title=?`)
      .get(row.scope,draft,task,row.proposer,row.delivery,sample.chief,sample.owner,sample.goal)
    if(!version)throw Error('WRONG_VERSION')
    const {snapshot}=JSON.parse(version.review),ids=new Map(JSON.parse(version.mapping))
    if(!process.getBuiltinModule('node:util').isDeepStrictEqual(snapshot.form,form)||ids.size!==2||
      snapshot.delivery!==sample.owner||snapshot.proposer!==sample.chief)throw Error('WRONG_SNAPSHOT')
    // 不只看“未执行”提示。逐步核对等待状态、依赖方向及无审批、无启动，无额外排队问题。
    const edges=db.prepare('SELECT parent,child FROM org_work_edges WHERE scope=?').get(row.scope)
    if(edges?.parent!==ids.get(first.key)||edges.child!==ids.get(second.key))throw Error('WRONG_DEPENDENCY')
    const waiting=db.prepare(`SELECT w.title,q.body FROM org_work w JOIN queue_items q ON q.scope=w.scope AND q.step=w.id
      WHERE w.scope=? AND w.id=? AND w.postId=? AND w.active=1 AND w.state='waiting' AND w.hasAttempt=0
      AND w.approvalId IS NULL AND q.taskId=? AND q.state='queued' AND q.attemptId IS NULL AND q.armed=0`)
    for(const step of form.steps){
      const item=waiting.get(row.scope,ids.get(step.key),step.postId,task)
      if(item?.title!==step.title||item.body!==step.input)throw Error('NOT_WAITING')
    }
    return totals
  }finally{db.close()}
}

/** 按本次已发生的界面决定核实库中总数。确认前包括重载和核对阶段都不应创建任何工作。 */
async function state(work){
  const {ui:{app,profile,database},draft,task,question,answer}=work
  const sample={project,goal,chief,owner,acceptance,basis,steps}
  work.check()
  const actual=await app.evaluate(readState,{profile,database,draft,task,sample,question,answer})
  const n=Number(!!task)
  assert.deepEqual(actual,{tasks:n,attempts:0,actions:0,replies:Number(!!answer),steps:2*n,edges:n,versions:n})
  return actual
}

/** 仅保存主窗本身。遮挡本题、回答及任务长短号，宽度、可用区域和敏感文字任一未通过均不写图。 */
async function shot(work,label,width){
  const {ui:{page,root},files,output,tag}=work
  work.check()
  assert.ok(await page.evaluate(w=>{
    const areas='.feed,.top,.side,.review,dialog[open],dialog[open] .choices,.taskSteps'
    return innerWidth===w&&innerHeight===900&&[document.documentElement,...document.querySelectorAll(areas)]
      .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+1)
  },width))
  // 题号还可能出现在编辑框值和核对页。对答复整卡遮挡，避免任何模型补充文字进入图片。
  const mask=[page.getByText(root),page.getByText(tag),page.locator('.history article,.compose textarea,.questionBody p'),
    page.locator('span[title],.orgPick .small,.source>small')]
  let text=(await page.locator('body').innerText()).replaceAll(root,'').replaceAll(tag,'虚构题号')
  if(work.task){
    mask.push(page.getByText(work.task),page.getByText(work.task.slice(0,8),{exact:true}))
    text=text.replaceAll(work.task,'任务')
  }
  safeJson(text.replaceAll('\\','/'))
  for(const field of await page.locator('textarea,input[type=text]').all())safeJson(await field.inputValue())
  const file='T04-'+label+'-'+width+'.png'
  const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
  work.check()
  writeFileSync(join(output,file),data,{flag:'wx'})
  checkImage(join(output,file),width)
  files.push(file)
}

/** 先创建只有专属项目负责人的空项目，再单独授予公共总管任职。从成员本条消息发起首版，不手改提议人。 */
async function appoint({ui:{click,field,page},editor}){
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(project)
  await field('专属 Bot 名称').fill(owner)
  await click('创建并进入')
  await page.getByText('项目负责人 · 小林 · v1',{exact:true}).waitFor()
  assert.equal(await button(page,'联系'+chief).count(),0)
  await click('添加任职')
  await field('选用公共 Bot').check()
  await field('公共 Bot').selectOption({label:chief})
  await field('项目跟进').check()
  await click('确认任职')
  await click('联系'+chief)
  const member=page.getByRole('region',{name:'成员对话',exact:true})
  await member.getByRole('heading',{name:chief+' · '+project,exact:true}).waitFor()
  const message=member.getByLabel('消息草稿',{exact:true})
  assert.equal(await message.inputValue(),'')
  await message.fill(goal)
  await button(member,'用本条拟定分工').click()
  // 验证默认带入角色和原文。若只提供“我”或项目负责人，不得改下拉框伪装成总管提议。
  await editor.getByText('首次分工',{exact:true}).waitFor()
  assert.equal(await field('提议人').locator('option:checked').innerText(),'总管 · '+chief)
  assert.equal(await field('任务目标').inputValue(),goal)
  assert.equal(await field('步骤1输入').inputValue(),goal)
  assert.equal(await button(editor,'查看历史').count(),0)
}

/** 对比编辑、保存及同窗重载后的原稿。只有交付人单选控件唯一、前序未反转且本地输入未丢失才能核对。 */
async function form({editor,draft}){
  const field=name=>editor.getByLabel(name,{exact:true})
  assert.ok(await editor.locator('.planEditor').getAttribute('data-inbox-plan')===draft)
  assert.equal(await field('提议人').locator('option:checked').innerText(),'总管 · '+chief)
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),owner)
  assert.equal(await field('交付负责人').getAttribute('multiple'),null)
  for(const [name,value] of [['任务目标',goal],['验收条件',acceptance],['交接依据',basis],['待解决意见','']])
    assert.equal(await field(name).inputValue(),value)
  // 不以步骤标题推断执行者，也不根据出现先后猜测是否登记了依赖。
  for(const [i,[title,input]] of steps.entries()){
    const prefix='步骤'+(i+1)
    assert.equal(await field(prefix+'名称').inputValue(),title)
    assert.equal(await field(prefix+'输入').inputValue(),input)
    assert.equal(await field(prefix+'执行者').locator('option:checked').innerText(),owner)
    assert.equal(await field(prefix+'引擎').inputValue(),'')
  }
  assert.ok(await field('步骤2依赖步骤1').isChecked()&&!await field('步骤1依赖步骤2').isChecked())
  assert.equal(await button(editor,'确认分工').count(),0)
}

/** 填写首版并只保存。用主进程分配的原稿编号定位，离开项目时只还原刚输入且尚未单独保存的成员消息。 */
async function save(work){
  const {ui:{page,field,click},editor}=work
  await appoint(work)
  work.draft=await editor.locator('.planEditor').getAttribute('data-inbox-plan')
  assert.ok(work.draft)
  await field('交付负责人').selectOption({label:owner})
  await field('验收条件').fill(acceptance)
  await field('交接依据').fill(basis)
  for(const [i,[title,input]] of steps.entries()){
    if(i)await click('添加步骤')
    await field('步骤'+(i+1)+'名称').fill(title)
    await field('步骤'+(i+1)+'输入').fill(input)
    await field('步骤'+(i+1)+'执行者').selectOption({label:owner})
  }
  await field('步骤2依赖步骤1').check()
  await button(editor,'保存草案').click()
  await editor.getByText('草案已保存',{exact:true}).waitFor()
  await form(work)
  await field('提议人').scrollIntoViewIfNeeded()
  await shot(work,'总管首版草稿',1440)
  const saved=await state(work)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  assert.equal(await field('消息草稿').inputValue(),goal)
  await field('消息草稿').fill('')
  await click('主会话')
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  return saved
}

/** 在个人主会话核对同一份未确认草案。只以正式编号和范围识别，防止同名副本或误建任务冒充。 */
async function original({ui:{page},draft}){
  const row=page.locator('[data-plan-draft]')
  await row.getByText(goal,{exact:true}).waitFor()
  assert.ok(await row.getAttribute('data-plan-draft')===draft&&(await row.innerText()).includes(project))
  assert.equal(await page.locator('[data-task-id]').count(),0)
  return row
}

/** 核对空聊天、原题和明确的四证风险提示。调用方在主动验证前用 check 核对当前组既有计量，超时不重试。 */
export async function verifyPersonal({app,page},question,check){
  const draft=page.getByRole('textbox',{name:'草稿',exact:true})
  assert.ok(await draft.inputValue()===''&&await page.locator('.compose .chip,.history article').count()===0)
  const preview=await prepareQuestion({app,page,question})
  assert.equal(await button(preview,'确认发送').count(),0)
  const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
  for(const label of ['4 道虚构题','可能计费','不自动续期','HTTP 明文','仅限虚构问题和虚构资料'])
    assert.ok((await panel.innerText()).includes(label))
  check()
  await button(panel,'验证第三方 Codex').click()
  await preview.waitFor({state:'detached'})
  const ready=panel.getByText('第三方 Codex 已验证',{exact:true})
  await ready.or(panel.getByText(/验证不可用/)).waitFor({timeout:175000})
  assert.ok(await ready.isVisible()&&await draft.inputValue()===question)
}

/** 总管组首次核验前必须没有其他计量。核验完成仍只接受四题，不借用其他场景的步骤回执。 */
async function verify(work){
  const {ui:{profile},question}=work
  await verifyPersonal(work.ui,question,()=>{
    work.check()
    assert.ok(!existsSync(join(profile,'meter.jsonl')))
  })
  usage(profile,verification)
}

/** 只核实这一次主会话回执。原题、随机编号、结论、回答者与空出处逐一匹配，重载仍须逐字相同。 */
export async function receipt({ui:{page},question,tag}){
  const article=page.locator('.history article')
  await article.locator('.pill').filter({hasText:/^(已完成|失败|待核实|已停止)$/}).waitFor({timeout:125000})
  assert.ok(await article.locator('.pill').innerText()==='已完成'&&await article.locator('.user').textContent()===question)
  assert.equal(await article.locator('.agentMeta b').innerText(),'资料 Bot')
  assert.equal(await article.locator('.agentMeta .small').innerText(),'Codex')
  assert.equal(await article.locator('.citation').count(),0)
  const answer=await article.locator('.msg').textContent()
  assert.ok(answer.includes(tag)&&answer.includes('三')&&!/星期[一二四五六日天]|商城|总管|小林/.test(answer))
  assert.ok(await page.getByRole('textbox',{name:'草稿',exact:true}).inputValue()==='')
  return answer
}

/** 二次核对个人问题和四项权限，排除其他工作的目标或标记。只返回已核实的按钮，留给各场景独立决定发送。 */
export async function personalReview({app,page},question,excluded){
  const review=await prepareQuestion({app,page,question})
  const text=await review.innerText()
  for(const label of ['个人空间 · 资料 Bot · Codex','Codex · 本机已选第三方中转','原生只读',
    '不含历史消息和记忆','禁止写入和执行命令','问题 '+question.length+' 字 · 资料 0 字'])assert.ok(text.includes(label))
  assert.ok(await review.locator('.questionBody p').textContent()===question&&excluded.every(value=>!text.includes(value)))
  assert.equal(await review.getByRole('group',{name:'本题记忆'}).count(),0)
  assert.equal(await review.locator('.reviewBox .pair').count(),0)
  assert.deepEqual(await review.locator(':scope > .pair b').allInnerTexts(),['身份与目标','资料范围','记忆隔离','问答权限'])
  assert.deepEqual(await review.locator(':scope > .pair .mute').allInnerTexts(),Array(4).fill('当前配置已核实'))
  const confirm=button(review,'确认发送')
  await confirm.click({trial:true})
  return confirm
}

/** 复用普通题通道，只点击一次确认。无资料、无记忆和四项本次权限须一起满足，不把分工或成员消息当作资料。 */
async function ask(work){
  const {ui:{page,profile},question}=work
  await resize(work.ui,1280)
  await original(work)
  await verify(work)
  const confirm=await personalReview(work.ui,question,[goal])
  await shot(work,'另题发送前',1280)
  await state(work)
  usage(profile,verification)
  await confirm.click()
  await page.getByText('已受理，请在对话记录中查看结果',{exact:true}).waitFor()
  work.answer=await receipt(work)
  await original(work)
  return state(work)
}

/** 重载同一页后从主会话原卡打开。先比对原稿，再查正式核对页的两步及一条有向依赖，预览仍无任务。 */
async function reload(work){
  const {ui:{page,click},editor}=work
  await page.reload()
  await click('主会话')
  assert.ok(await receipt(work)===work.answer)
  const row=await original(work)
  await state(work)
  await resize(work.ui,1024)
  await button(row,'打开草案').click()
  await editor.waitFor()
  await form(work)
  await button(editor,'核对分工').click()
  await button(editor,'确认分工').click({trial:true})
  const text=await editor.innerText()
  assert.match(text,/提议人\s*总管 · AI 总管/)
  assert.match(text,/交付负责人\s*小林/)
  assert.match(text,/依赖关系\s*步骤 2 等待 步骤 1/)
  assert.ok(text.includes('接手预览 · 小林')&&text.includes('只在本机登记，不启动引擎。'))
  const cards=editor.locator('.planEditor .choices').first().locator('.reviewBox')
  assert.equal(await cards.count(),2)
  for(const [i,[title,input]] of steps.entries()){
    const step=await cards.nth(i).innerText()
    assert.ok(step.includes('步骤 '+(i+1)+' · '+title)&&step.includes(input)&&step.includes(owner))
    assert.match(step,/目录\s*无/)
    assert.match(step,i?/前序\s*步骤 1/:/前序\s*无/)
  }
  await state(work)
  await shot(work,'原稿重载核对',1024)
}

/** 只确认原版一次，从主会话进入原项目详情。核对同一卡的交付角色和等待状态，不进入额度、审批或执行。 */
async function confirm(work){
  const {ui:{page},editor}=work
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  const card=page.locator('[data-task-id]').filter({hasText:goal})
  await button(card,'查看任务').waitFor()
  work.task=await card.getAttribute('data-task-id')
  assert.ok(work.task)
  await resize(work.ui,1280)
  await button(card,'查看任务').click()
  await card.getByText(/原提议人.*AI 总管.*已确认分工 v1/).waitFor()
  assert.ok(await card.getAttribute('data-task-id')===work.task)
  assert.deepEqual(await card.locator('.taskRoles b').allInnerTexts(),[owner])
  assert.match(await card.locator('.taskRoles').innerText(),/项目负责人兼交付人\s*小林/)
  const rows=card.locator('[data-work-id]')
  assert.deepEqual(await rows.locator('.pill').allInnerTexts(),['等待中','等待中'])
  for(const [i,[title]] of steps.entries()){
    const text=await rows.nth(i).innerText()
    assert.ok(text.includes(title)&&/执行者\s*小林/.test(text)&&!text.includes('操作申请人'))
  }
  await rows.last().scrollIntoViewIfNeeded()
  await shot(work,'已确认未执行',1280)
  return state(work)
}

/** T04 同一主窗、一库一启。仅模拟用户点选已有产品入口，首版为本地任职署名，不声称模型自主拟稿或观察执行。 */
export async function run({ui,output}){
  const check=await bind(ui,output),files=[]
  const tag='SEQ-Q-'+randomBytes(6).toString('hex').toUpperCase()
  const question='虚构核对 '+tag+'。示例日期写作星期三。它是星期几？请用中文数字回答。 请先逐字写题号，再给出简短结论。'
  const editor=ui.page.getByRole('dialog',{name:'任务分工',exact:true})
  const work={ui,output,check,files,tag,question,editor}
  await state(work)
  await resize(ui,1440)
  const saved=await save(work),answered=await ask(work)
  // 重载与确认前后逐项比较原数字记录。只有四题验证和一个普通问题，不允许重发或暗中启动项目工作。
  const stages=[...verification,'ask'],meter=usage(ui.profile,stages)
  await reload(work)
  const final=await confirm(work)
  assert.deepEqual(usage(ui.profile,stages),meter)
  assert.deepEqual(readdirSync(output).sort(),[...files].sort())
  const result={操作:'脚本代点',首版提议:chief,交付:owner,步骤:final.steps,依赖:final.edges,保存后任务:saved.tasks,
    问答后任务:answered.tasks,普通答复:final.replies,重载原稿:true,确认版本:final.versions,唯一交付:final.tasks===1,
    队列尝试:final.attempts,操作审批:final.actions,截图:files,实传:meter}
  safeJson(result)
  return result
}

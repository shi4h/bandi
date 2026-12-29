import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {resize} from './win-window.mjs'

const project='虚构展台',owner='资料 Bot',reviewer='小舟'
const goal='核对虚构导出列顺序',second='仅检查第一步的列序说明'
const transfer='用这条答复拟定分工'

/** 每批分别生成两个明显不同的任务短句。只选较早一条，第二条保留在原问答，题号仅在内存比对。 */
function sample(content){
  const tag='TXT-'+randomBytes(6).toString('hex').toUpperCase()
  const question='虚构文字核对。请只逐字抄写下面一行，保留代号，不要添加解释。\n'+tag+' '+content
  return {question,content,tag}
}

/** 仅接受本轮独占原件。输出目录和数据库使用相同判据，拒绝换件、链接或旧库借用。 */
function identity(path,file=false){
  const data=lstatSync(path,{bigint:true})
  assert.ok(data.ino>0n&&realpathSync.native(path)===path&&(file?data.isFile()&&data.nlink===1n:data.isDirectory()))
  return [data.dev,data.ino,data.birthtimeNs].join('/')
}

/** 外层已拒绝任何既有 desk 登记。验证本窗、独占路径与空计量，返回每次重要决定前复查的函数。 */
export async function bind({app,page,folder,root,profile,database,errors},output){
  const parent=realpathSync.native(tmpdir())
  assert.ok(dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&profile===join(root,'profile'))
  assert.ok(database===join(profile,'bandi-p3-review.sqlite')&&!existsSync(join(profile,'meter.jsonl')))
  assert.ok(output===join(parent,'shots')&&!readdirSync(output).length)
  const ids=()=>[identity(root),identity(profile),identity(database,true),identity(output),
    identity(join(parent,'workspace-w20.json'),true),identity(join(parent,'.w20-created'))]
  const initial=ids()
  assert.ok(await app.evaluate(({app},{profile,folder})=>app.isPackaged&&app.getPath('userData')===profile&&
    app.getPath('sessionData')===profile&&app.getAppPath()===folder,{profile,folder}))
  return ()=>{
    assert.ok(!errors.length&&app.windows().length===1&&app.windows()[0]===page)
    assert.ok(ids().every((value,i)=>value===initial[i]))
  }
}

/** 只在本窗主进程按本次归属读账。核实原答复、任务和队列输入的真实关系，回传固定数字和实际引擎名。 */
function observe({app},{database,profile,items,draft,task,project,second}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    const n=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    const tasks=n('lead_tasks'),steps=n('org_work'),links=n('organization_plan_sources'),attempts=n('queue_attempts')
    for(const table of ['auth_actions','queue_calls','attempts','task_runs','org_grants','org_resources',
      'org_rules','personal_memory','plan_sample_attempts'])if(n(table))throw Error('EXTRA_ACTIVITY')
    // 所有投递恰为当前项目第一任的两次主动提问。普通成员、其他项目或不明回执均不能替代。
    const answers=db.prepare(`SELECT a.cursor,a.question,a.answer,p.id actor,s.id scope FROM organization_answers a
      JOIN org_scopes s ON s.id=a.scope AND s.kind='project' AND s.name=? AND s.leadId=a.postId
      JOIN org_posts p ON p.scope=s.id AND p.id=a.postId AND p.permission=a.permission AND p.botId=a.botId AND p.active=1
      JOIN org_lead_terms t ON t.scope=s.id AND t.termId=a.termId AND t.postId=p.id AND t.endedAt IS NULL
      WHERE p.botId='research' AND t.leadRevision=s.leadRevision AND s.leadRevision=1 ORDER BY a.cursor`).all(project)
    if(n('organization_answers')!==items.length||answers.length!==items.length||n('org_scopes')!==1+Number(!!items.length))
      throw Error('EXTRA_RECEIPT')
    answers.forEach(({question,answer},i)=>{
      const reply=JSON.parse(answer)
      if(question!==items[i].question||reply.state!=='completed'||reply.text!==items[i].answer||
        reply.excerpts.length||reply.citations.length)throw Error('WRONG_ANSWER')
    })
    // 未正式确认时不能注册执行工作；确认后仍须本人另行选择真实投递。
    if(n('plan_drafts')!==Number(!!draft)||links!==Number(!!draft)||tasks!==Number(!!task)||steps!==tasks*2||
      n('plan_versions')!==tasks||n('plan_events')!==tasks||n('queue_items')!==steps||n('org_work_edges')!==tasks||attempts)
      throw Error('WRONG_COUNT')
    if(!draft)return {tasks,answers:answers.length}
    const [first]=answers
    const row=db.prepare(`SELECT d.form FROM plan_drafts d JOIN organization_plan_sources o USING(draftId)
      WHERE d.scope=? AND d.draftId=? AND d.status=? AND o.cursor=?`)
      .get(first.scope,draft,task?'confirmed':'open',first.cursor)
    if(!row||row.form.includes(items[1].tag)||row.form.includes('虚构文字核对'))throw Error('WRONG_SOURCE')
    const form=JSON.parse(row.form),[a,b]=form.steps
    if(form.steps.length!==2||form.proposer.role!=='lead'||form.proposer.leadRevision!==1||form.proposer.postId!==first.actor||
      form.deliveryId!==first.actor||a.postId!==first.actor||a.input!==items[0].answer.trim()||a.override||a.dependsOn.length||
      b.input!==second||b.postId===first.actor||b.override!=='Antigravity'||!b.independent||b.dependsOn.length!==1||
      b.dependsOn[0]!==a.key||a.resourceIds.length||b.resourceIds.length)throw Error('WRONG_PLAN')
    if(!task)return {tasks,links}
    // 对照最终确认版、在任默认引擎与两项已排队投影，不以页面文字代替真正落库的优先级。
    const found=db.prepare('SELECT review FROM plan_versions WHERE scope=? AND draftId=? AND taskId=? AND version=1')
      .get(first.scope,draft,task)
    const {snapshot}=JSON.parse(found.review)
    if(!process.getBuiltinModule('node:util').isDeepStrictEqual(snapshot.form,form)||snapshot.resources.length||
      snapshot.posts.length!==2||snapshot.posts.some(post=>post.engine!=='Codex'))throw Error('WRONG_VERSION')
    const sources=db.prepare(`SELECT q.source,q.body,p.engine FROM queue_items q JOIN org_work w ON w.id=q.step AND w.scope=q.scope
      JOIN org_posts p ON p.scope=w.scope AND p.id=w.postId AND p.active=1 WHERE q.scope=? AND q.taskId=?
      AND w.active=1 AND w.state='waiting' AND w.approvalId IS NULL AND w.hasAttempt=0 AND q.state='queued'
      AND q.armed=0 AND q.attemptId IS NULL ORDER BY q.ordinal`).all(first.scope,task)
    if(sources.length!==2)throw Error('WRONG_QUEUE')
    const engines=sources.map(({source,body,engine},i)=>{
      const step=form.steps[i],input=JSON.parse(source)
      if(input.postId!==step.postId||body!==step.input||input.input!==body||input.paths.length||engine!=='Codex')
        throw Error('WRONG_INPUT')
      return input.engine
    })
    return {tasks,steps,links,attempts,engines,answers:answers.length}
  }finally{db.close()}
}

/** 使用已在页面核实的原草案号和原任务号。入参 items 只含本次已完成的题，不猜测尚未送达的下一题。 */
async function ledger(work){
  const {ui:{app,database,profile},items,draft,task}=work
  work.check()
  return app.evaluate(observe,{database,profile,items,draft,task,project,second})
}

/** 只保留应用内本地操作、身份与引擎。原题、整段答复、编辑框、任务编号和详情全部按当前节点遮挡。 */
async function capture(work,label,width){
  const {ui:{page,root},task,items,output,files}=work
  work.check()
  assert.ok(await page.evaluate(w=>innerWidth===w&&innerHeight===900&&document.documentElement.scrollWidth<=w&&
    [...document.querySelectorAll('dialog[open],dialog[open] .choices,.planEditor')]
      .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+1),width))
  const mask=[page.getByText(root),page.locator('textarea,.msg,span[title],.source>small,[aria-label="选中的原答复"]')]
  let text=(await page.locator('body').innerText()).replaceAll(root,'')
  // 只有当批已核实过的原件编号和虚构代号可以单独替换；未知路径或认证标识仍应拒绝归档。
  for(const {tag} of items){
    mask.push(page.getByText(tag))
    text=text.replaceAll(tag,'虚构代号')
  }
  if(task){
    mask.push(page.getByText(task),page.getByText(task.slice(0,8),{exact:true}))
    text=text.replaceAll(task,'任务')
  }
  safeJson(text.replaceAll('\\','/'))
  for(const input of await page.locator('input[type=text],textarea').all())safeJson(await input.inputValue())
  const name='T03-'+label+'-'+width+'.png'
  const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
  work.check()
  writeFileSync(join(output,name),data,{flag:'wx'})
  checkImage(join(output,name),width)
  files.push(name)
}

/** 只建一项无目录的虚构项目，另一任职专门负责独立复核。首任与复核均保持默认 Codex。 */
async function enter({page,click,field}){
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(project)
  await field('选用公共 Bot').check()
  await field('公共 Bot').selectOption({label:owner})
  assert.equal(await field('默认引擎').inputValue(),'Codex')
  await click('创建并进入')
  await page.getByText('项目负责人 · '+owner+' · v1',{exact:true}).waitFor()
  await click('添加任职')
  await field('创建专属 Bot').check()
  await field('专属 Bot 名称').fill(reviewer)
  await field('代码复核').check()
  await field('资料整理').uncheck()
  assert.equal(await field('默认引擎').inputValue(),'Codex')
  await click('确认任职')
  await button(page,'联系'+reviewer).waitFor()
  const panel=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await panel.getByRole('heading',{name:owner+' · '+project,exact:true}).waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
  return panel
}

/** 每一题都由人可见的四证开始。只给本题一次勾选与发送机会，超时、失联或缺证停止，不能重发。 */
async function ask(work,panel,item){
  const {ui:{page,field,profile},stages,items}=work
  await field('消息草稿').fill(item.question)
  await button(panel,'保存草稿').click()
  await panel.getByText('已同步',{exact:true}).waitFor()
  await button(panel,'核对任职问答').click()
  const modal=page.getByRole('dialog',{name:'任职问答',exact:true})
  const content=await modal.innerText()
  for(const label of [project+' · '+owner+' · Codex','负责人任期 v1','仅限虚构文字','不含历史','4 道虚构题',
    '可能计费','HTTP 明文','未验证系统级'])assert.ok(content.includes(label))
  assert.ok(await modal.locator('.msg').textContent()===item.question)
  assert.equal(await modal.getByRole('checkbox').count(),0)
  assert.equal(await button(modal,'确认发送本题').count(),0)
  work.check()
  if(stages.length)usage(profile,stages)
  else assert.ok(!existsSync(join(profile,'meter.jsonl')))
  await button(modal,'验证本次任职').click()
  const confirm=button(modal,'确认发送本题')
  const fail=modal.getByText(/未通过验证|原请求待核实|当前入口不可用/).first()
  await confirm.or(fail).waitFor({timeout:175000})
  assert.ok(await confirm.isVisible()&&await confirm.isDisabled())
  assert.ok(await modal.locator('.msg').textContent()===item.question&&(await modal.innerText()).includes('本次资料 · 0'))
  for(const other of items)assert.ok(!(await modal.innerText()).includes(other.tag))
  stages.push(...Array(4).fill('verify'))
  usage(profile,stages)
  await modal.getByRole('checkbox',{name:'我已核对接收方、问题和资料，内容均为虚构',exact:true}).check()
  work.check()
  await confirm.click()
  const answer=modal.locator('[aria-label="本次答复"]')
  await answer.or(fail).waitFor({timeout:125000})
  assert.ok(await answer.isVisible()&&(await modal.innerText()).includes('答复引用 · 0'))
  item.answer=await answer.textContent()
  assert.ok(item.answer.includes(item.tag)&&item.answer.includes(item.content)&&item.answer.length<=8000)
  for(const other of items)assert.ok(!item.answer.includes(other.tag))
  items.push(item)
  stages.push('ask')
  usage(profile,stages)
  await button(modal,'返回对话').click()
  await modal.waitFor({state:'hidden'})
  return ledger(work)
}

/** 从同一任期的两条记录中按原文定位较早答复。选中一条后核对原文、空验收条件及唯一首步，不把末题当作来源。 */
async function select(work,panel){
  const {ui:{page},editor,items:[first,last]}=work
  await button(panel,'任职问答记录').click()
  const history=page.getByRole('dialog',{name:'任职问答',exact:true})
  const cards=history.locator('.reviewBox')
  await button(cards.nth(1),transfer).waitFor()
  assert.equal(await cards.count(),2)
  for(const [i,item] of [last,first].entries()){
    assert.ok(await cards.nth(i).locator('.msg').first().textContent()===item.question)
    assert.ok(await cards.nth(i).locator('[aria-label="原答复"]').textContent()===item.answer)
  }
  await capture(work,'任职记录单选',1440)
  await button(cards.nth(1),transfer).click()
  await editor.waitFor()
  await history.waitFor({state:'hidden'})
  const field=name=>editor.getByLabel(name,{exact:true})
  assert.equal(await field('提议人').locator('option:checked').innerText(),'项目负责人 · '+owner)
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),owner)
  for(const name of ['任务目标','验收条件','交接依据','待解决意见'])assert.equal(await field(name).inputValue(),'')
  assert.ok(await field('步骤1输入').inputValue()===first.answer.trim())
  assert.equal(await field('步骤2名称').count(),0)
  assert.ok(!(await editor.innerText()).includes(last.tag))
  return ledger(work)
}

/** 两份分工都显式增加同名复核人，先观察默认值再决定是否只覆盖这一次。待办与执行必须使用不同身份。 */
async function defaults(editor){
  const field=name=>editor.getByLabel(name,{exact:true})
  await button(editor,'添加步骤').click()
  await field('步骤2执行者').selectOption({label:reviewer})
  const defaults=[]
  for(const prefix of ['步骤1','步骤2']){
    const engine=field(prefix+'引擎')
    assert.equal(await engine.inputValue(),'')
    const label=await engine.locator('option:checked').innerText()
    assert.equal(label,'默认 · Codex')
    defaults.push(label.split(' · ')[1])
  }
  return defaults
}

/** 核对两步、一条依赖及独立复核。确认前只生成可取消的原稿与出处关联，确认后查同一张正式任务卡。 */
async function commit(work){
  const {ui:{page},editor}=work
  await resize(work.ui,1280)
  const field=name=>editor.getByLabel(name,{exact:true})
  await field('任务目标').fill(goal)
  await field('验收条件').fill('列出顺序和未核实项')
  await field('步骤1名称').fill('整理列序')
  await defaults(editor)
  await field('步骤2名称').fill('独立复核')
  await field('步骤2输入').fill(second)
  await field('步骤2依赖步骤1').check()
  await field('步骤2独立复核').check()
  await field('步骤2引擎').selectOption('Antigravity')
  assert.equal(await field('步骤1引擎').inputValue(),'')
  await editor.getByText('只覆盖本步骤',{exact:true}).waitFor()
  await button(editor,'核对分工').click()
  await button(editor,'确认分工').click({trial:true})
  work.draft=await editor.locator('.planEditor').getAttribute('data-inbox-plan')
  assert.ok(work.draft)
  const cards=editor.locator('.planEditor>.choices').first().locator('.reviewBox')
  assert.equal(await cards.count(),2)
  assert.match(await cards.first().innerText(),/资料 Bot · 项目跟进 · 默认 Codex/)
  assert.match(await cards.last().innerText(),/小舟 · 代码复核 · 本次 Antigravity/)
  assert.match(await cards.last().innerText(),/前序\s*步骤 1 · 独立复核/)
  assert.deepEqual(await ledger(work),{tasks:0,links:1})
  await cards.last().scrollIntoViewIfNeeded()
  await capture(work,'仅复核步骤覆盖',1280)
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  const task=page.locator('[data-task-id]').filter({hasText:goal})
  await task.getByText(/原提议人.*资料 Bot.*已确认分工 v1/).waitFor()
  work.task=await task.getAttribute('data-task-id')
  assert.ok(work.task)
  return ledger(work)
}

/** 同窗页面重载，不重新验证或投递。只从原项目任务打开首版出处，然后新拟另一份未保存方案核实默认值。 */
async function reopen(work){
  const {ui:{page,click},editor,items:[first,last]}=work
  await page.reload()
  await resize(work.ui,1024)
  await button(page.locator('nav.side'),project).click()
  const task=page.locator('[data-task-id]').filter({hasText:goal})
  await button(task,'查看分工').click()
  assert.ok(await task.getAttribute('data-task-id')===work.task)
  // 首次确认后，时间线和当前版标签会同时写出同一版号。只在标题栏读取当前版，另核时间线和原答复，避免歧义匹配。
  const phase=editor.locator('.spread .pill').first()
  await phase.waitFor()
  assert.equal(await phase.innerText(),'已确认 · 第 1 版')
  await editor.locator('.planSummary').getByRole('heading',{name:'操作记录',exact:true}).waitFor()
  await editor.getByText('查看首版原答复',{exact:true}).click()
  const source=editor.locator('[aria-label="首版答复出处"]')
  assert.ok(await source.locator('[aria-label="选中的原答复"]').textContent()===first.answer)
  assert.ok((await source.innerText()).includes('资料 Bot · 负责人任期 v1 · Codex'))
  assert.ok(!(await editor.innerText()).includes(last.tag)&&await button(editor,'确认分工').count()===0)
  await capture(work,'回查首版定稿',1024)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  await resize(work.ui,1280)
  await click('拟定分工')
  await editor.waitFor()
  assert.equal(await source.count(),0)
  const next=await defaults(editor)
  for(const name of ['步骤1输入','步骤2输入'])assert.equal(await editor.getByLabel(name,{exact:true}).inputValue(),'')
  await editor.getByLabel('步骤2引擎',{exact:true}).scrollIntoViewIfNeeded()
  await capture(work,'下份仍用默认',1280)
  await button(editor,'关闭任务分工').click()
  await button(editor,'放弃编辑并关闭').click()
  await editor.waitFor({state:'hidden'})
  return next
}

/** T03 本人桌面工作区，一库一启。只验证两题和一次分工，Antigravity 仅登记为该步引擎，不实际调用。 */
export async function run({ui,output}){
  const check=await bind(ui,output)
  const editor=ui.page.getByRole('dialog',{name:'任务分工',exact:true})
  const work={ui,output,editor,items:[],stages:[],files:[],check}
  assert.deepEqual(await ledger(work),{tasks:0,answers:0})
  await resize(ui,1440)
  const panel=await enter(ui)
  assert.deepEqual(await ask(work,panel,sample('核对导出列顺序')),{tasks:0,answers:1})
  const before=await ask(work,panel,sample('核对站点颜色'))
  assert.deepEqual(before,{tasks:0,answers:2})
  const meters=usage(ui.profile,work.stages)
  assert.deepEqual(await select(work,panel),before)
  const final=await commit(work)
  assert.deepEqual(final.engines,['Codex','Antigravity'])
  const next=await reopen(work)
  assert.deepEqual(await ledger(work),final)
  assert.deepEqual(usage(ui.profile,work.stages),meters)
  assert.deepEqual(readdirSync(output).sort(),[...work.files].sort())
  const result={场景:'T03',普通答复:final.answers,转入前任务:before.tasks,选入定稿:final.links,确认任务:final.tasks,
    步骤:final.steps,独立复核:true,本次引擎:final.engines,下份默认:next,原稿回查:true,执行尝试:final.attempts,
    截图:work.files,实传:meters}
  safeJson(result)
  return result
}

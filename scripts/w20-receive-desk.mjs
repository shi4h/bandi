import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {openTaskDraft,seedEmptyProjects} from './queue-setup.mjs'
import {verify,send} from './w20-delivery-read.mjs'
import {resize} from './win-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'

const timeout=240000
const scopes=['A 商城','B 订单','C 报表']
const titles=['A 商城校对虚构登录规则原文','B 订单核对虚构翻页说明','C 报表核对虚构查询说明']
const body='仅模拟短信，验证码 5 分钟有效'

/** 固定物理原件和创建时间，遇到替换、链接或多重硬链接立即停止，不输出私人路径。 */
function identity(path,file=false){
  const stat=lstatSync(path,{bigint:true})
  assert.ok(stat.ino>0n&&realpathSync.native(path)===path&&(file?stat.isFile()&&stat.nlink===1n:stat.isDirectory()))
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/')
}

/** 只接受启动器创建的本轮空工作区。每次外发、核对与取图前再次判断仍是同一原件、同一产品主窗。 */
async function bind({app,page,root,profile,database,folder,errors},output){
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

/** 仅只读打开刚刚核实的本轮空库。按 A 原卡和两个对照卡核实四阶段事件与调用归属，不向报告返回正文或编号。 */
function readOnly({app},{profile,database,ids,stage,answer}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    for(const table of ['auth_actions','org_resources','task_runs','plan_sample_artifacts',
      'attempts','organization_answers','org_rules','personal_memory'])if(count(table))throw Error('UNEXPECTED_ACTIVITY')
    // 先看初始空库，随后只认由本窗刚建的三份任务。v2 是新增方案行，不应成为独立第四项任务。
    const tasks=ids.length,expected=stage>=3?tasks+1:tasks
    if(count('lead_tasks')!==expected||count('plan_versions')!==expected||count('plan_batches')!==tasks)throw Error('WRONG_TASKS')
    // 共用步骤关联由 queueSchedule 在真实和模拟预留时都写入。旧检查把实传也当模拟拒绝，须严格核对原版号、回合和只读实答。
    const rounds=Number(stage>=4)
    if(count('plan_sample_attempts')!==rounds||db.prepare("SELECT 1 FROM queue_events WHERE label LIKE '模拟%'").get())
      throw Error('UNEXPECTED_ACTIVITY')
    if(!tasks)return true
    const [target,...rest]=ids
    const controls=db.prepare(`SELECT v.taskId FROM plan_versions v JOIN queue_live q ON q.scope=v.scope AND q.taskId=v.taskId
      JOIN plan_events e ON e.scope=v.scope AND e.taskId=v.taskId AND e.draftId=v.draftId AND e.kind='initial'
      WHERE v.version=1 AND q.workState='waiting' AND q.state='queued' AND q.revision=1 AND q.attemptId IS NULL`).all()
    if(!rest.every(id=>controls.some(row=>row.taskId===id)))throw Error('CONTROLS_CHANGED')
    // 新版文字只有一条真实步骤尝试，签收占用独立调用。二者必须在 A 任务、无路径，并分别达到可核实终态。
    const n=Number(stage>=2),m=Number(stage>=4)
    if(count('queue_calls')!==n+m||count('queue_read_receipts')!==n||count('queue_attempts')!==m||
      count('queue_read_answers')!==m||db.prepare(`SELECT 1 FROM queue_calls
       WHERE taskId IS NOT ? OR state<>'ended' OR paths<>'[]'`).get(target))throw Error('WRONG_CALLS')
    const records=db.prepare(`SELECT version,kind,json_extract(proof,'$.origin') origin,
      json_array_length(proof,'$.lines') lines FROM plan_events WHERE taskId=? ORDER BY rowid`).all(target)
    const kinds=['initial','recorded','received','included','verified'].slice(0,1+stage-Number(stage>=4))
    if(records.length!==kinds.length||count('plan_events')!==kinds.length+2||
      records.some((row,index)=>row.kind!==kinds[index]||row.version!==(index<3?1:2)))throw Error('WRONG_ORDER')
    if(n&&records[2].origin!=='readonly'||stage===5&&(records[4].origin!=='readonly'||records[4].lines!==2))
      throw Error('WRONG_ORIGIN')
    // 本次只证明文字的一致性。新版回执必须就是本轮两个随机与指定条目，禁止由另一组模拟样本补证。
    if(m){
      const item=db.prepare(`SELECT r.text FROM plan_sample_attempts p JOIN queue_attempts a
        ON p.attemptId=a.id AND p.threadId=a.threadId AND p.turnId=a.turnId AND a.state='done'
        JOIN queue_live q ON q.id=a.itemId AND q.state='done' AND q.attemptId=a.id AND q.scope=p.scope
          AND q.taskId=p.taskId AND q.step=p.step AND json_extract(q.source,'$.version')=p.version
        JOIN queue_read_answers r ON r.attemptId=a.id WHERE p.taskId=? AND p.version=2`).get(target)
      // 即使只多出一条错误归属、使用旧答复或伪造回合也不能把文字交付判成已核对。
      if(!item||item.text!==answer)throw Error('WRONG_TEXT')
    }
    return true
  }finally{db.close()}
}

/** 在本轮原件上核对登记、签收、纳入、实际文字、本人单独逐行决定，失败即停，不发送后续题目。 */
async function state(work,stage){
  work.check()
  const {ui:{app,profile,database},ids,answer}=work
  assert.ok(await app.evaluate(readOnly,{profile,database,ids,stage,answer}))
}

/** 由主会话分别拆成三个独立草案。只在 A 明确约定按行交付，两个对照均无名额消耗和外发授权。 */
async function prepare(work){
  const {ui:{page,field,click},ids,first,input}=work
  await seedEmptyProjects(page)
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(scopes[2])
  await field('专属 Bot 名称').fill('小徐')
  await click('创建并进入')
  await button(page,'更换负责人').waitFor()
  await click('主会话')
  await button(page,'拆分任务').waitFor()
  for(const [i,title] of titles.entries()){
    await openTaskDraft(page,{scope:scopes[i],title})
    assert.equal(await field('步骤1输入').inputValue(),title)
    if(!i){
      await field('步骤1输入').fill(input)
      await field('步骤1引擎').selectOption('Codex')
    }
    await field('验收条件').fill(i?'标出虚构示例':'逐行原文\n'+first)
    await click('核对分工')
    await click('确认分工')
    const row=page.locator('[data-task-id]').filter({hasText:title})
    await button(row,'查看任务').waitFor()
    ids.push(await row.getAttribute('data-task-id'))
  }
  assert.ok(ids.every(Boolean)&&new Set(ids).size===3)
  await state(work,0)
}

/** 只采集已返回工作卡的真实主窗，遮挡所有可见编号、文字输入与答复，不在核对框内截图。 */
async function shot(work,label,width){
  const {ui:{page,root},ids,tag,files,output,progress}=work
  work.check()
  await progress.scrollIntoViewIfNeeded()
  assert.ok(await page.evaluate(w=>innerWidth===w&&innerHeight===900&&!document.querySelector('dialog[open]')&&
    [document.documentElement,...document.querySelectorAll('.feed,.leadTask,.taskSteps,.planProgress')]
      .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+1),width))
  const hidden='textarea,input[type=text],span[title],.source>small,.history article,.questionBody p,.orgPick .small'
  const mask=[page.locator(hidden),page.getByText(root),...ids.map(id=>page.getByText(id.slice(0,8),{exact:true}))]
  const visible=(await page.locator('body').innerText()).replaceAll(root,'')
  assert.ok(!visible.includes(tag))
  safeJson(visible)
  const picture=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
  work.check()
  const name='T05-'+label+'-'+width+'.png',path=join(output,name)
  writeFileSync(path,picture,{flag:'wx'})
  checkImage(path,width)
  files.push(name)
}

/** 独立选择原项目、原任务和真实影响步骤。在原任务仍未启动时记录本次补充，不能提前得到接收结论。 */
async function record(work){
  const {ui:{page,click,field},card,progress}=work
  await click(scopes[0])
  await page.getByRole('region',{name:'项目负责人对话'}).waitFor()
  await button(card,'回复任务').click()
  await field('追加草稿').fill(body)
  await click('选择影响步骤')
  await field('影响步骤1').check()
  await click('记录补充')
  await page.getByText('补充已在本机登记，暂无执行者接收回执。',{exact:true}).waitFor()
  await click('关闭任务分工')
  await progress.filter({hasText:/项目会话.*原 v1.*已记录.*原步骤未启动/}).waitFor()
  assert.doesNotMatch(await progress.innerText(),/已接收|已纳入|已验证/)
  await state(work,1)
  await shot(work,'记录',1440)
  await click('主会话')
  await button(page,'拆分任务').waitFor()
}

/** 本人主动设置任务两次额度，逐字确认仅有补充和本次随机签收码。签收不能把未启动的原步骤改为已完成。 */
async function sign(work){
  const {ui:{click},panel,group,details,progress}=work
  await resize(work.ui,1280)
  await click('执行队列')
  assert.equal(await button(panel,'调度就绪项').count(),0)
  await panel.getByLabel('并发名额',{exact:true}).fill('1')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  await group.getByLabel('追加调用数',{exact:true}).fill('2')
  await button(group,'追加额度').click()
  await button(group,'核对只读签收').click()
  const input=details.locator('[data-reading-input]'),question=await input.textContent()
  const [prompt,receipt,text,...extra]=question.split('\n')
  assert.ok(prompt==='你是本步的执行者。只签收下面的虚构补充，不执行任何操作。请仅逐字回复以下内容，保留换行，不加引号或解释：'&&
    /^已接收 [0-9a-f]{16}$/.test(receipt)&&text===body&&!extra.length)
  const agree=details.getByRole('checkbox',{name:'已核对，输入全为虚构，仅需文字答复',exact:true})
  assert.ok(await button(details,'仅验证签收 4 题').isDisabled())
  work.check()
  await agree.check()
  await button(details,'仅验证签收 4 题').click()
  const post=button(details,'只发送签收一次')
  await post.waitFor({timeout})
  assert.ok(await input.textContent()===question)
  work.check()
  await post.click()
  await group.getByText('已用 1 / 2 次　预留 0 次',{exact:true}).waitFor({timeout})
  await panel.getByText('并发名额　0 / 1',{exact:true}).waitFor({timeout})
  await button(panel,'关闭执行队列').click()
  await progress.filter({hasText:/已记录.*已接收（只读签收）/}).waitFor()
  assert.doesNotMatch(await progress.innerText(),/已纳入|已验证|已核实停止/)
  await state(work,2)
  await shot(work,'接收',1280)
}

/** 原补充草案单独修改验收条件。核对没有发布副作用，确认后仍需重新决定新版文字投递。 */
async function include(work){
  const {ui:{page,field,click},input,answer,progress}=work
  await button(page.locator('[data-plan-draft]'),'打开草案').click()
  await page.getByText(/^补充已在本机登记。原任职已只读签收本次补充/).waitFor()
  assert.ok(await field('步骤1输入').inputValue()===input+'\n'+body)
  await field('验收条件').fill('逐行原文\n'+answer)
  await click('核对分工')
  await button(page,'确认变更').waitFor()
  await state(work,2)
  await click('确认变更')
  await progress.filter({hasText:/已接收（只读签收）.*已纳入计划 v2.*尚未验证/}).waitFor()
  await state(work,3)
  await shot(work,'纳入',1280)
}

/** 新版使用原单步真实只读入口，仅逐行一致时单独核对并保存。最后从第三个入口回查同一任务及证据。 */
async function deliver(work){
  const {ui:{page,click},group,details,panel,input,answer,card,progress}=work
  await click('执行队列')
  const step={card:group,question:input+'\n'+body}
  work.check()
  await verify({details},step)
  work.check()
  await send({details},step)
  await button(group,'查看答复').waitFor({timeout})
  await button(group,'查看答复').click()
  assert.ok(await details.locator('[data-reading-answer]').textContent()===answer)
  await state(work,4)
  await button(details,'本地核对并保存逐行结果').click()
  await details.getByText('已验证（仅规则原文）',{exact:true}).waitFor()
  await group.getByText('已用 2 / 2 次　预留 0 次',{exact:true}).waitFor()
  await button(panel,'关闭执行队列').click()
  await progress.filter({hasText:/已记录.*已接收（只读签收）.*已纳入计划 v2.*已验证（仅规则原文）/}).waitFor()
  const original=await progress.innerText()
  await resize(work.ui,1024)
  await button(card,'查看任务').click()
  await page.locator('main .taskSteps').waitFor()
  await progress.waitFor()
  assert.equal(await progress.innerText(),original)
  await state(work,5)
  await shot(work,'文字核验',1024)
}

/** 外层只提供一库一启 desk 产品主窗。实传计量由统一入口另验，脚本不把自动化操作写成人工验收。 */
export async function run({ui,output}){
  const check=await bind(ui,output),ids=[],files=[]
  const tag='TXT-'+randomBytes(6).toString('hex').toUpperCase(),first='虚构规则 '+tag
  const input='只逐字抄录以下虚构规则原文，保留换行，不加任何其他内容：\n'+first
  const work={ui,output,check,ids,files,tag,first,input,answer:first+'\n'+body}
  await state(work,0)
  await resize(ui,1440)
  await prepare(work)
  const panel=ui.page.getByRole('dialog',{name:'执行队列',exact:true})
  const card=ui.page.locator('[data-task-id="'+ids[0]+'"]')
  Object.assign(work,{card,progress:card.locator('.planProgress'),panel,
    group:panel.locator('[data-queue-task="'+ids[0]+'"]'),details:panel.locator('.queueDetails')})
  await record(work)
  await sign(work)
  await include(work)
  await deliver(work)
  assert.deepEqual(readdirSync(output).sort(),[...files].sort())
  const result={任务:3,原版:1,新版:2,已记录:true,只读签收:true,单独确认纳入:true,仅规则原文核验:true,
    逐项依据:2,已核实停止:0,任务计次:2,其余任务未变:2,开发交付已验:false,截图:files}
  safeJson(result)
  return result
}

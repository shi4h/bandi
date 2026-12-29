import assert from 'node:assert/strict'
import {lstatSync,readdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {bind} from './w20-transfer.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {resize} from './win-window.mjs'

const sample={
  project:'虚构书展',goal:'核对虚构展台列序',basis:'虚构列序清单',acceptance:'列序和示例各核对一次',
  titles:['核对列序','独立整理示例'],separate:'只整理虚构列名',
  firstDraft:'样本标记-首任会话',rule:'样本标记-首任记忆',deliveryDraft:'样本标记-原交付私聊'
}
const stages=['首版','换任','撤权','核对','改派','重载']

/** 在本次主进程只读核对已确认版本与实际步骤。仅回传固定角色、状态和内存比对摘要，禁止回传任期及私聊原文。 */
function observe({app},{profile,database,task,sample}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  const hash=value=>process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const count=name=>db.prepare('SELECT count(*) n FROM '+name).get().n
  const eq=process.getBuiltinModule('node:util').isDeepStrictEqual
  const {project,goal,basis,acceptance,titles,separate,firstDraft,rule,deliveryDraft}=sample

  /** 每份任期的已存对话只属于原任职。末任资格以项目当前指针核实，不从显示名倒推。 */
  function terms(scope,people){
    const rows=db.prepare(`SELECT name,postId,leadRevision,termId,endedAt,draft FROM org_lead_terms
      WHERE scope=? ORDER BY leadRevision`).all(scope.id)
    if(rows.length!==scope.leadRevision||rows.at(-1)?.postId!==scope.leadId||
      new Set(rows.map(row=>row.termId)).size!==rows.length)throw Error('WRONG_LEAD')
    // 首任旧稿和记忆应确实存在，防止以从未保存的空样本证明隔离。
    if(count('org_rules')!==1||!db.prepare('SELECT 1 FROM org_rules WHERE scope=? AND postId=? AND body=?')
      .get(scope.id,people.get('小林').id,rule))throw Error('MISSING_RULE')
    return rows.map((row,i)=>{
      if(row.postId!==people.get(row.name)?.id||row.leadRevision!==i+1||!!row.endedAt!==(i<rows.length-1)||
        row.draft!==(i?'':firstDraft))throw Error('WRONG_TERM')
      return row.name
    })
  }

  /** 逐版联查真实工作、版本署名与入队来源。第二步不需要交付人，即使改版也必须保持原输入和工作号。 */
  function work(row,step,index,people){
    const id=new Map(JSON.parse(row.mapping)).get(step.key)
    const item=db.prepare(`SELECT w.state,w.active,w.deliveryPostId,l.executor,q.id,q.lane,q.body,q.source FROM org_work w
      JOIN lead_task_steps l ON l.scope=w.scope AND l.step=w.id AND l.workGroup=w.plan
      JOIN queue_items q ON q.scope=w.scope AND q.step=w.id WHERE w.scope=? AND w.plan=? AND w.id=? AND l.plan=?
      AND w.postId=? AND w.title=? AND q.taskId=? AND w.hasAttempt=0 AND w.approvalId IS NULL AND l.refused=0
      AND q.armed=0 AND q.attemptId IS NULL`).get(row.scope,row.workGroup,id,row.plan,step.postId,step.title,task)
    // 不能以改派后的现任权限代替首版。撤销时权限修订加一，原输入必须仍是旧值。
    const actor=people.get(item?.executor),source=JSON.parse(item?.source??'{}')
    if(!actor||actor.id!==step.postId||item.deliveryPostId!==(index?null:row.deliveryId)||
      source.scope!==row.scope||source.taskId!==task||source.step!==id||source.postId!==actor.id||
      source.permission!==actor.permission-(1-actor.active)||source.version!==(index?1:row.version))throw Error('WRONG_SOURCE')
    // 来源不允许夹带目录、任期私聊或其他输入。摘要保留会话身份，以便识别无关工作被另行重建。
    if(source.executor!==item.executor||source.title!==step.title||source.input!==step.input||item.body!==step.input||
      source.paths.length||item.source.includes('样本标记-'))throw Error('WRONG_INPUT')
    return {name:item.executor,active:item.active,state:item.state,identity:hash([id,item.id,item.lane,item.source])}
  }

  /** 一次确认只能有一份分工和一次同号回执。核对表单、原提议任期和接手清单，拒绝混入目录或额外内容。 */
  function version(row,people){
    const {snapshot,affected,handover}=JSON.parse(row.review)
    const {form,proposer,delivery}=snapshot
    const expected=row.version===1?{role:'lead',postId:people.get('小林').id,leadRevision:1}:{role:'user',postId:'',leadRevision:0}
    if(!eq(form.proposer,expected)||row.proposerId!==(expected.postId||null)||row.proposer!==proposer||
      row.deliveryName!==delivery||row.deliveryId!==people.get(delivery)?.id||form.deliveryId!==row.deliveryId)
      throw Error('WRONG_SIGNATURE')
    // 接手预览只允许确认过的交接字段。快照和其余差异文本也不得包含三处私聊标记。
    const visible=['任务目标　'+goal,'验收条件　'+acceptance,'交接依据　'+basis,'待解决意见　未指定',
      '可见目录　无','排除前任私聊、私人记忆、执行线程、未授权目录和原操作许可。']
    if(form.goal!==goal||form.basis!==basis||form.acceptance!==acceptance||form.feedback||!eq(handover,visible)||
      snapshot.resources.length||row.review.includes('样本标记-'))throw Error('WRONG_HANDOVER')
    const keys=form.steps.map(step=>step.key)
    // 保留逻辑键和受影响清单，防止另起两个同名步骤替代原任务。
    if(keys.length!==2||new Set(keys).size!==2||!eq(affected,row.version===1?keys:keys.slice(0,1))||
      !eq(JSON.parse(row.mapping).map(pair=>pair[0]),keys))throw Error('WRONG_CHANGE')
    const items=form.steps.map((step,i)=>{
      if(step.title!==titles[i]||step.input!==(i?separate:goal)||step.requiresDelivery!==!i||
        step.resourceIds.length||step.dependsOn.length)throw Error('WRONG_STEP')
      return work(row,step,i,people)
    })
    return {proposer,delivery,items,kind:row.kind,revision:row.version,record:hash(row),group:hash([row.scope,row.workGroup,keys])}
  }

  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 不发消息、不模拟执行、不授予目录或操作权限。本组不能替代已有操作申请的登录实证。
    if(['auth_actions','queue_attempts','queue_calls','plan_sample_attempts','attempts','task_runs','chat_history',
      'organization_answers','personal_memory','org_grants','org_resources','org_work_edges','queue_budgets'].some(count))
      throw Error('EXTRA_ACTIVITY')
    const scopes=db.prepare("SELECT id,name,leadId,leadRevision FROM org_scopes WHERE kind='project'").all()
    if(!task){
      if(scopes.length||count('org_scopes')!==1||['org_rules','org_lead_terms','plan_drafts','plan_versions',
        'plan_events','lead_tasks','lead_task_drafts','org_work','queue_items'].some(count))throw Error('NOT_EMPTY')
      return null
    }
    // 所有参与者都在唯一新项目独立任职。相同显示名不能代替不同身份，草稿只应存在于原任期和原交付联系中。
    const [scope]=scopes
    if(scopes.length!==1||scope.name!==project||count('org_scopes')!==2)throw Error('WRONG_PROJECT')
    const posts=db.prepare(`SELECT p.id,p.active,p.permission,b.name FROM org_posts p JOIN org_bots b ON p.botId=b.id
      WHERE p.scope=? AND b.home=p.scope AND p.draft='' ORDER BY p.rowid`).all(scope.id)
    const people=new Map(posts.map(post=>[post.name,post]))
    if(posts.length!==4||!eq([...people.keys()],['小林','小周','研发','小禾']))throw Error('WRONG_POST')
    const drafts=db.prepare(`SELECT 1 FROM lead_task_drafts WHERE scope=? AND taskId=? AND version=1
      AND role='delivery' AND postId=? AND leadRevision=0 AND permission=? AND mode='discuss' AND body=?`)
      .all(scope.id,task,people.get('研发').id,people.get('研发').permission,deliveryDraft)
    if(count('lead_task_drafts')!==drafts.length)throw Error('WRONG_DRAFT')
    // 同一份任务各版恰有两份步骤署名，但改派只多一项实际工作。多建任务、跨库或多出尝试都不能通过。
    const rows=db.prepare(`SELECT v.*,t.plan,t.deliveryId,t.deliveryName,t.proposerId,t.proposer,e.kind,e.proof FROM plan_versions v
      JOIN lead_tasks t USING(scope,taskId,version) JOIN plan_events e USING(scope,taskId,version,draftId,requestId)
      WHERE v.scope=? AND v.taskId=? AND t.title=? ORDER BY v.version`).all(scope.id,task,goal)
    if(['plan_versions','lead_tasks','plan_events'].some(table=>count(table)!==rows.length)||
      count('lead_task_steps')!==rows.length*2||count('org_work')!==rows.length+1||count('queue_items')!==rows.length+1)
      throw Error('EXTRA_VERSION')
    return {terms:terms(scope,people),active:posts.map(post=>post.active),drafts:drafts.length,
      versions:rows.map(row=>version(row,people))}
  }finally{db.close()}
}

/** 验证首版至重载的所有阶段。仅中途检查允许部分记录，最终须完整比较原确认、无关步骤和首版旧来源。 */
export function verifyChain(chain,intermediate=false){
  assert.ok(intermediate?chain.length>0&&chain.length<stages.length:chain.length===stages.length)
  const first=chain[0].versions[0]
  for(const [i,view] of chain.entries()){
    const changed=i>=4,paused=i>=2
    assert.deepEqual(view.terms,i?['小林','小周']:['小林'])
    assert.deepEqual(view.active,[paused?0:1,1,1,1])
    // 确认前只有首版，原交付人的联系草稿先于改派保存，后续始终只能有该条原件。
    assert.equal(view.drafts,Number(i>=3))
    assert.equal(view.versions.length,changed?2:1)
    for(const [v,row] of view.versions.entries()){
      assert.deepEqual([row.revision,row.proposer,row.delivery,row.kind],v?[2,'用户','小禾','included']:[1,'小林','研发','initial'])
      // 首版旧执行在撤权时暂停、改版后封存。局部暂停不能误伤仍有独立资格的研发步骤。
      const [main,other]=row.items
      assert.equal(row.items.length,2)
      assert.deepEqual([main.name,main.active,main.state],v?['小禾',1,'waiting']:['小林',Number(!changed),paused?'paused':'waiting'])
      assert.deepEqual([other.name,other.active,other.state],['研发',1,'waiting'])
      // 已确认的首版不重写。新工作必须有新来源，无关工作仍在同一队列身份和同一逻辑步骤下。
      assert.ok([row.record,row.group,main.identity,other.identity].every(key=>/^[0-9a-f]{64}$/.test(key)))
      assert.equal(row.group,first.group)
      assert.equal(other.identity,first.items[1].identity)
      assert.notEqual(main.identity,other.identity)
      assert.equal(row.record===first.record,!v)
      assert.equal(main.identity===first.items[0].identity,!v)
    }
  }
  // 重载不能让当前版再次登记，也不能重建队列或恢复已失权的任期。
  if(chain.length===stages.length)assert.deepEqual(chain[5],chain[4])
}

/** 从已锁定工作区读取当前阶段。顺序和阶段均须一致，不能用最后一次结果填补确认前的空档。 */
async function inspect(work,stage){
  const {ui:{app,profile,database},task,chain,check}=work
  check()
  const view=await app.evaluate(observe,{profile,database,task,sample})
  check()
  if(stage==='空库')return assert.equal(view,null)
  assert.equal(stage,stages[chain.length])
  chain.push(view)
  verifyChain(chain,stage!=='重载')
}

/** 在同一主窗按实际像素留证。遮蔽任务号、对话框中的短回执和输入控件，私聊标记一旦出现在可见正文就中止。 */
async function shot(work,label,width){
  const {ui,ui:{page,root},task,card,output,files,check}=work
  await resize(ui,width)
  check()
  const dialog=page.locator('dialog[open]')
  if(!await dialog.count())await card.evaluate(node=>node.scrollIntoView({block:'center'}))
  // 同窗卡片和核对弹层都要在实际宽度内可读。
  assert.ok(await page.evaluate(w=>{
    const areas='.feed,.side,.top,dialog[open],dialog[open] .choices,.taskRoles,.taskSteps,.taskDeadline'
    return innerWidth===w&&innerHeight===900&&[document.documentElement,...document.querySelectorAll(areas)]
      .every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
  },width))
  const sensitive='textarea,input[type=text],span[title],.orgPick .small,.source>small,.planSummary small,.planVersions small'
  const mask=[page.getByText(root),page.getByText(task),page.locator(sensitive)]
  safeJson((await page.locator('body').innerText()).replaceAll(root,'').replaceAll(task,'任务').replaceAll('\\','/'))
  // 顶层弹窗可能高于页面遮罩，回执短号在弹窗内独立遮蔽。
  const style='dialog[open] small[title]{color:transparent!important;background:#d9dbe6!important}'
  const data=await page.screenshot({scale:'css',maskColor:'#d9dbe6',mask,style})
  const name='T14-'+label+'-'+width+'.png',path=join(output,name)
  check()
  writeFileSync(path,data,{flag:'wx'})
  checkImage(path,width)
  files.push(name)
}

/** 经普通组织入口建立唯一新项目，保存首任专属对话与规则，再独立添加三名不同的普通任职。 */
async function project({ui:{page,field,click}}){
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill(sample.project)
  await field('专属 Bot 名称').fill('小林')
  await click('创建并进入')
  // 先保存原任期的私聊，后续切换才有真实的排除依据。
  const contact=page.getByRole('region',{name:'项目负责人对话'})
  await page.getByText('项目负责人 · 小林 · v1',{exact:true}).waitFor()
  await field('消息草稿').fill(sample.firstDraft)
  await button(contact,'保存草稿').click()
  await contact.getByText('已同步',{exact:true}).waitFor()
  // 任职记忆与任务交接依据相互独立，不写入默认配置。
  await field('规则内容').fill(sample.rule)
  await click('确认记忆')
  await page.getByText(sample.rule,{exact:true}).waitFor()
  for(const name of ['小周','研发','小禾']){
    await click('添加任职')
    // 同一项目内的不同专属身份，不复用公共 Bot，也不给目录。
    await field('创建专属 Bot').check()
    await field('专属 Bot 名称').fill(name)
    await click('确认任职')
    await button(page,'联系'+name).waitFor()
  }
}

/** 只让第一步依赖交付任职，第二步无前序也不依赖交付，撤权与改派都须保护这条独立工作。 */
async function assign(work){
  const {ui:{field,click},editor,card}=work
  await field('消息草稿').fill(sample.goal)
  await click('用本条拟定分工')
  assert.equal(await field('提议人').locator('option:checked').innerText(),'项目负责人 · 小林')
  await field('验收条件').fill(sample.acceptance)
  // 明确选择研发为交付人。首步由原提议人执行，后续单独撤销该任职。
  await field('交付负责人').selectOption({label:'研发'})
  await field('交接依据').fill(sample.basis)
  await field('步骤1名称').fill(sample.titles[0])
  assert.equal(await field('步骤1执行者').locator('option:checked').innerText(),'小林')
  await click('添加步骤')
  // 第二步是原交付人的另一份职责，改派其交付责任不能消除执行资格。
  await field('步骤2名称').fill(sample.titles[1])
  await field('步骤2输入').fill(sample.separate)
  await field('步骤2执行者').selectOption({label:'研发'})
  await field('步骤2需要交付人').uncheck()
  assert.ok(!await field('步骤2依赖步骤1').isChecked())
  // 保存前先确认首版接手内容；任务身份只从本次确认后出现的唯一任务卡取得。
  await click('核对分工')
  await editor.getByText('接手预览 · 研发',{exact:true}).waitFor()
  work.check()
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  await card.getByText(/原提议人.*小林.*已确认分工 v1/).waitFor()
  work.task=await card.getAttribute('data-task-id')
  assert.ok(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(work.task))
  // 还原未保存的拟稿输入，确保任期原件仍为先前已保存的私聊。
  await field('消息草稿').fill(sample.firstDraft)
  await inspect(work,'首版')
}

/** 从项目详情精确校验原提议人、现任、交付人和两名执行者。合并角色、误停或跳到同名任务均拒收。 */
async function roles({card,task},stage){
  const revised=stage==='改派',owner=revised?'小禾':'研发'
  await card.getByText(revised?/原提议人.*小林.*已确认分工 v2/:/原提议人.*小林.*已确认分工 v1/).waitFor()
  assert.ok(await card.getAttribute('data-task-id')===task)
  assert.deepEqual(await card.locator('.taskRoles b').allTextContents(),['小周',owner])
  // 同人兼任有单独按钮；本组必须由两个不同的联系人承担。
  for(const name of ['联系项目负责人','联系交付人'])await button(card,name).waitFor()
  assert.equal(await button(card,'联系负责人兼交付人').count(),0)
  assert.equal(await card.locator('[data-work-id]').count(),2)
  for(const [i,title] of sample.titles.entries()){
    const step=card.locator('[data-work-id]').filter({hasText:title})
    // 第二步始终由研发继续等待；换任本身不会暂停，只有撤销原任职会暂停首步。
    const actor=i?'研发':revised?'小禾':'小林'
    await step.getByText('执行者　'+actor,{exact:true}).waitFor()
    await step.getByText(!i&&stage==='撤权'?'已暂停':'等待中',{exact:true}).waitFor()
  }
}

/** 用户先换项目负责人，核对交付不变及原任期可读，再另行撤销旧任职。失权后的历史入口只留署名。 */
async function replace(work){
  const {ui:{click,page,field}}=work
  await click('更换负责人')
  await field('候选负责人').selectOption({label:'小周'})
  await click('预览换任')
  await button(page,'确认换任').waitFor()
  // 交付人尚未改派，换任预览既应保留原交付，也不应包含前任对话。
  const preview=await page.locator('dialog[open]').innerText()
  assert.ok(['原任务的交付人保持不变','已有任务 · 1',sample.goal,'交付人 · 研发'].every(text=>preview.includes(text)))
  assert.ok(!preview.includes('样本标记-'))
  work.check()
  await click('确认换任')
  await page.getByText('项目负责人 · 小周 · v2',{exact:true}).waitFor()
  // 新任期自动打开但草稿必须为空。旧稿只能从历史入口单独打开。
  assert.equal(await field('消息草稿').inputValue(),'')
  await roles(work,'换任')
  await inspect(work,'换任')
  await shot(work,'换任保留原交付',1440)
  await click('任期历史')
  await click('查看第1次任职')
  await page.getByText(sample.firstDraft,{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  // 保留第二任的负责人资格，只撤销原提议人的普通任职。
  await click('撤销小林的任职')
  await page.getByText('确认后受影响的步骤 · 1').waitFor()
  work.check()
  await click('确认撤销')
  await roles(work,'撤权')
  await inspect(work,'撤权')
  await click('任期历史')
  assert.ok(await button(page,'查看第1次任职').isDisabled())
  assert.equal(await page.getByText(sample.firstDraft,{exact:true}).count(),0)
  await page.keyboard.press('Escape')
}

/** 主会话摘要进入原任务，直接查看项目角色，不打开任何任期的对话。 */
async function locate(work,stage){
  const {ui:{click,field},card}=work
  await click('主会话')
  await button(card,'查看任务').click()
  await roles(work,stage)
  assert.equal(await field('消息草稿').count(),0)
}

/** 分别从任务卡打开联系人。只给原交付人保存一次讨论稿，换版后的新交付人和项目负责人均不得继承。 */
async function contact({ui:{page,field},card},name,save=false){
  const lead=name==='小周',role=lead?'项目负责人':'交付人'
  const panel=page.getByRole('dialog',{name:'联系任务成员',exact:true})
  await button(card,'联系'+role).click()
  await panel.waitFor()
  assert.equal(await panel.locator('p b').innerText(),name)
  // 不以显示名推断权限，实际选择的角色和载入的原稿也要核对。
  assert.ok((await panel.innerText()).includes(' · '+role))
  assert.equal(await field('任务联系草稿').inputValue(),'')
  if(save){
    await button(panel,'仅讨论').click()
    await field('任务联系草稿').fill(sample.deliveryDraft)
    await button(panel,'保存草稿').click()
    await panel.getByText('草稿已保存',{exact:true}).waitFor()
  }
  await button(panel,'关闭联系任务成员').click()
  await panel.waitFor({state:'hidden'})
}

/** 单独确认交付改派和受影响项的执行人。预览阶段先查原记录，提交后再查新记录，避免提前移交。 */
async function reassign(work){
  const {ui:{field},card,editor}=work
  await locate(work,'撤权')
  await shot(work,'撤权局部暂停',1280)
  await contact(work,'研发',true)
  await contact(work,'小周')
  // 首版历史来自同一任务，提出变更后不以原负责人名义签署。
  await button(card,'查看分工').click()
  await editor.getByText(/第 1 版交付人.*研发/).waitFor()
  await button(editor,'提出变更').click()
  await field('交付负责人').selectOption({label:'小禾'})
  await field('步骤1执行者').selectOption({label:'小禾'})
  await button(editor,'核对分工').click()
  await button(editor,'确认变更').waitFor()
  // 接手方只能看到用户明确选择的交接项，原权限、私聊和记忆不得随之转交。
  const preview=await editor.locator('.planSummary').innerText()
  assert.ok(['现任项目负责人　小周','第 1 版交付人　研发','接手预览 · 小禾',sample.basis,
    '可见目录　无','原操作许可'].every(text=>preview.includes(text)))
  assert.ok(!(await editor.innerText()).includes('样本标记-'))
  await inspect(work,'核对')
  await shot(work,'新交付独立核对',1280)
  await button(editor,'确认变更').click()
  await editor.waitFor({state:'hidden'})
  // 原提议人仍为小林，两位联系人分别为小周和小禾，研发保留原无关工作。
  await roles(work,'改派')
  await inspect(work,'改派')
  await shot(work,'三人分任',1024)
  await contact(work,'小周')
  await contact(work,'小禾')
}

/** 同一进程重载回查版本历史。标题与时间线可能同名，只核对标题的版号，逐版署名另查只读快照。 */
async function history(work){
  const {ui:{page},card,editor}=work
  await page.reload()
  await locate(work,'改派')
  await contact(work,'小禾')
  await button(card,'查看分工').click()
  const phase=editor.locator('.spread .pill').first()
  await phase.waitFor()
  assert.equal(await phase.innerText(),'已确认 · 第 2 版')
  await editor.getByText('提议人　用户',{exact:true}).waitFor()
  await editor.getByText(/^交付负责人\s*小禾/).waitFor()
  // 确认时间线只能有已确认的两版，首任失权不应抹去当时的署名。
  await button(editor,'查看历史').click()
  const choice=editor.getByLabel('已确认版本',{exact:true})
  assert.deepEqual(await choice.locator('option').allInnerTexts(),['第 2 版','第 1 版'])
  await choice.selectOption('1')
  await editor.getByText('提议人　项目负责人 · 小林',{exact:true}).waitFor()
  assert.equal(await phase.innerText(),'已确认 · 第 1 版')
  await editor.getByText(/^交付负责人\s*研发/).waitFor()
  // 旧版只读，主窗联系人和最新交付版本不随历史浏览而倒退。
  for(const name of ['确认变更','确认分工','提出变更'])assert.equal(await button(editor,name).count(),0)
  await editor.getByText('现任项目负责人　小周',{exact:true}).waitFor()
  await editor.getByText(/第 2 版交付人.*小禾/).waitFor()
  await shot(work,'重载首版只读',1024)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  await roles(work,'改派')
  await inspect(work,'重载')
}

/** 从控制器新建的 desk 同窗起步，只走普通组织和任务入口。无操作申请及实传，仅验证分任、局部撤权和历史。 */
export async function run({ui,output}){
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&['installed','stage'].includes(process.env.BANDI_WIN_ACCEPTANCE))
  const guard=await bind(ui,output)
  // desk 只提供普通主窗。沿用任职专测的精确可访问名称，不引入其夹具、观察点或变更连接。
  const window={...ui,field:name=>ui.page.getByLabel(name,{exact:true}),click:name=>button(ui.page,name).click()}
  const work={ui:window,output,chain:[],files:[],editor:ui.page.getByRole('dialog',{name:'任务分工',exact:true}),
    card:ui.page.locator('[data-task-id]').filter({hasText:sample.goal}),
    check:()=>{guard();assert.ok(!lstatSync(join(ui.profile,'meter.jsonl'),{throwIfNoEntry:false}))}}
  await inspect(work,'空库')
  await resize(ui,1440)
  await project(work)
  await assign(work)
  // 换任和改派必须是两次独立决定，两次之间还应出现真实的局部暂停。
  await replace(work)
  await reassign(work)
  await history(work)
  assert.equal(work.chain.length,stages.length)
  assert.deepEqual(readdirSync(output).sort(),[...work.files].sort())
  return {场景:'T14',任务:1,原提议:'小林',现任:'小周',原交付:'研发',改派后交付:'小禾',版本:[1,2],
    换任不改派:true,撤权后:['暂停','等待'],确认前交付不变:true,原步骤失效:true,无关步骤保留:true,私聊排除:true,
    原版可查:true,重载一致:true,执行尝试:0,操作审批:0,外发:0,截图:work.files}
}

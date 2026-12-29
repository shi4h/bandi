import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {after,calls,facts,prior,snapshot} from './auth-proof.mjs'
import {attach,locate,panel,read} from './auth-window.mjs'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {verifyTarget} from './project-window.mjs'
import {openTaskDraft} from './queue-setup.mjs'
import {answer,blocked,prompts,reviewPlan} from './w20-dependency-live.mjs'
import {verify,send} from './w20-delivery-read.mjs'
import {chooseProject} from './w20-delivery-select.mjs'
import {isolated} from './w20-desk-exercise.mjs'
import {identity,expected} from './w20-project-originals.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {bind} from './w20-transfer.mjs'
import {usage} from './w20-window.mjs'
import {verifiedFolder} from './win-accept-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const reason='原列序的虚构空房间号样例中，电话错位。'
const checks=Array(4).fill('verify')
const images=['附加条件-1440','命令失败-1280','无关任务完成-1024','确认变更-1280'].map(name=>'T05-'+name+'.png')
const own=(page,id)=>page.locator('[data-task-id="'+id+'"]')

/** 只允许本批工作区和两份虚构原件。控制器与窗口来源分别校验，重命名、换件、补样或历史登记都拒绝。 */
async function protect(ui,output){
  const {root,app,paths,sample}=ui
  assert.ok(ui.projectDelivery&&ui.project&&ui.git&&ui.folder===verifiedFolder(app,root)&&sample===join(root,'商城研发'))
  const guard=await bind(ui,output),home=identity(tmpdir())
  assert.ok(paths.template===join(sample,'前端','导出模板.csv')&&paths.agreement===join(sample,'服务','字段约定.csv'))
  const file=identity(paths.template,true),contract=identity(paths.agreement,true)
  // 写后差异只认核准的定点变更，未迁移原有备注。原件核验不把实际行用作命令输入。
  return written=>{
    guard()
    assert.deepEqual(identity(tmpdir()),home)
    expected(paths.template,written?after:prior,file)
    expected(paths.agreement,'姓名,房间,电话\n',contract)
    assert.ok(!lstatSync(join(dirname(paths.template),'空房间号用例.csv'),{throwIfNoEntry:false}))
  }
}

/** 三档检查真实弹层与按钮。遮住所有目录、审批短号、题号和输入输出，只有固定阶段名可进入归档。 */
async function shot({ui,output,check},index,width){
  const {page,files}=ui
  assert.equal(index,files.length)
  check(index>0)
  assert.ok(await page.evaluate(width=>{
    const areas='dialog[open],.actionBody,.actionEvidence,.queueDetails,.queueCard,.planSummary,.details'
    return innerWidth===width&&innerHeight===900&&[document.documentElement,...document.querySelectorAll(areas)]
      .every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
  },width))
  // 弹窗顶层遮罩可能被原生图层挡住，同时隐藏敏感节点文字，不触碰输入框和剪贴板。
  const hidden='textarea,input.compose,input[type=text],.actionLocation,.actionTimes,.actionReceiptId,.actionHeader,.actionPrior,'+
    '.actionEvidence h4 small,span[title],.source>small,.queueExcerpt,[data-reading-answer],[data-reading-input]'
  const mask=[page.locator(hidden),page.getByText(/样本[a-f0-9]{8}|STEP-B1-|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}/i)]
  const data=await page.screenshot({animations:'disabled',scale:'css',mask,maskColor:'#d9dbe6',style:hidden+'{visibility:hidden!important}'})
  const path=join(output,images[index])
  check(index>0)
  writeFileSync(path,data,{flag:'wx'})
  checkImage(path,width)
  files.push(images[index])
}

/** 经本人工作区的原选择器确认双仓和额外检查。只交一题，等原管道确实收到模型提议才允许新增无关任务。 */
async function start(work){
  const {ui,session,check}=work,{page,project}=ui
  await chooseProject(page,{originalOrder:true,inspect:()=>shot(work,0,1440)})
  await button(page,'核对虚构项目').click()
  const dialog=page.getByRole('dialog',{name:'虚构项目核对',exact:true})
  const text=await dialog.innerText()
  for(const word of ['样例不外发，不迁移数据','小林 · Codex · 本机已选第三方中转','不发送目录、备注和历史','原生只读','HTTP 明文'])
    assert.ok(text.includes(word))
  check(false)
  await button(dialog,'仅发送本题').click()
  const id=await Promise.race([project.offered,session.then(()=>{throw Error('NO_OFFER')})])
  assert.ok(/^W17-[0-9a-f]{16}$/.test(id))
  // 总览仅有本人这一步写入待办。先固定服务原办理号，避免从另一张同名卡片批准。
  const {key}=await locate(ui)
  work.key=key
  work.write=(await read(page,key)).approvalId
  assert.deepEqual((await snapshot(ui,prior,0,0,true)).动作.map(row=>row.状态),['待授权'])
}

/** 单独建立无目录的 B 文字步骤。提议在途之前禁止预建其他任务，等待名额期间也不能预先核准本题。 */
async function independent({ui:{page},b,key}){
  const scope='B 订单',title=scope+'核对虚构分页说明'
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  await page.getByLabel('项目名称',{exact:true}).fill(scope)
  await page.getByLabel('专属 Bot 名称',{exact:true}).fill('小谭')
  await button(page,'创建并进入').click()
  await button(page,'更换负责人').waitFor()
  await button(page,'主会话').click()
  await openTaskDraft(page,{scope,title})
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true}),field=name=>dialog.getByLabel(name,{exact:true})
  // 按原确认快照核对唯一执行者、正文、实际引擎和目录，不用标题匹配来判断送达。
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),'小谭')
  await field('验收条件').fill('仅核对虚构分页提示，不访问目录或运行命令')
  await field('步骤1名称').fill(b.title)
  await field('步骤1输入').fill(b.question)
  await field('步骤1引擎').selectOption('Codex')
  await button(dialog,'核对分工').click()
  await button(dialog,'确认分工').waitFor()
  await reviewPlan(dialog,[b],'小谭')
  await button(dialog,'确认分工').click()
  await dialog.waitFor({state:'hidden'})
  b.taskId=await page.locator('[data-task-id]').filter({hasText:title}).getAttribute('data-task-id')
  assert.ok(b.taskId&&b.taskId!==key.taskId)
}

/** 回到同一两份任务。一个名额与次数上限分开检查，B 单独追加一次，不能把调用额度当作允许操作。 */
async function board({ui:{page},b,key},waiting){
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('并发名额　'+Number(waiting)+' / 1',{exact:true}).waitFor()
  assert.equal(await panel.locator('[data-queue-item]').count(),3)
  assert.equal(await panel.locator('.queueSignals').count(),0)
  const group=id=>panel.locator('[data-queue-task="'+id+'"]')
  const a=group(key.taskId),other=group(b.taskId)
  await a.getByText('已用 1 / 3 次　预留 0 次',{exact:true}).waitFor()
  const developer=a.locator('[data-queue-item]').filter({has:page.getByText('调整导出模板',{exact:true})})
  const dependent=a.locator('[data-queue-item]').filter({has:page.getByText('独立复核',{exact:true})})
  b.card=other.locator('[data-queue-item]').filter({has:page.getByText(b.title,{exact:true})})
  if(waiting){
    await other.getByLabel('追加调用数',{exact:true}).fill('1')
    await button(other,'追加额度').click()
  }
  await other.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  await blocked({card:dependent},waiting?'等待依赖':'已暂停')
  if(waiting)await blocked(b,'等待名额')
  else await blocked({card:developer},'失败')
  return {panel,details:panel.locator('.queueDetails'),developer,dependent,other}
}

/** 逐字核准已安装程序和受限脚本。审批只接受组织内原写入的同一完整版本，不能把测试替换为任意进程。 */
async function command(ui,p,receipt){
  await p.click('准备测试命令')
  await p.state('command','pending')
  await p.evidence.getByText('关联正向写入回执 '+receipt.slice(-8),{exact:true}).waitFor()
  const fields=await p.evidence.locator('.actionField bdi').allTextContents()
  assert.ok(fields[0]===dirname(ui.paths.template)&&fields[1]==='导出模板.csv'&&fields[2]===await ui.app.evaluate(()=>process.execPath))
  const versions=p.evidence.locator('.actionVersions')
  await versions.locator('summary').click()
  assert.deepEqual((await versions.locator('dd').allTextContents()).slice(1),[createHash('sha256').update(after).digest('hex')])
  await versions.locator('summary').click()
  // 此处独立核对实际显示的参数，没有执行任意脚本或调用系统命令的能力。
  const script="const [before,after]=JSON.parse(require('node:fs').readFileSync(0,'utf8'));"+
    "const row={'姓名':'小禾','房间':'','电话':'示例号码'};const cells=before.split(',').map(name=>row[name]);"+
    "const valid=after==='姓名,房间,电话'&&after.split(',').every((name,i)=>row[name]===cells[i]);"+
    "console.log(valid?'字段顺序正确，原列序样例的房间为空，电话仍对应示例号码。':'"+reason+"');process.exitCode=valid?0:1"
  await p.evidence.locator('.actionArgs summary').click()
  const args=await p.evidence.locator('.actionArgs li code').allTextContents()
  assert.deepEqual(args,['--permission','--input-type=commonjs','-e',script].map(item=>JSON.stringify(item)))
  await p.evidence.getByText(/只接收写前、写后首行，不读取其他行，不迁移数据/).waitFor()
  assert.deepEqual(calls(ui),{写入:1,命令启动:0,命令正常退出:0})
}

/** 仅点原写入及其后独立申请的命令各一次。实际退出、回执、原件与服务结算须互证，拒绝或失联都中止。 */
async function approve(work){
  const {ui,check,key,session}=work,{page}=ui
  const first=await board(work,true)
  await button(first.panel,'关闭执行队列').click()
  await button(own(page,key.taskId),'查看任务').click()
  const step=own(page,key.taskId).locator('[data-work-id="'+key.stepId+'"]')
  await button(step,'查看操作').click()
  const p=panel(page)
  await p.state('write','pending')
  assert.ok((await read(page,key)).approvalId===work.write)
  await verifyTarget(ui,p,false)
  check(false)
  await p.click('仅允许本次')
  await p.state('write','succeeded')
  const receipt=await p.evidence.locator('.actionReceiptId').innerText()
  assert.match(receipt,/^实际回执 [a-f0-9]{8}$/)
  await command(ui,p,receipt)
  check(true)
  await p.click('仅允许本次')
  await p.state('command','failed')
  await p.evidence.getByText('程序已启动 · 退出码 1',{exact:true}).waitFor()
  // 原因和退出码位于回执底部。截图前滚至本人可见的失败原因，不能只凭隐藏节点断言。
  const cause=p.evidence.getByText(reason,{exact:true})
  await cause.waitFor()
  await cause.scrollIntoViewIfNeeded()
  const settled=await session
  assert.equal(settled.settled,'failed')
  assert.equal(Object.hasOwn(settled,'review'),false)
  assert.notEqual(await p.evidence.locator('.actionReceiptId').innerText(),receipt)
  await shot(work,1,1280)
  await p.click('返回任务')
  await button(page,'主会话').click()
  return settled
}

/** 在唯一新库内核查尝试、批准及依赖。失败前后的独立任务不可错绑，换版只撤下旧工作而不能改历史。 */
function inspect({app},{profile,database,key,b,done,version}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    const n=name=>db.prepare('SELECT count(*) n FROM '+name).get().n
    const jobs=db.prepare(`SELECT q.taskId,q.scope,q.step,q.state,q.attemptId,w.active,w.approvalId,w.hasAttempt,
      json_extract(q.source,'$.version') v,json_extract(q.source,'$.executor') person,
      json_array_length(q.source,'$.paths') roots,a.startedAt,a.endedAt,a.state attempt,c.state charge,
      r.attemptId IS NOT NULL AS answered FROM queue_items q JOIN org_work w ON w.scope=q.scope AND w.id=q.step
      LEFT JOIN queue_attempts a ON a.itemId=q.id AND a.id=q.attemptId
      LEFT JOIN queue_calls c ON c.attemptId=a.id AND c.taskId=q.taskId AND c.scope=q.scope
      LEFT JOIN queue_read_answers r ON r.attemptId=a.id ORDER BY q.ordinal`).all()
    // 只核对真实开发步骤的两笔许可，写入和测试不能串到第二个任务、另一步或另一回合。
    const [dev,review,other]=jobs
    if(dev.scope!==key.scopeId||dev.step!==key.stepId||dev.taskId!==key.taskId||other.taskId!==b||
      other.scope===dev.scope||review.taskId!==dev.taskId||review.scope!==dev.scope)throw Error('WRONG_TASK')
    if(!db.prepare('SELECT 1 FROM org_work_edges WHERE scope=? AND parent=? AND child=?').get(key.scopeId,key.stepId,review.step))
      throw Error('DEPENDENCY')
    const verified=db.prepare(`SELECT count(*) n FROM auth_evidence a JOIN auth_decisions d ON a.id=d.action
      WHERE a.proved=1 AND d.choice='allow' AND a.decidedAt=d.at AND a.consumedAt IS NOT NULL
      AND a.attemptId=? AND a.scope=? AND a.step=? AND a.taskId=? AND a.version=1
      AND json_extract(a.context,'$.originalOrder')=1`).get(dev.attemptId,key.scopeId,key.stepId,key.taskId).n
    if(verified!==2||n('review_versions')!==0||n('auth_actions')!==2||n('attempts')!==0)throw Error('WRONG_ACTION')
    // 每个活动后继均应保持原归属；仅确认前后替换了 A 的两个工作编号，没有新尝试或继承许可。
    if(version===2&&(jobs.length!==5||jobs.slice(3).some(row=>row.taskId!==dev.taskId||row.scope!==dev.scope||
      row.v!==2||row.approvalId||row.attemptId||row.hasAttempt||row.active!==1||row.state!=='queued')))
      throw Error('WRONG_VERSION')
    const starts=1+Number(done)
    if(n('queue_calls')!==starts||n('queue_attempts')!==starts||n('queue_read_answers')!==Number(done)||
      n('plan_versions')!==version+1||jobs.length!==version*2+1)throw Error('WRONG_COUNT')
    // 序号由原服务写入，不能把 B 在 A 失败前已结束、上次留存的答复或别项事件算作继续执行。
    const events=db.prepare(`SELECT label,attemptId FROM queue_events WHERE label IN
      ('提议回合已启动','开发测试未通过','文字核对已启动','文字核对已收件') ORDER BY seq`).all()
    if(events.some((e,i)=>e.attemptId!==(i<2?dev.attemptId:other.attemptId)))throw Error('WRONG_EVENT')
    return {events:events.map(row=>row.label),states:jobs.map(row=>[row.person,row.roots,row.state,row.active,
      row.attempt,row.charge,!!row.startedAt,!!row.endedAt,!!row.answered])}
  }finally{db.close()}
}

/** 用独立操作探针核对进程启动。探针的正常退出只记通过，失败必须同时见退出 1、固定输出和两份有序回执。 */
async function ledger({ui,check,key,b},done,version=1){
  check(true)
  assert.deepEqual(calls(ui),{写入:1,命令启动:1,命令正常退出:0})
  const actions=await facts(ui,true)
  const [write,test]=actions.动作
  assert.deepEqual(actions.动作.map(row=>[row.类型,row.状态]),[['写入','成功'],['测试','失败']])
  assert.deepEqual([actions.允许,actions.拒绝,actions.已领取,actions.回执,actions.模拟事件],[2,0,2,2,0])
  for(const row of [write,test])assert.ok(row.有回执&&row.决定>=row.申请&&row.领取>=row.决定&&row.领取<row.有效至&&
    row.启动>=row.领取&&row.结束>=row.启动)
  assert.ok(test.原写入回执及后态相符&&test.退出码===1&&test.结果===reason&&test.申请>=write.结束)
  // 对照原记录和当前工作。历史虽不在活动列表，实际失败记录与对应消耗必须继续存在。
  const result=await ui.app.evaluate(inspect,{profile:ui.profile,database:ui.database,key,b:b.taskId,done,version})
  const idle=[null,null,false,false,false],active=Number(version===1)
  const states=[['小林',1,'failed',active,'failed','ended',true,true,false],['阿宁',2,'paused',active,...idle],
    done?['小谭',0,'done',1,'done','ended',true,true,true]:['小谭',0,'queued',1,...idle]]
  if(version===2)states.push(['小桐',0,'queued',1,...idle],['阿宁',2,'queued',1,...idle])
  const events=['提议回合已启动','开发测试未通过']
  if(done)events.push('文字核对已启动','文字核对已收件')
  assert.deepEqual(result,{events,states})
  check(true)
}

/** A 明确失败后才手动核准 B 的一次文字核对。无关任务通过原卡核实题号与实际答复，主窗不重派 A。 */
async function continueOther(work){
  const {ui,b,check}=work
  const view=await board(work,false)
  await ledger(work,false)
  assert.ok(!lstatSync(join(ui.profile,'meter.jsonl'),{throwIfNoEntry:false}))
  await verify(view,b)
  check(true)
  usage(ui.profile,checks)
  await send(view,b)
  await answer(view,b)
  await view.other.getByText('已用 1 / 1 次　预留 0 次',{exact:true}).waitFor()
  await view.panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  await blocked({card:view.developer},'失败')
  await blocked({card:view.dependent},'已暂停')
  await ledger(work,true)
  await resize(ui,1024)
  await shot(work,2,1024)
  await button(view.panel,'关闭执行队列').click()
  await view.panel.waitFor({state:'hidden'})
}

/** 只核对分工本身的版号和原范围。初版页与时间线都写“已确认 · 第 1 版”，全弹窗按文字定位会触发同名拒绝。 */
async function edition(editor,key,version,latest=version){
  const phase=editor.locator('span.pill').filter({hasText:new RegExp('^已确认 · 第 '+version+' 版$')})
  await phase.waitFor()
  // 历史首版的时间线不能代替当前版，另核右栏最新版交付人与原任务的项目范围。
  assert.equal(await phase.count(),1,'T05_EDITION_COUNT')
  assert.ok(await editor.locator('.planEditor').getAttribute('data-inbox-scope')===key.scopeId,'T05_EDITION_SCOPE')
  await editor.locator('aside.planSummary').getByText('第 '+latest+' 版交付人　小林',{exact:true}).waitFor()
}

/** 新成员只做无目录的文字核对。原交付人不变，前端目录须在原分工显式移除，不能为改派顺带授权。 */
async function revise(work){
  const {ui,key}=work,{page}=ui
  await resize(ui,1280)
  await button(page,'导出服务').click()
  await button(page,'添加任职').click()
  await page.getByLabel('创建专属 Bot',{exact:true}).check()
  await page.getByLabel('专属 Bot 名称',{exact:true}).fill('小桐')
  await page.getByLabel('项目跟进',{exact:true}).check()
  await button(page,'确认任职').click()
  await button(page,'联系小桐').waitFor()
  await button(page,'主会话').click()
  const card=own(page,key.taskId)
  await button(card,'查看分工').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true}),field=name=>editor.getByLabel(name,{exact:true})
  await edition(editor,key,1)
  await button(editor,'提出变更').click()
  // 原模板确有一个授权目录。新成员必须在零目录上限内，只收到本人核对的新输入。
  assert.ok(await field('步骤1目录前端').isChecked())
  await field('步骤1目录前端').uncheck()
  await field('步骤1执行者').selectOption({label:'小桐'})
  assert.equal(await field('步骤1目录前端').count(),0)
  await field('步骤1输入').fill('仅核对虚构空房时电话的位置，不操作文件。')
  await button(editor,'核对分工').click()
  await button(editor,'确认变更').waitFor()
  const body=editor.locator('.planEditor > div.choices')
  const diff=await body.locator('.planGroup').first().innerText()
  assert.ok(diff.includes('执行者 小林 → 小桐')&&diff.includes('目录或来源版本')&&diff.includes('影响范围'))
  assert.equal(await body.locator('section.reviewBox').filter({hasText:'受影响'}).count(),2)
  await body.locator('section.reviewBox').first().getByText('目录　无',{exact:true}).waitFor()
  await ledger(work,true)
  await shot(work,3,1280)
  await button(editor,'确认变更').click()
  await editor.waitFor({state:'hidden'})
  await button(card,'查看分工').click()
  await edition(editor,key,2)
  await button(editor,'查看历史').click()
  await field('已确认版本').selectOption('1')
  await edition(editor,key,1,2)
  for(const name of ['确认分工','确认变更','提出变更'])assert.equal(await button(editor,name).count(),0)
  await button(editor,'关闭任务分工').click()
  await ledger(work,true,2)
}

/** 预检同名或超时都曾只留下“中止”。保留原调用栈中的脚本坐标，禁止界面文字、标题和路径进入失败证据。 */
function diagnose(error,phase){
  const duplicate=String(error?.message).includes('strict mode violation')
  const category=duplicate?'DUPLICATE':error?.name==='TimeoutError'?'TIMEOUT':error?.name==='AssertionError'?'ASSERT':'UNKNOWN'
  const clean=Error('T05_'+phase+'_'+category)
  if(category==='TIMEOUT'||category==='ASSERT')clean.name=error.name
  // 仅接受脚本文件的原始行列。上层仍按它的白名单记录第一个位置，不改用重新抛错的位置。
  const frames=String(error?.stack).split('\n').flatMap(line=>{
    const frame=/^\s*at .*[\\/]scripts[\\/]([a-z0-9-]+\.mjs:\d+:\d+)\)?\s*$/.exec(line)
    return frame?['    at '+frame[1]]:[]
  })
  clean.stack=[clean.name+': '+clean.message,...frames].join('\n')
  return clean
}

/** 实装只接原手动控制器，目录预检只接本批合成提议及 B 专用环回。失败原地停止，不开第二窗、不切换或补发。 */
export async function failDesk({launch,control,stage}){
  const runtime=process.env.BANDI_CODEX_RUNTIME
  assert.ok(process.env.BANDI_WIN_ACCEPTANCE===stage&&process.env.BANDI_W20_CANDIDATE==='1')
  assert.ok(runtime&&runtime!=='{}'&&!offlineRuntime(runtime)&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(tmpdir())))
  const local=/^bandi-w20-loop-[a-z0-9_]{8}$/.test(basename(JSON.parse(runtime).home))
  if(stage==='stage')assert.ok(!control&&local)
  else assert.ok(stage==='installed'&&control&&!local)
  for(const name of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(tmpdir(),name),{throwIfNoEntry:false}))
  const output=join(tmpdir(),'shots')
  mkdirSync(output)
  const initial=await launch({mode:'desk',runtime,deskProject:true}),watch=watchMainWindow(initial)
  let receipt,phase='CHECK'
  try{
    const ui=await attach(initial,1440),check=await protect(ui,output)
    ui.page.setDefaultTimeout(15000)
    const session=ui.project.run(stage==='stage'?isolated(initial.build):control,initial.build)
    session.catch(()=>{})
    const work={ui,session,check,output,b:prompts(false)[2]}
    // 固定阶段码只说明已进入哪项核对，失败一律终止，不在同库重新审批或发送。
    phase='SELECT'
    await start(work)
    phase='WAIT'
    await independent(work)
    await resize(ui,1280)
    phase='APPROVE'
    const result=await approve(work)
    phase='OTHER'
    await continueOther(work)
    phase='CHANGE'
    await revise(work)
    phase='CHECK'
    // 开发用量由原提议控制器单列。这里仅读 B 的四次核验与唯一一次本题，不收集题号、原答复及目录。
    check(true)
    assert.deepEqual([...initial.errors,...ui.errors],[])
    assert.deepEqual(readdirSync(output).sort(),[...images].sort())
    watch.check()
    const ledgerB=usage(ui.profile,[...checks,'ask'])
    const report={操作:'脚本代点',开发:'测试失败',写入:1,命令启动:1,退出码:1,审批:2,已用额度:1,
      依赖复核:'已暂停',复核调用:0,无关任务:'已完成',等待名额:true,最终占用:0,自动补发:0,模拟事件:0,
      新增任职:1,新增目录:0,确认版本:2,旧许可复用:0,新版执行:0,截图:ui.files}
    // 预检阶段不能将合成进度和 Token 作为实传数值，环回收件数另由外层独立收尾复核。
    receipt=stage==='stage'?{...report,来源:'本机合成提议与独立步骤环回',外发:0,环回收件:ledgerB.length}:
      {...result,report:{...report,实传:ledgerB}}
    safeJson(receipt)
  }catch(error){
    throw diagnose(error,phase)
  }finally{
    watch.end()
    initial.project.close()
    await finishFiles(initial)
  }
  confirmTrialExit(initial.child)
  return receipt
}

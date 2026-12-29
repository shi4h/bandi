import assert from 'node:assert/strict'
import {lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {button} from './home-check.mjs'
import {openTaskDraft} from './queue-setup.mjs'
import {pickParent} from './w20-picker.mjs'
import {nativeParents} from './w20-roots-native.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {resize} from './win-window.mjs'

const project='A 商城',owner='小林',added='小舟'
const goal=project+'核对虚构表头',title='核对表头',folders=['前端','服务']

/** 只取当前控制器给出的固定原件身份，不进入其他工作区或读取任何目录正文。 */
function identity(file,regular=false){
  const info=lstatSync(file,{bigint:true})
  assert.ok(info.ino>0n&&realpathSync.native(file)===file&&(regular?info.isFile()&&info.nlink===1n:info.isDirectory()))
  return [info.dev,info.ino,info.birthtimeNs].join('/')
}

/** 固定本次桌面控制器刚创建的空库及两处虚构根。入口按用户区、应用位置和样本逐次复核，禁止同名替代。 */
async function bind(ui,output){
  const {root,profile,database,sample,app,page,folder}=ui
  const parent=realpathSync.native(tmpdir())
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&['installed','stage'].includes(process.env.BANDI_WIN_ACCEPTANCE))
  // 工作区只认控制器这次签发的直属根，拒绝包装成同名目录的其他用户区。
  assert.ok(dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root)))
  assert.ok(profile===join(root,'profile')&&sample===join(root,'商城研发')&&database===join(profile,'bandi-p3-review.sqlite'))
  assert.ok(output===join(parent,'shots'))
  // 和实际系统父框共用同一个准入条件。只查询虚构父目录和两处指定子目录，不自动选入其他工作树。
  const allowed=nativeParents(ui),selected=folders.map(name=>join(sample,name))
  const stamps=()=>[identity(root),identity(profile),identity(database,true),identity(output),identity(sample),
    ...selected.map(path=>identity(path)),identity(join(parent,'workspace-w20.json'),true),identity(join(parent,'.w20-created'))]
  const original=stamps()
  // 先排除重解析点和别名，再核对本批独占的证据目录为空。
  assert.equal(readdirSync(output).length,0)
  assert.ok(await app.evaluate(({app},scope)=>app.isPackaged&&app.getPath('userData')===scope.profile&&
    app.getPath('sessionData')===scope.profile&&app.getAppPath()===scope.folder,{profile,folder}))
  // 选框完毕和每次读账前重验同窗和目录身份，外发计量一旦出现即终止。
  return ()=>{
    assert.ok(app.windows().length===1&&app.windows()[0]===page&&ui.errors.length===0)
    assert.ok(allowed(sample)&&selected.every(path=>allowed(path)))
    assert.ok(!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
    assert.deepEqual(stamps(),original)
  }
}

/** 在实际主进程以内存核对任职、选择、批准与入队原件，返回有限计数和供同版比较的指纹，不带路径或任务号。 */
function audit({app},{profile,database,sample,project,owner,added,goal,title,task}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  // 只读事务保证任职、任务、版本和队列看到同一时点，关闭连接即释放快照。
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
  const eq=process.getBuiltinModule('node:util').isDeepStrictEqual
  try{
    db.exec('BEGIN')
    // 只认本轮桌面评审库，错误应用标识或结构版本不能以空库重试。
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    // 不执行任何提议、模拟回报、问答或动作。初始库还须没有项目、目录、任务或草案。
    for(const table of ['auth_actions','queue_attempts','queue_calls','plan_sample_attempts','attempts','task_runs',
      'organization_answers','chat_history','queue_budgets'])if(count(table))throw Error('UNEXPECTED_ACTIVITY')
    const scopes=db.prepare("SELECT id,name,leadId FROM org_scopes WHERE kind='project'").all()
    // 首次读账只允许个人默认范围，未选父目录前不应有任何已登记资源。
    if(!scopes.length){
      if(task||['org_resources','org_grants','plan_versions','plan_drafts','lead_tasks','org_work','queue_items'].some(count))
        throw Error('NOT_EMPTY')
      return null
    }
    // 新旧任职都必须绑定项目自己的专属 Bot，不能拿公共身份的同名记录代替。
    if(scopes.length!==1||scopes[0].name!==project||count('org_scopes')!==2)throw Error('WRONG_PROJECT')
    const {id,leadId}=scopes[0]
    const people=db.prepare(`SELECT p.id,p.permission,b.name FROM org_posts p JOIN org_bots b ON p.botId=b.id
      WHERE p.scope=? AND p.active=1 AND b.home=p.scope`).all(id)
    const lead=people.find(p=>p.name===owner),next=people.find(p=>p.name===added)
    // 允许新成员接手执行，原交付负责人不得随之更换。
    if(lead?.id!==leadId||people.length!==(next?2:1))throw Error('WRONG_POST')
    // 目录归属必须来自本批两份登记；授权和分工分别核实，不能从项目有目录推断全员可用。
    const resources=db.prepare("SELECT id,json_extract(catalog,'$.candidate.path') path FROM org_resources WHERE scope=? AND active=1").all(id)
    const paths=['前端','服务'].map(name=>join(sample,name))
    if(resources.length!==2||paths.some(path=>!resources.some(row=>row.path===path)))throw Error('WRONG_FOLDERS')
    // 将授权映射到固定序位，未知目录保留异常序位，重复或越权授权不能被去重掩盖。
    const grants=db.prepare('SELECT resource FROM org_grants WHERE scope=? AND postId=?')
    const indexes=ids=>ids.map(key=>paths.indexOf(resources.find(r=>r.id===key)?.path)).sort()
    const access=person=>indexes(grants.all(id,person.id).map(row=>row.resource))
    if(!eq(access(lead),[0]))throw Error('WRONG_OWNER')
    // 同一任务每版只有一次确认事件和一份交付登记，关联缺失或额外登记均拒收。
    const versions=db.prepare(`SELECT v.version,v.review,v.mapping,v.requestId,v.draftId,e.kind FROM plan_versions v
      JOIN lead_tasks t USING(scope,taskId,version) JOIN plan_events e USING(scope,taskId,version,draftId,requestId)
      WHERE v.scope=? AND v.taskId=? AND t.deliveryId=? AND t.title=? ORDER BY v.version`).all(id,task,leadId,goal)
    if(['plan_versions','lead_tasks','org_work','queue_items','plan_events'].some(table=>count(table)!==versions.length))
      throw Error('EXTRA_ITEM')
    // 每一版保持同一逻辑步骤，新版必须分配不同的实际工作号。旧版只能留作暂停归档，不能带审批或在途尝试。
    const items=db.prepare(`SELECT w.active,w.state,q.source,q.id FROM org_work w JOIN queue_items q
      ON w.scope=q.scope AND w.id=q.step WHERE w.scope=? AND w.id=? AND q.taskId=? AND w.postId=? AND w.approvalId IS NULL
      AND w.hasAttempt=0 AND q.attemptId IS NULL AND q.armed=0`)
    const records=[],keys=new Set(),steps=new Set()
    // 在同一逻辑键上改派，避免把另造一步误记为原步骤扩大范围。
    for(const [i,row] of versions.entries()){
      const {snapshot,affected}=JSON.parse(row.review),[step]=snapshot.form.steps
      const actor=i?next:lead,chosen=i?[0,1]:[0],ids=new Map(JSON.parse(row.mapping))
      if(!actor||row.version!==i+1||row.kind!==(i?'included':'initial')||ids.size!==1||snapshot.form.steps.length!==1||
        step.title!==title||step.postId!==actor.id||!eq(indexes(step.resourceIds),chosen))throw Error('WRONG_STEP')
      // 仅本版工作可等待执行，历史版本若仍有效会留下两个可启动入口。
      const stepId=ids.get(step.key),item=items.get(id,stepId,task,actor.id)
      const expected=i===versions.length-1?[1,'waiting']:[0,'paused']
      if(!item||!eq([item.active,item.state],expected)||i&&!eq(affected,[step.key]))throw Error('WRONG_RETIREMENT')
      // 原队列来源和原权限逐一核对，新增任职不能篡改上一版的目录输入。
      const source=JSON.parse(item.source)
      if(source.scope!==id||source.taskId!==task||source.step!==stepId||source.postId!==actor.id||
        source.version!==row.version||source.permission!==actor.permission||source.engine!=='Codex'||
        !eq(source.paths.map(path=>paths.indexOf(path)).sort(),chosen))throw Error('WRONG_SOURCE')
      // 摘要不纳入预期会变的暂停状态，保留原核对内容和真实排队来源供重载时逐版比对。
      keys.add(step.key)
      steps.add(stepId)
      records.push(process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify([row,item.source,item.id])).digest('hex'))
    }
    // 历史映射不得复用已被替换的工作编号。
    if(steps.size!==versions.length||keys.size>1)throw Error('WORK_REUSED')
    return {records,access:next?access(next):null}
  }finally{db.close()}
}

/** 分阶段核对本次新任职授权和已确认版本的数量。核对或手工改稿时不能改写旧版，也不能提前使新范围生效。 */
async function inspect(work,versions,access){
  const {ui:{app,profile,database,sample},task=''}=work
  work.check()
  const result=await app.evaluate(audit,{profile,database,sample,project,owner,added,goal,title,task})
  if(versions===null)return assert.equal(result,null)
  // 授权先于改派生效，不能以授予目录权限推定任务已经变更。
  assert.deepEqual(result.access,access)
  assert.equal(result.records.length,versions)
  if(work.first)assert.ok(work.first===result.records[0])
  if(versions===1)work.first=result.records[0]
  // 先记下确认后的第二版，随后用同一记录排除重载时的补建或重算。
  if(versions===2){
    if(work.second)assert.ok(work.second===result.records[1])
    work.second=result.records[1]
  }
}

/** 弹窗保留执行人、目录名称和版本差异。所有真实路径、任务号、回执号及其他视图均须遮蔽。 */
async function shot(work,label,width){
  const {ui:{page,root},ui,task,files,output}=work
  await resize(ui,width)
  work.check()
  // 窗口截取前检查关键区域可见，遇到横向裁切不保留图证。
  assert.equal(await page.locator('dialog[open]').count(),1)
  assert.ok(await page.evaluate(w=>innerWidth===w&&innerHeight===900&&[document.documentElement,
    ...document.querySelectorAll('dialog[open],dialog[open] .choices')].every(el=>el.scrollWidth<=el.clientWidth+1),width))
  const mask=[page.getByText(root),page.locator('.orgPick .small,.source>small,.planSummary small,span[title]')]
  let text=(await page.locator('body').innerText()).replaceAll(root,'')
  // 任务卡可能同时显示完整号和短号，屏蔽二者但保留任务主题。
  if(task){
    mask.push(page.getByText(task),page.getByText(task.slice(0,8),{exact:true}))
    text=text.replaceAll(task,'任务')
  }
  safeJson(text.replaceAll('\\','/'))
  // 系统置顶对话框可能绘在截图遮罩以上，路径所在行还需在对话框内独立遮蔽。
  const style='dialog[open] .orgPick .small,dialog[open] .planSummary small,dialog[open] .source>small{color:transparent!important;background:#d9dbe6!important}'
  const bytes=await page.screenshot({scale:'css',maskColor:'#d9dbe6',mask,style})
  const name='T05-'+label+'-'+width+'.png',path=join(output,name)
  // 只写本批新文件，落图后再次核对实际像素与目标档位。
  work.check()
  writeFileSync(path,bytes,{flag:'wx'})
  checkImage(path,width)
  files.push(name)
}

/** 让受控原生选框只确认本批虚构父目录。先核实四个候选原本均未勾选，再明确关联需要比较的两处。 */
async function projectSetup(work){
  const {ui}=work,{page,click,field,sample}=ui
  await resize(ui,1440)
  await click('AI 组织')
  await click('新建项目')
  // 专属 Bot 与项目同时创建，保留默认引擎，不切换到个人或公共身份。
  await field('项目名称').fill(project)
  await field('专属 Bot 名称').fill(owner)
  const panel=page.getByRole('dialog',{name:'新建项目',exact:true})
  work.check()
  await pickParent(ui,()=>button(panel,'选择父目录').click())
  // 候选名不构成授权，框内展示路径必须与本批对应项一致。
  for(const name of [...folders,'复核','小程序']){
    const entry=panel.getByLabel(name,{exact:true})
    await entry.waitFor()
    assert.ok(!await entry.isChecked())
    assert.ok(await entry.evaluate((node,path)=>node.closest('label')?.querySelector('.small')?.textContent===path,join(sample,name)))
  }
  // 关联不是执行授权，预览数量仅证明后续能选择这两份目录。
  work.check()
  for(const name of folders)await field(name).check()
  await button(panel,'预览目录').click()
  await panel.getByText('已预览 2 个目录',{exact:true}).waitFor()
  // 只有项目创建成功并进入本页，才允许为原负责人配置授权。
  await button(panel,'创建并进入').click()
  await button(page,'更换负责人').waitFor()
}

/** 任职与授权是两个不同决定。新任职必须从空选择开始，点保存前还应没有任何该任职的目录授权。 */
async function configure(work,member){
  const {ui:{page,click,sample}}=work
  await click('配置'+member)
  const config=page.getByRole('dialog',{name:'配置任职',exact:true})
  // 任职配置以完整路径区分同名目录，不能复用上一人的默认勾选。
  await config.waitFor()
  const entry=name=>config.getByLabel(join(sample,name),{exact:true})
  assert.equal(await config.locator('.orgPick input').count(),2)
  for(const name of folders)assert.ok(!await entry(name).isChecked())
  await entry('前端').check()
  // 新增任职的界面选中状态应与提交之前的空授权记录形成对照。
  if(member===added){
    await entry('服务').check()
    await inspect(work,1,[])
    await shot(work,'新任职待授权',1280)
  }else assert.ok(!await entry('服务').isChecked())
  // 待原生保存回执关闭弹窗后，才能读取授权结果。
  await button(config,'确认保存').click()
  await config.waitFor({state:'hidden'})
  if(member===added)await inspect(work,1,[0,1])
}

/** 每次只核对当前版本的步骤实物，历史查看和确认按钮分开。变更后既要展示新任职，也要显示两份目录的差异。 */
async function snapshot(editor,expanded){
  const body=editor.locator('.planEditor .choices').first()
  const step=body.locator('.reviewBox')
  await step.getByText('步骤 1 · '+title,{exact:true}).waitFor()
  assert.equal(await step.count(),1)
  // 在本步区域核对实际范围，避免从旁侧历史记录误取旧目录。
  const text=await step.innerText()
  assert.ok(text.includes(expanded?added:owner)&&text.includes('前端 · ')&&text.includes('服务 · ')===expanded)
  if(!expanded)return
  const diff=await body.locator('.planGroup').first().innerText()
  // 变更摘要应分别解释人员和目录差异，不能只显示调整后的结果。
  assert.ok(diff.includes('执行者 '+owner+' → '+added)&&diff.includes('影响范围')&&diff.includes('目录或来源版本'))
  const [before,after]=diff.split('目录或来源版本')[1].split('→')
  assert.ok(before.includes('前端')&&!before.includes('服务')&&after.includes('前端')&&after.includes('服务'))
}

/** 通过原拆单入口确认本人首版，只准原负责人使用前端。没有分工确认前核实真实库内没有工作或审批。 */
async function initial(work){
  const {editor,ui:{page,click}}=work
  await click('主会话')
  await button(page,'拆分任务').waitFor()
  // 这条任务仅用于本机确认分工，原草稿不能经普通提问发送。
  await openTaskDraft(page,{scope:project,title:goal})
  const field=name=>editor.getByLabel(name,{exact:true})
  await field('验收条件').fill('仅核对虚构表头，不执行命令')
  await field('步骤1名称').fill(title)
  await field('步骤1输入').fill('仅核对虚构说明')
  // 服务目录已经关联项目，未授予原执行人时仍应完全不可选。
  assert.equal(await field('步骤1执行者').locator('option:checked').innerText(),owner)
  assert.equal(await field('步骤1目录服务').count(),0)
  await field('步骤1目录前端').check()
  await button(editor,'核对分工').click()
  await button(editor,'确认分工').waitFor()
  // 核对预览不等于已确认，确认前的空队列也需要留证。
  await snapshot(editor,false)
  await inspect(work,0,null)
  await shot(work,'原版单目录',1440)
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  // 从本人刚确认的卡片绑定任务号，后续操作不再按标题查找。
  const card=page.locator('[data-task-id]').filter({hasText:goal})
  await button(card,'查看分工').waitFor()
  work.task=await card.getAttribute('data-task-id')
  assert.ok(work.task)
  await inspect(work,1,null)
}

/** 新增专属任职和授予范围后，旧卡仍是第一版。如仅增权就自动改派，应在新方案提交之前被检查发现。 */
async function appoint(work){
  const {ui:{page,click,field}}=work
  await click(project)
  await click('添加任职')
  // 创建新的专属 Bot，只手工补足这一步所需能力，不复制旧任职的目录。
  await field('创建专属 Bot').check()
  await field('专属 Bot 名称').fill(added)
  await field('项目跟进').check()
  await click('确认任职')
  // 先查任职初始授权，避免保存配置后无法分辨默认获权与主动授予。
  await button(page,'联系'+added).waitFor()
  await inspect(work,1,[])
  await configure(work,added)
  await click('主会话')
  await button(page,'拆分任务').waitFor()
}

/** 始终从本次同一任务号进入分工。操作一次调整后再比较，确认之前保留原工作，只有点击后才允许切换版本。 */
async function revise(work){
  const {ui:{page},editor,task}=work
  const card=page.locator('[data-task-id="'+task+'"]')
  await button(card,'查看分工').click()
  await snapshot(editor,false)
  // 确定当前版仍是旧范围后才提出变更，切换执行人是独立操作。
  await button(editor,'提出变更').click()
  const field=name=>editor.getByLabel(name,{exact:true})
  assert.equal(await field('步骤1目录服务').count(),0)
  await field('步骤1执行者').selectOption({label:added})
  // 改派不应勾选新目录，必须由本次操作显式加入。
  assert.ok(!await field('步骤1目录服务').isChecked())
  await field('步骤1目录前端').check()
  await field('步骤1目录服务').check()
  await button(editor,'核对分工').click()
  await button(editor,'确认变更').waitFor()
  // 确认旧工作仍能与首版对应，再提交本次界面展示的差异。
  await snapshot(editor,true)
  await inspect(work,1,[0,1])
  await shot(work,'改派与扩目录',1280)
  await button(editor,'确认变更').click()
  await editor.waitFor({state:'hidden'})
  // 等待回执回到同一张卡，再核实旧版失效和新版等待。
  await button(card,'查看分工').waitFor()
  await inspect(work,2,[0,1])
}

/** 原窗重载只回看已确认版本。旧版仍能解释当初授权，但不能以旧版继续变更或确认。 */
async function history(work){
  const {ui:{page,click},editor,task}=work
  await page.reload()
  await click('主会话')
  await button(page.locator('[data-task-id="'+task+'"]'),'查看分工').click()
  // 既查当前版本号，也查实际展示的执行人和范围，避免仅版号更新。
  await editor.getByText('已确认 · 第 2 版',{exact:true}).waitFor()
  await snapshot(editor,true)
  await shot(work,'重载核对新版',1024)
  await button(editor,'查看历史').click()
  // 只能有一次确认和一次调整，不接受重载造成的额外版本。
  const choice=editor.getByLabel('已确认版本',{exact:true})
  assert.deepEqual(await choice.locator('option').allInnerTexts(),['第 2 版','第 1 版'])
  await choice.selectOption('1')
  await snapshot(editor,false)
  // 旧版仅供回看，不得出现提交或续用旧核对结果的入口。
  for(const name of ['确认变更','确认分工','提出变更'])assert.equal(await button(editor,name).count(),0)
  await button(editor,'返回当前版本').click()
  await snapshot(editor,true)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  // 结束后再次比对两份原记录，排除只读动作触发新回执。
  await inspect(work,2,[0,1])
}

/** 仅接收控制器本批独占的同版单窗。零引擎、无模拟、无操作审批，不能据此推断在途或既有审批的处置。 */
export async function run({ui,output}){
  const {page}=ui,editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  const work={ui,output,editor,files:[],check:await bind(ui,output)}
  await inspect(work,null)
  // 首版只选择一处目录，待旧授权明确后再增加独立任职和另一处目录。
  await projectSetup(work)
  await configure(work,owner)
  await initial(work)
  await appoint(work)
  await revise(work)
  // 回看完成后联查截图清单，缺件或夹带其他试验图片均不归档。
  await history(work)
  assert.deepEqual(readdirSync(output).sort(),[...work.files].sort())
  return {场景:'T05',原生父目录:1,新增任职:1,新任职默认目录:0,原执行目录:1,新执行目录:2,原版:1,新版:2,
    确认前原版不变:true,旧步骤失效:true,原任务不变:true,重载一致:true,执行尝试:0,操作审批:0,外发:0,截图:work.files}
}

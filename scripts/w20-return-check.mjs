import assert from 'node:assert/strict'
import {lstatSync,mkdirSync,readdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {prior,snapshot} from './auth-proof.mjs'
import {attach,locate,panel,read} from './auth-window.mjs'
import {finishFiles,selectCheckout} from './file-window.mjs'
import {button} from './home-check.mjs'
import {verifyTarget} from './project-window.mjs'
import {validAt,verifyVisit} from './w20-brief-live.mjs'
import {chooseProject} from './w20-delivery-select.mjs'
import {isolated} from './w20-desk-exercise.mjs'
import {expected,identity} from './w20-project-originals.mjs'
import {offlineRuntime} from './w20-roles.mjs'
import {bind} from './w20-transfer.mjs'
import {visitShots} from './w20-visit-proof.mjs'
import {verifiedFolder} from './win-accept-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {watchMainWindow,confirmTrialExit} from './win-window.mjs'

const stages=['总览','同项目','成员','负责人','目录返回','换任','重入']
const name='导出服务'
const images=visitShots['w20-visit'].split(' ').map(label=>label+'.png')

/** 每次明确进入都要使旧查看号失效。同窗打开文件再返回没有切换项目身份，只有这一步应保持原核对号。 */
export function visitTrail(history,stage){
  const last=history.length-1
  assert.ok(last>=0&&last<stages.length&&stages[last]===stage)
  // 首次打开时还没有第二份印记可供比较。任何一项格式不全都须立刻退出，不再切换入口。
  const first=history[0]
  assert.ok(first&&equal(Object.keys(first).sort(),['approvalId','stamp']))
  assert.ok(typeof first.approvalId==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(first.approvalId))
  assert.ok(typeof first.stamp==='string'&&/^[a-f0-9]{64}$/.test(first.stamp))
  const seen=new Set()
  for(const [i,row] of history.entries()){
    if(i===4){
      assert.ok(equal(row,history[i-1]))
      continue
    }
    // 授权对象唯一，申请编号不可变，旧页印记即使隔了两次合法访问也不能重新出现。
    if(i)verifyVisit(history[0],row)
    assert.ok(!seen.has(row.stamp))
    seen.add(row.stamp)
  }
}

/** 限本次新根和虚构双仓。只读对照已知短样本，不跟随重定向，不从同名目录或另一数据库恢复。 */
export async function guard(ui,output,watch){
  const {root,profile,sample,paths,app,folder}=ui
  assert.ok(ui.projectDelivery&&ui.project&&ui.git&&folder===verifiedFolder(app,root))
  assert.ok(sample===join(root,'商城研发')&&paths.template===join(sample,'前端','导出模板.csv'))
  assert.ok(paths.agreement===join(sample,'服务','字段约定.csv'))
  const protectedWindow=await bind(ui,output)
  const dirs=[tmpdir(),sample,join(sample,'前端'),join(sample,'服务')]
  const anchors=dirs.map(dir=>identity(dir))
  const first=identity(paths.template,true),second=identity(paths.agreement,true)
  // 二次核验不读取旧路径或遍历资料根。预检出现额外窗口、问答或补样即拒绝。
  return ()=>{
    protectedWindow()
    watch.check()
    assert.ok(equal(anchors,dirs.map(dir=>identity(dir))))
    expected(paths.template,prior,first)
    expected(paths.agreement,'姓名,房间,电话\n',second)
    assert.ok(!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
  }
}

/** 在经核实的当前主进程定位唯一原申请。换任只允许改变跟进者，交付人、申请人、工作号和原工作归属均须保留。 */
function observe({app},{profile,database,key,changed,denied,approvalId}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))
    throw Error('WRONG_SCOPE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
  const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('WRONG_DATABASE')
    const {scopeId,taskId,version,stepId}=key
    const row=db.prepare(`SELECT a.id,a.attemptId,a.basis,a.createdAt,a.expiresAt,t.deliveryId,w.postId,
      s.leadRevision,l.name,a.state,a.decidedAt FROM auth_actions a
      JOIN org_scopes s ON s.id=a.scope AND s.kind='project' AND s.name='导出服务'
      JOIN org_lead_terms l ON l.scope=s.id AND l.leadRevision=s.leadRevision AND l.postId=s.leadId AND l.endedAt IS NULL
      JOIN lead_tasks t ON t.scope=a.scope AND t.taskId=a.taskId AND t.version=a.version AND t.deliveryName='小林'
      JOIN org_work w ON w.scope=a.scope AND w.id=a.step AND w.postId=t.deliveryId AND w.active=1
      JOIN queue_items q ON q.scope=a.scope AND q.taskId=a.taskId AND q.step=a.step AND q.attemptId=a.attemptId
      JOIN queue_attempts x ON x.id=a.attemptId AND x.itemId=q.id AND x.startedAt IS NOT NULL
      WHERE a.scope=? AND a.taskId=? AND a.version=? AND a.step=? AND a.consumedAt IS NULL AND a.originalId IS NULL
        AND json_extract(a.spec,'$.kind')='write'`).get(scopeId,taskId,version,stepId)
    if(version!==1||row?.id!==approvalId||row.state!==(denied?'denied':'pending')||!!row.decidedAt!==denied||
      row.leadRevision!==(changed?2:1)||row.name!==(changed?'阿宁':'小林'))throw Error('WRONG_OWNER')
    // 只认原线程、回合与队列互相匹配的同一次尝试。失联和超时不算作明确停止，拒绝前也不能已有领取或结算。
    const state=db.prepare(`SELECT x.state attempt,x.endedAt,q.state item,c.state call,w.approvalId
      FROM queue_attempts x JOIN queue_items q ON x.itemId=q.id AND x.id=q.attemptId
      JOIN queue_calls c ON c.attemptId=x.id AND c.scope=q.scope AND c.taskId=q.taskId
      JOIN org_work w ON w.scope=q.scope AND w.id=q.step AND w.active=1
      JOIN plan_sample_attempts p ON p.attemptId=x.id AND p.scope=q.scope AND p.taskId=q.taskId AND p.step=q.step
        AND p.version=? AND p.threadId=x.threadId AND p.turnId=x.turnId WHERE x.id=?`).get(version,row.attemptId)
    if(denied?state?.attempt!=='stopped'||state.item!=='stopped'||state.call!=='ended'||!state.endedAt:
      state?.attempt!=='running'||state.item!=='running'||state.call!=='started'||state.endedAt||state.approvalId!==row.id)
      throw Error('WRONG_SETTLEMENT')
    // 所有读操作都不得领取、产生第二个申请或签发另一份审批。最后仅接受一次明确拒绝。
    if(['auth_actions','queue_attempts','queue_calls','plan_versions','lead_tasks','review_tasks','plan_sample_attempts'].some(n=>count(n)!==1)||
      ['auth_results','review_versions','organization_answers','attempts','chat_history','task_runs','personal_memory'].some(count)||
      count('auth_decisions')!==Number(denied)||count('org_lead_terms')!==row.leadRevision||
      count('org_work')!==2||count('queue_items')!==2)throw Error('EXTRA_ACTION')
    if(denied&&!db.prepare("SELECT 1 FROM auth_decisions WHERE action=? AND choice='deny'").get(row.id))
      throw Error('NO_DENIAL')
    // 只回传同批进程内比较的摘要，不返回路径、历史正文或业务标识。
    const fields=[row.id,row.attemptId,row.basis,row.createdAt,row.expiresAt,row.deliveryId,row.postId]
    return process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(fields)).digest('hex')
  }finally{db.close()}
}

/** 在受控原件、写入与命令计数以及业务账本三个层面核对状态。拒绝时间须仍在原申请有效期内。 */
async function inspect(work,denied=false){
  const {ui,history,key,check}=work
  check()
  const ledger=await snapshot(ui,prior,0,0,true)
  assert.deepEqual(ledger.动作.map(row=>[row.类型,row.状态]),[['写入',denied?'已拒绝':'待授权']])
  assert.deepEqual([ledger.允许,ledger.拒绝,ledger.已领取,ledger.回执],[0,Number(denied),0,0])
  validAt(ledger.动作[0],denied)
  const proof=await ui.app.evaluate(observe,{profile:ui.profile,database:ui.database,key,
    changed:history.length>=6,denied,approvalId:history[0].approvalId})
  if(work.proof)assert.ok(work.proof===proof)
  else work.proof=proof
  check()
}

/** 经首启原生入口核对双仓申请。握手由上层分开限定，本方法不能添加任何写入、命令或独立复核许可。 */
async function start(work){
  const {ui:{page,project},session,check}=work
  check()
  await chooseProject(page)
  await button(page,'核对虚构项目').click()
  const dialog=page.getByRole('dialog',{name:'虚构项目核对',exact:true})
  const text=await dialog.innerText()
  assert.ok(!text.includes('本机另验原列序')&&text.includes('本工作区保留本轮记录'))
  for(const marker of ['小林 · Codex · 本机已选第三方中转','原表头　姓名、电话、房间','约定顺序　姓名、房间、电话',
    '不发送目录、备注和历史','原生只读，写入和测试另行决定','HTTP 明文'])assert.ok(text.includes(marker))
  check()
  await button(dialog,'仅发送本题').click()
  const id=await Promise.race([project.offered,session.then(()=>{throw Error('NO_OFFER')})])
  assert.ok(/^W17-[0-9a-f]{16}$/.test(id))
  await dialog.waitFor({state:'hidden'})
  // 只从总览取得目标，不能凭名称拼装审批号或默认查找最新申请。
  const {key}=await locate(work.ui)
  work.key=key
  work.card=page.locator('main [data-task-id="'+key.taskId+'"]')
  work.step=work.card.locator('[data-work-id="'+key.stepId+'"]')
}

/** 本人可见的原操作入口必须可开，同时核对真实路径、版本与待写差异。最后一次以外仅退出，不代替业务决定。 */
async function open(work,stage){
  const {ui,ui:{page},step,key,history}=work
  work.check()
  await button(step,'查看操作').waitFor()
  assert.ok(await step.getAttribute('data-inbox-scope')===key.scopeId&&await step.getAttribute('data-inbox-revision')==='1')
  assert.ok((await step.innerText()).includes('待授权'))
  const current=panel(page)
  await button(step,'查看操作').click()
  await current.state('write','pending')
  await verifyTarget(ui,current,false)
  history.push(await read(page,key))
  visitTrail(history,stage)
  await inspect(work)
  // 只有最后一次完整核对才允许明确拒绝，所有旧查看号只比较，不调用决定接口。
  if(stage==='重入')return current
  await current.click('返回任务')
  await current.dialog.waitFor({state:'hidden'})
}

/** 同项目重选、成员切换和再次选择项目负责人各走独立页面路径。文件页只看本次前端目录，返回保持当前项目。 */
async function switchViews(work){
  const {ui:{page,field},key}=work
  const select=button(page.locator('nav.side'),name)
  assert.ok(await select.getAttribute('data-scope-id')===key.scopeId)
  await select.click()
  const lead=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await lead.getByRole('heading',{name:'小林 · '+name,exact:true}).waitFor()
  await open(work,'同项目')
  await button(page,'联系阿宁').click()
  const member=page.getByRole('region',{name:'成员对话',exact:true})
  await member.getByRole('heading',{name:'阿宁 · '+name,exact:true}).waitFor()
  await open(work,'成员')
  await button(page,'进入负责人对话').click()
  await lead.getByRole('heading',{name:'小林 · '+name,exact:true}).waitFor()
  await open(work,'负责人')
  // 原视图主动展开目录不等于另一负责人重新授权。确保有实际目录内容后再回原步骤，不打开终端或执行命令。
  await button(page,'文件与终端').click()
  await field('当前目录').waitFor()
  assert.equal(await field('当前目录').inputValue(),'')
  await selectCheckout(page,'前端')
  await button(page,'返回项目').click()
  await open(work,'目录返回')
}

/** 两图必须分别展示换任后的原工作卡、重入时仍可按原件核对的待批框。只遮蔽身份、目录、输入与原件摘要。 */
async function capture({ui,check,output,card,step},index){
  const {page,root,files}=ui
  check()
  assert.equal(files.length,index)
  if(index===0){
    assert.equal(await page.locator('dialog[open]').count(),0)
    await card.evaluate(node=>node.scrollIntoView({block:'center'}))
    assert.deepEqual(await card.locator('.taskRoles b').allTextContents(),['阿宁','小林'])
    assert.ok((await step.innerText()).includes('操作申请人　小林 · 待授权'))
  }
  // 只按当前可见操作判定，不以后台读到的记录替代实窗。弹窗下的工作卡不作为第二张图的按钮证据。
  const target=index===0?button(step,'查看操作'):button(panel(page).dialog,'拒绝')
  assert.ok(await target.evaluate(node=>{
    const b=node.getBoundingClientRect()
    return b.width>0&&b.height>0&&node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
  }))
  assert.ok(await page.evaluate(()=>{
    const areas='.feed,.side,dialog[open],.taskRoles,.taskSteps,.actionBody,.actionEvidence,.actionPatch'
    return innerWidth===1280&&innerHeight===900&&[document.documentElement,...document.querySelectorAll(areas)]
      .every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
  }))
  // 原生弹窗可能高于截图遮罩，再以临时样式隐藏原件编号和路径。输入与真实决定均不由截图流程修改。
  const hidden='textarea,input[type=text],.msg,span[title],.orgPick .small,.source>small,.actionLocation,.actionReceiptId,'+
    '.actionHeader,.actionEvidence h4 small,.actionVersions summary,.queueExcerpt,.leadTask>.spread .small'
  const mask=[page.locator(hidden),page.getByText(root),
    page.getByText(/样本[a-f0-9]{8}|W17-[a-f0-9]{16}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}/i)]
  const data=await page.screenshot({scale:'css',animations:'disabled',mask,maskColor:'#d9dbe6',style:hidden+'{visibility:hidden!important}'})
  const path=join(output,images[index])
  check()
  writeFileSync(path,data,{flag:'wx'})
  checkImage(path,1280)
  files.push(images[index])
}

/** 独立换任不中断原申请。切离项目后旧入口只能拒绝读取，再从同窗重入并确认仍是原执行人与原许可。 */
async function changeLead(work){
  const {ui:{page,field},key,card}=work
  await button(page,'更换负责人').click()
  await field('候选负责人').selectOption({label:'阿宁'})
  await button(page,'预览换任').click()
  await button(page,'确认换任').waitFor()
  const preview=await page.locator('dialog[open]').innerText()
  assert.ok(['原任务的交付人保持不变','已有任务 · 1','交付人 · 小林','申请者 小林'].every(text=>preview.includes(text)))
  work.check()
  await button(page,'确认换任').click()
  await page.getByText('项目负责人 · 阿宁 · v2',{exact:true}).waitFor()
  assert.deepEqual(await card.locator('.taskRoles b').allTextContents(),['阿宁','小林'])
  await open(work,'换任')
  if(work.installed)await capture(work,0)
  // 返回个人页没有重新进入该项目。只读验证原目标必须拒绝，不传入任何审批决定或旧印记。
  await button(page.locator('nav.side'),'主会话').click()
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  assert.ok(await page.evaluate(async target=>{
    const requestId=crypto.randomUUID()
    const reply=await window.actionApproval({op:'read',requestId,target})
    return reply.requestId===requestId&&reply.error==='SCOPE_DENIED'&&!reply.desk
  },key))
  // 重返原项目后仍须新的核对号。先按已知项目编号校对，不能退回总览申请自动跳转。
  const select=button(page.locator('nav.side'),name)
  assert.ok(await select.getAttribute('data-scope-id')===key.scopeId)
  await select.click()
  await page.getByText('项目负责人 · 阿宁 · v2',{exact:true}).waitFor()
  const final=await open(work,'重入')
  if(work.installed){
    await capture(work,1)
    // 截图期间若授权或原件变化，不能对替换后的申请作决定，更不能另申请一次。
    assert.ok(equal(await read(page,key),work.history.at(-1)))
    await inspect(work)
  }
  await final.refuse('write','仅核对换任前后的原申请，不写入模板')
  await final.evidence.getByText('写入已拒绝，文件未修改。',{exact:true}).waitFor()
  const result=await work.session
  assert.ok(result.settled==='stopped'&&equal(Object.keys(result).sort(),['bytes','frames','settled']))
  assert.ok(Number.isSafeInteger(result.frames)&&result.frames>0&&result.frames<=32)
  assert.ok(Number.isSafeInteger(result.bytes)&&result.bytes>=result.frames&&result.bytes<=4194304)
  await inspect(work,true)
  return result
}

/** 只在新建窗口按同一条原申请走完七个入口。由各自入口先核实用途，真实模式缺少通道时绝不降为本机合成。 */
async function exercise({launch,runtime,control,installed}){
  const root=tmpdir()
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(root)))
  for(const entry of ['workspace-w20.json','.w20-created'])assert.ok(!lstatSync(join(root,entry),{throwIfNoEntry:false}))
  const output=join(root,'shots')
  mkdirSync(output)
  const initial=await launch({mode:'desk',runtime,deskProject:true})
  const watch=watchMainWindow(initial)
  let receipt
  try{
    const ui=await attach(initial,1280),check=await guard(ui,output,watch)
    ui.page.setDefaultTimeout(12000)
    const session=ui.project.run(installed?control:isolated(initial.build),initial.build)
    session.catch(()=>{})
    const work={ui,check,history:[],session,installed,output}
    await start(work)
    await open(work,'总览')
    await switchViews(work)
    const result=await changeLead(work)
    check()
    assert.equal(work.history.length,stages.length)
    assert.equal(initial.errors.length,0)
    assert.deepEqual(ui.files,installed?images:[])
    assert.deepEqual(readdirSync(output).sort(),[...ui.files].sort())
    // 目录树预检仍按原字段返回零外发。实装只交控制帧，由上层同时核对原生追踪和唯一中转计量。
    const summary={原申请:1,核对次数:work.history.length,新印记:new Set(work.history.map(row=>row.stamp)).size,
      目录返回保持:true,换任交付不变:true,离开拒绝读取:true,独立拒绝:1,写入:0,命令:0,复核:0,额外窗口:watch.check()}
    receipt=installed?{...result,visit:{场景:'T14',...summary,任务尝试:1,开发结算:'已停止'},images:ui.files,extra:summary.额外窗口}:
      {操作:'脚本代点',来源:'本机合成提议',外发:0,结果:summary}
    safeJson(receipt)
  }finally{
    watch.end()
    initial.project.close()
    await finishFiles(initial)
  }
  confirmTrialExit(initial.child)
  return receipt
}

/** 安装前只允许运行空客户端与合成端。stage、运行时或主控通道有一项不符，即使临时目录有效也不启动。 */
export async function returnCheck({launch,stage,control}){
  const runtime=process.env.BANDI_CODEX_RUNTIME
  assert.ok(stage==='stage'&&process.env.BANDI_WIN_ACCEPTANCE==='stage')
  assert.ok(control===undefined&&offlineRuntime(runtime))
  return exercise({launch,runtime,installed:false})
}

/** 仅实装的 w20-visit 入口。运行时由控制器签发，检查位置字段齐全且没有离线占位，不读取或打印程序配置。 */
export async function visitInstalled({launch,control,stage}){
  assert.ok(stage==='installed'&&process.env.BANDI_WIN_ACCEPTANCE==='installed')
  assert.ok(typeof control?.read==='function'&&typeof control.write==='function')
  const runtime=process.env.BANDI_CODEX_RUNTIME
  let spec
  try{spec=JSON.parse(runtime)}catch{throw Error('实装运行时无效')}
  // 通道和环境均必需，不能在空配置时借另一批程序的入口或命令回退。
  const keys=['binary','cli','home','node','python','repo','scratch']
  assert.ok(spec&&equal(Object.keys(spec).sort(),keys)&&keys.every(key=>
    typeof spec[key]==='string'&&/^[a-z]:\\[^:*?"<>|]+/i.test(spec[key])))
  assert.ok(/\\bandi-questions-[a-z0-9_]{8}$/i.test(spec.scratch))
  return exercise({launch,runtime,control,installed:true})
}

import assert from 'node:assert/strict'
import {lstatSync,readdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {identity} from './w20-project-originals.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {button} from './home-check.mjs'

/** 按本机模式、截图位置和安装阶段限定空批次，返回每次开窗时的同库校验。四类本地核验均无引擎，禁止切换到预绑双仓。 */
export function freshDesk({mode,output,stage}){
  const parent=tmpdir()
  // 只共享实际目录与登记身份。新模式不得进入其他场景的只读投影，也不能复用以前的工作区。
  assert.ok(['desk-order','desk-inbox','desk-roots','desk-split'].includes(mode)&&stage==='installed'&&stage===process.env.BANDI_WIN_ACCEPTANCE&&
    process.env.BANDI_W20_CANDIDATE==='1'&&/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  const base=()=>[identity(parent),identity(output)],initial=base()
  // 缺少“新建”证据时拒绝触碰任何现成库。断裂链接同样按已有目录处理。
  assert.ok(!readdirSync(output).length&&!readdirSync(parent).some(name=>/^bandi-org-/i.test(name)))
  for(const name of ['.w20-created','workspace-w20.json'])assert.ok(!lstatSync(join(parent,name),{throwIfNoEntry:false}))
  let origin
  return ({root,profile,database,acceptance,git,project,projectDelivery})=>{
    // 有 Git 的普通工作区不应拥有本轮双仓接力或预置项目。两次启动都禁止切换成专用角色。
    assert.ok(acceptance==='desk'&&git===true&&!project&&projectDelivery===false&&dirname(root)===parent&&
      /^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
    const stamp=[root,identity(root),identity(profile),identity(database,true),identity(join(parent,'.w20-created')),
      identity(join(parent,'workspace-w20.json'),true)]
    // 预留和验证不能通过形成零费用记录来掩盖，任何外部计量文件都会使整批停止。
    origin??=stamp
    assert.ok(parent===tmpdir()&&same(base(),initial)&&same(origin,stamp)&&!lstatSync(join(profile,'meter.jsonl'),{throwIfNoEntry:false}))
  }
}

/** 在候选主进程内只读本批已固定的库。每次只返回本轮新题或草案的内存投影，不允许传入 SQL、路径片段或表名。 */
export function deskLedger({app},{database,profile,mode}){
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite')||
    !['desk-order','desk-inbox'].includes(mode))throw Error('DESK_ORDER_SCOPE')
  const db=new DatabaseSync(database,{readOnly:true})
  try{
    db.exec('BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||db.prepare('PRAGMA user_version').get().user_version!==1)
      throw Error('DESK_ORDER_STORE')
    // 原审批、执行、预留、问答和项目的动作均须为空。已登记的问题与待派发草案不计入这些副作用。
    const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
    if(['auth_actions','review_tasks','queue_attempts','queue_calls','queue_read_answers','plan_sample_attempts',
      'attempts','task_runs','organization_answers','org_resources','plan_versions','lead_tasks','plan_events','org_work',
      'queue_budgets'].some(count))throw Error('DESK_ORDER_ACTIVITY')
    // 撤任前后均读同一份原草案，不靠总览行数推断草案被取消或删除。
    const capacity=db.prepare('SELECT capacity FROM queue_capacity WHERE singleton=1').get()?.capacity
    if(mode==='desk-inbox'){
      if(count('queue_items')||count('queue_events')||count('queue_receipts')||capacity!==0)throw Error('DESK_INBOX_QUEUE')
      const drafts=db.prepare('SELECT draftId,scope,form,revision,status,taskId FROM plan_drafts ORDER BY rowid').all()
      const posts=db.prepare("SELECT s.id,s.name,p.id post,p.active,b.name owner FROM org_scopes s JOIN org_posts p ON s.id=p.scope "+
        "JOIN org_bots b ON b.id=p.botId WHERE s.kind='project' ORDER BY s.rowid,p.rowid").all()
      return {drafts,posts}
    }
    // 核对每条受理、原配置与事件顺序，不把两个同标题问题误认为一份，也不据预览直接推断没有尝试。
    if(count('plan_drafts')||count('org_scopes')!==1)throw Error('DESK_ORDER_PLAN')
    const items=db.prepare('SELECT id,scope,lane,step,taskId,body,source,armed,state,attemptId FROM queue_items ORDER BY ordinal').all()
    const events=db.prepare('SELECT itemId,label FROM queue_events ORDER BY seq').all()
    // 页脚只投影最新提示，变更通知会将它清空。只在本批内存中比较原决定文字，不从临时提示猜测恢复结果。
    const receipts=db.prepare('SELECT requestId,restored,notice FROM queue_receipts ORDER BY rowid').all()
    return {items,events,receipts,capacity}
  }finally{db.close()}
}

/** 只保留当次三档可见状态。遮罩原稿、题号、署名标识与时间，拒绝路径出现在截图中，独占写入后核实 PNG。 */
async function picture(work,index){
  const {ui:{page},guard,output,files,names}=work,width=[1440,1280,1024][index]
  guard()
  assert.ok(files.length===index&&await page.evaluate(width=>innerWidth===width&&innerHeight===900&&
    [document.documentElement,...document.querySelectorAll('dialog[open],.queueCard,.inboxItem')]
      .every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+1),width))
  safeJson(await page.locator('body').innerText())
  const sensitive='textarea,input[type=text],span[title],.source>small,.queueItem small,.queueExcerpt,[data-reading-input],.inboxItem small'
  const style=sensitive+'{color:transparent!important;background:#d9dbe6!important;text-shadow:none!important}'
  const bytes=await page.screenshot({scale:'css',mask:[page.locator(sensitive)],maskColor:'#d9dbe6',style})
  // 原生弹层的文字由截图专用样式遮盖，不往产品组件插入元素或更改实际焦点。
  const name=names[index]+'.png',path=join(output,name)
  guard()
  writeFileSync(path,bytes,{flag:'wx'})
  checkImage(path,width)
  files.push(name)
}

/** 每轮重新启动同一普通工作区。只开放原窗操作、固定只读检查和三张图，应用错误或额外开窗都不得生成成功回执。 */
async function visit(work,exercise,reopen){
  work.step=reopen?'REOPEN':'LAUNCH'
  const {watchMainWindow,confirmTrialExit,resize}=await import('./win-window.mjs')
  const ui=await work.launch({mode:'desk',runtime:'{}'})
  let monitor
  try{
    monitor=watchMainWindow(ui)
    const guard=()=>{work.bind(ui);monitor.check()}
    guard()
    if(reopen)assert.ok(work.ui.app!==ui.app&&work.ui.page!==ui.page)
    // 旧窗已正常退出才能复用本次的原库。仅投影内存中的核对结果，绝不打印路径、题文或内部编号。
    const inspect=async()=>{
      guard()
      const facts=await ui.app.evaluate(deskLedger,{database:ui.database,profile:ui.profile,mode:work.mode})
      guard()
      return facts
    }
    // 归档短码只能来自本脚本的固定阶段，不将用户输入或运行时异常带入证据。
    Object.assign(work,{ui,guard,inspect,resize:width=>resize(ui,width),shot:index=>picture(work,index)})
    ui.page.setDefaultTimeout(16000)
    await resize(ui,reopen?1024:1440)
    await button(ui.page,'主会话').click()
    await button(ui.page,'拆分任务').waitFor()
    // 每次独立获取主窗新增计数。重开只读复查，不能回填第一窗表单或再提交请求。
    await exercise(work)
    work.opened+=monitor.check()
    assert.equal(ui.errors.length,0)
    work.step='EXIT'
  }finally{
    monitor?.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  work.bind(ui)
}

/** 按场景明示的两段操作和白名单完成实装核验。各阶段均须先通过原始断言，最后再按归档格式逐字段复算。 */
async function collect(work,{shots,first,second,proof}){
  const {mode,output}=work
  // 共用目录检查扩大到手选目录和拆单后，原有取数入口仍只认下列两项。
  assert.ok(['desk-order','desk-inbox'].includes(mode)&&Object.hasOwn(shots,mode))
  Object.assign(work,{files:[],opened:0,bind:freshDesk(work),names:shots[mode].split(' ')})
  await visit(work,first,false)
  await visit(work,second,true)
  // 只接受完整的新批次。零计数来自两次独立只读检查和本轮无计量原件约束。
  work.step='REPORT'
  assert.ok(same(readdirSync(output).sort(),work.files.slice().sort()))
  const report={操作:'脚本代点',来源:'本机业务核对',主窗新增:work.opened,结果:{
    原生角色:work.ui.acceptance,有Git:work.ui.git,双仓绑定:0,...work.facts,原库重开:true,
    验证:0,尝试:0,预留:0,已用:0,外发:0,截图:work.files}}
  proof(mode,report)
  safeJson(report)
  return report
}

/** 将两次原窗的失败限定为阶段与脚本行号。Playwright 可能在错误中带回控件内容，不向上层透露任意原文。 */
export async function deskWindows(options,scenario){
  const work={...options,step:'ENTRY'}
  try{return await collect(work,scenario)}
  catch(error){
    const prefix=work.mode==='desk-inbox'?'DESK_INBOX_':'DESK_ORDER_'
    const failure=Error(prefix+work.step)
    if(['AssertionError','TimeoutError'].includes(error.name))failure.name=error.name
    // 外层只读仓内相对脚本行号。文件路径、测试编号和任何原始堆栈都不应写进失败旁证。
    const point=/w20-desk-(?:order|inbox)[-a-z]*\.mjs:\d+/.exec(error.stack??'')
    failure.stack=failure.message+(point?'\n'+point[0]:'')
    throw failure
  }
}

import assert from 'node:assert/strict'
import {readdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {seedEmptyProjects} from './queue-setup.mjs'
import {freshDesk} from './w20-desk-order-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {projects,message,splitLedger,emptyBatch,originalBatch,cancelledBatch,replaySplit} from './w20-desk-split-ledger.mjs'
import {deskSplitProof,deskSplitShots} from './w20-desk-split-proof.mjs'

const names=deskSplitShots['desk-split'].split(' ')

/** 每个阶段只收原窗完整画面。把原文、程序编号和输入域遮罩，拒绝窗口错档及目录泄漏，禁止覆盖已留原图。 */
async function picture(work,index){
  const {page,output,files,guard}=work,width=[1440,1280,1280,1024][index]
  guard()
  assert.ok(index===files.length&&await page.evaluate(width=>innerWidth===width&&innerHeight===900&&
    [document.documentElement,...document.querySelectorAll('dialog[open],.planBatch,.splitRow')]
      .every(row=>!row.clientWidth||row.scrollWidth<=row.clientWidth+1),width))
  safeJson(await page.locator('body').innerText())
  // 原生对话框处在最上层，另以截图样式覆盖输入框。不向应用插入控件或替换业务文本。
  const hidden='textarea,input[type=text],span[title],.splitRow .excerpt,[data-plan-draft] b,.source>small'
  const style=hidden+'{color:transparent!important;background:#d9dbe6!important;text-shadow:none!important}'
  const bytes=await page.screenshot({scale:'css',mask:[page.locator(hidden)],maskColor:'#d9dbe6',style})
  const name=names[index]+'.png',path=join(output,name)
  guard()
  writeFileSync(path,bytes,{flag:'wx'})
  checkImage(path,width)
  files.push(name)
}

/** 原工作区独立建立三个项目。沿用主会话队列的前两项建项控件，再明确建立专属第三任职，均不打开目录选择。 */
async function createProjects(work){
  const {page,inspect}=work
  const start=await inspect()
  emptyBatch(start,false)
  await seedEmptyProjects(page)
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  const dialog=page.getByRole('dialog',{name:'新建项目',exact:true}),third=projects[2]
  await dialog.getByLabel('项目名称',{exact:true}).fill(third.scope)
  await dialog.getByLabel('专属 Bot 名称',{exact:true}).fill(third.owner)
  await dialog.getByText('已预览 0 个目录',{exact:true}).waitFor()
  await button(dialog,'创建并进入').click()
  await button(page,'更换负责人').waitFor()
  await button(page,'主会话').click()
  await button(page,'拆分任务').waitFor()
  // 窗口位置不代表真正的项目范围。之后把每个下拉框的值和服务保存的任职、范围逐一对应。
  const before=await inspect()
  assert.ok(before.personal===start.personal)
  emptyBatch(before,true)
  return before
}

/** 从主会话对同一句话做本地预览。每项均须有唯一且实际选中的范围，未勾选、跨项目或被误识别为追加均中止。 */
async function preview(page,posts){
  assert.ok(await page.getByLabel('草稿',{exact:true}).inputValue()===message)
  await button(page,'拆分任务').click()
  const dialog=page.getByRole('dialog',{name:'拆分任务',exact:true})
  assert.ok(await dialog.getByLabel('拆单消息',{exact:true}).inputValue()===message)
  await button(dialog,'预览拆分').click()
  await dialog.getByText('已选 3 项，共 3 项',{exact:true}).waitFor()
  const rows=dialog.locator('.splitRow'),selected=[]
  assert.ok(await rows.count()===3)
  for(const [i,spec] of projects.entries()){
    const row=rows.nth(i),label='第'+(i+1)+'项'
    assert.ok(await row.locator('.excerpt').textContent()===spec.text&&await row.getByLabel('选入'+label,{exact:true}).isChecked())
    // 选项还包含禁用的空占位，不可把它算成可领取该段的项目。
    const field=row.getByLabel(label+'范围',{exact:true})
    assert.ok(await field.locator('option:enabled').count()===1&&await field.inputValue()===posts[i].id)
    assert.ok((await field.locator('option:checked').innerText()).startsWith(spec.scope+' · 编号 '))
    selected.push(await field.inputValue())
  }
  return {dialog,selected}
}

/** 只检查原分句的可见卡，禁止用同标题草案代替原草案或允许取消项继续办理。 */
async function cards(page,snapshot){
  const open=snapshot.drafts.filter(row=>row.status==='open')
  await page.getByText(open.length+' 份待确认',{exact:true}).waitFor()
  const list=page.locator('[data-plan-draft]')
  assert.ok(await list.count()===open.length&&!await page.locator('[data-task-id]').count())
  for(const row of open){
    const card=list.filter({hasText:projects[row.part].text})
    assert.ok(await card.getAttribute('data-plan-draft')===row.draftId&&await card.getAttribute('data-inbox-scope')===row.scope)
    assert.ok(await card.getAttribute('data-inbox-revision')==='1'&&await card.locator('b').textContent()===projects[row.part].text)
  }
  return open.length
}

/** 每份草案都在原编辑器核对目标、交付、步骤输入与执行任职。只在核完三份后取消第二份，其他两份只关闭。 */
async function readDraft(page,snapshot,index){
  const item=projects[index],row=snapshot.drafts[index],post=snapshot.posts[index]
  const card=page.locator('[data-plan-draft]').filter({hasText:item.text})
  await button(card,'打开草案').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>editor.getByLabel(name,{exact:true})
  assert.ok(await editor.locator('.planEditor').getAttribute('data-inbox-plan')===row.draftId)
  assert.ok(await field('任务目标').inputValue()===item.text&&await field('步骤1输入').inputValue()===item.text)
  assert.ok(!await field('步骤2名称').count()&&await field('交付负责人').inputValue()===post.post&&
    await field('步骤1执行者').inputValue()===post.post&&await field('步骤1引擎').inputValue()==='')
  // 不进入核对分工，不授予任何执行条件。取消原因只属于本次未派发的中项。
  if(index===1){
    await button(editor,'取消草案').click()
    await field('取消原因').fill('虚构订单改期')
    await button(editor,'确认取消').click()
  }else await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
}

/** 原窗和重开后的同一批次，均须显示三个原位置。第二份仍为只读取消，其他两份只能继续原草案。 */
async function reviewBatch(work,index){
  const {page,final}=work
  const count=await cards(page,final)
  const latest=page.locator('.planBatch')
  await latest.getByText('最近一次拆单 · 3 项',{exact:true}).click()
  const rows=latest.locator('.source')
  assert.ok(await rows.count()===3&&await latest.getByRole('button').count()===2)
  for(const [i,spec] of projects.entries()){
    const row=rows.nth(i),label='第'+(i+1)+'项'
    const status=i===1?'已取消':'待确认'
    assert.ok(await row.locator('span.flex').textContent()===label+' · '+spec.scope+' · '+status)
    if(i===1)assert.ok(!await row.getByRole('button').count())
    else assert.ok(await button(row,'继续'+label).isEnabled())
  }
  await latest.scrollIntoViewIfNeeded()
  await picture(work,index)
  await latest.locator('summary').click()
  assert.ok(same(await work.inspect(),final))
  return count
}

/** 原号重放和再次预览独立执行。只允许一次经原摘要核实的同号回查，新的同文请求停在另建提示并取消。 */
async function duplicate(work,original){
  const {page,inspect,final}=work
  work.step='PROTOCOL'
  assert.ok(same(await inspect(),final))
  work.replayed=await page.evaluate(replaySplit,original)
  const replayed=await inspect()
  assert.ok(same(replayed,final))
  work.step='DUPLICATE'
  const {dialog,selected}=await preview(page,final.posts)
  assert.ok(same(selected,final.drafts.map(row=>row.scope)))
  const text='第1项、第2项、第3项已在相同范围拆过。继续会另建草案，原草案和任务保持不变。'
  await dialog.getByText(text,{exact:true}).waitFor()
  assert.ok(await button(dialog,'另建独立草案').isEnabled()&&!await button(dialog,'生成独立草案').count())
  // 提示重复不等于幂等提交。只点取消，不点击另建，也不把窗口文字当作真实同号回执。
  await picture(work,2)
  await button(dialog,'取消').click()
  await dialog.waitFor({state:'hidden'})
  assert.ok(await page.getByLabel('草稿',{exact:true}).inputValue()===message)
  assert.ok(same(await inspect(),final))
}

/** 首窗仅输入一次个人草稿。三个项目只从本机预览进入未派发草案，从零授权开始，取消后没有并发、投递或审批。 */
async function initial(work){
  const {page,inspect}=work
  work.step='PROJECTS'
  const before=await createProjects(work)
  work.step='PREVIEW'
  const field=page.getByLabel('草稿',{exact:true})
  assert.ok(await field.inputValue()===''&&!await page.locator('.compose .chip').count())
  await field.fill(message)
  await page.getByText('草稿已同步',{exact:true}).waitFor()
  const {dialog,selected}=await preview(page,before.posts)
  assert.ok(await button(dialog,'生成独立草案').isEnabled()&&!await button(dialog,'另建独立草案').count())
  assert.ok(same(before,await inspect()))
  await picture(work,0)
  // 首次生成是本批唯一的独立新请求。先查回执，核过原请求摘要才保留同号回查能力。
  work.step='GENERATE'
  await button(dialog,'生成独立草案').click()
  await dialog.waitFor({state:'hidden'})
  await page.getByText('3 份待确认',{exact:true}).waitFor()
  const created=await inspect()
  const original=originalBatch(before,created,selected)
  assert.ok(await cards(page,created)===3&&await field.inputValue()===message)
  // 先看两侧，最后看中项并取消。后续比较须保留其余两项完全一致。
  work.reviewed=0
  for(const index of [0,2,1]){
    work.step=['FIRST','CANCEL','THIRD'][index]
    await readDraft(page,created,index)
    if(index!==1)assert.ok(same(created,await inspect()))
    work.reviewed++
  }
  await page.getByText('2 份待确认',{exact:true}).waitFor()
  work.final=await inspect()
  work.step='CANCEL_LEDGER'
  const remaining=cancelledBatch(created,work.final)
  await work.resize(1280)
  work.counts=[await reviewBatch(work,1)]
  assert.ok(work.counts[0]===remaining)
  await duplicate(work,original)
}

/** 冷启只查看，不重新输入文字或发送重放请求。原草稿、原批次、原决定和三份原件均须完整一致。 */
async function reopened(work){
  work.step='COLD_DRAFT'
  assert.ok(await work.page.getByLabel('草稿',{exact:true}).inputValue()===message)
  assert.ok(same(await work.inspect(),work.final))
  work.step='COLD_BATCH'
  work.counts.push(await reviewBatch(work,3))
}

/** 只启动普通有 Git 的原工作区。每次绑定当批控制器与物理库，验证无额外窗口及无计量后才允许进入下一轮。 */
async function visit(work,cold){
  const {watchMainWindow,confirmTrialExit,resize}=await import('./win-window.mjs')
  work.step=cold?'REOPEN':'LAUNCH'
  const ui=await work.launch({mode:'desk',runtime:'{}'})
  let monitor
  try{
    monitor=watchMainWindow(ui)
    const guard=()=>{work.bind(ui);monitor.check()}
    guard()
    if(cold)assert.ok(work.page!==ui.page&&work.app!==ui.app)
    // 原窗只读投影在每次查询前后都核对工作区身份。控制器不接收外部传入的数据库位置或 SQL。
    const inspect=async()=>{
      guard()
      const snapshot=await ui.app.evaluate(splitLedger,{profile:ui.profile,database:ui.database})
      guard()
      return snapshot
    }
    const {page,app}=ui
    Object.assign(work,{page,app,guard,inspect,resize:width=>resize(ui,width),role:ui.acceptance,git:ui.git})
    page.setDefaultTimeout(16000)
    await resize(ui,cold?1024:1440)
    await button(page,'主会话').click()
    await button(page,'拆分任务').waitFor()
    if(cold)await reopened(work)
    else await initial(work)
    work.opened+=monitor.check()
    assert.ok(!ui.errors.length)
    work.step='EXIT'
  }finally{
    monitor?.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  work.bind(ui)
}

/** 第八候选普通桌面组合二。由外层提供模式、两次启动入口、当批空图片目录与实装阶段，只返回脱敏白名单。 */
export async function deskSplit({mode,launch,output,stage}){
  const work={step:'ENTRY',launch,output,files:[],opened:0}
  try{
    assert.ok(mode==='desk-split')
    work.bind=freshDesk({mode,output,stage})
    await visit(work,false)
    await visit(work,true)
    work.step='REPORT'
    assert.ok(same(work.files.slice().sort(),readdirSync(output).sort()))
    const {posts,drafts,batches}=work.final
    const report={操作:'脚本代点',来源:'本机业务核对',主窗新增:work.opened,结果:{
      原生角色:work.role,有Git:work.git,双仓绑定:0,独立项目:posts.length,目录:0,主会话原文:batches.length,
      预览新增:0,独立草案:drafts.length,逐项核对:work.reviewed,分句互斥:true,取消项:drafts.findIndex(row=>row.status==='cancelled')+1,
      ...work.replayed,同号重放新增:0,重复原文提示:true,另建点击:0,原窗及重开待确认:work.counts,原批取消保留:true,
      原件未改写:true,任务:0,派发:0,原库重开:true,验证:0,尝试:0,预留:0,已用:0,外发:0,截图:work.files}}
    deskSplitProof(mode,report)
    safeJson(report)
    return report
  }catch(error){
    // 页面异常可能含本机路径和完整正文。上层只能收到阶段枚举、错误种类与本组相对脚本行号。
    const failure=Error('DESK_SPLIT_'+work.step)
    if(['AssertionError','TimeoutError'].includes(error.name))failure.name=error.name
    const point=/w20-desk-split(?:-ledger)?\.mjs:\d+/.exec(error.stack??'')
    failure.stack=failure.message+(point?'\n'+point[0]:'')
    throw failure
  }
}

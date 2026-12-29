import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {orgSample} from './org-sample.mjs'
import {prepareFileSample} from './file-sample.mjs'
import {stamp} from './native-project-check.mjs'
import {button,chooseEngine,resize,runAudit} from './workspace-check-common.mjs'
import {chooseProjectDirectories,isolatedProfile} from './workspace-project-check.mjs'

const panel=(page,name)=>page.getByRole('dialog',{name,exact:true})
const contact=page=>page.getByRole('region',{name:'成员对话',exact:true})
const chief='AI 总管'

/** 复用 W20 的本地检出和外部历史样本。实际绑定只允许本次物理检出的两个根，不能将同名普通目录算作同仓。 */
function prepare({git,profile}){
  const {root,sample}=orgSample()
  assert.ok(git)
  const {front,review,histories}=prepareFileSample({root,sample,git})
  const link=join(review,'.git'),meta=join(front,'.git','worktrees','复核')
  // 指针、反向登记、两份同名说明和三份外部旧记录独立留证，测试前后禁止覆盖和替换。
  const folders=[root,sample,front,review,meta]
  const files=[link,join(meta,'gitdir'),join(front,'字段说明.md'),join(review,'字段说明.md'),...histories]
  const identities=folders.map(path=>stamp(path)),originals=files.map(path=>stamp(path,true,true))
  function verify(){
    assert.deepEqual(folders.map(path=>stamp(path)),identities)
    assert.deepEqual(files.map(path=>stamp(path,true,true)),originals)
    // 第一次选择前及重开后均按本机路径核对双向登记，链接检出不是独立开发仓。
    assert.equal(readFileSync(link,'utf8').trim().replaceAll('/','\\'),'gitdir: '+meta)
    assert.equal(readFileSync(files[1],'utf8').trim().replaceAll('/','\\'),link)
  }
  verify()
  const rows=['虚构北站','虚构南站','蓝亭小组','紫亭小组'].map((name,i)=>({
    name,folder:[front,review][i],owner:name+'专员',mark:'场次'+(i+1)+'号',
    draft:'仅核对场次'+(i+1)+'号的座位',rule:'场次'+(i+1)+'号限坐'+(i+2)+'人',skip:'未选入规则'+i
  }))
  return {profile,verify,rows}
}

/** 两个项目的专属负责人互不复用。总管另行按项目和团队任职，仅明确勾选的检出可见。 */
async function create(ui,sample,row){
  const {page,app}=ui
  ui.stage('建立独立任职 '+row.name)
  if(row.folder){
    await button(page,'添加项目').click()
    const form=panel(page,'新建项目')
    await form.getByLabel('项目名称').fill(row.name)
    await form.getByLabel('专属 Bot 名称').fill(row.owner)
    // 目录关联不自动授予首任读权，进入项目后只授予总管，便于核对同一身份的授权边界。
    await chooseProjectDirectories({app,panel:form,sample,paths:[row.folder]})
    assert.ok(!await form.getByLabel('授权访问 '+row.folder,{exact:true}).isChecked())
    await button(form,'创建并进入').click()
    await form.waitFor({state:'hidden'})
    await page.getByRole('region',{name:'项目负责人对话'}).getByText(/可见资料 0 份目录索引/).waitFor()
  }else{
    await button(page,'AI 组织').click()
    await button(page,'新建团队').click()
    const form=panel(page,'新建团队')
    await form.getByLabel('团队名称').fill(row.name)
    await button(form,'确认创建团队').click()
    await form.waitFor({state:'hidden'})
  }
  await button(page,'添加任职').click()
  const form=panel(page,'添加任职')
  const bots=form.getByLabel('公共 Bot',{exact:true})
  await bots.selectOption({label:chief})
  // 公共名单中不应出现任何项目专员。添加任职不传递别的团队已授予的能力。
  const names=await bots.locator('option').allTextContents()
  assert.ok(sample.rows.every(other=>!names.includes(other.owner)))
  if(row.folder)await form.getByLabel('授权访问 '+row.folder,{exact:true}).check()
  await button(form,'确认任职').click()
  await form.waitFor({state:'hidden'})
  await button(page,'联系'+chief).click()
  const member=contact(page)
  await member.getByText(row.name,{exact:false}).first().waitFor()
  assert.equal(await member.getByLabel('消息草稿').inputValue(),'')
  assert.equal(await button(member,'撤销记忆').count(),0)
  // 每份分别保存一条有效和一条排除规则。所有问题均无历史，冷启后按同一任职回查。
  await member.getByLabel('消息草稿').fill(row.draft)
  await button(member,'保存草稿').click()
  await member.getByText('已同步',{exact:true}).waitFor()
  for(const rule of [row.rule,row.skip]){
    await member.getByLabel('规则内容').fill(rule)
    await button(member,'确认记忆').click()
    await member.getByText(rule,{exact:true}).waitFor()
  }
}

/** 比较本人本地可见的目录和将交给客户端的片段。预览必须使用更窄的选材，不能携带目录或其他任职的文字。 */
async function inspect(ui,sample,row){
  const {page}=ui,member=contact(page)
  assert.equal(await member.getByLabel('消息草稿').inputValue(),row.draft)
  await button(member,'核对本地输入').click()
  const local=panel(page,'本地输入核对')
  await local.getByText('已授权的目录索引 · '+Number(!!row.folder),{exact:true}).waitFor()
  const visible=await local.innerText()
  assert.ok([row.rule,row.skip,row.draft,...row.folder?[row.folder]:[]].every(piece=>visible.includes(piece)))
  for(const other of sample.rows.filter(other=>other!==row)){
    assert.ok(!visible.includes(other.mark)&&!visible.includes(other.skip))
    if(other.folder)assert.ok(!visible.includes(other.folder))
  }
  await local.press('Escape')
  await local.waitFor({state:'hidden'})
}

/** 正式安装版只核对和取消。离线投递必须同时符合开发程序、协议替身和零真实发送三项条件。 */
async function question(ui,sample,row,offline){
  const {page,report}=ui
  await button(contact(page),'核对任职问答').click()
  const ask=panel(page,'任职问答')
  const choice=ask.getByLabel(row.rule,{exact:true})
  assert.ok(!await choice.isChecked()&&!await ask.getByLabel(row.skip,{exact:true}).isChecked())
  await choice.check()
  await button(ask,'预览本次发送').click()
  const send=button(ask,'确认发送本题')
  await send.waitFor()
  const text=await ask.innerText()
  assert.ok(await send.isDisabled()&&text.includes(row.rule)&&text.includes(row.draft))
  assert.ok(!text.includes('未选入规则')&&sample.rows.every(other=>!text.includes(other.folder??'外部历史')&&
    (other===row||!text.includes(other.mark))))
  // 沿用同一窗口测深色窄窗、常规及宽窗，检查必须可见、可取消，禁止实装样本点击发送。
  if(row===sample.rows[0]){
    for(const width of [1440,1280,1024]){
      await ui.shot(width,'深色任职问答核对')
      await button(ask,'返回对话').click({trial:true})
    }
    await resize(ui,1440)
  }
  if(offline){
    assert.ok(!report.原件&&report.客户端.Codex==='1.0.0'&&report.允许真实发送===false)
    await ask.getByLabel(/我已核对接收方/).check()
    await send.click()
    await ask.getByLabel('本次答复',{exact:true}).getByText(row.rule,{exact:true}).waitFor()
  }
  await button(ask,'返回对话').click()
  await ask.waitFor({state:'hidden'})
}

/** 逐份登记三种提议身份。预览必须绑定原任职和独立交付人，确认只创建原任务，不自动申请或执行。 */
async function propose({page,stage},sample,row){
  const titles=['项目负责人 · '+row.owner,'专业 Bot · '+chief,'总管 · '+chief]
  const cards=new Set()
  for(const [index,role] of titles.entries()){
    stage('核实单独提议与交付 '+role)
    const title='核对第'+(index+1)+'份虚构出席名单'
    await button(page,'拟定分工').click()
    const form=panel(page,'任务分工')
    const owner=form.getByLabel('交付负责人',{exact:true})
    // 表单异步读取任职，尚未绘制时数量为零。等控件可用再检查，不能将加载中的空列表误记为零交付。
    await owner.waitFor()
    assert.equal(await owner.count(),1)
    assert.ok(!await owner.evaluate(node=>node.multiple))
    // 乙的专属人员即使已存在也不能在甲被挑中。总管的项目提议权仅由本项目任职提供。
    assert.ok(!(await owner.locator('option').allTextContents()).includes(sample.rows[1].owner))
    await form.getByLabel('提议人').selectOption({label:role})
    await form.getByLabel('任务目标',{exact:true}).fill(title)
    await owner.selectOption({label:row.owner})
    await form.getByLabel('验收条件',{exact:true}).fill('仅列出本项目人数')
    await form.getByLabel('步骤1执行者').selectOption({label:row.owner})
    await form.getByLabel('步骤1名称').fill(title)
    await form.getByLabel('步骤1输入').fill('只核对当前所选场次')
    await button(form,'核对分工').click()
    await button(form,'确认分工').waitFor()
    const preview=await form.innerText()
    assert.ok(preview.includes(role)&&preview.includes(title)&&preview.includes(row.owner)&&!preview.includes(row.rule))
    await button(form,'确认分工').click()
    await form.waitFor({state:'hidden'})
    const card=page.locator('main [data-task-id]').filter({hasText:title})
    await card.getByText(/已确认分工 v1/).waitFor()
    // 卡片显示署名，分工快照还要区分同一人作为专业成员或总管提议的角色。
    assert.ok((await card.innerText()).includes('原提议人　'+(index?chief:row.owner)))
    await button(card,'查看分工').click()
    await button(form,'提出变更').waitFor()
    assert.ok((await form.innerText()).includes(role))
    await button(form,'关闭任务分工').click()
    await form.waitFor({state:'hidden'})
    cards.add(await card.getAttribute('data-task-id'))
  }
  assert.equal(cards.size,3)
  assert.ok(!cards.has(null))
}

/** 冷启后检查四份任职的原稿、本地目录、首段和被排除的规则。实装不得出现任何一份任职答复。 */
async function reopen(ui,sample,offline){
  const {page}=ui
  await resize(ui,1440)
  for(const row of [...sample.rows].reverse()){
    ui.stage('重开核对独立任职 '+row.name)
    await button(page,row.name).click()
    await button(page,'联系'+chief).click()
    await contact(page).getByText(row.rule,{exact:true}).waitFor()
    await inspect(ui,sample,row)
    await button(contact(page),'任职问答记录').click()
    const log=panel(page,'任职问答')
    if(offline){
      await log.getByLabel('原答复',{exact:true}).waitFor()
      assert.equal(await log.getByLabel('原答复',{exact:true}).innerText(),row.rule)
      const history=await log.innerText()
      assert.ok(!history.includes('未选入规则')&&sample.rows.every(other=>other===row||!history.includes(other.mark)))
    }else await log.getByText('暂无问答记录。',{exact:true}).waitFor()
    await button(log,'返回对话').click()
    await log.waitFor({state:'hidden'})
  }
  sample.verify()
  assert.deepEqual(await runAudit(ui),ui.report.回执)
  ui.report.范围.冷启一致=true
}

/** W20 同仓检出和任职场景改走当前产品按钮。仅模拟客户端有独立的确认分支，不能通过实装命令传参启用。 */
export async function checkWorkspaceIsolation(w,offline=false){
  const sample=await w.run(async ui=>{
    const {page,app,report}=ui
    assert.ok(!report.允许真实发送&&await isolatedProfile(page,app)===ui.profile)
    await chooseEngine(ui)
    await button(page,'切换浅色或深色主题').click()
    ui.stage('准备同一虚构仓的独立工作树')
    const sample=prepare(ui)
    for(const row of sample.rows){
      await create(ui,sample,row)
      ui.stage('任职目录与本次规则 '+row.name)
      await inspect(ui,sample,row)
      await question(ui,sample,row,offline)
    }
    await button(page,sample.rows[0].name).click()
    await button(page,'联系'+chief).waitFor()
    await propose(ui,sample,sample.rows[0])
    sample.verify()
    report.回执=await runAudit(ui)
    assert.equal(report.回执.预留数,0)
    report.范围={团队:2,项目:2,公共身份:1,不同工作树:2,任职草稿:4,本地核对:4,只勾一条:4,
      原件及三份虚构历史未改:true,排除他项专属:true,三种提议:3,分工未派发:3,协议替身问答:offline?4:0}
    return sample
  })
  await w.run(ui=>reopen(ui,sample,offline))
}

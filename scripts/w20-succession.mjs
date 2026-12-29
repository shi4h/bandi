import assert from 'node:assert/strict'
import {lstatSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {button} from './home-check.mjs'
import {invitation,approvedText} from './w20-plan-live.mjs'
import {appoint,ask,select,ledger,project,owner,member} from './w20-proposals.mjs'
import {bind as bindFirst} from './w20-transfer.mjs'
import {bind} from './w20-qualification.mjs'
import {usage} from './w20-window.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'
import {records,verifySuccession} from './w20-succession-records.mjs'
import {successionProof,successionShots} from './w20-succession-proof.mjs'

const sample={project,next:'小周',receiver:'小禾',title:'核对虚构摊位',acceptance:'仅列出一处虚构摊位',
  basis:'书展摊位候选表',privateDraft:'样本标记-原任期未外发草稿',discussion:'样本标记-原交付人仅讨论',
  change:'请改用纸鹤亭作为唯一的虚构摊位'}
const {next,receiver,privateDraft,discussion,change}=sample

/** 只从新建的原主进程读取实际观察值。每次对表前后均须通过工作区核对，首次确认以后不准再发任何题。 */
async function inspect(work,phase){
  const {ui:{app,profile,database},chain,item,task}=work
  work.check()
  const row=await app.evaluate(records,{profile,database,task,item,sample})
  work.check()
  chain.push(row)
  verifySuccession(chain,phase)
}

/** 截图仅保留角色和可见状态。输入、任务号、原件文字和前任标记均不得出现在屏幕证据中。 */
async function capture(work,label,width){
  const {ui,ui:{page,root},card,task,item,output,files}=work
  await resize(ui,width)
  work.check()
  if(!await page.locator('dialog[open]').count())await card.evaluate(node=>node.scrollIntoView({block:'center'}))
  // 核实当前原窗与弹层均有真实内容宽度。未能看到本人操作位置时不从后台截图替代。
  assert.ok(await page.evaluate(w=>{
    const areas='.feed,.side,.top,dialog[open],dialog[open] .choices,.taskRoles,.taskSteps,.taskDeadline'
    return innerWidth===w&&innerHeight===900&&[document.documentElement,...document.querySelectorAll(areas)]
      .every(node=>!node.clientWidth||node.scrollWidth<=node.clientWidth+1)
  },width))
  const visible=(await page.locator('body').innerText()).replaceAll(root,'').replaceAll(task,'任务')
  safeJson(visible.replaceAll('\\','/'))
  const hidden='textarea,input[type=text],.msg,span[title],.orgPick .small,.source>small,.planSummary small,.planVersions small'
  const mask=[page.locator(hidden),...[root,task,task.slice(0,8),item.tag,item.code].map(value=>page.getByText(value))]
  // 顶层操作框可能高于遮罩，另行隐藏回执和带代号的原文；不改变表单内容。
  const style=hidden+',dialog[open] small[title]{visibility:hidden!important}'
  const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6',style})
  const name='T14-'+label+'-'+width+'.png',path=join(output,name)
  work.check()
  writeFileSync(path,data,{flag:'wx'})
  checkImage(path,width)
  files.push(name)
}

/** 原窗中预先设立不同身份。首次核验后仅问当任负责人一题，随后以本地允许文案重建答案后才显式选入。 */
async function propose(work){
  const {ui,ui:{page,click,field},item}=work
  await resize(ui,1440)
  assert.deepEqual(await ledger(work),{answers:0,links:0,tasks:0,steps:0,edges:0,attempts:0})
  await appoint(ui)
  // 现任候选人与改派候选人独立，不借原任务的交付人或提议人兼任任何角色。
  for(const name of [next,receiver]){
    await click('添加任职')
    await field('创建专属 Bot').check()
    await field('专属 Bot 名称').fill(name)
    assert.equal(await field('默认引擎').inputValue(),'Codex')
    await click('确认任职')
    await button(page,'联系'+name).waitFor()
  }
  const contact=await ask(work,item)
  assert.equal(work.items.length,1)
  work.rows=usage(ui.profile,['verify','verify','verify','verify','ask'])
  work.sealMeter()
  // 首版引用必须是仅有两种可能的虚构答案。原件进入本地分工后，所有后续阶段都没有外发入口。
  const {first}=approvedText(item)
  await select(work,contact,item)
  assert.ok(await field('步骤1输入').inputValue()===first)
  await field('任务目标').fill(item.goal)
  await field('交付负责人').selectOption({label:member})
  await field('交接依据').fill(sample.basis)
  await field('验收条件').fill(sample.acceptance)
  await field('步骤1名称').fill(sample.title)
  assert.ok(await field('步骤1需要交付人').isChecked())
  await click('核对分工')
  await work.editor.getByText('接手预览 · '+member,{exact:true}).waitFor()
  assert.ok((await work.editor.innerText()).includes('提议人　'+item.label))
  work.check()
  await click('确认分工')
  await work.editor.waitFor({state:'hidden'})
}

/** 确认首版原件与负责人私聊是两个独立对象。后者必须在最后一题之后保存，撤权时可以证明其未被转交。 */
async function original(work){
  const {ui:{page,click,field},item,editor,card}=work
  await button(card,'查看分工').waitFor()
  work.task=await card.getAttribute('data-task-id')
  assert.ok(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(work.task))
  await click('进入负责人对话')
  const contact=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await field('消息草稿').fill(privateDraft)
  await button(contact,'保存草稿').click()
  await contact.getByText('已同步',{exact:true}).waitFor()
  // 关联只读定稿只在原任期打开看一次，改任后只能查看当时确认的分工快照。
  await button(card,'查看分工').click()
  await editor.getByText('查看首版原答复',{exact:true}).click()
  const source=editor.locator('[aria-label="首版答复出处"]')
  assert.ok(await source.locator('[aria-label="选中的原答复"]').textContent()===item.answer)
  assert.ok((await source.innerText()).includes(owner+' · '+item.address+' · Codex'))
  await inspect(work,'首版')
  await capture(work,'首版提议归属',1440)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
}

/** 逐人逐步核对原卡。更换项目负责人不能让任务跳到新任，撤权后只有原工作停下，确认改派后才换投影。 */
async function roles({card,task},phase){
  const revised=phase==='改派'
  await card.getByText(revised?/原提议人.*小林.*已确认分工 v2/:/原提议人.*小林.*已确认分工 v1/).waitFor()
  assert.ok(await card.getAttribute('data-task-id')===task)
  assert.deepEqual(await card.locator('.taskRoles b').allTextContents(),[next,revised?receiver:member])
  for(const label of ['联系项目负责人','联系交付人'])await button(card,label).waitFor()
  const step=card.locator('[data-work-id]')
  assert.equal(await step.count(),1)
  await step.getByText('执行者　'+(revised?receiver:owner),{exact:true}).waitFor()
  await step.getByText(phase==='撤权'?'已暂停':'等待中',{exact:true}).waitFor()
}

/** 即使仍在项目任职，前任也不能按已结束的任期继续引用原答复。原版任务快照和旧任期本人可见稿分别查。 */
async function replace(work){
  const {ui:{page,click,field},item,editor,card}=work
  await click('更换负责人')
  await field('候选负责人').selectOption({label:next})
  await click('预览换任')
  await button(page,'确认换任').waitFor()
  const preview=await page.locator('dialog[open]').innerText()
  assert.ok(['原任务的交付人保持不变','已有任务 · 1',item.goal,'交付人 · '+member].every(t=>preview.includes(t)))
  assert.ok(!preview.includes(privateDraft)&&!preview.includes(item.tag))
  work.check()
  await click('确认换任')
  await page.getByText('项目负责人 · '+next+' · v2',{exact:true}).waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
  await roles(work,'换任')
  await inspect(work,'换任')
  // 在普通任职尚未撤销时先证明来源因任期变化而失效，然后核对本人单独访问的旧对话仍可读。
  await button(card,'查看分工').click()
  await unavailable(editor)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  await click('任期历史')
  await click('查看第1次任职')
  await page.getByText(privateDraft,{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  // 另一步明确撤销普通任职。工作必须暂停，旧稿本人入口也停用，交付人仍应为资料 Bot。
  await click('撤销'+owner+'的任职')
  await page.getByText('确认后受影响的步骤 · 1').waitFor()
  work.check()
  await click('确认撤销')
  await roles(work,'撤权')
  await click('任期历史')
  assert.ok(await button(page,'查看第1次任职').isDisabled())
  assert.equal(await page.getByText(privateDraft,{exact:true}).count(),0)
  await page.keyboard.press('Escape')
  await locate(work,'撤权')
  await inspect(work,'撤权')
  await capture(work,'换任撤权后暂停',1280)
}

/** 从主会话的任务入口直达原卡。不能通过默认项目对话的联系人和旧草稿推断本次交付归属。 */
async function locate(work,phase){
  const {ui:{page,field},card}=work
  await button(page.locator('nav.side'),'主会话').click()
  await button(card,'查看任务').click()
  await roles(work,phase)
  assert.equal(await field('消息草稿').count(),0)
}

/** 结束任期后不再签发定稿原件。只读版本能展示当时明确选入的内容，不能重新暴露原任职记录入口。 */
async function unavailable(editor){
  await editor.getByText('原答复或任职已变化，无法核实首版出处。',{exact:true}).waitFor()
  assert.equal(await editor.locator('[aria-label="首版答复出处"]').count(),0)
}

/** 只在原任务卡选择当版联系人。打开时不应自动带入其他角色、历史任期或上一版本的讨论。 */
async function contact(work,role,name){
  const {ui:{page},card}=work
  const panel=page.getByRole('dialog',{name:'联系任务成员',exact:true})
  await button(card,'联系'+role).click()
  await panel.waitFor()
  assert.equal(await panel.locator('p b').innerText(),name)
  assert.ok((await panel.innerText()).includes(' · '+role))
  assert.equal(await panel.getByLabel('任务联系草稿',{exact:true}).inputValue(),'')
  return panel
}

/** 分别把旧交付人的仅讨论和新任的拟变更保存到原版本。前者不得转为变更，后者须另点核对才可登记。 */
async function confer(work){
  const {ui:{field},editor}=work
  const first=await contact(work,'交付人',member)
  await button(first,'仅讨论').click()
  await field('任务联系草稿').fill(discussion)
  await button(first,'保存草稿').click()
  await first.getByText('草稿已保存',{exact:true}).waitFor()
  // 通过界面控制和同一任务的数据库记录双重确认没有派发、待批、来信或变更登记。
  for(const action of ['核对变更','转为独立草案'])assert.equal(await button(first,action).count(),0)
  await inspect(work,'讨论')
  await button(first,'关闭联系任务成员').click()
  await first.waitFor({state:'hidden'})
  const second=await contact(work,'项目负责人',next)
  await button(second,'拟原方案变更').click()
  await field('任务联系草稿').fill(change)
  await button(second,'保存草稿').click()
  await second.getByText('草稿已保存',{exact:true}).waitFor()
  await button(second,'核对变更').click()
  // 手动选择这一个影响步骤。未记录时既不能先写入执行回执，也不能改变交付人。
  await editor.getByText('选择受影响的原步骤',{exact:true}).waitFor()
  assert.ok(await field('补充内容').inputValue()===change&&await button(editor,'记录补充').isDisabled())
  assert.equal(await editor.locator('input[aria-label^="影响步骤"]').count(),1)
  await field('影响步骤1').check()
  await inspect(work,'拟稿')
  await button(editor,'记录补充').click()
  await editor.getByText('补充已在本机登记，暂无执行者接收回执。',{exact:true}).waitFor()
  await inspect(work,'登记')
}

/** 将明确选择的本次要求用作新输入，原执行人已撤销，不沿用原署名、旧任期选票、历史对话或操作权限。 */
async function reassign(work){
  const {ui:{field},item,editor}=work
  assert.equal(await field('提议人').locator('option:checked').innerText(),'我')
  assert.equal(await field('交付负责人').locator('option:checked').innerText(),member)
  assert.equal(await field('步骤1执行者').inputValue(),'')
  assert.ok(await field('步骤1输入').inputValue()===item.answer+'\n'+change)
  // 交接依据与验收条件均为首版明确填写。只保留本地明确的新要求，不把原答复全文交给新任职。
  await field('交付负责人').selectOption({label:receiver})
  await field('步骤1执行者').selectOption({label:receiver})
  await field('步骤1输入').fill(change)
  await button(editor,'核对分工').click()
  await button(editor,'确认变更').waitFor()
  const summary=editor.locator('.planSummary'),text=await summary.innerText()
  assert.ok(['现任项目负责人　'+next,'第 1 版交付人　'+member,'接手预览 · '+receiver,
    '交接依据　'+sample.basis,'可见目录　无','原操作许可'].every(line=>text.includes(line)))
  assert.ok(!text.includes(item.tag)&&!text.includes('样本标记-')&&!text.includes(item.question))
  // 预览与明确确认必须分开。交付变更只通过原任务第二版生效，原版已暂停步骤不能被恢复。
  await inspect(work,'核对')
  await capture(work,'改派接手范围',1280)
  work.check()
  await button(editor,'确认变更').click()
  await editor.waitFor({state:'hidden'})
  await roles(work,'改派')
  await inspect(work,'改派')
}

/** 在同一库冷启动后回查独立版本。新交付人和现任都没有原版联系草稿，撤权的原任期仍不可读取。 */
async function recall(work){
  const {card,editor}=work
  await resize(work.ui,1024)
  await locate(work,'改派')
  for(const [role,name] of [['交付人',receiver],['项目负责人',next]]){
    const panel=await contact(work,role,name)
    await button(panel,'关闭联系任务成员').click()
    await panel.waitFor({state:'hidden'})
  }
  await button(card,'查看分工').click()
  const phase=editor.locator('.spread .pill').first()
  await phase.waitFor()
  assert.equal(await phase.innerText(),'已确认 · 第 2 版')
  await unavailable(editor)
  await editor.getByText('提议人　用户',{exact:true}).waitFor()
  // 任务已确认版本可查，首版提议署名仍在，旧联系人、审批和模型入口均不可跟随历史恢复。
  await button(editor,'查看历史').click()
  const version=editor.getByLabel('已确认版本',{exact:true})
  assert.deepEqual(await version.locator('option').allInnerTexts(),['第 2 版','第 1 版'])
  await version.selectOption('1')
  await editor.getByText('提议人　项目负责人 · '+owner,{exact:true}).waitFor()
  assert.equal(await phase.innerText(),'已确认 · 第 1 版')
  await editor.getByText(/^交付负责人\s*资料 Bot/).waitFor()
  await editor.getByText(/第 2 版交付人.*小禾/).waitFor()
  for(const action of ['确认变更','确认分工','提出变更'])assert.equal(await button(editor,action).count(),0)
  await unavailable(editor)
  await inspect(work,'重开')
  await capture(work,'重开原案历史',1024)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  await roles(work,'改派')
}

/** 只锁本批凭据、目录和计量的物理身份。文件改名重建、字节追加、符号或硬链接均不能复用原核验。 */
function stamp(path,file=true){
  const stat=lstatSync(path,{bigint:true})
  assert.ok(stat.ino>0n&&realpathSync.native(path)===path&&(file?stat.isFile()&&stat.nlink===1n:stat.isDirectory()))
  return [stat.dev,stat.ino,stat.birthtimeNs,file?stat.size:0n,file?stat.mtimeNs:0n].join('/')
}

/** 用两套既有绑定器分别确认首次空库与跨进程同一工作区。本次工作区之外不读取任何目录、计量或业务数据。 */
async function bindWorkspace(work,ui,reopen){
  const {profile,folder,app}=ui
  if(!reopen){
    const first=await bindFirst(ui,work.output)
    first()
    work.folder=folder
    work.current=bind(ui,work.output,false)
    work.control=work.markers()
  }
  // 重开不得重置用户目录、改变主进程身份或沿用另一套工作区凭据。
  work.scope()
  work.current(ui)
  assert.ok(folder===work.folder&&await app.evaluate(({app},{folder,profile})=>app.isPackaged&&
    app.getPath('userData')===profile&&app.getPath('sessionData')===profile&&app.getAppPath()===folder,{folder,profile}))
  const meter=join(profile,'meter.jsonl')
  work.sealMeter=()=>{work.meter=stamp(meter)}
  work.stable=()=>{
    work.scope()
    work.current(ui)
    assert.deepEqual(work.markers(),work.control)
    if(work.meter){
      assert.ok(stamp(meter)===work.meter)
      assert.deepEqual(usage(profile,['verify','verify','verify','verify','ask']),work.rows)
    }
  }
}

/** 启动原窗口并核实额外窗口数。只在第一次驱动发起提议，任何失败均停止本批，第二次没有持证投递或补发分支。 */
async function visit(work,{launch,runtime},reopen){
  work.scope()
  const ui=await launch({mode:'desk',runtime}),monitor=watchMainWindow(ui)
  try{
    const {page}=ui
    page.setDefaultTimeout(15000)
    ui.click=name=>button(page,name).click()
    work.ui=ui
    work.card=page.locator('[data-task-id]').filter({hasText:work.item.goal})
    work.editor=page.getByRole('dialog',{name:'任务分工',exact:true})
    await bindWorkspace(work,ui,reopen)
    work.check=()=>{
      monitor.check()
      assert.equal(ui.errors.length,0)
      work.stable()
    }
    work.check()
    if(reopen)await recall(work)
    else{
      await propose(work)
      await original(work)
      await replace(work)
      await confer(work)
      await reassign(work)
    }
    work.check()
  }finally{
    monitor.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  work.stable()
}

/** 同案普通 desk 双启。环回和实装来自父进程两条互斥通道，预检只返回合成计数，不能进入实装归档。 */
export async function succession({mode,stage,output,launch,runtime}){
  assert.ok(process.env.BANDI_W20_CANDIDATE==='1'&&process.env.BANDI_WIN_ACCEPTANCE===stage)
  assert.ok(stage==='stage'&&mode==='qsuccession-local'||stage==='installed'&&mode==='qsuccession')
  assert.ok(typeof runtime==='string'&&runtime===process.env.BANDI_CODEX_RUNTIME&&runtime.length&&runtime!=='{}')
  const parent=tmpdir()
  assert.ok(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'))
  // 认领新批次前不允许已有登记或占位，避免把既有工作区当作本次虚构根。
  const base=stamp(parent,false),shots=stamp(output,false)
  const scope=()=>assert.ok(tmpdir()===parent&&stamp(parent,false)===base&&stamp(output,false)===shots)
  const index=join(parent,'workspace-w20.json'),marker=join(parent,'.w20-created')
  for(const path of [index,marker])assert.ok(!lstatSync(path,{throwIfNoEntry:false}))
  assert.equal(readdirSync(output).length,0)
  const markers=()=>[stamp(index),stamp(marker,false)]
  const work={item:invitation(),scope,markers,output,items:[],stages:[],files:[],chain:[]}
  await visit(work,{launch,runtime},false)
  await visit(work,{launch,runtime},true)
  const files=successionShots.qsuccession.split(' ').map(name=>name+'.png')
  assert.deepEqual(work.files,files)
  assert.deepEqual(readdirSync(output).sort(),[...files].sort())
  // 只有当前普通工作区的任职提议获得外部答复。联系与变更是本机操作，不能宣称已经签收或验证成果。
  const local=stage==='stage'
  const 结果={场景:'T14',项目:1,任务:1,封闭提议:1,提议人:owner,现任:next,原交付:member,新交付:receiver,
    换任未改派:true,原任期出处失效:true,旧任职撤销:true,暂停步骤:1,联系对象:2,仅讨论:1,拟原方案变更:1,
    记录补充:1,确认前交付不变:true,独立确认改派:1,私聊排除:true,旧步骤封存:true,重开版本:[1,2],
    操作审批:0,执行调用:0,重开新增计量:0,额外窗口:0,截图:work.files,
    ...(local?{本机收件:work.rows.length,外部请求:0,实测用量:null}:{实传:work.rows})}
  const data={操作:'脚本代点',来源:local?'安装前本机原生客户端与合成回执':'真实第三方 Codex',结果}
  if(!local)successionProof(mode,data,()=>{})
  safeJson(data)
  return data
}

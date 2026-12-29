import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {dirname} from 'node:path'
import {execFileSync} from 'node:child_process'
import {mkdirSync,lstatSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {join,relative} from 'node:path'
import {chooseProjectDirectories,isolatedProfile} from './workspace-project-check.mjs'
import {button,chooseEngine,splitWork,runAudit} from './workspace-check-common.mjs'
import {stamp} from './native-project-check.mjs'
import {localGitTool} from './file-tools.mjs'

const project='青桐展台',developer='项目开发员',reviewer='独立复核员'
const limits=' 保留末尾 LF，只用相对文件名申请一次 apply_patch，不运行命令或其他工具，不读取其他文件，Antigravity 复核'
const columns=['room, phone, name','name, phone, room','name, room, phone']
const cases=columns.map(sequence=>"export const row = (name, room, phone) => ["+sequence+"].join(',');\n")
const outputRows=[['松柏','甲','101'],['花桥','','202'],['青石','乙','303']]
const filename='row.mjs'
const goal=project+'，Codex 开发，只修改 row.mjs 这一行，按姓名、电话、房间号排列，精确改为 '+cases[1].trim()+limits

/** 断言预期来自用户验收样本，与命令产生器相互独立。假分机号仅为本次临时库内的短数字。 */
function examples(version){
  return outputRows.map(([name,room,phone])=>{
    const expect=version===1?[name,phone,room]:[name,room,phone]
    const call='row('+[name,room,phone].map(value=>JSON.stringify(value)).join(',')+')'
    return [call,JSON.stringify(expect.join(','))]
  })
}
const acceptanceFor=version=>examples(version).map(([call,value])=>'文本断言：'+call+'='+value).join('\n')
const acceptance=acceptanceFor(1)
const undoCase={filename:'calc.mjs',cases:['export const add = n => n + 1;\n','export const add = n => n + 3;\n'],
  goal:project+'，Codex 开发，只修改 calc.mjs 这一行，将加一修成加三，精确改为 export const add = n => n + 3;'+limits,
  acceptance:'只改这一行，核对 add(-1)=2，add(0)=3，add(5)=8'}
const reviewCase={filename,cases,goal,acceptance}

/** 新建独立、无远端、无用户配置的单文件仓库。提交是本轮虚构基线，禁止把真实项目、历史或凭据交给任何一方。 */
export function fiction({root,git,profile},undo,existing=false) {
  const spec=undo?undoCase:reviewCase
  const {filename,cases}=spec,original=cases[0]
  assert.ok(git&&git===localGitTool()&&!relative(git,realpathSync.native(git)))
  const folder=join(root,'fiction'),empty=join(root,'empty'),file=join(folder,filename)
  if(!existing){mkdirSync(folder);mkdirSync(empty)}
  // 原题补核不得重建虚构文件、覆盖 Git 或接受指向别处的测试目录。
  for(const name of [folder,empty])assert.ok(lstatSync(name).isDirectory()&&realpathSync.native(name)===name)
  assert.equal(readdirSync(empty).length,0)
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:root,USERPROFILE:root,
    XDG_CONFIG_HOME:root,TMP:root,TEMP:root,GIT_CONFIG_GLOBAL:join(empty,'config'),GIT_CONFIG_NOSYSTEM:'1',
    GIT_ATTR_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'',GIT_CEILING_DIRECTORIES:root,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}
  /** 所有 Git 操作仅限本次虚构仓，屏蔽模板、钩子、自动换行和其他仓库配置。 */
  const local=(...args)=>execFileSync(git,['-c','core.hooksPath='+empty,'-c','core.autocrlf=false',
    '-c','user.name=Fiction','-c','user.email=fiction@example.invalid',...args],{cwd:folder,env,shell:false,
    windowsHide:true,encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']}).trim()
  if(!existing) {
    local('init','-b','main','--template='+empty)
    writeFileSync(file,original,{flag:'wx'})
    local('add','--',filename)
    local('commit','-m','虚构验收初始版')
  }else {
    assert.ok(!undo&&local('ls-tree','--name-only','HEAD')===filename)
    assert.equal(local('show','HEAD:'+filename),original.trim())
  }
  const head=local('rev-parse','HEAD'),id=stamp(folder)
  /** 限制每一步的输入和盘上效果，拒绝增删、目录替换、额外跟踪或未跟踪文件及外部远端。 */
  function verify(index=0) {
    assert.ok(id&&stamp(folder)===id&&local('rev-parse','HEAD')===head&&!local('remote'))
    assert.ok(readdirSync(folder).sort().join(',')==='.git,'+filename)
    const stat=lstatSync(file)
    assert.ok(stat.isFile()&&stat.nlink===1&&!relative(file,realpathSync.native(file)))
    assert.ok(readFileSync(file,'utf8')===cases[index])
    assert.ok(local('status','--porcelain')===(index?'M '+filename:''))
  }
  return {folder,profile,verify,local,...spec,undo}
}

/** 在用户界面分别建立开发与复核任职、授权同一目录。选择目录时的授权不替代执行前单独的写入许可。 */
async function create(ui,sample) {
  const {page,app,stage}=ui
  stage('创建虚构项目和两项独立任职')
  await button(page,'添加项目').click()
  const panel=page.getByRole('dialog',{name:'新建项目',exact:true})
  await panel.getByLabel('项目名称').fill(project)
  await panel.getByLabel('专属 Bot 名称').fill(developer)
  await panel.getByLabel('默认引擎').selectOption('Codex')
  await panel.getByLabel('代码开发').check()
  await panel.getByLabel('代码复核').uncheck()
  await chooseProjectDirectories({app,panel,sample,paths:[sample.folder]})
  await panel.getByLabel('授权访问 '+sample.folder,{exact:true}).check()
  await button(panel,'创建并进入').click()
  await panel.waitFor({state:'hidden'})
  // 复核人为另一身份，独立 ACP，不能继承项目负责人的工具权限和会话。
  await button(page,'添加任职').click()
  const appoint=page.getByRole('dialog',{name:'添加任职',exact:true})
  await appoint.getByLabel('创建专属 Bot').check()
  await appoint.getByLabel('专属 Bot 名称').fill(reviewer)
  await appoint.getByLabel('默认引擎').selectOption('Antigravity')
  await appoint.getByLabel('代码复核').check()
  await appoint.getByLabel('授权访问 '+sample.folder,{exact:true}).check()
  await button(appoint,'确认任职').click()
  await appoint.waitFor({state:'hidden'})
  await button(page,'快捷进入对话').click()
  await page.locator('.agentDesk').waitFor()
}

/** 从总管输入自然语言核对真实分工。先验自动建议，再逐项授权目录和验收，决不自动纠正错误的提议。 */
async function propose(ui,{goal,acceptance}) {
  const {page,stage}=ui
  stage('总管按点名建议开发和复核')
  const preview=await splitWork(page,goal)
  assert.equal(await preview.locator('.splitRow').count(),1)
  assert.ok((await preview.getByLabel('第1项范围').locator('option:checked').innerText()).startsWith(project))
  await button(preview,'生成独立草案').click()
  await preview.waitFor({state:'hidden'})
  const form=page.getByRole('dialog',{name:'任务分工',exact:true})
  const open=button(page,'打开草案').filter({visible:true}).first()
  await form.or(open).first().waitFor()
  if(!await form.isVisible())await open.click()
  stage('检查双任职引擎前序和授权目录')
  assert.equal(await form.getByLabel('任务目标',{exact:true}).inputValue(),goal)
  assert.ok(await form.getByLabel('步骤2依赖步骤1').isChecked())
  for(const [step,name,engine] of [[1,developer,'Codex'],[2,reviewer,'Antigravity']]) {
    assert.equal(await form.getByLabel('步骤'+step+'引擎').inputValue(),engine)
    assert.equal(await form.getByLabel('步骤'+step+'执行者').locator('option:checked').innerText(),name)
    const box=form.getByLabel('步骤'+step+'目录fiction',{exact:true})
    assert.ok(!await box.isChecked())
    await box.check()
  }
  await form.getByLabel('验收条件',{exact:true}).fill(acceptance)
  await form.getByLabel('交付负责人').selectOption({label:developer})
  stage('确认唯一交付人及两步分工')
  await button(form,'核对分工').click()
  await button(form,'确认分工').waitFor()
  const content=await form.innerText()
  assert.ok([developer,reviewer,acceptance,'独立复核'].every(s=>content.includes(s)))
  await button(form,'确认分工').click()
  await form.waitFor({state:'hidden'})
  await page.locator('.taskList .jobLink').filter({hasText:project,visible:true}).click()
  const card=page.locator('main [data-task-id]').filter({hasText:developer})
  await card.waitFor()
  assert.equal(await card.count(),1)
  const id=await card.getAttribute('data-task-id')
  assert.ok(id&&/^[0-9a-z_-]{1,100}$/i.test(id))
  return id
}

/** 只进入已关联的原始执行入口，核对时不得领取。后续实际投递需要在独立步骤再作决定。 */
async function previewRun(ui,id,{filename,cases,acceptance},index=1) {
  const {page,stage}=ui
  stage('核对开发输入和唯一原件')
  await button(page.locator('main [data-task-id="'+id+'"]'),'执行与回报').click()
  const queue=page.getByRole('dialog',{name:'执行队列',exact:true})
  await queue.locator('.queueItem').last().waitFor()
  assert.equal(await queue.locator('.queueItem').count(),2)
  await button(queue,'核对执行').click()
  const text=await queue.getByLabel('交给模型的全文').inputValue()
  assert.ok(text.includes(project)&&text.includes(filename)&&text.includes(cases[index-1].trim())&&text.includes(index===1?acceptance:secondAcceptance))
  assert.ok(!/([a-z]:[\\/]|https?:|\\\\|Bearer\s|authorization|api[_-]?key)/i.test(text))
  await button(queue,'确认并加入队列').waitFor()
  return {queue,text}
}

/** 先在空库预演到最后核对页。开发、实装使用同一路径，没有额外引擎或数据入口。 */
export async function prepareDevelopment(ui,{undo=false}={}) {
  const {page,app,profile,report}=ui
  assert.equal(await isolatedProfile(page,app),profile)
  const sample=fiction(ui,undo)
  await chooseEngine(ui)
  assert.ok(report.客户端.Antigravity)
  await create(ui,sample)
  const id=await propose(ui,sample)
  const preview=await previewRun(ui,id,sample)
  sample.verify()
  report.开发准备={独立任职:2,步骤:2,交付人:1,文件:1,开发:'Codex',复核:'Antigravity',初始改动:0}
  return {sample,id,...preview}
}

/** 仅本轮新建的虚构样本可由脚本代核，文件名、完整原文和唯一允许的新行必须逐一对应。 */
function checkPatch(detail,sample,index) {
  const {filename,cases}=sample
  const prior=cases[index-1],next=cases[index]
  sample.verify(index-1)
  const sha=createHash('sha256').update(prior).digest('hex')
  const [header,diff,extra]=detail.split('\n修改 '+filename+'\n')
  assert.ok(!extra&&header.includes('目录 '+sample.folder+'\n')&&header.endsWith('原件 SHA-256 '+sha))
  // 只接受一行原位更新。上下文行、额外块、其他文件、任意新增语句或移动都拒绝。
  const headerLines='--- a/'+filename+'\n+++ b/'+filename+'\n'
  const normalized=diff?.replaceAll('\r\n','\n')
  const patch=normalized?.startsWith(headerLines)?normalized.slice(headerLines.length):normalized
  assert.ok(patch&&/^@@ -1(?:,1)? \+1(?:,1)? @@\n/.test(patch))
  // 与原工作台的单行核对一致，补丁描述末尾可省换行，实际落盘后仍须核验文件末尾 LF。
  const expected='-'+prior+'+'+next,actual=patch.slice(patch.indexOf('\n')+1)
  assert.ok(actual===expected||actual===expected.slice(0,-1))
}

/** 用独立拼出的受限标准输入和命令逐字核对，命令不得引用工程脚本、网络、用户路径或其他程序。 */
async function checkCommand(ui,detail,sample,index) {
  const {filename,cases,undo}=sample
  sample.verify(index)
  const program=await ui.app.evaluate(()=>process.execPath)
  const cwd=dirname(program)
  assert.ok(!relative(program,realpathSync.native(program)))
  const args=['--permission','--no-addons','--disallow-code-generation-from-strings','--input-type=module','-']
  const command='程序 '+program+'\n参数 '+JSON.stringify(args)+'\n工作目录 '+cwd+
    '\nELECTRON_RUN_AS_NODE=1，系统目录沿用本机，禁用文件、扩展和子进程权限，不使用 shell。'
  const hash=createHash('sha256').update(cases[index]).digest('hex')
  const checks=undo?[-1,0,5].map(n=>'if (add('+n+') !== '+(n+3)+') throw Error("CHECK")'):
    examples(index).map(([call,value])=>'if ('+call+' !== '+value+') throw Error("CHECK")')
  const input=[cases[index],';',...checks,'process.stdout.write("PASS 3")'].join('\n')
  assert.ok(detail==='纯函数'+(undo?'数值':'文本')+'断言 3 项\n原件 '+filename+'\nSHA-256 '+hash+'\n'+command+'\n标准输入全文\n'+input)
}

/** 读取正在显示的独立决定。只认本次特定标题与两个选项，出现未知操作或执行已结束时立即停止。 */
async function decide(request,title,verify,allow=true) {
  const {queue}=request
  const approval=queue.getByRole('region',{name:title,exact:true})
  const failed=queue.locator('.queueItem').filter({has:queue.page().locator('.pill').filter({hasText:/^(已失败|待核实|已停止)$/})})
  await approval.or(failed).first().waitFor({timeout:request.timeout})
  assert.ok(await approval.isVisible())
  assert.equal(await approval.locator('button').count(),2)
  await verify(await approval.locator('pre').textContent())
  await button(approval,allow?'允许一次':'拒绝').click()
  await approval.waitFor({state:'hidden'})
}

/** 一次一个许可，先看真实核对页，再开启队列。计数在点击前持久化，命令中断后禁止猜测未发送。 */
async function authorize(ui,request,step) {
  const {queue}=request
  const allowance=queue.getByLabel('本任务调用额度'),capacity=queue.getByLabel('本机并发名额',{exact:true})
  // 单独撤销仅有一次开发，不为未授权的复核或重投留额外额度。
  if(await allowance.count())await allowance.fill(request.sample.undo?'1':'4')
  if(await capacity.count())await capacity.fill('2')
  // 每版只允许一次开发与一次复核，交付前审批、测试和退回均不借用本次决定。
  const key='派发-'+step
  writeFileSync(join(ui.root,key),new Date().toISOString(),{flag:'wx'})
  ui.report.确认入队.push(step)
  await button(queue,'确认并加入队列').click()
  await button(queue,'确认并加入队列').waitFor({state:'hidden'})
}

/** 在原任务核实写入回执后再单独授权三条文本断言。不能把模型说明或绿色按钮当成本机测试结果。 */
async function develop(ui,request,index) {
  const {sample,queue}=request
  ui.stage('第'+index+'版开发')
  sample.verify(index-1)
  await authorize(ui,request,'开发'+index)
  await decide(request,'允许修改文件？',detail=>checkPatch(detail,sample,index))
  ui.stage('第'+index+'版单独核对测试命令与标准输入')
  await decide(request,'允许执行此命令？',detail=>checkCommand(ui,detail,sample,index))
  const row=queue.locator('.queueItem').filter({hasText:developer})
  await row.locator('.pill').filter({hasText:/^(已完成|已失败|待核实)$/}).waitFor({timeout:request.timeout})
  assert.equal(await row.getAttribute('data-state'),'已完成')
  sample.verify(index)
  assert.equal(sample.local('diff','--name-only'),filename)
  ui.report.原件核对.push({版:index,文件名:filename,单行差异:true,写后读回:true,断言:3})
}

/** 核对送审限于本次虚构原件、差异、文本断言与任务要求。未取得独立复核结论或只得到模糊回答时终止。 */
async function review(ui,request,index,recheck) {
  const {sample,queue}=request
  ui.stage('第'+index+'版独立复核交接')
  const row=queue.locator('.queueItem').filter({hasText:reviewer})
  await button(row,'核对执行').click()
  const text=await queue.getByLabel('交给模型的全文').inputValue()
  assert.ok(text.includes('纯函数文本断言')&&text.includes('3 项通过。')&&text.includes(cases[index].trim()))
  assert.ok(!/([a-z]:[\\/]|https?:|Bearer\s|authorization|api[_-]?key)/i.test(text))
  sample.verify(index)
  // 补核与上次签收失败共用同版验收材料，实际发送及审批全文均须逐字对应前一次。
  if(recheck) {
    assert.equal(await queue.getByLabel('本任务调用额度').count(),0)
    await queue.getByText('本任务剩余 1 次。',{exact:true}).waitFor()
    assert.ok(createHash('sha256').update(text).digest('hex')===recheck.input)
  }
  await authorize(ui,request,(recheck?'补复核':'复核')+index)
  await decide(request,'允许交给 Antigravity 独立复核？',detail=>{
    sample.verify(index)
    if(recheck)assert.ok(createHash('sha256').update(detail).digest('hex')===recheck.detail)
    assert.ok(detail.includes('独立代码审核员')&&detail.includes('3 项通过。')&&detail.includes(filename))
    assert.ok(detail.includes(cases[index].trim())&&!/([a-z]:[\\/]|https?:|Bearer\s|authorization|api[_-]?key)/i.test(detail))
  })
  await row.locator('.pill').filter({hasText:/^(已完成|已失败|待核实)$/}).waitFor({timeout:request.timeout})
  if(request.failOnce&&!recheck&&index===2){
    assert.equal(await row.getAttribute('data-state'),'已失败')
    return
  }
  assert.equal(await row.getAttribute('data-state'),'已完成')
  sample.verify(index)
  const answer=await queue.getByLabel('本步回报').first().innerText()
  assert.ok(/^\[PASS\]\s*\n\s*\S/.test(answer.trim()))
  ui.report.原件核对.at(-1).回执首行与依据已核=true
  await button(queue,'关闭执行队列').click()
  await queue.waitFor({state:'hidden'})
}

/** 真机代测仅允许指定实装件、空白本轮样本和明确发送选项。离线联测必须是两份明确标识的本地协议端。 */
export async function checkDevelopment(ui,request,{send=false,offline=false,failOnce=false}={}) {
  const {report}=ui
  if(offline)assert.ok(!send&&!report.原件&&report.客户端.Codex==='1.0.0'&&report.客户端.Antigravity==='1.0.0')
  else assert.ok(send&&report.原件&&report.版本.startsWith('0.2.1'))
  request.timeout=offline?6500:190000
  report.确认入队=[]
  report.原件核对=[]
  await develop(ui,request,1)
  await review(ui,request,1)
  await handover(ui,request,1)
  await revise(ui,request)
  await develop(ui,request,2)
  assert.ok(!failOnce||offline&&!send)
  request.failOnce=failOnce
  await review(ui,request,2)
  if(failOnce)return
  await handover(ui,request,2)
  await auditDevelopment(ui,false)
}

const issues=['把列顺序调整为姓名、房间号、电话。','房间号为空时保留空列，电话仍在第三列。']
const secondAcceptance=acceptanceFor(2)
const revised=project+'，Codex 开发，只修改 row.mjs 中的一行，按退回意见精确改为 '+cases[2].trim()+limits

/** 本次脚本只能对原任务的两版固定虚构样本作决定，历史证据、测试回执、意见状态和文件缺一不可。 */
async function verifyEdition(panel,index) {
  const proof=panel.locator('.deliveryBody')
  await proof.locator('.deliveryChecks').first().waitFor({state:'attached'})
  const text=await proof.textContent()
  assert.ok(text&&[cases[index].trim(),'已实际写入','3 项通过。','退出码 0','[PASS]','Antigravity'].every(s=>text.includes(s)))
  if(index===2)assert.ok(issues.every(reason=>text.includes(reason)))
}

/** 首版在已提交待验收后退回。新版逐项核实，点击提交与验收时分别确认同一任务、文件和真实测试记录。 */
async function handover(ui,request,index) {
  const {page,report,stage}=ui,{sample,id}=request
  stage('第'+index+'版核实交付记录')
  const card=page.locator('main [data-task-id="'+id+'"]')
  await button(card,'查看交付').click()
  const panel=page.getByRole('dialog',{name:'交付与验收',exact:true})
  await verifyEdition(panel,index)
  if(index===2) {
    await button(panel,'已核实第 1 项').click()
    await button(panel,'已核实第 1 项').waitFor({state:'hidden'})
    assert.equal(await button(panel,'提交本版验收').count(),0)
    await button(panel,'已核实第 2 项').click()
    await button(panel,'已核实第 2 项').waitFor({state:'hidden'})
    report.仅解决一条时不得提交=true
  }
  sample.verify(index)
  await button(panel,'提交本版验收').click()
  await button(panel,'验收此版本').waitFor()
  if(index===1) {
    stage('明确退回第一版')
    await button(panel,'退回修改').click()
    await panel.getByLabel('退回意见').fill(issues.join('\n'))
    await button(panel,'确认退回').click()
    await panel.locator('.pill').filter({hasText:'交付 v1 · 已退回'}).waitFor()
    report.首版已退回=true
  } else {
    stage('验收第二版并回查原版证据')
    await verifyEdition(panel,index)
    sample.verify(index)
    await button(panel,'验收此版本').click()
    await panel.locator('.pill').filter({hasText:'交付 v2 · 已验收'}).waitFor()
    await button(panel,'查看旧版').click()
    await panel.locator('.deliveryHistory summary').filter({hasText:'交付 v1 · 分工 v1 · 已退回'}).click()
    await verifyEdition(panel,1)
    assert.equal(await button(panel,'验收此版本').count(),0)
    report.新版核实退回意见并验收=true
    report.旧版只读可回查=true
  }
  await button(panel,'关闭交付与验收').click()
  await panel.waitFor({state:'hidden'})
}

/** 刷新同一个已写入目录的索引，再从原卡修订目标和预期结果，禁止以新任务绕过退回和追踪。 */
async function revise(ui,request) {
  const {page,stage}=ui,{sample,id}=request
  stage('重新核对目录并在原分工提出变更')
  sample.verify(1)
  await button(page,'刷新索引 '+sample.folder).click()
  const card=page.locator('main [data-task-id="'+id+'"]')
  await button(card,'查看分工').click()
  const panel=page.getByRole('dialog',{name:'任务分工',exact:true})
  await button(panel,'提出变更').click()
  await panel.getByLabel('任务目标',{exact:true}).fill(revised)
  await panel.getByLabel('步骤1输入').fill(revised)
  await panel.getByLabel('步骤1名称').fill('调整列序，空房间号保留空列')
  await panel.getByLabel('验收条件',{exact:true}).fill(secondAcceptance)
  const text=await panel.innerText()
  assert.ok(issues.every(reason=>text.includes(reason)))
  // 新版步骤保留原依赖和独立审核人。刷新后目录仍须明确可选，旧账号、旧许可不具备本轮执行权。
  for(const i of [1,2])await panel.getByLabel('步骤'+i+'目录fiction',{exact:true}).check()
  assert.ok(await panel.getByLabel('步骤2依赖步骤1').isChecked())
  await button(panel,'核对分工').click()
  await button(panel,'确认变更').waitFor()
  assert.ok((await panel.innerText()).includes('空房间号保留空列'))
  await button(panel,'确认变更').click()
  await panel.waitFor({state:'hidden'})
  await card.getByText(/已确认分工 v2/).waitFor()
  Object.assign(request,await previewRun(ui,id,sample,2))
  assert.ok(issues.every(reason=>request.text.includes(reason)))
}

/** 与界面单独对照四次或一次实际预留。若操作未被受理、停止或费用未知，绝不将未核实的回合记作完成。 */
async function auditDevelopment(ui,undo) {
  const audit=await runAudit(ui)
  ui.report.队列核对=audit
  const expected=undo?1:ui.report.补核?5:4
  assert.ok(audit.预留数===expected&&audit.尝试数===expected&&audit.记录数===expected&&!audit.在途)
  audit.回合.forEach((row,index)=>{
    assert.ok(row.投递&&row.受理&&row.结束&&row.名额==='ended')
    const reviewer=index%2||index===4
    assert.equal(row.版,Math.min(2,Math.floor(index/2)+1))
    assert.equal(row.引擎,reviewer?'Antigravity':'Codex')
    assert.equal(row.终态,undo||expected===5&&index===3?'failed':'done')
    assert.equal(row.队列,row.终态)
    assert.deepEqual(row.审批,reviewer?['允许一次']:['允许一次',undo?'拒绝':'允许一次'])
  })
}

/** 单独一份新仓核对写入、拒绝命令、取消撤销后再重新预览与实际撤销。不能使用已验收的双版任务。 */
export async function checkUndo(ui,request,{send=false,offline=false}={}) {
  const {report,page,stage}=ui,{sample,queue,id}=request
  if(offline)assert.ok(!send&&!report.原件&&report.客户端.Codex==='1.0.0'&&report.客户端.Antigravity==='1.0.0')
  else assert.ok(send&&report.原件&&report.版本.startsWith('0.2.1'))
  report.确认入队=[]
  request.timeout=offline?6500:190000
  stage('单独写入许可后拒绝测试')
  await authorize(ui,request,'仅写入')
  await decide(request,'允许修改文件？',detail=>checkPatch(detail,sample,1))
  await decide(request,'允许执行此命令？',detail=>checkCommand(ui,detail,sample,1),false)
  await queue.locator('.queueItem[data-state="已失败"]').waitFor()
  sample.verify(1)
  await button(queue,'关闭执行队列').click()
  await queue.waitFor({state:'hidden'})
  stage('取消撤销保持原物再逐字核对逆向差异')
  const card=page.locator('main [data-task-id="'+id+'"]')
  await button(card,'查看交付').click()
  const panel=page.getByRole('dialog',{name:'交付与验收',exact:true})
  await panel.locator('.deliveryChecks').filter({hasText:'未许可'}).waitFor()
  assert.ok(!(await panel.locator('.deliveryChecks').textContent()).includes('退出码'))
  await button(panel,'预览撤销').click()
  await button(panel,'取消撤销').click()
  sample.verify(1)
  await button(panel,'预览撤销').click()
  await button(panel,'仅允许本次撤销').waitFor()
  const {cases,filename}=sample
  const reverse='--- a/calc.mjs\n+++ b/calc.mjs\n@@ -1,1 +1,1 @@\n-'+cases[1]+'+'+cases[0]
  assert.ok((await panel.locator('.deliveryFile').textContent()).includes(join(sample.folder,filename)))
  assert.ok((await panel.locator('.deliveryFile pre').textContent())===reverse)
  sample.verify(1)
  await button(panel,'仅允许本次撤销').click()
  await panel.locator('.pill').filter({hasText:'已撤销写入'}).waitFor()
  sample.verify()
  assert.equal(await button(panel,'预览撤销').count(),0)
  await button(panel,'关闭交付与验收').click()
  await panel.waitFor({state:'hidden'})
  await auditDevelopment(ui,true)
  report.撤销={命令已拒绝:true,无命令回执:true,取消不写:true,逐字反向核对:true,原件与初始版相同:true,工作树干净:true}
}

/** 重启只核对原卡、原件和既有回执，不能触发客户端重开或重复执行。 */
export async function restoredDevelopment(ui,request,undo=false) {
  const {page,stage,report}=ui
  const {id,sample}=request
  stage('重开原任务核对原件和独立回执')
  const previous=structuredClone(report.队列核对)
  sample.verify(undo?0:2)
  // 上次关闭时在原项目，桌面会优先恢复该页。先核对项目特有的工作卡，避免误点首屏尚未撤下的主会话卡。
  await page.locator('main [data-task-id="'+id+'"]').getByText('截止时间',{exact:true}).first().waitFor()
  const card=page.locator('main [data-task-id="'+id+'"]')
  await button(card,'查看交付').click()
  const panel=page.getByRole('dialog',{name:'交付与验收',exact:true})
  await panel.locator('.pill').filter({hasText:undo?'已撤销写入':'交付 v2 · 已验收'}).waitFor()
  if(!undo) {
    await verifyEdition(panel,2)
    await button(panel,'查看旧版').click()
    await panel.locator('.deliveryHistory summary').filter({hasText:'交付 v1 · 分工 v1 · 已退回'}).click()
    await verifyEdition(panel,1)
  }
  await auditDevelopment(ui,undo)
  assert.deepEqual(report.队列核对,previous)
  report.冷启同号无重发=true
}

/** 仅从原二版检查确证失败的第四次回合。取出前次预览和单独交接的摘要，不向控制端交还任何正文。 */
async function priorReview(ui) {
  const audit=await runAudit(ui)
  assert.deepEqual([audit.尝试数,audit.预留数,audit.记录数,audit.在途],[4,4,4,0])
  assert.deepEqual(audit.回合.map(o=>[o.版,o.引擎,o.终态]),[
    [1,'Codex','done'],[1,'Antigravity','done'],[2,'Codex','done'],[2,'Antigravity','failed']])
  assert.ok(audit.回合.every(row=>row.投递&&row.受理&&row.结束&&row.名额==='ended'))
  return ui.app.evaluate(({app},profile)=>{
    if(app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)throw Error('PROFILE')
    const file=process.getBuiltinModule('node:path').join(profile,'bandi-workspace.sqlite')
    const digest=text=>process.getBuiltinModule('node:crypto').createHash('sha256').update(text).digest('hex')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(file,{readOnly:true})
    try{
      db.exec('BEGIN')
      const edition=db.prepare("SELECT * FROM native_deliveries WHERE number=2 AND stage='rejected'").get()
      const saved=JSON.parse(edition.body).view
      if(saved.review.text||!saved.review.materials||saved.checks.status!=='passed'||digest(edition.body)!==edition.seal)throw Error('EDITION')
      const row=db.prepare("SELECT * FROM native_run_log WHERE attempt_id=? AND state='failed' AND engine='Antigravity'").get(saved.review.attemptId)
      const actions=JSON.parse(row.actions)
      if(actions.length!==1||actions[0].answer!=='允许一次'||row.answer||row.task_id!==edition.taskId)throw Error('ATTEMPT')
      return {id:edition.taskId,seal:edition.seal,detail:digest(actions[0].detail),input:digest(row.input)}
    }finally{db.close()}
  },ui.profile)
}

/** 在原队列追加一次额度，先核对失败记录。真实模式还要核对由本轮操作者预先固化的原件、交接和预览摘要。 */
export async function resumeReview(ui,request,pin) {
  const {page,report,stage}=ui,{sample}=request
  assert.ok(pin?report.原件&&report.允许真实发送:!report.原件&&request.failOnce)
  stage('回查同版两次开发一次复核成功和一次复核失败')
  const previous=await priorReview(ui)
  if(pin)for(const key of ['input','detail','seal'])assert.ok(previous[key]===pin[key])
  else assert.equal(previous.id,request.id)
  request.id=previous.id
  sample.verify(2)
  // 原卡从项目页定位。仅有这次明确失败的复核行可进入补核，不能向开发者再投一次。
  const card=page.locator('main [data-task-id="'+previous.id+'"]')
  await card.getByText('截止时间',{exact:true}).first().waitFor()
  await button(card,'执行与回报').click()
  const queue=request.queue=page.getByRole('dialog',{name:'执行队列',exact:true})
  const row=queue.locator('.queueItem[data-state="已失败"]').filter({hasText:reviewer})
  await row.waitFor()
  await queue.locator('.queueAllowance').getByText(/已用 4 \/ 4 次/).waitFor()
  assert.equal(await queue.locator('.queueItem').count(),2)
  stage('只追加一份调用额度并重新核对复核')
  await queue.getByLabel('追加调用数',{exact:true}).fill('1')
  await button(queue,'追加额度').click()
  await queue.locator('.queueAllowance').getByText(/已用 4 \/ 5 次/).waitFor()
  await button(row,'重试').click()
  await button(queue,'确认重试').click()
  await row.waitFor({state:'hidden'})
  // 重试只回到队列，确认执行前必须保持恰好四次原记录，真实与离线均不得自动领取。
  assert.deepEqual(await priorReview(ui),previous)
  report.补核={原失败保留:true,重试时未投递:true,追加额度:1}
  await review(ui,request,2,previous)
  await handover(ui,request,2)
  await auditDevelopment(ui,false)
}

/** 重新开窗核验第五次结算，不允许在已验收的原卡上再点任何投递按钮。 */
export async function verifyRecheck(ui,request){
  await restoredDevelopment(ui,request)
  await button(ui.page,'返回当前版').click()
  const prior=ui.page.locator('.deliveryBody .priorReview')
  await prior.waitFor()
  assert.equal(await prior.count(),1)
  await prior.locator('summary').click()
  assert.ok((await prior.innerText()).includes('交接记录见原步骤的执行记录'))
  ui.report.补核.前次记录可见=true
}

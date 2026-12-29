import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path'
import {localGitTool} from './file-tools.mjs'
import {location,normalExit} from './file-terminal.mjs'
import {button,stamp} from './native-project-check.mjs'

const filename='检出说明.ts'

/** 只传固定错误编号给调用方。路径、草稿、界面内容和外部程序诊断均不进入代测报告。 */
function check(ok,code) {
  if(!ok)throw Error('WORKSPACE_PROJECT_'+code)
}

/** 确认唯一主窗口与独立临时用户区，防止误在日常工作库里创建项目。每次原生选框还将重复核实该用户区。 */
export async function isolatedProfile(page,app) {
  check(process.platform==='win32'&&app.windows().length===1&&app.windows()[0]===page,'WINDOW')
  const profile=await app.evaluate(({app})=>app.getPath('userData')===app.getPath('sessionData')?app.getPath('userData'):'')
  const part=relative(realpathSync.native(tmpdir()),profile)
  check(profile&&part&&!isAbsolute(part)&&part.split(sep)[0]!=='..'&&stamp(profile),'PROFILE')
  // 按钮首次渲染早于服务建库和范围订阅。等待正式入口可用再认库，避免把过程中的空列表当成新库。
  await page.waitForFunction(()=>document.querySelector('button[aria-label="添加项目"]')?.disabled===false)
  const databases=readdirSync(profile).filter(name=>name.endsWith('.sqlite'))
  check(databases.includes('bandi-workspace.sqlite')&&databases.every(name=>
    ['bandi-workspace.sqlite','local-projects-v1.sqlite'].includes(name)),'DATABASE')
  check(await page.evaluate(()=>!!window.bandi.tools&&!!window.organization&&!!window.checkout&&!!window.manualTerminal),'BRIDGE')
  return profile
}

/** 在本次样本的第一份同名目录初始化本地空仓，只核对未跟踪变更。禁用外部模板、配置、远程和用户凭据。 */
function prepareGit(root,folder,git) {
  const empty=join(root,'空模板')
  check(git&&isAbsolute(git)&&git===localGitTool()&&lstatSync(git).isFile()&&!relative(git,realpathSync.native(git)),'GIT')
  mkdirSync(empty)
  const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:'',HOME:root,USERPROFILE:root,
    XDG_CONFIG_HOME:root,TMP:root,TEMP:root,GIT_CONFIG_GLOBAL:join(empty,'空配置'),GIT_CONFIG_NOSYSTEM:'1',
    GIT_ATTR_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'',GIT_CEILING_DIRECTORIES:root,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}
  execFileSync(git,['init','-b','main','--template='+empty],{cwd:folder,env,shell:false,windowsHide:true,timeout:10000,stdio:'ignore'})
}

/** 两个同名目录和同名文件有独立内容。整个样本只在本次临时用户区旁新建，核实原件后才允许移动第二个目录。 */
function prepare(profile,git) {
  const root=mkdtempSync(join(dirname(profile),'bandi-workspace-'))
  const parent=stamp(root),id=randomBytes(3).toString('hex')
  const [a,b]=['展台甲','展台乙'].map((name,index)=>{
    const folder=join(root,name,'展台'),file=join(folder,filename),text='// 虚构'+name+' '+id+'\n'
    mkdirSync(folder,{recursive:true})
    writeFileSync(file,text,{flag:'wx'})
    if(!index)prepareGit(root,folder,git)
    return {folder,text,identity:stamp(folder),original:stamp(file,true,true)}
  })
  /** 预览、终端和解绑各阶段均对照两份原件。先查目录身份，绝不在同名替身上读内容。 */
  function verify() {
    check(stamp(root)===parent,'PARENT')
    for(const row of [a,b]) {
      check(stamp(row.folder)===row.identity,'ROOT')
      const file=join(row.folder,filename)
      check(stamp(file,true,true)===row.original&&readFileSync(file,'utf8')===row.text,'FILE')
    }
  }
  /** 只在本次样本内搬移，保持同一末级名称。不清除原项目记录，由页面完成显式解绑、重选和任职核对。 */
  function moveSecond() {
    verify()
    const target=join(root,'新展台乙')
    mkdirSync(target)
    renameSync(b.folder,join(target,'展台'))
    b.folder=join(target,'展台')
    verify()
  }
  /** 模拟项目增加源码。只在本批首个样本仓里独占新建一个文件，预览和终端核对过的两份原件保持不变。 */
  function addSource() {
    verify()
    writeFileSync(join(a.folder,'新增核对.ts'),'// 新增虚构样本 '+id+'\n',{flag:'wx'})
    verify()
  }
  return {profile,a,b,verify,moveSecond,addSource,project:'虚构展台 '+id,empty:'无目录项目 '+id,member:'复核专员 '+id,
    draft:'本项目核对第二份展台说明 '+id,rule:'只引用本项目已核对的说明 '+id}
}

/** 沿用实装项目代测的原生选框做法。只替换一次可信选择，业务请求、索引、授权和回执都由应用实际处理。 */
async function choose({app,panel,sample,paths,children}) {
  sample.verify()
  // 父目录模式仅返回一项，在实际页面独立勾选子目录。不能把预先指定的两个根当作实测过父目录筛选。
  const parent=!!children,action=parent?'选择父目录':'选择项目目录'
  check(!parent||paths.length===1&&children.length>0,'PARENT_CHOICE')
  const reset=await app.evaluateHandle(({BrowserWindow,app,dialog},{profile,paths,parent})=>{
    const windows=BrowserWindow.getAllWindows()
    if(windows.length!==1||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile)throw Error('PROFILE')
    const original=dialog.showOpenDialog
    let calls=0,selected=false
    // 非本请求、非原主窗或额外调用一律取消，绝不打开其他文件夹或复用旧选择。
    const select=async(owner,options)=>{
      calls++
      const title=parent?'选择父目录':'选择项目目录或仓库'
      const props=parent?'openDirectory,dontAddToRecent':'openDirectory,multiSelections,dontAddToRecent'
      if(calls!==1||owner!==windows[0]||owner.isDestroyed()||options?.title!==title||
        options.properties?.join(',')!==props)return {canceled:true,filePaths:[]}
      selected=true
      return {canceled:false,filePaths:paths}
    }
    dialog.showOpenDialog=select
    return ()=>{
      if(dialog.showOpenDialog!==select)return false
      dialog.showOpenDialog=original
      return calls===1&&selected
    }
  },{profile:sample.profile,paths,parent})
  try {
    await button(panel,action).click()
    await button(panel,'预览目录').waitFor()
  } finally {
    const restored=await reset.evaluate(restore=>restore())
    await reset.dispose()
    check(restored,'PICKER')
  }
  if(parent){
    const preview=button(panel,'预览目录')
    check(await preview.isDisabled(),'PARENT_IMPLICIT')
    for(const name of children)await panel.getByLabel(name,{exact:true}).check()
    check(!await panel.getByLabel('小程序',{exact:true}).isChecked(),'MINI')
  }
  // 直接多选及父目录勾选后的预览仍由用户单独操作，授权复选框必须尚未选中。
  await button(panel,'预览目录').click()
  await panel.getByLabel('目录别名').last().waitFor()
  check(await panel.getByLabel('目录别名').count()===(children??paths).length,'PREVIEW')
}

// 交付和跨仓代测沿用同一选框校验。调用方提供本批 profile 与 verify()，在代选前核实原目录身份。
export {choose as chooseProjectDirectories}

/** 经侧栏创建普通组织项目。首任只获第一仓授权。零目录项目使用同一入口，无需任何引擎调用。 */
async function create(ui,withFolders) {
  const {page,app,sample:s}=ui
  await button(page,'添加项目').click()
  const panel=page.getByRole('dialog',{name:'新建项目',exact:true})
  await panel.getByLabel('项目名称').fill(withFolders?s.project:s.empty)
  if(withFolders) {
    await choose({app,panel,sample:s,paths:[s.a.folder,s.b.folder]})
    const first=panel.getByLabel('授权访问 '+s.a.folder,{exact:true})
    check(!await first.isChecked()&&!await panel.getByLabel('授权访问 '+s.b.folder,{exact:true}).isChecked(),'IMPLICIT')
    await first.check()
    await ui.shot?.(1024,'新建多目录项目')
  }
  await button(panel,'创建并进入').click()
  await panel.waitFor({state:'hidden'})
  const lead=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await lead.getByText(withFolders?/可见资料 1 份目录索引/:/可见资料 0 份目录索引/).waitFor()
  check(!await lead.getByLabel('消息草稿').inputValue(),'LEAD_DRAFT')
}

/** 从项目页逐项授予新成员第二仓的只读索引，再打开配置复核授权来源。默认能力与目录不得相互推导。 */
async function appoint({page,sample:s}) {
  await button(page,'添加任职').click()
  const panel=page.getByRole('dialog',{name:'添加任职',exact:true})
  await panel.getByLabel('创建专属 Bot').check()
  await panel.getByLabel('专属 Bot 名称').fill(s.member)
  await panel.getByLabel('代码复核').check()
  await panel.getByLabel('测试验证').check()
  await panel.getByLabel('授权访问 '+s.b.folder,{exact:true}).check()
  await button(panel,'确认任职').click()
  await button(page,'配置'+s.member).click()
  const edit=page.getByRole('dialog',{name:'配置任职',exact:true})
  check(!await edit.getByLabel(s.a.folder,{exact:true}).isChecked()&&await edit.getByLabel(s.b.folder,{exact:true}).isChecked(),'GRANT')
  // 查看或恢复原勾选不改变授权。只有实际更改后才允许确认，避免误使已核工作与联系人失效。
  check(await button(edit,'确认保存').isDisabled(),'UNCHANGED')
  await edit.getByLabel('测试验证').uncheck()
  await edit.getByLabel('测试验证').check()
  check(await button(edit,'确认保存').isDisabled(),'RESTORED')
  await edit.getByLabel('需求分析').check()
  await button(edit,'确认保存').click()
  await edit.waitFor({state:'hidden'})
}

/** 普通窗口缩窄时，先确认关键按钮可见可点，再从其前一项用键盘返回。不能靠脚本强制点击被遮挡的按钮。 */
async function keyboardCheck(page,panel,action) {
  await action.click({trial:true})
  await action.focus()
  await page.keyboard.press('Shift+Tab')
  check(await panel.evaluate(root=>root.contains(document.activeElement)),'FOCUS_LOST')
  await page.keyboard.press('Tab')
  // 焦点应确实回到原按钮，且点击位置没有被固定页脚、提示或其他浮层盖住。
  check(await action.evaluate(element=>{
    const {left,top,width,height}=element.getBoundingClientRect()
    return element===document.activeElement&&element.contains(document.elementFromPoint(left+width/2,top+height/2))
  }),'FOCUS_RETURN')
}

/** 只核对预览并取消这一份临时草案。任职只获授同名仓中的第二份，分工页仍须与目录列表、配置和确认页对应。 */
async function compareSources({page,shot},member,[first,second]) {
  await button(page,'拟定分工').click()
  const panel=page.getByRole('dialog',{name:'任务分工',exact:true})
  await panel.getByLabel('任务目标',{exact:true}).fill('核对本次同名目录')
  await panel.getByLabel('验收条件',{exact:true}).fill('仅使用本次勾选的一份说明')
  await panel.getByLabel('交付负责人').selectOption({label:member})
  // 即使另一份同名目录不属于本次执行者，其余清单也不能失去识别原件所需的短号。
  await panel.getByLabel('步骤1执行者').selectOption({label:member})
  await panel.getByLabel('步骤1名称').fill('核对虚构说明')
  await panel.getByLabel('步骤1输入').fill('核对展台的说明')
  check(!await panel.getByLabel('步骤1目录'+first,{exact:true}).count(),'OTHER_FOLDER')
  await panel.getByLabel('步骤1目录'+second,{exact:true}).check()
  await button(panel,'核对分工').click()
  await button(panel,'确认分工').waitFor()
  const preview=await panel.innerText()
  check(preview.includes(member)&&preview.includes(second)&&!preview.includes(first),'PLAN_SOURCE')
  // 接手栏过去独立拼接索引前缀，主栏核对正确也可能对不上目录列表。两处都必须指向本次明确授权的同一仓。
  const visible='可见目录　'+second+' · 索引 '
  check((await panel.locator('.planSummary').innerText()).includes(visible),'HANDOVER_SOURCE')
  await shot?.(1280,'同名目录与任职核对')
  await keyboardCheck(page,panel,button(panel,'取消草案'))
  // 确认会产生工作，故本项止于核对。仅撤销刚保存的虚构草案，避免影响后续任职核对。
  await button(panel,'取消草案').click()
  await panel.getByLabel('取消原因',{exact:true}).fill('本次只核对同名来源')
  await button(panel,'确认取消').click()
  await panel.waitFor({state:'hidden'})
}

/** 刻意给两位成员相同名称和不同的同名目录。列表、换任、配置、分工与撤任都必须能按同一标识相互核对。 */
async function distinguish(ui) {
  const {page,sample:s}=ui,base=s.project+'负责人'
  const labels=await page.locator('.orgResourceActions b').allTextContents()
  check(labels.length===2&&labels[0]!==labels[1],'DIRECTORY_LABELS')
  await button(page,'添加任职').click()
  const panel=page.getByRole('dialog',{name:'添加任职',exact:true})
  await panel.getByLabel('创建专属 Bot').check()
  await panel.getByLabel('专属 Bot 名称').fill(base)
  await panel.getByLabel('项目跟进').check()
  await panel.getByLabel('代码复核').check()
  // 首任已获授第一仓。新任职只允许使用第二仓，向用户显示的短号须在预览或刷新后保持一致。
  await panel.getByLabel('授权访问 '+s.b.folder,{exact:true}).check()
  await button(panel,'确认任职').click()
  await panel.waitFor({state:'hidden'})
  const names=(await page.locator('.orgStep .flex>b').allTextContents()).filter(name=>name.startsWith(base+' · '))
  check(names.length===2&&names[0]!==names[1],'MEMBER_LABELS')
  await button(page,'配置'+names[1]).click()
  const edit=page.getByRole('dialog',{name:'配置任职',exact:true})
  check(!await edit.getByLabel(s.a.folder,{exact:true}).isChecked()&&await edit.getByLabel(s.b.folder,{exact:true}).isChecked(),'DUP_GRANT')
  const selected=edit.locator('.orgPick').filter({has:page.getByLabel(s.b.folder,{exact:true})})
  check((await selected.innerText()).includes(labels[1])&&(await edit.innerText()).includes(names[1]),'CONFIG_LABELS')
  await ui.shot?.(1024,'同名角色逐项授权')
  await keyboardCheck(page,edit,button(edit,'取消'))
  await page.keyboard.press('Escape')
  await edit.waitFor({state:'hidden'})
  check(await button(page,'配置'+names[1]).evaluate(element=>element===document.activeElement),'FOCUS_EXIT')
  // 现任不会列入候选，即便去掉现任后只余一位同名候选，也必须显示原短号。
  await button(page,'更换负责人').click()
  const lead=page.getByRole('dialog',{name:'更换负责人',exact:true})
  await lead.getByLabel('候选负责人').selectOption({label:names[1]})
  await button(lead,'预览换任').click()
  await button(lead,'确认换任').waitFor()
  check((await lead.innerText()).includes(names[0]+' → '+names[1]),'LEAD_LABELS')
  await button(lead,'取消').click()
  await compareSources(ui,names[1],labels)
  // 仅撤回本次增加的第二位成员，原任和原授权保留。恢复唯一名称后不再显示多余编号。
  await button(page,'撤销'+names[1]+'的任职').click()
  const remove=page.getByRole('dialog',{name:'撤销任职',exact:true})
  check((await remove.innerText()).includes(names[1]),'REMOVE_LABEL')
  await button(remove,'确认撤销').click()
  await remove.waitFor({state:'hidden'})
  await button(page,'配置'+base).waitFor()
}

/** 使用本项目专属成员草稿提议规则，先取消再编辑确认。不会向客户端发题，也不会派发任务或保存真实资料。 */
async function remember({page,sample:s}) {
  await button(page,'联系'+s.member).click()
  const panel=page.getByRole('region',{name:'成员对话',exact:true})
  await panel.getByLabel('消息草稿').fill(s.draft)
  await button(panel,'保存草稿').click()
  await panel.getByText('已同步',{exact:true}).waitFor()
  // 防止仅凭草稿保存就写入规则。取消后另行编辑，确认记录应与原草稿可区分。
  await button(panel,'用本次草稿提议记忆').click()
  await button(panel,'取消提议').click()
  check(!await panel.getByLabel('规则内容').inputValue()&&!await button(panel,'撤销记忆').count(),'CANCEL_RULE')
  await panel.getByLabel('规则内容').fill(s.rule)
  await button(panel,'确认记忆').click()
  await panel.getByText(s.rule,{exact:true}).waitFor()
}

/** 在零目录项目从负责人对话保存一份用户分工草案。先查看本地检测结果，既不扫描客户端，也不开始任务。 */
async function localDraft(page) {
  await button(page,'检查引擎').click()
  const checkup=page.getByRole('dialog',{name:'项目引擎检查',exact:true})
  await checkup.getByText(/^本机默认 ·/).waitFor()
  check(await checkup.locator('[data-engine]').count()===2,'CLIENTS')
  await button(checkup,'返回项目').click()
  const lead=page.getByRole('region',{name:'项目负责人对话',exact:true})
  const goal='整理本次虚构展台的布置说明'
  await lead.getByLabel('消息草稿').fill(goal)
  await button(lead,'保存草稿').click()
  await lead.getByText('已同步',{exact:true}).waitFor()
  await button(lead,'用本条拟定分工').click()
  const panel=page.getByRole('dialog',{name:'任务分工',exact:true})
  check(await panel.getByLabel('任务目标',{exact:true}).inputValue()===goal,'DRAFT_GOAL')
  await panel.getByLabel('验收条件',{exact:true}).fill('列出两种可比较的展台布置方式。')
  await button(panel,'保存草案').click()
  await panel.getByText('草案已保存',{exact:true}).waitFor()
  await button(panel,'关闭任务分工').click()
  await panel.waitFor({state:'hidden'})
  await button(page,'打开草案').waitFor()
}

/** 以当前可见的成员、任职规则和已保存草稿核对切换。切回同一项目需要重新验证，而不是隐藏旧页面。 */
async function revisit(ui) {
  const {page,sample:s}=ui
  await create(ui,false)
  check(!await page.getByText(s.rule,{exact:true}).count()&&!await button(page,'联系'+s.member).count(),'OTHER')
  await localDraft(page)
  await button(page,s.project).click()
  const panel=page.getByRole('region',{name:'成员对话',exact:true})
  await panel.getByText(s.rule,{exact:true}).waitFor()
  if(ui.reload) {
    await page.reload()
    await panel.getByText(s.rule,{exact:true}).waitFor()
  }
  check(await panel.getByLabel('消息草稿').inputValue()===s.draft,'RESTORE')
  await button(panel,'撤销记忆').click()
  await button(panel,'确认撤销记忆').click()
  await panel.getByText(s.rule,{exact:true}).waitFor({state:'hidden'})
  await button(panel,'核对本地输入').click()
  // 撤销后的输入不应保留旧规则，仍有且仅有第二份已授权索引。
  const input=page.getByRole('dialog',{name:'本地输入核对',exact:true})
  await input.getByText('已确认的任职规则 · 0',{exact:true}).waitFor()
  check(await input.getByText(s.b.folder,{exact:true}).count()===1&&!await input.getByText(s.a.folder,{exact:true}).count(),'INPUT')
  await input.press('Escape')
  await input.waitFor({state:'hidden'})
}

/** 只在已绑定的两项之间切换。逐个核对当前目录的真实路径、同名文件原文与 Git 状态，不从页面文字推算文件位置。 */
async function preview(page,row,index) {
  const desk=page.locator('.checkoutPage')
  const chooser=desk.getByLabel('当前目录',{exact:true})
  await chooser.selectOption({index})
  await desk.locator('.fileToolbar bdi').filter({hasText:row.folder}).waitFor()
  await button(desk,filename).click()
  const text=await desk.locator('.fileDocument pre').textContent()
  check(text===row.text,'CONTENTS')
  await desk.locator(index===1?'[data-git="ready"]':'[data-git="none"]').waitFor()
  // 未提交仓也必须能核实当前未跟踪内容。第二份普通目录不得继承该仓的状态或变更正文。
  if(index===1) {
    await button(desk,'工作区变更').click()
    await button(desk,'查看差异 '+filename).click()
    check(await desk.locator('.filePatch pre').textContent()==='+'+row.text,'PATCH')
  } else check(!await desk.locator('.filePatch').count(),'OTHER_PATCH')
}

/** 通过真实键盘让本次终端回显当前目录。切换可见文件后再次核对终端仍在第一仓，随后只结束这一个本次会话。 */
async function terminal({page,sample:s}) {
  const dock=page.getByRole('region',{name:'手动终端',exact:true})
  check(await button(dock,'打开终端').getAttribute('title')===s.a.folder&&!await dock.locator('.manualTools .pill').count(),'TERMINAL_TARGET')
  await button(dock,'打开终端').click()
  await dock.locator('.manualTools .pill').filter({hasText:'运行中'}).waitFor()
  try {
    check(await dock.locator('.manualOrigin').getAttribute('title')===s.a.folder,'TERMINAL_OWNER')
    await page.waitForFunction(()=>document.querySelector('.manualScreen textarea')?.readOnly===false)
    const input=dock.getByLabel('手动终端输入',{exact:true})
    await input.focus()
    check(await input.evaluate(node=>document.activeElement===node&&!node.readOnly),'TERMINAL_FOCUS')
    // 只用固定内置命令，不执行样本文件和外部程序，不将目录或用户输入拼入命令。
    await page.keyboard.type('prompt FILE$G')
    await page.keyboard.press('Enter')
    await location(page,basename(s.a.folder))
    await preview(page,s.b,2)
    check(await dock.locator('.manualOrigin').first().getAttribute('title')===s.a.folder&&
      await button(dock,'打开终端').getAttribute('title')===s.b.folder,'TERMINAL_SWITCH')
    await location(page,basename(s.a.folder))
  } finally {
    // 只在一份会话、初始位置完全匹配时结束，避免异常中误关闭其他用户终端。
    if(await dock.locator('.manualTools .pill').count()===1&&
      await dock.locator('.manualTools .pill').getAttribute('title')===s.a.folder)await normalExit(page)
  }
}

/** 移走普通目录后经文件刷新发现失效。确认解绑并选择新位置，旧权限不得复活，另一同名仓仍可用。 */
async function rebind({page,app,sample:s}) {
  const old=s.b.folder
  s.moveSecond()
  await button(page,'刷新文件').click()
  await page.getByText(/原目录已移动、被替换或不可访问/).waitFor()
  await button(page,'返回项目').click()
  await button(page,'刷新索引 '+old).click()
  const oldRow=page.locator('.reviewBox>.source').filter({has:page.getByText(old,{exact:true})})
  await oldRow.getByText(/目录已变化或不可访问/).waitFor()
  const alias=await oldRow.locator('.orgResourceActions b').innerText()
  check(/^展台 · [a-f0-9]{6,12}$/.test(alias),'ALIAS')
  await button(oldRow,'解绑'+alias).click()
  const remove=page.getByRole('dialog',{name:'解除关联',exact:true})
  await remove.getByText(/手动终端/).waitFor()
  await button(remove,'确认解绑').click()
  await remove.waitFor({state:'hidden'})
  await button(page,'关联目录').click()
  const panel=page.getByRole('dialog',{name:'关联目录',exact:true})
  await choose({app,panel,sample:s,paths:[s.b.folder]})
  await button(panel,'确认关联').click()
  await panel.waitFor({state:'hidden'})
  await button(page,'配置'+s.member).click()
  const edit=page.getByRole('dialog',{name:'配置任职',exact:true})
  check(!await edit.getByLabel(s.b.folder,{exact:true}).isChecked()&&!await edit.getByLabel(old,{exact:true}).count(),'REGRANT')
  await edit.getByLabel(s.b.folder,{exact:true}).check()
  await button(edit,'确认保存').click()
  await edit.waitFor({state:'hidden'})
  await button(page,'文件与终端').click()
  await preview(page,s.b,2)
  await preview(page,s.a,1)
  await button(page,'返回项目').click()
  s.verify()
}

/** 原位置增加文件后切回项目，先发现内容变化，只更新点选的原仓。另一同名目录的索引与成员授权都不能跟着变。 */
async function refresh({page,sample:s}) {
  const rows=page.locator('.reviewBox>.source')
  const first=rows.filter({has:page.getByText(s.a.folder,{exact:true})})
  const second=rows.filter({has:page.getByText(s.b.folder,{exact:true})})
  const original=await second.locator('.reference .small').allTextContents()
  // 通过离开再进入触发真实重查，不能靠测试直接向页面推送目录失效状态。
  await button(page,s.empty).click()
  await button(page,'打开草案').waitFor()
  s.addSource()
  await button(page,s.project).click()
  await first.getByText(/目录内容已变化/).waitFor()
  // 首仓重新可用且次仓仍保留旧版本，证明按选定原件刷新。
  await button(first,'刷新索引 '+s.a.folder).click()
  await first.locator('.reference').first().waitFor()
  check(original.length&&JSON.stringify(await second.locator('.reference .small').allTextContents())===JSON.stringify(original),'INDEX')
  await button(page,'配置'+s.member).click()
  const edit=page.getByRole('dialog',{name:'配置任职',exact:true})
  check(!await edit.getByLabel(s.a.folder,{exact:true}).isChecked()&&await edit.getByLabel(s.b.folder,{exact:true}).isChecked(),'INDEX_GRANT')
  await edit.press('Escape')
  await edit.waitFor({state:'hidden'})
}

/** 先核对换任影响，再撤销现任、明确补任。成员私聊、旧任期和新任期须保持独立，最后恢复原负责人身份。 */
async function changeLead({page,sample:s}) {
  /** 每次使用用户看到的候选和本次预览结果。不得凭姓名直接请求负责人变更。 */
  async function change(name,replacing) {
    const title=replacing?'更换负责人':'补任负责人'
    await button(page,title).click()
    const panel=page.getByRole('dialog',{name:title,exact:true})
    await panel.getByLabel('候选负责人').selectOption({label:name})
    await button(panel,'预览换任').click()
    await panel.getByText(/原任务的交付人保持不变/).waitFor()
    await button(panel,replacing?'确认换任':'确认补任').click()
    await panel.waitFor({state:'hidden'})
    const lead=page.getByRole('region',{name:'项目负责人对话',exact:true})
    await lead.getByRole('heading',{name:name+' · '+s.project,exact:true}).waitFor()
    check(!await lead.getByLabel('消息草稿').inputValue(),'TERM')
  }
  await change(s.member,true)
  await button(page,'撤销'+s.member+'的任职').click()
  const panel=page.getByRole('dialog',{name:'撤销任职',exact:true})
  await panel.getByText(/项目负责人将变为待指定/).waitFor()
  await button(panel,'确认撤销').click()
  await panel.waitFor({state:'hidden'})
  await change(s.project+'负责人',false)
  check(!await button(page,'联系'+s.member).count(),'REVOKED')
}

/** 在调用方新开的临时 Windows 主窗进行离线代测。可传 git、shot(宽度,名称)、reload 和 stage(阶段名)。
 * 仅代选本次新建目录，不注入任务、答案和权限。保留本次虚构项目供调用方继续截图和核对，绝不关闭原应用。 */
export async function checkWorkspaceProjects(page,app,options={}) {
  let stage='准备'
  /** 调用方可记录阶段。原生选框和 UI 操作失败时只报告固定环节，不回显绝对路径或 Playwright 原文。 */
  function progress(name) {
    stage=name
    options.stage?.(name)
  }
  try {
    const profile=await isolatedProfile(page,app)
    const sample=prepare(profile,options.git??localGitTool())
    const ui={page,app,sample,shot:options.shot,reload:options.reload===true}
    progress('同名多目录项目')
    await create(ui,true)
    progress('同名成员与目录逐项核对')
    await distinguish(ui)
    await appoint(ui)
    progress('任职记忆与同窗切换')
    await remember(ui)
    await revisit(ui)
    await ui.shot?.(1280,'原项目任职')
    progress('同名文件与本地差异')
    await button(page,'文件与终端').click()
    await preview(page,sample.a,1)
    await ui.shot?.(1440,'同名仓与文件差异')
    progress('终端与文件切换')
    await terminal(ui)
    progress('移动失效与重选')
    await rebind(ui)
    progress('原目录变化与单项刷新')
    await refresh(ui)
    progress('换任撤权与补任')
    await changeLead(ui)
    sample.verify()
    check(app.windows().length===1&&app.windows()[0]===page,'FINAL_WINDOW')
    return {项目:2,同名目录:2,同名成员核对:true,零目录项目:1,已取消分工预览:1,本地分工草案:1,发送任务:0,本地Git差异:true,终端原目录:true,
      重选后另行授权:true,仅刷新原目录:true,原配置不重签:true,任职记忆撤销:true,换任撤权补任:true,同窗定位:true,重载定位:ui.reload}
  } catch(error) {
    if(error instanceof Error&&/^WORKSPACE_PROJECT_[A-Z_]+$/.test(error.message))throw error
    throw Error('项目代测未通过 · '+stage)
  }
}

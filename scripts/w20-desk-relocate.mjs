import {randomBytes} from 'node:crypto'
import {lstatSync,mkdtempSync,readdirSync,renameSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {ledger,reopenSelection,versionOf} from './w20-desk-material.mjs'
import {identity} from './w20-project-originals.mjs'
import {checkImage,safeJson} from './win-report.mjs'

const file='周一例会.md',location='第 3 段',project='虚构灯会物料'
const projectText='仅核对本项目的道具清单。'
const unavailable='不可读，请核对位置、大小、编码或表格格式'
const reason='资料已变化或不可读，请移除或重新选择'
const labels=['T08-移位前原段-1440','T08-项目无个人选材-1280','T08-移位后原位置-1024']
export const relocateShots=Object.freeze({'desk-relocate':labels.join(' ')})

/** 只向外层报告固定诊断。错误不附带草稿、文件身份、题号或用户路径。 */
function requireFact(ok,point){
  if(!ok)throw Error('MATERIAL_'+point)
}

/** 只接收本轮有 Git、零投递的普通入口。缺位、重选或改用无引擎重开组的报告一律不算移位证据。 */
export function relocateProof(mode,data){
  requireFact(mode==='desk-relocate'&&same(data,{操作:'脚本代点',来源:'独立工作区入口',原生角色:'desk',有Git:true,
    双仓绑定:0,系统选材:1,资料段数:1,同一公共身份:true,项目本地核对:1,项目带入附件:0,项目授权目录:0,
    项目任职规则:0,原选段回查:2,同一引用原件:true,移动原件:1,原位置失效:true,原段与版本保留:true,
    原预览不可读:true,核对已阻断:true,原稿逐字相同:true,任务:0,受理:0,外发:0,主窗新增:0,
    截图:labels.map(label=>label+'.png')}),'RELOCATE_PROOF')
  return true
}

/** 首启前固定父根与空截图目录。不接收已经开过库的批次，断裂链接、旧工作区目录同样算占用。 */
export function reserve({mode,stage,output}){
  requireFact(mode==='desk-relocate'&&process.env.BANDI_W20_CANDIDATE==='1'&&stage===process.env.BANDI_WIN_ACCEPTANCE&&
    ['installed','stage'].includes(stage),'MODE')
  const parent=tmpdir()
  requireFact(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'),'PARENT')
  const ids=()=>[identity(parent),identity(output)],before=ids()
  // 控制器须在本次检查之后独占建立工作区和标记，不能在恢复现场移动资料。
  requireFact(!readdirSync(output).length&&!readdirSync(parent).some(name=>/^bandi-org-/i.test(name))&&
    ['.w20-created','workspace-w20.json'].every(name=>!lstatSync(join(parent,name),{throwIfNoEntry:false})),'FRESH')
  let used=false
  /** 只接受这次启动的工作区。绑定失败亦消费本批机会，不能传入另一份库重试。 */
  return ui=>{
    requireFact(!used,'OCCUPIED')
    used=true
    const guard=()=>requireFact(tmpdir()===parent&&same(ids(),before),'CHANGED')
    guard()
    return bind(ui,parent,guard)
  }
}

/** 以受控启动器创建的唯一原件作为基准。原路径永久留给 ledger 核实引用；仅物理核验随移位切换位置。 */
function bind(ui,parent,guard){
  const {root,profile,database}=ui
  requireFact(dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&profile===join(root,'profile')&&
    database===join(profile,'bandi-p3-review.sqlite'),'SCOPE')
  const sample=join(root,'虚构资料'),path=join(sample,file)
  const anchors=()=>[identity(root),identity(sample),identity(profile),identity(database,true),
    identity(join(parent,'.w20-created')),identity(join(parent,'workspace-w20.json'),true)]
  // 控制器新建的普通资料同一时刻只有四件。只核对目录清单，不读取其余三件原文。
  const files=[file,'周三评审.md','本周任务清单.xlsx','不可读.md']
  const start=anchors(),source=identity(path,true),version=versionOf(path,source)
  let attempted=false,folder,mark,target,moved=false
  /** 任何重新绑定、跨卷或文件变动都中止本批。移动后必须原处空缺、新处同件同版本，不能用同名重建替代。 */
  function check(current){
    guard()
    requireFact(current.root===root&&current.profile===profile&&current.database===database&&current.git===true&&
      current.acceptance==='desk'&&!current.project&&current.projectDelivery===false&&same(anchors(),start),'ROLE')
    const names=files.filter(name=>!moved||name!==file)
    if(folder){
      names.push(basename(folder))
      requireFact(same(identity(folder),mark)&&same(readdirSync(folder),moved?[basename(target)]:[]),'DESTINATION')
    }
    // 原文件号、时间和原始字节共用普通选段的版本算法，只有旧路径地址允许失效。
    requireFact(same(readdirSync(sample).sort(),names.sort())&&(!moved||!lstatSync(path,{throwIfNoEntry:false})),'CONTENTS')
    requireFact(versionOf(moved?target:path,source)===version,'VERSION')
    for(const name of ['meter.jsonl','context.json','memory.json'])
      requireFact(!lstatSync(join(profile,name),{throwIfNoEntry:false}),'METER')
  }
  check(ui)
  /** 移位只有一次机会。限定同一资料根下独占创建的空目录，目标名再独立随机，失败保留现场，不回补或清理。 */
  function move(){
    requireFact(!attempted,'REPEAT')
    attempted=true
    check(ui)
    folder=mkdtempSync(join(sample,'移存-'))
    mark=identity(folder)
    // 不使用外部命令或跨卷复制。临近改名再次同步检查父根、原件及空目标，避免同名文件被覆盖。
    requireFact(dirname(folder)===sample&&mark[0]===source[0],'DESTINATION')
    target=join(folder,randomBytes(24).toString('hex')+'.md')
    check(ui)
    requireFact(!lstatSync(target,{throwIfNoEntry:false}),'COLLISION')
    renameSync(path,target)
    moved=true
    check(ui)
    return 1
  }
  return {check,move,path,version}
}

/** 仅由本批应用在只读事务核对。双重绑定个人和项目同一公共身份，独立核实没有授权、任务、规则及项目问答。 */
export function projectScope({app},{profile,database,project,projectText}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('MATERIAL_PROFILE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true,allowExtension:false})
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('MATERIAL_DB')
    const empty=['org_grants','org_resources','org_rules','organization_answers','plan_drafts','lead_tasks','queue_items']
    // 禁止以另建同名成员、另选范围、成员私聊或他人任期的空草稿充当有效隔离。
    if(empty.some(name=>db.prepare('SELECT count(*) n FROM '+name).get().n!==0)||
      db.prepare("SELECT count(*) n FROM org_scopes WHERE kind='project'").get().n!==1)throw Error('MATERIAL_PROJECT')
    const row=db.prepare("SELECT count(*) n FROM org_scopes s JOIN org_posts p ON p.scope=s.id AND p.id=s.leadId "+
      "JOIN org_bots b ON b.id=p.botId AND b.home IS NULL AND b.name='资料 Bot' "+
      "JOIN org_lead_terms t ON t.scope=s.id AND t.postId=p.id AND t.leadRevision=s.leadRevision "+
      "JOIN chats c ON c.bot=p.botId AND c.title='主会话' JOIN scopes a ON a.id=c.scope AND a.kind='personal' "+
      "JOIN sources r ON r.scope=a.id AND r.chat=c.id WHERE s.kind='project' AND s.name=? AND s.id<>c.scope "+
      "AND p.active=1 AND p.botId='research' AND p.draft='' AND t.endedAt IS NULL AND t.draft=?").get(project,projectText)
    if(row.n!==1)throw Error('MATERIAL_OWNER')
    return true
  }finally{db.close()}
}

/** 仅检查本地输入核对的实际可见内容。零目录与零规则须同属新任职，隐藏的个人附件或残留正文也不能出现。 */
export function checkProject(view){
  requireFact(view.heading===project+' · 资料 Bot · Codex'&&view.draft===projectText&&view.local===true&&
    same(view.titles,['已确认的任职规则 · 0','已授权的目录索引 · 0']),'INPUT')
  requireFact(view.attachments===0&&view.excerpts===0&&view.personal===false,'LEAK')
}

/** 对照失效后的三处反馈。详情保留原段及版本，预览不再给出正文，核对必须因来源不可读而阻断。 */
export function checkFailure(view,version){
  requireFact(/^[a-f0-9]{64}$/.test(version)&&view.detail===location+' · '+version.slice(0,10)&&
    view.name===file&&view.warning===unavailable&&view.chip===file+' · '+unavailable,'LOCATION')
  requireFact(view.previewName===file&&view.previewError===unavailable&&view.previewVersion===version.slice(0,10)&&
    view.parts===0&&view.selectable===0&&view.confirmDisabled===true,'UNREADABLE')
  requireFact(view.reason===reason&&view.original===true&&view.review===0&&view.sendDisabled===true&&
    same(view.session,{state:'idle'}),'BLOCK')
}

/** 每张图按预期顺序独占保存。草稿题号与文件版本仅用于内存比对，末图只遮住版本后缀，留下真实原段位置。 */
async function capture(ui,data){
  const {page}=ui,label=labels[data.files.length],width=Number(label.split('-').at(-1))
  data.check(ui)
  safeJson(await page.locator('body').innerText())
  const mask=[page.locator('textarea,.questionBody p,aside.right .reference .small')]
  let style=''
  if(width===1024){
    // 对话抽屉原位置和版本共用一个文本节点，按实际原段的文字边界遮罩。不能改写页面内容或补画位置。
    const length=await page.getByRole('dialog',{name:'对话详情'}).locator('.reference .small').evaluate((element,text)=>{
      const range=document.createRange()
      range.setStart(element,0)
      range.setEnd(element.firstChild,text.length)
      return Math.ceil(range.getBoundingClientRect().right-element.getBoundingClientRect().left)
    },location)
    requireFact(length>0&&length<100,'MASK')
    style='dialog[open] .reference .small{clip-path:inset(0 calc(100% - '+length+'px) 0 0)}'
  }
  const bytes=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6',style})
  data.check(ui)
  const path=join(data.output,label+'.png')
  writeFileSync(path,bytes,{flag:'wx'})
  checkImage(path,width)
  data.files.push(label+'.png')
}

/** 一次原生选材。先检查本地核对和可回查的原段，记录同一选区后关闭核对，不运行验证或投递。 */
async function personal(ui,data){
  const {page}=ui,{select}=await import('./w20-qualification.mjs'),{pickDocuments}=await import('./w20-picker.mjs')
  const {resize}=await import('./win-window.mjs')
  await resize(ui,1440)
  await button(page,'主会话').click()
  await button(page,'验证第三方 Codex').waitFor()
  requireFact(await ui.field('草稿').inputValue()===''&&!await page.locator('.compose .chip').count(),'EMPTY')
  // 首次选入和两次回查共用个人资料核对。取消回查不重选文件，也不提交第二份授权。
  await select(ui,async current=>{
    requireFact(current===ui&&++data.picks===1,'PICK')
    data.check(ui)
    await pickDocuments(ui,'one')
    data.check(ui)
  })
  await ui.field('草稿').fill(data.question)
  await page.getByText('草稿已同步',{exact:true}).waitFor()
  await ledger(ui,data)
  await reopenSelection(ui,data)
  // 原选区必须能通过本地预览。缺验证的发送阻断与稍后明确的来源失效分开。
  await button(page,'核对发送内容').click()
  const panel=page.getByRole('region',{name:'发送前核对'})
  await panel.waitFor()
  requireFact(await panel.locator('.questionBody p').textContent()===data.question&&
    await panel.locator('.reviewBox .spread b').textContent()==='个人空间 · 资料 Bot · Codex','OWNER')
  requireFact(same(await panel.locator('.reviewBox .pair .flex').allTextContents(),[file+' · '+location])&&
    (await panel.innerText()).includes('仅可本地预览')&&!await button(page,'确认发送').count()&&
    await button(page,'发送').isDisabled()&&same(await page.evaluate(()=>window.bandi.codex('status')),{state:'idle'}),'FIRST')
  await capture(ui,data)
  await button(panel,'关闭核对').click()
  await panel.waitFor({state:'detached'})
}

/** 仅在个人稿件设有引用时建立零目录项目，选择同一公共 Bot。项目自有新稿只保存到本机，随后核对有效输入。 */
async function switchProject(ui,data){
  const {page,field}=ui,{resize}=await import('./win-window.mjs')
  await resize(ui,1280)
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  await field('项目名称').fill(project)
  await field('选用公共 Bot').check()
  await field('公共 Bot').selectOption({label:'资料 Bot'})
  await field('默认引擎').selectOption('Codex')
  await button(page,'创建并进入').click()
  // 本任职必须先为空，随后本地预览必须明确返回项目自己的稿件，不能把没有输入或服务失联当成隔离成功。
  const panel=page.getByRole('region',{name:'项目负责人对话',exact:true})
  await panel.getByRole('heading',{name:'资料 Bot · '+project,exact:true}).waitFor()
  requireFact(!await field('消息草稿').inputValue()&&!await field('规则内容').inputValue(),'PROJECT_EMPTY')
  await field('消息草稿').fill(projectText)
  await button(panel,'保存草稿').click()
  await button(panel,'核对本地输入').click()
  const dialog=page.getByRole('dialog',{name:'本地输入核对'})
  await dialog.waitFor()
  const modal=dialog.locator('.choices'),body=await page.locator('body').textContent()
  // 附件容器、姓名、选段及版本均不能随个人详情带入新范围。侧栏仍可保留原导航项。
  checkProject({heading:await modal.locator('b').textContent(),draft:await modal.locator('.msg').textContent(),
    local:(await modal.locator('.explain').textContent()).includes('仅本地预览，不发送'),titles:await modal.locator('h3').allTextContents(),
    attachments:await page.locator('.attachments .chip,.reference').count(),excerpts:await modal.locator('.source,.excerpt').count(),
    personal:[data.question,file,location,data.version.slice(0,10),'计划 6 月 18 日上线'].some(text=>body.includes(text))})
  await ownership(ui,data)
  await capture(ui,data)
  await button(dialog,'关闭本地输入核对').click()
  await dialog.waitFor({state:'hidden'})
  // 返回后不得回填文字或重新添加附件。原版本要能按同一选区再次读取，之后才允许移动。
  await button(page.locator('nav.side'),'主会话').click()
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  requireFact(await field('草稿').inputValue()===data.question,'RETURN')
  await reopenSelection(ui,data)
  await ownership(ui,data)
}

/** 同时核实个人和项目账本，前后比较原始引用、草稿与任职修订。不同库或任何额外发出动作都无法通过。 */
async function ownership(ui,data){
  const {profile,database}=ui
  await ledger(ui,data)
  requireFact(await ui.app.evaluate(projectScope,{profile,database,project,projectText})===true,'OWNER')
  data.check(ui)
}

/** 原位置的详情在窄窗抽屉中可查。主输入仍保留原稿，核对因来源失效阻断，不采信通用缺引擎提示。 */
async function blocked(ui,data){
  const {page}=ui,{resize}=await import('./win-window.mjs')
  await resize(ui,1024)
  const check=button(page,'核对发送内容')
  // “取消”预览自身也会刷新详情。等服务确认取消后再移位，失效反馈必须来自下一次主动核对。
  await page.locator('main.chat .compose button:enabled').filter({hasText:'核对发送内容'}).waitFor()
  data.moves=data.move()
  await check.click()
  const status=page.locator('main.chat .hint')
  await status.filter({hasText:reason}).waitFor()
  const view={reason:await status.textContent(),original:await ui.field('草稿').inputValue()===data.question,
    review:await page.locator('.review,.delivery,.confirmSend').count(),
    sendDisabled:await button(page,'发送').isDisabled()&&!await button(page,'确认发送').count(),
    session:await page.evaluate(()=>window.bandi.codex('status'))}
  const chip=page.locator('.compose .attachments .chip')
  requireFact(await chip.count()===1,'CHIP')
  view.chip=await chip.locator('button.warm').textContent()
  await button(page,'切换详情').click()
  const dialog=page.getByRole('dialog',{name:'对话详情'})
  await dialog.waitFor()
  // 桌面常驻详情与窄窗抽屉同时挂载，只接受实际打开的抽屉内唯一原件。
  const row=dialog.locator('.reference')
  requireFact(await row.count()===1&&await row.isVisible(),'DETAIL')
  await row.scrollIntoViewIfNeeded()
  Object.assign(view,{name:await row.locator('b').textContent(),warning:await row.locator('.warm').textContent(),
    detail:await row.locator('.small').textContent()})
  await capture(ui,data)
  await button(dialog,'关闭详情').click()
  await dialog.waitFor({state:'hidden'})
  return {view,chip}
}

/** 从失效标签重开相同原件。不能给出旧正文、替代文件、可选片段或再次确认机会，退出后原授权仍应原样保留。 */
async function unavailablePreview(ui,data){
  const {page}=ui,{view,chip}=await blocked(ui,data)
  await button(chip,file+' · '+unavailable).click()
  const dialog=page.getByRole('dialog',{name:'资料预览'})
  await dialog.waitFor()
  const section=dialog.locator('.source')
  requireFact(await section.count()===1,'PREVIEW')
  checkFailure({...view,previewName:await section.locator('b').textContent(),previewError:await section.locator('.warm').textContent(),
    previewVersion:await section.locator('small').textContent(),parts:await section.locator('.part').count(),
    selectable:await section.locator('input').count(),confirmDisabled:await button(dialog,'确认引用').isDisabled()},data.version)
  await button(dialog,'取消').click()
  await dialog.waitFor({state:'hidden'})
  await chip.locator('button.warm:enabled').waitFor()
  requireFact(await ui.field('草稿').inputValue()===data.question&&await button(page,'发送').isDisabled(),'DRAFT')
  await ownership(ui,data)
}

/** 使用普通工作区的一次空运行时，核对跨项目草稿和移动后的原位置。无论成败不续启、不撤回移位、不补发。 */
export async function deskRelocate({mode,launch,output,stage}){
  const bindFresh=reserve({mode,stage,output})
  const {watchMainWindow,confirmTrialExit}=await import('./win-window.mjs')
  const ui=await launch({mode:'desk',runtime:'{}'})
  let monitor,data,opened
  try{
    monitor=watchMainWindow(ui)
    const question='虚构题号 MOV-'+randomBytes(6).toString('hex').toUpperCase()+'。本次计划在几月几日上线？'
    data={...bindFresh(ui),question,output,files:[],picks:0,reopened:0}
    ui.page.setDefaultTimeout(16000)
    // 必须在同一窗口依次核实可读、项目隔离、回到原件及移动失效。任何一次失败均不进入下一步。
    await personal(ui,data)
    await switchProject(ui,data)
    await unavailablePreview(ui,data)
    opened=monitor.check()
    requireFact(ui.errors.length===0,'WINDOW')
  }finally{
    monitor?.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  data.check(ui)
  requireFact(same(readdirSync(output).sort(),data.files.slice().sort()),'SHOTS')
  const report={操作:'脚本代点',来源:'独立工作区入口',原生角色:ui.acceptance,有Git:ui.git,双仓绑定:0,系统选材:data.picks,
    资料段数:1,同一公共身份:true,项目本地核对:1,项目带入附件:0,项目授权目录:0,项目任职规则:0,原选段回查:data.reopened,
    同一引用原件:true,移动原件:data.moves,原位置失效:true,原段与版本保留:true,原预览不可读:true,核对已阻断:true,
    原稿逐字相同:true,任务:0,受理:0,外发:0,主窗新增:opened,截图:data.files}
  relocateProof(mode,report)
  safeJson(report)
  return report
}

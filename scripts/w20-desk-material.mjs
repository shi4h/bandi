import {createHash,randomBytes} from 'node:crypto'
import {lstatSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {expected,identity} from './w20-project-originals.mjs'
import {persistedDraft} from './win-accept-draft.mjs'
import {safeJson} from './win-report.mjs'

const file='周一例会.md',location='第 3 段',line='计划 6 月 18 日上线，周三再核对准备情况。'
const original='例会记录\n\n讨论上线时间。\n\n'+line
const missing=['当前账号、客户端版本与模型目标未核实','尚未验证引擎只会收到本次选中的资料',
  '尚未验证新会话能排除其他范围的摘要和已撤销记忆','尚未在同一配置下验证原生只读、审批和宿主限制']
const frames=[[1440,'无引擎选区'],[1280,'验证拒绝保稿'],[1024,'原库选区回查']]
const shots=frames.map(([width,label])=>'T08-'+label+'-'+width)
export const materialShots=Object.freeze({'desk-material':shots.join(' ')})

/** 诊断只给出固定阶段名。不可将主会话消息、哈希、库名、用户目录及选框句柄写入失败记录。 */
function requireFact(ok,stage){
  if(!ok)throw Error('MATERIAL_'+stage)
}

/** 严格验证脱敏报告。真人输入、模拟收件、额外选材或预先验证过的工作区都不能登记为本次空引擎核对。 */
export function materialProof(mode,data){
  requireFact(mode==='desk-material'&&same(data,{操作:'脚本代点',来源:'独立工作区入口',首启及重开无Git:true,原生角色:'desktext',双仓机会:0,系统选材:1,资料段数:1,
    本地核对:3,个人验证:1,验证不可用:true,四项未核实:true,原稿逐字相同:true,同一引用原件:true,原选段回查:2,
    重建控制器:true,原库复用:true,原资格复用:false,任务:0,受理:0,外发:0,主窗新增:0,截图:shots.map(label=>label+'.png')}),'PROOF')
  return true
}

/** 先核本批独占空目录。只允许原普通工作区先后两次空运行时，绝不从外层读取、传递或恢复真实客户端设置。 */
function fresh({mode,stage,output}){
  requireFact(mode==='desk-material'&&process.env.BANDI_W20_CANDIDATE==='1'&&stage===process.env.BANDI_WIN_ACCEPTANCE&&
    ['installed','stage'].includes(stage),'MODE')
  const parent=tmpdir()
  requireFact(/^bandi-w20-[a-z0-9_]{8}$/.test(basename(parent))&&output===join(parent,'shots'),'PARENT')
  const ids=()=>[identity(parent),identity(output)],before=ids()
  // 仅独立的首启可以产生本轮身份。检查实际目录项而非 existsSync，断裂链接同样拒绝。
  requireFact(!readdirSync(output).length&&['.w20-created','workspace-w20.json'].every(name=>
    !lstatSync(join(parent,name),{throwIfNoEntry:false})),'FRESH')
  return ()=>requireFact(same(ids(),before),'CHANGED')
}

/** 复算 desktop/sources.ts 的文件版本。物理身份、修改时刻及原始字节共同绑定选段，同名或同内容替换也拒绝。 */
export function versionOf(path,id){
  const before=lstatSync(path,{bigint:true}).mtimeNs
  expected(path,original,id)
  requireFact(lstatSync(path,{bigint:true}).mtimeNs===before,'VERSION')
  return createHash('sha256').update([...id,before].join('/')).update(original).digest('hex')
}

/** 首窗绑定唯一工作区、原库和一份虚构资料。冷启只检查同一位置和物理身份，原件和验证计量在退出后也要复查。 */
function bind(ui,guard){
  guard()
  const {root,profile,database}=ui,parent=tmpdir()
  requireFact(dirname(root)===parent&&/^bandi-org-[a-z0-9]{6}$/i.test(basename(root))&&profile===join(root,'profile')&&
    database===join(profile,'bandi-p3-review.sqlite'),'SCOPE')
  const sample=join(root,'虚构资料'),path=join(sample,file)
  const ids=()=>[identity(root),identity(sample),identity(profile),identity(database,true),
    identity(join(parent,'.w20-created')),identity(join(parent,'workspace-w20.json'),true),identity(path,true)]
  const before=ids(),version=versionOf(path,before.at(-1))
  /** 原程序以外不得写入投递计量。逐次排除改名、链接与重新建库，不要求 Git 路径或开发授权。 */
  function check(current){
    guard()
    requireFact(current.root===root&&current.profile===profile&&current.database===database&&!current.project&&
      !current.projectDelivery&&same(ids(),before)&&versionOf(path,before.at(-1))===version,'IDENTITY')
    for(const name of ['meter.jsonl','context.json','memory.json'])
      requireFact(!lstatSync(join(profile,name),{throwIfNoEntry:false}),'METER')
  }
  check(ui)
  return {check,version,path}
}

/** 仅在本次程序内只读查询。用同一聊天、原文、原文件、版本、位置及条目号证明引用未被重新选择，标识只在内存比对。 */
export function reference({app},{profile,database,path,question,version}){
  const {join}=process.getBuiltinModule('node:path')
  if(!app.isPackaged||app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||
    database!==join(profile,'bandi-p3-review.sqlite'))throw Error('MATERIAL_PROFILE')
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true,allowExtension:false})
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
      db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('MATERIAL_DB')
    // 不能在其他聊天额外挂同一选段，也不能在缺证后悄悄受理、生成任务或领取队列工作。
    const empty=['attempts','chat_history','local_tasks','task_runs','queue_attempts','queue_calls','auth_actions']
    if(empty.some(name=>db.prepare('SELECT count(*) n FROM '+name).get().n!==0)||
      db.prepare('SELECT count(*) n FROM sources').get().n!==1)throw Error('MATERIAL_ACTION')
    const row=db.prepare("SELECT c.scope,c.id,c.revision,c.bot,p.permission,s.id AS source FROM chats c "+
      "JOIN scopes a ON a.id=c.scope AND a.kind='personal' JOIN posts p ON p.scope=c.scope AND p.bot=c.bot AND p.active=1 "+
      "JOIN sources s ON s.scope=c.scope AND s.chat=c.id WHERE c.title='主会话' AND c.body=? "+
      "AND s.path=? AND s.version=? AND s.location='第 3 段' AND s.position=0").get(question,path,version)
    if(!row?.source||!row.id||row.revision<1)throw Error('MATERIAL_REFERENCE')
    return process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(row)).digest('hex')
  }finally{db.close()}
}

/** 先复用个人草稿核账，再检验同库引用绑定。引用切换、重写相同正文或换任导致的修订变化不能算原稿仍在。 */
export async function ledger(ui,example){
  const {profile,database}=ui,{question,path,version}=example
  example.check(ui)
  const data=await persistedDraft(ui,question)
  requireFact(same(data,{draft:1,attempts:0,messages:0,runs:0,calls:0}),'DRAFT')
  const token=await ui.app.evaluate(reference,{profile,database,path,question,version})
  requireFact(/^[a-f0-9]{64}$/.test(token)&&(!example.token||example.token===token),'BINDING')
  example.token=token
  example.check(ui)
}

/** 只有原件、位置、核对字符数和四项缺证理由都匹配时，缺客户端才是本次无法发送的有效证据。 */
export function checkReview(view,phase,question){
  const state=['idle','blocked','idle'][phase]
  requireFact(Number.isInteger(phase)&&state&&same(view.status,{state})&&view.blocked===(phase===1),'STATE')
  requireFact(view.message===question&&view.draft===question&&view.recipient==='个人空间 · 资料 Bot · Codex'&&
    view.notice==='未发送'&&view.local===true,'TEXT')
  const size=[...line].length
  requireFact(same(view.names,[file+' · '+location])&&same(view.counts,['#1',size+' 字'])&&
    view.explanation==='问题 '+[...question].length+' 字 · 资料 '+size+' 字 · 不含历史消息和记忆','SELECTION')
  requireFact(same(view.items,['身份与目标','资料范围','记忆隔离','问答权限'])&&same(view.reasons,missing)&&
    view.delivery===0&&view.sendDisabled===true&&view.canVerify===true,'PERMISSION')
}

/** 选段核验必须同时有原内容、原版本及唯一已选的可读第三段。只看引用标签或草稿文字不足以证明原件仍可用。 */
export function checkSelection(view,version){
  requireFact(/^[a-f0-9]{64}$/.test(version)&&view.name===file&&view.version===version.slice(0,10)&&
    same(view.parts,original.split('\n\n')),'PREVIEW')
  requireFact(view.count===1&&view.location===location&&view.chosen===true&&
    view.readable===true&&view.unchanged===true,'SELECTED')
}

/** 从现有引用按钮回查并取消，绝不重选或确认。核实原段单选状态及全部可读内容，防止只有旧标签但原件已失效。 */
export async function reopenSelection({page},example){
  const chip=page.locator('.compose .attachments .chip')
  requireFact(await chip.count()===1,'CHIP')
  await button(chip,file+' · '+location).click()
  const dialog=page.getByRole('dialog',{name:'资料预览'})
  await dialog.waitFor()
  const section=dialog.locator('.source')
  // 只允许该段处于选中状态。若窗口显示整文件、新版本或允许再次确认，终止本批。
  requireFact(await section.count()===1,'PREVIEW')
  const chosen=section.locator('.part').filter({has:page.getByText(location,{exact:true})})
  checkSelection({name:await section.locator('b').textContent(),version:await section.locator('small').textContent(),
    parts:await section.locator('.part p').allTextContents(),count:await section.locator('input:checked').count(),
    location:await chosen.locator('span').textContent(),chosen:await chosen.locator('input').isChecked(),
    readable:await chosen.locator('input').isEnabled(),unchanged:await button(dialog,'确认引用').isDisabled()},example.version)
  await button(dialog,'取消').click()
  await dialog.waitFor({state:'hidden'})
  example.reopened++
}

/** 逐次请求本机核对，读取真实可见内容和服务状态后再核账、遮罩截图，不点击发送，也不生成任意业务请求。 */
async function review(ui,example,phase){
  const {page}=ui,[width,label]=frames[phase]
  const {shot}=await import('./w20-qualification.mjs')
  await button(page,'核对发送内容').click()
  const panel=page.getByRole('region',{name:'发送前核对'})
  await panel.waitFor()
  const box=panel.locator('.reviewBox'),pair=box.locator('.pair')
  // 确认原消息、收件方和唯一资料的实际长度；既要看服务返回，也要核实操作入口没有放行。
  checkReview({message:await panel.getByRole('group',{name:'本次消息'}).locator('p').textContent(),
    draft:await ui.field('草稿').inputValue(),recipient:await box.locator('.spread b').textContent(),
    notice:await box.locator('.pill').textContent(),local:(await box.innerText()).includes('仅可本地预览'),
    names:await pair.locator('.flex').allTextContents(),counts:await pair.locator('small').allTextContents(),
    explanation:await box.locator('.explain').textContent(),items:await panel.locator(':scope > .pair b').allInnerTexts(),
    reasons:await panel.locator(':scope > .pair .mute').allInnerTexts(),delivery:await panel.locator('.delivery,.confirmSend').count(),
    sendDisabled:await button(page,'确认发送').count()===0&&await button(page,'发送').isDisabled(),
    canVerify:await button(page,'验证第三方 Codex').isEnabled(),blocked:await page.getByText(/第三方 Codex 验证不可用/).isVisible(),
    status:await page.evaluate(()=>window.bandi.codex('status'))},phase,example.question)
  await ledger(ui,example)
  await shot(ui,example,width,label)
  return panel
}

/** 启动原普通工作区，固定无引擎环境；只在本次主窗操作，任何错误均清退本窗，不重试或降级为文字组。 */
async function visit(launch,width,work){
  const {watchMainWindow,resize,confirmTrialExit}=await import('./win-window.mjs')
  const ui=await launch({mode:'desk',runtime:'{}'})
  let monitor
  try{
    // 首启和重开必须都走普通个人选框。缺 Git 不能混入带有开发许可的双仓入口，也不能用演练组代选文件。
    requireFact(ui.git===false&&ui.acceptance==='desktext'&&!ui.project&&ui.projectDelivery===false,'ROLE')
    monitor=watchMainWindow(ui)
    ui.page.setDefaultTimeout(16000)
    await resize(ui,width)
    await button(ui.page,'主会话').click()
    await button(ui.page,'验证第三方 Codex').waitFor()
    await work(ui)
    monitor.check()
    requireFact(ui.errors.length===0,'WINDOW')
  }finally{
    monitor?.end()
    await ui.app.close()
    confirmTrialExit(ui.child)
  }
  return ui
}

/** 首窗选材前锁定工作区，在原选段可用时仅点击一次个人验证，必须观察旧核对撤下及明确不可用提示。 */
async function initial(ui,example,guard){
  const {page}=ui,{select}=await import('./w20-qualification.mjs')
  const {pickDocuments}=await import('./w20-picker.mjs')
  const {resize}=await import('./win-window.mjs')
  Object.assign(example,bind(ui,guard))
  requireFact(await ui.field('草稿').inputValue()===''&&!await page.locator('.compose .chip').count(),'EMPTY')
  // 复用系统原生单件确认。仅接受原窗口、当前文件和明确的第三段，一次选择后拒绝第二次代点。
  await select(ui,async current=>{
    requireFact(current===ui&&++example.picks===1,'PICK')
    example.check(ui)
    await pickDocuments(ui,'one')
    example.check(ui)
  })
  await ui.field('草稿').fill(example.question)
  await page.getByText('草稿已同步',{exact:true}).waitFor()
  const before=await review(ui,example,0)
  // 空运行时在打开客户端之前失败。只核验一次，不查询其他配置、不尝试修复、不点击确认发送。
  await button(page,'验证第三方 Codex').click()
  example.verifications++
  await before.waitFor({state:'detached'})
  await page.getByText(/第三方 Codex 验证不可用/).waitFor()
  await resize(ui,1280)
  await reopenSelection(ui,example)
  await review(ui,example,1)
}

/** 新库一建两启。重建控制器不再提供原件或填写正文，依次核对本地同一引用、原文和零受理，再返回固定脱敏结论。 */
export async function deskMaterial({mode,launch,output,stage}){
  const guard=fresh({mode,stage,output})
  const question='虚构题号 MAT-'+randomBytes(6).toString('hex').toUpperCase()+'。例会计划在几月几日上线？'
  const example={question,output,files:[],reopened:0,picks:0,verifications:0}
  const first=await visit(launch,1440,ui=>initial(ui,example,guard))
  example.check(first)
  // 冷启后先查原稿及已持久化的版本号，再从已有引用重开资料。禁止回填文本或重用首窗内存中的选框授权。
  const next=await visit(launch,1024,async ui=>{
    requireFact(ui.app!==first.app&&ui.child!==first.child,'RESTART')
    await ui.page.waitForFunction(text=>document.querySelector('textarea[aria-label="草稿"]')?.value===text,question)
    await ledger(ui,example)
    await reopenSelection(ui,example)
    await review(ui,example,2)
  })
  example.check(next)
  requireFact(same(readdirSync(output).sort(),example.files.slice().sort()),'SHOTS')
  const report={操作:'脚本代点',来源:'独立工作区入口',首启及重开无Git:true,原生角色:'desktext',双仓机会:0,系统选材:example.picks,资料段数:1,本地核对:example.files.length,
    个人验证:example.verifications,验证不可用:true,四项未核实:true,原稿逐字相同:true,同一引用原件:true,
    原选段回查:example.reopened,重建控制器:true,原库复用:true,原资格复用:false,任务:0,受理:0,外发:0,主窗新增:0,截图:example.files}
  materialProof(mode,report)
  safeJson(report)
  return report
}

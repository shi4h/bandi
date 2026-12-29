import {randomBytes} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {createRequire} from 'node:module'
import {button,stamp} from './native-project-check.mjs'

const name='虚构巡展.txt',where='第 2 段',label=name+' · '+where
const question='虚构巡展的本期展签号是什么？请只把所选资料中的本期展签号原样写入回答正文，并按片段编号引用出处。'

/** 选择 page 当前主栏唯一的草稿输入，不能在任务卡或资料预览内输入。 */
function field(page) {
  return page.getByRole('textbox',{name:'草稿',exact:true})
}

/** 只报告固定短码，不向错误信息带入原题、客户端答复、本机路径和选区。 */
function check(ok,code) {
  if(!ok)throw Error('MATERIAL_'+code)
}

/** 固定主控本次新建的根、数据目录和两个数据库的物理身份。重开时只认相同原件，不接受替换或链接。 */
export function isolated(root) {
  check(process.platform==='win32'&&dirname(root)===realpathSync.native(tmpdir())&&
    /^native-check-[A-Za-z0-9]{6}$/.test(basename(root)),'ROOT')
  const profile=join(root,'profile'),parent=stamp(root),scope=stamp(profile)
  const db=join(profile,'bandi-p2.sqlite'),projects=join(profile,'local-projects-v1.sqlite')
  const personal=stamp(db,true),local=stamp(projects,true)
  // 不能只凭目录前缀推断是新库。仅限本次主控启动后新建的根、用户区和对应数据库。
  const started=Date.now()-process.uptime()*1000
  for(const path of [root,profile,db,projects])check(lstatSync(path).birthtimeMs>=started-1000,'NEW')
  /** 先核根、后核文件。相对路径相同不能证明业务仍在原隔离库内。 */
  function verify() {
    check(stamp(root)===parent&&stamp(profile)===scope&&stamp(db,true)===personal&&stamp(projects,true)===local,'IDENTITY')
  }
  /** 对刚核实的两个文件只读计数。expected 为当前应有的已完成次数，不取出原文、标识或凭据。 */
  function count(expected) {
    verify()
    // 新工作台驱动也复用下面的原生选框，系统 Node 20 没有内置 SQLite。仅旧入口真正读取旧账时才加载它。
    const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite')
    const chat=new DatabaseSync(db,{readOnly:true})
    try {
      const row=chat.prepare(`SELECT (SELECT COUNT(*) FROM attempts) attempts,(SELECT COUNT(*) FROM chat_history) history,
        (SELECT COUNT(*) FROM task_drafts) drafts,(SELECT COUNT(*) FROM task_runs) runs,
        (SELECT COUNT(*) FROM attempts a JOIN chat_history h ON a.id=h.attemptId JOIN chats c ON c.scope=h.scope AND c.id=h.chat
          WHERE c.title='主会话' AND h.engine='Codex' AND h.profileRef='cli-Codex' AND a.calls=1 AND a.state='completed') completed`).get()
      // 客户端领取一次不代表底层供应商只产生一笔请求。这里仅核应用受理、领取和完成记录。
      check(row.attempts===expected&&row.history===expected&&row.completed===expected&&!row.drafts&&!row.runs,'ATTEMPTS')
    } finally {chat.close()}
    verify()
    const project=new DatabaseSync(projects,{readOnly:true})
    try {
      const row=project.prepare(`SELECT (SELECT COUNT(*) FROM jobs) jobs,(SELECT COUNT(*) FROM agent_tasks) tasks,
        (SELECT COUNT(*) FROM folders) folders,(SELECT COUNT(*) FROM reads) reads`).get()
      check(!row.jobs&&!row.tasks&&!row.folders&&!row.reads,'PROJECTS')
    } finally {project.close()}
    verify()
  }
  return {profile,verify,count}
}

/** 在独占新目录内生成两个随机标记。答案只在第二段，第一段作为不应出现在回执里的相邻资料。 */
function fixture(root,scope) {
  scope.verify()
  const folder=join(root,'本批虚构资料'),file=join(folder,name)
  const tag='NOW'+randomBytes(5).toString('hex').toUpperCase()
  const parts=['上期展签号 OLD'+randomBytes(5).toString('hex').toUpperCase()+'。','本期展签号 '+tag+'。']
  const text=parts.join('\n\n')
  // 不复用任何旧文件，首次失败后也不删除或覆盖。
  mkdirSync(folder)
  stamp(folder)
  writeFileSync(file,text,{flag:'wx'})
  const dir=stamp(folder,false,true),item=stamp(file,true,true)
  /** 表单选择、投递和回查都重核同一原件。遇换目录、多链接或正文变化立即停。 */
  function verify() {
    scope.verify()
    check(stamp(folder,false,true)===dir&&readdirSync(folder).length===1&&stamp(file,true,true)===item&&
      readFileSync(file,'utf8')===text,'CHANGED')
  }
  return {file,tag,parts,verify,profile:scope.profile}
}

/** 核对主控提供的 ui 仍是该新库的唯一原生主窗，Codex 由上层在窗口中主动选定。 */
export async function owner({app,page},scope) {
  scope.verify()
  check(app.windows().length===1&&app.windows()[0]===page&&await app.evaluate(({app},profile)=>
    app.getPath('userData')===profile&&app.getPath('sessionData')===profile,scope.profile),'PROFILE')
  check(await page.evaluate(async()=>{
    const api=window.bandi,settings=await api.tools('list')
    return !api.nativeWindowControls&&!api.codex&&!api.projectRun&&settings.choice==='Codex'&&!!settings.versions.Codex
  }),'CLIENT')
}

/** 仅代选本次 file 对应的单一窗口文件框。history 为真时只接受历史原件回查，其他用途或第二次调用一律取消。 */
async function picker(ui,sample,history,trigger) {
  const {app,page}=ui
  await owner(ui,sample)
  const reset=await app.evaluateHandle(({BrowserWindow,app,dialog},{profile,file,history})=>{
    const windows=BrowserWindow.getAllWindows(),original=dialog.showOpenDialog
    let called=0,selected=false
    const title=history?'选择当时引用的原件，仅核对该版本和位置':'选择本地资料（最多 8 份）'
    const mode=history?'openFile,dontAddToRecent':'openFile,multiSelections,dontAddToRecent'
    // 只允许本进程原主窗、固定用途和选框模式。测试不接触其他系统窗口。
    const choose=async(owner,options)=>{
      if(++called!==1||windows.length!==1||owner!==windows[0]||owner.isDestroyed()||BrowserWindow.getAllWindows().length!==1||
        app.getPath('userData')!==profile||app.getPath('sessionData')!==profile||options?.title!==title||
        options.properties?.join(',')!==mode||!options.filters?.[0]?.extensions?.includes('txt'))return {canceled:true,filePaths:[]}
      selected=true
      return {canceled:false,filePaths:[file]}
    }
    dialog.showOpenDialog=choose
    // 恢复前要核对仍是本次替身，避免覆盖后来安装的其他处理程序。
    return ()=>{
      if(dialog.showOpenDialog!==choose)return false
      dialog.showOpenDialog=original
      return called===1&&selected&&dialog.showOpenDialog===original
    }
  },{profile:sample.profile,file:sample.file,history})
  const modal=page.getByRole('dialog',{name:history?'历史出处':'资料预览',exact:true})
  try {
    sample.verify()
    await trigger.click()
    await modal.waitFor()
  } finally {
    const restored=await reset.evaluate(restore=>restore())
    await reset.dispose()
    check(restored,'PICKER')
  }
  sample.verify()
  check(await modal.locator('.source b').textContent()===name,'SOURCE')
  return modal
}

/** 在真实预览里对照两个段落，只引用第二段。确认引用不代表同意外发。 */
export async function choose(ui,sample) {
  const {page}=ui
  const modal=await picker(ui,sample,false,button(page,'选择资料'))
  const rows=modal.locator('.part')
  check(await rows.count()===2&&await rows.nth(0).locator('p').textContent()===sample.parts[0]&&
    await rows.nth(1).locator('p').textContent()===sample.parts[1]&&await rows.nth(1).locator('span').textContent()===where,'PARTS')
  const version=await modal.locator('.source small').textContent()
  check(/^[a-f0-9]{10}$/.test(version),'VERSION')
  await rows.nth(1).getByRole('radio').check()
  await button(modal,'确认引用').click()
  await modal.waitFor({state:'hidden'})
  await button(page,label).waitFor()
  check(await page.locator('.attachments .chip').count()===1,'ONLY_ONE')
  return version
}

/** 首次从主任务板进入，重开也允许直接恢复主会话历史。两端均独立核对零项目、零任务。 */
export async function enter(ui,scope,expected) {
  await owner(ui,scope)
  const {page}=ui
  const open=button(page,'资料与历史'),back=button(page,'返回主会话')
  await (expected?open.or(back):open).waitFor()
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  check(!await page.locator('.agentJob,.localProject,.taskList .jobLink,.permissionBox').count(),'BOARD')
  scope.count(expected)
  if(await open.isVisible())await open.click()
  await back.waitFor()
  check(!await page.locator('.agentDesk,.attachments .chip,.review').count(),'PERSONAL')
}

/** 只用回车展示核对。linked 决定是否应有唯一的第二段引用，不允许夹带记忆、其他选区或项目源码。 */
async function review(page,linked,sample,{history=false,question:prompt=question}={}) {
  // 长历史实测只放开当前个人列表已有旧记录这一条件，其他核对项与普通选材完全相同。
  const question=prompt
  const input=field(page)
  await page.locator('.composeFooter').getByText('草稿已同步',{exact:true}).waitFor()
  check(await input.inputValue()===question&&await button(page,'核对发送内容').isEnabled()&&
    !await button(page,'发送').count()&&!await button(page,'确认发送').count(),'ENTER')
  await input.press('Enter')
  const panel=page.getByRole('region',{name:'发送前核对',exact:true})
  await panel.waitFor()
  check(await panel.locator('.reviewBox .pill').textContent()==='未发送'&&
    await panel.locator('.questionBody').count()===1&&await panel.locator('.questionBody p').textContent()===question,'QUESTION')
  check(await panel.locator('.reviewBox .spread b').first().textContent()==='个人空间 · 资料 Bot · Codex'&&
    (await panel.locator('.delivery div').first().textContent()).trim()==='接收方　本机 Codex CLI','RECIPIENT')
  // 本机客户端使用自己的登录。不能把旧版中转许可、同名其他模型或写入许可视为已核对。
  const checks=panel.locator(':scope > .pair')
  check((await checks.locator('b').allTextContents()).join('|')==='本机程序|班底传入|会话方式|运行方式'&&
    await checks.locator('svg').count()===4&&(await checks.last().textContent()).includes('临时空目录 · 只读模式'),'READ_ONLY')
  const refs=panel.locator('.reviewBox .pair')
  check(await refs.count()===Number(linked)&&(!linked||await refs.locator('span').textContent()===label&&
    await refs.locator('small').first().textContent()==='#1'),'RANGE')
  const size=linked?sample.parts[1].length:0
  check((await panel.locator('.reviewBox p.explain').textContent())===
    '问题 '+question.length+' 字 · 资料 '+size+' 字 · 仅传入本题与选区','SIZE')
  check(await button(panel,'确认发送').isEnabled()&&
    !await page.locator(history?'.agentDesk,.agentJob':'.agentDesk,.agentJob,.history article').count(),'UNSENT')
  return panel
}

/** 复用同一原生资料核对界面。长历史按单独的固定题面检查，点回车只预览，绝不在此确认发送。 */
export function contextPanel(page,sample,question) {
  return review(page,true,sample,{history:true,question})
}

/** 首次与重开读取同一题的真实回执，仅将渲染正文保存在进程内。出处必须由原生选框重新选择当时版本。 */
async function receipt(ui,sample,version,previous) {
  const {page,shot}=ui
  const history=page.getByRole('region',{name:'对话记录',exact:true}),article=history.locator('article')
  await article.locator('.agentMeta .pill').filter({hasText:/^(已回答|待核实|失败|已停止)$/}).waitFor({timeout:120000})
  check(await article.count()===1&&await article.locator('.agentMeta .pill').textContent()==='已回答'&&
    await article.locator('.agentMeta b').textContent()==='Codex'&&await article.locator('.user').textContent()===question,'ANSWER')
  // 题目没有答案。必须在答复正文命中随机码，无未选段标记，不能只靠引用按钮或文件名通过。
  const answer=await article.locator('.markdown').innerText()
  check(answer.includes(sample.tag)&&!answer.includes('OLD')&&(previous===undefined||previous===answer),'BODY')
  check(!await field(page).inputValue()&&!await page.locator('.attachments .chip,.review,.projectFiles').count(),'RESET')
  const source=article.locator('.citation')
  check(await source.count()===1&&await source.textContent()===label&&
    await source.getAttribute('title')==='选择原件核对出处 · '+version,'CITATION')
  // 原始出处只能是一处第二段；关闭后不得将回看的片段再次写回草稿。
  const modal=await picker(ui,sample,true,source)
  check(await modal.locator('.source .small').textContent()===where+' · '+version&&
    await modal.locator('.source .msg').textContent()===sample.parts[1],'ORIGINAL')
  if(previous===undefined)await shot(1280,'资料问答出处')
  await button(modal,'关闭出处').click()
  await modal.waitFor({state:'hidden'})
  check(!await field(page).inputValue()&&!await page.locator('.attachments .chip').count(),'HISTORY_ONLY')
  if(previous!==undefined)await shot(1024,'资料冷启回查')
  return answer
}

/** 本机窗口实测只接收主控新建的 root 和同一组 app、page、report、shot。返回冷启核查函数，禁止重选引擎或补发。 */
export async function materialCheck({app,page,root,report,shot}) {
  const ui={app,page,shot},state=report.资料={阶段:'空库',操作:'脚本代点',接收方:'本机 Codex CLI',费用:null}
  try {
    check(report.次数===0&&report.外部==='Codex 本机登录','FIRST')
    const scope=isolated(root)
    await enter(ui,scope,0)
    check(!await page.locator('.history article').count()&&
      /^虚构晨岚馆有十二个蓝杯子，送走五个。请只回复编号 [0-9A-F]{8}、一个空格和剩余数量，用中文数字及量词“个”表示。$/.test(await field(page).inputValue()),'DRAFT')
    const sample=fixture(root,scope)
    state.阶段='移除末份'
    await field(page).fill(question)
    const version=await choose(ui,sample)
    await button(page,'移除'+name).click()
    await page.locator('.attachments .chip').waitFor({state:'detached'})
    // 先在同一页核实撤下末份引用不建单、不发送，再关闭这次无资料核对，不使用其确认号。
    const empty=await review(page,false,sample)
    scope.count(0)
    await button(empty,'关闭核对').click()
    await empty.waitFor({state:'detached'})
    check(await field(page).inputValue()===question&&await button(page,'返回主会话').isVisible(),'REMOVE')
    await shot(1024,'资料移除保稿')
    state.移除末份保稿=true
    state.阶段='发送前核对'
    check(await choose(ui,sample)===version,'RESELECT')
    const panel=await review(page,true,sample)
    await shot(1440,'资料发送核对')
    await owner(ui,sample)
    scope.count(0)
    state.回车零受理=true
    // 只存在这一处确认动作。超时、拒绝、失联都终止，绝不补点或刷新核对。
    const confirm=button(panel,'确认发送')
    check(await confirm.isEnabled()&&await field(page).inputValue()===question&&report.次数===0,'CONFIRM')
    state.阶段='原窗收件'
    report.次数=1
    await confirm.click()
    const answer=await receipt(ui,sample,version)
    scope.count(1)
    state.原题及出处=true
    await button(page,'返回主会话').click()
    await page.locator('.agentDesk').waitFor()
    sample.verify()
    state.阶段='等待重开'
    // 冷启只有只读查询、历史出处原件回查与截图，不复用发送按钮。
    return async reopened=>{
      try {
        state.阶段='同库回查'
        check(report.次数===1,'ONCE')
        await enter(reopened,scope,1)
        await receipt(reopened,sample,version,answer)
        sample.verify()
        scope.count(1)
        Object.assign(state,{已完成问答:1,项目任务:0,冷启逐字一致:true,阶段:'完成'})
      } catch(error) {fail(state,error)}
    }
  } catch(error) {fail(state,error)}
}

/** 只保留固定核对点和异常类别，不将界面快照、系统异常或用户目录拼进凭证。 */
function fail(state,error) {
  state.故障=/^MATERIAL_[A-Z_]+$/.test(error?.message)?error.message:
    error?.name==='TimeoutError'?'MATERIAL_TIMEOUT':'MATERIAL_CHECK'
  throw Error(state.故障)
}

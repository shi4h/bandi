import {createHash,randomBytes} from 'node:crypto'
import {closeSync,fstatSync,mkdirSync,openSync,readFileSync,readdirSync,writeFileSync,writeSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {isDeepStrictEqual as same} from 'node:util'
import {button,stamp} from './native-project-check.mjs'

const names=['虚构周一例会.md','虚构周三评审.md']
const location='第 2 段',labels=names.map(name=>name+' · '+location)
const excerpts=['周一例会原计划 6 月 18 日上线。','周三评审建议改到 6 月 20 日上线，等产品负责人确认，最终拍板人姓名未知。']
const quick=['整理带出处的周报','引用全部选中片段，列出冲突和需要谁确认的事项。']
const complete=['撰写虚构上线周报，列明原计划与更改建议。',
  '引用全部选中片段，首段先列周一原计划。待核实行指出日期冲突，请产品负责人确认，保留最终拍板人姓名未知。']
const note='本周暂不确定最终日期，也不指定拍板人。'
const changes=['将周三评审建议调到首段，原计划排在第二段。本次顺序替换原验收条件的先后要求，其余条件保留。回应时给出新版首段为依据。',
  '资料无法确认最终拍板人姓名。待核实行请明确写“最终拍板人姓名未知”。本条未解决，回复的段号为0，不能用待核实行作为查明姓名的依据。']
const fileName='文档-v3.md',old='旧虚构稿',altered=old+'，另一次本机虚构修改。'
const digest=text=>createHash('sha256').update(text,'utf8').digest('hex')
const field=page=>page.getByRole('textbox',{name:'草稿',exact:true})
const dialog=(page,name)=>page.getByRole('dialog',{name,exact:true})
const region=(parent,name)=>parent.getByRole('region',{name,exact:true})

/** 只允许本脚本的固定短码进入报告，不回显受检文字、工作区路径、原件摘要或模型身份。 */
function check(ok,code) {
  if(!ok)throw Error('DOC_'+code)
}

/** 旧专项由原入口核其临时库。本机工作区只使用本轮主控绑定的窗口，避免 Node 20 加载旧专项的 SQLite 入口。 */
async function owner(session,scope) {
  if(scope.workspace)return scope.owner(session)
  const tools=await import('./native-materials-check.mjs')
  return tools.owner(session,scope)
}

/** 从刚经主控验证的 root 独占新建本批资料和导出子目录。两路分别生成全新题号，两份原件均不选第一段。 */
function originals(root,scope) {
  scope.verify()
  const input=join(root,'本批周报资料'),output=join(root,'本批文档导出')
  mkdirSync(input)
  mkdirSync(output)
  const inputId=stamp(input),outputId=stamp(output),file=join(output,fileName)
  const tag='Q'+randomBytes(6).toString('hex').toUpperCase()
  const paths=names.map(name=>join(input,name))
  const texts=excerpts.map(text=>'不选此段 '+randomBytes(8).toString('hex')+'。\n\n'+text)
  // 与已确认问答分开核对所带原文。转成文前只接受本题约定的一行答案，禁止转送任意额外生成文字。
  const question='虚构题号 '+tag+'。只据所选两处资料核对原计划、建议日期和待确认方。'+
    '请把下列模板的甲、乙分别换成原计划和建议日期，只写一行纯文本，保留日期原空格，不加引号或脚注。'+
    '模板“'+tag+'。原计划甲，建议乙，日期冲突，待产品负责人确认，最终拍板人姓名未知。”'+
    '实际引用两个片段，在 citations 中按顺序列出 1 和 2。'
  const answer=tag+'。原计划6 月 18 日，建议6 月 20 日，日期冲突，待产品负责人确认，最终拍板人姓名未知。'
  for(const [i,path] of paths.entries()) {
    check(stamp(input)===inputId,'INPUT')
    writeFileSync(path,texts[i],{flag:'wx'})
  }
  const ids=paths.map(path=>stamp(path,true,true))
  /** 首次选材、重选、重交和冷启都必须指向同一原件；不能用另一份同名字节相同的文件代替。 */
  function guard() {
    scope.verify()
    check(stamp(input)===inputId&&stamp(output)===outputId&&same(readdirSync(input).sort(),[...names].sort()),'DIRECTORY')
    for(const [i,path] of paths.entries())check(stamp(path,true,true)===ids[i]&&readFileSync(path,'utf8')===texts[i],'ORIGINAL')
  }
  guard()
  check(!readdirSync(output).length,'OCCUPIED')
  return {paths,texts,file,output,question,answer,guard,targets:['',old,altered]}
}

/** 只在本次独占目录内模拟另一编辑者。先绑定先前创建的短稿，再从同一文件句柄追加；拒绝新建替身或接触外部文件。 */
function drift(sample,id) {
  sample.guard()
  const {file}=sample
  check(stamp(file,true,true)===id&&readFileSync(file,'utf8')===old,'OLD_FILE')
  const fd=openSync(file,'r+')
  try {
    const stat=fstatSync(fd,{bigint:true})
    const physical=[stat.dev,stat.ino,stat.birthtimeNs,stat.ctimeNs,stat.mtimeNs,stat.size].join(':')
    check(stat.isFile()&&stat.nlink===1n&&physical===id&&stamp(file,true,true)===id,'HANDLE')
    const extra=Buffer.from(altered.slice(old.length))
    check(writeSync(fd,extra,0,extra.length,Number(stat.size))===extra.length,'APPEND')
  } finally {closeSync(fd)}
  check(readFileSync(file,'utf8')===altered,'DRIFT')
  return stamp(file,true,true)
}

/** 只代选这次应用内的一次原生对话框。kind 固定资料、重选、出处或指定版导出，index 仅对单件出处有效。 */
async function choose(session,kind,trigger,index) {
  const {app,scope,sample}=session
  await owner(session,scope)
  sample.guard()
  const options={profile:scope.profile,kind,files:kind==='source'?[sample.paths[index]]:sample.paths,file:sample.file}
  const handle=await app.evaluateHandle(({app,dialog,BrowserWindow},{profile,kind,files,file})=>{
    const saving=kind==='save',single=kind==='source',windows=BrowserWindow.getAllWindows()
    const method=saving?'showSaveDialog':'showOpenDialog',original=dialog[method]
    const titles={save:'选择 Markdown 导出位置，稍后核对再写入',pick:'选择本地资料（最多 8 份）',
      source:'选择当时引用的原件，仅核对该版本和位置',review:'重选本次任务引用的全部原件'}
    const mode=saving?'dontAddToRecent':single?'openFile,dontAddToRecent':'openFile,multiSelections,dontAddToRecent'
    let resolve,calls=0,selected=false
    const wait=new Promise(done=>{resolve=done})
    // 只有本进程唯一主窗、原数据根和本次预期的选择行为能收到文件；其余全部取消并终止。
    const once=async(parent,op)=>{
      selected=++calls===1&&windows.length===1&&parent===windows[0]&&!parent.isDestroyed()&&BrowserWindow.getAllWindows().length===1&&
        app.getPath('userData')===profile&&app.getPath('sessionData')===profile&&op?.title===titles[kind]&&
        op.properties?.join(',')===mode&&op.filters?.[0]?.extensions?.includes('md')&&(!saving||op.defaultPath==='文档-v3.md')
      resolve(selected)
      if(!selected)return {canceled:true,filePaths:[]}
      return saving?{canceled:false,filePath:file}:{canceled:false,filePaths:files}
    }
    dialog[method]=once
    // 快捷重选前产品还需保存草案，等实际选框回调，超时绝不再次点击。
    return {called:()=>Promise.race([wait,new Promise(done=>setTimeout(()=>done(false),15000))]),restore:()=>{
      if(dialog[method]!==once)return false
      dialog[method]=original
      return calls===1&&selected&&dialog[method]===original
    }}
  },options)
  try {
    sample.guard()
    await trigger.click()
    check(await handle.evaluate(handler=>handler.called()),'PICKER')
  } finally {
    const ok=await handle.evaluate(handler=>handler.restore())
    await handle.dispose()
    check(ok,'DIALOG')
  }
  sample.guard()
}

/** 对应本题的每次明确确认最多代点一次。记录操作和未知费用，实际领取另以同一库的独立回执统计。 */
function intent(session,step) {
  const {report,state,full}=session
  const action=['资料问答','首版生成','第三版重新交付'][step]
  check(action&&report.次数===step&&state.已核实领取===step&&(step<2||full),'ONCE')
  report.次数++
  state.操作记录.push({动作:action,已核实领取:false,实报Token:null,费用:null})
}

/** 核实完成的资料问答、原生任务归属和各版领取。只在本次新库执行只读查询，记录条数与比对结果，不取历史正文。 */
function ledger(session,{version=0,returned=false,extra=false,decided=0,accepted=false,exports=0}={}) {
  const {scope,sample,state,report}=session
  sample.guard()
  // 新库核账由同一应用的 Electron 只读执行。旧专项仍用原数据库和旧执行器，不互相探测历史记录。
  if(scope.workspace)return scope.ledger(session,{version,returned,extra,decided,accepted,exports})
  const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite')
  const db=new DatabaseSync(join(scope.profile,'bandi-p2.sqlite'),{readOnly:true})
  const tasks=Number(version>0),runs=tasks+Number(version===3)
  try {
    db.exec('BEGIN')
    const expected={attempts:1,chat_history:1,local_tasks:tasks,task_plans:tasks,task_steps:tasks,task_runs:runs,
      task_increases:Number(extra),documents:version,document_sources:version*2,feedback_returns:Number(returned),
      feedback_items:returned?2:0,feedback_decisions:decided,document_acceptances:Number(accepted),document_exports:exports,personal_memory:0}
    // 一条原答复只能派一个任务，手工版不占额度；新增的第二次实际领取必须来自退回后的一次明确追加。
    for(const [key,n] of Object.entries(expected))check(db.prepare('SELECT COUNT(*) n FROM '+key).get().n===n,'COUNT')
    const count=(sql,...args)=>db.prepare('SELECT COUNT(*) n FROM '+sql).get(...args).n
    check(count(`attempts a JOIN visible_history h ON h.attemptId=a.id JOIN chats c ON c.id=h.chat AND c.scope=h.scope
      WHERE c.title='主会话' AND a.calls=1 AND a.state='completed' AND h.engine='Codex' AND h.profileRef='cli-Codex'
      AND h.policyRevision='win-cli-1' AND json_array_length(h.sources)=2 AND h.question=?`,sample.question)===1,'CLAIM')
    check(count(`local_tasks t JOIN visible_history h ON h.attemptId=t.sourceAttempt AND h.scope=t.scope AND h.chat=t.chat
      WHERE json_extract(t.target,'$.purpose')='task-document' AND json_extract(t.target,'$.native')=1
      AND json_extract(t.target,'$.profileRef')='cli-Codex' AND json_extract(t.target,'$.engine')='Codex'
      AND t.allowance=?`,1+Number(extra))===tasks,'TARGET')
    // 版本、作者、字节和原文位置要能回到同一条任务和同一份问答。只比对本页重建的正文摘要。
    check(count("task_runs WHERE state='submitted'")===runs,'RUN')
    check(count('task_increases WHERE extra=1 AND documentVersion=2')===Number(extra),'INCREASE')
    check(count(`document_sources s JOIN documents d USING(deliveryId,version) JOIN local_tasks t ON t.id=d.taskId
      JOIN visible_history h ON h.attemptId=t.sourceAttempt JOIN json_each(h.sources) j ON j.key=s.number-1
      WHERE json_extract(j.value,'$.id')=s.sourceId AND json_extract(j.value,'$.version')=s.sourceVersion
      AND json_extract(j.value,'$.location')=s.location AND json_extract(j.value,'$.name')=s.name`)===2*version,'PROVENANCE')
    for(let v=1;v<=version;v++)check(count(`documents WHERE version=? AND parentVersion IS ? AND
      (author='user')=? AND digest=?`,v,v===1?null:v-1,Number(v===2),digest(session.bodies[v-1]))===1,'DIGEST')
    // 仅限在交付与本次验收对应时核导出，不能把手工稿或其他版本的成功记录冒充第三版。
    if(accepted)check(count('document_acceptances WHERE version=3 AND digest=?',digest(session.bodies[2]))===1,'ACCEPTED')
    if(exports)checkExports(db,session.bodies[2],exports)
  } finally {db.close()}
  sample.guard()
  const project=new DatabaseSync(join(scope.profile,'local-projects-v1.sqlite'),{readOnly:true})
  try {
    for(const key of ['jobs','agent_tasks','folders','reads'])check(!project.prepare('SELECT COUNT(*) n FROM '+key).get().n,'PROJECT')
  } finally {project.close()}
  sample.guard()
  check(report.次数===1+runs,'ATTEMPTS')
  state.已核实领取=1+runs
  state.操作记录[runs].已核实领取=true
}

/** 对照指定版正文 text 和截至 total 的导出决定。取消与外部改动拒绝时不可产生写后摘要。 */
function checkExports(db,text,total) {
  const rows=db.prepare(`SELECT e.state,e.action,e.name,e.beforeDigest,e.beforeSize,e.afterDigest,e.afterSize
    FROM document_exports e JOIN document_acceptances a USING(reviewId)
    WHERE a.version=3 AND a.digest=? AND e.finished IS NOT NULL ORDER BY e.rowid`).all(digest(text))
  check(rows.length===total,'EXPORT_COUNT')
  for(const [i,row] of rows.entries()) {
    const before=['',old,altered][i]
    check(row.name===fileName&&row.state===['cancelled','changed','succeeded'][i]&&
      row.action===(i?'task.exportConfirm':'task.exportCancel')&&row.beforeDigest===(before?digest(before):null)&&
      row.beforeSize===Buffer.byteLength(before)&&row.afterDigest===(i===2?digest(text):null)&&
      row.afterSize===(i===2?Buffer.byteLength(text):null),'EXPORT_RESULT')
  }
}

/** 只引用两件原件的第二段；资料顺序、段落和版本均由当前预览反查。 */
async function select(session) {
  const {page,sample,versions}=session
  await choose(session,'pick',button(page,'选择资料'))
  const modal=dialog(page,'资料预览')
  await modal.waitFor()
  check(same(await modal.locator('.source b').allTextContents(),names),'NAMES')
  for(const [i,text] of excerpts.entries()) {
    const item=modal.locator('.source').nth(i),parts=item.locator('.part')
    const version=await item.locator('small').textContent()
    check(/^[a-f0-9]{10}$/.test(version)&&same(await parts.locator('p').allTextContents(),sample.texts[i].split('\n\n')),'SAMPLE')
    versions.push(version)
    check(await parts.nth(1).locator('span').textContent()===location&&await parts.nth(1).locator('p').textContent()===text,'SEGMENT')
    await parts.nth(1).getByRole('radio').check()
  }
  await button(modal,'确认引用').click()
  await modal.waitFor({state:'hidden'})
  // 实装下写入回执会先关闭弹窗，订阅稍后才绘制选段。等第二枚标签出现，再逐字比对两份位置，不能重按确认。
  await page.locator('.attachments .chip button:first-child').nth(1).waitFor()
  check(same(await page.locator('.attachments .chip button:first-child').allTextContents(),labels),'CHIPS')
}

/** 首窗和冷启均从可见原题定位。只接收约定格式和两处引用，不让模型添加的额外要求进入另一项任务。 */
async function answer(session) {
  const {page,sample,versions}=session
  const row=region(page,'对话记录').locator('article')
  await row.locator('.agentMeta .pill').filter({hasText:/^(已回答|待核实|失败|已停止)$/}).waitFor({timeout:125000})
  check(await row.count()===1&&await row.locator('.agentMeta .pill').textContent()==='已回答'&&
    await row.locator('.agentMeta b').textContent()==='Codex'&&await row.locator('.user').textContent()===sample.question,'ANSWER')
  // 模板允许中数交界增减半角空格，传入文档时仍与页面可见的该条原答逐字核对。
  const text=await row.locator('.markdown').innerText()
  check(text.replaceAll(' ','')===sample.answer.replaceAll(' ','')&&(!session.answer||text===session.answer),'TEXT')
  session.answer=text
  const refs=row.locator('.citation')
  check(same(await refs.allTextContents(),labels),'CITATIONS')
  for(const [i,id] of versions.entries())check(await refs.nth(i).getAttribute('title')==='选择原件核对出处 · '+id,'SOURCE_VERSION')
  check(!await field(page).inputValue()&&!await page.locator('.attachments .chip,.projectFiles,.agentJob,.review').count(),'CLEAN')
  await row.getByText('转为任务后，可核对引用并用本机 Codex 生成文档。',{exact:true}).waitFor()
  return row
}

/** 仅实际选入本次两段，回车只核对。明确确认前复核零任务与原件，丢回执时不重新发送。 */
async function ask(session) {
  const {page,state,scope,sample,shot}=session
  state.阶段='选择两份原件'
  const prior=await field(page).inputValue()
  check((scope.workspace?!prior:/^虚构晨岚馆有十二个蓝杯子，送走五个。请只回复编号 [0-9A-F]{8}、一个空格和剩余数量，用中文数字及量词“个”表示。$/
    .test(prior))&&!await page.locator('.history article').count(),'INITIAL')
  await field(page).fill(sample.question)
  await select(session)
  await page.locator('.composeFooter').getByText('草稿已同步',{exact:true}).waitFor()
  await field(page).press('Enter')
  const panel=region(page,'发送前核对')
  await panel.waitFor()
  check(await panel.locator('.questionBody').count()===1&&await panel.locator('.questionBody p').textContent()===sample.question&&
    await panel.locator('.delivery div').first().textContent()==='接收方　本机 Codex CLI','RECIPIENT')
  check(same(await panel.locator('.reviewBox .pair .flex').allTextContents(),labels)&&
    same(await panel.locator('.reviewBox .pair small:first-of-type').allTextContents(),['#1','#2']),'ORDER')
  // 明确核对当前个人权限和两段实际字数。其他项目、记忆或整份文件不能混在另一个核对对象内。
  const policy=panel.locator(':scope > .pair')
  check(await policy.locator('svg').count()===4&&(await policy.last().innerText()).includes('临时空目录 · 只读模式')&&
    await panel.locator('p.explain').textContent()==='问题 '+sample.question.length+' 字 · 资料 '+excerpts.join('').length+' 字 · 仅传入本题与选区','READ_ONLY')
  await shot(1440,'文档问答核对')
  await owner(session,scope)
  await scope.count(0,session)
  sample.guard()
  state.阶段='只读问答'
  check(await button(panel,'确认发送').isEnabled()&&await field(page).inputValue()===sample.question,'ASK')
  // 当前工作区默认核对到收件范围即止。未授权真实投递时保留草稿，重开只核对原题、版本与所选两段。
  if(scope.workspace&&!scope.send) {
    await button(panel,'关闭核对').click()
    await panel.waitFor({state:'hidden'})
    return
  }
  intent(session,0)
  await button(panel,'确认发送').click()
  const article=await answer(session)
  await scope.count(1,session)
  await ledger(session)
  state.原问题引用两处=true
  if(scope.workspace)await citedSources(session,article)
  return article
}

/** 从原问答逐一重选对应原件。核对历史出处而非仅检查引用按钮，确认回查不会追加草稿附件。 */
async function citedSources(session,article) {
  const {page,versions,state}=session
  for(const [i,text] of excerpts.entries()) {
    await choose(session,'source',article.locator('.citation').nth(i),i)
    const modal=dialog(page,'历史出处')
    await modal.waitFor()
    check(await modal.locator('.source .small').textContent()===location+' · '+versions[i]&&
      await modal.locator('.source .msg').textContent()===text,'SOURCE_TEXT')
    await button(modal,'关闭出处').click()
    await modal.waitFor({state:'hidden'})
  }
  check(!await field(page).inputValue()&&!await page.locator('.attachments .chip').count(),'SOURCE_DRAFT')
  state.原问答逐项回查=2
}

/** 从本张许可的公开提示读取本地截止秒。验证当前有效和重选没有延期，不模拟经过十五分钟。 */
async function deadline(session,parent,redo=false) {
  const label=redo?'本次重交核对有效至 ':'文档核验有效至 '
  const stampText=await parent.locator('p.small').filter({hasText:label}).textContent()
  const match=stampText.match(/^(?:文档核验|本次重交核对)有效至 (\d{1,2}):(\d\d):(\d\d)，重选原件不延长。$/)
  check(match,'DEADLINE')
  const [,h,m,s]=match.map(Number)
  const now=new Date(),end=h*3600+m*60+s
  const remaining=(end-now.getHours()*3600-now.getMinutes()*60-now.getSeconds()+86400)%86400
  check(h<24&&m<60&&s<60&&remaining>2&&remaining<=900,'EXPIRES')
  if(session.deadline===undefined)session.deadline=end
  check(session.deadline===end,'EXTENDED')
}

/** 比对当前 draft 的整份提议与原答、原件、许可和额度，verified 指定是否已在本轮重选。 */
async function summary(session,draft,verified) {
  const {versions,goal,criteria}=session
  const box=region(draft,'任务摘要'),offer=draft.locator('.taskOffer')
  await offer.waitFor()
  check(await box.locator('h3').textContent()===goal&&await box.locator('.pair').first().textContent()==='交付负责人资料 Bot · Codex'&&
    same(await box.locator('.pair .excerpt').allTextContents(),[criteria,session.answer]),'SUMMARY')
  check(same(await box.locator('.pair .flex').allTextContents(),labels)&&same(await box.locator('.pair small').allTextContents(),versions),'SUMMARY_FILES')
  check(await offer.locator('b').first().textContent()==='本机 Codex · 客户端默认'&&
    await offer.getByText('任务额度 1 次',{exact:true}).count()===1,'ALLOWANCE')
  const notes=await offer.innerText()
  // 首版核对比重交多写了登录和配置来源；套用重交的连续短句会误拒首版。逐句保留实际收件、用途与计费提示。
  for(const token of ['仅限虚构资料。确认后调用本机 Codex 一次，客户端按自己的登录和配置访问模型，可能计费并保留记录。',
    '仅发送上述目标、验收条件、选中回答与勾选的引用原文。独立只读生成一次，不操作文件或执行命令。',
    '客户端整理片段顺序并指出待核实事项，本机按引用编号还原原文。不会带入项目、记忆或其他对话。'])
    check(notes.includes(token),'PERMISSION')
  check(!/第三方|中转|本机模拟/.test(notes),'MODE')
  await deadline(session,offer)
  check(same(await offer.locator('.excerpt').allTextContents(),verified?excerpts.map((text,i)=>'['+(i+1)+'] '+text):[]),'RESELECT')
  check(await button(draft,'确认并生成初稿').isEnabled()===verified,'SUBMIT')
}

/** 打开真实定稿的快捷提议。完整路线另填两项，仍使用原答、原交付人和两份引用。 */
async function draftTask(session,article) {
  const {page,state,full,scope,shot}=session
  state.阶段='准备任务'
  await button(article,'转为任务').click()
  const draft=dialog(page,'单步任务草案')
  await draft.getByText('快捷核对 · 未保存',{exact:true}).waitFor()
  await summary(session,draft,false)
  if(scope.workspace) {
    await shot(1280,'快捷成文提议')
    state.快捷提议先核对未派发=true
  }
  if(full) {
    await button(draft,'展开完整草案').click()
    check(await draft.getByLabel('任务引擎').inputValue()==='Codex'&&await draft.getByLabel('交付负责人').inputValue()==='research'&&
      await draft.locator('input:checked').count()===2,'FORM')
    await draft.getByLabel('任务目标').fill(complete[0])
    await draft.getByLabel('验收条件').fill(complete[1])
    await button(draft,'核对草案').click()
    await draft.getByText('草案 v1 · 未派发',{exact:true}).waitFor()
    Object.assign(session,{goal:complete[0],criteria:complete[1]})
    await summary(session,draft,false)
  }
  await ledger(session)
  state.阶段='独立重选'
  await choose(session,'review',button(draft,'重选并核实原件'))
  await draft.getByText('原件已核实',{exact:true}).waitFor()
  await summary(session,draft,true)
  await shot(1280,full?'完整成文核对':'快捷成文核对')
  await owner(session,scope)
  await summary(session,draft,true)
  await ledger(session)
  Object.assign(state,{核对前未派发:true,重选两件未延期:true,阶段:'首版生成'})
  intent(session,1)
  await button(draft,'确认并生成初稿').click()
  const first=dialog(page,'首版文档')
  await first.waitFor({timeout:125000})
  return first
}

/** 从所见版逐段还原正文与编号。不是用文本里恰好出现日期来猜出处，正文和右栏原件版本必须一一对应。 */
async function edition(session,modal,version,status) {
  const {versions,bodies,criteria,goal,full}=session
  const header=modal.locator('.versionBar')
  await header.getByText('文档 v'+version+' · '+status,{exact:true}).waitFor({timeout:125000})
  const author=version===2?'人工修订':'资料 Bot'
  check(await header.locator(':scope > span').first().textContent()==='个人空间 · '+author+' · 本机 Codex · 客户端默认','AUTHOR')
  check(await modal.locator('.docPaper h3').first().textContent()===goal&&
    await modal.locator('.docPaper .source .excerpt').textContent()===criteria,'CRITERIA')
  const doc=region(modal,'文档正文')
  const lines=await doc.locator('p').evaluateAll(rows=>rows.map(row=>({
    text:row.querySelector('.excerpt')?.textContent,ref:row.querySelector('.docNote')?.textContent,
    manual:!!row.querySelector('.manual')
  })))
  // 快捷首版允许模型安排段序；完整路线在退回时要求改用评审建议在先，并逐项核对新版依据。
  const order=lines.slice(0,2).map(row=>row.ref)
  check(lines.length===3&&same([...order].sort(),['[1]','[2]'])&&!lines[2].ref,'BODY')
  if(full)check(order[0]===(version===3?'[2]':'[1]'),'ORDER_CHANGED')
  for(const [i,ref] of order.entries()) {
    const n=Number(ref[1])-1,row=modal.locator('[data-source="'+n+'"]')
    check(lines[i].text===excerpts[n]&&!lines[i].manual&&await button(row,'回查出处 '+(n+1)).textContent()===ref+' '+names[n]&&
      await row.locator('.small').textContent()===location+' · '+versions[n],'REFERENCE')
  }
  const last=lines[2]
  if(version===2)check(last.manual&&last.text===note,'MANUAL')
  else {
    // 两份日期事实有据，最终拍板人无法从资料中认定。列出待核实行不能记成冲突已经解除。
    check(!last.manual&&/^(待确认|待核实)[：:]/.test(last.text)&&/产品负责人/.test(last.text)&&
      /冲突|不一致|不相同|分歧|不同|差异|改到|调整|变更|原计划/.test(last.text),'CONFLICT')
    if(version===3)check(last.text.includes('最终拍板人姓名未知'),'UNKNOWN')
  }
  const text=lines.map(row=>row.text+(row.ref?' '+row.ref:'')).join('\n')
  check(!bodies[version-1]||text===bodies[version-1],'HISTORY')
  bodies[version-1]=text
}

/** 二版只替换无引用的末段。后续允许交给模型的完整二版严格限定为两行原件和这条手写说明。 */
async function edit(session,first) {
  const {page,state,bodies,shot}=session
  state.阶段='另存手工版'
  await button(first,'编辑文档').click()
  const editor=first.getByLabel('文档草稿',{exact:true})
  check(await editor.inputValue()===bodies[0],'BASE_VERSION')
  const manual=excerpts.map((text,i)=>text+' ['+(i+1)+']').concat(note).join('\n')
  await editor.fill(manual)
  await button(first,'另存新版').click()
  const modal=dialog(page,'文档预览')
  await edition(session,modal,2,'待验收')
  check(bodies[1]===manual,'EDITED')
  await ledger(session,{version:2})
  await button(modal,'与父版比较').click()
  await region(modal,'父版比较').getByText(note,{exact:true}).waitFor()
  await shot(1024,'成文手工比较')
  await button(modal,'返回正文').click()
  state.手工改稿未新增领取=true
  return modal
}

/** 先明确两条意见和所需依据，再核实追加一次只改变额度；选择原件前逐项对照真实重交范围和截止点。 */
async function returnForChanges(session,modal) {
  const {state,versions,shot,page}=session
  state.阶段='退回两项'
  await button(modal,'退回修改').click()
  await modal.getByLabel('修改意见 1').fill(changes[0])
  await modal.getByLabel('必须解决 1').check()
  await button(modal,'添加意见').click()
  await modal.getByLabel('修改意见 2').fill(changes[1])
  await modal.getByLabel('必须解决 2').uncheck()
  await button(modal,'确认退回').click()
  const disclosure=region(modal,'重新交付范围'),redo=button(modal,'重选原件并重新交付')
  await disclosure.getByText('追加额度不会发送。重交前须另行核对原件。',{exact:true}).waitFor()
  check(!await redo.count(),'BEFORE_BUDGET')
  await ledger(session,{version:2,returned:true})
  state.阶段='追加一次额度'
  await button(modal,'追加一次额度').click()
  await redo.waitFor()
  await ledger(session,{version:2,returned:true,extra:true})
  check(!await button(modal,'追加一次额度').count()&&await modal.getByText('资料 Bot · 剩余 1 次',{exact:true}).count()===1,'BUDGET')
  await disclosure.locator('summary').click()
  const text=await disclosure.innerText()
  for(const item of ['本机 Codex 一次，可能计费','取消选框不会发送','只读整理','不带入其他对话',session.goal,session.criteria])
    check(text.includes(item),'REDO_PERMISSION')
  const refs=labels.map((label,i)=>'['+(i+1)+'] '+label+' · '+versions[i])
  check(same(await disclosure.locator('details p').allTextContents(),[session.answer,...refs,'v2 · '+session.bodies[1],
    '必须修改 · '+changes[0],'建议 · '+changes[1]]),'REDO_INPUT')
  await deadline(session,disclosure,true)
  await shot(1280,'文档重交范围')
  await deadline(session,disclosure,true)
  check(await redo.isEnabled()&&!await page.locator('.agentJob,.permissionBox').count(),'REDO')
  state.阶段='重交第三版'
  intent(session,2)
  await choose(session,'review',redo)
  await edition(session,modal,3,'待验收')
  await ledger(session,{version:3,returned:true,extra:true})
  state.退回两项追加一次=true
}

/** 按第三版可见的两条原意见、回应和证据逐项决定。脚本只演练固定虚构用例，不代表本人验收或判断。 */
async function accept(session,modal) {
  const {state,shot}=session
  state.阶段='第三版逐条依据'
  const opinions=region(modal,'修改意见'),rows=opinions.locator('details')
  const accept=button(modal,'验收此版本')
  check(await rows.count()===2&&await accept.isDisabled()&&!await button(modal,'导出 Markdown').count(),'UNDECIDED')
  for(const [i,text] of changes.entries()) {
    const row=rows.nth(i)
    check(same(await row.locator('.field').allTextContents(),['v2 原意见','v3 回应',i?'本版依据':'依据 · 第 1 段']),'OPINION')
    const [original,reply,evidence]=await row.locator('.pair .excerpt').allTextContents()
    check(original===text&&reply.trim()&&reply!=='尚未回应'&&evidence===(i?'暂无对应段落':excerpts[1]+' [2]'),'EVIDENCE')
  }
  // 不能用“已提到未知”冒充已有姓名依据。处理首项后必须仍不可验收或导出。
  check(await button(rows.last(),'确认已解决').isDisabled(),'MISSING')
  await shot(1440,'重交两项待核对')
  await button(rows.first(),'确认已解决').click()
  await opinions.getByText(/意见 01 · 已解决/).waitFor()
  check(await accept.isDisabled()&&await button(rows.last(),'确认已解决').isDisabled()&&!await button(modal,'导出 Markdown').count(),'REMAINING')
  await ledger(session,{version:3,returned:true,extra:true,decided:1})
  await button(rows.last(),'保留待确认').click()
  await opinions.getByText(/意见 02 · 已保留待确认/).waitFor()
  await accept.click()
  const confirmation=region(modal,'验收核对')
  await confirmation.getByText('已解决 1 条 · 保留待确认 1 条',{exact:true}).waitFor()
  await confirmation.getByText('意见 2 · '+changes[1],{exact:true}).waitFor()
  await button(confirmation,'确认验收').click()
  await edition(session,modal,3,'已验收')
  await finalLedger(session,0)
  state.脚本决定={日期调整:'有首段依据',拍板人姓名:'保留待确认',验收版:3}
}

/** 固定第三版核对后只能增加导出记录。total 为从取消新建到成功覆盖已经取得的本地结果数。 */
async function finalLedger(session,total) {
  await ledger(session,{version:3,returned:true,extra:true,decided:2,accepted:true,exports:total})
}

/** 只检查本批独占目标，before 为空时目录必须仍为空，否则连同先前取得的文件身份一并复查。 */
function verifyTarget(sample,before,id) {
  sample.guard()
  check(same(readdirSync(sample.output),before?[fileName]:[]),'EXPORT_FOLDER')
  if(before)check(stamp(sample.file,true,true)===id&&readFileSync(sample.file).equals(Buffer.from(before)),'EXPORT_FILE')
}

/** 按已验收的第三版选址，核实全文字节、覆盖提示和旧文件。每次都重新通过系统选框，不复用失效预览。 */
async function target(session,modal,before='',id) {
  const {sample,bodies}=session
  verifyTarget(sample,before,id)
  await choose(session,'save',button(modal,'导出 Markdown'))
  const preview=region(modal,'导出预览')
  await preview.waitFor()
  check(await preview.locator('bdi').textContent()===sample.file&&
    await preview.locator('b').textContent()==='导出预览 · 文档 v3 · Markdown · UTF-8 · '+Buffer.byteLength(bodies[2])+' 字节','EXPORT_VERSION')
  const warning=before?'覆盖已有文件 · 原文件 '+Buffer.byteLength(before)+' 字节，覆盖后无法撤销。':'新建文件 · 确认后写入本版正文。'
  check(await preview.locator('p').textContent()===warning&&await button(preview,before?'确认覆盖':'确认导出').isEnabled(),'EXPORT_NOTICE')
  verifyTarget(sample,before,id)
  return preview
}

/** 分别核实取消、确认前原件改变被拒及重新核对后覆盖。操作限本次虚构文件，只有最后一次可写入正文。 */
async function release(session,modal) {
  const {state,sample,shot,bodies}=session
  state.阶段='取消新建导出'
  const empty=await target(session,modal)
  await button(empty,'取消导出').click()
  await modal.getByText(/已取消导出，未写入文件/).waitFor()
  verifyTarget(sample,'')
  await finalLedger(session,1)
  state.阶段='覆盖前变化拒绝'
  writeFileSync(sample.file,old,{flag:'wx'})
  const id=stamp(sample.file,true,true),before=await target(session,modal,old,id)
  await shot(1280,'指定版覆盖核对')
  // 模拟外部编辑发生在预览和确认之间，确认后必须仍是另一编辑者的内容。
  const changed=drift(sample,id)
  await button(before,'确认覆盖').click()
  await modal.getByText(/目标已变化/).waitFor()
  verifyTarget(sample,altered,changed)
  await finalLedger(session,2)
  state.取消及目标漂移未写入=true
  state.阶段='重选覆盖第三版'
  const fresh=await target(session,modal,altered,changed)
  await button(fresh,'确认覆盖').click()
  await modal.getByText(/导出成功/).waitFor()
  sample.guard()
  session.saved=stamp(sample.file,true,true)
  verifyTarget(sample,bodies[2],session.saved)
  await finalLedger(session,3)
  Object.assign(state,{导出版本:3,导出字节:Buffer.byteLength(bodies[2]),逐字节一致:true})
}

/** 从冷启后的实际入口回查同一提议。已有文档时只读核实旧任务，不能复用只允许空任务的首启检查。 */
async function reopen(session) {
  const {page,scope,full,state}=session
  state.阶段='原答回查'
  await owner(session,scope)
  const open=button(page,'资料与历史'),back=button(page,'返回主会话')
  await open.or(back).waitFor()
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  if(full)await finalLedger(session,3)
  else await ledger(session,{version:1})
  if(await open.isVisible())await open.click()
  await back.waitFor()
  check(!await page.locator('.agentDesk,.attachments .chip,.localProject,.permissionBox').count(),'COLD')
  const article=await answer(session)
  await button(article,'转为任务').click()
  const modal=dialog(page,full?'文档预览':'首版文档')
  await edition(session,modal,full?3:1,full?'已验收':'待验收')
  if(full) {
    // 旧导出成功只证明曾经写入，没有本次系统选框授权，不能借用原位置。
    await region(modal,'验收记录').getByText(/导出成功/).waitFor()
    check(!await button(modal,'打开位置').count(),'OLD_TARGET')
    verifyTarget(session.sample,session.bodies[2],session.saved)
  }
  return modal
}

/** 核实同一任务各版及其出处。历史版只能阅读，当前版另按原编号各选一次原件，不触碰派发入口。 */
async function reread(session) {
  const {page,full,state,report,shot}=session
  const modal=await reopen(session)
  state.阶段='原版与出处'
  if(full)for(const v of [1,2,3]) {
    await page.getByLabel('文档版本',{exact:true}).selectOption(String(v))
    const current=dialog(page,v===1?'首版文档':'文档预览')
    await edition(session,current,v,v===3?'已验收':'历史版本')
    if(v!==3)check(!await button(current,'导出 Markdown').count()&&!await button(current,'验收此版本').count(),'HISTORY_READONLY')
  }
  for(const [i,text] of excerpts.entries()) {
    const row=modal.locator('[data-source="'+i+'"]')
    await choose(session,'source',button(row,'回查出处 '+(i+1)),i)
    const shown=region(row,'原文片段')
    await shown.waitFor()
    check(await shown.textContent()===text,'ORIGINAL_TEXT')
  }
  await shot(1024,'成文冷启回查')
  if(full)await finalLedger(session,3)
  else await ledger(session,{version:1})
  check(report.次数===(full?3:2),'RESEND')
  Object.assign(state,{同库原题与逐版一致:true,原件回查:2,项目任务:0,阶段:'完成'})
}

/** 只暴露固定错误分类和脚本行号，避免选框参数、路径、模型结果或计费信息进入异常记录。 */
function fail(state,error) {
  state.故障=/^DOC_[A-Z_]+$/.test(error?.message)?error.message:error?.name==='TimeoutError'?'DOC_TIMEOUT':'DOC_CHECK'
  state.行号=Number(String(error?.stack).match(/native-document-check\.mjs:(\d+):/)?.[1])||null
  throw Error(state.故障)
}

/** 不调用引擎的入口也要核对同一份选段和草稿。重开只能显示原题，不能恢复“确认发送”状态或自动创建任务。 */
async function restoreDraft(session) {
  const {scope,sample,page,versions,shot,state}=session
  sample.guard()
  await scope.enter(session,true)
  await page.locator('.attachments .chip').nth(1).waitFor()
  check(await field(page).inputValue()===sample.question&&
    same(await page.locator('.attachments .chip button:first-child').allTextContents(),labels),'DRAFT')
  check(!await page.locator('.history article,.review').count()&&!await button(page,'确认发送').count(),'UNSENT')
  // 同名文件和重新选过的段落都不能替代初次选材。两条分别打开并核对原版本和实际勾选位置。
  for(const [index,text] of excerpts.entries()) {
    await page.locator('.attachments .chip button:first-child').nth(index).click()
    const modal=dialog(page,'资料预览')
    await modal.waitFor()
    check(await modal.locator('.source small').textContent()===versions[index]&&
      await modal.locator('.part:has(input:checked) p').textContent()===text,'DRAFT_SOURCE')
    await button(modal,'取消').click()
    await modal.waitFor({state:'hidden'})
  }
  await scope.count(0,session)
  await shot(1024,'文档选段冷启回查')
  Object.assign(state,{原选段冷启回查:2,未发送:true,阶段:'完成'})
}

/** 供主控在全新个人主窗调用。full 只决定是否演练退回及导出，返回的冷启回调绝不发问或重交。 */
export async function documentCheck({app,page,root,report,shot,full,workspace}) {
  const state=report.文档={阶段:'空库',操作:'脚本代点',路径:full?'完整草案':'快捷核对',接收方:'本机 Codex CLI',
    操作记录:[],已核实领取:0,供应商请求数:null,费用:null,本人判断:'未核实'}
  try {
    check(typeof full==='boolean'&&report.次数===0,'ENTRY')
    // 同一套页面核对动作可以验证本机工作区；旧演练的固定库名不能用于新入口，也不从新工作区查旧库。
    const original=workspace?undefined:await import('./native-materials-check.mjs')
    const scope=workspace??original.isolated(root)
    if(workspace)await scope.enter({app,page},false)
    else await original.enter({app,page},scope,0)
    const session={app,page,scope,full,state,report,shot,sample:originals(root,scope),bodies:[],versions:[],goal:quick[0],criteria:quick[1]}
    const article=await ask(session)
    if(!article&&workspace&&!scope.send) {
      Object.assign(state,{阶段:'待重开核对草稿',原件已选:2,未发送:true,路径:'仅核对资料和草稿'})
      return async({app,page,shot})=>{
        try {await restoreDraft({...session,app,page,shot})} catch(error) {fail(state,error)}
      }
    }
    const first=await draftTask(session,article)
    await edition(session,first,1,'待验收')
    await ledger(session,{version:1})
    state.首版两处引用与冲突待核实=true
    await shot(1440,'文档首版')
    if(full) {
      const modal=await edit(session,first)
      await returnForChanges(session,modal)
      await accept(session,modal)
      await release(session,modal)
    }
    const title=full?'文档预览':'首版文档',current=dialog(page,title)
    await button(current,'关闭'+title).click()
    await current.waitFor({state:'hidden'})
    await button(page,'返回主会话').click()
    await page.locator('.agentDesk').waitFor()
    state.阶段='等待冷启'
    // 保留这一批的原件身份和版本正文仅供内存比对，主控冷启只能替换应用、页面与脱敏截图方法。
    return async({app,page,shot})=>{
      try {await reread({...session,app,page,shot})} catch(error) {fail(state,error)}
    }
  } catch(error) {fail(state,error)}
}

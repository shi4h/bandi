import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {prepareQuestion} from './send-smoke.mjs'
import {checkImage,safeJson} from './win-report.mjs'
import {resize} from './win-window.mjs'

const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']
const fixtures=['周一例会.md','周三评审.md','本周任务清单.xlsx']
// 选材、三版正文、重开回查均使用同一选段预期，日期、工作表单元格与原有空格也不能丢失。
const excerpts=['计划 6 月 18 日上线，周三再核对准备情况。','建议改到 6 月 20 日，等产品负责人确认。',
  'A6  上线准备清单已完成首轮核对，最终日期待确认。']
const changed='另一编辑者的虚构修改'
const improvement='把工作表的上线准备进展放在第一段，再列两处不同日期。回复意见时标明新版第 1 段。'
const criteria='只用三处原文，首段先列周一计划，列出日期冲突及待谁确认。'
const unknown='资料不能确定最终拍板人的姓名。待核实行请写“最终拍板人姓名未知”，本条回复的段号必须为0，待本人确认。'
const replacement='本次退回仅替换原验收条件“首段先列周一计划”，以本条新排序为准，其余条件保留。'

/** 证明当前只读连接来自本轮安装工作区。只记数量和归属核对结果，不把模型或个人资料写回收据。 */
async function facts({database,profile,root,app}) {
  assert.ok(profile===join(root,'profile')&&database===join(profile,'bandi-p3-review.sqlite'))
  assert.ok(lstatSync(database).nlink===1&&realpathSync.native(database)===database)
  return app.evaluate(({app},{database,profile})=>{
    if(!app.isPackaged||app.getPath('userData')!==profile)throw Error('SCOPE_DENIED')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233)throw Error('SCOPE_DENIED')
      // 全库计数同时拦下重复派发、误建项目任务和模拟执行，不能只看最新的成功版本。
      const count=table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n
      const records=['attempts','local_tasks','task_runs','documents','document_acceptances','task_increases','queue_attempts'].map(count)
      const active=db.prepare('SELECT t.sourceAttempt,t.allowance,t.target,h.attemptId FROM local_tasks t '+
        'JOIN visible_history h ON h.scope=t.scope AND h.chat=t.chat AND h.attemptId=t.sourceAttempt').all()
      const valid=active.every(row=>JSON.parse(row.target).purpose==='task-document'&&row.attemptId===row.sourceAttempt)
      // 文档与原问答要有独立会话。人工版不能产生外部尝试，意见决定也不能增加调用次数。
      const attempts=db.prepare('SELECT sessionId,turnId,id FROM task_runs UNION ALL SELECT sessionId,turnId,attemptId FROM chat_history').all()
      const separate=['id','sessionId','turnId'].every(key=>new Set(attempts.map(row=>row[key])).size===attempts.length)
      const docs=db.prepare('SELECT version,parentVersion,author FROM documents ORDER BY version').all()
      return {records,valid:valid&&active.length===records[1],separate,allowance:active[0]?.allowance,
        decisions:count('feedback_decisions'),exports:count('document_exports'),
        versions:docs.map(doc=>[doc.version,doc.parentVersion,doc.author==='user'?'手工':'引擎'])}
    }finally{db.close()}
  },{database,profile})
}

/** 各条路径独立留证。desk 只核本次工作区，保存预览的完整地址、选框路径与本机收件编号一律遮罩。 */
function captures({ui,output,full,conflict,desk}) {
  const {page,root}=ui
  const images=[]
  const trail=desk?(full?'工作区完整':'工作区快捷'):conflict?'原冲突':full?'完整':'快捷'
  /** 按当前步骤的内容宽度截图并核实尺寸，遮挡本机位置与目标编号，保留来源和写作要求。 */
  async function shot(width,step) {
    await resize(ui,width)
    desk?.check()
    const shown=(await page.locator('body').innerText()).replaceAll(root,'').replaceAll('\\','/')
    safeJson(shown)
    // 导出预览及回执的路径不进入证据；遮罩后仍保留目标是否已变和版本号等关键决定。
    const mask=[page.getByText(root),page.locator('.docActions .small[title],.footer .small[title]'),
      page.locator('.delivery > div:nth-child(2),.reference .small')]
    if(desk)mask.push(page.locator('.releaseDecision bdi,.releaseRecord > p:first-child,.history .user,.history .msg'))
    assert.ok(await page.evaluate(size=>{
      const nodes=[document.documentElement,...document.querySelectorAll('dialog[open],.decision .choices,.taskOffer')]
      return innerWidth===size&&nodes.every(node=>node.scrollWidth<=node.clientWidth+1)
    },width))
    const name='T10-'+trail+'-'+step+'-'+width+'.png'
    const hidden=desk?'.releaseDecision bdi,.releaseRecord > p:first-child{visibility:hidden!important}':''
    const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6',style:hidden})
    desk?.check()
    writeFileSync(join(output,name),data,{flag:'wx'})
    checkImage(join(output,name),width)
    images.push(name)
  }
  return {shot,images}
}

/** 仅由调用方操作受控系统选框。按文件名逐段勾选，系统返回次序不决定引用编号，任何异常不回退到固定入口。 */
async function pickSources(ui,pick,names) {
  const {page}=ui
  await button(page,'选择资料').click()
  await pick(ui,'question')
  const dialog=page.getByRole('dialog',{name:'资料预览'})
  await dialog.waitFor()
  // 对照本批初始题的三个完整选段。原文变化、同名原件或整份文件都不能作为原冲突的对照。
  assert.deepEqual((await dialog.locator('.source b').allTextContents()).sort(),[...names].sort())
  for(const [i,name] of names.entries()){
    const file=dialog.locator('.source').filter({has:page.getByText(name,{exact:true})})
    const row=file.locator('.part').filter({has:page.getByText(locations[i],{exact:true})})
    assert.ok(await row.locator('p').textContent()===excerpts[i])
    await row.getByText(locations[i],{exact:true}).click()
  }
  // 用户看到的选区仍由产品资料服务确认，不能通过注入文件路径替代。
  await button(dialog,'确认引用').click()
  await dialog.waitFor({state:'hidden'})
}

/** 发一次独立虚构问答。选用系统选框时先核对三份资料，外层按实际宿主核对四道验证，不准多发原题。 */
export async function question(ui,shot,pick,names) {
  const {app,page,root}=ui
  const tag='PAPER-'+randomBytes(6).toString('hex').toUpperCase()
  const question='虚构题号 '+tag+'。本周上线安排是否一致？请逐字保留本题号、两个日期的空格和“待确认”，'+
    '另述准备进展。引用全部所选片段，按 1、2、3 顺序列出 citations。'
  const files=names.map(name=>join(root,'虚构资料',name))
  await button(page,'主会话').click()
  if(pick)await pickSources(ui,pick,names)
  const verify=page.getByRole('region',{name:'第三方 Codex 验证'})
  await button(verify,'验证第三方 Codex').click()
  const passed=verify.getByText('第三方 Codex 已验证',{exact:true})
  await passed.or(verify.getByText(/验证不可用/)).waitFor({timeout:165000})
  assert.ok(await passed.isVisible())
  const review=await prepareQuestion(pick?{page,app,question}:{page,app,question,files,locations})
  // 只读资格、接收方和被选出处全部按当前窗口逐项比对。不能从旧历史或窗口外手填核对号。
  const text=await review.innerText()
  for(const key of [...names,...locations,tag,'本机已选第三方中转','禁止写入和执行命令','原生只读'])assert.ok(text.includes(key))
  assert.deepEqual(await review.locator('.reviewBox .pair .flex').allTextContents(),names.map((file,i)=>file+' · '+locations[i]))
  assert.deepEqual(await review.locator(':scope > .pair .mute').allInnerTexts(),Array(4).fill('当前配置已核实'))
  await shot(1440,'本次选区')
  await button(review,'确认发送').click()
  const article=page.locator('.history article').filter({hasText:tag})
  const state=article.locator('.pill')
  await state.filter({hasText:/^(已完成|失败|待核实)$/}).waitFor({timeout:115000})
  assert.equal(await state.innerText(),'已完成')
  const answer=await article.locator('.msg').innerText()
  for(const value of [tag,'6 月 18 日','6 月 20 日','待确认'])assert.ok(answer.includes(value))
  assert.deepEqual(await article.locator('.citation').allInnerTexts(),names.map((name,i)=>name+' · '+locations[i]))
  assert.deepEqual((await facts(ui)).records,[1,0,0,0,0,0,0])
  return article
}

/** 从同一条定稿主动核验文档能力。完整路线先选不支持的客户端，只能存稿。
 * 仅本轮完整工作区额外核实两种保稿原因和当前视图，恢复全部选段后仍按原方式重选原件。 */
async function prepare({ui,full,shot,article,pick,desk}){
  const {page}=ui
  const verify=article.getByRole('region',{name:'只读文档验证'})
  await button(verify,'验证文档生成').click()
  const ready=verify.getByText(/文档生成已验证/)
  await ready.or(verify.getByText(/上次核验不可用/)).waitFor({timeout:165000})
  assert.ok(await ready.isVisible())
  await button(article,'转为任务').click()
  const draft=page.getByRole('dialog',{name:'单步任务草案'})
  await draft.getByText('快捷核对 · 未保存').waitFor()
  const submit=button(draft,'确认并生成初稿')
  assert.ok(await submit.isDisabled())
  if(full){
    await button(draft,'展开完整草案').click()
    await draft.getByLabel('任务目标').fill('撰写本周上线周报，列出计划和建议及准备进展。')
    const engine=draft.getByLabel('任务引擎')
    await engine.selectOption('Antigravity')
    await button(draft,'核对草案').click()
    await draft.getByText(/仅保存本地草案/).waitFor()
    assert.equal(await button(draft,'重选并核实原件').count(),0)
    if(desk?.history)await desk.history.beforeReload(draft)
    await shot(1024,'无接收方保稿')
    // 不支持的引擎不能自动切换。重载仍从原答复打开任务，扩展仅旁观这一条实际查询。
    await page.reload()
    if(desk?.history)await desk.history.afterReload(draft)
    else await button(page,'转为任务').click()
    await button(draft,'修改草案').click()
    assert.equal(await engine.inputValue(),'Antigravity')
    assert.deepEqual((await facts(ui)).records,[1,0,0,0,0,0,0])
    await engine.selectOption('Codex')
    await draft.getByLabel('验收条件').fill(criteria)
    // 仅完整工作区核实取消勾选后的保稿；重新勾选仍要通过下方真实原件核验和单次确认。
    if(desk?.history)await desk.history.withoutSources(draft,criteria)
    await button(draft,'核对草案').click()
  }
  await button(draft,'重选并核实原件').click()
  if(pick)await pick(ui,'review')
  await draft.getByText('原件已核实').waitFor()
  const projection=await draft.locator('.taskOffer').innerText()
  for(const value of ['第三方 HTTP 中转','可能计费','6 月 18 日','6 月 20 日','首轮核对'])assert.ok(projection.includes(value))
  await shot(1280,'本次核对')
  // 原对照组继续复验防双击；普通工作区只点一次，避免把重复请求当成本人追加的生成决定。
  if(desk)await submit.click()
  else await submit.evaluate(element=>{element.click();element.click()})
  const first=page.getByRole('dialog',{name:'首版文档'})
  await first.waitFor({timeout:115000})
  const body=await first.getByLabel('文档正文').innerText()
  for(const value of ['6 月 18 日','6 月 20 日','首轮核对','待核实','产品负责人'])assert.ok(body.includes(value))
  assert.deepEqual((await facts(ui)).records,[1,1,1,1,0,0,0])
  await shot(1440,'首版')
  return first
}

/** 逐版读取实际显示的正文引用顺序。条目均须来自原授权资料，不能靠回复声称“已调整”冒充正文发生变化。 */
async function ordered(modal,leading,full=true) {
  const doc=modal.getByLabel('文档正文')
  const order=await doc.locator('.docNote').evaluateAll(nodes=>nodes.map(node=>Number(node.textContent.slice(1,-1))))
  assert.deepEqual([...order].sort(),[1,2,3])
  if(leading)assert.equal(order[0],leading)
  // 原条件始终保留在原任务上。检查首段实际原文，排除本机改写验收条件、空段插入或引用位置错配。
  if(full)assert.ok(await modal.locator('.docPaper .source .excerpt').textContent()===criteria)
  const first=doc.locator('p').first()
  // 快捷首版未指定段序，按每一段真实的原件号和对应事实核验，不能将题面的日期当作原文引用。
  const cited=await doc.locator('p:has(.docNote) .excerpt').allTextContents()
  assert.ok(cited.length===3&&cited.every((text,i)=>text===excerpts[order[i]-1]))
  assert.ok((await first.locator('.docNote').textContent())==='['+order[0]+']')
  return order
}

/** 核对两条意见的各自依据。原冲突组始终在待核对处结束，工作区完整草案按真实退回记录核对显式替换条件。 */
async function pending(modal,rows,shot,previous,options={}) {
  const order=await ordered(modal,3,options.full??true)
  const note=await modal.getByLabel('文档正文').locator('p.warm .excerpt').textContent()
  assert.ok(note.includes('最终拍板人姓名未知'))
  await shot(1440,'第三版待核对')
  // 第三版两处证据要独立判断。仅列出未知无法证明姓名已查明，第二条必须无对应段落。
  for(const [i,text] of [(options.updated??'')+improvement,unknown].entries()){
    const row=rows.nth(i)
    assert.ok((await row.locator('summary').innerText()).includes('待核对'))
    assert.deepEqual(await row.locator('.pair .field').allTextContents(),['v2 原意见','v3 回应',i?'本版依据':'依据 · 第 1 段'])
    const [original,reply,evidence]=await row.locator('.pair .excerpt').allTextContents()
    assert.ok(original===text&&reply.trim()&&reply!=='尚未回应')
    assert.ok(i?evidence==='暂无对应段落':evidence.includes('首轮核对')&&evidence.endsWith('[3]'))
  }
  assert.ok(await button(rows.first(),'确认已解决').isEnabled())
  assert.ok(await button(rows.last(),'确认已解决').isDisabled())
  await rows.last().scrollIntoViewIfNeeded()
  await shot(1280,'逐项依据')
  return {原条件保留:true,前两版引用顺序:previous,第三版引用顺序:order,首项依据段号:1,拍板人依据段号:null,待本人核对:2}
}

/** 手工另存第二版后分两项退回。原冲突组不提示替换旧条件，在本人决定前停止。完整对照组保留显式替换题面。
 * 若本版要求另核服务，在本人尚未核对及仅解决一条时分开核实导出准备被拒，不改变意见和正常导出流程。 */
async function revise({ui,first,shot,full,conflict,pick,desk}){
  const {page}=ui
  const previous=conflict||desk?[await ordered(first,full?1:null,full)]:[]
  await button(first,'编辑文档').click()
  const draft=first.getByLabel('文档草稿')
  const note='虚构周报小组已核对两份原始记录，最终日期与拍板人的姓名仍需确认。'
  await draft.fill(await draft.inputValue()+'\n'+note)
  await button(first,'另存新版').click()
  const modal=page.getByRole('dialog',{name:'文档预览'})
  await modal.getByText('文档 v2 · 待验收').waitFor()
  assert.ok((await modal.getByLabel('文档正文').innerText()).includes(note))
  if(conflict||desk){
    previous.push(await ordered(modal,full?1:null,full))
    assert.deepEqual(previous[0],previous[1])
  }
  await button(modal,'与父版比较').click()
  if(desk)await modal.getByRole('region',{name:'父版比较'}).getByText(note,{exact:true}).waitFor()
  await shot(1024,'手工比较')
  await button(modal,'返回正文').click()
  // 一条必须解决，另一条不允许捏造姓名。退回后不沿用原版生成资格，也不自动支付第二次。
  await button(modal,'退回修改').click()
  // 3wlw5vzr 曾保留旧顺序。原冲突组只传原修改意见，不能借后来样本的显式替换语句帮助通过。
  const updated=full&&!conflict?replacement:''
  await modal.getByLabel('修改意见 1').fill(updated+improvement)
  await modal.getByLabel('必须解决 1').check()
  await button(modal,'添加意见').click()
  await modal.getByLabel('修改意见 2').fill(unknown)
  await modal.getByLabel('必须解决 2').uncheck()
  await button(modal,'确认退回').click()
  await button(modal,'追加一次额度').click()
  const again=button(modal,'重选原件并重新交付')
  await again.waitFor()
  assert.deepEqual((await facts(ui)).records,[1,1,1,2,0,1,0])
  const disclosure=modal.getByRole('region',{name:'重新交付范围'})
  await disclosure.locator('summary').click()
  for(const text of [improvement,note,'拍板人姓名未知'])assert.ok((await disclosure.innerText()).includes(text))
  if(conflict){
    assert.ok((await disclosure.innerText()).includes(criteria))
    assert.deepEqual((await disclosure.locator('details p').allTextContents()).slice(-2),['必须修改 · '+improvement,'建议 · '+unknown])
  }
  await shot(1280,'退回核对')
  await again.click()
  if(pick)await pick(ui,'redo')
  await modal.getByText('文档 v3 · 待验收').waitFor({timeout:115000})
  const body=await modal.getByLabel('文档正文').innerText()
  assert.ok(body.includes('首轮核对')&&body.indexOf('首轮核对')<body.indexOf('6 月'))
  assert.ok(body.includes('最终拍板人姓名未知'))
  const opinions=modal.getByRole('region',{name:'修改意见'})
  const rows=opinions.locator('details')
  assert.equal(await rows.count(),2)
  assert.ok(await button(modal,'验收此版本').isDisabled())
  if(conflict)return pending(modal,rows,shot,previous)
  if(desk){
    await pending(modal,rows,shot,previous,{full,updated})
    // 仅核对当前版意见，缺依据的一条必须保持展开。冻结此时全部实收计量，后续验收与导出均不得新增。
    desk.freeze()
    assert.equal(await button(modal,'导出 Markdown').count(),0)
    if(desk.history)await desk.history.pending(modal,2)
  }
  // 两条原导出路径和两条普通工作区路径均为脚本代点，不把脚本核对结果计为本人判断。
  await button(rows.first(),'确认已解决').click()
  await opinions.getByText(/意见 01 · 已解决/).waitFor()
  // 缺证不得替用户勾选解决，必须单独选择保留，并确认旧版不能直接通过。
  assert.ok(await button(rows.last(),'确认已解决').isDisabled())
  assert.ok(await button(modal,'验收此版本').isDisabled())
  if(desk)assert.deepEqual(await rows.evaluateAll(nodes=>nodes.map(node=>node.open)),[false,true])
  await shot(1280,'仍缺拍板人')
  if(desk?.history)await desk.history.pending(modal,1)
  await button(rows.last(),'保留待确认').click()
  await opinions.getByText(/意见 02 · 已保留待确认/).waitFor()
  await button(modal,'验收此版本').click()
  if(desk){
    const decision=modal.getByRole('region',{name:'验收核对'})
    await decision.getByText('已解决 1 条 · 保留待确认 1 条',{exact:true}).waitFor()
    await decision.getByText('意见 2 · '+unknown,{exact:true}).waitFor()
    desk.check()
  }
  await button(modal,'确认验收').click()
  await modal.getByText('文档 v3 · 已验收').waitFor()
  return modal
}

/** 导出契约是指定版正文的 UTF-8 原字节。引用文件、版本和位置保存在同版文档账本，不可凭正文含文件名代替核对。 */
async function exported(ui,markdown,names) {
  const {database,profile,app}=ui
  const valid=await app.evaluate(({app},{database,profile,markdown,names,locations})=>{
    if(app.getPath('userData')!==profile)return false
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try{
      const doc=db.prepare('SELECT d.body,d.deliveryId FROM documents d JOIN document_acceptances a '+
        'ON a.deliveryId=d.deliveryId AND a.digest=d.digest AND a.version=d.version WHERE d.version=3').get()
      if(doc?.body!==markdown)return false
      const sources=db.prepare('SELECT number,name,location,sourceVersion FROM document_sources '+
        'WHERE deliveryId=? AND version=3 ORDER BY number').all(doc.deliveryId)
      const history=JSON.parse(db.prepare('SELECT sources FROM visible_history').get().sources)
      // 逐个编号必须能从定稿回查到同一份原件。历史和第三版都要保留三份，不能拿另一版本替代。
      return sources.length===3&&history.length===3&&sources.every((row,i)=>row.number===i+1&&
        row.name===names[i]&&row.location===locations[i]&&history[i].name===row.name&&
        history[i].location===row.location&&history[i].version===row.sourceVersion&&markdown.includes('['+row.number+']'))
    } finally {db.close()}
  },{database,profile,markdown,names,locations})
  assert.ok(valid)
}

/** 核对原任务三版正文，历史首版与手改版均不得使用第三版的定位、导出或确认能力。
 * history 仅在本批冷启回查时传入，用本窗真实查看绑定补核服务拒绝。正常选址和旧版观察均不挂保护。 */
async function versions(page,history){
  if(history)await history.open()
  else await button(page,'转为任务').click()
  const modal=page.getByRole('dialog',{name:'文档预览'})
  await modal.getByText('文档 v3 · 已验收').waitFor()
  assert.equal(await button(modal,'打开位置').count(),0)
  for(const v of [1,2,3]){
    await page.getByLabel('文档版本',{exact:true}).selectOption(String(v))
    const current=page.getByRole('dialog')
    await current.getByText('文档 v'+v+' · '+(v===3?'已验收':'历史版本')).waitFor()
    if(v!==3)assert.equal(await button(current,'导出 Markdown').count(),0)
    assert.ok((await current.getByLabel('文档正文').innerText()).includes('虚构周报小组')===(v===2))
    if(history&&v!==3)await history.previous(current,v)
  }
  return modal
}

/** 原工作区逐次经系统保存框选择。保存框本身不能写入，还需在产品预览中看到目标、覆盖范围和实际字节数。 */
async function target({ui,modal,desk,file},phase,previous){
  await button(modal,'导出 Markdown').click()
  if(desk)await desk.pick(ui,phase)
  const preview=modal.getByRole('region',{name:'导出预览'})
  await preview.waitFor()
  assert.ok((await preview.textContent()).includes(file))
  if(desk){
    assert.ok(await preview.locator('bdi').textContent()===file)
    assert.match(await preview.locator('b').innerText(),/^导出预览 · 文档 v3 · Markdown · UTF-8 · [1-9]\d* 字节$/)
    const text=previous?'覆盖已有文件 · 原文件 '+Buffer.byteLength(previous)+' 字节，覆盖后无法撤销。':'新建文件 · 确认后写入本版正文。'
    await preview.getByText(text,{exact:true}).waitFor()
    desk.check()
  }
  return preview
}

/** 固定导出目标仅在本批独占导出目录。普通工作区另逐次核对系统选框和目录身份，绝不走默认样例的选址。 */
async function release(ui,modal,shot,desk) {
  const {root,page}=ui
  const file=join(root,'文档导出','文档-v3.md')
  const context={ui,modal,desk,file},old='旧虚构稿'
  await target(context,'create')
  await button(modal,'取消导出').click()
  if(desk)await modal.getByText(/已取消导出，未写入文件/).waitFor()
  assert.ok(!lstatSync(file,{throwIfNoEntry:false}))
  if(desk)desk.seed(old)
  else writeFileSync(file,old,{flag:'wx'})
  const preview=await target(context,'overwrite',old)
  const overwrite=button(preview,'确认覆盖')
  await overwrite.waitFor()
  if(desk)await shot(1280,'覆盖预览')
  // 只改本轮明确创建的普通目标，绝不跟随外部链接。第二次必须主动重选并核对新文件。
  assert.ok(realpathSync.native(file)===file&&lstatSync(file).nlink===1)
  if(desk)desk.alter(changed)
  else writeFileSync(file,changed)
  await overwrite.click()
  await modal.getByText(/目标已变化/).waitFor()
  if(desk)await shot(1024,'阻断覆盖')
  assert.equal(readFileSync(file,'utf8'),changed)
  const retry=await target(context,'retry',changed)
  await button(retry,'确认覆盖').click()
  await modal.getByText(/导出成功/).waitFor()
  if(desk)desk.saved()
  const markdown=readFileSync(file,'utf8')
  await exported(ui,markdown,desk?.names??fixtures)
  for(const part of ['6 月 18 日','6 月 20 日','最终拍板人姓名未知','首轮核对'])assert.ok(markdown.includes(part))
  // 重载以原聊天回查。禁用定位旧路径、旧版本覆盖和自动再次确认，三版正文持续可见。
  await page.reload()
  await versions(page)
  await shot(1440,'验收重载')
  assert.equal(readFileSync(file,'utf8'),markdown)
  return Buffer.byteLength(markdown)
}

/** 原生重开只接受本轮普通工作区。原问答和三个版本可回查，逐个选回第三版引用的真实本机原件。
 * 当批反例只绑定当前新进程，不沿用初次核实的旧视图或确认许可。 */
export async function reopenPaper({ui,output,full,desk}){
  const {page}=ui
  desk.check()
  const {shot,images}=captures({ui,output,full,desk})
  await button(page,'主会话').click()
  const modal=await versions(page,desk.history?.cold(ui))
  await exported(ui,desk.content(),desk.names)
  // 每项仅选择自己对应的一件，次序不能由文件名排序、当前正文段序或其他版本的旧投影决定。
  for(const [index,phase] of ['monday','wednesday','sheet'].entries()){
    const row=modal.locator('[data-source="'+index+'"]')
    const cite=button(row,'回查出处 '+(index+1))
    assert.ok((await cite.innerText()).includes(desk.names[index]))
    await cite.click()
    await desk.pick(ui,phase)
    const excerpt=row.getByRole('region',{name:'原文片段'})
    await excerpt.waitFor()
    assert.ok(await excerpt.textContent()===excerpts[index])
  }
  await shot(1440,'同库回查')
  return images
}

/** 由外层按路径分别创建新库。原冲突组止于核对，普通工作区须同时持有原生选框与本批原件核验，失败不回退。 */
export async function run({ui,output,full,conflict=false,pick,desk}){
  assert.ok(typeof full==='boolean'&&typeof conflict==='boolean'&&(!conflict||full))
  if(desk)assert.ok(!conflict&&typeof pick==='function'&&pick===desk.pick)
  else assert.ok(pick===undefined||conflict&&typeof pick==='function')
  const {shot,images}=captures({ui,output,full,conflict,desk})
  const article=await question(ui,shot,pick,desk?.names??fixtures)
  const first=await prepare({ui,full,shot,article,pick,desk})
  const result=await revise({ui,first,shot,full,conflict,pick,desk})
  // 原冲突组与导出组使用不同终态。除核对界面外，还要证明没有验收记录或代表用户的逐项决定。
  const bytes=conflict?0:await release(ui,result,shot,desk)
  const end=await facts(ui)
  assert.deepEqual(end.records,[1,1,2,3,conflict?0:1,1,0])
  assert.ok(end.valid&&end.separate&&end.allowance===2)
  assert.deepEqual(end.versions,[[1,null,'引擎'],[2,1,'手工'],[3,2,'引擎']])
  if(conflict){
    assert.equal(end.decisions,0)
    assert.equal(end.exports,0)
    return {路径:'完整草案原冲突',选材:pick?'本机系统选框':'本批固定原件',普通答复:1,自动建单:0,任务:1,生成:2,手工修改:1,
      交付历史:end.versions,独立线程:true,退回意见:2,...result,验收:0,导出:0,截图:images}
  }
  if(desk)assert.ok(end.decisions===2&&end.exports===3)
  return {路径:full?'完整草案':'快捷核对',普通答复:1,自动建单:0,任务:1,生成:2,手工修改:1,
    交付历史:end.versions,独立线程:true,退回意见:2,日期意见已解决:1,拍板人未知已保留:1,原件覆盖变化已阻断:true,导出版本:3,导出字节:bytes,截图:images}
}

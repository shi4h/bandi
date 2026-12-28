import assert from 'node:assert/strict'
import {verifiedFolder} from './win-accept-window.mjs'
import {randomBytes,randomInt} from 'node:crypto'
import {lstatSync,mkdirSync,readdirSync,realpathSync,writeFileSync} from 'node:fs'
import {basename,dirname,join,relative} from 'node:path'
import {tmpdir} from 'node:os'
import electron from 'electron'
import {_electron} from 'playwright'
import {button,recorder} from './home-check.mjs'
import {prepareQuestion} from './send-smoke.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const widths=[1440,1280,1024]
const recipient='Codex · 本机已选第三方中转'
const source='灯会清单.md',location='第 2 段'

/** 每轮独立造题。第二题不附文件，长答专项额外核实虚构编号和篇幅，不能仅凭 HTTP 状态通过。 */
function questions(root,long) {
  const station='L'+randomBytes(4).toString('hex').toUpperCase()
  const lot='M'+randomBytes(4).toString('hex').toUpperCase()
  const skip='X'+randomBytes(8).toString('hex')
  const first=randomInt(21,40),second=randomInt(41,60)
  // 邻段故意设置不同编号，回答命中该标记说明选区或历史隔离失败。
  const excerpt=`虚构灯会站点 ${station}，上午收到 ${first} 箱灯具，下午又收到 ${second} 箱。`
  const path=join(root,source)
  writeFileSync(path,`未选站点 ${skip}，独立统计。\n\n${excerpt}`,{flag:'wx'})
  const length=randomInt(170,199),cut=randomInt(30,52)
  // 数值和校验结果只在驱动内存中保存。用户问题不包含答案或适配器协议要求。
  const items=[
    {name:'选区',question:'虚构灯会的站点代号是什么？全天共收到多少箱灯具？请用阿拉伯数字并引用所选资料。',
      files:[path],locations:[location],excerpt,code:station,result:first+second,excluded:[skip,lot]},
    {name:'空资料',question:`虚构绳卷 ${lot} 原长 ${length} 米，剪掉 ${cut} 米后还剩多少米？请写出绳卷编号和阿拉伯数字。`,
      files:[],locations:[],excerpt:'',code:lot,result:length-cut,excluded:[skip,station]}
  ]
  if (long) {
    const code='N'+randomBytes(5).toString('hex').toUpperCase()
    items.push({name:'长答',question:`请创作约 500 字的中文虚构故事，讲述纸船在月河 ${code} 寻找星图的经过。保留编号，不引用资料。`,
      files:[],locations:[],excerpt:'',code,excluded:[skip,station,lot]})
  }
  return items
}

/** 手动实装仅在本轮独占空根准备两段灯会资料。返回原件复核器供可选重开使用，不把答案或选择传给窗口。 */
export function preparePersonalFixture(root) {
  // 旧手动窗口沿用了验收选框，却没有生成它唯一允许的资料。限定临时根、目录名与新建语义，绝不借用个人文件。
  assert.ok(dirname(root)===realpathSync.native(tmpdir())&&/^bandi-org-[a-zA-Z0-9]{6}$/.test(basename(root)))
  assert.ok(lstatSync(root).isDirectory()&&root===realpathSync.native(root))
  const folder=join(root,'personal-question'),path=join(folder,source)
  mkdirSync(folder)
  questions(folder)
  /** 同名重建或原地改写后，下一次启动不能重新把这份材料认作当批夹具。只查元数据，不读取替换件正文。 */
  function stamp() {
    const parent=lstatSync(folder,{bigint:true}),item=lstatSync(path,{bigint:true})
    assert.ok(parent.isDirectory()&&item.isFile()&&item.nlink===1n&&path===realpathSync.native(path))
    return [parent.dev,parent.ino,parent.birthtimeNs,item.dev,item.ino,item.birthtimeNs,item.ctimeNs,item.mtimeNs,item.size]
  }
  const fixed=stamp()
  return ()=>assert.ok(stamp().every((value,i)=>value===fixed[i]),'虚构选段原件变化')
}

const projectDb='bandi-p3-review.sqlite'
const organizationDb='bandi-p2.sqlite'

/** 在首次加载后固定个人、组织或双仓隔离库的文件身份。重开前再验一次，不能误用另一份同名库。 */
function identity(profile,dbName='bandi-p1.sqlite') {
  assert.ok([projectDb,organizationDb,'bandi-p1.sqlite'].includes(dbName))
  const file=join(profile,dbName)
  const info=lstatSync(file,{bigint:true})
  assert.ok(info.isFile()&&info.nlink===1n&&!relative(file,realpathSync.native(file)))
  return {file,dev:info.dev,ino:info.ino,birth:info.birthtimeNs}
}

/** 只读本次隔离库。未给游标时只记计数基线，给定后只查本次新增的虚构问答，避免读取其他题目。 */
async function snapshot({app,profile,dbId,dbName},cursor) {
  assert.deepEqual(identity(profile,dbName),dbId)
  const {file}=dbId
  // 用独立只读连接检查原尝试，防止只凭当前视图误判持久化成功或遗漏额外尝试。
  return app.evaluate(({app},{file,profile,cursor,project,organization})=>{
    if(app.getPath('userData')!==profile||process.getBuiltinModule('node:fs').lstatSync(file).nlink!==1)
      throw Error('不是当前独立测试库')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try {
      // 同一读快照内核实应用号和版本。项目库已有开发与交付任务，须保持原数，不能套用空个人库的零值。
      db.exec('BEGIN')
      const [appId,version]=project?[0x42445233,1]:organization?[0x42445032,5]:[0x42445031,7]
      if(db.prepare('PRAGMA application_id').get().application_id!==appId||
        db.prepare('PRAGMA user_version').get().user_version!==version)throw Error('验证库版本不符')
      const counts=db.prepare(`SELECT (SELECT count(*) FROM task_drafts) drafts,
        (SELECT count(*) FROM local_tasks) tasks,(SELECT count(*) FROM sources) refs`).get()
      // 只比较分工、复核、队列的已有工作，不从项目载入对话、文件或交付正文。
      if(project||organization)Object.assign(counts,db.prepare(`SELECT (SELECT count(*) FROM lead_tasks) assigned,
        (SELECT count(*) FROM queue_attempts) runs,
        (SELECT count(*) FROM queue_calls) meters`).get())
      if(project)counts.reviews=db.prepare('SELECT count(*) n FROM review_tasks').get().n
      const attempts=db.prepare('SELECT count(*) n,coalesce(sum(calls),0) calls FROM attempts').get()
      const last=db.prepare('SELECT coalesce(max(cursor),0) n FROM chat_history').get().n
      if(cursor===undefined)return {counts,attempts,last}
      // 只查新写入的消息。原主会话以外的新增尝试也会被独立次数和归属断言发现。
      const rows=db.prepare(`SELECT a.calls,a.state,h.engine,h.question,h.text,c.title
        FROM attempts a JOIN chat_history h ON h.attemptId=a.id
        JOIN chats c ON c.id=a.chat AND c.scope=a.scope WHERE h.cursor>? ORDER BY h.cursor`).all(cursor)
      // 完整快照与失联标记不能当成流式回报，逐条按原尝试号统计已落库的正文事件。
      const deltas=db.prepare(`SELECT (SELECT count(*) FROM chat_events e
        WHERE e.attemptId=h.attemptId AND e.kind='delta') AS n FROM chat_history h
        WHERE h.cursor>? ORDER BY h.cursor`).all(cursor)
      return {rows,counts,attempts,deltas:deltas.map(row=>row.n)}
    } finally {db.close()}
  },{file,profile,cursor,project:dbName===projectDb,organization:dbName===organizationDb})
}

/** 独立窗口从空库核对，已完成项目的同窗问答则与进入主会话前的工作计数比较，不共享任务资格。 */
async function ledger(ui,answers,prior) {
  const {rows,counts,attempts,deltas}=await snapshot(ui,prior?.last??0)
  assert.deepEqual(counts,prior?.counts??{drafts:0,tasks:0,refs:0})
  assert.equal(attempts.n,(prior?.attempts.n??0)+answers.length)
  assert.equal(attempts.calls,(prior?.attempts.calls??0)+answers.length)
  // 不能只检查总数。每个回合都须恰好领取一次，状态及正文须同实窗对应。
  assert.deepEqual(rows,answers.map(({question,text,state='completed'})=>({calls:1,state,engine:'Codex',question,text,title:'主会话'})))
  assert.equal(deltas.length,answers.length)
  return deltas
}

/** 核实 Mira 主栏、组织图标轨与紧凑输入区。新版画布会隐藏横向滚动条，仍须检查真实内容宽度。 */
async function layout(page) {
  const main=page.locator('main.chat')
  assert.ok(await main.isVisible())
  assert.equal(await main.locator('.top h2').innerText(),'主会话')
  assert.equal(await main.locator('.top .tag').innerText(),'个人空间')
  // 项目筛选可能隐藏侧栏的主会话，组织入口改查始终可见的导轨与标题，不清空筛选。
  const org=await page.evaluate(()=>typeof window.organization==='function')
  const rail=page.locator('.frame > .iconRail')
  assert.equal(await rail.isVisible(),org)
  if(org)assert.ok(await button(rail,'快捷进入对话').isVisible())
  else assert.ok(await button(page.locator('nav.side'),'主会话').isVisible())
  // 防止只检查整页宽度而漏掉被栏内裁切的正文、资料和确认区。
  assert.ok(await page.evaluate(()=>[...document.querySelectorAll(
    '.frame,.chat,.top,.feed,.review,.questionBody p,.bottom,.compose,.codexVerification,.history article'
  )].every(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth+1)))
}

/** 在同一份尚未提交的核对内切换主题，核实当前表单及浏览器配色，结束时恢复原模式。 */
async function themePreview(ui,review,item,width) {
  const {page}=ui
  const toggle=button(page,'切换浅色或深色主题')
  const initial=await page.locator('html').getAttribute('data-theme')
  assert.ok(['light','dark'].includes(initial))
  const other=initial==='light'?'dark':'light'
  // 主题切换只更新呈现，绝不能重新生成核对、自动确认或改变正文。
  for(const mode of [other,initial]) {
    await toggle.click()
    await page.waitForFunction(mode=>document.documentElement.dataset.theme===mode&&
      getComputedStyle(document.documentElement).colorScheme===mode,mode)
    const name=mode==='light'?'浅色水晶':'深色冷灰'
    // 新导轨将按钮缩为两字。沿用原证据文件名，但必须核对实际模式、对应按钮和仍可用的核对表单。
    assert.equal(await toggle.innerText(),mode==='light'?'浅色':'深色')
    assert.equal(await review.locator('.questionBody p').textContent(),item.question)
    assert.ok(await button(review,'确认发送').isEnabled())
    await layout(page)
    if(mode===other)await recorder(page,width,ui.shots,item.name).shot(name)
  }
}

/** 同一份核对在三栏和抽屉中必须指向同一收件方、权限与资料，且不可因切换宽度触发发送。 */
async function checkPreview(ui,review,item,width) {
  const {page}=ui
  await resize(ui,width)
  await layout(page)
  const labels=['个人空间 · 资料 Bot · Codex','未发送',recipient,'客户端 0.180.0','仅限虚构问题和虚构资料',
    '原生只读','不含历史消息和记忆','禁止写入和执行命令','未验证系统级目录与网络隔离',
    `问题 ${item.question.length} 字 · 资料 ${item.excerpt.length} 字`]
  // 用户核对的是输入原文及资料位置，不能只验按钮或只比对字数。
  const summary=await review.innerText()
  for(const label of labels) assert.ok(summary.includes(label))
  assert.equal(await ui.draft.inputValue(),item.question)
  assert.equal(await review.locator('.questionBody p').textContent(),item.question)
  assert.deepEqual(await review.locator('.reviewBox .pair .flex').allInnerTexts(),item.locations.map(loc=>source+' · '+loc))
  // 要求四项均按名称通过，避免重复检查掩盖缺项。
  assert.deepEqual(await review.locator(':scope > .pair b').allInnerTexts(),['身份与目标','资料范围','记忆隔离','问答权限'])
  assert.deepEqual(await review.locator(':scope > .pair .mute').allInnerTexts(),Array(4).fill('当前配置已核实'))
  const right=page.locator('aside.right'),drawer=page.getByRole('dialog',{name:'对话详情'})
  const narrow=width===1024
  // 窄屏需要主动打开详情，确认不是将原右栏压出视口。
  assert.equal(await right.isVisible(),!narrow)
  if(narrow) await button(page,'切换详情').click()
  const cards=(narrow?drawer:right).locator('.detailCard')
  assert.deepEqual(await cards.locator('h3').allInnerTexts(),['接收方','引用资料','执行引擎'])
  const [target,selection,engine]=await cards.allInnerTexts()
  for(const label of ['资料 Bot','本题只读问答','跨会话记忆关闭'])assert.ok(target.includes(label))
  // 详情分卡显示引用和本题目标。单独核对，不能让主栏已有的文字掩盖右栏失效。
  assert.ok(selection.includes(item.excerpt?location:'尚未选择资料'))
  if(item.excerpt)assert.ok(selection.includes(source))
  assert.ok(engine.includes(recipient)&&engine.includes('本机已选第三方 Codex')&&!engine.includes('未检测到'))
  if(narrow) await button(drawer,'关闭详情').click()
  // 先验证能滚动到确认按钮再截图。实际点击每题只执行一次。
  await button(review,'确认发送').click({trial:true})
  await recorder(page,width,ui.shots,item.name).shot('核对')
  if(item.name==='选区')await themePreview(ui,review,item,width)
}

/** 用本轮随机代号、计算结果和对应资料验证回答。返回首次所见原文，供回查时逐字比较。 */
async function answer(page,item,index) {
  const article=page.locator('.history article').nth(index)
  await article.locator('.pill').filter({hasText:/^(已完成|失败|待核实|已停止)$/}).waitFor({timeout:105000})
  assert.equal(await article.locator('.pill').innerText(),'已完成')
  // 同一张消息卡分别核实发言者和接收引擎，避免拿到其他 Bot 的回报。
  assert.equal(await article.locator('.userRow .msgAuthor').innerText(),'你')
  assert.equal(await article.locator('.userRow .user').textContent(),item.question)
  assert.equal(await article.locator('.agentMeta b').innerText(),'资料 Bot')
  assert.equal(await article.locator('.agentMeta .small').innerText(),'Codex')
  // 来源由应用反查编号，不能用正文提到文件名替代真正的出处按钮。
  const text=await article.locator('.msg').textContent()
  assert.ok(text.includes(item.code))
  if (item.name==='长答') assert.ok([...text].length>=250&&text.includes('星图'))
  else assert.ok(new RegExp('(?:^|[^0-9])'+item.result+'(?:[^0-9]|$)').test(text.replaceAll(item.code,'')))
  for(const marker of item.excluded) assert.ok(!text.includes(marker))
  assert.deepEqual(await article.locator('.citation').allInnerTexts(),item.locations.map(loc=>source+' · '+loc))
  assert.equal(await article.locator('.citations .citation').count(),item.locations.length)
  // 新版用户和 Bot 的消息统一左对齐，头像列与两条正文起点不能错位或被侧栏挤出。
  assert.ok(await article.evaluate(el=>{
    const at=selector=>el.querySelector(selector).getBoundingClientRect()
    return Math.abs(at('.user').left-at('.msg').left)<=1&&Math.abs(at('.userBadge').left-at('.agent .avatar').left)<=1
  }))
  // 完成检查后显式保留原状态，避免整窗重开时将前两题的已完成回执与空字段相比较。
  return {question:item.question,text,state:'completed'}
}

/** 从原回答回查同一份新建原件，位置正确而内容变化也必须拒绝。 */
async function checkSource(article,item) {
  await article.locator('.citation').click()
  const modal=article.page().getByRole('dialog',{name:'历史出处'})
  assert.equal(await modal.locator('.source .msg').textContent(),item.excerpt)
  assert.ok((await modal.locator('.source .small').innerText()).includes(location))
  await button(modal,'关闭出处').click()
  await modal.waitFor({state:'hidden'})
}

/** 以 answers 回查重载后的全部回合和选段。prior 是同窗交付后个人问答前的计数，返回本批增量，不能把原项目算进问答。 */
async function restore(ui,items,answers,prior) {
  const {page}=ui
  const item=items[answers.length-1]
  await page.reload()
  await ui.draft.waitFor()
  for(const [index,original] of answers.entries()) assert.deepEqual(await answer(page,items[index],index),original)
  // 同窗重载不会重发。批次的实际转发计数由宿主独立提供。
  assert.equal(await page.locator('.history article').count(),answers.length)
  assert.equal(await ui.draft.inputValue(),'')
  // 同窗完成项目后，个人资料和原任务分开核实。其他卡片的标签不代表仍有选中的问答资料。
  assert.equal(await page.locator(prior?'.compose .chip':'.chip').count(),0)
  for(const width of widths) {
    await resize(ui,width)
    await layout(page)
    await recorder(page,width,ui.shots,item.name).shot('重载')
  }
  // 历史出处仍由原选框选择首次新建的文件，段落位置相同而内容不同也不能通过。
  await checkSource(page.locator('.history article').first(),items[0])
  assert.equal(await ui.count(),answers.length)
  return ledger(ui,answers,prior)
}

/** 先在缺证状态验证长草稿不会被投递，再确认用户能看见费用和传输风险，整批只点一次验证。 */
async function verify(ui,sizes=widths) {
  const {page,draft,count,shots}=ui
  await draft.waitFor()
  await page.locator('.top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  const sample='虚构本地排版检查\n'+'LanternFair'.repeat(90)
  const review=await prepareQuestion({...ui,question:sample})
  // 预览前没有同批资格，核对和切换三档宽度均不能消费普通问题的转发机会。
  assert.equal(await button(review,'确认发送').count(),0)
  assert.equal(await review.locator('.questionBody p').textContent(),sample)
  const panel=page.getByRole('region',{name:'第三方 Codex 验证'})
  const start=button(panel,'验证第三方 Codex')
  await start.waitFor()
  for(const width of sizes) {
    await resize(ui,width)
    assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth))
    await start.click({trial:true})
    await recorder(page,width,shots,'验证').shot('缺证')
  }
  // 缺证预览中直接验证，原快照必须撤下且保稿。验证只允许四道独立虚构题，不授权提交当前问题。
  assert.equal(await draft.inputValue(),sample)
  for(const text of ['4 道虚构题','可能计费','不自动续期','HTTP 明文','仅限虚构问题和虚构资料'])
    assert.ok((await panel.innerText()).includes(text))
  assert.equal(await count(),0)
  await start.click()
  await review.waitFor({state:'detached'})
  assert.equal(await draft.inputValue(),sample)
  // 验证失败时直接中止本批。窗口重载、输入和核对都不得代为重试。
  const verified=panel.getByText('第三方 Codex 已验证',{exact:true})
  await verified.or(panel.getByText(/验证不可用/)).waitFor({timeout:420000})
  assert.ok(await verified.isVisible())
  assert.equal(await draft.inputValue(),sample)
  assert.equal(await count(),0)
}

/** 只在本题仍显示“回答中”且已有正文时点击一次。抢先到达的终态或无正文超时均原样报告。 */
async function observeStop(article) {
  const terminal=article.locator('.pill').filter({hasText:/^(已完成|失败|待核实|已停止)$/})
  const first=article.locator('.msg').filter({hasText:/\S/})
  let prefix='',clicked=false,timedOut=false
  try {
    await first.or(terminal).first().waitFor({timeout:115000})
    // 在同一次读取内检查状态和正文，防止先见“回答中”、后读到完整终态就误报已观察在途片段。
    prefix=await article.evaluate(el=>el.querySelector('.pill')?.textContent==='回答中'?
      el.querySelector('.msg')?.textContent??'':'')
    if(prefix) {
      try {
        await button(article,'停止跟踪').click({timeout:1500})
        clicked=true
      } catch(error) {
        // 点击前回合可能已经结束。只观察最终实际状态，不重新点击或另发一题。
        if(error.name!=='TimeoutError')throw error
      }
      await terminal.waitFor({timeout:110000})
    }
  } catch(error) {
    if(error.name!=='TimeoutError')throw error
    timedOut=true
  }
  // 额外片段可能在按钮点击与停止落库之间到达，后续快照必须保留屏幕上看到的整个前缀。
  const {state,text}=await article.evaluate(el=>({state:el.querySelector('.pill').textContent,
    text:el.querySelector('.msg')?.textContent??''}))
  assert.ok(text.startsWith(prefix))
  return {state,text,clicked,timedOut,firstChars:[...prefix].length,retainedChars:[...text].length}
}

const states={'待核实':'unknown','已完成':'completed','失败':'failed','已停止':'stopped','回答中':'running'}

/** 每批组合一篇虚构灯会短文。开放式创作可能在首个可显示正文之前就结束，改用等长抄录减少额外推理。 */
function copyQuestion() {
  const code='F'+randomBytes(6).toString('hex').toUpperCase()
  const places=['云港','水晶桥','纸鸢台','月影楼','苔花渡','芦笛湾','星砂岛','青枫阶','浮光谷','玉露亭','烟雨巷','金叶塔']
  const lights=['白兔','小鹿','红鱼','蜜蜂','黄鹂','松鼠','灰鹅','黑猫','蝴蝶','白鹤','海马','雨燕']
  // 只从这组现场虚构的词语构造随机顺序，编号和全部句子都是当前题正文，不接触文件、剪贴板或历史记录。
  const story=places.map((place,i)=>{
    const [light]=lights.splice(randomInt(lights.length),1)
    return `第${i+1}站是${place}，一盏${light}灯照亮了芦苇编成的小船，船上装着${randomInt(10,99)}枚会唱歌的星星。 `
  }).join('')
  return `请逐字抄写下面的虚构灯会短文，保留编号与数字，不用解释，不引用资料。\n${code}。 ${story.trim()}`
}

/** 第三题只给一次独立决定，不沿用资料或前两题答案。保留首次观察用于重开后逐字核对。 */
async function stopQuestion(ui,run) {
  const {page}=ui
  const question=copyQuestion()
  const review=await prepareQuestion({...ui,question})
  await checkPreview(ui,review,{name:'停止',question,locations:[],excerpt:''},1280)
  assert.equal(await ui.count(),2)
  // 受理前历史记录撤下，受理后只认新出现的第三条，不能对已完成回合或未确认草稿操作。
  run.stage='停止观察'
  await button(review,'确认发送').click()
  const article=page.locator('.history article').nth(2)
  await article.locator('.user').waitFor()
  assert.equal(await article.locator('.user').textContent(),question)
  const {text,...result}=await observeStop(article)
  assert.equal(await ui.draft.inputValue(),'')
  assert.ok(Object.hasOwn(states,result.state))
  // 只有看到的正文进入当前暂存记录。未结束超时时先正常关闭，读库留到重开后，避免影响在途写入。
  run.answers.push({question,text,state:states[result.state]})
  if(result.state==='待核实') {
    // 终态和全窗提示分次刷新，等到发送已暂停再留证，避免误把上一帧“正在回答”记为最终状态。
    await page.getByText(/本次对话有待核实的回答/).waitFor()
    assert.equal(await button(page,'验证第三方 Codex').count(),0)
    assert.equal(await article.getByRole('button').count(),0)
  }
  if(result.state!=='回答中')run.deltas=await ledger(ui,run.answers)
  await recorder(page,1280,ui.shots,'停止').shot('观察')
  return result
}

/** 核对完成后只点击一次。先检查对应问题已受理并撤下原稿，再等待实际答复，超时不重试。 */
async function confirmQuestion(ui,review,item,index,run) {
  const {page,draft}=ui
  run.stage=item.name+'受理'
  await button(review,'确认发送').click()
  await page.getByText('已受理，请在对话记录中查看结果',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),'')
  // 同窗可能已有历史，最后一项必须显示本轮问题，不能误读先前已完成的答复。
  run.stage=item.name+'答复'
  await page.locator('.history article').nth(index).locator('.user').filter({hasText:item.question}).waitFor()
  return answer(page,item,index)
}

/** 在已附接的双仓试验包中核实隔离目录、库和个人入口，避免把项目窗口的草稿或授权交给个人问答。 */
async function openPersonal(ui) {
  const {app,page,root,profile,dbName,width}=ui
  assert.ok(dbName===projectDb&&widths.includes(width)&&profile===join(root,'profile'))
  // 打包程序不能位于用户数据目录。按本轮已验证的应用对象识别，其他窗口仍要求开发夹具路径。
  const folder=verifiedFolder(app,root)
  for(const dir of [root,profile,folder])assert.ok(lstatSync(dir).isDirectory()&&!relative(dir,realpathSync.native(dir)))
  // 先验明同一个新包及其独立配置，再读取库的身份与计数。不会打开默认工作空间或读取旧回答。
  assert.ok(await app.evaluate(({app},{profile,folder})=>app.getPath('userData')===profile&&
    app.getPath('sessionData')===profile&&app.getAppPath()===folder,{profile,folder}))
  assert.ok(await page.evaluate(()=>[window.reviewDelivery,window.organization,window.bandi.codex].every(fn=>typeof fn==='function')))
  ui.dbId=identity(profile,dbName)
  const prior=await snapshot(ui)
  // 使用不受项目列表筛选影响的快捷导轨。遇到非空输入或已选资料即止，不清理或替换之前的内容。
  await button(page,'快捷进入对话').click()
  await page.locator('main.chat .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await ui.draft.waitFor()
  assert.equal(await ui.draft.inputValue(),'')
  assert.equal(await page.locator('.compose .chip').count(),0)
  return prior
}

/** 仅为本次选区和出处临时替换系统选框，成功或失败均恢复宿主原有的取消行为，保存选框不动。 */
async function personalReceipt(ui,run,item) {
  const {app,page,width}=ui
  const restore=await app.evaluateHandle(({dialog})=>{
    const original=dialog.showOpenDialog
    // 安装包在主程序启动前就锁定虚构资料选框，始终保持原锁，仅恢复开发环境中的替身。
    const locked=Object.getOwnPropertyDescriptor(dialog,'showOpenDialog')?.writable===false
    return ()=>{if(!locked)dialog.showOpenDialog=original}
  })
  try {
    const review=await prepareQuestion({...ui,...item})
    await checkPreview(ui,review,item,width)
    assert.equal(await ui.count(),0)
    const saved=await confirmQuestion(ui,review,item,-1,run)
    // 只回查新答复的引用，不触碰项目其他原件。保留答复截图，后续由调用者继续使用同一窗口。
    run.stage='选区出处'
    const article=page.locator('.history article').last()
    await checkSource(article,item)
    assert.equal(await page.locator('.compose .chip').count(),0)
    // 项目卡可能占据历史区上方，截图前定位本次回答本身。
    await layout(page)
    await article.locator('.msg').scrollIntoViewIfNeeded()
    // 状态栏独立回查，截图时应已离开在途提示。若本批刚好过期，允许停在用户主动验证入口。
    await page.getByText('第三方 Codex 已验证',{exact:true}).or(button(page,'验证第三方 Codex')).waitFor()
    await recorder(page,width,ui.shots,item.name).shot('完成')
    return saved
  } finally {
    try {await restore.evaluate(reset=>reset())} finally {await restore.dispose()}
  }
}

/** 同库主动验证四题，再发一题虚构选区。count 只计普通问答，reload 供实装重读，返回同窗计数与增量。 */
export async function checkPersonalQuestion({app,page,root,profile,count,width=1280,dbName=projectDb,reload=false}) {
  const run={stage:'同窗隔离核对'}
  let monitor
  try {
    monitor=watchMainWindow({app,page})
    const draft=page.getByRole('textbox',{name:'草稿',exact:true})
    const shots=join(root,'shots-personal'),sample=join(root,'personal-question')
    const ui={app,page,root,profile,width,dbName,draft,shots}
    const prior=await openPersonal(ui)
    // 只允许在本批新建目录留证。计量与任务都看前后差值，不假设项目或先前的普通问答次数为零。
    mkdirSync(shots)
    mkdirSync(sample)
    const base=await count()
    assert.ok(Number.isSafeInteger(base)&&base>=0)
    // 用户确认前普通题计量须保持原值，单看累计数无法区分之前的调用。
    ui.count=async()=>await count()-base
    run.stage='同窗准入'
    await verify(ui,[width])
    // 选区内容在主动验证结束后才生成，四题证据不得等同于用户本人确认这份资料。
    run.stage='选区核对'
    const [item]=questions(sample)
    const saved=await personalReceipt(ui,run,item)
    // 本地回执与宿主计量分别核实，不能只看到完成提示就通过。
    run.stage='同库回执'
    const deltas=await ledger(ui,[saved],prior)
    assert.equal(await ui.count(),1)
    // 仅实装同窗补查重载、三档和原件。前后账本须相同，不换程序、不再点验证或发送。
    if(reload){
      run.stage='同窗答复重载'
      assert.deepEqual(await restore(ui,[item],[saved],prior),deltas)
    }
    return {width,extraWindows:monitor.check(),attempts:1,calls:1,deltas,unverifiedDraftKept:true,
      sourceChecked:true,cleared:true,matches:true,tasksUnchanged:true,reloads:Number(reload)}
  } catch(error) {
    throw Error('实窗未通过（'+run.stage+'）',{cause:error})
  } finally {monitor?.end()}
}

/** 在 ui（本次工作台窗口对象）内分别给两个虚构项目分工，返回 Promise<object>，包含问答前的库计数。只核对队列，不触发调度。 */
async function prepareOrganization(ui) {
  const {page}=ui
  assert.ok(await page.evaluate(()=>window.queueTrial===true&&typeof window.organization==='function'&&
    typeof window.bandi.codex==='function'&&!window.bandi.projectRun&&!window.actionApproval&&!window.reviewDelivery))
  const {seedQueue}=await import('./queue-setup.mjs')
  const tasks=await seedQueue(page,{projectsOnly:true})
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  for(const task of tasks)await panel.locator('[data-queue-task="'+task.taskId+'"]').waitFor()
  await button(panel,'关闭执行队列').click()
  const prior=await snapshot(ui)
  assert.deepEqual(prior.counts,{drafts:0,tasks:0,refs:0,assigned:2,runs:0,meters:0})
  assert.deepEqual(prior.attempts,{n:0,calls:0})
  return prior
}

/** 在 ui（窗口对象）内逐题确认并重载，将结果写入 run（本次验收状态对象），返回 Promise<void>。 */
async function exercise(ui,run) {
  if(ui.dbName===organizationDb){
    run.stage='同窗分工'
    run.prior=await prepareOrganization(ui)
  }
  run.stage='准入'
  await verify(ui)
  const {app,page,count}=ui
  const items=questions(ui.root,run.long)
  for(const [index,item] of items.entries()) {
    run.stage=item.name+'核对'
    const review=await prepareQuestion({app,page,...item})
    for(const width of widths)await checkPreview(ui,review,item,width)
    assert.equal(await count(),index)
    run.answers.push(await confirmQuestion(ui,review,item,index,run))
    run.stage=item.name+'重载'
    run.deltas=await restore(ui,items,run.answers,run.prior)
  }
  if(run.stop) {
    run.stage='停止核对'
    run.observed=await stopQuestion(ui,run)
  }
}

/** 同库正常重开后只看历史，不点验证或发送。即使没有第三题的计量回执，也必须保持三次唯一领取。 */
async function reopen(ui,run) {
  const {page}=ui
  run.stage='重开核对'
  const articles=page.locator('.history article')
  await articles.nth(2).waitFor()
  assert.equal(await articles.count(),3)
  // 旧服务的验证资格不能复原。两份定稿及第三份保留片段必须各归原题，不能只比较总字数。
  if (run.observed.state==='待核实') {
    await page.getByText(/本次对话有待核实的回答/).waitFor()
    assert.equal(await button(page,'验证第三方 Codex').count(),0)
  } else await button(page,'验证第三方 Codex').waitFor()
  for(const [i,record] of run.answers.entries()) {
    const article=articles.nth(i)
    const status=await article.locator('.pill').innerText()
    const text=await article.evaluate(el=>el.querySelector('.msg')?.textContent??'')
    assert.equal(await article.locator('.user').textContent(),record.question)
    // 若观察已超时，退出时仍可能收到最后的新增量。只要求原前缀不丢失，不能将该次检查算作停止成功。
    if(record.state==='running') {
      assert.ok(run.observed.timedOut&&text.startsWith(record.text)&&status!=='回答中')
      Object.assign(record,{text,state:states[status]})
    }
    assert.equal(text,record.text)
    assert.equal(states[status],record.state)
    if(status==='待核实')assert.equal(await article.getByRole('button').count(),0)
  }
  // 三个宽度下再次检查同窗布局，确认未因自动启动、附加资料或恢复动作创建新尝试。
  for(const width of widths) {
    await resize(ui,width)
    // 长问题可能将正文挤到状态行下方。只滚动到状态行时窄屏截图会缺片段，改以实际保留的正文为准。
    const last=articles.nth(2)
    await last.locator(run.answers[2].text?'.msg':'.pill').scrollIntoViewIfNeeded()
    await recorder(page,width,ui.shots,'停止').shot('重开')
  }
  const deltas=await ledger(ui,run.answers)
  assert.deepEqual(deltas.slice(0,run.deltas.length),run.deltas)
  run.deltas=deltas
  assert.equal(await ui.count(),run.meters)
}

/** 只以本轮应用和隔离资料库启动。正常退出后才允许再开，任何阶段失败均不补发。 */
async function withWindow(run,work) {
  const {folder,profile,root,env}=run
  if(run.dbId)assert.deepEqual(identity(profile,run.dbName),run.dbId)
  const app=await _electron.launch({executablePath:electron,args:['--user-data-dir='+profile,folder],cwd:root,env})
  const child=app.process(),errors=[]
  let monitor
  try {
    assert.ok(await app.evaluate(({app,dialog},profile)=>{
      dialog.showMessageBoxSync=(_owner,options)=>Number(options.title==='关闭工作空间')
      return app.getPath('userData')===profile&&app.getPath('sessionData')===profile
    },profile))
    // 单窗检查记录中途新窗事件，避免只核对结束时的数量。
    const page=await app.firstWindow()
    page.setDefaultTimeout(10000)
    page.on('pageerror',error=>errors.push(error.name))
    monitor=watchMainWindow({app,page})
    const draft=page.getByRole('textbox',{name:'草稿'})
    await draft.waitFor()
    // 启动成功后立即固定数据库身份，禁止以同名新文件补做重开测试。
    run.dbId??=identity(profile,run.dbName)
    await work({...run,app,page,draft},run)
    assert.deepEqual(errors,[])
    monitor.check()
  } finally {
    monitor?.end()
    await app.close()
  }
  run.stage='退出核对'
  confirmTrialExit(child)
}

/** folder、root、profile（string）为程序包、隔离根和库目录，env（对象）为启动环境，count（函数）读取问答次数。
 * workbench（boolean）核对组织分工，stop、long（boolean）仅供独立问答。返回 Promise<object>，只含脱敏实测结果。
 */
export async function checkLiveWindow({folder,root,profile,env,count,stop=false,long=false,workbench=false}) {
  const shots=join(root,stop?'shots-stop':'shots')
  const run={folder,root,profile,env,count,stop,long,shots,answers:[],stage:'隔离目录'}
  try {
    if(workbench){
      assert.ok(process.platform==='darwin'&&!stop&&!long)
      run.dbName=organizationDb
    }
    assert.ok(profile===join(root,'profile')&&folder===join(root,'app')&&readdirSync(profile).length===0)
    for(const dir of [root,profile,folder])assert.ok(lstatSync(dir).isDirectory()&&!relative(dir,realpathSync.native(dir)))
    mkdirSync(shots)
    run.stage='启动'
    await withWindow(run,exercise)
    if(stop) {
      // 第三题可能在计量到达前失联，计量数独立于库内领取数。重开不得多出新的计量。
      run.stage='重开'
      run.meters=await count()
      assert.ok([2,3].includes(run.meters))
      await withWindow(run,reopen)
    }
    const result={widths,extraWindows:0,calls:run.answers.length,attempts:run.answers.length,deltas:run.deltas,
      unverifiedDraftKept:true,drafts:0,tasks:0,reloads:long?3:2,sourceChecked:true,cleared:true,matches:true}
    if(workbench){
      const {assigned,meters}=run.prior.counts
      Object.assign(result,{assigned,queueCalls:meters,tasksUnchanged:true})
    }
    if(stop) {
      // 终态先到、超时、只见空白或未点击均不能据此认定停止有效，更不推断中转已停止。
      const {state,clicked,firstChars,timedOut}=run.observed
      const passed=clicked&&firstChars>0&&state==='待核实'&&!timedOut&&run.deltas[2]>0
      result.stop={...run.observed,passed,reopened:true,meters:run.meters}
    }
    return result
  } catch {
    throw Error('实窗未通过（'+run.stage+'）')
  }
}

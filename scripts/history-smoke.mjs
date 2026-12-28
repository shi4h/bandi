import {build} from 'esbuild'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import electron from 'electron'
import {_electron} from 'playwright'
import {samples} from './samples.mjs'

const cases=[
  {chat:'主会话',question:'【模拟】周一计划哪天上线？',text:'计划 6 月 18 日上线，周三再核对准备情况。',
    state:'已完成',source:'周一例会.md',location:'第 3 段'},
  {chat:'主会话',question:'【模拟】周三提出什么建议？',text:'建议改到 6 月 20 日，',
    state:'失败',reason:'【模拟】响应中断，已保留片段'},
  {chat:'主会话',question:'【模拟】最终日期有回执吗？',state:'待核实'},
  // 在另一聊天准备整页早期数据，让加载上一页只剩一条，便于检查首尾和边界。
  ...Array.from({length:20},(_,i)=>({chat:'资料 Bot',question:'【模拟】归档问题 '+(i+1)+' 号',
    text:'第 '+(i+1)+' 项已核对。',state:'已完成'})),
  {chat:'资料 Bot',question:'【模拟】独立对话里还有哪些待办？',text:'核对下一次例会时间。',state:'已完成'}
]

// 限定应用目录、工具搜索路径和虚构资料，正式服务没有测试专用写入口。
const root=mkdtempSync(join(tmpdir(),'bandi-history-'))
const env={...process.env,APPDATA:root,LOCALAPPDATA:root}
for (const key of Object.keys(env)) if (key.toLowerCase()==='path') delete env[key]
env.PATH=root
const shots=resolve('docs/evidence/p1')
const [monday]=samples(root)
mkdirSync(shots,{recursive:true})

/** 仅用 Electron 自带 Node 在临时目录中运行测试程序，不启动客户端或连接模型。 */
function local(args) {
  return execFileSync(electron,args,{encoding:'utf8',env:{...env,ELECTRON_RUN_AS_NODE:'1'}})
}

/** 先在独立空库登记模拟尝试，再由本地归并代码写入各自的回执。 */
async function seed() {
  const outfile=join(root,'fixture.cjs')
  const contents=`
    import {randomUUID} from 'node:crypto'
    import {existsSync} from 'node:fs'
    import {join} from 'node:path'
    import {Records} from './desktop/records'
    import {beginHistory,recordEvent,finishHistory} from './desktop/history'
    import {resolveSelection} from './desktop/sources'

    // 只允许在新分配的临时目录内创建资料，不打开任何既有库。
    if (existsSync(join(__dirname,'bandi-p1.sqlite'))) throw Error('测试库必须为空')
    const records=new Records(__dirname)
    const {db}=records
    const {scopeId,chats,botId,permission,skill,skillRevision}=records.locate()

    /** 使用选择器已确认的虚构文件和实际版本，以便实窗核对精确片段。 */
    function sourceOf(item) {
      if (!item.source) return []
      const path=join(__dirname,item.source)
      const [file]=records.sources.pick([path])
      return [resolveSelection({path,id:file.id,version:file.version,location:item.location})]
    }

    /** 将同一尝试和输入建立关联。calls 只模拟已发生的计数，不代表真正调用。 */
    function register(item) {
      const chatId=chats.find(c=>c.title===item.chat).chatId
      const owner={scopeId,chatId,requestId:randomUUID(),attemptId:randomUUID()}
      const input={scopeId,chatId,botId,permission,skill,skillRevision,engine:'Codex',revision:0,
        question:item.question,sources:sourceOf(item)}
      // 所有文件读取均在事务外完成，历史与尝试必须同时落库。
      db.exec('BEGIN')
      try {
        db.prepare("INSERT INTO attempts(id,scope,chat,state,calls) VALUES(?,?,?,'running',1)").run(owner.attemptId,scopeId,chatId)
        beginHistory(db,owner,input,{profileRef:'模拟配置',policyRevision:'1',clientVersion:'模拟版本',model:'模拟模型'})
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return owner
    }

    /** 以明确标注的模拟数据构造成功、部分失败、失联三种视图，禁止补造未知答复。 */
    function fixture(item) {
      const owner=register(item)
      if (item.state==='待核实') return recordEvent(records,{...owner,seq:1,kind:'unknown'})
      if (item.state==='失败') {
        recordEvent(records,{...owner,seq:1,kind:'delta',text:item.text})
        return recordEvent(records,{...owner,seq:2,kind:'finished',state:'failed',reason:item.reason})
      }
      // 成功项走原有来源映射，选择资料时只能标注对应的片段编号。
      finishHistory(records,owner,1,{...owner,output:[{type:'message',state:'completed',
        text:item.text,citations:item.source?[1]:[]}]})
    }
    try {
      for (const item of ${JSON.stringify(cases)}) fixture(item)
    } finally {db.close()}
  `
  await build({stdin:{contents,resolveDir:resolve('.'),sourcefile:'history-fixture.js'},
    bundle:true,platform:'node',target:'node24',outfile})
  local([outfile])
}

/** 只读核对每次尝试的状态与调用次数，防止相同合计数掩盖错归属或未知重发。 */
function attempts() {
  return JSON.parse(local(['-e',`
    const db=new (require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true})
    console.log(JSON.stringify(db.prepare('SELECT id,scope,chat,state,calls FROM attempts ORDER BY id').all()))
    db.close()
  `,join(root,'bandi-p1.sqlite')]))
}

/** 页面标题、问题、正文和来源必须属于同一聊天，禁止重复卡片或另一聊天的片段。 */
async function verify(page,chat) {
  await page.locator('.top').getByRole('heading',{name:chat,exact:true}).waitFor()
  const history=page.getByRole('region',{name:'对话记录'})
  const expected=cases.filter(row=>row.chat===chat)
  const articles=history.locator('article')
  if (expected.length>20) {
    // 首屏只取最近 20 条，上一页按原聊天游标拼接，避免漏项和重复。
    await articles.nth(19).waitFor()
    assert.equal(await articles.count(),20)
    assert.ok(!(await history.innerText()).includes(expected[0].question))
    await history.getByRole('button',{name:'加载更早记录'}).click()
  }
  await articles.nth(expected.length-1).waitFor()
  assert.deepEqual(await articles.locator('.user').allTextContents(),expected.map(row=>row.question))
  assert.equal(await articles.count(),expected.length)
  // 每个状态必须附着在对应问题上，不能只比较全页关键字。
  for (const row of expected) {
    const card=articles.filter({hasText:row.question})
    const content=await card.innerText()
    for (const value of [row.state,row.text,row.reason,row.source,row.location].filter(Boolean))
      assert.ok(content.includes(value),'对话卡片遗漏 '+value)
  }
  const body=await history.innerText()
  for (const row of cases.filter(item=>item.chat!==chat))
    for (const text of [row.question,row.text].filter(Boolean)) assert.ok(!body.includes(text),'不应出现其他聊天的内容')
  assert.ok(await history.evaluate(el=>el.scrollWidth<=el.clientWidth))
  return body
}

/** 只读对照所有模拟问答及其归属是否保持原样，日志不包含问题和答复正文。 */
function historyDigest() {
  return JSON.parse(local(['-e',`
    const db=new (require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true})
    const rows=db.prepare('SELECT * FROM chat_history ORDER BY cursor').all()
    const digest=require('node:crypto').createHash('sha256').update(JSON.stringify(rows)).digest('hex')
    console.log(JSON.stringify({count:rows.length,digest}))
    db.close()
  `,join(root,'bandi-p1.sqlite')]))
}

/** 限定在指定的已完成回答，避免误点失败片段或同一消息旁的其他入口。 */
function answerButton(page,name) {
  return page.getByRole('region',{name:'对话记录'}).locator('article')
    .filter({hasText:cases[0].question}).getByRole('button',{name,exact:true})
}

/** 三档宽度保留同一核对摘要，检查横向溢出并保存实窗截图。 */
async function reviewShots(app,page,modal,label) {
  const original=await modal.innerText()
  for (const width of [1440,1280,1024]) {
    await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,930),width)
    await page.waitForFunction(w=>innerWidth===w,width)
    // 切换布局不能导致核对内容丢失或弹窗被隐藏。
    assert.ok(await modal.isVisible())
    assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth))
    assert.equal(await modal.innerText(),original)
    await page.screenshot({scale:'css',path:join(shots,label+'-'+width+'.png')})
  }
}

/** 单步草案只引用选中的成功回答。修改和取消不能触发生成或改写原问答。 */
async function verifyTask(app,page) {
  await answerButton(page,'转为任务').click()
  const modal=page.getByRole('dialog',{name:'单步任务草案'})
  const button=name=>modal.getByRole('button',{name,exact:true})
  const goal='整理个人周报中的上线安排'
  const criteria='标明计划日期、例会出处和下一次核对时间。'
  // 分别清空目标、验收条件和交付人。任一必填项缺失时不能核对。
  const target=modal.getByRole('textbox',{name:'任务目标'})
  const owner=modal.getByRole('combobox',{name:'交付负责人'})
  await target.fill(goal)
  assert.ok(await button('核对草案').isDisabled())
  await modal.getByRole('textbox',{name:'验收条件'}).fill(criteria)
  await target.fill('  ')
  assert.ok(await button('核对草案').isDisabled())
  // 仅补全目标不能为无交付人的草案继续生成。
  await target.fill(goal)
  await owner.selectOption({label:'请选择'})
  assert.ok(await button('核对草案').isDisabled())
  await owner.selectOption({label:'资料 Bot'})
  await modal.getByRole('combobox',{name:'任务引擎'}).selectOption({label:'Antigravity'})
  const source=modal.getByRole('checkbox',{name:/周一例会\.md/})
  await source.check()
  await button('核对草案').click()
  // 未准入的引擎只能查看确认摘要。其他消息及失败片段不得混入当前草案。
  const submit=button('确认并生成初稿')
  await submit.waitFor()
  assert.ok(await submit.isDisabled())
  const summary=await modal.innerText()
  for (const value of [goal,criteria,'资料 Bot','Antigravity',cases[0].source,cases[0].location,cases[0].text])
    assert.ok(summary.includes(value),'草案遗漏 '+value)
  for (const value of [cases[1].text,cases[2].question,cases.at(-1).text])
    assert.ok(!summary.includes(value),'草案混入其他消息')
  await reviewShots(app,page,modal,'任务核对')
  // 普通关闭与明确取消不同。回到同一回答时恢复最近核对过的草案及版本。
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  await answerButton(page,'转为任务').click()
  await submit.waitFor()
  assert.equal(await modal.innerText(),summary)
  // 退回编辑后去除原引用，新摘要不得沿用旧确认。
  await button('修改草案').click()
  await source.uncheck()
  await button('核对草案').click()
  await submit.waitFor()
  assert.ok(await submit.isDisabled())
  assert.ok(!(await modal.innerText()).includes(cases[0].source))
  await button('取消草案').click()
  await modal.waitFor({state:'hidden'})
  assert.ok(await answerButton(page,'转为任务').isVisible())
}

const closed='【模拟】关闭前没有确认。'
const withdrawn='【模拟】这一条仅用于取消验证。'
const originalPreference='【模拟】周报写明日期。'
const preference='【模拟】周报单列待确认项，并标注负责人。'

/** 从标题入口查询本范围和本 Bot 的有效记忆，最终明确确认的版本应只出现一次。 */
async function verifyMemoryList(page,confirmed) {
  await page.getByRole('button',{name:'查看记忆'}).click()
  const modal=page.getByRole('dialog',{name:'已确认记忆'})
  await modal.waitFor()
  if (confirmed) await modal.getByText(preference,{exact:false}).waitFor()
  const text=await modal.innerText()
  // 取消和编辑前的内容都不是已确认条目，切换对话不应恢复它们。
  assert.ok(!text.includes(closed) && !text.includes(withdrawn) && !text.includes(originalPreference))
  assert.equal(text.split(preference).length-1,confirmed?1:0)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
}

/** 使用用户偏好，依次验证取消、修改、核对和独立确认。提议不随打开或关闭自动生效。 */
async function verifyProposal(app,page) {
  const modal=page.getByRole('dialog',{name:'提议记忆'})
  const button=name=>modal.getByRole('button',{name,exact:true})
  const content=modal.getByRole('textbox',{name:'记忆内容'})
  const type=modal.getByRole('combobox',{name:'记忆类型'})
  /** 每次都从同一成功消息开始，仅允许明确选择的偏好进入本轮核对。 */
  async function propose(text) {
    await answerButton(page,'提议记忆').click()
    await content.fill(text)
    await type.selectOption({label:'用户偏好'})
    await button('核对记忆').click()
    await button('确认记忆').waitFor()
    assert.ok((await modal.innerText()).includes(text))
  }
  await propose(withdrawn)
  await button('取消提议').click()
  await modal.waitFor({state:'hidden'})
  await verifyMemoryList(page,false)
  // 直接关闭已经核对的提议也不能使记忆生效。
  await propose(closed)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  await verifyMemoryList(page,false)
  // 仅确认修改后的版本，旧内容即使已经预览也不能进入记忆列表。
  await propose(originalPreference)
  await button('修改记忆').click()
  await content.fill(preference)
  await button('核对记忆').click()
  await button('确认记忆').waitFor()
  const summary=await modal.innerText()
  for (const value of [preference,'个人空间','资料 Bot','用户偏好'])
    assert.ok(summary.includes(value),'记忆提议遗漏 '+value)
  assert.ok(!summary.includes(originalPreference))
  await reviewShots(app,page,modal,'记忆核对')
  await button('确认记忆').click()
  await modal.waitFor({state:'hidden'})
  await verifyMemoryList(page,true)
}

/** 先按原始文件和原位置回查，再替换同名文件。系统选框仅替代确认返回值。 */
async function verifySource(app,page) {
  await app.evaluate(({dialog},path)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]})
  },monday)
  const button=page.locator('article button.citation')
  const modal=page.getByRole('dialog',{name:'历史出处'})
  await button.click()
  await modal.getByText(cases[0].text,{exact:false}).waitFor()
  assert.ok(!(await modal.innerText()).includes('讨论上线时间。'))
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  // 历史引用不能展示替换正文，也不能把历史快照永久视为当前文件访问许可。
  writeFileSync(monday,'同名替换后不可展示')
  await button.click()
  await modal.getByText('资料已变化，请重新选择',{exact:false}).waitFor()
  assert.ok(!(await modal.innerText()).includes('同名替换后不可展示'))
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
}

/** 在三个窗口宽度复验原聊天与独立聊天，重载后正文、状态和位置必须仍一致。 */
async function exercise(app,page) {
  const first=await verify(page,'主会话')
  for (const width of [1440,1280,1024]) {
    await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,930),width)
    await page.waitForFunction(w=>innerWidth===w,width)
    // 同一历史在响应式布局中不能丢失来源、状态或正文。
    assert.equal(await verify(page,'主会话'),first)
    await page.screenshot({scale:'css',path:join(shots,'历史-'+width+'.png')})
  }
  // 主会话存在待核实记录。仅在隔离窗口里确认重载，不影响本机其他应用。
  await app.evaluate(({dialog})=>{
    dialog.showMessageBoxSync=(_window,options)=>options.message.includes('待核实')?1:0
  })
  await page.reload()
  assert.equal(await verify(page,'主会话'),first)
  // 先检查选定问题上的派生操作，避免替换原件后失效的来源掩盖其他回归。
  // 非定稿回答无派生入口，不能从失败片段或未知结果创建草案与长期记忆。
  for (const row of [cases[1],cases[2]]) {
    const incomplete=page.locator('article').filter({hasText:row.question})
    assert.equal(await incomplete.getByRole('button').count(),0)
  }
  await verifyTask(app,page)
  await verifyProposal(app,page)
  assert.equal(await verify(page,'主会话'),first)
  await verifySource(app,page)
  // 只中断测试窗口的本地服务，恢复后仍应看到原片段和同一个待核实标识。
  await app.evaluate(({app})=>{
    const service=app.getAppMetrics().find(p=>p.name==='班底本地服务')
    if (!service) throw Error('本地服务未找到')
    process.kill(service.pid)
  })
  const reconnect=page.getByRole('button',{name:'重新连接'})
  await reconnect.waitFor()
  assert.ok(await page.locator('article button.citation').isDisabled())
  await reconnect.click()
  await reconnect.waitFor({state:'hidden'})
  assert.equal(await verify(page,'主会话'),first)
  // 切到无未决项的聊天核对独立正文，重载不能悄悄返回默认聊天。
  const switchTo=name=>page.getByRole('button',{name,exact:true}).click()
  await switchTo('资料 Bot')
  const other=await verify(page,'资料 Bot')
  // 同一范围和同一 Bot 可共用已确认偏好，但不共享历史或待确认提议。
  await verifyMemoryList(page,true)
  await page.reload()
  assert.equal(await verify(page,'资料 Bot'),other)
  await verifyMemoryList(page,true)
  // 在同一 Bot 的另一对话中先保留再撤销，本机列表应立即刷新且重开不复活。
  await page.getByRole('button',{name:'查看记忆'}).click()
  const list=page.getByRole('dialog',{name:'已确认记忆'})
  await list.getByRole('button',{name:'撤销记忆'}).click()
  await list.getByRole('button',{name:'保留'}).click()
  assert.ok((await list.innerText()).includes(preference))
  await list.getByRole('button',{name:'撤销记忆'}).click()
  await reviewShots(app,page,list,'撤销记忆')
  await list.getByRole('button',{name:'确认撤销'}).click()
  await list.getByText('暂无已确认的记忆').waitFor()
  await page.keyboard.press('Escape')
  await switchTo('主会话')
  assert.equal(await verify(page,'主会话'),first)
  await verifyMemoryList(page,false)
  await page.reload()
  assert.equal(await verify(page,'主会话'),first)
  await verifyMemoryList(page,false)
  await switchTo('资料 Bot')
  assert.equal(await verify(page,'资料 Bot'),other)
}

/** 只在本次虚构窗口清理时放行退出。核对启动目录后再替换提示，避免测试异常时替其他窗口作决定。 */
async function closeFixture(instance,profile) {
  await instance.evaluate(({app,dialog},expected)=>{
    if(app.getPath('userData')!==expected) throw Error('退出窗口归属错误')
    dialog.showMessageBoxSync=(_owner,options)=>options.title==='关闭工作空间'?1:0
  },profile)
  await instance.close()
}

await seed()
const before=attempts()
const originalHistory=historyDigest()
assert.equal(originalHistory.count,24)
assert.equal(before.length,cases.length)
assert.deepEqual(before.map(row=>row.state).sort(),[...Array(22).fill('completed'),'failed','unknown'])
assert.ok(before.every(row=>row.calls===1))
const app=await _electron.launch({executablePath:electron,args:['--user-data-dir='+root,resolve('.')],env})
try {
  assert.equal(await app.evaluate(({app})=>app.getPath('userData')),root)
  const page=await app.firstWindow()
  page.setDefaultTimeout(6000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await exercise(app,page)
  assert.deepEqual(errors,[])
} finally {
  // 历史样本含待核实回合。退出核对独立于前面的重载确认，不能放行其他原生决定。
  await closeFixture(app,root)
}
assert.deepEqual(attempts(),before)
assert.deepEqual(historyDigest(),originalHistory)
console.log('CHAT-03 三档布局、切换、分页、重载、重连及来源通过。模拟尝试和模拟调用计数均保持 24，真实请求 0。')
console.log('TASK-01 草案核对、移除来源、取消通过，MEM-01 取消、修改、确认及同 Bot 独立聊天重载、MEM-02 单条撤销通过，24 条原历史不变。')

/** 全新临时目录制造上一版 P1 文件，核对服务、窗口和退出流程均不改写它。 */
async function rejectOldVersion() {
  const dir=mkdtempSync(join(tmpdir(),'bandi-reject-'))
  const path=join(dir,'bandi-p1.sqlite')
  local(['-e',`
    const db=new (require('node:sqlite').DatabaseSync)(process.argv[1])
    db.exec("PRAGMA application_id=0x42445031; PRAGMA user_version=1; CREATE TABLE chats(body TEXT); INSERT INTO chats VALUES('模拟旧草稿')")
    db.close()
  `,path])
  const original=readFileSync(path)
  // 本窗口只接触刚产生的虚构样本，退出后再逐字节核对。
  const old=await _electron.launch({executablePath:electron,args:['--user-data-dir='+dir,resolve('.')],
    env:{...env,APPDATA:dir,LOCALAPPDATA:dir}})
  try {
    const page=await old.firstWindow()
    await page.getByText('此库版本不适用于本轮测试，未修改原库').waitFor({timeout:6000})
    assert.equal(await page.getByRole('textbox').count(),0)
    assert.equal(await page.getByRole('button',{name:'重新连接'}).count(),0)
    assert.ok(!(await page.locator('body').innerText()).includes('模拟旧草稿'))
  } finally {
    // 拒绝旧库后服务无法统计未完成工作，会再次弹出退出核对。仅放行本次虚构库，退出后仍逐字节比对。
    await closeFixture(old,dir)
  }
  assert.deepEqual(readFileSync(path),original)
  console.log('虚构旧 P1 库已拒绝打开，退出后文件逐字节一致。')
}
await rejectOldVersion()

import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {samples} from './samples.mjs'
import {prepareQuestion,withSendWindow} from './send-smoke.mjs'

// 只在本次独立窗口中使用固定虚构选区。标准输入和输出由控制程序独占，驱动本身没有外部接收地址。
const input=createInterface({input:process.stdin})[Symbol.asyncIterator]()
const pipe='bandi-'+randomBytes(16).toString('hex')
const question='【模拟】何时上线？',message='【模拟】两份日期不一致，最终日期待确认。'
const draft='【模拟】请继续核对下周的例会安排。'
const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']
const excerpts=[
  {number:1,text:'计划 6 月 18 日上线，周三再核对准备情况。'},
  {number:2,text:'建议改到 6 月 20 日，等产品负责人确认。'},
  {number:3,text:'A6  上线准备清单已完成首轮核对，最终日期待确认。'}
]
let stage='读取试验参数',calls=0

/** 为单项等待设置上限。接收方迟迟未返回时停止本次检查，不能由驱动伪造业务终态或重试。 */
async function bounded(operation,ms) {
  let timer
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('等待超时')),ms)})
  try {return await Promise.race([operation,timeout])}
  finally {clearTimeout(timer)}
}

/** 只为本次确认收取一行真实任务投影。连接、报文都禁止重用，畸形输入不能混入控制程序。 */
function bridge() {
  // 本机驱动使用 Node 20，不能依赖仅新运行时提供的 withResolvers。只保留一次性管道的完成回调。
  let resolveRequest
  const pending=new Promise(resolve=>{resolveRequest=resolve})
  let client,armed=false,invalid=false
  const server=createServer(socket=>{
    socket.on('error',()=>socket.destroy())
    if (++calls!==1||!armed) {invalid=true;socket.destroy();return}
    // 在收到整行前不解析 UTF-8，避免中文跨数据块时被截断。第二行即使迟到也使本次证据失效。
    client=socket
    let data=''
    socket.setEncoding('utf8')
    socket.on('data',chunk=>{
      data+=chunk
      if (data.length>16384 || (data.includes('\n')&&data.indexOf('\n')!==data.length-1)) {
        invalid=true
        socket.destroy()
        resolveRequest(null)
      } else if (data.endsWith('\n')) resolveRequest(data)
    })
  })
  /** 核对实际任务只带入目标、条件、原回答和编号选区。所有标识、路径或额外上下文均拒绝转交。 */
  async function receive({goal,criteria}) {
    stage='核对任务投影'
    const request=JSON.parse(await bounded(pending,15000))
    assert.ok(!invalid&&client&&!client.destroyed)
    assert.deepEqual(request,{goal,criteria,message,excerpts})
    // 唯一允许输出正文的业务通道。异常仅上报固定阶段，控制程序回执不能夹带其他字段。
    stage='等待模型回执'
    process.stdout.write(JSON.stringify({request})+'\n')
    const answer=JSON.parse((await bounded(input.next(),150000)).value)
    const {state,result}=answer
    if (state==='submitted') {
      assert.ok(typeof result==='string'&&result.trim())
      assert.deepEqual(answer,{state,result})
    } else {
      // 失败与未知必须原样保留，禁止根据预设模式补入候选正文。
      assert.ok(state==='failed'||state==='unknown'||state==='not_started')
      assert.deepEqual(answer,{state})
    }
    assert.ok(!invalid&&!client.destroyed)
    client.end(JSON.stringify(answer)+'\n')
    return answer
  }
  return {server,receive,
    /** 双击前才允许服务进入，禁止把试验初始化时的请求算作用户授权。 */
    arm(){assert.equal(calls,0);armed=true},
    /** 服务退出后才断言次数，覆盖重载和关闭时的迟到请求。 */
    verify(){assert.ok(!invalid&&calls===1)},
    /** 异常退出也收回本地通道，避免遗留等待中的连接。 */
    close(){client?.destroy();server.close()}}
}

/** 对照服务在三个不同入口留下的单字节标记。只查本轮临时目录，不以最终任务数替代调用次数。 */
function observations({root}) {
  const count=name=>{
    const file=join(root,'app','trial-'+name)
    if (!existsSync(file)) return 0
    assert.equal(realpathSync(file),join(realpathSync(root),'app','trial-'+name))
    // 不允许链接到其他样本的计数文件，且每次进入必须恰好追加一个 1。
    const info=lstatSync(file)
    assert.ok(info.isFile()&&info.nlink===1)
    const marks=readFileSync(file,'utf8')
    assert.match(marks,/^1+$/)
    return marks.length
  }
  return {confirmations:count('confirms'),entries:count('calls'),dropped:count('dropped')}
}

/** 限定本次窗口临时库，只读核对任务身份、回执和来源。正文及原始标识均不进入最终证据。 */
async function snapshot({app,profile,root},answer,expectedDraft='') {
  assert.ok(dirname(root)===tmpdir()&&/^bandi-send-\w{6}$/.test(basename(root)))
  assert.equal(profile,join(root,'profile'))
  const file=join(profile,'bandi-p1.sqlite')
  assert.equal(realpathSync(file),join(realpathSync(tmpdir()),basename(root),'profile','bandi-p1.sqlite'))
  // 主进程再次核对窗口归属。使用独立只读连接，不能由测试补写期待的回执或首版。
  const saved=await app.evaluate(({app},{profile,file,expectedDraft,result})=>{
    const info=process.getBuiltinModule('node:fs').lstatSync(file)
    if (app.getPath('userData')!==profile||!info.isFile()||info.nlink!==1) throw Error('窗口归属异常')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try {
      // 另查整表计数，避免连接过滤掉意外新增的第二份任务或尝试。
      const tables=['attempts','local_tasks','task_receipts','task_steps','task_runs','documents','document_sources']
      const counts=tables.map(table=>db.prepare('SELECT count(*) n FROM '+table).get().n)
      const row=db.prepare([
        'SELECT t.id,r.requestId,p.sources,u.id run,u.state,u.sessionId,u.turnId,d.deliveryId,d.version,d.digest,h.attemptId',
        'FROM local_tasks t JOIN task_receipts r ON r.task=t.id JOIN task_plans p ON p.task=t.id',
        'JOIN task_steps s ON s.plan=p.id JOIN task_queue q ON q.step=s.id JOIN task_runs u ON u.queue=q.id',
        // 原答复只允许触发一次任务，且任务必须使用独立会话和回合。失败没有候选结果或文档。
        'JOIN chat_history h ON h.attemptId=t.sourceAttempt AND h.chat=t.chat AND h.scope=t.scope',
        'JOIN attempts a ON a.id=h.attemptId JOIN chats c ON c.id=t.chat AND c.scope=t.scope',
        'LEFT JOIN documents d ON d.taskId=t.id AND d.attemptId=u.id',
        "WHERE a.state='completed' AND a.calls=1 AND u.id<>h.attemptId",
        // 预留期满且明确未进入执行器时，记录未启动并释放预留。该批唯一资格不可再领取。
        "AND ((q.state=u.state AND u.state<>'not_started') OR (q.state='ready' AND u.state='not_started'))",
        'AND u.sessionId<>h.sessionId AND u.turnId<>h.turnId AND c.body=? AND u.result IS ? AND d.body IS ?'
      ].join(' ')).get(expectedDraft,result,result)
      if (!row) throw Error('任务归属或原始结果不符')
      // 每个编号均须属于这份文档同一版，且原件、名称、位置和版本与确认方案完全一致。
      const refs=db.prepare('SELECT * FROM document_sources WHERE deliveryId=? AND version=? ORDER BY number')
        .all(row.deliveryId,row.version)
      const sources=JSON.parse(row.sources)
      if (sources.length!==3||refs.some(({number,sourceId,name,sourceVersion,location},i)=>{
        const s=sources[i]
        return number!==i+1||sourceId!==s.id||name!==s.name||sourceVersion!==s.version||location!==s.location
      })) throw Error('出处与确认方案不符')
      // 仅在当前进程比较重载前后的身份，不输出摘要、正文和本机标识。
      const proof=process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(row)).digest('hex')
      return {counts,proof,state:row.state,version:row.version,positions:refs.map(ref=>ref.location)}
    } finally {db.close()}
  },{profile,file,expectedDraft,result:answer.result??null})
  // 比较实收状态而非预期场景，未知结果不能凭试验名称判为明确失败或成功。
  const submitted=answer.state==='submitted'
  assert.deepEqual(saved.counts,[1,1,1,1,1,submitted?1:0,submitted?3:0])
  assert.deepEqual(saved.positions,submitted?locations:[])
  assert.equal(saved.version,submitted?1:null)
  assert.equal(saved.state,answer.state)
  return saved
}

/** 各面板按完整按钮名操作，避免误点同页相似入口。 */
function button(panel,name) {
  return panel.getByRole('button',{name,exact:true})
}

/** 仅替代系统选择器的返回值。解析、原件版本检查和选区回查继续使用真实服务。 */
async function select(app,paths) {
  await app.evaluate(({dialog},filePaths)=>{
    dialog.showOpenDialog=async()=>({filePaths,canceled:false})
  },paths)
}

/** 仅按明确开关保存确认前和恢复后两张画面，遮蔽本机生成的任务、尝试和摘要标识。 */
async function capture({page,width,mode,capture},modal,label) {
  assert.ok(await modal.evaluate(el=>{
    const rect=el.getBoundingClientRect()
    return rect.top>=0&&rect.bottom<=innerHeight&&rect.left>=0&&rect.right<=innerWidth&&
      [el,...el.querySelectorAll('.choices')].every(item=>item.scrollWidth<=item.clientWidth+1)
  }))
  if (!capture || (capture==='expiry'&&label!=='恢复后')) return
  const folder=resolve('docs/evidence/p1-model-trial')
  mkdirSync(folder,{recursive:true})
  // 本机过期对照不能覆盖实际模型的前后画面。照片只允许独立新文件，不复用前一批证据。
  const name=(capture==='expiry'?'expiry':mode)+'-'+width+'-'+label+'.png'
  const path=join(folder,name)
  assert.ok(!existsSync(path))
  await page.screenshot({scale:'css',path,
    maskColor:'#dfe1eb',mask:[modal.locator('[title^="任务 "]')]})
}

/** 从固定的模拟答复首次打开或重开任务。检查原问答和草稿，不能通过重发得到相同外观。 */
async function openTask(page,expectedDraft='') {
  const article=page.locator('article')
  await article.locator('.pill').filter({hasText:'已完成'}).waitFor()
  assert.equal(await article.count(),1)
  assert.equal(await article.locator('.user').textContent(),question)
  assert.equal(await article.locator('.msg').textContent(),message)
  // 原问答三处来源在失联、回查和刷新后仍须保留，且失败后另写的草稿不能被恢复逻辑覆盖。
  assert.equal(await article.locator('.citation').count(),3)
  assert.equal(await page.getByRole('textbox',{name:'草稿'}).inputValue(),expectedDraft)
  await button(article,'转为任务').click()
}

/** 仅把题目目标与条件填入完整草案，核对所见接收方、模型和实际选区后才允许确认。 */
async function prepare(context,files) {
  const {app,page,width,goal,criteria,model}=context
  await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,930),width)
  await page.waitForFunction(w=>innerWidth===w,width)
  await page.getByLabel('本次引擎',{exact:true}).selectOption({label:'Codex'})
  // 模拟问答必须先结束，不能把问答引擎的身份、原问题或旧线程直接交给任务。
  const review=await prepareQuestion({app,page,question,files,locations})
  await button(review,'确认发送').click()
  await openTask(page)
  stage='核对完整草案'
  const modal=page.getByRole('dialog',{name:'单步任务草案'})
  await modal.waitFor()
  const expand=button(modal,'展开完整草案')
  if (await expand.isVisible()) await expand.click()
  await modal.getByLabel('任务目标').fill(goal)
  await modal.getByLabel('验收条件').fill(criteria)
  await button(modal,'核对草案').click()
  // 真实试验不能冒用本机模拟声明。重选前必须保持不可确认。
  const check=button(modal,'重选并核实原件'),confirm=button(modal,'确认并生成初稿')
  await check.waitFor()
  assert.ok(await confirm.isDisabled())
  const summary=await modal.getByLabel('任务摘要').innerText()
  for (const value of [goal,criteria,message,'Codex','3 处',...locations]) assert.ok(summary.includes(value))
  // 逆序重选让次序错误无法通过。最终确认时核实实际显示的试验提醒和别名。
  stage='重选原件并核实试验提示'
  await select(app,[...files].reverse())
  await check.click()
  await modal.getByText('原件已核实').waitFor()
  const offer=await modal.locator('.taskOffer').innerText()
  for (const value of ['第三方 HTTP','虚构',model,'明文传输','原生只读','本人审批']) assert.ok(offer.includes(value))
  assert.ok(!offer.includes('模拟生成不连接外部引擎'))
  assert.ok(await confirm.isEnabled())
  await check.scrollIntoViewIfNeeded()
  await capture(context,modal,'确认前')
  return confirm
}

/** 按实收回执打开相应面板。成功时同时核对展示段落和编号，未知或失败不得出现新生成入口。 */
async function status(page,{state,result}) {
  const submitted=state==='submitted'
  const modal=page.getByRole('dialog',{name:submitted?'首版文档':'任务状态'})
  const label={submitted:'文档 v1 · 待验收',failed:'执行失败',unknown:'待核实',not_started:'未启动'}[state]
  await modal.getByText(label,{exact:true}).waitFor()
  // 即使重启，试验结果也只能核对。不能改标为模拟，或借本次许可继续派发、编辑、验收。
  assert.ok((await modal.innerText()).includes('第三方 HTTP'))
  for (const name of ['确认并生成初稿','重新保存初稿','编辑文档','退回修改','验收此版本'])
    assert.equal(await button(modal,name).count(),0)
  if (submitted) {
    // 正文按段渲染引用角标，保留段内双空格。整份模型输出的逐字一致性另由只读库校验。
    const paragraphs=await modal.getByLabel('文档正文').locator('p').allTextContents()
    const lines=result.split(/\r?\n/).map(line=>line.trim().replace(/\s+(\[\d+\])$/,'$1')).filter(Boolean)
    assert.deepEqual(paragraphs,lines)
    assert.equal(await modal.locator('.docSource').count(),3)
  } else assert.equal(await page.getByRole('dialog',{name:'首版文档'}).count(),0)
  return modal
}

/** 仅在成功后丢回执的样本中等待失联。重连前首版必须已提交，不能通过重连补做一次任务。 */
async function recover(context,answer) {
  const reconnect=button(context.page,'重新连接')
  await reconnect.waitFor({timeout:18000})
  assert.equal(observations(context).dropped,1)
  const before=await snapshot(context,answer)
  await reconnect.click()
  await reconnect.waitFor({state:'hidden'})
  await openTask(context.page)
  return before
}

/** 根据实收状态回查原任务。未提交时另写新稿再重载，提交后逐一回查原文；两种路径均禁二次派发。 */
async function reload(context,answer,files) {
  const {app,page,mode}=context
  const submitted=answer.state==='submitted',lost=mode==='lost'&&submitted
  stage=lost?'等待失联并重连':'检查任务状态'
  const original=lost?await recover(context,answer):undefined
  const modal=await status(page,answer)
  const before=await snapshot(context,answer)
  if (original) assert.deepEqual(before,original)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  if (!submitted) {
    // 明确等待新稿落盘，刷新必须来自存储，不能由页面临时状态伪装成恢复成功。
    stage='失败或未知后继续原聊天'
    await page.getByRole('textbox',{name:'草稿'}).fill(draft)
    await page.getByText('草稿已同步',{exact:true}).waitFor()
    assert.deepEqual(await snapshot(context,answer,draft),before)
  }
  stage='重载后回查'
  await page.reload()
  await openTask(page,submitted?'':draft)
  const reopened=await status(page,answer)
  if (submitted) {
    // 按原题编号逐一重新选择同一批虚构原件，确保角标实际可追溯。
    stage='回查三处原件'
    const snippet=reopened.getByLabel('原文片段')
    for (const [i,path] of files.entries()) {
      await select(app,[path])
      await button(reopened,'回查出处 '+(i+1)).click()
      await snippet.filter({hasText:excerpts[i].text}).waitFor()
      assert.equal(await snippet.textContent(),excerpts[i].text)
    }
  }
  // 证据仅含实际核对过的状态、数量和布尔结果，不带任务标识或回执正文。
  stage='核对重载后唯一性'
  assert.deepEqual(await snapshot(context,answer,submitted?'':draft),before)
  await capture(context,reopened,'恢复后')
  const observed=observations(context)
  assert.deepEqual(observed,{confirmations:1,entries:1,dropped:lost?1:0})
  const [questions,tasks,receipts,steps,attempts,documents,sources]=before.counts
  return {width:context.width,mode,calls,...observed,questions,tasks,receipts,steps,attempts,documents,sources,
    state:before.state,version:before.version,matched:submitted,reloaded:true,draftRestored:!submitted}
}

/** 用全新窗口投递一次试验。额外标识只供隔离服务核对，窗口驱动不向页面展开传入配置。 */
async function run() {
  const context=JSON.parse((await input.next()).value)
  const {mode,width,capture,goal,criteria,model}=context
  assert.ok(['normal','lost','failed'].includes(mode)&&[1440,1280,1024].includes(width))
  assert.ok((typeof capture==='boolean'||capture==='expiry')&&[goal,criteria,model].every(value=>typeof value==='string'&&value.trim()))
  // 只开 Windows 本机命名管道，不允许在其他平台退化成普通路径或网络监听。
  assert.equal(process.platform,'win32')
  const channel=bridge()
  channel.server.listen('\\\\.\\pipe\\'+pipe)
  await once(channel.server,'listening')
  try {
    stage='准备模拟问答'
    const env={BANDI_TRIAL_CASE:JSON.stringify(context),BANDI_TRIAL_PIPE:pipe}
    const config={providerPath:'scripts/task-trial-provider.ts',withTask:true,env}
    const report=await withSendWindow(config,async window=>{
      const view={...window,mode,width,capture,goal,criteria,model}
      const files=samples(window.root).slice(0,3)
      const confirm=await prepare(view,files)
      // 同一事件循环中双击，独立统计确认、执行和管道交付，不能靠两次点击间的页面刷新防重。
      assert.deepEqual(observations(view),{confirmations:0,entries:0,dropped:0})
      stage='双击任务确认'
      channel.arm()
      await confirm.evaluate(node=>{node.click();node.click()})
      const answer=await channel.receive(view)
      if (capture==='expiry') assert.equal(answer.state,'not_started')
      return reload(view,answer,files)
    })
    // 连同退出窗口时的迟到连接一起检查，第二次进入不能被关闭流程吞掉。
    channel.verify()
    return report
  } finally {channel.close()}
}

// 绝不输出断言原文、窗口堆栈、管道地址和资料内容，控制程序只收到固定阶段及脱敏计数。
try {process.stdout.write(JSON.stringify({window:await run()})+'\n')}
catch {process.stdout.write(JSON.stringify({blocked:stage,calls})+'\n')}
finally {process.stdin.destroy()}

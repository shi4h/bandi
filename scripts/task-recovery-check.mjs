import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {samples} from './samples.mjs'
import {withSendWindow} from './send-smoke.mjs'

const width=1024
const folder=resolve('docs/evidence/p1-task-recovery')
const draft='【模拟】请继续核对下周的例会安排。'

/** 只取当前独立窗口的库。对照原问答、确认、任务和执行，保留本次身份摘要供重载前后比对，不输出原始编号。 */
async function snapshot({app,root,profile,mode},expectedDraft='') {
  assert.ok(dirname(root)===tmpdir()&&/^bandi-send-\w{6}$/.test(basename(root)))
  assert.ok(profile===join(root,'profile'))
  const file=join(profile,'bandi-p1.sqlite')
  assert.ok(realpathSync(file)===join(realpathSync(tmpdir()),basename(root),'profile','bandi-p1.sqlite'))
  return app.evaluate(({app},{file,profile,mode,expectedDraft})=>{
    if (app.getPath('userData')!==profile || process.env.BANDI_TASK_RECOVERY!==mode)
      throw Error('恢复演练窗口归属异常')
    const fs=process.getBuiltinModule('node:fs'),info=fs.lstatSync(file)
    if (!info.isFile() || info.nlink!==1) throw Error('恢复演练样本库异常')
    // 只读统计，既不能向产品写入期望结果，也不能把第二条任务或尝试漏在连接查询之外。
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try {
      const tables=['attempts','local_tasks','task_receipts','task_steps','task_runs','documents','document_sources']
      const counts=tables.map(name=>db.prepare('SELECT count(*) n FROM '+name).get().n)
      // 任务须源自当前问答，使用全新的会话和回合。首版只能属于这次执行，失败时不能留下候选或文档。
      const row=db.prepare(`SELECT t.id,r.requestId,u.id run,u.state,d.digest,d.version,h.attemptId,
        c.body=? draftMatched,u.result IS NULL emptyResult,a.calls chatCalls
        FROM local_tasks t JOIN task_receipts r ON r.task=t.id JOIN task_plans p ON p.task=t.id
        JOIN task_steps s ON s.plan=p.id JOIN task_queue q ON q.step=s.id JOIN task_runs u ON u.queue=q.id
        JOIN chat_history h ON h.attemptId=t.sourceAttempt AND h.chat=t.chat AND h.scope=t.scope
        JOIN attempts a ON a.id=h.attemptId JOIN chats c ON c.id=t.chat AND c.scope=t.scope
        LEFT JOIN documents d ON d.taskId=t.id AND d.attemptId=u.id
        WHERE a.state='completed' AND q.state=u.state AND u.id<>h.attemptId
          AND u.sessionId<>h.sessionId AND u.turnId<>h.turnId`).get(expectedDraft)
      if (!row || !row.draftMatched) throw Error('原任务、独立执行或聊天草稿不符')
      // 排除仅条数相同却换了确认号、任务、执行或文档的情形。草稿正文不进入比对摘要。
      const proof=process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(row)).digest('hex')
      return {counts,proof,state:row.state,version:row.version,chatCalls:row.chatCalls,emptyResult:!!row.emptyResult}
    } finally {db.close()}
  },{file,profile,mode,expectedDraft})
}

/** 逐次读取隔离服务在接收确认、进入模拟器、丢弃回执时追加的标记。独占启动标记不能证明没有重复尝试。 */
function observations({root}) {
  const count=name=>{
    const file=join(root,'app','task-'+name)
    if (!existsSync(file)) return 0
    assert.ok(realpathSync(file)===join(realpathSync(root),'app','task-'+name))
    const marks=readFileSync(file,'utf8')
    assert.match(marks,/^1+$/)
    return marks.length
  }
  return {confirmations:count('confirms'),entries:count('calls'),dropped:count('dropped')}
}

/** 执行已经完成后丢弃响应。等待主进程自己的超时和页面重连，不杀服务或再次点击生成。 */
async function recoverReceipt(context,button) {
  const {page}=context
  const reconnect=button(page,'重新连接')
  await reconnect.waitFor({timeout:18000})
  assert.equal(observations(context).dropped,1)
  const before=await snapshot(context)
  // 收到重连提示时首版已经在库中。重新连接与原答复回查都不得补发确认。
  assert.equal(before.version,1)
  await reconnect.click()
  await reconnect.waitFor({state:'hidden'})
  await button(page,'转为任务').click()
  const modal=page.getByRole('dialog',{name:'首版文档'})
  await modal.getByText('文档 v1 · 待验收').waitFor()
  assert.deepEqual(await snapshot(context),before)
  return before
}

/** 失败保留在已派发任务中。关闭卡片后在同一主会话另写草稿，不发送第二道题。 */
async function continueChat(context) {
  const {page}=context
  const modal=page.getByRole('dialog',{name:'任务状态'})
  await modal.getByText('执行失败',{exact:true}).waitFor()
  assert.equal(await page.getByRole('dialog',{name:'首版文档'}).count(),0)
  const before=await snapshot(context)
  // 任务失败不能占用聊天草稿或迫使用户先重新派发。确实等到本地保存后再刷新。
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  await page.getByRole('textbox',{name:'草稿'}).fill(draft)
  await page.getByText('草稿已同步',{exact:true}).waitFor()
  assert.deepEqual(await snapshot(context,draft),before)
  return before
}

/** 从重载后的同一答复只读打开任务。截图遮掉服务生成的任务标识、尝试编号和摘要。 */
async function reopen(context,button) {
  const {page,mode}=context
  const failed=mode==='failed'
  await page.reload()
  await page.locator('article .pill').filter({hasText:'已完成'}).waitFor()
  assert.equal(await page.locator('article').count(),1)
  assert.equal(await page.getByRole('textbox',{name:'草稿'}).inputValue(),failed?draft:'')
  // 回查只通过原回答入口，失败时不提供重复生成或发布按钮。
  await button(page,'转为任务').click()
  const modal=page.getByRole('dialog',{name:failed?'任务状态':'首版文档'})
  await modal.getByText(failed?'执行失败':'文档 v1 · 待验收',{exact:true}).waitFor()
  for (const name of ['确认并生成初稿','重新保存初稿']) assert.equal(await button(modal,name).count(),0)
  // 不截取文件选择器、本机目录或回执标识，保留原问答、状态和草稿供人工查看。
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  const name=failed?'失败后继续原聊天':context.loopback?'客户端环回后查回首版':'确认回执丢失后查回首版'
  await page.screenshot({path:join(folder,name+'.png'),scale:'css',maskColor:'#dfe1eb',mask:[modal.locator('[title^="任务 "]')]})
  return snapshot(context,failed?draft:'')
}

/** 每组从空目录全流程走到双击确认，对比真实数据库状态、独立服务调用次数和重载结果。 */
async function exercise(context,{button,ready}) {
  const {app,page,root,mode}=context
  await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,930),width)
  await page.waitForFunction(w=>innerWidth===w,width)
  const {confirm}=await ready(context,samples(root).slice(0,3))
  // 同一事件循环内点击两次，不能依赖第二次点击前界面已经渲染为禁用。
  assert.deepEqual(observations(context),{confirmations:0,entries:0,dropped:0})
  await confirm.evaluate(node=>{node.click();node.click()})
  const failed=mode==='failed'
  const before=failed?await continueChat(context):await recoverReceipt(context,button)
  const after=await reopen(context,button)
  // 全库核对一次问答、一任务、一回执、一步、一次尝试。仅完成样本保留一份文档和三处出处。
  assert.deepEqual(after,before)
  assert.deepEqual(after.counts,[1,1,1,1,1,failed?0:1,failed?0:3])
  assert.equal(after.state,failed?'failed':'submitted')
  assert.equal(after.emptyResult,failed)
  assert.equal(after.chatCalls,1)
  // 实际进入次数与库内计数相互独立。不能从任务数推测模拟器或确认入口的调用次数。
  const observed=observations(context)
  assert.deepEqual(observed,{confirmations:1,entries:1,dropped:failed?0:1})
  const [questions,tasks,receipts,steps,attempts,documents,sources]=after.counts
  return {width,mode,...observed,questions,tasks,receipts,steps,attempts,documents,sources,state:after.state,
    reloaded:true,draftRestored:failed}
}

/** 默认模拟两类故障。env 来自固定程序摘要核验，显式指定时只单独检查真实客户端环回后的确认丢失。 */
export async function checkTaskRecovery(tools,env) {
  mkdirSync(folder,{recursive:true})
  const loopback=!!env.BANDI_BINARY
  const results=[]
  for (const mode of loopback?['lost']:['lost','failed']) {
    const config={providerPath:'scripts/task-fixture.ts',withTask:true,env:{...env,BANDI_TASK_RECOVERY:mode}}
    results.push(await withSendWindow(config,async context=>{
      const row=await exercise({...context,width,mode,loopback},tools)
      if (!loopback) return row
      // 仅从本次服务取经独立校验的脱敏报告。核对实际客户端任务投递和确认次数相等，避免只看本地库。
      const proof=JSON.parse(readFileSync(join(context.root,'app','task-evidence.json'),'utf8'))
      assert.equal(proof.externalRequests,0)
      assert.ok(proof.distinctThreads&&proof.distinctTurns&&proof.cases.task.localRequests===row.entries)
      return {...row,proof}
    }))
  }
  // 仅输出核实过的状态与数量，不将任务正文、标识或原始目录带入报告。
  const file=join(folder,loopback?'客户端核验结果.json':'核验结果.json')
  writeFileSync(file,JSON.stringify({mode:loopback?'本机客户端环回':'隔离模拟',results},null,2)+'\n')
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).results,results)
  console.log(loopback?'1024 宽度客户端环回后丢失确认回执，单次任务投递与重连回查通过。':
    '1024 宽度确认回执丢失与失败后继续原聊天两组恢复演练通过。')
}

import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {samples} from './samples.mjs'
import {prepareQuestion,withSendWindow} from './send-smoke.mjs'

const facts=['计划 6 月 18 日上线，周三再核对准备情况。','建议改到 6 月 20 日，等产品负责人确认。',
  'A6  上线准备清单已完成首轮核对，最终日期待确认。','待核实：最终日期尚未确定。']
const locations=['第 3 段','第 5 段','工作表 1 · 第 6 行']
const shots=resolve('docs/evidence/p1-task')
const revision=process.argv.length===3&&process.argv[2]==='--revision'
const recovery=process.argv[2]==='--recovery'
const args=revision?[]:process.argv.slice(recovery?3:2)
const reports=[]

/** 默认完全模拟。只有明确指定已核实的两份本机程序，才向独立测试服务注入环回控制器。 */
function configuration() {
  if (!args.length) return {}
  assert.equal(args.length,2)
  for (const file of args) {
    assert.match(file,/^[A-Z]:[\\][^:]+\.exe$/i)
    assert.ok(lstatSync(file).isFile()&&realpathSync.native(file).toLowerCase()===resolve(file).toLowerCase())
  }
  // 脚本固定检验客户端版本。未能识别的客户端不允许借问答配置启动。
  const digest=createHash('sha256').update(readFileSync(args[1])).digest('hex')
  assert.equal(digest,'1ced3037c27ab68bd7e53e7ef5801293fea743ec7474b6318d2788c8d0bbf9a2')
  return {BANDI_PYTHON:args[0],BANDI_BINARY:args[1],BANDI_PROJECT:resolve('.')}
}

/** 精确匹配本次卡片上的按钮，不因不同面板出现相近文字而执行别的操作。 */
function button(parent,name) {
  return parent.getByRole('button',{name,exact:true})
}

/** 测试仅替代系统选择器的人工选择，解析和版本校验仍走主进程及独立服务。 */
async function select(app,paths) {
  await app.evaluate(({dialog},filePaths)=>{
    dialog.showOpenDialog=async()=>({filePaths,canceled:!filePaths.length})
  },paths)
}

/** 对照三档画面，卡片和各自的滚动容器都不能发生横向溢出。 */
async function capture({page,width},modal,label) {
  assert.ok(await modal.evaluate(el=>{
    const rect=el.getBoundingClientRect()
    return rect.top>=0 && rect.bottom<=innerHeight && rect.left>=0 && rect.right<=innerWidth &&
      [el,...el.querySelectorAll('.choices')].every(item=>item.scrollWidth<=item.clientWidth)
  }),'卡片超出窗口')
  await page.screenshot({scale:'css',path:join(shots,label+'-'+width+'.png')})
}

/** 只在当前测试目录的全新库对第三条出处注入故障。解除时先验证失败事务没有遗留半份首版。 */
async function fault({app,profile,root},enabled) {
  assert.equal(profile,join(root,'profile'))
  return app.evaluate(({app},{dir,enabled})=>{
    if (app.getPath('userData')!==dir) throw Error('测试目录不匹配')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(process.getBuiltinModule('node:path').join(dir,'bandi-p1.sqlite'))
    try {
      // 触发器只属于本次新建测试库，第三条失败必须同时撤回首版与前两条位置。
      if (enabled) db.exec(`CREATE TRIGGER test_failure BEFORE INSERT ON document_sources
        WHEN NEW.number=3 BEGIN SELECT RAISE(ABORT,'虚构故障'); END`)
      else {
        const rows=db.prepare('SELECT (SELECT count(*) FROM documents)+(SELECT count(*) FROM document_sources) n').get()
        if (rows.n!==0) throw Error('首版未回滚')
        db.exec('DROP TRIGGER test_failure')
      }
    } finally {db.close()}
  },{dir:profile,enabled})
}

/** 经真实窗口形成三份材料的模拟定稿。原件核对后返回未点击的确认按钮，由各组分别验证首次决定。 */
async function ready(context,files) {
  const {app,page,root}=context
  await page.getByLabel('本次引擎',{exact:true}).selectOption({label:'Codex'})
  const review=await prepareQuestion({app,page,question:'【模拟】何时上线？',files,locations})
  await button(review,'确认发送').click()
  await page.locator('article .pill').filter({hasText:'已完成'}).waitFor()
  // 草案摘要只带入一条定稿，不能绕过本次原件复核。
  await button(page,'转为任务').click()
  const modal=page.getByRole('dialog',{name:'单步任务草案'})
  await modal.getByLabel('任务目标').fill('整理上线计划')
  await modal.getByLabel('验收条件').fill('保留日期出处')
  await button(modal,'核对草案').click()
  const check=button(modal,'重选并核实原件'),confirm=button(modal,'确认并生成初稿')
  await check.waitFor()
  assert.ok(await confirm.isDisabled())
  await select(app,[])
  await check.click()
  await modal.getByText('未核实原件，未生成初稿。').waitFor()
  assert.ok(await confirm.isDisabled())
  // 逆序重选不能改变事实与编号关系，进入确认前没有创建任何任务尝试。
  await select(app,[...files].reverse())
  await check.click()
  await modal.getByText('原件已核实').waitFor()
  assert.ok(await confirm.isEnabled())
  assert.ok(!existsSync(join(root,'app','task-started')))
  assert.ok(!existsSync(join(root,'app','task-calls')))
  await check.scrollIntoViewIfNeeded()
  return {modal,confirm}
}

/** 仅原首版与修订演练使用既有证据目录，恢复检查独立运行，不复用首版存储故障。 */
async function prepare(context,files) {
  const {page}=context
  const {modal,confirm}=await ready(context,files)
  await capture(context,modal,'原件核对')
  // 最窄窗口额外验证磁盘故障后的恢复。只重试保存，不重新派发。
  const failFirst=!revision && context.width===1024
  if (failFirst) await fault(context,true)
  // 在同一帧内连点，实际进入执行器的次数由独立计数和数据库两侧核对。
  await confirm.evaluate(node=>{node.click();node.click()})
  if (failFirst) {
    const pending=page.getByRole('dialog',{name:'任务状态'})
    await pending.getByText('初稿未保存').waitFor()
    assert.equal(await page.getByRole('dialog',{name:'首版文档'}).count(),0)
    await capture(context,pending,'保存失败')
    await fault(context,false)
    await button(pending,'重新保存初稿').click()
  }
}

/** 在窗口临时库中核对首版、来源、独立尝试和原聊天，避免重载外观正常却重复创建记录。 */
async function counts({app,profile,root}) {
  assert.equal(profile,join(root,'profile'))
  return app.evaluate(({app},dir)=>{
    if (dir!==app.getPath('userData')) throw Error('测试目录不匹配')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(process.getBuiltinModule('node:path').join(dir,'bandi-p1.sqlite'),{readOnly:true})
    try {
      // 数据库中每步的计数独立校验，原聊天线程与任务会话不得相同。
      const tables=['attempts','local_tasks','task_steps','task_runs','documents','document_sources']
      const values=tables.map(table=>db.prepare('SELECT count(*) n FROM '+table).get().n)
      const matched=db.prepare(`SELECT count(*) n FROM documents d JOIN task_runs r ON r.id=d.attemptId
        JOIN local_tasks t ON t.id=d.taskId JOIN chat_history h ON h.attemptId=t.sourceAttempt
        WHERE r.sessionId<>h.sessionId AND r.turnId<>h.turnId AND r.state='submitted' AND d.version=1`).get()
      return [...values,matched.n]
    } finally {db.close()}
  },profile)
}

/** 三条事实逐一回查，取消和同名替换不可显示旧片段。重载后仍能读到原版和全部原始编号。 */
async function preview(context,files) {
  const {app,page,root}=context
  const modal=page.getByRole('dialog',{name:'首版文档'})
  try {await modal.waitFor({timeout:14000})}
  catch {
    const file=join(root,'app','task-evidence.json')
    const item=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{}
    throw Error('首版未出现 '+[item.stage,item.error,await page.getByRole('dialog').getAttribute('aria-label')].join(' '))
  }
  const body=modal.getByLabel('文档正文').locator('.excerpt')
  assert.deepEqual(await body.allTextContents(),facts)
  const snippet=modal.getByLabel('原文片段')
  for (const [i,path] of files.entries()) {
    await select(app,[path])
    await button(modal,'回查出处 '+(i+1)).click()
    await snippet.filter({hasText:facts[i]}).waitFor()
    assert.equal(await snippet.textContent(),facts[i])
  }
  await capture(context,modal,'文档回查')
  // 取消不展示前一次原文。替换仅针对本轮创建的第一份文件，旧版继续可读。
  await select(app,[])
  await button(modal,'核实正文引用 1').click()
  await modal.getByText('已取消回查').waitFor()
  assert.equal(await snippet.count(),0)
  writeFileSync(files[0],'虚构替换内容')
  await select(app,[files[0]])
  await button(modal,'回查出处 1').click()
  await modal.getByText('原件不可用').waitFor()
  assert.ok(!(await modal.innerText()).includes('虚构替换内容'))
  assert.deepEqual(await body.allTextContents(),facts)
  await capture(context,modal,'原件失效')
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  await page.reload()
  await button(page,'转为任务').click()
  await modal.waitFor()
  assert.deepEqual(await body.allTextContents(),facts)
  assert.deepEqual(await counts(context),[1,1,1,1,1,3,1])
  // 首版记录唯一并不证明接收方只被调用一次，另外核对模拟器入口的逐次标记。
  const taskAttempts=readFileSync(join(root,'app','task-calls')).length
  assert.equal(taskAttempts,1)
  return {width:context.width,storageRetry:context.width===1024,factsChecked:3,unavailable:true,reloaded:true,taskAttempts,versions:1}
}

// 默认演练两类本机故障。若显式传入已核实的程序，只运行独立的客户端回执丢失对照。
const env=configuration()
if (recovery) {
  const {checkTaskRecovery}=await import('./task-recovery-check.mjs')
  await checkTaskRecovery({button,ready},env)
}
if (!recovery) mkdirSync(shots,{recursive:true})
for (const width of recovery?[]:[1440,1280,1024]) {
  const row=await withSendWindow({providerPath:'scripts/task-fixture.ts',withTask:true,env},async context=>{
    const {app,page,root}=context
    await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,930),width)
    await page.waitForFunction(w=>innerWidth===w,width)
    // 每一档独立新建资料和数据库，不使用上一次成功的客户端证据。
    const files=samples(root).slice(0,3)
    const view={...context,width}
    await prepare(view,files)
    // 退回与人工修订只使用单独的虚构演练，不能凭借问答或首版环回开通后续执行。
    if (revision) {
      const {checkRevision}=await import('./revision-check.mjs')
      return checkRevision(view,files,{button,select})
    }
    const checked=await preview(view,files)
    if (!args.length) return checked
    const proof=JSON.parse(readFileSync(join(root,'app','task-evidence.json'),'utf8'))
    assert.ok(proof.ok&&proof.externalRequests===0)
    return {...checked,proof}
  })
  if (revision) {
    console.log(width+' 宽度退回、重做、核对、人工另存与重载通过。')
    continue
  }
  reports.push(row)
  console.log(width+' 宽度原件重选、首版文档、三条出处与替换、重载回查通过，模拟任务 1 次，外部转发 0 次。')
}
// 普通模拟运行不写客户端证据。只在整批窗口都通过后输出脱敏字段。
if (args.length&&!recovery) process.stdout.write(JSON.stringify(reports)+'\n')

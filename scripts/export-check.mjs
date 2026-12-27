import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,readFileSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

/** 仅以独立只读连接回查当前窗口的临时样本。文件、任务与审批各有证据，不从界面提示推测实际结果。 */
export async function inspectReport({app,profile,root}) {
  assert.equal(profile,join(root,'profile'))
  assert.equal(realpathSync(profile),join(realpathSync(root),'profile'))
  return app.evaluate(({app},dir)=>{
    if (app.getPath('userData')!==dir) throw Error('测试窗口归属异常')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const file=process.getBuiltinModule('node:path').join(dir,'bandi-p1.sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try {
      const names=['task_drafts','local_tasks','task_runs','documents','document_acceptances','personal_memory']
      const counts=names.map(name=>db.prepare('SELECT count(*) n FROM '+name).get().n)
      // 限于测试用的虚构正文。比对实际被验收的版本、数字摘要和来源编号，不能用最新一版猜验收版。
      const accepted=db.prepare(`SELECT d.body,d.version,d.digest,d.author,a.acceptedAt,a.reviewId
        FROM document_acceptances a JOIN documents d ON d.taskId=a.taskId AND d.version=a.version
        AND d.deliveryId=a.deliveryId AND d.digest=a.digest`).get()
      const rows=db.prepare(`SELECT action,state,beforeDigest,beforeSize,afterDigest,afterSize
        FROM document_exports ORDER BY rowid`).all()
      return {counts,accepted,rows}
    } finally {db.close()}
  },profile)
}

/** 测试只替换选择结果和系统定位函数，防止打开真实资源管理器。严查程序不会借定位自动打开文件。 */
async function choose({app},path) {
  await app.evaluate(({dialog,shell},path)=>{
    globalThis.reveals=[]
    // 操作按钮已可见不等于主进程定位完成。用定位回调同步测试，不按机器速度猜等待时长。
    globalThis.revealDone=new Promise(resolve=>{
      shell.showItemInFolder=file=>{globalThis.reveals.push(file);resolve()}
    })
    dialog.showSaveDialog=async(_win,options)=>{
      // 保存框不可使用模型回复指定路径，且只声明可编辑的 Markdown。
      if (options.defaultPath!=='文档-v3.md' || !options.properties.includes('dontAddToRecent') ||
          JSON.stringify(options.filters[0].extensions)!=='["md"]') throw Error('保存参数异常')
      return {canceled:!path,filePath:path??''}
    }
  },path)
}

/** 复查人工版受影响的意见。先取消一次验收，只有明确答复才允许出现完成态和导出入口。 */
async function accept(context,{button,capture}) {
  const {page}=context
  const modal=page.getByRole('dialog',{name:'文档预览'})
  const accept=button(modal,'验收此版本')
  assert.ok(await accept.isDisabled())
  assert.equal(await button(modal,'导出 Markdown').count(),0)
  const opinions=modal.getByRole('region',{name:'修改意见'})
  await button(opinions,'保留待确认').click()
  await opinions.getByText(/意见 02 · 已保留待确认/).waitFor()
  // 最后一条逐项答复不自动验收。本次人工修订没有把无法查证的负责人改成“已解决”。
  assert.deepEqual((await inspectReport(context)).counts,[1,1,2,3,0,0])
  await accept.click()
  const check=modal.getByRole('region',{name:'验收核对'})
  const text=await check.innerText()
  for (const label of ['文档 v3','人工修订','交付负责人 资料 Bot','保留待确认 1 条','标明负责人'])
    assert.ok(text.includes(label),'缺少核对项 '+label)
  await capture(context,'验收核对')
  await button(modal,'取消验收').click()
  await check.waitFor({state:'hidden'})
  assert.equal((await inspectReport(context)).accepted,undefined)
  await accept.click()
  // 连点和刷新都不能创建第二个有效决定。
  await button(check,'确认验收').evaluate(node=>{node.click();node.click()})
  await modal.getByText('文档 v3 · 已验收').waitFor()
  const record=modal.getByRole('region',{name:'验收记录'})
  await record.getByText('任务已完成').waitFor()
  assert.ok((await record.innerText()).includes('交付负责人 资料 Bot'))
  for (const label of ['编辑文档','退回修改','验收此版本','打开位置'])
    assert.equal(await button(modal,label).count(),0)
  // 真正完成以独立库中的决定为准，不能只观察界面按钮消失。
  const result=await inspectReport(context)
  assert.deepEqual(result.counts,[1,1,2,3,1,0])
  assert.equal(result.rows.length,0)
  assert.equal(result.accepted.version,3)
  // 被接受的必须是保留三份依据的人工修订，正文摘要按未改写的 UTF-8 字节计算。
  assert.equal(result.accepted.author,'user')
  assert.equal(hash(result.accepted.body),result.accepted.digest)
  for (const fact of ['人工补充','6 月 18 日','6 月 20 日','首轮核对','[1]','[2]','[3]'])
    assert.ok(result.accepted.body.includes(fact),'验收版缺少周报依据 '+fact)
  return result.accepted
}

/** 统一按实际 UTF-8 字节对照，不对正文换行、标点或末尾空白做归一化。 */
function hash(content) {
  return createHash('sha256').update(content).digest('hex')
}

/** 确认前原目标必须仍可回查。已存在的文件要展示风险并使用不同的确认按钮。 */
async function preview(context,path,{button,capture}) {
  const modal=context.page.getByRole('dialog')
  const existing=existsSync(path)
  const before=existing?readFileSync(path):undefined
  await choose(context,path)
  await button(modal,'导出 Markdown').click()
  const region=modal.getByRole('region',{name:'导出预览'})
  await region.waitFor()
  const description=await region.textContent()
  for (const text of [path,'文档 v3','Markdown','UTF-8',existing?'覆盖已有文件':'新建文件'])
    assert.ok(description.includes(text),'核对区缺少必要信息')
  // 目标只能来自原生选择器。显示预览和截图都不能对指定位置有任何副作用。
  assert.deepEqual(existsSync(path)?readFileSync(path):undefined,before)
  if (existing) assert.ok(description.includes('原文件 '+before.length+' 字节'))
  await capture(context,existing?'覆盖预览':'新建预览')
  return button(region,existing?'确认覆盖':'确认导出')
}

/** 快照只记录本轮虚构目标是否存在、实际大小与摘要。取消、冲突和故障的前后差异独立于应用回执。 */
function targetState(path) {
  if (!existsSync(path)) return {exists:false}
  const bytes=readFileSync(path)
  return {exists:true,size:bytes.length,digest:hash(bytes)}
}

/** 核对用户做出决定时的文件和答复后的文件。外部改动发生在预览之后，必须保护改动后的实际内容。 */
function unchanged(path,atDecision) {
  const after=targetState(path)
  assert.deepEqual(after,atDecision)
  return {atDecision,after}
}

/** 分别取消系统选框、新建与覆盖，随后制造同名冲突。取消和冲突均不得碰原件或撤销验收。 */
async function stopUnsafe(context,targets,tools) {
  const {button,capture}=tools
  const {page}=context
  const {path,other}=targets
  const modal=page.getByRole('dialog')
  const status=modal.getByRole('region',{name:'验收记录'}).getByRole('status')
  await choose(context)
  await button(modal,'导出 Markdown').click()
  await status.filter({hasText:'已取消导出'}).waitFor()
  assert.equal((await inspectReport(context)).rows.length,0)
  await preview(context,path,tools)
  const empty=targetState(path)
  await button(modal,'取消导出').click()
  await status.filter({hasText:'本周工作进展-定稿.md'}).waitFor()
  assert.equal(existsSync(path),false)
  const cancelNew=unchanged(path,empty)
  // 可编辑的原稿必须完整保留。Esc 只放弃预览，不能顺带关闭文档或继续执行。
  writeFileSync(other,'旧版虚构文件',{flag:'wx'})
  await preview(context,other,tools)
  const old=targetState(other)
  await page.keyboard.press('Escape')
  await status.filter({hasText:'本周工作进展-已有文件.md'}).waitFor()
  assert.equal(readFileSync(other,'utf8'),'旧版虚构文件')
  const cancelOverwrite=unchanged(other,old)
  const confirm=await preview(context,other,tools)
  // 修改发生在用户看完预览之后，旧核对号必须失效，不能静默替换。
  writeFileSync(other,'另一窗口的虚构改动')
  const replacement=targetState(other)
  assert.notEqual(replacement.digest,old.digest)
  await confirm.click()
  await status.filter({hasText:'目标已变化'}).waitFor()
  assert.equal(readFileSync(other,'utf8'),'另一窗口的虚构改动')
  assert.equal(await button(modal,'打开位置').count(),0)
  await capture(context,'目标变化')
  return {cancelNew,cancelOverwrite,changed:{preview:old,...unchanged(other,replacement)}}
}

/** 以隔离服务的故障标志模拟暂存刷盘失败，恢复后明确重选两次，核对实际覆盖和新建的完整字节。 */
async function writeFiles(context,targets,tools,accepted) {
  const {app,page,root}=context
  const {button,capture}=tools
  const {path,other}=targets
  const modal=page.getByRole('dialog')
  const status=modal.getByRole('region',{name:'验收记录'}).getByRole('status')
  const fault=join(root,'app','export-fault')
  const blocked=await preview(context,other,tools)
  const prior=targetState(other)
  writeFileSync(fault,'1',{flag:'wx'})
  try {
    await blocked.click()
    await status.filter({hasText:'导出失败'}).waitFor()
  } finally {unlinkSync(fault)}
  assert.equal(readFileSync(other,'utf8'),'另一窗口的虚构改动')
  assert.equal(await button(modal,'打开位置').count(),0)
  await capture(context,'失败恢复')
  const failed=unchanged(other,prior)
  // 一次重新授权覆盖、一次新建。成功回执必须与各自路径和验收正文一致。
  const expected=Buffer.from(accepted.body,'utf8')
  for (const file of [other,path]) {
    const confirm=await preview(context,file,tools)
    await confirm.evaluate(node=>{node.click();node.click()})
    await status.filter({hasText:'导出成功'}).waitFor()
    assert.deepEqual(readFileSync(file),expected)
    assert.equal(hash(readFileSync(file)),accepted.digest)
    // 成功不自动打开资源管理器。定位按钮只能把这次成功的原路径交给模拟的系统定位函数。
    assert.deepEqual(await app.evaluate(()=>globalThis.reveals),[])
    await button(modal,'打开位置').click()
    const revealed=await app.evaluate(async()=>{
      let timer
      const limit=new Promise(resolve=>{timer=setTimeout(resolve,3000)})
      try {await Promise.race([globalThis.revealDone,limit])} finally {clearTimeout(timer)}
      return globalThis.reveals
    })
    assert.deepEqual(revealed,[file])
  }
  await capture(context,'验收完成')
  return failed
}

/** 重开后回查原决定。历史版本只读，不能借历史成功定位或改写已被替换的文件。 */
async function history(context,{button},accepted) {
  const {page}=context
  const modal=page.getByRole('dialog')
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  await page.reload()
  await button(page,'转为任务').click()
  await modal.getByText('文档 v3 · 已验收').waitFor()
  await modal.getByText(/导出成功/).waitFor()
  assert.equal(await button(modal,'打开位置').count(),0)
  // 切换父版本不继承第三版的验收与导出，回到第三版仍能核对原任务和决定。
  const picker=modal.getByLabel('文档版本')
  await picker.selectOption('2')
  await modal.getByText('文档 v2 · 历史版本').waitFor()
  for (const label of ['验收此版本','导出 Markdown','打开位置','退回修改'])
    assert.equal(await button(modal,label).count(),0)
  await picker.selectOption('3')
  await modal.getByText('文档 v3 · 已验收').waitFor()
  const results=await inspectReport(context)
  assert.deepEqual(results.accepted,accepted)
  assert.deepEqual(results.counts,[1,1,2,3,1,0])
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  return results.rows
}

/** 从真实人工修订状态验收、预览、失败、重选与重载。只返回脱敏的结果和摘要，所有原件都在新目录。 */
export async function checkExport(context,targets,tools) {
  const accepted=await accept(context,tools)
  const protectedTargets=await stopUnsafe(context,targets,tools)
  protectedTargets.failed=await writeFiles(context,targets,tools,accepted)
  const rows=await history(context,tools,accepted)
  assert.deepEqual(rows.map(r=>r.state),['cancelled','cancelled','changed','failed','succeeded','succeeded'])
  // 明确区分实际写入字节与核对基线。保存失败和取消不能冒充实际输出。
  assert.deepEqual(rows.map(r=>r.beforeDigest),[null,...Array(2).fill(hash('旧版虚构文件')),
    ...Array(2).fill(hash('另一窗口的虚构改动')),null])
  for (const row of rows) {
    const success=row.state==='succeeded'
    assert.equal(row.afterDigest,success?accepted.digest:null)
    assert.equal(row.afterSize,success?Buffer.byteLength(accepted.body):null)
  }
  return {acceptedVersion:accepted.version,taskCount:1,attempts:2,versions:3,acceptedCount:1,
    pickerCancelled:true,restored:true,historyReadOnly:true,markdownMatched:true,protectedTargets,rows}
}

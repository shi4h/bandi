import assert from 'node:assert/strict'
import {realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'

const preference='周报单列待确认项'

/** 仅查看本轮 withSendWindow 创建的临时库。每次重开只读连接均先核对实际文件和 Electron 用户目录。 */
async function snapshot({app,root,profile}) {
  assert.ok(dirname(root)===tmpdir() && /^bandi-send-[a-zA-Z0-9]{6}$/.test(basename(root)))
  assert.ok(profile===join(root,'profile'))
  const file=join(profile,'bandi-p1.sqlite')
  assert.ok(realpathSync(file)===join(realpathSync(tmpdir()),basename(root),'profile','bandi-p1.sqlite'))
  return app.evaluate(({app},{profile,file})=>{
    if (app.getPath('userData')!==profile) throw Error('演练窗口不匹配')
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try {
      // 只比较任务、版本和每次导出回执的摘要，避免条数相同却被替换。正文、路径和业务标识都不返回。
      const rows=db.prepare(`SELECT d.taskId,d.version,d.digest,a.reviewId,e.exportId,e.state,e.afterDigest
        FROM documents d LEFT JOIN document_acceptances a ON a.taskId=d.taskId AND a.version=d.version
        LEFT JOIN document_exports e ON e.reviewId=a.reviewId ORDER BY d.version,e.rowid`).all()
      const proof=process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(rows)).digest('hex')
      // 初次检查须已有三版及成功的导出。记忆操作和重载均不能多产生一次问答或任务尝试。
      const work=db.prepare(`SELECT count(*) questions,sum(calls) calls,
        (SELECT count(*) FROM local_tasks) tasks,(SELECT count(*) FROM task_runs) runs,
        (SELECT count(*) FROM documents) versions,(SELECT count(*) FROM document_acceptances) decisions
        FROM attempts`).get()
      const exported=rows.some(row=>row.version===3 && row.state==='succeeded' && row.afterDigest===row.digest)
      // 查全表避免遗漏未确认的自动提议。决定还须能沿本次任务的来源定位到原问答。
      const memory=db.prepare(`SELECT (SELECT count(*) FROM personal_memory) total,
        count(*) FILTER(WHERE m.state='canceled') canceled,count(*) FILTER(WHERE m.state='revoked') revoked
        FROM visible_memory m JOIN local_tasks t ON t.sourceAttempt=m.attemptId`).get()
      return {proof,work,exported,memory}
    } finally {db.close()}
  },{profile,file})
}

/** 按当前定稿动态生成来源摘要。两次均明确手填相同偏好，禁止用验收内容或导出结果自动预填。 */
async function propose({page,article,button,answer},confirm) {
  await button(article,'提议记忆').click()
  const modal=page.getByRole('dialog',{name:'提议记忆'})
  const input=modal.getByLabel('记忆内容')
  assert.ok(await input.inputValue()==='' && await button(modal,'核对记忆').isDisabled())
  assert.ok(await modal.locator('.excerpt').textContent()===answer,'提议来源不是原定稿')
  // 只有用户核对来源、适用范围和类别后，才决定是否长期保留。
  await modal.getByLabel('记忆类型').selectOption({label:'用户偏好'})
  await input.fill(preference)
  await button(modal,'核对记忆').click()
  await button(modal,'确认记忆').waitFor()
  await checkEntry(modal,answer,'待确认')
  // 取消直接回主会话，确认也须等待持久化回执后再检查列表。
  await button(modal,confirm?'确认记忆':'取消提议').click()
  await modal.waitFor({state:'hidden'})
}

/** 摘要以 Unicode 字符计数，提议和生效条目都必须指回相同的原回答。 */
async function checkEntry(modal,answer,state) {
  const content=await modal.innerText()
  for (const label of ['个人空间','资料 Bot','用户偏好','尚未用于模型问答'])
    assert.ok(content.includes(label),'缺少记忆归属或使用限制')
  const entry=modal.locator('.reviewBox')
  // 来源摘要与偏好逐项比较，避免硬编码周报任务名称或答复内容。
  const chars=Array.from(answer)
  const source=chars.slice(0,80).join('')+(chars.length>80?'…':'')
  assert.ok(await entry.locator('.excerpt').textContent()===source,'记忆来源不符')
  assert.ok(await entry.locator('.msg').textContent()===preference,'偏好文字不符')
  assert.ok((await entry.locator('.pill').innerText()).startsWith(state+' · v'))
}

/** 每次重新打开列表，只有在另一聊天显式撤销时才改变记录。空态须有明确回执。 */
async function available({page,button,answer},expected,revoke=false) {
  await button(page,'查看记忆').click()
  const modal=page.getByRole('dialog',{name:'已确认记忆'})
  await modal.waitFor()
  const empty=modal.getByText('暂无已确认的记忆',{exact:true})
  // 区分未加载与确认后的空列表。撤销前先核对唯一可见条目。
  const count=await modal.locator('.reviewBox').count()
  assert.equal(count,expected)
  if (count) await checkEntry(modal,answer,'已确认')
  else await empty.waitFor()
  if (revoke) {
    // 必须由用户再次确认撤销，原答复和已验收文档不受影响。
    await button(modal,'撤销记忆').click()
    await button(modal,'确认撤销').click()
    await empty.waitFor()
    assert.equal(await modal.locator('.reviewBox').count(),0)
  }
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  return count
}

/** 在 v3 导出后的同一窗口核对个人记忆的独立决定。仅验证本地有效列表，不调用或推断模型输入。 */
export async function checkExportMemory(context,button) {
  const {page}=context
  const before=await snapshot(context)
  assert.deepEqual(before.work,{questions:1,calls:1,tasks:1,runs:2,versions:3,decisions:1})
  assert.ok(before.exported && before.memory.total===0,'应已导出验收版且未自动提议记忆')
  // 仅原来的三处引用定稿可以作为来源。验收和导出不得自动生成长期偏好。
  const article=page.locator('article')
  await article.locator('.pill').filter({hasText:'已完成'}).waitFor()
  assert.equal(await article.count(),1)
  assert.equal(await article.locator('.citation').count(),3)
  const answer=await article.locator('.msg').textContent()
  assert.ok(answer?.trim(),'来源回答缺少正文')
  const view={page,article,answer,button}
  // 取消一份，再另行确认同文偏好。两次操作都必须来自原回答。
  await available(view,0)
  await propose(view,false)
  const canceled=await available(view,0)
  await propose(view,true)
  const confirmed=await available(view,1)
  // 同一范围的另一聊天应能撤销此偏好，但不能读取原聊天的历史。
  await button(page,'资料 Bot').click()
  await page.locator('.top').getByRole('heading',{name:'资料 Bot',exact:true}).waitFor()
  assert.equal(await article.count(),0)
  await available(view,1,true)
  // 返回来源聊天并重新载入，避免仅凭撤销按钮的局部更新判断成功。
  await button(page,'主会话').click()
  await article.locator('.msg').waitFor()
  await page.reload()
  assert.ok(await article.locator('.msg').textContent()===answer,'撤销影响原答复')
  const revoked=await available(view,0)
  // 验收与导出回执保持原样，取消和撤销各有一条独立记录。
  const after=await snapshot(context)
  assert.deepEqual(after.memory,{total:2,canceled:1,revoked:1})
  assert.deepEqual(after.work,before.work)
  assert.ok(after.proof===before.proof && after.exported,'记忆操作影响了已验收版本或导出记录')
  return {available:[canceled,confirmed,revoked],reloaded:true,exportPreserved:true,extraCalls:0}
}

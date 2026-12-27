import assert from 'node:assert/strict'
import {mkdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'

// 同一条虚构偏好分别取消和确认，避免用内容不同的两条提议证明撤销有效。
const preference='比较上线日期时，请分列各份记录的日期，并单独标注待确认事项。'

/** 只在指定卡片或窗口内精确匹配操作名，避免核对和确认按钮相互误命中。 */
const button=(container,name)=>container.getByRole('button',{name,exact:true})

/** 仅接受 withSendWindow 的独立目录和当前窗口，禁止在其他用户目录或链接指向的旧库里演练。 */
async function verifyWindow({app,root,profile}) {
  assert.ok(dirname(root)===tmpdir() && /^bandi-send-[a-zA-Z0-9]{6}$/.test(basename(root)))
  assert.ok(profile===join(root,'profile') && await app.evaluate(({app},dir)=>app.getPath('userData')===dir,profile))
  const file=join(profile,'bandi-p1.sqlite')
  // 验证解析后的实际路径，脚本只读本轮窗口已经创建的文件。
  assert.ok(realpathSync(file)===join(realpathSync(tmpdir()),basename(root),'profile','bandi-p1.sqlite'))
  return file
}

/** 在本地决定回执抵达后才检查临时库。使用现有主进程的只读连接，不返回任何标识、正文或路径。 */
async function counts(app,file) {
  const row=await app.evaluate((_,path)=>{
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(path,{readOnly:true})
    try {
      // 汇总全库尝试，避免切换聊天后只校验当前聊天而漏掉其他位置的重复执行。
      return db.prepare(`SELECT count(*) attempts,sum(calls) calls,
        (SELECT count(*) FROM memory_origins) completed,
        (SELECT count(*) FROM personal_memory) entries,
        (SELECT count(*) FROM visible_memory WHERE state='canceled') canceled,
        (SELECT count(*) FROM visible_memory WHERE state='revoked') revoked
        FROM attempts`).get()
    } finally {db.close()}
  },file)
  assert.ok(row.attempts===1 && row.calls===1 && row.completed===1,'预期仅有一次已完成的问答和一次调用')
  return row
}

/** 仅真实验收由上层显式开启截图，离线演练不生成、不覆盖实答证据。 */
async function evidence({page,capture},modal,name) {
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth),'记忆卡片横向溢出')
  if (capture!==true) return
  const folder=resolve('docs/evidence/p1-send')
  mkdirSync(folder,{recursive:true})
  await page.screenshot({path:join(folder,name+'.png'),scale:'css'})
}

/** 来源摘要按产品的 80 个 Unicode 字符截断。比对只在内存进行，避免断言把记忆或回答原文写入日志。 */
async function verifyEntry(modal,answer,state) {
  const content=await modal.innerText()
  for (const label of ['个人空间','资料 Bot','用户偏好','尚未用于模型问答'])
    assert.ok(content.includes(label),'记忆卡缺少范围、类别或使用限制')
  const entry=modal.locator('.reviewBox')
  // 同一条来源、同一条偏好分别核对，不能拿提议的正文充当回答来源。
  const chars=Array.from(answer)
  const source=chars.slice(0,80).join('')+(chars.length>80?'…':'')
  assert.ok(await entry.locator('.msg').textContent()===preference,'记忆内容不符')
  assert.ok(await entry.locator('.excerpt').textContent()===source,'回答来源不符')
  assert.ok((await entry.locator('.pill').innerText()).startsWith(state+' · v'))
}

/** 只在指定的完成回答上提议。核对时仍是待确认，取消与确认均需单独点击。 */
async function decide(context,answer,confirm) {
  const {page,article}=context
  await button(article,'提议记忆').click()
  const modal=page.getByRole('dialog',{name:'提议记忆'})
  const body=modal.getByRole('textbox',{name:'记忆内容'})
  // 回答只能作为来源，不能自动当作用户已经同意的偏好。
  assert.ok(await body.inputValue()==='' && await button(modal,'核对记忆').isDisabled())
  assert.ok(await modal.locator('.excerpt').textContent()===answer,'待提议回答不符')
  await modal.getByRole('combobox',{name:'记忆类型'}).selectOption({label:'用户偏好'})
  await body.fill(preference)
  // 从核对状态作出决定，等服务返回并关闭卡片后再查看列表。
  await button(modal,'核对记忆').click()
  await button(modal,'确认记忆').waitFor()
  await verifyEntry(modal,answer,'待确认')
  if (confirm) await evidence(context,modal,'实答提议记忆')
  await button(modal,confirm?'确认记忆':'取消提议').click()
  await modal.waitFor({state:'hidden'})
}

/** 在同一 Bot 的另一对话中，先保留并检查条目仍在，再逐条复核撤销影响。 */
async function revoke(context,modal) {
  await button(modal,'撤销记忆').click()
  await button(modal,'保留').click()
  await button(modal,'撤销记忆').click()
  await modal.getByText('撤销后不再使用，无法追回已发送的内容。',{exact:true}).waitFor()
  // 保存明确展示撤销对象与风险的状态，再等待更新后的有效列表。
  await evidence(context,modal,'实答撤销记忆')
  await button(modal,'确认撤销').click()
  await modal.getByText('暂无已确认的记忆',{exact:true}).waitFor()
  assert.equal(await modal.locator('.reviewBox').count(),0)
}

/** 每次从标题入口重新查询服务，返回可见条目实数。只在明确要求时撤销，并关闭当前面板。 */
async function available(context,answer,expected,remove=false) {
  const {page}=context
  await button(page,'查看记忆').click()
  const modal=page.getByRole('dialog',{name:'已确认记忆'})
  await modal.waitFor()
  // 空列表也要检查明确的空状态，不能把加载中或异常视为撤销完成。
  const size=await modal.locator('.reviewBox').count()
  assert.equal(size,expected)
  if (size) await verifyEntry(modal,answer,'已确认')
  else await modal.getByText('暂无已确认的记忆',{exact:true}).waitFor()
  // 打开列表不改变记忆，只有指定的撤销步骤允许写入。
  if (remove) await revoke(context,modal)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  return size
}

/** 由实窗驱动传入测试窗口和唯一已完成的日期回答。只测个人记忆可用列表，不声称验证模型装配。 */
export async function checkAnswerMemory({page,app,root,profile,article,capture}) {
  const file=await verifyWindow({app,root,profile})
  const context={page,article,capture}
  const before=await counts(app,file)
  assert.equal(before.entries,0)
  // 先确认当前聊天、回答和空列表，确保回答本身没有自动生成长期记忆。
  await page.locator('.top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  assert.equal(await article.count(),1)
  assert.equal(await article.locator('.pill').innerText(),'已完成')
  const answer=await article.locator('.msg').textContent()
  await available(context,answer,0)
  // 在同一来源上重复提议同文，取消不生效，明确确认后只能有一条。
  await decide(context,answer,false)
  const canceled=await available(context,answer,0)
  await decide(context,answer,true)
  const confirmed=await available(context,answer,1)
  // 另一聊天共享同范围的确认偏好，却不能显示主会话的历史。
  await button(page,'资料 Bot').click()
  const other=page.locator('.top').getByRole('heading',{name:'资料 Bot',exact:true})
  await other.waitFor()
  await page.reload()
  await other.waitFor()
  // 重载后在另一聊天执行撤销，再回主会话验证原答复仍在、列表已空。
  assert.equal(await page.locator('article').count(),0)
  await available(context,answer,1,true)
  await button(page,'主会话').click()
  await article.locator('.msg').waitFor()
  assert.ok(await article.locator('.msg').textContent()===answer,'撤销影响了原回答')
  // 读回撤销结果和持久化决定，严格区分已取消与已撤销的两份记录。
  const revoked=await available(context,answer,0)
  const after=await counts(app,file)
  assert.ok(after.entries===2 && after.canceled===1 && after.revoked===1)
  assert.equal(await page.locator('dialog[open]').count(),0)
  return {available:[canceled,confirmed,revoked],attempts:after.attempts,calls:after.calls,
    extraAttempts:after.attempts-before.attempts,extraCalls:after.calls-before.calls,
    sourceMatched:true,otherChat:true,reloaded:true,revoked:true}
}

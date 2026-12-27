import assert from 'node:assert/strict'
import {mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'

const locations=['周一例会.md · 第 3 段','周三评审.md · 第 5 段']
const initial={goal:'整理两份例会记录中的上线日期',criteria:'按出处列出两种日期，标明最终日期待确认。'}
const edited={goal:'整理周三评审的上线安排',criteria:'仅引用周三第 5 段，保留日期待确认的说明。'}

/** 在当前测试窗口所属进程只读核实原尝试及草案。仅返回计数、版本和核对值，不向控制台输出消息。 */
async function ledger({app,root,profile}) {
  assert.ok(profile===join(root,'profile'),'仅允许本次临时窗口目录')
  return app.evaluate(({app},directory)=>{
    if (app.getPath('userData')!==directory) throw Error('测试窗口目录不匹配')
    // 直接使用该窗口自带的 SQLite，只在一次界面操作完成后短暂打开只读连接。
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const file=process.getBuiltinModule('node:path').join(directory,'bandi-p1.sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try {
      // 按原范围、聊天和尝试关联草案，避免另一条记录恰好计数相同却替换了本次回答。
      const rows=db.prepare(`SELECT h.*,a.state,a.calls FROM attempts a LEFT JOIN chat_history h
        ON h.attemptId=a.id AND h.scope=a.scope AND h.chat=a.chat`).all()
      const original=process.getBuiltinModule('node:crypto').createHash('sha256').update(JSON.stringify(rows)).digest('hex')
      const drafts=db.prepare(`SELECT revision,payload IS NOT NULL active,digest IS NOT NULL signed,
        json_extract(payload,'$.indices') indices,json_extract(payload,'$.attemptId')=attemptId linked
        FROM task_drafts WHERE scope=? AND chat=? AND attemptId=?`)
        .get(rows[0]?.scope??'',rows[0]?.chat??'',rows[0]?.attemptId??'')
      // 取消后仅保留版本。另查全库总行数，不能只看当前回答而漏掉意外生成的另一份草案。
      const count=db.prepare('SELECT count(*) total FROM task_drafts').get().total
      return {original,attempts:rows.length,calls:rows[0]?.calls,state:rows[0]?.state,count,
        revision:drafts?.revision??0,active:drafts?.active??0,signed:drafts?.signed??0,
        indices:JSON.parse(drafts?.indices??'[]'),linked:drafts?.linked??0}
    } finally {db.close()}
  },profile)
}

/** 同一回答的每次核对都必须只更新这一行。原问答、调用数和终态在整个草案流程中不变。 */
async function checkpoint(context,revision,indices=[]) {
  const current=await ledger(context)
  const active=indices.length?1:0
  assert.deepEqual(current,{original:context.original,attempts:1,calls:1,state:'completed',
    count:revision?1:0,revision,active,signed:active,indices,linked:active})
  return current
}

/** 在唯一的已完成回答上核对目标和条件。编辑时删除第一处来源，不重新选择文件或授权。 */
async function prepare({modal,answer},fields,removeFirst=false) {
  const target=modal.getByRole('textbox',{name:'任务目标'})
  const criteria=modal.getByRole('textbox',{name:'验收条件'})
  const review=modal.getByRole('button',{name:'核对草案',exact:true})
  await target.waitFor()
  // 使用正文的精确相等断言，不把整段对话或提问一起带入，也不在失败信息中打印真实回执。
  assert.ok(await modal.locator('.source .excerpt').textContent()===answer,'选中回答不一致')
  const refs=modal.getByRole('checkbox')
  assert.equal(await refs.count(),2)
  for (const ref of await refs.all()) assert.ok(await ref.isChecked())
  // 第二次编辑必须继承上次核对的草案，删除周一记录后只保留周三引用。
  if (removeFirst) {
    assert.equal(await target.inputValue(),initial.goal)
    assert.equal(await criteria.inputValue(),initial.criteria)
    await modal.getByRole('checkbox',{name:/周一例会\.md/}).uncheck()
  } else {
    assert.ok(await review.isDisabled())
    await modal.getByRole('combobox',{name:'交付负责人'}).selectOption({label:'资料 Bot'})
    await modal.getByRole('combobox',{name:'任务引擎'}).selectOption({label:'Codex'})
  }
  // 仅核对草案，整个测试都不会点击生成初稿。
  await target.fill(fields.goal)
  await criteria.fill(fields.criteria)
  await review.click()
}

/** 核对页面实际展示的单条答复、交付人、能力、引擎及每个出处的版本，生成操作保持禁用。 */
async function summary(context,fields,revision,indices) {
  const {modal,answer,versions}=context
  const generate=modal.getByRole('button',{name:'确认并生成初稿',exact:true})
  await generate.waitFor()
  assert.ok(await generate.isDisabled())
  // 精确比对展示的三段正文，避免把后续编辑或原提问拼进所选回答。
  const box=modal.locator('.reviewBox')
  const contents=await box.locator('.excerpt').allTextContents()
  assert.ok(contents.length===3 && contents[0]===fields.goal && contents[1]===fields.criteria &&
    contents[2]===answer,'核对摘要与选定回答或编辑字段不一致')
  // 来源列表与版本按原序核对，不能只检查保留项而遗漏仍在展示的旧引用。
  assert.deepEqual(await box.locator('.pair span.flex').allTextContents(),indices.map(i=>locations[i]))
  assert.deepEqual(await box.locator('.pair small').allTextContents(),indices.map(i=>versions[i]))
  const text=await modal.innerText()
  for (const label of ['草案 v'+revision+' · 未派发','资料整理 v1','资料 Bot · Codex',indices.length+' 处'])
    assert.ok(text.includes(label),'草案摘要缺少'+label)
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth),'草案发生横向溢出')
  return checkpoint(context,revision,indices)
}

/** 已由调用方完成一次日期问答。只在传入的独立窗口核对、修改及取消草案，返回不含标识和正文的结果。 */
export async function checkAnswerTask({page,app,root,profile,article,capture=false}) {
  await article.locator('.pill').filter({hasText:'已完成'}).waitFor()
  assert.equal(await page.locator('article').count(),1)
  const answer=await article.locator('.msg').textContent()
  const refs=article.locator('.citation')
  // 从真实引用按钮取版本，与两次核对摘要逐项对照，不另行访问原文件。
  assert.deepEqual(await refs.allInnerTexts(),locations)
  const versions=await refs.evaluateAll(nodes=>nodes.map(node=>node.title.split(' · ').at(-1)))
  assert.ok(versions.every(version=>version?.length===10))
  const modal=page.getByRole('dialog',{name:'单步任务草案'})
  const open=article.getByRole('button',{name:'转为任务',exact:true})
  // 仅有原问答时未产生草案，首次核对保留两处出处。
  const context={app,root,profile,modal,answer,versions}
  context.original=(await ledger(context)).original
  await checkpoint(context,0)
  await open.click()
  await prepare(context,initial)
  const first=await summary(context,initial,1,[0,1])
  // 只为调用方明确指定的实答验收留图，离线演练不会覆盖截图。
  if (capture===true) {
    const folder=resolve('docs/evidence/p1-send')
    mkdirSync(folder,{recursive:true})
    await page.screenshot({path:join(folder,'实答转草案.png'),scale:'css'})
  }
  // 修改保存为新修订，普通关闭后重载，必须仍能恢复删减后的版本。
  await modal.getByRole('button',{name:'修改草案',exact:true}).click()
  await prepare(context,edited,true)
  const second=await summary(context,edited,2,[1])
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  await page.reload()
  await open.click()
  await summary(context,edited,2,[1])
  // 明确取消后返回原会话，重载不得复活已清除的草案或自动启动新的问答。
  await modal.getByRole('button',{name:'取消草案',exact:true}).click()
  await modal.waitFor({state:'hidden'})
  await open.waitFor()
  await page.reload()
  await open.waitFor()
  assert.ok(await article.locator('.msg').textContent()===answer,'原回答在取消后发生变化')
  assert.deepEqual(await refs.allInnerTexts(),locations)
  const end=await checkpoint(context,3)
  return {selectedOnly:true,revisions:[first.revision,second.revision,end.revision],
    sources:[first.indices.length,second.indices.length],restored:true,canceled:true,
    activeDrafts:end.active,attempts:end.attempts,calls:end.calls,dispatchDisabled:true}
}

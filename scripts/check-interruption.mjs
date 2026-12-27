import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {mkdirSync} from 'node:fs'

/** 只在本次临时窗口稳定后核对尝试及事件。状态和调用数应在重载时保持一致，不能因失联重新发送。 */
async function ledger({root,profile,app}) {
  assert.equal(profile,join(root,'profile'))
  return app.evaluate(({app},directory)=>{
    if (app.getPath('userData')!==directory) throw Error('测试库不匹配')
    const path=process.getBuiltinModule('node:path').join(directory,'bandi-p1.sqlite')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(path,{readOnly:true})
    try {
      // 不返回聊天正文、原始事件与身份。额外查询侧重异常消息是否意外产生任务或记忆。
      const events=db.prepare('SELECT kind FROM chat_events ORDER BY seq').all().map(row=>row.kind)
      const counts=db.prepare(`SELECT count(*) attempts,sum(calls) calls,min(state) state,
        (SELECT count(*) FROM task_drafts) drafts,(SELECT count(*) FROM personal_memory) memories
        FROM attempts`).get()
      return {...counts,events}
    } finally {db.close()}
  },profile)
}

/** 终态缺失时保留本次确认过的文字，不猜引用。重载后禁止把未定稿内容转成任务或记忆。 */
export async function checkInterruption(window,fragment,capture) {
  const {page}=window
  const article=page.locator('article')
  let original
  for (const reload of [false,true]) {
    if (reload) await page.reload()
    await article.locator('.pill').filter({hasText:'待核实'}).waitFor()
    assert.equal(await article.count(),1)
    // 未收到任何可验证文字时不造占位回答。片段仅显示纯文本且没有来源按钮。
    assert.equal(await article.locator('.msg').count(),fragment?1:0)
    if (fragment) assert.ok(await article.locator('.msg').textContent()===fragment)
    assert.equal(await article.getByRole('button').count(),0)
    assert.match(await article.locator('.warm').textContent(),/未重新执行/)
    // 一次未知结果只占用一次尝试。重复加载不追加事件，不写入其他业务表。
    const current=await ledger(window)
    assert.deepEqual(current,{attempts:1,calls:1,state:'unknown',drafts:0,memories:0,
      events:fragment?['delta','unknown']:['unknown']})
    if (reload) assert.deepEqual(current,original)
    original=current
  }
  // 只保存实际故障注入的截图，合成测试禁止覆盖。
  if (capture===true) {
    const folder=resolve('docs/evidence/p1-send')
    mkdirSync(folder,{recursive:true})
    await page.screenshot({path:join(folder,'实答中断重载.png'),scale:'css'})
  }
  return {...original,reloaded:true,characters:[...fragment].length,actions:0}
}

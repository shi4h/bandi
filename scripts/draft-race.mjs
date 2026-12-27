import assert from 'node:assert/strict'
import {realpathSync} from 'node:fs'
import {join} from 'node:path'
import {samples} from './samples.mjs'
import {prepareQuestion,withSendWindow} from './send-smoke.mjs'

const question='【模拟】核对最新一次引擎选择。'
const elsewhere='【模拟】另一连接保存的原稿。'
const local='【模拟】当前窗口未提交的改动。'

/** 使用隔离窗口的实际选择、移除和切换事件。刻意在同一帧或下一轮定时器切换，不能等待移除先渲染。 */
async function changeDuringRemoval(page,index) {
  const desired=index%2?'Codex':'Antigravity'
  const overlap=await page.evaluate(async({desired,delay})=>{
    const remove=document.querySelector('.chip button[aria-label]')
    if (!remove || remove.disabled) throw Error('引用不可移除')
    remove.click()
    // 旧版本中回执已到、界面尚未更新时，引擎选择会拿到旧修订。覆盖两个事件的多种相对时序。
    if (delay) await new Promise(resolve=>setTimeout(resolve,delay))
    const before=!!document.querySelector('.chip')
    const select=document.querySelector('.compose select')
    if (select.disabled) throw Error('不能切换引擎')
    // 触发与真实下拉框一致的变更事件，保留输入文字而只修改本次覆盖值。
    select.value=desired
    select.dispatchEvent(new Event('change',{bubbles:true}))
    return before
  },{desired,delay:index%7})
  // 同一窗口的正常回执必须清掉旧资料并保留所选引擎，核对本身不构成发送。
  await page.getByRole('button',{name:'核对发送内容',exact:true}).click()
  const review=page.getByRole('region',{name:'发送前核对'})
  await review.or(page.getByRole('alert')).first().waitFor()
  assert.equal(await page.getByRole('alert').count(),0)
  assert.ok((await review.innerText()).includes(desired))
  // 两处展示分别核实来源与本次覆盖，不能只根据状态栏的一句提示认定通过。
  assert.equal(await page.locator('.chip').count(),0)
  assert.equal(await page.getByLabel('本次引擎',{exact:true}).inputValue(),desired)
  await page.getByRole('button',{name:'关闭核对',exact:true}).click()
  return overlap
}

/** 仅在本次新库用第二连接写入同一聊天的新版本。核实原版本与目标归属后再写，不读任何其他目录。 */
async function competing({app,profile},write) {
  const file=join(profile,'bandi-p1.sqlite')
  assert.equal(realpathSync(file),join(realpathSync(profile),'bandi-p1.sqlite'))
  return app.evaluate(({app},{file,profile,question,elsewhere,write})=>{
    if (app.getPath('userData')!==profile) throw Error('测试目录异常')
    const info=process.getBuiltinModule('node:fs').lstatSync(file)
    if (!info.isFile() || info.nlink!==1) throw Error('测试文件异常')
    // 核对主会话仅有本轮的虚构问题。第二连接的更新模拟其他视图已经获得服务受理回执。
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const db=new DatabaseSync(file,{readOnly:!write})
    try {
      if (write) {
        const change=db.prepare("UPDATE chats SET body=?,revision=revision+1 WHERE title='主会话' AND body=? AND engine='Codex'")
        if (change.run(elsewhere,question).changes!==1) throw Error('测试草稿异常')
      }
      // 原稿不能被冲突后的本地编辑覆盖，反复核对也不允许创建任何问答尝试。
      return db.prepare("SELECT (SELECT count(*) FROM attempts) attempts,(SELECT count(*) FROM sources) refs,"+
        "(SELECT count(*) FROM chats WHERE title='主会话' AND body=?) kept").get(elsewhere)
    } finally {db.close()}
  },{file,profile,question,elsewhere,write})
}

/** 每档独立新建窗口、临时文件和数据库，核实同一视图的正常衔接与另一连接的真实冲突分别处理。 */
async function exercise(context,width) {
  const {app,page,root}=context
  await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,850),width)
  await page.waitForFunction(w=>innerWidth===w,width)
  const files=samples(root).slice(0,1)
  // 每个延迟跑两轮，交替使用两个目标，避免上一次的选择碰巧等于本次期望。
  let overlap=0
  for (let i=0;i<14;i++) {
    await prepareQuestion({app,page,question,files,locations:['第 3 段']})
    await page.getByRole('button',{name:'关闭核对',exact:true}).click()
    if (await changeDuringRemoval(page,i)) overlap++
  }
  // 不能让整组演练退化为严格串行。重新打开后还须从实际数据库恢复所选目标。
  assert.ok(overlap>0)
  await page.reload()
  const draft=page.getByRole('textbox',{name:'草稿'})
  assert.equal(await draft.inputValue(),question)
  assert.equal(await page.getByLabel('本次引擎',{exact:true}).inputValue(),'Codex')
  // 第二连接刚更新时，在当前页面修改文字。冲突须可见，当前未提交文字和数据库中的另一稿都应保留。
  const expected={attempts:0,refs:0,kept:1}
  assert.deepEqual(await competing(context,true),expected)
  await draft.fill(local)
  await page.getByRole('button',{name:'核对发送内容',exact:true}).click()
  // 只有版本冲突是预期结果。服务失联或普通缺证拦截均不能代替另一连接的冲突证明。
  await page.getByRole('alert').filter({hasText:'草稿版本已变化'}).waitFor()
  assert.equal(await draft.inputValue(),local)
  assert.deepEqual(await competing(context,false),expected)
  console.log(width+' 宽度 14 次交错核对通过，其中移除渲染前 '+overlap+' 次。跨连接冲突保留两稿，尝试 0。')
}

// 测试服务只使用本地模拟配置。始终停在核对，不点击实际发送。
for (const width of [1440,1280,1024])
  await withSendWindow({providerPath:'scripts/task-fixture.ts'},context=>exercise(context,width))

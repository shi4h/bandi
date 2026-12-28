import assert from 'node:assert/strict'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {recipient,trialHome} from './win-input.mjs'
import {prepare,deliver,states,totals} from './win-receipts.mjs'
import {inWindow,resize} from './win-window.mjs'

/** 只在原草稿框观测一轮合成。同步核对两份回报抵达瞬间的焦点、收件人和预编辑文字，绝不替换输入节点。 */
async function listen(draft,prefix) {
  return draft.evaluateHandle((input,prefix)=>{
    const audit={开始:0,结束:0,回报时:[],失焦:false,对象变化:false}
    const target=()=>document.querySelector('main h2')?.textContent==='主会话'&&
      document.querySelector('aside .details .row b')?.textContent==='资料 Bot'
    // 仅在最终结果检查焦点会漏掉中途离开又回来的情况，故同时观察控件和整窗失焦。
    const controller=new AbortController(),options={signal:controller.signal}
    input.addEventListener('compositionstart',()=>{audit.开始++},options)
    input.addEventListener('compositionend',()=>{audit.结束++},options)
    input.addEventListener('blur',()=>{audit.失焦=true},options)
    window.addEventListener('blur',()=>{audit.失焦=true},options)
    // 监听卡片更新可能造成的重挂，不依赖最终节点恰巧有相同文本。
    const observer=new MutationObserver(()=>{if(!input.isConnected||!target())audit.对象变化=true})
    observer.observe(document.body,{subtree:true,childList:true,characterData:true})
    const off=window.onQueueChange(()=>{
      const text=prefix+['lian','lianxi'][audit.回报时.length]
      // 只带出布尔量，预编辑拼写与草稿正文不写入记录。
      audit.回报时.push({合成中:audit.开始===1&&audit.结束===0,焦点:document.hasFocus()&&input===document.activeElement,
        对象:target(),预编辑:input.value===text,光标:input.selectionStart===text.length&&input.selectionEnd===text.length})
    })
    return ()=>{
      controller.abort()
      observer.disconnect()
      off()
      return audit
    }
  },prefix)
}

/** 在一次 Chromium 预编辑期间交错两份原项目回报。仅通过主窗的模拟队列核对焦点和原文。 */
async function composing(ui,prefix,shot) {
  const {app,page,field,primary}=ui
  const draft=field('草稿')
  const session=await page.context().newCDPSession(page)
  const trace=await listen(draft,prefix)
  const timings=[]
  try {
    // 第一段与延长后的拼写分别跨过一个项目回报，中间不允许主动聚焦、重新填入或强制刷新。
    for(const [index,text] of ['lian','lianxi'].entries()) {
      await session.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length})
      assert.equal(await draft.inputValue(),prefix+text)
      timings.push(await deliver(ui,index))
      // 除浏览器内部焦点外还要核对操作系统层面是原生主窗口持有焦点。
      assert.ok(await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).isFocused(),primary))
      assert.ok(await draft.evaluate(node=>node===document.activeElement&&document.hasFocus()))
      assert.equal(await draft.inputValue(),prefix+text)
      await recipient(page)
    }
    await shot()
    // 两次通知都已导致主工作卡更新，才允许提交最终汉字。输入法候选面板仍需真人另验。
    await session.send('Input.insertText',{text:'联系'})
    assert.equal(await draft.inputValue(),prefix+'联系')
    const audit=await trace.evaluate(stop=>stop())
    const received={合成中:true,焦点:true,对象:true,预编辑:true,光标:true}
    assert.deepEqual(audit,{开始:1,结束:1,回报时:[received,received],失焦:false,对象变化:false})
    return {事件核对:audit,模拟回报:timings}
  } finally {
    await trace.dispose()
    await session.detach()
  }
}

/** 整窗保存已核对的两条本机回报及未发送草稿。屏蔽缩写编号，禁止将本轮路径和随机样本写入证据。 */
async function capture({ui,width,output,label}) {
  const {page,root,tasks}=ui
  const body=await page.locator('body').innerText()
  if([root,...tasks.map(task=>task.marker)].some(value=>body.includes(value))||/[a-z]:[\\/]|bandi-org-/i.test(body))
    throw Error('预检页面含未遮罩的本机信息')
  // 本次两个项目必须都能从主会话核对；不裁剪当前输入框或另起页面补拍。
  const valid=await page.evaluate(width=>innerWidth===width&&innerHeight===900&&document.documentElement.scrollWidth<=width&&
    [...document.querySelectorAll('.feed,.top,.leadTask,.compose')].every(el=>el.scrollWidth<=el.clientWidth+1),width)
  assert.ok(valid)
  const name='双回报-'+label+'-'+width+'.png'
  await page.screenshot({path:join(output,name),scale:'css',mask:[page.locator('[data-task-id] span[title]')],maskColor:'#d9dbe6'})
  return name
}

/** 回报后使用换行与正反 Tab，核对草稿没有移到另一会话。只读回原内容，不用补填修复测试结果。 */
async function typing(ui,expected) {
  const {page,field}=ui
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Tab')
  assert.ok(await field('本次引擎').evaluate(node=>node===document.activeElement))
  // 回到草稿才输入最后一段，同时确认接收方和未发送状态。
  await page.keyboard.press('Shift+Tab')
  assert.ok(await field('草稿').evaluate(node=>node===document.activeElement))
  await page.keyboard.insertText('仅存草稿')
  assert.equal(await field('草稿').inputValue(),expected)
  await recipient(page)
  assert.ok(await button(page,'发送').isDisabled())
  await page.getByText('草稿已同步',{exact:true}).waitFor()
}

/** 在同一主窗切换两名收件人，核对草稿只留在主会话。切回后不重填，供退出重开时再次核对。 */
async function switchBack({page,click,field},expected) {
  await click('资料 Bot')
  await page.waitForFunction(()=>document.querySelector('main h2')?.textContent==='资料 Bot')
  assert.equal(await field('草稿').inputValue(),'')
  // 另一会话独立，切回主会话时两条回报和个人草稿不能互相覆盖。
  await click('主会话')
  await page.waitForFunction(()=>document.querySelector('main h2')?.textContent==='主会话')
  assert.equal(await field('草稿').inputValue(),expected)
}

/** 重开同一临时库后只读核对原稿。集成包须找到两个原编号，比较尝试、回执和额度，禁止靠同名卡补位。 */
async function restored(ui,{expected,tasks,result}) {
  if(tasks) {
    await resize(ui,result.宽度)
    await trialHome(ui,false)
    await states({page:ui.page,tasks},2)
    // 原事件与任务同时匹配才算恢复，不能把重开时重新调度得到的两次成功当成旧结果。
    const counts=await totals({page:ui.page,tasks})
    assert.deepEqual(counts,result.队列)
    assert.ok(await ui.field('草稿').inputValue()===expected,'重开后原会话草稿不符')
    return {重开队列:counts,原任务与额度不变:true}
  }
  // 旧双回报包仍按原来的未发稿回读核验，不替它声明具备恢复试验能力。
  await ui.field('草稿').waitFor()
  await recipient(ui.page)
  assert.equal(await ui.field('草稿').inputValue(),expected)
  return {}
}

/** 每档在给定隔离包中交错两份模拟回报与一次预编辑。以同库重开核对结果，只返回脱敏计数和截图名。 */
export async function verifyReceipts(pack,width,output) {
  const prefix='虚构草稿 '+width+'，'
  const expected=prefix+'联系\n仅存草稿'
  const trial=pack.trial===true
  let tasks
  const result=await inWindow(pack,async window=>{
    const ui=await prepare(window,width,trial)
    // 复查仅在驱动内存保留任务编号和预期标题，禁止把项目标记、任务号及页面句柄带出本次检查。
    if(trial)tasks=ui.tasks.map(({taskId,title})=>({taskId,title}))
    const {page,field}=ui
    // 输入路径与模拟回执严格分开，只让原队列回报更新任务卡。
    assert.equal(await field('草稿').inputValue(),'')
    await recipient(page)
    await page.keyboard.insertText(prefix)
    const shots=[]
    const shot=async()=>shots.push(await capture({ui,width,output,label:'预编辑'}))
    const events=await composing(ui,prefix,shot)
    await typing(ui,expected)
    // 卡片已经自动刷新后才读取队列快照。单次列表查询既不重放回执，也不调度新的工作。
    const counts=await totals(ui)
    shots.push(await capture({ui,width,output,label:'未发稿'}))
    assert.equal(ui.app.windows().length,1)
    await switchBack(ui,expected)
    // 由窗口事件和原主窗身份共同确认单窗，不能只核对侧栏切换之后还剩一扇。
    ui.checkWindows()
    return {宽度:width,高度:900,窗口数:1,队列:counts,...events,键盘往返和会话隔离:true,截图:shots}
  })
  // 加载新实例核对已经持久化的最终汉字，避免只验证旧渲染进程内存。
  const opened=await inWindow(pack,ui=>restored(ui,{expected,tasks,result}))
  const recovery=trial?{新库无旧稿与旧卡:true,重开队列:opened.重开队列,原任务与额度不变:opened.原任务与额度不变}:{}
  return {...result,重开保留未发稿:true,...recovery}
}

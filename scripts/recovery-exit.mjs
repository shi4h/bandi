import assert from 'node:assert/strict'
import {fixture} from './org-fixture.mjs'
import {attach,shot} from './auth-window.mjs'
import {witness,prior,snapshot} from './auth-proof.mjs'
import {button} from './home-check.mjs'
import {finishFiles} from './file-window.mjs'
import {start,marker,sample} from './file-terminal.mjs'

const text='虚构演示，不可带入退出提示'

/** 按 width 打开独立审批包，返回持有未保存编辑和活动终端的主窗。原生选择由脚本控制，任务与草稿走产品入口。 */
async function prepare(width){
  const ui=await attach(await fixture({approval:true,recovery:true,noGit:true,plugins:[witness()]}),width)
  const {page}=ui
  // 进入项目后若操作失败，调用方还没有收到窗口句柄，须在此收尾，避免把进程遗留到下一档。
  try{
    // 特意不保存这段文字，后续既要核对提示只含数量，也要核对取消后原文可继续编辑。
    await button(page.locator('nav.side'),'导出服务').click()
    const chat=page.getByRole('region',{name:'项目负责人对话'})
    await chat.getByLabel('消息草稿').fill(text)
    await chat.getByText('尚未保存',{exact:true}).waitFor()
    // 编辑留在原任期，切去文件页仍须纳入退出提示。只选择本次演练明确绑定的前端。
    await button(page,'文件与终端').click()
    await page.getByLabel('当前目录',{exact:true}).selectOption({label:'前端'})
    const dock=page.getByRole('region',{name:'手动终端'})
    await start({page,dock},'前端','recovery-one')
    return {...ui,dock}
  } catch(error){await finishFiles(ui);throw error}
}

/** 按 mode 请求标题栏关闭或系统退出。返回实际提示参数并取消，超时即失败，不能推断窗口自然关闭。 */
export async function cancel({app,profile},mode='single'){
  return app.evaluate(async({app,dialog,BrowserWindow},{profile,mode})=>{
    if (app.getPath('userData')!==profile) throw Error('窗口不属于本轮恢复试验')
    // 当前工作台是唯一退出对象，多开或换窗都应中止测试。
    const windows=BrowserWindow.getAllWindows()
    if(windows.length!==1)throw Error('本轮窗口数不符')
    const owner=windows[0]
    const original=dialog.showMessageBoxSync
    try{
      // 原生关闭事件先返回，工作清单随后才到。必须等实际弹框，避免过早恢复系统处理器。
      return await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('未收到退出影响清单')),11000)
        // 只观察同一窗的用户可见信息，不送入其他窗口、不接收原始工作和文件内容。
        dialog.showMessageBoxSync=(win,{message,detail,buttons,defaultId,cancelId})=>{
          clearTimeout(timer)
          // 归属错误也只允许取消。不能在报告串窗的同时让另一扇窗口继续退出。
          if (win!==owner) reject(Error('关闭了其他窗口'))
          else resolve({message,detail,buttons,defaultId,cancelId})
          return 0
        }
        // 应用整体退出不能先销毁原窗口，取消后必须保留工作台原编辑。
        if(mode==='all')app.quit()
        else owner.close()
      })
    } finally{
      // 超时或错窗也撤掉本次拦截。窗口仍存在但被禁用，同样不能视为取消后可继续工作。
      dialog.showMessageBoxSync=original
      if(windows.some(win=>win.isDestroyed()||!win.isEnabled()))throw Error('取消后原窗未恢复')
    }
  },{profile,mode})
}

// 系统退出与标题栏关闭都要核对工作、终端和未保存稿，取消后可继续原会话。
async function systemExit(ui,output){
  const {page}=ui
  await button(page,'返回项目').click()
  const all=await cancel(ui,'all')
  assert.deepEqual(all.buttons,['取消','结束终端并关闭'])
  // 只显示分类计数，不能带出稿件原文。
  assert.match(all.message,/1 个手动终端.*1 个任务回合.*1 项操作/)
  assert.match(all.detail,/主窗口未保存 · 项目草稿 1/)
  assert.ok(!all.detail.includes(text))
  const field=page.getByRole('region',{name:'项目负责人对话'}).getByLabel('消息草稿')
  assert.equal(await field.inputValue(),text)
  await shot(ui,output,'取消退出保留原稿')
  // 旧标记证明展开的是原会话，再用新输入确认进程仍可交互，避免只看到了缓存回放。
  await page.bringToFront()
  await button(page,'文件与终端').click()
  await button(page,'展开终端').click()
  await marker(page,'recovery-one')
  await sample(page,'recovery-two')
  return {系统退出:all,原稿保留:true,原终端仍可输入:true}
}

/** 由侧栏发起整个应用退出，只有一份完整提示时才允许关闭。重开本次原包核对未消费许可与原队列。 */
async function quit(ui,output){
  const {app,profile,page}=ui
  await button(page,'返回项目').click()
  await button(page,'退出应用').waitFor()
  await shot(ui,output,'主窗选择退出应用')
  // 只替换本轮应用的系统选择，保留真实侧栏入口和主进程退出流程。
  await app.evaluate(({app,dialog},profile)=>{
    if(app.getPath('userData')!==profile)throw Error('未能核实应用身份')
    let count=0
    // 仅放行本次工作台的一份确认，任何额外的离开决定均不得自动同意。
    dialog.showMessageBoxSync=(_owner,options)=>Number(++count===1&&options.title==='关闭工作空间'&&
      options.detail.includes('主窗口未保存')&&
      options.buttons[1]==='结束终端并关闭')
  },profile)
  // 在点击前监听应用关闭。必须等原进程完全退出才能重开同一试验包，避免把旧窗口当成恢复结果。
  const closed=app.waitForEvent('close',{timeout:13000})
  await button(page,'退出应用').click()
  await closed
  const next=await attach({...ui,app:await ui.reopen()},ui.width)
  try{
    // 重开只恢复有权进入的位置，不能把本人确认放弃的正文写回原项目。
    const chat=next.page.getByRole('region',{name:'项目负责人对话'})
    await chat.waitFor()
    assert.equal(await chat.getByLabel('消息草稿').inputValue(),'')
    assert.equal(next.app.windows().length,1)
    // 原申请要留下失效记录，避免把删除申请或重开后自动批准误判成撤销成功。
    const proof=await snapshot(next,prior,0,0)
    assert.equal(proof.动作.length,1)
    assert.equal(proof.动作[0].状态,'已失效')
    assert.equal(proof.允许,0)
    // 回到同一绑定目录后应只能新开终端。未选目录时看不到旧标签，不能证明原会话没有恢复。
    await button(next.page,'文件与终端').click()
    await next.page.getByLabel('当前目录',{exact:true}).selectOption({label:'前端'})
    await button(next.page,'打开终端').waitFor()
    assert.equal(await button(next.page,'展开终端').count(),0)
    assert.deepEqual(next.errors,[])
    return {实际重开:true,仅重开主窗:true,自动恢复终端:0,已放弃编辑未写入:true,原申请:proof}
  } finally{await finishFiles(next)}
}

/** 按 width 核对标题栏、系统及侧栏退出，返回提示、原任务与重开结果及 output 中的截图名。各影响须来自同一份原生提示。 */
export async function checkExit(width,output){
  const ui=await prepare(width)
  try{
    const prompt=await cancel(ui)
    assert.equal(prompt.cancelId,0)
    assert.equal(prompt.defaultId,0)
    // 归档前核对提示只给影响摘要，不得把未保存的对话或机器目录写进报告。
    const content=prompt.message+'\n'+prompt.detail
    assert.ok(!content.includes(text)&&!content.includes(ui.root))
    assert.match(content,/1 个手动终端/)
    assert.match(content,/1 个任务回合/)
    assert.match(content,/1 项操作/)
    assert.match(content,/项目草稿 1/)
    // 首次取消后记录原申请状态，与系统退出取消之后逐项比较，防止取消退出消耗审批或改写工作。
    await marker(ui.page,'recovery-one')
    const before=await snapshot(ui,prior,0,0)
    assert.equal(before.动作[0].状态,'待授权')
    const both=await systemExit(ui,output)
    assert.deepEqual(await snapshot(ui,prior,0,0),before)
    // 只有取消路径上的任务保持不变后，才进入明确确认退出与重开核验。
    const restart=await quit(ui,output)
    assert.deepEqual(ui.errors,[])
    return {宽度:width,高度:900,单窗取消:prompt,取消前后原任务:before,...both,重开:restart,截图:ui.files}
  } finally{await finishFiles(ui)}
}

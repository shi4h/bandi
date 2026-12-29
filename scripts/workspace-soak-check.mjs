import assert from 'node:assert/strict'
import {setTimeout as pause} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
import {button,resize,runAudit,screen} from './workspace-check-common.mjs'
import {backToChat,confirmItem,setupProjects,splitBatch,openRuns} from './workspace-flow-check.mjs'
import {observeWorkspace,resourceWindow} from './workspace-metrics-process.mjs'

const names=['青桐展会','橙花展会','月桥展会']
const text='尚待核对的本机展台安排'
const taskLinks=page=>page.locator('.agentAside .taskList .jobLink')
const rail=page=>page.locator('.agentAside')
const editor=page=>page.getByRole('textbox',{name:'草稿',exact:true})

/** 一次只确认三项本机分工，不核准任何执行。逐轮检查编号唯一，项目和总管都能看到同一张工作卡。 */
async function createRound(ui,index,items) {
  const batch=names.map(name=>({name,goal:name+'整理第'+String(index).padStart(2,'0')+'场展台说明',
    acceptance:'核对布置时间、展台颜色和人数'}))
  await splitBatch(ui,batch)
  for(const item of batch)await confirmItem(ui,item,batch)
  items.push(...batch)
  assert.equal(new Set(items.map(item=>item.id)).size,items.length)
  assert.equal(await taskLinks(ui.page).count(),items.length)
}

/** 用本轮原任务号来回切换。位置要对比同一张卡的相对高度，不以滚动条是否存在代替位置恢复。 */
async function switchPages(ui,rounds,items) {
  const {page,stage}=ui
  const samples=[]
  stage('多次切换原项目和主会话的原卡')
  for(let i=0;i<rounds;i++){
    const item=items[(i*7+3)%items.length]
    const task=page.locator('.agentAside [data-task-id="'+item.id+'"]')
    await task.evaluate(node=>node.scrollIntoView({block:'center'}))
    const relative=()=>task.evaluate(node=>node.getBoundingClientRect().top-node.closest('aside').getBoundingClientRect().top)
    const top=await relative()
    const scroll=await rail(page).evaluate(node=>node.scrollTop)
    // 只从实际卡片进入，不能借 IPC 强行切换、注入状态或通过重开窗口清空累积资源。
    const start=performance.now()
    await task.click()
    await page.locator('main [data-task-id="'+item.id+'"]').waitFor()
    // 任务入口落在原卡和右侧任务详情。负责人对话属于另一个入口，不能把两种联系人混为一谈。
    await page.locator('aside.right .details h3').filter({hasText:item.goal}).waitFor()
    await backToChat(page)
    await task.waitFor()
    await page.locator('main.agentDesk').getByRole('heading',{name:'主会话',exact:true}).waitFor()
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))
    const delta=Math.abs(await relative()-top)
    const duration=performance.now()-start
    assert.equal(await editor(page).inputValue(),text)
    samples.push({原位置已滚动:scroll>0,偏差像素:delta,往返毫秒:Math.round(duration)})
    // 每隔几轮检查完整队列、空审批状态和设置重进，避免只重复一个页面。
    if(i%3===0){
      const queue=await openRuns(page)
      await queue.locator('[data-queue-task]').first().waitFor()
      assert.equal(await queue.locator('[data-queue-task]').count(),items.length)
      await button(queue,'关闭执行队列').click()
      await button(page,'设置').click()
      const panel=page.getByRole('dialog',{name:'AI 引擎设置'})
      await button(panel,'完成').click()
      await panel.waitFor({state:'hidden'})
    }
  }
  return samples
}

/** 将同一批计数分段汇总。观察最小、中位和最大值及间隔缺口，不以单一结束帧断言没有内存泄漏。 */
function grouped(sample,periods) {
  return periods.map(({label,start,end})=>{
    const stats=resourceWindow(sample,[start,end],0)
    return {阶段:label,持续毫秒:Math.round(end-start),完整间隔:stats.完整间隔,不完整:stats.不完整间隔,
      意外子进程:stats.客户端根数不符,异常:stats.采集异常,统计:stats.统计}
  })
}

/** 长时保稿与滚动位置只测本人主会话路径。实装用二十分钟驻留，开发预检只跑短版，两者分开标注。 */
export async function checkWorkspaceSoak(w,installed) {
  const items=[],periods=[]
  let probe
  try{
    await w.run(async ui=>{
      const {report,page,app,stage}=ui
      assert.ok(!report.允许真实发送&&!!report.原件===installed)
      await setupProjects(ui,names)
      await resize(ui,1280)
      const now=()=>Math.round(performance.now())
      probe=await observeWorkspace(app,now,1000)
      let at=now()
      const mark=label=>{const end=now();periods.push({label,start:at,end});at=end}
      try{
        await pause(5100)
        mark('新库三个空项目')
        for(let i=1;i<=8;i++)await createRound(ui,i,items)
        await editor(page).fill(text)
        await page.getByText('草稿已同步',{exact:true}).waitFor()
        mark('连续确认二十四项工作')
        const visits=await switchPages(ui,18,items)
        mark('第一批往返')
        stage('驻留并保留主会话原稿')
        // 全程在同一个 Electron、服务和主窗中采样，不接入客户端。后台失联或闪退立即停止观测。
        const signal=new AbortController()
        page.once('close',()=>signal.abort())
        for(let i=1;i<=4;i++){
          await pause(installed?300000:5200,undefined,{signal:signal.signal})
          assert.equal(await editor(page).inputValue(),text)
          assert.equal(await taskLinks(page).count(),items.length)
          mark('驻留第'+i+'段')
          stage('驻留完成第'+i+'段')
        }
        visits.push(...await switchPages(ui,12,items))
        mark('第二批往返')
        report.切换={任务:items.length,往返:visits.length,滚动过:visits.filter(row=>row.原位置已滚动).length,
          偏差超过两像素:visits.filter(row=>row.偏差像素>2).length,最大偏差:Math.max(...visits.map(row=>row.偏差像素)),
          往返最慢毫秒:Math.max(...visits.map(row=>row.往返毫秒)),保稿:true}
        report.回执=await runAudit(ui)
        assert.ok(!report.回执.预留数&&!report.回执.尝试数&&!report.回执.记录数)
      }catch(error){console.log(await screen(page));throw error}
      finally{report.分段=grouped(await probe.stop(false),periods)}
    })
  }finally{if(probe)w.report.退出=await probe.closed()}
  await w.run(async ui=>{
    await backToChat(ui.page)
    await resize(ui,1280)
    await taskLinks(ui.page).nth(items.length-1).waitFor()
    const ids=await taskLinks(ui.page).evaluateAll(rows=>rows.map(row=>row.dataset.taskId))
    assert.deepEqual(ids.sort(),items.map(row=>row.id).sort())
    assert.equal(await editor(ui.page).inputValue(),text)
    assert.deepEqual(await runAudit(ui),ui.report.回执)
    ui.report.冷启原稿原号一致=true
  })
}

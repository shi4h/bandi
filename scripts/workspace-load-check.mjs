import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {button,chooseEngine,resize,runAudit} from './workspace-check-common.mjs'
import {setupProjects,splitBatch,confirmItem,openRuns,reviewText} from './workspace-flow-check.mjs'
import {workspaceMetrics} from './workspace-metrics.mjs'

// 新四路与中断批次没有重合的项目或题面。每一份都只发给用户在独立步骤核过的收件人。
const samples=['雪山花市','春江花市','白帆花市','云杉花市']
const notes=['上午陈列五盆紫花','午后清点九张黄卡','星期四摆放七把蓝伞','周日挂好八盏红灯']
const rule='仅输出一句不超过 24 字的中文通知，保留时间、颜色与数量，不要调用工具。'
const editor=page=>page.getByRole('textbox',{name:'草稿',exact:true})

/** 不从用户库、真实仓库或历史对话取输入。多个任务题型相同，数字、地点和短语不同，便于复核回报归属。 */
function requests(count){
  if(count===1)return [{name:'青桐展会',goal:'青桐展会整理布置通知',input:'上午摆放三张蓝桌',acceptance:rule,engine:'Codex'}]
  return samples.slice(0,count).map((name,index)=>({name,goal:name+'整理布置通知',input:notes[index],
    acceptance:rule,engine:index<2?'Antigravity':'Codex'}))
}

/** 发出之前严格核对工作台生成的全部可见输入，不从本机取附件。多路时保证每个项目仅可领取自己的一次。 */
function exactInput(item){
  return ['只根据本次文字和资料完成这一步。不得调用工具、执行命令、访问其他资料或把计划写成已完成。',
    '目标\n'+item.goal,'验收条件\n'+item.acceptance,'本步 · 项目跟进 · '+item.goal,item.input].join('\n\n')
}

/** 此函数只交回一次核对，不能在等待名额、失败、中断或工具请求出现后复试。预留和实际投递分列。 */
export async function approveText(ui,queue,task,capacity){
  const detail=queue.locator('.queueDetails')
  const limit=detail.getByLabel('本任务调用额度')
  const slots=detail.getByLabel('本机并发名额',{exact:true})
  if(await slots.count())await slots.fill(String(capacity))
  // 仅离线在途补充需要两次，首版和补版均在同一张卡，后者不得在界面重新设置额度。
  if(task.calls||task.revised)assert.ok(!ui.report.原件&&ui.report.客户端.Codex==='1.0.0')
  if(task.revised){
    assert.equal(await limit.count(),0)
    await detail.getByText('本任务剩余 1 次。',{exact:true}).waitFor()
  }else await limit.fill(task.calls===2?'2':'1')
  const armed=await queue.locator('.queueItem[data-selected=true]').count()
  assert.equal(armed,1)
  assert.equal(await queue.locator('.queueCard:has(.queueItem[data-selected=true])').getAttribute('data-queue-task'),task.id)
  // 记录落到独立的测试根，避免脚本重新连接后无从判断到底点过哪个许可。界面仍按原编号处理自己的防重。
  assert.ok(/^[a-z0-9_-]{1,100}$/i.test(task.id))
  writeFileSync(join(ui.root,'approved-'+task.id+(task.revised?'-v2':'')),new Date().toISOString(),{flag:'wx'})
  const buttonConfirm=button(detail,'确认并加入队列')
  await buttonConfirm.click()
  await buttonConfirm.waitFor({state:'hidden'})
  ui.report.确认数=(ui.report.确认数??0)+1
}

/** 单个独立窗口只处理已确定的一档，真实投递只在同版实装检查时开启。结束前还要与原任务的终态相互核对。 */
async function dispatch(ui,items,m){
  const {page,stage}=ui
  stage('分路核对无目录只读输入')
  const queue=await openRuns(page)
  for(const task of items){
    const text=await reviewText(queue,task,items)
    assert.ok(text===exactInput(task))
    await approveText(ui,queue,task,items.length)
    // 新四路先核对冷启较慢的两路，再核对两路短答，争取完整共同窗口，实际交集由回执计算。
    if(items.length===4&&task===items[1]&&items[0].engine===items[1].engine){
      ui.report.首两路=await waitSubmitted(m,2)
    }
  }
  await button(queue,'关闭执行队列').click()
  await queue.waitFor({state:'hidden'})
  assert.equal(await editor(page).inputValue(),'')
}

/** 短暂等本地投递时点。实测脚本不能因只读取样失败而关闭仍在执行的窗口。 */
async function waitSubmitted(m,count) {
  const end=performance.now()+30000
  let state=await m.live()
  while(state.submitted<count&&!state.ended&&performance.now()<end) {
    await pause(90)
    state=await m.live()
  }
  return state
}

/** 已点击过的许可必须在原窗等待终态。仅检查原卡，不关闭工作、重发或自动作答。 */
async function settleCards(page,items) {
  if(!items.length)return
  await page.waitForFunction(ids=>ids.every(id=>{
    const status=document.querySelector('.taskList .jobLink[data-task-id="'+id+'"]')?.dataset.taskStatus
    return ['待核对回报','已失败','等待处理','已停止','待核实'].includes(status)
  }),items.map(item=>item.id),{timeout:190000})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))
}

/** 仅统计明确投递且已在本次原卡结束的样本。失败和待核实也及时停表，不能将首响延迟填作零。 */
async function measure(ui,items,m){
  const {page,stage,report}=ui
  try{
    if(items.length){
      await dispatch(ui,items,m)
      stage('等待一次真实投递窗口')
      report.输入前=await waitSubmitted(m,items.length)
    }
    stage('记录合成中文输入与草稿同步')
    await m.typing()
  }finally{
    // 旧观测器在 SQLite 临时日志变动时会直接退出，已领号的任务也随之中断。先等已确认的各项回查，再上报故障。
    await settleCards(page,items.slice(0,report.确认数??0))
  }
}

/** 审计后回读每份回报的时间、数量与颜色。只保存布尔结果，无答复原文、隐藏上下文或客户端身份。 */
async function verifyEnd(ui,items){
  const {page,report,stage}=ui
  stage('逐项检查本地回执与回答归属')
  const audit=report.回执
  assert.ok(audit.尝试数===items.length&&audit.预留数===items.length&&audit.记录数===items.length&&!audit.在途)
  assert.ok(audit.回合.every(row=>row.终态==='done'&&row.投递&&row.受理&&row.结束&&!row.审批.length))
  if(!items.length)return
  const queue=await openRuns(page)
  const keys=items.length===1?[['上午','蓝','桌',/[三3]/u]]:[
    ['上午','紫','花',/[五5]/u],['午后|下午','黄','卡',/[九9]/u],['周四|星期四|礼拜四','蓝','伞',/[七7]/u],
    ['周日|周天|星期日|星期天|礼拜日|礼拜天','红','灯',/[八8]/u]]
  report.回报=[]
  for(const [index,item] of items.entries()){
    const card=queue.locator('[data-queue-task="'+item.id+'"]')
    await card.locator('[data-state="已完成"]').waitFor()
    await card.locator('.queueButtons button').filter({hasText:/回报|执行记录|查看答复/}).first().click()
    const answer=await queue.getByLabel('本步回报').first().innerText()
    const matches=keys[index].every(value=>new RegExp(value).test(answer))
    const isolated=items.every((other,i)=>i===index||!answer.includes(other.name)&&!answer.includes(other.input))
    report.回报.push({引擎:item.engine,四要素:matches,仅本项目:isolated,长度:Array.from(answer).length})
    await button(queue,'返回队列').click()
  }
  await button(queue,'关闭执行队列').click()
  assert.ok(report.回报.every(row=>row.仅本项目))
}

/** 真实单档必须同时有安装树、受控调度入口和人工指定的任务数。离线替身只能出现在开发测试进程。 */
export async function checkWorkspaceLoad(w,count,{send=false,offline=false}={}){
  assert.ok([0,1,4].includes(count)&&!(send&&offline))
  const items=requests(count)
  let metrics
  try{
    await w.run(async ui=>{
      const {page,report}=ui
      if(offline)assert.ok(!report.原件&&report.方式.startsWith('临时开发构建'))
      if(send)assert.ok(report.原件?.安装包&&report.允许真实发送===true)
      if(count)await setupProjects(ui,items.map(item=>item.name))
      else await chooseEngine(ui)
      await resize(ui,1280)
      if(offline)assert.deepEqual(report.客户端,{Codex:'1.0.0',Antigravity:'1.0.0'})
      if(count){
        await splitBatch(ui,items)
        for(const item of items)await confirmItem(ui,item,items)
        // 离线预检不允许以真实客户端发送，也不能把通过核对页写成收费性能实测。
        if(!send&&!offline){
          const queue=await openRuns(page)
          for(const item of items){
            assert.ok(await reviewText(queue,item,items)===exactInput(item))
            await button(queue,'返回队列').click()
          }
          await button(queue,'关闭执行队列').click()
          report.回执=await runAudit(ui)
          assert.equal(report.回执.尝试数,0)
          report.预览=count
          return
        }
      }
      assert.equal(await editor(page).inputValue(),'')
      metrics=await workspaceMetrics(ui,{tasks:items.map(item=>item.id)})
      try{await measure(ui,items,metrics)}
      finally{
        report.测量=await metrics.stop()
        report.回执=await runAudit(ui)
      }
      await verifyEnd(ui,items)
    })
  }finally{
    // 窗口关闭后复查同一批进程的内核句柄。即使负载检查失败，也不遗漏残留核查。
    if(metrics)w.report.退出=await metrics.closed()
  }
}

/** 仅用于模拟管道，保持正在拼写的短词直到四张原卡收到终态。此处故意延长预编辑，不与性能六字读回混算。 */
async function holdComposition(ui,items){
  const {page,report,stage}=ui
  const field=editor(page),session=await page.context().newCDPSession(page)
  await field.focus()
  const before=await runAudit(ui)
  assert.equal(before.在途,4)
  assert.ok(before.回合.every(row=>row.投递&&!row.结束))
  stage('合成预编辑覆盖四张原卡的终态回报')
  // 监听原来获得焦点的那个输入框。换节点、失焦、提前结束组合或选区跳动均须单列失败。
  const probe=await field.evaluateHandle(node=>{
    const stats={开始:0,结束:0,失焦:0,换节点:false,不一致:0,次数:0}
    const start=()=>stats.开始++,end=()=>stats.结束++,blur=()=>stats.失焦++
    node.addEventListener('compositionstart',start)
    node.addEventListener('compositionend',end)
    node.addEventListener('blur',blur)
    // 只记录计数，不记录原文、系统选择或按键。首次进入预编辑后每帧检查原节点。
    let active=true
    function inspect(){
      if(!active)return
      if(!node.isConnected)stats.换节点=true
      if(stats.开始&&!stats.结束){
        stats.次数++
        if(document.activeElement!==node||!document.hasFocus()||node.value!=='hedui'||
          node.selectionStart!==5||node.selectionEnd!==5)stats.不一致++
      }
      requestAnimationFrame(inspect)
    }
    inspect()
    return ()=>{
      active=false
      node.removeEventListener('compositionstart',start)
      node.removeEventListener('compositionend',end)
      node.removeEventListener('blur',blur)
      return stats
    }
  })
  try{
    await session.send('Input.imeSetComposition',{text:'hedui',selectionStart:5,selectionEnd:5})
    assert.equal(await field.inputValue(),'hedui')
    // 必须实际看见四份原任务均已更新，然后才允许提交一次选词。回报期间的拼音不得被已保存空稿替换。
    await settleCards(page,items)
    assert.equal(await field.inputValue(),'hedui')
    await session.send('Input.insertText',{text:'核对'})
    await page.getByText('草稿已同步',{exact:true}).waitFor()
    assert.equal(await field.inputValue(),'核对')
  }finally{
    report.预编辑=await probe.evaluate(stop=>stop())
    await probe.dispose()
    await session.detach()
  }
  const s=report.预编辑
  assert.ok(s.开始===1&&s.结束===1&&!s.失焦&&!s.换节点&&!s.不一致&&s.次数>0)
}

/** 用独立开发样本同时检查四次回报和未定稿中文。禁止安装包或真实客户端参与，重开后核对最终选词仅有一份。 */
export async function checkOfflineComposition(w){
  const items=requests(4)
  await w.run(async ui=>{
    const {page,report}=ui
    assert.ok(!report.原件&&!report.允许真实发送&&report.方式.startsWith('临时开发构建'))
    await setupProjects(ui,items.map(item=>item.name))
    assert.deepEqual(report.客户端,{Codex:'1.0.0',Antigravity:'1.0.0'})
    await resize(ui,1280)
    await splitBatch(ui,items)
    for(const item of items)await confirmItem(ui,item,items)
    // 与普通负载同一投递入口。只用脱敏回执定位重合区间，不能以定时器到点认定原卡已收到文字。
    const live=async()=>{
      const rows=(await runAudit(ui)).回合
      return {submitted:rows.filter(row=>row.投递).length,ended:rows.filter(row=>row.结束).length}
    }
    await dispatch(ui,items,{live})
    await waitSubmitted({live},items.length)
    await holdComposition(ui,items)
    report.回执=await runAudit(ui)
    await verifyEnd(ui,items)
  })
  await w.run(async ui=>{
    assert.equal(await editor(ui.page).inputValue(),'核对')
    assert.deepEqual(await runAudit(ui),ui.report.回执)
    ui.report.冷启选词一致=true
  })
}

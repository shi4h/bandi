import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'
import {button,recorder,rows,narrow,reference,sameLocation,facts} from './home-check.mjs'

const output=resolve('docs/evidence/p2-home')
const preview=process.argv.includes('--preview')
const label='订单翻页后保留上次选择的日期'

/** 名额和实际调用是两件事。预览只设置名额，三项均停在等待额度，不模拟启动或回执。 */
async function prepare(page){
  const observations=await seedQueue(page)
  // 末项的清稿仍可能正在自动保存。观察整个关闭队列到进入总览的时间段，不能靠延迟点击绕过导航短暂禁用。
  await page.evaluate(()=>{
    const home=document.querySelector('.workspaceNav [aria-label="工作总览"]')
    if(!home||home.disabled)throw Error('未获得主窗总览入口')
    window.homeInterruptions=0
    const watch=new MutationObserver(records=>{window.homeInterruptions+=records.length})
    watch.observe(home,{attributes:true,attributeFilter:['disabled']})
  })
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await button(page,'执行队列').click()
  await panel.getByLabel('并发名额',{exact:true}).fill('2')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  if(preview){
    await button(panel,'关闭执行队列').click()
    await button(page,'工作总览').click()
    await rows(page,3)
  }
  return {panel,observations}
}

/** 首任务只给一次可用额度。第二回合等待前序，再由前序成功回执引出额度不足，其他任务不能抢占。 */
async function exhaust({page,panel,observations}){
  const card=panel.locator('[data-queue-task="'+observations[0].taskId+'"]')
  const first=card.locator('[data-queue-item]').first()
  await card.getByLabel('追加调用数').fill('1')
  await button(card,'追加额度').click()
  await card.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  await button(panel,'调度就绪项').click()
  await first.getByText('执行中',{exact:true}).waitFor()
  const began=new Date().toISOString()
  await button(first,'下一条').click()
  await panel.getByLabel('下一条内容').fill('核对登录页的空输入')
  await button(panel,'加入队列').click()
  const next=card.locator('[data-queue-item]').nth(1)
  await next.getByText('等待前序',{exact:true}).waitFor()
  await button(first,'模拟完成').click()
  await next.getByText('等待额度',{exact:true}).waitFor()
  const blocked=new Date().toISOString()
  const itemId=await next.getAttribute('data-queue-item')
  await button(panel,'关闭执行队列').click()
  await button(page,'工作总览').click()
  return {began,blocked,itemId}
}

/** 原项必须精确定位同一队列的第二回合。增加额度后回到同组和同一筛选，服务不得顺带启动。 */
async function budget(ui){
  const {page,shot,panel,context}=ui
  const {began,blocked,itemId}=await exhaust(ui)
  const all=await rows(page,3)
  assert.equal(await page.evaluate(()=>window.homeInterruptions),0)
  assert.deepEqual(await all.locator('.pill').allTextContents(),Array(3).fill('等待额度'))
  const row=await narrow(page,'A 商城','budget','小林')
  assert.match(await row.innerText(),/可用调用次数不足.*[\s\S]*已用 1 \/ 1 次，预留 0 次，剩余 0 次/)
  const ref=await reference(row)
  const original=await sameLocation(page,ref,'live')
  assert.equal(original.target.itemId,itemId)
  await shot('额度保留进度')
  await button(row,'查看原项').click()
  const target=panel.locator('[data-queue-item="'+itemId+'"]')
  await target.getByText('等待额度',{exact:true}).waitFor()
  assert.ok(await target.evaluate(el=>el===document.activeElement))
  assert.equal(await panel.locator('[data-queue-task]').count(),1)
  await shot('原队列第二回合')
  await panel.getByLabel('追加调用数').fill('1')
  await button(panel,'追加额度').click()
  await target.getByText('等待调度',{exact:true}).waitFor()
  await panel.getByText('已用 1 / 2 次　预留 0 次',{exact:true}).waitFor()
  await button(panel,'关闭执行队列').click()
  await button(page,'返回总览').click()
  await rows(page,0)
  assert.equal(await page.getByLabel('事项类型').inputValue(),'budget')
  assert.equal(await page.getByLabel('工作范围').locator('option:checked').innerText(),'A 商城')
  assert.equal(await page.getByLabel('Bot',{exact:true}).locator('option:checked').innerText(),'小林')
  const done=await sameLocation(page,ref,'closed')
  assert.match(done.reason,/已追加/)
  const result=await facts(context)
  assert.equal(result.原尝试总数,1)
  await shot('返回原筛选')
  return {观察到启动:began,观察到额度不足:blocked,定位:'第二回合',原进度:'已用 1 / 1，剩余 0',追加后:'已用 1 / 2，等待调度',
    返回筛选:['A 商城','小林','等待额度'],两次回查:done.reason,...result}
}

/** 从主会话登记一次订单补充。只记录影响步骤，不在这一操作中确认或再次调度。 */
async function record({page,editor,card}){
  await button(page,'主会话').click()
  await button(card,'回复任务').click()
  await page.getByLabel('追加草稿').fill(label)
  await button(page,'选择影响步骤').click()
  await editor.getByLabel('影响步骤1').check()
  await button(editor,'记录补充').click()
  await editor.getByText(/补充已在本机登记/).waitFor()
  await button(editor,'关闭任务分工').click()
  const pending=page.locator('[data-plan-draft]').filter({hasText:'补充已记录'})
  await pending.waitFor()
  return pending.getAttribute('data-plan-draft')
}

/** 三个入口实际打开原草案，比较本地登记回执和原引用。不能用名称相同替代决定身份相同。 */
async function revisit({page,editor,shot},draftId,entry){
  const draft=page.locator('[data-plan-draft="'+draftId+'"]')
  await button(draft,'打开草案').click()
  await button(editor,'查看历史').click()
  await editor.getByText('已记录，等待接收 · 第 1 版',{exact:true}).waitFor()
  const receipt=editor.getByText('主会话 · '+label,{exact:false}).first()
  await receipt.scrollIntoViewIfNeeded()
  await shot(entry+'回执')
  await button(editor,'返回草案').click()
  await button(editor,'关闭任务分工').click()
  return page.evaluate(async draftId=>{
    const reply=await window.organization({op:'inbox',requestId:crypto.randomUUID(),
      command:{kind:'list',filter:{group:'pending'}}})
    const items=reply.inbox.view.items.filter(row=>row.scopeName==='B 订单')
    if(items.length!==1||items[0].anchor?.id!==draftId)throw Error('同一份补充出现多条待办或原草案不一致')
    const {key,stamp,reason}=items[0]
    return {key,stamp,reason}
  },draftId)
}

/** 比较三个入口后，从用户保留的总览筛选跳转到订单原单，核对同一个版本才允许发布。 */
async function confirm(ui){
  const {page,card,editor,shot,context}=ui
  const draftId=await record(ui)
  const hub=await revisit(ui,draftId,'主会话')
  await button(page,'B 订单').click()
  const project=await revisit(ui,draftId,'项目会话')
  await button(page,'主会话').click()
  await button(card,'查看任务').click()
  const detail=await revisit(ui,draftId,'任务详情')
  assert.deepEqual(project,hub)
  assert.deepEqual(detail,hub)
  await button(page,'工作总览').click()
  await button(page,'清除筛选').click()
  const row=await narrow(page,'B 订单','dispatch','小谭')
  const ref=await reference(row)
  assert.deepEqual(ref,{key:hub.key,stamp:hub.stamp})
  const before=await facts(context)
  assert.equal(before.补充记录.length,1)
  assert.equal(before.分工版数,3)
  assert.equal((await sameLocation(page,ref,'live')).target.draftId,draftId)
  await shot('原补充仅一项')
  await button(page,'查看下一项').click()
  await editor.getByText(/补充已在本机登记/).waitFor()
  await button(editor,'核对分工').click()
  await button(editor,'确认变更').click()
  await editor.waitFor({state:'hidden'})
  await button(page,'返回总览').click()
  await rows(page,0)
  const closed=await sameLocation(page,ref,'closed')
  assert.equal(closed.reason,'该补充已纳入 v2。')
  const after=await facts(context)
  assert.equal(after.分工版数,4)
  assert.equal(after.原尝试总数,1)
  assert.deepEqual(after.补充记录.map(r=>r.label),['已记录，等待接收','已纳入计划'])
  return {入口:['主会话','项目会话','任务详情'],同一原草案:true,同一待办及印记:true,原因:hub.reason,
    三处回查后:before,确认且两次回查后:after,原补充结果:closed.reason}
}

/** 每档固定到本轮独立测试包。手动模式禁止打开任意真实目录，关闭后不重开、不复用用户数据。 */
async function run(width){
  const context=await fixture({queue:true})
  const {app,profile,folder}=context
  const errors=[]
  try{
    await app.evaluate(({app,dialog,BrowserWindow},{profile,folder,width})=>{
      if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('演练目录不匹配')
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
      BrowserWindow.getAllWindows()[0].setContentSize(width,900)
    },{profile,folder,width})
    const page=await app.firstWindow()
    page.on('pageerror',error=>errors.push(error.message))
    page.setDefaultTimeout(6500)
    const setup=await prepare(page)
    if(preview){
      const result=await facts(context)
      assert.equal(result.原尝试总数,0)
      assert.deepEqual(errors,[])
      console.log('已打开本次虚构工作总览，三项等待额度，尚未启动。')
      if(!process.argv.includes('--check-preview'))await app.waitForEvent('close',{timeout:0})
      return
    }
    const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
    const card=page.locator('[data-task-id="'+setup.observations[1].taskId+'"]')
    const ui={context,page,editor,card,...setup,...recorder(page,width,output)}
    const quota=await budget(ui)
    const supplement=await confirm(ui)
    assert.deepEqual(errors,[])
    assert.equal(app.windows().length,1)
    return {宽度:width,高度:900,模式:'新建虚构库，本机模拟回执',主窗口数:1,等待额度:quota,补充:supplement,截图:ui.files}
  }finally{
    // 自动检查或断言失败可能发生在最后一次草稿同步前。只允许关闭本轮包，手动预览仍使用正常的退出保护。
    if(app.windows().length){
      await app.evaluate(({app,dialog},{profile,folder})=>{
        if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('演练目录已改变')
        dialog.showMessageBoxSync=()=>1
      },{profile,folder})
      await app.close()
    }
  }
}

if(preview)await run(1280)
else{
  mkdirSync(output,{recursive:true})
  const results=[]
  for(const width of [1440,1280,1024]){
    results.push(await run(width))
    console.log('HOME-01 额度与三入口核验通过',width)
  }
  writeFileSync(join(output,'核验结果.json'),JSON.stringify(results,null,2)+'\n')
}

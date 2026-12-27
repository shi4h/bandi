import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'
import {observePlan} from './plan-observe.mjs'
import {button,narrow,recorder,reference,rows,sameLocation} from './home-check.mjs'

const output=resolve('docs/evidence/p2-home')
const selected=['A 商城','小林','待授权']

/** 从本轮隔离库独立核验首步身份、待批标记和尝试数。原编号仅作内存比对，不能写进验收记录。 */
async function source({app,folder,profile},taskId){
  return app.evaluate(({app},{folder,profile,taskId})=>{
    if(app.getAppPath()!==folder||app.getPath('userData')!==profile)throw Error('隔离窗口不匹配')
    const {join}=process.getBuiltinModule('node:path')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const db=new (load('node:sqlite').DatabaseSync)(join(profile,'bandi-p2.sqlite'),{readOnly:true})
    try{
      // 只认可商城的首个独立任务。即使标题相同，也不能用别的项目、已失效标记或其他版本证明定位正确。
      const result=db.prepare(`SELECT w.id AS stepId,q.scope AS scopeId FROM org_work w
        JOIN queue_items q ON q.scope=w.scope AND q.step=w.id JOIN org_scopes s ON s.id=w.scope
        WHERE s.name='A 商城' AND q.taskId=? AND w.active=1 AND w.expired=0 AND w.hasAttempt=0
          AND w.state='waiting' AND w.approvalId='模拟登录待批' AND q.state='queued'`).all(taskId)
      if(result.length!==1)throw Error('商城原申请已经变化')
      // 分工确认已登记三个队列项。单看问答尝试为零，无法排除本机模拟执行端曾经启动。
      const queued=db.prepare('SELECT count(*) AS n FROM queue_items').get().n
      const attempts=db.prepare('SELECT count(*) AS n FROM queue_attempts').get().n
      if(queued!==3||attempts!==0)throw Error('定位改变了排队或执行状态')
      return {...result[0],queued,attempts}
    }finally{db.close()}
  },{folder,profile,taskId})
}

/** 重读服务当前决定与未读提醒。这里不发送已读命令，只有界面实际显示同一行才能消除未读提醒。 */
async function pending(page){
  return page.evaluate(async()=>{
    const requestId=crypto.randomUUID()
    const reply=await window.organization({op:'inbox',requestId,command:{kind:'list',filter:{group:'pending'}}})
    const view=reply.inbox?.view
    if(reply.requestId!==requestId||view?.pending!==1||view.total!==1)throw Error('待办数量或回执不符')
    // 两份未申请的任务只等待名额，不可各增一项待授权。核对通知依据与原申请的同一有效印记。
    const {key,stamp,kind}=view.items[0]
    if(kind!=='approval'||view.notices.some(item=>item.key!==key||item.stamp!==stamp))throw Error('申请与提醒不一致')
    return {ref:{key,stamp},unread:view.notices.length}
  })
}

/** 只查可见行和筛选控件，不靠标题猜任务。已读后仍保留一份有效决定，重复刷新不能重发提醒或自动开窗。 */
async function visible(page,ref){
  const line=await rows(page,1)
  const filters=await page.locator('.inboxControls select option:checked').allTextContents()
  assert.deepEqual(filters,selected)
  assert.deepEqual(await reference(line),ref)
  assert.equal(await button(page,'工作总览').locator('.pill').innerText(),'1')
  // 服务和角标都须已读。过滤掉别的行或仅在当前组件隐藏提醒都不足以证明已消音。
  await page.locator('.navBell[data-unread="false"]').waitFor()
  assert.deepEqual(await pending(page),{ref,unread:0})
  assert.equal(await page.locator('dialog[open],[role="alertdialog"],[role="alert"]').count(),0)
  return line
}

/** 只从工作卡的原步骤观察焦点，排除同编号的相关工作列表。右栏与主栏都不能附带其他范围的正文。 */
async function focused({page,tasks,original,shot},entry){
  const card=page.locator('[data-task-id="'+tasks[0].taskId+'"]')
  const step=card.locator('.taskSteps [data-work-id="'+original.stepId+'"]')
  await step.getByText(/操作申请人.*小林.*待授权/).waitFor()
  assert.equal(await step.locator('b').innerText(),tasks[0].title)
  // DOM 中存在原项不能证明用户看得到。确认焦点和步骤中点同时位于当前工作卡。
  assert.ok(await step.evaluate(node=>{
    const box=node.getBoundingClientRect()
    return document.activeElement===node&&node.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
  }))
  // 任务详情不回落到默认负责人，不把“联系”或“撤回”当成同意授权。
  assert.equal(await page.locator('[data-task-id]').count(),1)
  assert.equal(await page.getByLabel('消息草稿',{exact:true}).count(),0)
  assert.equal(await page.getByRole('region',{name:'项目负责人对话'}).count(),0)
  assert.equal(await page.getByRole('button',{name:/批准|同意|允许|授权|拒绝/}).count(),0)
  assert.equal(await step.locator('button,a,input').count(),0)
  // 左栏仍可列其他项目名称。只在任务区域与详情内核对没有其他项目的要求、验收条件和样本标记。
  const bodies=(await page.locator('main,aside,dialog[aria-label="任务详情"]').allTextContents()).join('')
  for(const task of tasks.slice(1)){
    for(const text of [task.title,task.acceptance,task.marker])assert.ok(!bodies.includes(text))
  }
  assert.equal(await page.locator('dialog[open],[role="alert"]').count(),0)
  await shot(entry)
  return {入口:entry,原步骤聚焦:true,申请人:'小林',状态:'待授权',审批入口:0,负责人对话:0}
}

/** 列表、查看原项和下一项均用真实界面。每次回到原筛选后再查决定，不能依靠旧卡片证明本次定位。 */
async function exercise(ui){
  const {page,shot,tasks,original}=ui
  const {ref,unread}=await pending(page)
  assert.equal(unread,1)
  await button(page,'工作总览').click()
  await rows(page,1)
  // 让真实窗口完成可见性确认，脚本不直接写入提醒状态。
  await narrow(page,'A 商城','approval','小林')
  const row=await visible(page,ref)
  assert.match(await row.innerText(),/仅可查看本地申请/)
  await shot('待授权筛选')
  const {item,target}=await sameLocation(page,ref,'live')
  // 第一次进入前按全新库内的实际工作编号独立对照服务返回的原范围、任务和步骤。
  assert.equal(item.scopeId,original.scopeId)
  assert.deepEqual(target,{page:'work',taskId:tasks[0].taskId,stepId:original.stepId})
  const checks=[]
  for(const entry of ['查看原项','查看下一项']){
    const line=await visible(page,ref)
    await button(entry==='查看原项'?line:page,entry).click()
    checks.push(await focused(ui,entry))
    await button(page,'返回总览').click()
    // 主动再刷新一次，确认回到同一申请并仍保留三个筛选，未读不会因返回而恢复。
    await visible(page,ref)
    await button(page,'刷新').click()
    await visible(page,ref)
  }
  await button(page,'通知记录').click()
  const notices=page.getByRole('dialog',{name:'通知记录',exact:true})
  await notices.getByText(/没有未读提醒/).waitFor()
  await shot('已见不再提醒')
  await button(notices,'关闭通知记录').click()
  await visible(page,ref)
  return {定位:checks,返回筛选:selected,原待办:1,重复回查后待办:1,初始未读:unread,再次显示后未读:0}
}

/** 三档分别建立独立包。只有原分工夹具可以注入待批编号，回查前后必须是同一主窗和完全相同的业务快照。 */
async function run(width){
  const context=await fixture({queue:true})
  const {app,folder,profile}=context
  const errors=[]
  try{
    const page=await app.firstWindow()
    page.setDefaultTimeout(8000)
    page.on('pageerror',error=>errors.push(error.name))
    app.on('window',()=>errors.push('意外打开副窗'))
    // 未选择任何目录、附件或客户端。意外打开系统选框也只能取消。
    await app.evaluate(({app,BrowserWindow,dialog},{folder,profile,width})=>{
      if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('试验包不匹配')
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
      BrowserWindow.getAllWindows()[0].setContentSize(width,900)
    },{folder,profile,width})
    const tasks=await seedQueue(page)
    const before=await observePlan(context,'approval')
    // 三个范围只登记一个模拟申请。不启动队列、不填写额度，也不为本次核对生成额外的分工版本。
    assert.equal(before.steps.filter(step=>step.approval).length,1)
    assert.equal(before.attempts,0)
    assert.equal(before.calls,0)
    const original=await source(context,tasks[0].taskId)
    const capture=recorder(page,width,output,'授权')
    const result=await exercise({page,tasks,original,...capture})
    // 原标记、步骤状态与分工事件均须保留，不能只凭界面仍显示待授权推断没有副作用。
    assert.deepEqual(await source(context,tasks[0].taskId),original)
    assert.deepEqual(await observePlan(context),before)
    assert.equal(app.windows().length,1)
    assert.equal(app.windows()[0],page)
    assert.deepEqual(errors,[])
    return {宽度:width,高度:900,模式:'全新隔离库，仅注入一份模拟申请',窗口数:1,...result,业务快照未变:true,
      排队项:original.queued,队列尝试:original.attempts,个人调用:before.calls,截图:capture.files}
  }finally{
    // 仅释放当前演练包，保护其他运行中的窗口和库。
    if(app.windows().length){
      await app.evaluate(({app,dialog},{profile,folder})=>{
        if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('退出目录不符')
        dialog.showMessageBoxSync=()=>1
      },{profile,folder})
      await app.close()
    }
  }
}

mkdirSync(output,{recursive:true})
const results=[]
for(const width of [1440,1280,1024]){
  results.push(await run(width))
  console.log('HOME-01 待授权定位通过',width)
}
writeFileSync(join(output,'授权记录.json'),JSON.stringify(results,null,2)+'\n')

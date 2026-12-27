import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'

const output=resolve('docs/evidence/p2-home')
const first='登录页复查入口',second='登录页核对输入提示'

/** 按所属窗口和准确的控件名称操作，避免同名按钮落到另一个项目或背景页面。 */
function button(root,name){
  return root.getByRole('button',{name,exact:true})
}

/** 仅本次隔离包可以调节尺寸。预先记录主窗编号，副窗出现后不依赖系统窗口排列次序。 */
async function size({app,profile,folder},width,count){
  return app.evaluate(({app,BrowserWindow,dialog},{profile,folder,width,count})=>{
    const windows=BrowserWindow.getAllWindows()
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder||windows.length!==count)
      throw Error('试验窗口或目录不匹配')
    // 本次不选择目录，系统选择框若被意外触发只能取消。
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    for(const win of windows)win.setContentSize(width,900)
    return windows[0].id
  },{profile,folder,width,count})
}

/** 只读本次新建库的分组计数。不能把重读或定位当作启动，也不导出任职、任务编号或草案正文。 */
async function counts({app,profile,folder}){
  return app.evaluate(({app},{profile,folder})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('隔离库不匹配')
    const {join}=process.getBuiltinModule('node:path')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const {DatabaseSync}=load('node:sqlite')
    const db=new DatabaseSync(join(profile,'bandi-p2.sqlite'),{readOnly:true})
    try{
      return {
        已确认:db.prepare('SELECT count(*) n FROM plan_versions').get().n,
        待确认:db.prepare("SELECT count(*) n FROM plan_drafts WHERE status='open'").get().n,
        已取消:db.prepare("SELECT count(*) n FROM plan_drafts WHERE status='cancelled'").get().n,
        已排队:db.prepare('SELECT count(*) n FROM queue_items').get().n,
        队列尝试:db.prepare('SELECT count(*) n FROM queue_attempts').get().n,
        个人问答:db.prepare('SELECT count(*) n FROM attempts').get().n
      }
    }finally{db.close()}
  },{profile,folder})
}

/** 两个窗口均验证实际内容宽度和横向溢出。证据为窗口原始截图，不拼接另一窗的内容。 */
async function capture(page,width,label){
  const overflow=await page.evaluate(width=>{
    if(innerWidth!==width||innerHeight!==900)return ['窗口尺寸不符',innerWidth,innerHeight]
    const areas='.side,.inboxResults,.inboxControls,.inboxItem,dialog[open],dialog[open] .choices,.planTools'
    return [document.documentElement,...document.querySelectorAll(areas)]
      .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1)
      .map(el=>[el.className,el.clientWidth,el.scrollWidth])
  },width)
  assert.deepEqual(overflow,[],label)
  const file='双窗-'+label+'-'+width+'.png'
  await page.screenshot({path:join(output,file),scale:'css'})
  return file
}

/** 先使用主窗筛选，再由副窗操作草案。后续只等待主窗实际列表变化，不能点刷新掩盖漏发通知。 */
async function overview(page){
  await button(page,'工作总览').click()
  await page.getByRole('heading',{name:'工作总览',exact:true}).waitFor()
  await button(page,'进行中').click()
  await page.getByText('共 3 项',{exact:true}).waitFor()
  // 三项均已确认、未配置名额。缩小到商城后，该范围内只剩一项等待工作，不属于待办。
  await page.getByLabel('工作范围',{exact:true}).selectOption({label:'A 商城'})
  await page.getByText('共 1 项',{exact:true}).waitFor()
  await button(page,'待我处理').click()
  await page.getByLabel('事项类型',{exact:true}).selectOption({label:'待派发'})
  await page.getByText('共 0 项',{exact:true}).waitFor()
}

/** 经副窗原项目的分工按钮保存单独草案，不确认分工、调度或发送消息。 */
async function save(page,title){
  await button(page,'拟定分工').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  await editor.getByLabel('任务目标',{exact:true}).fill(title)
  await editor.getByLabel('验收条件',{exact:true}).fill('核对一项本地虚构样本')
  await editor.getByLabel('步骤1名称',{exact:true}).fill('本机复查')
  await editor.getByLabel('步骤1输入',{exact:true}).fill('仅限副窗草案的输入')
  // 保存成功才允许关闭。关闭只离开临时核对现场，不能连同草案一起取消。
  await button(editor,'保存草案').click()
  await editor.getByText('草案已保存',{exact:true}).waitFor()
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  await page.locator('[data-plan-draft]').filter({hasText:title}).waitFor()
}

/** 用户只取消第一份，明确填写原因。主窗可查看旧决定，但该原因不得随提醒回到另一窗口。 */
async function cancel(side){
  const row=side.locator('[data-plan-draft]').filter({hasText:first})
  await button(row,'打开草案').click()
  const editor=side.getByRole('dialog',{name:'任务分工',exact:true})
  await button(editor,'取消草案').click()
  await editor.getByLabel('取消原因',{exact:true}).fill('副窗取消说明仅存本机')
  await button(editor,'确认取消').click()
  await editor.waitFor({state:'hidden'})
  await row.waitFor({state:'hidden'})
}

/** 只观察总览期间的刷新信号和自动打开的模态框。停止观察后才允许用户点击原项，避免误记手动操作。 */
async function observe(page){
  await page.evaluate(()=>{
    const events={count:0,dialogs:0}
    const release=window.onInboxChange(()=>events.count++)
    // 观察新增节点和原生对话框的 open 属性，不能只在最终截图中查找仍停留在前景的提示。
    const observer=new MutationObserver(records=>{
      for(const row of records){
        if(row.type==='attributes'&&row.target.matches('dialog[open]'))events.dialogs++
        for(const node of row.addedNodes)if(node.nodeType===1&&node.matches('dialog[open],[role="alertdialog"]'))events.dialogs++
      }
    })
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']})
    window.dualWindowProbe={events,stop:()=>{observer.disconnect();release()}}
  })
}

/** 以渲染结果和已选标签判断异窗刷新。证据只返回数量及筛选，原引用只在内存中用于后续核对。 */
async function visible(page,titles){
  await page.getByText('共 '+titles.length+' 项',{exact:true}).waitFor()
  const cards=page.locator('[data-inbox-key]')
  for(const title of titles)await cards.getByRole('heading',{name:title,exact:true}).waitFor()
  assert.deepEqual(await cards.locator('h3').allTextContents(),titles)
  assert.equal(await button(page,'待我处理').getAttribute('aria-pressed'),'true')
  assert.equal(await button(page,'工作总览').locator('.pill').innerText(),String(titles.length))
  // 不能仅依赖角标。切回全部范围、误跳项目、正文泄露和额外弹窗均须中止本档记录。
  const filters=await page.locator('.inboxControls select option:checked').allTextContents()
  assert.deepEqual(filters,['A 商城','全部 Bot','待派发'])
  assert.doesNotMatch(await page.locator('main').innerText(),/仅限副窗草案的输入|副窗取消说明/)
  assert.equal(await page.locator('dialog[open],[role="alertdialog"],[role="alert"]').count(),0)
  return {时点:new Date().toISOString(),待办:titles.length,筛选:filters}
}

/** 仅模拟同一无正文刷新信号重到，不注入业务决定。按原窗口号发送，不越过服务向页面塞入任何条目。 */
async function duplicate(context,page,mainId){
  const {app,profile,folder}=context
  const row=page.locator('[data-inbox-key]').filter({hasText:first})
  await button(row,'查看原项').focus()
  const previous=await row.getAttribute('data-inbox-stamp')
  const before=await page.evaluate(()=>window.dualWindowProbe.events.count)
  await app.evaluate(({app,BrowserWindow},{mainId,profile,folder})=>{
    const win=BrowserWindow.fromId(mainId)
    if(!win||app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('隔离主窗不匹配')
    win.webContents.send('inbox-change')
    win.webContents.send('inbox-change')
  },{mainId,profile,folder})
  // 等监听与下一轮绘制完成后再核对同一行的印记和焦点，不能把消息进入通道当作重读成功。
  await page.waitForFunction(count=>window.dualWindowProbe.events.count>=count+2,before)
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  const snapshot=await visible(page,[first,second])
  assert.equal(await row.getAttribute('data-inbox-stamp'),previous)
  assert.ok(await button(row,'查看原项').evaluate(node=>document.activeElement===node))
  return {...snapshot,模拟重复信号:2,原印记保留:true,原行焦点保留:true}
}

/** 仅在主窗等待刷新时累计自动弹窗次数，主动打开原项与下一项前解除监听。 */
async function observed(page){
  const events=await page.evaluate(()=>{
    const {events,stop}=window.dualWindowProbe
    stop()
    return events
  })
  assert.equal(events.dialogs,0)
  return events
}

/** 用户主动打开原草案，再按导航返回原筛选。此时不做任何编辑或确认，副窗仍可单独取消。 */
async function revisit(page){
  const row=page.locator('[data-inbox-key]').filter({hasText:first})
  await button(row,'查看原项').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  assert.equal(await editor.getByLabel('任务目标',{exact:true}).inputValue(),first)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  await button(page,'返回总览').click()
  return visible(page,[first,second])
}

/** 在两窗已备妥时验证新增、重读和取消。关闭的通知只查原结论，下一项另由用户主动定位。 */
async function exercise(context,page,side,width,mainId){
  await observe(page)
  await save(side,first)
  const added=await visible(page,[first])
  const old=await page.locator('[data-inbox-key]').evaluate(node=>({key:node.dataset.inboxKey,stamp:node.dataset.inboxStamp}))
  await save(side,second)
  const both=await visible(page,[first,second])
  // 首份筛选结果在新决定加入后仍然可见。两窗分别截图，不能把同窗切换误称为异窗更新。
  const sideShot=await capture(side,width,'副窗草案')
  await page.bringToFront()
  const duplicateEvent=await duplicate(context,page,mainId)
  const listShot=await capture(page,width,'主窗列表')
  const entering=await observed(page)
  const restored=await revisit(page)
  // 返回后取消刚看过的第一项，验证保留的“上一项”位置不能继续指向旧卡片。
  await observe(page)
  await cancel(side)
  const removed=await visible(page,[second])
  // 使用本次列表给出的原键和修订，通过受限定位协议核对过期结果，不向服务指定草案号或任务目标。
  const closed=await page.evaluate(async ref=>{
    const reply=await window.organization({op:'inbox',requestId:crypto.randomUUID(),command:{kind:'locate',ref}})
    const location=reply.inbox?.location
    return location?.state==='closed'&&!('target' in location)&&location.reason.includes('已取消')
  },old)
  assert.ok(closed)
  const leaving=await observed(page)
  assert.ok(entering.count>=4&&leaving.count>=1)
  // 真实按钮必须跳过已取消的首项，且不能代替用户确认剩余方案。
  await button(page,'查看下一项').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  assert.equal(await editor.getByLabel('任务目标',{exact:true}).inputValue(),second)
  const nextShot=await capture(page,width,'下一项')
  await button(editor,'关闭任务分工').click()
  return {新增:added,两项:both,重复:duplicateEvent,返回总览:restored,取消后:removed,旧项只读:closed,
    自动弹窗:entering.dialogs+leaving.dialogs,重读信号:entering.count+leaving.count,
    下一项:'已定位未取消草案',截图:[sideShot,listShot,nextShot]}
}

/** 每档使用新建虚构样本。只有副窗负责草案的保存与取消，主窗从业务通知重读，不触发任何客户端。 */
async function run(width){
  const context=await fixture({queue:true})
  const {app,profile}=context
  const errors=[]
  /** 两窗独立观察脚本异常和原生弹窗，任何意外弹窗均不能写出通过结论。 */
  function watch(page){
    page.setDefaultTimeout(10000)
    page.on('pageerror',error=>errors.push(error.message))
    page.on('dialog',async dialog=>{errors.push('意外的原生对话框');await dialog.dismiss()})
    return page
  }
  try{
    const page=watch(await app.firstWindow())
    const mainId=await size(context,width,1)
    const tasks=await seedQueue(page)
    assert.equal(tasks.length,3)
    const before=await counts(context)
    assert.deepEqual(before,{已确认:3,待确认:0,已取消:0,已排队:3,队列尝试:0,个人问答:0})
    // 先订阅真实开窗事件，再从主窗开启独立组织窗口，副窗只显示其选定的项目。
    await overview(page)
    const opened=app.waitForEvent('window')
    await button(page,'窗口选项').click()
    await button(page,'另开组织窗口').click()
    const side=watch(await opened)
    await size(context,width,2)
    await button(side,'A 商城').click()
    assert.equal(await button(side,'工作总览').count(),0)
    const result=await exercise(context,page,side,width,mainId)
    const after=await counts(context)
    assert.deepEqual(after,{...before,待确认:1,已取消:1})
    assert.deepEqual(errors,[])
    assert.equal(app.windows().length,2)
    return {宽度:width,高度:900,窗口数:2,场景:'新建隔离库与本地双窗，重复刷新为模拟信号，未调用外部客户端',
      起点:before,...result,结束:after}
  } finally {
    // 仅关闭本次进程，绝不访问其他项目工作区，也不按进程名批量结束任何窗口。
    if(app.windows().length){
      await app.evaluate(({app,dialog},profile)=>{
        if(app.getPath('userData')!==profile)throw Error('试验目录已变化')
        dialog.showMessageBoxSync=()=>1
      },profile)
      await app.close()
    }
  }
}

mkdirSync(output,{recursive:true})
const results=[]
for(const width of [1440,1280,1024]){
  results.push(await run(width))
  console.log('HOME-01 双窗实测通过',width)
}
writeFileSync(join(output,'双窗记录.json'),JSON.stringify(results,null,2)+'\n')

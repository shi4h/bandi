import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'

const output=resolve('docs/evidence/p2-home')
const total=30,firstPage=24,index=26
const filters=['个人空间','AI 总管','待派发']

/** 按所属窗口和准确的控件名称操作，避免同名按钮落到另一个项目或背景页面。 */
function button(root,name){
  return root.getByRole('button',{name,exact:true})
}

/** 仅本次隔离包可以调节尺寸。主进程和窗口号用于验证重载没有另起服务。 */
async function size({app,profile,folder},width){
  return app.evaluate(({app,BrowserWindow,dialog},{profile,folder,width})=>{
    const windows=BrowserWindow.getAllWindows()
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder||windows.length!==1)
      throw Error('试验窗口或目录不匹配')
    // 本次不选择目录，系统选择框若被意外触发只能取消。
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    windows[0].setContentSize(width,900)
    windows[0].focus()
    return windows[0].id
  },{profile,folder,width})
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

/** 逐档验证实际内容宽度和横向溢出。证据为窗口原始截图，不拼接列表页。 */
async function capture(page,width,label){
  const overflow=await page.evaluate(width=>{
    if(innerWidth!==width||innerHeight!==900)return ['窗口尺寸不符',innerWidth,innerHeight]
    const areas='.side,.inboxResults,.inboxControls,.inboxItem,dialog[open],dialog[open] .choices,.planTools'
    return [document.documentElement,...document.querySelectorAll(areas)]
      .filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1)
      .map(el=>[el.className,el.clientWidth,el.scrollWidth])
  },width)
  assert.deepEqual(overflow,[],label)
  const file='翻页-'+label+'-'+width+'.png'
  await page.screenshot({path:join(output,file),scale:'css'})
  return file
}


/** 虚构输入只通过本机分工接口落库。每批不超过 24 条，不直接插表、不替用户执行确认或发起调用。 */
async function seed(page){
  const entries=await page.evaluate(async total=>{
    /** 每次请求独立编号，检查回执归属，避免批次重放使加载更多场景虚假通过。 */
    async function plan(command){
      const requestId=crypto.randomUUID()
      const reply=await window.organization({op:'plan',requestId,command})
      if(reply.requestId!==requestId||!reply.plan||reply.error)throw Error('分工请求未完成')
      return reply.plan
    }
    const {list}=await plan({kind:'list'})
    const scopeId=list.scopes.find(s=>s.kind==='personal').id
    const pairs=[]
    // 目标仅用于与弹窗逐字核对，不把内部编号和目标正文写入记录。
    for(const start of [0,total/2]){
      const goals=Array.from({length:total/2},(_,i)=>'个人空间核对第 '+(start+i+1)+' 份虚构清单')
      const items=goals.map((_,index)=>({index,scopeId}))
      const {draftIds}=await plan({kind:'batch',message:goals.join('，'),items})
      pairs.push(...draftIds.map((id,i)=>[id,goals[i]]))
    }
    return pairs
  },total)
  const drafts=new Map(entries)
  assert.equal(drafts.size,total)
  assert.equal(new Set(drafts.values()).size,total)
  return drafts
}

/** 仅用受限列表接口读取状态。已读必须由界面可见性上报，脚本不发送已读或写入服务缓存。 */
async function snapshot(page){
  const view=await page.evaluate(async()=>{
    const requestId=crypto.randomUUID()
    const command={kind:'list',filter:{group:'pending'},limit:100}
    const reply=await window.organization({op:'inbox',requestId,command})
    if(reply.requestId!==requestId||!reply.inbox?.view||reply.error)throw Error('总览未返回有效快照')
    return reply.inbox.view
  })
  assert.equal(view.pending,total)
  assert.equal(view.total,total)
  assert.equal(view.items.length,total)
  assert.equal(view.history.length,0)
  // 待办和提醒各自按决定去重。只有当前待办才可发出提醒。
  const stamps=view.items.map(item=>item.stamp)
  const unread=view.notices.map(item=>item.stamp)
  assert.equal(new Set(stamps).size,total)
  assert.equal(new Set(unread).size,unread.length)
  assert.ok(unread.every(stamp=>stamps.includes(stamp)))
  return {items:view.items,unread,sequence:view.sequence}
}

/** 最多等待五秒让界面主动报告可见行，超时保留失败，不能以待办总数替代已显示提醒断言。 */
async function seen(page,stamp){
  const until=Date.now()+5000
  do{
    const state=await snapshot(page)
    if(!state.unread.includes(stamp))return state
    await page.waitForTimeout(80)
  }while(Date.now()<until)
  throw Error('可见提醒仍未标记，窗口焦点为 '+await page.evaluate(()=>document.hasFocus()))
}

/** 三次筛选均要等第一分页稳定，避免把切换前的旧列表当成筛选结果。 */
async function ready(page,count){
  await page.getByText('共 '+total+' 项',{exact:true}).waitFor()
  const rows=page.locator('.inboxResults[aria-busy="false"] [data-inbox-key]')
  await rows.nth(count-1).waitFor()
  assert.equal(await rows.count(),count)
  assert.equal(await button(page,'工作总览').locator('.pill').innerText(),String(total))
  assert.equal(await button(page,'待我处理').getAttribute('aria-pressed'),'true')
  assert.equal(await page.locator('dialog[open],[role="alertdialog"],[role="alert"]').count(),0)
  return rows
}

/** 确认翻页前仅首屏可见项已读，且第二页目标确有提醒，再用实际鼠标滚轮滚到加载按钮。 */
async function first(page,drafts){
  const labels=['工作范围','Bot','事项类型']
  const rows=await ready(page,firstPage)
  for(const [i,label] of labels.entries()){
    await page.getByLabel(label,{exact:true}).selectOption({label:filters[i]})
    await ready(page,firstPage)
  }
  // 根据原编号核对 30 个独立决定，不按相同的草案标题定位。
  const state=await seen(page,await rows.first().getAttribute('data-inbox-stamp'))
  assert.deepEqual(new Set(state.items.map(i=>i.anchor.id)),new Set(drafts.keys()))
  assert.ok(state.unread.includes(state.items[index].stamp))
  assert.equal(await rows.first().getAttribute('data-inbox-key'),state.items[0].key)
  const list=page.getByRole('region',{name:'事项列表'})
  assert.equal(await list.evaluate(el=>el.scrollTop),0)
  // 只有加载按钮进入可见区域才点击，不能用自动滚入视口的点击掩盖滚动区缺陷。
  await list.hover()
  await page.mouse.wheel(0,7000)
  const more=button(page,'加载更多')
  await page.waitForFunction(()=>{
    const region=document.querySelector('.inboxResults')
    return region.scrollTop>0&&region.scrollTop+region.clientHeight>=region.scrollHeight-1
  })
  assert.ok(await more.isVisible())
  return state
}

/** 不移动焦点或改变位置，仅测量目标在列表内的相对偏移与当前滚动量，验证键盘访问的原控件。 */
async function position(page,state){
  const rows=await ready(page,total)
  const selected=await page.locator('.inboxControls select option:checked').allTextContents()
  assert.deepEqual(selected,filters)
  assert.equal(await button(page,'加载更多').count(),0)
  // 核对整页顺序，既能发现第二页重复，也能发现错误合并了第一批同名草案。
  const stamps=await rows.evaluateAll(elements=>elements.map(el=>el.dataset.inboxStamp))
  assert.deepEqual(stamps,state.items.map(i=>i.stamp))
  const row=rows.nth(index)
  assert.equal(await row.getAttribute('data-inbox-key'),state.items[index].key)
  const bounds=await row.evaluate(el=>{
    const area=el.closest('.inboxResults')
    const box=el.getBoundingClientRect(),frame=area.getBoundingClientRect()
    return {滚动量:area.scrollTop,行顶偏移:box.top-frame.top,整行可见:box.top>=frame.top&&box.bottom<=frame.bottom,
      原项按钮有焦点:el.querySelector('button')===document.activeElement}
  })
  if(!bounds.原项按钮有焦点)console.log(await page.evaluate(()=>({
    窗口:document.hasFocus(),控件:document.activeElement.tagName,记录:window.focusLogs
  })))
  assert.ok(bounds.滚动量>0&&bounds.整行可见&&bounds.原项按钮有焦点,JSON.stringify(bounds))
  return {筛选:selected,已加载:stamps.length,所在行:index+1,...bounds}
}

/** 用键盘打开原卡，按指定方式返回，不在返回后补滚或补焦点。目标仅与本次分句核对。 */
async function roundTrip(page,state,goal,keyboard){
  await page.keyboard.press('Enter')
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  assert.equal(await editor.getByLabel('任务目标',{exact:true}).inputValue(),goal)
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  // 首次回归曾在恢复焦点后重读列表，按钮被禁用导致焦点退到页面。保留事件用于区分窗口抢焦点。
  await page.evaluate(()=>{
    if(window.focusLogs){window.focusLogs.length=0;return}
    window.focusLogs=[]
    /** 只保留行位置与禁用标志，不收集按钮内容或原项编号。 */
    function track(event){
      const row=event.target.closest('[data-inbox-key]')
      if(row)window.focusLogs.push({事件:event.type,禁用:event.target.disabled,行号:[...row.parentElement.children].indexOf(row)+1})
    }
    for(const event of ['focusin','focusout'])document.addEventListener(event,track)
  })
  const back=button(page,'返回总览')
  if(keyboard)await back.press('Enter')
  else await back.click()
  // 等返回后的原筛选列表重读完成，禁用态短暂丢失焦点也必须在稳定后恢复。
  await ready(page,total)
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  return position(page,state)
}

/** 首次从第二页进入，鼠标返回后直接按回车再进同一原卡，保证第二次访问确实沿用恢复的焦点。 */
async function revisit(page,state,drafts,width){
  await button(page,'加载更多').click()
  const rows=await ready(page,total)
  const row=rows.nth(index),item=state.items[index]
  await row.evaluate(el=>el.scrollIntoView({block:'center'}))
  await button(row,'查看原项').focus()
  const before=await position(page,state)
  const opened=await seen(page,item.stamp)
  // 同名草案打开后应与实际选中的分句一致，不依据随机排序猜测原始分句序号。
  const goal=drafts.get(item.anchor.id)
  const mouse=await roundTrip(page,state,goal,false)
  const keyboard=await roundTrip(page,state,goal,true)
  for(const after of [mouse,keyboard]){
    assert.ok(Math.abs(after.滚动量-before.滚动量)<=1)
    assert.ok(Math.abs(after.行顶偏移-before.行顶偏移)<=1)
  }
  const image=await capture(page,width,'返回原位')
  return {打开前:before,原卡目标对应分句:true,鼠标返回后:mouse,键盘返回后:keyboard,滚至原项后未读数:opened.unread.length,截图:image}
}

/** 只重载渲染页。主服务仍存续时，已见印记不可再提醒，重挂期间真实可见的新行可正常变为已读。 */
async function reload(page,state,width){
  const before=await snapshot(page)
  const stamp=state.items[index].stamp
  assert.ok(!before.unread.includes(stamp))
  await page.reload()
  await button(page,'拆分任务').waitFor()
  await button(page,'工作总览').click()
  await ready(page,firstPage)
  const after=await snapshot(page)
  // 检查整个决定集与修订，不只比对角标，防止同数量的其他提醒替换旧项。
  assert.equal(after.sequence,state.sequence)
  assert.deepEqual(after.items.map(i=>[i.key,i.stamp]),state.items.map(i=>[i.key,i.stamp]))
  assert.ok(after.unread.every(stamp=>before.unread.includes(stamp)))
  assert.ok(!after.unread.includes(stamp))
  return {重载前未读:before.unread.length,重载后未读:after.unread.length,待办:after.items.length,
    原项未重复提醒:true,已显示提醒重现数:0,全部决定与修订一致:true,截图:await capture(page,width,'重载首屏')}
}

/** 每个宽度单独新建应用及数据库。模拟仅限虚构分句与隔离包，实际使用 Electron 主窗及原总览服务。 */
async function run(width){
  const context=await fixture({queue:true})
  const {app}=context
  const errors=[]
  try{
    const page=await app.firstWindow()
    page.setDefaultTimeout(10000)
    page.on('pageerror',error=>errors.push(error.message))
    page.on('dialog',async dialog=>{errors.push('出现原生对话框');await dialog.dismiss()})
    const id=await size(context,width)
    // 在空总览里请求批拆，避免已出现在主会话的草案干扰首次提醒对照。
    await button(page,'拆分任务').waitFor()
    await button(page,'工作总览').click()
    await page.getByText('共 0 项',{exact:true}).waitFor()
    const drafts=await seed(page)
    const state=await first(page,drafts)
    const image=await capture(page,width,'加载更多')
    const result=await revisit(page,state,drafts,width)
    const again=await reload(page,state,width)
    // 同一应用实例、同一窗口，数据库中没有额外启动或确认。
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].id),id)
    assert.equal(app.windows().length,1)
    assert.deepEqual(errors,[])
    const final=await counts(context)
    assert.deepEqual(final,{已确认:0,待确认:total,已取消:0,已排队:0,队列尝试:0,个人问答:0})
    return {宽度:width,高度:900,时点:new Date().toISOString(),场景:'全新本地隔离包，两批虚构分句，未调用外部客户端',
      首次待办:state.items.length,首次加载:firstPage,首次未读:state.unread.length,第二页原项初始未读:true,
      首次滚到底部:image,...result,同窗重载:again,结束:final}
  }finally{
    // 仅关闭本次试验实例，拒绝退出任何使用其他用户目录的窗口。
    if(app.windows().length){
      await app.evaluate(({app,dialog},profile)=>{
        if(app.getPath('userData')!==profile)throw Error('试验目录已变化')
        dialog.showMessageBoxSync=()=>1
      },context.profile)
      await app.close()
    }
  }
}

mkdirSync(output,{recursive:true})
const results=[]
for(const width of [1440,1280,1024]){
  results.push(await run(width))
  console.log('HOME-01 翻页实测通过',width)
}
writeFileSync(join(output,'翻页记录.json'),JSON.stringify(results,null,2)+'\n')

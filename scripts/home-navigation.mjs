import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'

const output=resolve('docs/evidence/p2-home/single')
const destinations=['主会话','资料 Bot','工作总览','AI 组织','A 商城','B 订单']
const mall={project:'A 商城',owner:'小林',text:'商城草稿，登录页保留试用入口。'}
const orders={project:'B 订单',owner:'小谭',text:'订单草稿，翻页时保留筛选。'}

/** 只核验新建临时库的计数。任期输入尚未提交，切页不得保存到服务、生成方案、入队或启动尝试。 */
async function counts({app,profile,folder}){
  const result=await app.evaluate(({app},{profile,folder})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder) throw Error('试验包或隔离目录不匹配')
    const {join}=process.getBuiltinModule('node:path')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const {DatabaseSync}=load('node:sqlite')
    // 仅读取本次试验库，档案中不保留系统路径、数据库标识或任何草稿正文。
    const db=new DatabaseSync(join(profile,'bandi-p2.sqlite'),{readOnly:true})
    try{
      return {
        terms:db.prepare('SELECT count(*) n FROM org_lead_terms WHERE endedAt IS NULL').get().n,
        saved:db.prepare("SELECT count(*) n FROM org_lead_terms WHERE draft<>''").get().n,
        drafts:db.prepare('SELECT count(*) n FROM plan_drafts').get().n,
        queued:db.prepare('SELECT count(*) n FROM queue_items').get().n,
        started:db.prepare('SELECT count(*) n FROM queue_attempts').get().n,
        calls:db.prepare('SELECT count(*) n FROM attempts').get().n
      }
    }finally{db.close()}
  },{profile,folder})
  assert.deepEqual(result,{terms:2,saved:0,drafts:0,queued:0,started:0,calls:0})
  return result
}

/** 每次抵达后都检查原窗口和左侧入口。监视额外开窗事件，避免漏掉一闪而过又自行关闭的副窗。 */
function browserChecks(app,page,width){
  const nav=page.locator('nav.side')
  const button=name=>nav.getByRole('button',{name,exact:true})
  const visits=[]
  let opened=0
  app.on('window',()=>{opened++})
  /** 核验当前窗口可用入口与横向布局。只记录已成功到达的页面名称，不记录用户目录。 */
  async function check(name,capture=false){
    for(const label of destinations) await button(label).waitFor()
    // 入口和预载能力必须一并移除，不能只是折叠菜单让按钮暂时不可见。
    assert.equal(await nav.getByRole('button',{name:/窗口选项|另开组织窗口/}).count(),0)
    assert.ok(await button('退出应用').isVisible())
    assert.ok(await page.evaluate(()=>!('openOrgWindow' in window)&&!('orgSecondary' in window)))
    assert.equal(opened,0)
    assert.equal(app.windows().length,1)
    // 原窗身份也要保持，单看最终窗口数不能识别关闭原窗再打开一扇新窗的情况。
    assert.equal(app.windows()[0],page)
    const windows=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)
    assert.equal(windows,1)
    // 既验证整个窗口，也核对每个可滚动区域，防止截屏正常而长导航被横向裁切。
    const fits=await page.evaluate(w=>innerWidth===w&&innerHeight===900&&document.documentElement.scrollWidth<=w&&
      [...document.querySelectorAll('.feed,.side,.chat,.top,.right')].every(node=>node.scrollWidth<=node.clientWidth),width)
    assert.ok(fits,name+' 出现横向溢出或窗口尺寸不符')
    visits.push({name,windows})
    if(capture)await shot(name)
  }
  /** 只截取未关联资料的虚构项目与这次隔离聊天，统一按逻辑窗口宽度命名。 */
  async function shot(name){
    await page.screenshot({scale:'css',path:join(output,'同窗-'+name+'-'+width+'.png')})
  }
  return {page,check,shot,visits,go:name=>button(name).click()}
}

/** 点击项目名应直达当前任期。第一次只写入窗口，回来后精确比较原文和未保存状态，不点击保存或联系。 */
async function project(ui,{project,owner,text},first){
  await ui.go(project)
  const region=ui.page.getByRole('region',{name:'项目负责人对话',exact:true})
  await region.getByRole('heading',{name:owner+' · '+project,exact:true}).waitFor()
  const draft=region.getByLabel('消息草稿',{exact:true})
  // 先验证新项目为空，避免填充覆盖了另一范围泄漏的输入却仍被判作成功。
  if(first){
    assert.equal(await draft.inputValue(),'')
    await draft.fill(text)
  }
  // 回看时保存入口仍需可用，才能确认并未把待编辑文字当作已同步版本。
  await region.getByText('尚未保存',{exact:true}).waitFor()
  assert.equal(await draft.inputValue(),text)
  assert.ok(await region.getByRole('button',{name:'保存草稿',exact:true}).isEnabled())
  await draft.scrollIntoViewIfNeeded()
  await ui.check(project,!first)
}

/** 个人主会话与资料 Bot 也要区分。切换后等当前标题再核对输入，不凭旧控件仍在页面就判定抵达。 */
async function personal(ui,name,expected,capture=false){
  await ui.go(name)
  await ui.page.locator('main .top').getByRole('heading',{name,exact:true}).waitFor()
  assert.equal(await ui.page.getByLabel('草稿',{exact:true}).inputValue(),expected)
  await ui.check(name,capture)
}

/** 无业务事项时展示真实空态。窄窗额外核验摘要抽屉，关闭后焦点和导航仍属于同一窗口。 */
async function overview(ui,width){
  const {page}=ui
  await ui.go('工作总览')
  await page.getByRole('heading',{name:'工作总览',exact:true}).waitFor()
  await page.getByText('共 0 项',{exact:true}).waitFor()
  assert.equal(await page.locator('[data-inbox-key]').count(),0)
  await ui.check('工作总览',true)
  // 仅窄屏使用抽屉，宽屏右栏常驻，不在普通流程中收起。
  if(width>1120)return
  const toggle=page.getByRole('button',{name:'切换摘要',exact:true})
  await toggle.click()
  const panel=page.getByRole('dialog',{name:'总览摘要',exact:true})
  await panel.waitFor()
  await ui.shot('摘要')
  // 原生抽屉按 Esc 关闭，不得跳回主会话、刷新任务或创建新窗口。
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'hidden'})
  assert.ok(await toggle.evaluate(node=>document.activeElement===node))
  await ui.check('收起摘要')
}

/** 监测一次实际的自动保存。曾在鼠标按下期间短暂禁用导航，单测最终可点击并不能发现这个问题。 */
async function saving(page){
  const draft=page.getByLabel('草稿',{exact:true})
  await page.locator('.compose').getByText('草稿已同步',{exact:true}).waitFor()
  await page.evaluate(()=>{
    const home=document.querySelector('.workspaceNav [aria-label="工作总览"]')
    const names=['A 商城','B 订单']
    const projects=[...document.querySelectorAll('.workspaceNav [data-scope-id]')].filter(el=>names.includes(el.textContent))
    if(!home||projects.length!==2||[home,...projects].some(el=>el.disabled))throw Error('缺少可用的原窗导航')
    // 记录属性变动次数，即使禁用和恢复落在同一帧也须被发现。仅检查虚构项目与总览。
    window.blocked=0
    window.navWatch=new MutationObserver(records=>{window.blocked+=records.length})
    for(const el of [home,...projects])window.navWatch.observe(el,{attributes:true,attributeFilter:['disabled']})
  })
  await draft.fill('仅用于核对自动保存期间的工作空间导航')
  await page.locator('.compose').getByText('尚未保存',{exact:true}).waitFor()
  await page.locator('.compose').getByText('草稿已同步',{exact:true}).waitFor()
  const count=await page.evaluate(()=>{window.navWatch.disconnect();return window.blocked})
  assert.equal(count,0)
  return count
}

/** 各宽度独立创建全新包，只用已有预览夹具建两个空项目与预填文字。任何退出确认仅限本次进程。 */
async function run(width){
  const context=await fixture({queue:true})
  const {app,profile}=context
  try{
    const page=await app.firstWindow()
    page.setDefaultTimeout(8000)
    const ui=browserChecks(app,page,width)
    await app.evaluate(({app,BrowserWindow,dialog},{profile,width})=>{
      if(app.getPath('userData')!==profile||BrowserWindow.getAllWindows().length!==1)throw Error('隔离主窗不匹配')
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
      BrowserWindow.getAllWindows()[0].setContentSize(width,900)
    },{profile,width})
    // 不确认分工或派发。个人预填文本在整个验证中仅作精确比较，不进入记录文件。
    await seedQueue(page,{preview:true})
    const initial=await page.getByLabel('草稿',{exact:true}).inputValue()
    assert.ok(initial.includes('A 商城')&&initial.includes('B 订单')&&initial.includes('个人空间'))
    const before=await counts(context)
    await ui.check('预填主会话')
    // 复查原菜单所在的组织管理页，不能只在聊天或项目内断言开窗入口已消失。
    await ui.go('AI 组织')
    await page.getByRole('button',{name:'新建项目',exact:true}).waitFor()
    await ui.check('AI 组织',true)
    // 经商城和订单两次未保存编辑返回，再经资料 Bot、总览分别重开任期。顺序刻意交错以发现上一个项目串用。
    await project(ui,mall,true)
    await project(ui,orders,true)
    await personal(ui,'主会话',initial,true)
    await personal(ui,'资料 Bot','')
    await overview(ui,width)
    // 从总览返回订单后再经个人空间回商城，确保保留的是任期各自的编辑。
    await project(ui,orders,false)
    await personal(ui,'主会话',initial)
    await project(ui,mall,false)
    await personal(ui,'主会话',initial)
    const blocked=await saving(page)
    return {width,height:900,visits:ui.visits,before,after:await counts(context),draftsCompared:3,自动保存期间导航禁用次数:blocked}
  }finally{
    // 仅在释放本次试验窗口时允许丢弃样本文字，不能绕过页面切换时的实际保护。
    if(app.windows().length){
      await app.evaluate(({app,dialog},profile)=>{
        if(app.getPath('userData')!==profile)throw Error('隔离目录不匹配')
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
  console.log('HOME-01 同窗导航通过',width)
}
writeFileSync(join(output,'同窗记录.json'),JSON.stringify(results,null,2)+'\n')

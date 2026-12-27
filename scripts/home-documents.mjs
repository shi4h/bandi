import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {seedPersonal,acceptOriginal,revokePersonal} from './home-personal.mjs'

const output=resolve('docs/evidence/p2-home')

/** 只操作当前主窗及所选记录内的准确名称，避免点到原任务外同名的验收或导出入口。 */
function button(root,name){
  return root.getByRole('button',{name,exact:true})
}

/** 只给本轮新建的队列演练包设置窗口尺寸。此场景不需要任何文件选择或导出。 */
async function prepare({app,profile,folder},width){
  const page=await app.firstWindow()
  await app.evaluate(({app,BrowserWindow,dialog},{profile,folder,width})=>{
    const windows=BrowserWindow.getAllWindows()
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder||windows.length!==1)
      throw Error('本次个人演练需要唯一的隔离主窗口')
    // 即使误入文件交互也只能取消，禁止在实窗回查时选择用户原件。
    dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
    dialog.showSaveDialog=async()=>({canceled:true,filePath:''})
    windows[0].setContentSize(width,900)
  },{profile,folder,width})
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('dialog',async dialog=>{errors.push('非预期原生弹窗');await dialog.dismiss()})
  const nav=page.locator('nav.side')
  // 等待主会话可操作后才通过独立连接放入本轮样本，避免误把初始化过程记作待办变化。
  await button(nav,'工作总览').waitFor()
  await page.getByLabel('草稿',{exact:true}).waitFor()
  return {page,nav,width,errors,stages:[]}
}

/** 只读核对同一试验库内的决定、受理、调用和文件记录。只返回计数，绝不收集原消息、任务凭据或路径。 */
async function counts({app,profile,folder}){
  return app.evaluate(({app},{profile,folder})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder)throw Error('个人演练窗口不匹配')
    const {join}=process.getBuiltinModule('node:path')
    const {lstatSync}=process.getBuiltinModule('node:fs')
    const file=join(profile,'bandi-p2.sqlite')
    // 拒绝链接和其他版本。证据查询不得通过业务构造函数建库、修复历史或写入提醒。
    const stat=lstatSync(file)
    if(!lstatSync(profile).isDirectory()||!stat.isFile()||stat.nlink!==1)throw Error('个人演练库已变化')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const db=new (load('node:sqlite').DatabaseSync)(file,{readOnly:true})
    try{
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445032||
        db.prepare('PRAGMA user_version').get().user_version!==4)throw Error('非本轮版本 4 演练库')
      db.exec('BEGIN')
      // 区分模拟任务启动、验收决定和两个独立答复。查看历史不会生成新版本或导出。
      const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
      return {问答:count('attempts'),问答调用:db.prepare('SELECT sum(calls) n FROM attempts').get().n,
        模拟任务尝试:count('task_runs'),文档版本:count('documents'),验收决定:count('document_acceptances'),
        验收回执:count('acceptance_requests'),导出:count('document_exports'),队列尝试:count('queue_attempts')}
    }finally{db.close()}
  },{profile,folder})
}

/** 仅截完整实窗，保留通知和文档原来的滚动区域。每一阶段都核对横向溢出与脚本异常。 */
async function capture(ui,label){
  const {page,width,stages}=ui
  const overflow=await page.evaluate(width=>{
    if(innerWidth!==width||innerHeight!==900)return ['尺寸不符',innerWidth,innerHeight]
    const areas='.side,.inboxResults,.inboxControls,.inboxItem,dialog[open],dialog[open] .choices,.inboxRecord'
    return [document.documentElement,...document.querySelectorAll(areas)]
      .filter(node=>node.clientWidth>0&&node.scrollWidth>node.clientWidth+1)
      .map(node=>[node.className,node.clientWidth,node.scrollWidth])
  },width)
  assert.deepEqual(overflow,[],label)
  assert.deepEqual(ui.errors,[])
  assert.equal(await page.locator('[role="alert"]').count(),0)
  const file='个人-'+label+'-'+width+'.png'
  await page.screenshot({path:join(output,file),scale:'css'})
  stages.push({阶段:label,时间:new Date().toISOString(),截图:file,横向溢出:overflow})
}

/** 以筛选行数与全局待办角标共同验证阅读结果。标记只能在主动点开的原件里出现。 */
async function list(ui,total,pending){
  const {page,nav,sample}=ui
  await page.locator('.inboxControls').getByText('共 '+total+' 项',{exact:true}).waitFor()
  await page.locator('.inboxResults[aria-busy="false"]').waitFor()
  assert.equal(await page.locator('[data-inbox-key]').count(),total)
  // 零项时角标应移除。仅看到零项筛选不足以证明其他范围或旧卡片已经失效。
  const badge=button(nav,'工作总览').locator('.pill')
  if(pending)assert.equal(await badge.innerText(),String(pending))
  else assert.equal(await badge.count(),0)
  assert.ok(!(await page.locator('main').textContent()).includes(sample.marker))
  assert.equal(await page.locator('dialog[open]').count(),0)
}

/** 原始记录仅可回看，不能激活答复、验收、批量操作或写入。每次都按所选行判断实际正文归属。 */
async function original(ui,name,expected,label){
  const {page}=ui
  const row=page.locator('.inboxItem').filter({has:page.getByRole('heading',{name,exact:true})})
  await button(row,'查看原项').click()
  const dialog=page.getByRole('dialog',{name:'原始记录',exact:true})
  await dialog.waitFor()
  const text=await dialog.innerText()
  for(const word of [name,'资料 Bot',...expected])assert.ok(text.includes(word),word)
  // 只读凭据不提供任何填写或重新发起操作的能力，原件与其他聊天不能混在一起。
  assert.equal(await dialog.locator('textarea:not([readonly]),input:not([readonly]),[contenteditable=true]').count(),0)
  assert.equal(await dialog.getByRole('button',{name:/确认验收|验收此版本|导出|重新发送|派发/}).count(),0)
  if(name===ui.sample.title)assert.ok(!text.includes(ui.sample.question))
  else assert.ok(!text.includes('本周例会改到周四'))
  await capture(ui,label)
  await button(dialog,'关闭原始记录').click()
  await dialog.waitFor({state:'hidden'})
}

/** 按原类型进入历史，验收完成仅回显原决定。失权后再点同一历史项，连原题、标题及已核实结果都不得显示。 */
async function history(ui,denied){
  const {page,nav,sample}=ui
  await button(nav,'通知记录').click()
  const record=page.locator('dialog[open] .inboxRecord').filter({hasText:'待验收'})
  await button(record,'查看结果').click()
  const dialog=page.getByRole('dialog',{name:'通知结果',exact:true})
  await dialog.waitFor()
  const text=await dialog.innerText()
  assert.ok(!text.includes(sample.marker))
  assert.equal(await dialog.getByRole('button',{name:/验收|导出|派发|查看原项/}).count(),0)
  // 同一引用在失权前后结果不同，不能接受把本轮新状态误读成另一版文档。
  if(denied){
    assert.match(text,/已失效|不再可见|无权/)
    assert.ok(!text.includes(sample.title)&&!text.includes('已验收'))
  }else assert.match(text,/v1 已验收/)
  await capture(ui,denied?'旧通知失权':'旧决定只读')
  await button(dialog,'关闭通知结果').click()
  await dialog.waitFor({state:'hidden'})
}

/** 进入两项未处理列表，筛出文档后检查原段落和版本，关闭原件后保留原筛选条件和计数。 */
async function preview(ui){
  const {page,nav,sample}=ui
  await button(nav,'工作总览').click()
  await page.getByRole('heading',{name:'工作总览',exact:true}).waitFor()
  await list(ui,2,2)
  await capture(ui,'两项待办')
  // 待核实问答和文档均来自同一个资料 Bot，但不共享正文、权限凭据或处理决定。
  await original(ui,'个人资料问答',[sample.question,'未核实'],'原问答待核实')
  await list(ui,2,2)
  await page.getByLabel('事项类型',{exact:true}).selectOption({label:'待验收'})
  await list(ui,1,2)
  await original(ui,sample.title,['v1',sample.marker,'本周例会改到周四','第 1 段'],'文档待验收')
  // 只读返回不得清空筛选、代替用户验收，或把问答计数转入文档。
  await list(ui,1,2)
  assert.equal(await page.getByLabel('事项类型',{exact:true}).inputValue(),'accept')
}

/** 独立连接提交两个同版决定。本窗主动刷新后，验收待办只减少一次，原件转入近期交付。 */
async function accepted(context,ui){
  const {page,sample}=ui
  const reply=await acceptOriginal(context)
  assert.deepEqual(reply,{decisions:1,receipts:2,version:1,same:true})
  await button(page,'刷新').click()
  await list(ui,0,1)
  // 先查旧入口，再切换到近期交付。两个入口不能重新建立验收请求。
  await history(ui,false)
  await button(page,'近期交付').click()
  await list(ui,1,1)
  await original(ui,sample.title,['v1',sample.marker,'已验收'],'近期交付')
  await list(ui,1,1)
  return reply
}

/** 模拟资料 Bot 原权限失效。近期与未处理均清空后，再从历史定位，不接受单纯隐藏旧版按钮。 */
async function revoked(context,ui){
  const {page,sample}=ui
  // 保持已核实的旧结果在前台。独立夹具没有业务广播，补一次同样的无正文变化信号检验就地撤下。
  await button(ui.nav,'通知记录').click()
  const record=page.locator('dialog[open] .inboxRecord').filter({hasText:'待验收'})
  await button(record,'查看结果').click()
  const dialog=page.getByRole('dialog',{name:'通知结果',exact:true})
  await dialog.getByText(/v1 已验收/).waitFor()
  assert.deepEqual(await revokePersonal(context),{visible:0})
  await context.app.evaluate(({app,BrowserWindow},profile)=>{
    if(app.getPath('userData')!==profile||BrowserWindow.getAllWindows().length!==1)throw Error('非本次个人测试窗')
    BrowserWindow.getAllWindows()[0].webContents.send('inbox-change')
  },context.profile)
  await dialog.getByText(/已失效|不再可见|无权/).waitFor()
  assert.doesNotMatch(await dialog.innerText(),/已验收/)
  await button(dialog,'关闭通知结果').click()
  await button(page,'刷新').click()
  await list(ui,0,0)
  await button(page,'待我处理').click()
  await list(ui,0,0)
  // 两组均失权时下一项不可再跳转，历史只保留不透明引用和类别。
  assert.ok(await button(page,'查看下一项').isDisabled())
  assert.ok(!(await page.locator('main').textContent()).includes(sample.title))
  await history(ui,true)
  await list(ui,0,0)
}

/** 每档均为全新库和独立主窗。重复接受走原服务逻辑，撤权仅限合成的个人任职，所有读取均不调用引擎。 */
async function run(width){
  const context=await fixture({queue:true})
  const {app,profile}=context
  try{
    const ui=await prepare(context,width)
    ui.sample=await seedPersonal(context)
    const before=await counts(context)
    assert.deepEqual(before,{问答:2,问答调用:0,模拟任务尝试:1,文档版本:1,验收决定:0,验收回执:0,导出:0,队列尝试:0})
    await preview(ui)
    // 回查原文前后所有业务计数相同。仅明确答复后新增一条验收和两条受理记录。
    assert.deepEqual(await counts(context),before)
    const reply=await accepted(context,ui)
    const after=await counts(context)
    assert.deepEqual(after,{...before,验收决定:1,验收回执:2})
    await revoked(context,ui)
    // 权限变化不能抹去旧决定或触发自动调用。证据不写入确认号、原文或临时目录。
    assert.deepEqual(await counts(context),after)
    assert.deepEqual(ui.errors,[])
    assert.equal(app.windows().length,1)
    return {宽度:width,高度:900,样本标记:ui.sample.marker,执行端:'仅本机合成回执，未调用真实客户端',
      定位前:before,验收后:after,同版两次答复结果一致:reply.same,待办变化:[2,1,0],撤权时已打开结论:'就地撤下',撤权后旧结果:'已失效',阶段:ui.stages}
  }finally{
    // 只退出当前临时窗口，绝不触及其他用户窗口及已有资料库。
    if(app.windows().length){
      await app.evaluate(({app,dialog},profile)=>{
        if(app.getPath('userData')!==profile)throw Error('演练目录已变化')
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
  console.log('HOME-01 个人原件实测通过',width)
}
writeFileSync(join(output,'个人记录.json'),JSON.stringify(results,null,2)+'\n')

import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'

const evidence=resolve('docs/evidence/p2-org')
mkdirSync(evidence,{recursive:true})

/** 仅为本次隔离窗口登记模拟步骤。复用正式影响算法，模拟前先验证数据库与执行者均属测试窗口。 */
async function steps({app,profile,folder},seed){
  return app.evaluate(({app},{profile,folder,seed})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder) throw Error('测试窗口归属错误')
    const {join}=process.getBuiltinModule('node:path')
    const require=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const db=new (require('node:sqlite').DatabaseSync)(join(profile,'bandi-p2.sqlite'),{readOnly:!seed})
    try{
      // 执行和交付均引用实际创建的任职，独立步骤引用另一个成员，保留跨成员依赖对照。
      const project=db.prepare("SELECT id,leadId FROM org_scopes WHERE name='商城甲'").get()
      if(seed){
        const {registerWork}=require('./orgWork.cjs')
        const other=db.prepare('SELECT id FROM org_posts WHERE scope=? AND active=1 AND id<>?').get(project.id,project.leadId)
        db.exec('BEGIN')
        registerWork(db,project.id,{id:'front',title:'前端核对',postId:project.leadId,approvalId:'模拟许可'})
        registerWork(db,project.id,{id:'review',title:'复核前端',postId:other.id,dependsOn:['front']})
        // 正在执行的步骤只能等待核实，独立项不应随另一个任职撤销而暂停。
        registerWork(db,project.id,{id:'running',title:'已启动的检查',postId:project.leadId,state:'running'})
        registerWork(db,project.id,{id:'independent',title:'独立整理',postId:other.id})
        db.exec('COMMIT')
      }
      // 只导出虚构业务状态、数量与布尔值，绝不记录目录、草稿、权限编号或窗口身份。
      const states=db.prepare('SELECT state FROM org_work WHERE scope=? ORDER BY rowid').all(project.id).map(row=>row.state)
      const calls=db.prepare('SELECT count(*) n FROM attempts').get().n
      const count=db.prepare('SELECT count(*) n FROM org_resources WHERE scope=? AND active=1').get(project.id).n
      return {states,calls,count,vacant:!project.leadId}
    }finally{db.close()}
  },{profile,folder,seed})
}

/** 截图遮盖路径所在文字行，保留候选名称与索引来源。每次截图前校验窗口、抽屉及内容没有横向溢出。 */
async function capture({page,width,root},label){
  assert.ok(await page.evaluate(w=>innerWidth===w&&document.documentElement.scrollWidth<=w&&
    [...document.querySelectorAll('.feed,.side,dialog[open],dialog[open] .choices')].every(node=>node.scrollWidth<=node.clientWidth),width))
  await page.screenshot({scale:'css',path:join(evidence,label+'-'+width+'.png'),
    mask:[page.getByText(root)],maskColor:'#d9dbe6'})
}

/** 对虚构父目录先勾两项，排除小程序。确认后从界面回查真实来源和未知模块。 */
async function project(context){
  const {page,click,field}=context
  await click('新建项目')
  await field('项目名称').fill('商城甲')
  await field('选用公共 Bot').check()
  await field('公共 Bot').selectOption({label:'资料 Bot'})
  await click('选择父目录')
  for(const name of ['前端','服务']) await field(name).check()
  assert.equal(await field('小程序').isChecked(),false)
  // 名称可见不代表已授权，未预览选中的子目录时禁止提交。
  assert.ok(await page.getByRole('button',{name:'创建并进入'}).isDisabled())
  await click('预览目录')
  const modal=page.getByRole('dialog',{name:'新建项目'})
  await modal.getByText('已预览 2 个目录').waitFor()
  const contents=await modal.innerText()
  for(const text of ['package.json','go.mod','待识别','未知']) assert.ok(contents.includes(text),text)
  for(const text of ['.env','Cargo.toml','project.config.json']) assert.ok(!contents.includes(text),text)
  // 滚到真实档案区，验证能同时核对候选、模块与确认按钮。
  await modal.locator('.choices').evaluate(node=>node.scrollTop=node.scrollHeight)
  await capture(context,'目录预览')
  await click('创建并进入')
  await page.getByText('项目目录 · 2').waitFor()
  assert.ok(!(await page.locator('main').innerText()).includes('小程序'))
}

/** 只改动前端的一份代码。界面中的模块版本必须局部变化，服务及未知项原样保留。 */
async function refresh({page,click,sample}){
  const entries=page.locator('main .source .reference .small')
  const before=await entries.allTextContents()
  assert.equal(before.length,3)
  writeFileSync(join(sample,'前端/首页.ts'),'export const page = 1')
  await click('刷新索引')
  // 等待旧版本消失，防止只验证了按钮点击而没有看到实际刷新。
  await page.locator('main').getByText(before[0],{exact:true}).waitFor({state:'hidden'})
  const after=await entries.allTextContents()
  assert.notEqual(before[0],after[0])
  assert.deepEqual(before.slice(1),after.slice(1))
  const changed=after.filter((entry,i)=>entry!==before[i]).length
  return {changed,unchanged:after.length-changed}
}

/** 同一公共 Bot 的本地输入按当前任职重建，界面核对明确区分绑定目录与获准目录。 */
async function inputCheck(context,label,source){
  const {page,click}=context
  await click('核对本地输入')
  const modal=page.getByRole('dialog',{name:'本地输入核对'})
  const content=await modal.innerText()
  const original=label==='甲项目输入'
  assert.ok(content.includes('已授权的目录索引 · '+Number(!!source)))
  assert.ok(content.includes('已确认的任职规则 · '+Number(original)))
  for(const value of ['甲的前端说明','仅甲核对版本','package.json']) assert.equal(content.includes(value),original)
  if(source) assert.ok(content.includes(source))
  assert.ok(!content.includes('go.mod'))
  await capture(context,label)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
}

/** 同名目录属于另一个父目录，乙项目复用甲的公共身份后须独立授权，并展示另一份清单。 */
async function anotherProject(context){
  const {root,page,app,click,field}=context
  const parent=join(root,'另一处检出')
  mkdirSync(join(parent,'前端'),{recursive:true})
  writeFileSync(join(parent,'前端','tsconfig.json'),'{}')
  // 脚本只替代系统选择器。本次选择仍需实际勾选、预览并授权，不能复用旧项目的目录编号。
  await app.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]})},parent)
  // 主窗从统一导航回到组织管理，个人空间入口仅在独立副窗保留。
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill('商城乙')
  await field('选用公共 Bot').check()
  await field('公共 Bot').selectOption({label:'资料 Bot'})
  await field('默认引擎').selectOption('Antigravity')
  await click('选择父目录')
  await field('前端').check()
  await click('预览目录')
  await click('创建并进入')
  await click('配置资料 Bot')
  await field(join(parent,'前端')).check()
  await click('确认保存')
  assert.equal(await field('消息草稿').inputValue(),'')
  await inputCheck(context,'乙项目输入','tsconfig.json')
  assert.ok(!(await page.locator('main').innerText()).includes('package.json'))
}

/** 第二个团队只复用身份。未保存输入留在首个团队，切走和返回时都须重验任职。 */
async function anotherTeam({click,field,page}){
  await field('消息草稿').fill('第一团队未保存的内容')
  await click('AI 组织')
  await click('新建团队')
  await field('团队名称').fill('第二团队')
  await click('确认创建团队')
  await click('添加任职')
  await field('公共 Bot').selectOption({label:'资料 Bot'})
  await click('确认任职')
  await click('联系资料 Bot')
  assert.equal(await field('消息草稿').inputValue(),'')
  assert.equal(await page.getByText('仅甲核对版本',{exact:true}).count(),0)
  // 返回原团队，确认本地编辑还在且没有被切换动作自动提交。
  await click('独立团队')
  await click('联系资料 Bot')
  assert.equal(await field('消息草稿').inputValue(),'第一团队未保存的内容')
  await page.getByText('尚未保存',{exact:true}).waitFor()
  await field('消息草稿').fill('')
}

/** 单次覆盖与默认引擎分离。切换到另一个团队时，同一 Bot 不得带入项目规则或草稿。 */
async function isolate(context){
  const {page,click,field,sample}=context
  await click('配置资料 Bot')
  await field(join(sample,'前端')).check()
  await field('需求分析').check()
  await click('确认保存')
  // 专属成员负责对照不受影响的工作。
  await click('添加任职')
  await field('创建专属 Bot').check()
  await field('专属 Bot 名称').fill('小禾')
  await click('确认任职')
  await field('消息草稿').fill('甲的前端说明')
  await field('本次引擎').selectOption('Antigravity')
  await click('保存草稿')
  await field('规则内容').fill('仅甲核对版本')
  await click('确认记忆')
  await page.getByText('仅甲核对版本',{exact:true}).waitFor()
  await capture(context,'项目任职')
  await inputCheck(context,'甲项目输入','package.json')
  await steps(context,true)
  await anotherProject(context)
  // 通过组织管理在个人范围建立团队，不复用本项目的专属成员或默认配置。
  await click('AI 组织')
  await click('新建团队')
  await field('团队名称').fill('独立团队')
  await click('确认创建团队')
  await click('添加任职')
  assert.ok(!(await field('公共 Bot').innerText()).includes('小禾'))
  await field('公共 Bot').selectOption({label:'资料 Bot'})
  await field('默认引擎').selectOption('Antigravity')
  await click('确认任职')
  await click('联系资料 Bot')
  assert.equal(await field('消息草稿').inputValue(),'')
  assert.ok(!(await page.locator('main').innerText()).includes('仅甲核对版本'))
  assert.equal(await field('本次引擎').inputValue(),'')
  assert.match(await field('本次引擎').innerText(),/默认 · Antigravity/)
  await capture(context,'团队对照')
  await inputCheck(context,'团队输入')
  await anotherTeam(context)
  // 切回后确认数据库中的原始任职与引擎覆盖仍可回查。
  await click('商城甲')
  assert.equal(await field('消息草稿').inputValue(),'甲的前端说明')
  assert.equal(await field('本次引擎').inputValue(),'Antigravity')
  assert.match(await field('本次引擎').innerText(),/默认 · Codex/)
  await page.getByText('仅甲核对版本',{exact:true}).waitFor()
}

/** 先取消一次移出，再提交。对照原许可失效、无关项、已启动和下游暂停，撤回后核对磁盘。 */
async function revoke(context){
  const {page,click,sample}=context
  await click('撤销资料 Bot的任职')
  const dialog=page.getByRole('dialog',{name:'撤销任职'})
  await dialog.getByText('确认后受影响的步骤 · 3').waitFor()
  assert.ok(!(await dialog.innerText()).includes('独立整理'))
  await capture(context,'撤任影响')
  await click('取消')
  const before=await steps(context,false)
  assert.deepEqual(before.states,['waiting','waiting','running','waiting'])
  // 再次核对取得新回执，移出后不能在旧联系人输入框继续编辑。
  await click('撤销资料 Bot的任职')
  await click('确认撤销')
  // 详情和主栏都提示空缺，只在主栏核对，避免隐藏的窄屏抽屉被重复匹配。
  await page.locator('main').getByText(/项目负责人待指定/).waitFor()
  assert.equal(await page.getByLabel('消息草稿').count(),0)
  assert.ok(!(await page.locator('main').innerText()).includes('仅甲核对版本'))
  const after=await steps(context,false)
  assert.deepEqual(after.states,['paused','paused','unknown','waiting'])
  assert.ok(after.vacant)
  await page.getByText('原操作许可失效').waitFor()
  // 明确撤回只处理目标未启动项，不能重新派发或自动释放待核实工作。
  await page.locator('.orgStep').filter({hasText:'前端核对'}).getByRole('button',{name:'撤回'}).click()
  await click('确认撤回')
  await page.getByText('已撤回',{exact:true}).waitFor()
  await page.locator('.feed').evaluate(node=>node.scrollTop=node.scrollHeight)
  await capture(context,'等待处理')
  await click('解绑前端')
  await click('确认解绑')
  await page.getByText('项目目录 · 1').waitFor()
  assert.equal(readFileSync(join(sample,'前端/package.json'),'utf8'),'虚构样本')
  const final=await steps(context,false)
  assert.deepEqual(final,{states:['withdrawn','paused','unknown','waiting'],vacant:true,calls:0,count:1})
  return {before,after,final}
}

/** 仅替代系统选框返回值和待办样本。其他交互通过真实受限桥和本地 SQLite。 */
async function run(width){
  const context=await fixture()
  const {app,profile,sample}=context
  try{
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile)
    await app.evaluate(({dialog,BrowserWindow},{width,sample})=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[sample]})
      BrowserWindow.getAllWindows()[0].setContentSize(width,900)
    },{width,sample})
    const page=await app.firstWindow()
    const errors=[]
    page.on('pageerror',error=>errors.push(error.name))
    page.setDefaultTimeout(6000)
    await page.waitForFunction(w=>innerWidth===w,width)
    // 定位真实按钮和可访问输入名，避免同名标题、已隐藏详情及模拟点击造成误判。
    const button=name=>page.getByRole('button',{name,exact:true})
    const click=name=>button(name).click()
    const field=name=>page.getByLabel(name,{exact:true})
    await click('AI 组织')
    await button('新建项目').waitFor()
    assert.equal(await page.locator('aside').isVisible(),width>1120)
    await click('切换详情')
    if(width===1024){
      assert.ok(await button('关闭详情').evaluate(node=>node===document.activeElement))
      await capture({page,width,root:context.root},'任职详情')
      await page.keyboard.press('Escape')
      assert.ok(await button('切换详情').evaluate(node=>node===document.activeElement))
    }else{
      assert.ok(!await page.locator('aside').isVisible())
      await click('切换详情')
    }
    // 每档独立走完相同路径。只有全部断言通过才生成报告。
    const ui={...context,page,width,click,field}
    await project(ui)
    const index=await refresh(ui)
    await isolate(ui)
    const result=await revoke(ui)
    assert.deepEqual(errors,[])
    return {width,index,...result}
  }finally{
    // 失败时只允许这次新建的测试窗口丢弃未提交输入，不能覆盖普通窗口的退出保护。
    await app.evaluate(({app,dialog},profile)=>{
      if(app.getPath('userData')!==profile) throw Error('测试窗口归属错误')
      dialog.showMessageBoxSync=()=>1
    },profile)
    await app.close()
  }
}

/** 手动预览复用独立空库，只提供本次虚构父目录。普通资料选框取消，不授予访问真实文件的能力。 */
async function preview(){
  const {app,profile,sample}=await fixture()
  try{
    await app.evaluate(({app,dialog},{profile,sample})=>{
      if(app.getPath('userData')!==profile) throw Error('测试窗口归属错误')
      dialog.showOpenDialog=async(_window,options)=>options.properties.includes('openDirectory')?
        {canceled:false,filePaths:[sample]}:{canceled:true,filePaths:[]}
    },{profile,sample})
    // 仅自动打开组织页，项目与成员均由用户选择。
    const page=await app.firstWindow()
    await page.getByRole('button',{name:'AI 组织'}).click()
    await page.getByRole('button',{name:'新建项目'}).waitFor()
    // 有副窗时主窗先关闭仍可能有未保存编辑。等应用退出，避免脚本提前结束另一窗口。
    const closed=app.waitForEvent('close',{timeout:0})
    if(process.argv.includes('--check-preview')){
      const opened=app.waitForEvent('window')
      // 普通导航在原窗切页，只有明确展开窗口选项才可进入副窗演练。
      await page.getByRole('button',{name:'窗口选项',exact:true}).click()
      await page.getByRole('button',{name:'另开组织窗口'}).click()
      const side=await opened
      // 自动核对主窗退出后副窗仍能独立操作，且只能访问本次虚构目录。
      await side.getByRole('button',{name:'新建项目'}).waitFor()
      await page.close()
      await side.getByRole('button',{name:'新建项目'}).click()
      await side.getByRole('button',{name:'取消',exact:true}).click()
      await side.getByRole('button',{name:'关闭组织窗口'}).click()
    }
    await closed
  }finally{if(app.windows().length) await app.close()}
}

if(process.argv.includes('--preview')) await preview()
else{
  const results=[]
  for(const width of [1440,1280,1024]){
    results.push(await run(width))
    console.log('ORG-01 实窗通过',width)
  }
  writeFileSync(join(evidence,'核验结果.json'),JSON.stringify(results,null,2)+'\n')
}

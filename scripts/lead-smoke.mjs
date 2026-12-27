import assert from 'node:assert/strict'
import {mkdirSync,statSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'

const output=resolve('docs/evidence/p2-lead')
const preview=process.argv.includes('--preview')
mkdirSync(output,{recursive:true})

/** 只在本轮独立测试库注入两项已确认任务，申请、拒绝和等待均是虚构初态，后续决定全部经过界面。 */
async function observe({app,profile,folder},seed=false){
  return app.evaluate(({app},{profile,folder,seed})=>{
    if(app.getPath('userData')!==profile||app.getAppPath()!==folder) throw Error('隔离窗口不匹配')
    const {join}=process.getBuiltinModule('node:path')
    const load=process.getBuiltinModule('node:module').createRequire(join(folder,'main.cjs'))
    const db=new (load('node:sqlite').DatabaseSync)(join(profile,'bandi-p2.sqlite'),{readOnly:!seed})
    try{
      const project=db.prepare("SELECT * FROM org_scopes WHERE kind='project'").get()
      if(!project) return {projects:0,bots:db.prepare('SELECT count(*) AS n FROM org_bots').get().n}
      const scope=project.id
      const {registerLeadTask,taskCards}=load('./leadTasks.cjs')
      if(seed){
        const {registerWork}=load('./orgWork.cjs')
        const posts=db.prepare('SELECT p.id,b.name FROM org_posts p JOIN org_bots b ON p.botId=b.id WHERE p.scope=?').all(scope)
        const ids=Object.fromEntries(posts.map(row=>[row.name,row.id]))
        db.exec('BEGIN')
        // 导出任务由研发交付。测试申请明确被拒；另一项工作仍等原联系人核对。
        registerWork(db,scope,{id:'test',planId:'export',title:'运行导出测试',postId:ids.小禾,approvalId:'模拟拒绝'})
        db.prepare("UPDATE org_work SET state='paused',reason='测试请求已拒绝，等待处理。' WHERE scope=? AND id='test'").run(scope)
        registerWork(db,scope,{id:'proof',planId:'export',title:'核对字段',postId:ids.小林,approvalId:'待批样本'})
        registerLeadTask(db,scope,{taskId:'A01',planId:'export',version:1,title:'修复导出列错位',
          proposerId:ids.小林,deliveryId:ids.研发,refusedWorkIds:['test']})
        // 第二项验证兼任与独立执行。换任后原负责人仍承担交付责任，不替换独立步骤执行者。
        registerWork(db,scope,{id:'other',planId:'notes',title:'整理依据',postId:ids.研发})
        registerLeadTask(db,scope,{taskId:'A02',planId:'notes',version:1,title:'整理评审记录',
          proposerId:ids.小林,deliveryId:ids.小林})
        db.exec('COMMIT')
      }
      // 仅归档虚构署名、原版本、状态和计数，不保存窗口标识、数据库地址或草稿正文。
      const cards=taskCards(db,scope)
      const names=cards.map(row=>[row.taskId,row.proposer,row.delivery.name,row.version])
      const steps=db.prepare('SELECT state FROM org_work WHERE scope=? ORDER BY rowid').all(scope).map(row=>row.state)
      const terms=db.prepare('SELECT name FROM org_lead_terms WHERE scope=? ORDER BY leadRevision').all(scope).map(row=>row.name)
      const calls=db.prepare('SELECT count(*) n FROM attempts').get().n
      return {terms,names,steps,calls,revision:project.leadRevision}
    }finally{db.close()}
  },{profile,folder,seed})
}

/** 通过可访问名称操作真实界面。双窗分别校验内容尺寸，避免对着另一个窗口截取证据。 */
function controls(page,width,capture=true){
  page.setDefaultTimeout(6000)
  const button=name=>page.getByRole('button',{name,exact:true})
  const click=name=>button(name).click()
  const field=name=>page.getByLabel(name,{exact:true})
  const card=id=>page.locator('[data-task-id="'+id+'"]')
  /** 检查窗口、抽屉和对话框宽度，截图只含虚构项目和无目录样本。 */
  async function shot(label){
    if(!capture) return
    assert.ok(await page.evaluate(w=>innerWidth===w&&document.documentElement.scrollWidth<=w&&
      [...document.querySelectorAll('.feed,.side,dialog[open],dialog[open] .choices')].every(node=>node.scrollWidth<=node.clientWidth),width))
    await page.screenshot({scale:'css',path:join(output,label+'-'+width+'.png')})
  }
  return {page,button,click,field,card,shot}
}

/** 建立无目录轻项目。先取消一次，再确认首位专属负责人，并准备独立交付和换任人选。 */
async function create(context,ui){
  const {page,click,field,shot}=ui
  await click('AI 组织')
  await click('新建项目')
  await field('项目名称').fill('放弃的项目')
  await field('专属 Bot 名称').fill('不保留')
  await click('取消')
  assert.deepEqual(await observe(context),{projects:0,bots:2})
  await click('新建项目')
  await field('项目名称').fill('商城')
  await field('专属 Bot 名称').fill('小林')
  await click('创建并进入')
  await page.getByText(/项目负责人对话.*可见资料 0/).waitFor()
  await shot('首任')
  await field('消息草稿').fill('只留在第一任期的草稿')
  await click('保存草稿')
  await field('规则内容').fill('小林的核对习惯')
  await click('确认记忆')
  await page.getByText('小林的核对习惯',{exact:true}).waitFor()
  // 未授予目录、团队或操作权限，三位新成员只在本项目有普通任职。
  for(const name of ['小周','小禾','研发']){
    await click('添加任职')
    await field('创建专属 Bot').check()
    await field('专属 Bot 名称').fill(name)
    await click('确认任职')
    await ui.button('联系'+name).waitFor()
  }
  for(const name of ['小林','小周','小禾','研发']){
    await click('联系'+name)
    const direct=page.getByRole('region',{name:'成员对话'})
    await direct.waitFor()
    assert.ok((await direct.innerText()).includes(name+' · 商城'))
    assert.equal(await field('消息草稿').inputValue(),'')
  }
  const before=await observe(context,true)
  await click('商城')
  assert.equal(await field('消息草稿').inputValue(),'只留在第一任期的草稿')
  // 主窗统一导航直接回到主会话，防止把上一次选中的个人联系人当作任务列表。
  await click('主会话')
  await ui.card('A02').getByText('联系负责人兼交付人').waitFor()
  await shot('主会话兼任')
  return before
}

/** 两个窗口均在同一任期取得独立预览，首个确认后再递交旧决定，核对实际冲突与重新选择。 */
async function race(context,main,width,concurrent){
  const {app}=context
  await main.click('AI 组织')
  const opened=app.waitForEvent('window')
  // 换任冲突需显式使用窗口选项，普通项目导航始终复用主窗。
  await main.click('窗口选项')
  await main.click('另开组织窗口')
  const page=await opened
  const side=controls(page,width)
  await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows().forEach(win=>win.setContentSize(width,900)),width)
  for(const [ui,name] of [[main,'小周'],[side,'小禾']]){
    await ui.click('商城')
    await ui.click('更换负责人')
    await ui.field('候选负责人').selectOption({label:name})
    await ui.click('预览换任')
    await ui.button('确认换任').waitFor()
  }
  // 加测两窗并发点击。先后顺序不固定，只按持久化任期核对赢家与另一窗口的冲突。
  if(concurrent){
    await Promise.all([main.click('确认换任'),side.click('确认换任')])
    await Promise.race([main.button('重新核对').waitFor(),side.button('重新核对').waitFor()])
    const result=await observe(context)
    assert.equal(result.revision,2)
    const first=result.terms[1]==='小周'
    const winner=first?main:side,loser=first?side:main
    await winner.page.getByText('项目负责人 · '+result.terms[1]+' · v2',{exact:true}).waitFor()
    await loser.button('重新核对').waitFor()
    assert.equal(await winner.button('重新核对').count(),0)
    await loser.shot('并发确认')
    return result
  }
  await main.shot('换任核对')
  await main.click('确认换任')
  await main.page.getByText('项目负责人 · 小周 · v2',{exact:true}).waitFor()
  assert.equal(await main.field('消息草稿').inputValue(),'')
  assert.ok(!(await main.page.locator('main').innerText()).includes('小林的核对习惯'))
  // 只允许提交原窗口的旧版本，不能自动重试或把原选择覆盖在新的现任上。
  await page.getByText(/任职已变化。原选择/).waitFor()
  await side.click('确认换任')
  await side.button('重新核对').waitFor()
  assert.match(await page.getByRole('alert').innerText(),/原选择.*小禾/)
  await side.shot('冲突')
  await side.click('重新核对')
  assert.equal(await side.field('候选负责人').locator('option:checked').innerText(),'小禾')
  await side.click('取消')
  await Promise.all([page.waitForEvent('close'),side.click('关闭组织窗口')])
  const changed=await observe(context)
  assert.deepEqual(changed.terms,['小林','小周'])
  return changed
}

/** 从主会话按任务和角色分别直达。保存两类意图后核对原卡、原申请人和暂停步骤没有变化。 */
async function contacts(ui){
  const {page,click,card,field,shot}=ui
  await click('任期历史')
  await click('查看第1次任职')
  await page.getByText('只留在第一任期的草稿',{exact:true}).waitFor()
  await shot('原任期')
  await page.keyboard.press('Escape')
  await click('主会话')
  await card('A01').getByText('小周',{exact:true}).waitFor()
  await shot('换任后主会话')
  await card('A01').getByText('查看任务').click()
  await card('A01').getByText(/操作申请人.*小禾.*已拒绝/).waitFor()
  assert.equal(await field('消息草稿').count(),0)
  await card('A01').evaluate(node=>node.scrollIntoView({block:'center'}))
  // 宽屏右栏与窄屏抽屉均以原任务为目标，不能只显示换任后的项目联系人。
  if(await page.locator('aside').isVisible()){
    assert.match(await page.locator('aside').innerText(),/任务详情[\s\S]*修复导出列错位/)
  }else{
    await click('切换详情')
    const info=page.getByRole('dialog',{name:'任务详情'})
    assert.ok((await info.innerText()).includes('修复导出列错位'))
    await shot('任务抽屉')
    await page.keyboard.press('Escape')
  }
  await shot('原任务')
  await click('主会话')
  // 同窗导航在切页两侧都可见，先核对当前标题和主会话原卡，避免误点仍在卸载的项目内联系入口。
  await page.locator('main .top').getByRole('heading',{name:'主会话',exact:true}).waitFor()
  await card('A01').getByText('查看任务',{exact:true}).waitFor()
  for(const [action,name,mode] of [['联系项目负责人','小周','仅讨论'],['联系交付人','研发','拟原方案变更']]){
    await card('A01').getByText(action,{exact:true}).click()
    const dialog=page.getByRole('dialog',{name:'联系任务成员'})
    await dialog.waitFor()
    assert.ok((await dialog.innerText()).includes(name))
    assert.equal(await field('任务联系草稿').inputValue(),'')
    await click(mode)
    await field('任务联系草稿').fill('核对'+name+'负责的范围')
    await dialog.getByText('保存草稿',{exact:true}).click()
    await dialog.getByText('草稿已保存',{exact:true}).waitFor()
    if(name==='研发') await shot('交付人')
    await page.keyboard.press('Escape')
    await click('主会话')
  }
  await click('AI 组织')
  await click('商城')
}

/** 单独撤任才暂停依赖工作。现任移出形成空缺，补任后新对话不复用原任的草稿和规则。 */
async function revoke(context,ui){
  const {page,click,field,shot}=ui
  await click('撤销小林的任职')
  await page.getByText('确认后受影响的步骤 · 1').waitFor()
  await click('确认撤销')
  await ui.card('A01').getByText(/操作申请人.*小林.*已失效/).waitFor()
  const revoked=await observe(context)
  assert.deepEqual(revoked.steps,['paused','paused','waiting'])
  await click('撤销小周的任职')
  await click('确认撤销')
  await ui.button('补任负责人').waitFor()
  assert.equal(await field('消息草稿').count(),0)
  await page.locator('.feed').evaluate(node=>node.scrollTop=0)
  await shot('待指定')
  await click('补任负责人')
  await field('候选负责人').selectOption({label:'小禾'})
  await click('预览换任')
  await click('确认补任')
  await page.getByText('项目负责人 · 小禾 · v4',{exact:true}).waitFor()
  assert.equal(await field('消息草稿').inputValue(),'')
  await click('核对本地输入')
  await page.getByText('已确认的任职规则 · 0',{exact:true}).waitFor()
  await shot('补任后')
  await page.keyboard.press('Escape')
  await click('任期历史')
  assert.ok(await ui.button('查看第1次任职').isDisabled())
  await page.keyboard.press('Escape')
  return {revoked,final:await observe(context)}
}

/** 每档使用独立服务和两个受限 Electron 窗口，所有样本保留在新临时目录中。 */
async function run(width,concurrent=false){
  const context=await fixture()
  const {app,profile}=context
  const errors=[]
  try{
    await app.evaluate(({app,BrowserWindow,dialog},{profile,width})=>{
      if(app.getPath('userData')!==profile) throw Error('试验目录不匹配')
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
      BrowserWindow.getAllWindows()[0].setContentSize(width,900)
    },{profile,width})
    const page=await app.firstWindow()
    // 详情切回主会话会卸载任务卡。同步核对两个窗口的渲染错误，防止只验证先前已出现的任务文字。
    page.on('pageerror',error=>errors.push(error.name))
    app.on('window',side=>side.on('pageerror',error=>errors.push(error.name)))
    const before=await create(context,controls(page,width,!preview&&!concurrent))
    // 手动演练停在两份主会话卡片。不写验收证据，用户自行换任或关闭窗口。
    if(preview){
      if(!process.argv.includes('--check-preview')) await app.waitForEvent('close',{timeout:0})
      return
    }
    // 并发组仅跳过重复的建项截图。副窗先成功时冲突出现在主窗，两边都须允许保存失败方证据。
    const main=controls(page,width)
    const changed=await race(context,main,width,concurrent)
    assert.deepEqual(changed.names,before.names)
    assert.deepEqual(changed.steps,before.steps)
    if(concurrent) return {width,before,changed}
    await contacts(main)
    assert.deepEqual(await observe(context),changed)
    const {revoked,final}=await revoke(context,main)
    assert.deepEqual(final.terms,['小林','小周','待指定','小禾'])
    assert.deepEqual(final.names,before.names)
    assert.equal(final.calls,0)
    return {width,before,changed,revoked,final}
  }finally{
    if(app.windows().length){
      // 仅本次临时进程在断言失败时允许关闭，普通应用未保存输入保护不受影响。
      await app.evaluate(({app,dialog},root)=>{
        if(app.getPath('userData')!==root) throw Error('试验目录不匹配')
        dialog.showMessageBoxSync=()=>1
      },profile)
      await app.close()
    }
    assert.deepEqual(errors,[])
  }
}

if(preview) await run(1280)
else{
  const results=[]
  for(const width of [1440,1280,1024]){
    results.push(await run(width))
    console.log('LEAD-01 双窗口通过',width)
  }
  // 不允许上轮遗留截图掩盖本次缺证。以并发组启动时点核对冲突图确实重新生成。
  const started=Date.now()
  const concurrent=await run(1280,true)
  assert.ok(statSync(join(output,'并发确认-1280.png')).mtimeMs>=started)
  writeFileSync(join(output,'核验结果.json'),JSON.stringify({results,concurrent},null,2)+'\n')
}

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'

const evidence=resolve('docs/evidence/p2-queue')
mkdirSync(evidence,{recursive:true})

/** 每个窗口分别选中具体任务与回合，不能因两个窗口同时显示同名工作而替另一窗做决定。 */
function desk(page,tasks){
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  const [a,b,personal]=tasks.map(task=>panel.locator('[data-queue-task="'+task.taskId+'"]'))
  const question=panel.locator('[data-queue-task=""]')
  const row=(card,index=0)=>card.locator('[data-queue-item]').nth(index)
  const details=panel.locator('.queueDetails')
  const input=details.getByLabel('下一条内容',{exact:true})
  return {page,panel,a,b,personal,question,first:row(a),next:row(a,1),other:row(b),details,input}
}

/** 只点击目标行或决定框内的准确名称，不按按钮位置操作。 */
function button(root,name){
  return root.getByRole('button',{name,exact:true})
}

/** 用卡片和名额的实际显示作为同步信号。另一窗口更新不会自动替用户重开决定。 */
async function state(ui,first,next,occupied){
  await ui.first.getByText(first,{exact:true}).waitFor()
  if(next)await ui.next.getByText(next,{exact:true}).waitFor()
  await ui.panel.getByText('并发名额　'+occupied+' / 2',{exact:true}).waitFor()
}

/** 只取当前弹窗展示的状态与尝试数，不导出内部标识、线程、目录或其他窗口内容。 */
async function snapshot(ui){
  const rows=await ui.panel.locator('[data-queue-item]').evaluateAll(nodes=>nodes.map(node=>({
    标题:node.querySelector('b').textContent,状态:node.querySelector('.pill').textContent,
    执行:node.querySelector('p').textContent
  })))
  const occupancy=await ui.panel.locator('.queueToolbar b').innerText()
  return {观察时间:new Date().toISOString(),名额:occupancy,条目:rows}
}

/** 在真实窗口尺寸核对横向滚动、弹窗操作区和错误提示，完整截图不裁剪。 */
async function capture(ui,width,label,stages){
  const overflow=await ui.page.evaluate(expected=>{
    if(innerWidth!==expected||innerHeight!==900)return ['尺寸不符',innerWidth,innerHeight]
    const selectors='.side,.feed,dialog[open],dialog[open] .choices,.queueBoard,.queueCard,.queueItem,.queueToolbar,.queueButtons'
    const nodes=[document.documentElement,...document.querySelectorAll(selectors)]
    return nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.clientWidth,n.scrollWidth])
  },width)
  // 截图只记录本次观察时点，交互是否生效还要对照另一窗口的行状态和占用。
  assert.deepEqual(overflow,[],label)
  assert.equal(await ui.panel.getByRole('alert').count(),0)
  const file='双窗-'+label+'-'+width+'.png'
  await ui.page.screenshot({scale:'css',path:join(evidence,file)})
  stages.push({阶段:label,截图:file,横向溢出:overflow,...await snapshot(ui)})
}

/** 主窗只允许两个项目占用名额。个人清单尚无额度，普通问答单独暂停，以便核实停止后名额确实减少。 */
async function prepare(ui,question){
  const {page,panel,a,b,other}=ui
  await button(page,'执行队列').click()
  await panel.getByLabel('并发名额',{exact:true}).fill('2')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  // 只给商城和订单额度，个人清单在核停后也不能接走刚释放的名额。
  for(const card of [a,b]){
    await card.getByLabel('追加调用数',{exact:true}).fill('3')
    await button(card,'追加额度').click()
    await card.getByText('已用 0 / 3 次　预留 0 次',{exact:true}).waitFor()
  }
  // 两个项目分别执行首回合，普通问题不得成为第三份项目授权或进入副窗。
  await button(panel,'调度就绪项').click()
  await state(ui,'执行中',null,2)
  await other.getByText('执行中',{exact:true}).waitFor()
  await panel.getByLabel('普通问题',{exact:true}).fill(question)
  await button(panel,'受理问题').click()
  // 在首问实际排队后暂停，保留一条副窗不得看到的记录，同时排除它接替商城的可能。
  await ui.question.getByText('等待名额',{exact:true}).waitFor()
  await button(ui.question,'暂停').click()
  await button(panel,'确认暂停').click()
  await ui.question.locator('[data-queue-item] .pill').getByText('已暂停',{exact:true}).waitFor()
}

/** 不仅核对当前任务卡，还检查队列事件与输入框。导航栏仍可列项目名称，但副窗不能汇总其他任务。 */
async function isolated(ui,card,forbidden){
  await card.waitFor()
  assert.equal(await ui.panel.locator('[data-queue-task]').count(),1)
  assert.equal(await button(ui.panel,'设置名额').count(),0)
  assert.equal(await ui.panel.getByLabel('普通问题',{exact:true}).count(),0)
  // 输入框实时值可能不在节点文本里，额外核对它，防止跨项目带入草稿仍被判为通过。
  const text=await ui.panel.evaluate(node=>[node.textContent,...[...node.querySelectorAll('textarea,input')].map(n=>n.value)].join('\n'))
  for(const value of forbidden)assert.ok(!text.includes(value),'副窗出现其他范围内容')
}

/** 点击输入后核对焦点和已有内容。当前窗口的未发稿不得自动成为另一个窗口的同会话输入。 */
async function compose(ui,expected,text){
  await button(ui.first,'下一条').click()
  assert.equal(await ui.input.inputValue(),expected)
  if(expected!==text)await ui.input.fill(text)
  else await ui.input.focus()
  assert.ok(await ui.input.evaluate(node=>node===document.activeElement))
}

/** 主窗只追加额度，让同一回合在副窗原位刷新。正文、选区和焦点都应保留，不能以重填掩盖重挂。 */
async function editing(main,side,marks,shot){
  await compose(side,'',marks.draft)
  await side.input.evaluate(node=>node.setSelectionRange(1,4))
  await main.a.getByLabel('追加调用数',{exact:true}).fill('1')
  await button(main.a,'追加额度').click()
  // 以副窗用量确认本次变更已传达，避免在旧视图上误判输入保持。
  await side.a.getByText('已用 1 / 4 次　预留 0 次',{exact:true}).waitFor()
  const selection=await side.input.evaluate(node=>[node===document.activeElement,node.selectionStart,node.selectionEnd])
  assert.deepEqual(selection,[true,1,4])
  assert.equal(await side.input.inputValue(),marks.draft)
  await shot(side,'副窗编辑保留')
}

/** 副窗核对时尚无后续。主窗另行追加后只能回到列表重选，不允许旧按钮再确认。 */
async function invalidate(main,side,marks,shot){
  await button(side.panel,'返回队列').click()
  await button(side.first,'打断').click()
  await side.details.getByText('仅当前条目',{exact:true}).waitFor()
  const confirm=button(side.panel,'确认打断')
  const old=await confirm.elementHandle()
  // 明确聚焦待确认按钮再切换窗口。另一窗口不能取得尚未参与本次提交的副窗草稿。
  await confirm.focus()
  assert.ok(await confirm.evaluate(node=>node===document.activeElement))
  await compose(main,'',marks.next)
  await button(main.panel,'加入队列').click()
  // 先等主窗受理，再观察副窗主动失效，不提前手动刷新掩盖通知丢失。
  await state(main,'执行中','等待前序',2)
  await side.details.getByText('原条目已变化，请返回队列重新选择。',{exact:true}).waitFor()
  // 旧控件即使曾有键盘焦点也应被移除，不能通过回车触发过期打断。
  assert.equal(await old.evaluate(node=>node.isConnected),false)
  await old.dispose()
  assert.equal(await confirm.count(),0)
  await state(side,'执行中','等待前序',2)
  await shot(side,'旧打断失效')
  // 重新选择前主动刷新，核对新加入的后续确实已在最新影响范围内。
  await button(side.panel,'返回队列').click()
  await button(side.panel,'刷新队列').click()
  // 仅重新打开当前入口的文字，不能把主窗提交的第二条覆盖到本地未发稿。
  await compose(side,marks.draft,marks.draft)
  await button(side.panel,'返回队列').click()
  await button(side.first,'打断').click()
  await side.details.getByText(/第 2 条/).waitFor()
  await shot(side,'重新核对影响')
}

/** 打断请求与核停分开观察，两窗应同时保留原占用，只有独立的停止事实才能归还名额。 */
async function interrupt(main,side,marks,shot){
  await button(side.panel,'确认打断').click()
  for(const ui of [side,main])await state(ui,'停止中','已暂停',2)
  await shot(main,'主窗保留占用')
  // 从主窗单独核停，副窗应自行观察到名额减少，订单的执行不能被一起停止。
  await button(main.first,'模拟已停止').click()
  for(const ui of [main,side])await state(ui,'已停止','已暂停',1)
  await main.other.getByText('执行中',{exact:true}).waitFor()
  // 两窗的首回合、未启动的第二条、执行者和显示次数必须与主窗完全相同。
  const [global,local]=await Promise.all([snapshot(main),snapshot(side)])
  assert.deepEqual(global.条目.slice(0,2),local.条目)
  assert.match(local.条目[0].执行,/尝试 1 次/)
  assert.match(local.条目[1].执行,/尝试 0 次/)
  await shot(main,'主窗核停')
  // 停止后只保留副窗原稿用于复制，不能再向已停止的回合追加，主窗也没有这份稿。
  await button(side.a,'查看未发稿').click()
  assert.equal(await side.input.inputValue(),marks.draft)
  assert.ok(await side.input.evaluate(node=>node.readOnly))
  // 只读状态下不能留发送入口，另一窗也不能取得本地稿的入口。
  assert.equal(await button(side.panel,'加入队列').count(),0)
  assert.equal(await button(main.a,'查看未发稿').count(),0)
  await shot(side,'副窗只读旧稿')
}

/** 原窗口切到订单项目后，复查其工作与输入，再由订单窗口结束模拟，双窗不得恢复商城草稿。 */
async function switchProject(main,side,marks,shot){
  await button(side.panel,'关闭执行队列').click()
  await button(side.page,'B 订单').click()
  await button(side.page,'执行队列').click()
  await side.other.getByText('执行中',{exact:true}).waitFor()
  await isolated(side,side.b,['A 商城','小林','个人空间','普通问答',...Object.values(marks)])
  // 列表隔离不足以证明编辑隔离。打开订单的同名输入框，核对空值和未发稿入口。
  await button(side.other,'下一条').click()
  assert.equal(await side.input.inputValue(),'')
  assert.equal(await button(side.panel,'查看未发稿').count(),0)
  await shot(side,'切到订单')
  // 订单有自己的终态，结束后两窗观察到全局占用归零，商城第二条仍须明确恢复。
  await button(side.panel,'返回队列').click()
  await button(side.other,'模拟完成').click()
  for(const ui of [side,main]){
    await ui.other.getByText('已完成',{exact:true}).waitFor()
    await ui.panel.getByText('并发名额　0 / 2',{exact:true}).waitFor()
  }
  // 全局名额变化会通知两个窗口，再查一次商城暂停状态与订单可见范围。
  await state(main,'已停止','已暂停',0)
  await isolated(side,side.b,['A 商城','小林','个人空间','普通问答',...Object.values(marks)])
  await shot(main,'全部释放')
}

/** 每档独立试验包和全新虚构库。区分真实窗口操作与模拟端事实，不连接外部客户端。 */
async function run(width){
  const {app,profile}=await fixture({queue:true})
  const errors=[],stages=[]
  const marks={draft:'仅副窗保留 '+randomUUID().slice(0,8),next:'主窗追加登录检查 '+randomUUID().slice(0,8),
    question:'今天星期几？ '+randomUUID().slice(0,8)}
  /** 锁定这一次临时窗口的尺寸，目录选择一律取消，不接触已存在的业务目录。 */
  async function size(){
    await app.evaluate(({app,dialog,BrowserWindow},{profile,width})=>{
      if(app.getPath('userData')!==profile)throw Error('隔离目录不匹配')
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
      for(const win of BrowserWindow.getAllWindows())win.setContentSize(width,900)
    },{profile,width})
  }
  /** 两个窗口独立监听脚本异常，任何一端失败均不作为通过证据。 */
  function watch(page){
    page.setDefaultTimeout(8000)
    page.on('pageerror',error=>errors.push(error.message))
    return page
  }
  try{
    await size()
    const page=watch(await app.firstWindow())
    const tasks=await seedQueue(page)
    // 普通导航只切换当前页。先订阅再从窗口选项实际开窗，避免把同窗切页当成第二个独立窗口。
    const opened=app.waitForEvent('window')
    await button(page,'窗口选项').click()
    await button(page,'另开组织窗口').click()
    const other=watch(await opened)
    await size()
    const main=desk(page,tasks),side=desk(other,tasks)
    const shot=(ui,label)=>capture(ui,width,label,stages)
    // 主窗已经同时出现两个项目、个人清单和普通问答，副窗才打开项目，避免空清单误报隔离成功。
    await prepare(main,marks.question)
    await button(other,'A 商城').click()
    await button(other,'执行队列').click()
    await state(side,'执行中',null,2)
    await isolated(side,side.a,['B 订单','小谭','个人空间','普通问答',marks.question])
    // 先观察不影响原决定的额度变化，再用新增后续触发影响变更，两种刷新都不能覆盖草稿。
    await editing(main,side,marks,shot)
    await invalidate(main,side,marks,shot)
    await interrupt(main,side,marks,shot)
    await switchProject(main,side,marks,shot)
    assert.deepEqual(errors,[])
    return {宽度:width,高度:900,样本标记:marks,异窗刷新:'焦点、正文与选区保留',旧确认按钮:'已移除',副窗原稿:'只读且未进入订单',
      实际客户端调用:'未发起，仅本机模拟',阶段:stages}
  }catch(error){
    // 只摘取本档窗口的状态与提示，任一端出错都不能继续生成通过记录。
    for(const page of app.windows())console.error(width,errors,
      await page.locator('dialog[open] .pill,dialog[open] .warm,[role="alert"]').allTextContents())
    throw error
  }finally{
    // 仅关闭本轮试验窗口，不以进程名或全局配置清理任何用户窗口。
    if(app.windows().length){
      await app.evaluate(({app,dialog},profile)=>{
        if(app.getPath('userData')!==profile)throw Error('试验窗口已变化')
        dialog.showMessageBoxSync=()=>1
      },profile)
      await app.close()
    }
  }
}

const results=[]
for(const width of [1440,1280,1024]){
  results.push(await run(width))
  console.log('QUEUE-01 双窗实测通过',width)
}
writeFileSync(join(evidence,'双窗记录.json'),JSON.stringify(results,null,2)+'\n')

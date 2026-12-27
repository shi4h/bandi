import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'
import {checkWithdraw} from './queue-withdraw.mjs'
import {queueSnapshot} from './queue-observe.mjs'
import {checkDependencies} from './queue-dependencies.mjs'

const preview=process.argv.includes('--preview')
const evidence=resolve('docs/evidence/p2-queue')
if (!preview) mkdirSync(evidence,{recursive:true})

/** 控件锚定到对应任务或回合，避免在同名的项目、按钮和嵌套记录上读错状态。 */
function button(root,name) {
  return root.getByRole('button',{name,exact:true})
}

/** 只检查本次实窗的页面、工作栏和对话框。截图不得靠裁切隐藏溢出。 */
function recorder(page,width,capacity) {
  return async label=>{
    const errors=await page.evaluate(width=>{
      if (innerWidth!==width||innerHeight!==900) return ['窗口尺寸不符',innerWidth,innerHeight,width]
      const nodes=[document.documentElement,...document.querySelectorAll(
        '.feed,.side,dialog[open],dialog[open] .choices,.queueBoard,.queueItem,.queueToolbar,.queueCard')]
      return nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>[n.className,n.scrollWidth,n.clientWidth])
    },width)
    assert.deepEqual(errors,[],label)
    assert.equal(await page.locator('dialog[open] [role="alert"]').count(),0,label)
    await page.screenshot({scale:'css',path:join(evidence,capacity+'名额-'+label+'-'+width+'.png')})
  }
}

/** 按已确认任务编号定位卡片，普通问答单独成组。返回实窗操作和状态采集方法，另用本地记录核对时序。 */
function desk(page,observations,shot) {
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  const stages=[]
  const cards=observations.map(o=>panel.locator('[data-queue-task="'+o.taskId+'"]'))
  const [a,b,p]=cards
  const q=panel.locator('[data-queue-task=""]')
  const rows=card=>card.locator('[data-queue-item]')
  const all=panel.locator('[data-queue-item]')
  const state=(row,text)=>row.getByText(text,{exact:true}).waitFor()
  /** 只从实际卡片采集状态。截图前将目标置于可视区域，保留滚动条与完整窗体。 */
  async function capture(label,focus) {
    if (focus) await focus.evaluate(node=>node.scrollIntoView({block:'center'}))
    const entries=await all.evaluateAll(nodes=>nodes.map(node=>({
      title:node.querySelector('b').textContent,status:node.querySelector('.pill').textContent,
      attempt:node.querySelector('p').textContent,reason:node.querySelector('.queueReason')?.textContent
    })))
    // 这是界面观察时间，不用它反推开始或停止发生的准确时点。
    stages.push({label,at:new Date().toISOString(),entries})
    await shot(label)
  }
  /** 普通问题使用独立文本，检查一次受理没有多出任务。不得借普通输入框调用任何正式聊天。 */
  async function ask(text,n) {
    await panel.getByLabel('普通问题',{exact:true}).fill(text)
    await button(panel,'受理问题').click()
    await rows(q).nth(n-1).waitFor()
    assert.equal(await panel.locator('[data-queue-task]:not([data-queue-task=""])').count(),3)
    assert.equal(await panel.getByLabel('普通问题',{exact:true}).inputValue(),'')
  }
  return {page,panel,stages,cards,ask,a,b,p,q,rows,state,capture,shot,
    first:rows(a).first(),other:rows(b).first(),personal:rows(p).first()}
}

/** 用户明确给出本轮并发与每任务额度。确认本身和设置次数均不得产生一次模拟启动。 */
async function begin(ui,capacity) {
  const {page,panel,first,other,personal,cards,state,capture,ask,rows,q}=ui
  await button(page,'执行队列').click()
  await panel.getByLabel('并发名额',{exact:true}).fill(String(capacity))
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / '+capacity,{exact:true}).waitFor()
  // 商城上限覆盖首轮、重试和后续输入，其他两项各只给一次。
  for (const [i,card] of cards.entries()) {
    const amount=i===0?3:1
    await card.getByLabel('追加调用数',{exact:true}).fill(String(amount))
    await button(card,'追加额度').click()
    await card.getByText('已用 0 / '+amount+' 次　预留 0 次',{exact:true}).waitFor()
  }
  // 额度只说明允许次数。确认各项尚未开始，再比较用户调度后不同名额下的执行顺序。
  assert.equal(await panel.locator('.queueItem .pill').allTextContents().then(t=>t.every(s=>s==='等待调度')),true)
  await button(panel,'调度就绪项').click()
  await state(first,'执行中')
  await state(other,capacity===1?'等待名额':'执行中')
  await state(personal,'等待名额')
  // 在名额占满后另交一个普通问题，核对它能独立受理但仍须排队。
  await ask('今天是星期几？ 样本 '+randomUUID().slice(0,8),1)
  await state(rows(q).first(),'等待名额')
  await capture(capacity===1?'单项执行':'两项并行',first)
  await capture('普通问题独立排队',rows(q).first())
}

/** 单名额下先撤回排队文字，再暂停整项。打断待确认时 B 不得抢占，确认后 B 优先于其后提交的两项。 */
async function oneSlot(ui) {
  const {page,panel,first,other,a,state,capture,shot,ask,q,rows}=ui
  await checkWithdraw(page,shot)
  await button(a,'暂停任务').click()
  await button(panel,'确认暂停任务').click()
  // 商城未核停前，唯一名额必须仍归首回合，不能因用户已确认暂停就交给订单。
  await state(first,'停止中')
  await state(other,'等待名额')
  await panel.getByText('并发名额　1 / 1',{exact:true}).waitFor()
  await capture('请求暂停仍占用',first)
  await button(first,'模拟已停止').click()
  // 订单应按受理顺序先接替商城。第二问与首问共用会话，等待理由应显示前序。
  await state(first,'已停止')
  await state(other,'执行中')
  await ask('后一个独立问题还能提交吗？',2)
  await state(rows(q).last(),'等待前序')
  await capture('暂停后另一项开始',other)
  // 结束订单后应轮到个人清单，后续核对普通问题不会越过它。
  await button(other,'模拟完成').click()
}

/** 双名额下将 A2 追加到相同执行会话。确认停止只释放 A1，B1 从提交到结束始终只有一次尝试。 */
async function twoSlots(ui) {
  const {page,panel,a,first,other,personal,ask,q,rows,state,capture}=ui
  await button(first,'下一条').click()
  await panel.getByLabel('下一条内容').fill('继续核对原登录用例的空输入')
  await button(panel,'加入队列').click()
  const second=rows(a).nth(1)
  // 同一会话不能并发，核对第二条已排在首回合之后。
  await state(second,'等待前序')
  assert.match(await second.innerText(),/同会话第 2 位/)
  await capture('等待同会话前序',second)
  // 打断预览必须明确列出尚未执行的后续输入，用户才能判断是否接受连带暂停。
  await button(first,'打断').click()
  await button(panel,'确认打断').waitFor()
  await panel.locator('.queueDetails').getByText(/第 2 条/).waitFor()
  // 保留确认前的影响范围，避免用已暂停的结果倒推当时向用户展示的内容。
  await capture('打断影响',first)
  await button(panel,'确认打断').click()
  await state(first,'停止中')
  await state(second,'已暂停')
  await state(other,'执行中')
  // 模拟端没有确定结束时，两个名额仍须保留，个人清单不能提前启动。
  await button(first,'模拟待核实').click()
  await state(first,'待核实')
  await state(personal,'等待名额')
  await panel.getByText('并发名额　2 / 2',{exact:true}).waitFor()
  await capture('待核实保留名额',first)
  // 关闭面板后回查。重新展示不能触发重试、释放或恢复。新问题仍可以按同一会话顺序排队。
  await button(panel,'关闭执行队列').click()
  await button(page,'执行队列').click()
  await state(first,'待核实')
  await ask('现在还能继续提问吗？',2)
  await state(rows(q).nth(1),'等待前序')
  // 只有明确核停才能让个人清单接替商城。原会话第二条继续暂停，订单保持原尝试。
  await button(first,'模拟已停止').click()
  await state(first,'已停止')
  await state(other,'执行中')
  await state(second,'已暂停')
  await state(personal,'执行中')
  // 对照未被打断的订单，排除全局重试或重置其他项目的副作用。
  assert.match(await other.innerText(),/尝试 1 次/)
  await capture('仅停止目标',second)
  await retry(ui,second)
}

/** 重试与恢复是两次独立的用户决定。恢复先核对固定配置，有空位才启动，不因前序完成自动恢复。 */
async function retry(ui,second) {
  const {panel,first,other,state,capture}=ui
  await button(first,'重试').click()
  await button(panel,'确认重试').waitFor()
  await capture('重试核对',first)
  await button(panel,'确认重试').click()
  // 重试申请仍受全局名额限制，订单释放后才允许商城开始第二次尝试。
  await state(first,'等待名额')
  await button(other,'模拟完成').click()
  await state(first,'执行中')
  assert.match(await first.innerText(),/尝试 2 次/)
  await button(first,'模拟完成').click()
  // 原工作完成不会替用户恢复后续文字。
  await state(first,'已完成')
  await state(second,'已暂停')
  // 在单独的恢复预览中保留实际配置，不能用首回合的重试确认代替。
  await button(second,'恢复').click()
  await button(panel,'确认恢复').waitFor()
  await capture('恢复核对',second)
  await button(panel,'确认恢复').click()
  // 两个名额已分给清单和先前排队的普通问题，恢复不能抢占现有执行。
  await state(second,'等待名额')
}

/** 按队列产生的顺序核对个人清单及两条问答。普通问答不计入任务预算，结束时所有模拟占用归零。 */
async function drain(ui,capacity) {
  const {panel,personal,rows,a,q,state,capture}=ui
  await state(personal,'执行中')
  await button(personal,'模拟完成').click()
  // 首问与第二问属于同一会话。即使已有空余名额，第二问也不能越过首问。
  const ordinary=rows(q).first(),next=rows(q).nth(1)
  await state(ordinary,'执行中')
  await state(next,'等待前序')
  if (capacity===2) {
    // 双名额场景另有已恢复的商城后续工作，可与首问并行，须单独核实完成。
    const follow=rows(a).nth(1)
    await state(follow,'执行中')
    await capture('恢复后执行',follow)
    await button(follow,'模拟完成').click()
  }
  // 先核实首问结束，观察第二问实际接替。
  await button(ordinary,'模拟完成').click()
  await state(next,'执行中')
  await button(next,'模拟完成').click()
  // 末问单独完成后才应归零，另以本地计量记录复核整轮占用。
  await state(next,'已完成')
  await panel.getByText('并发名额　0 / '+capacity,{exact:true}).waitFor()
  await capture('结束占用归零',next)
}

/** 只启动本次新建试验包。手动模式停在拆单入口，自动模式按三档尺寸各自独立复跑两种名额。 */
async function run(width,capacity,dependencies=false) {
  const context=await fixture({queue:true})
  const {app,profile}=context
  const errors=[]
  try {
    await app.evaluate(({app,dialog,BrowserWindow},{profile,width,sample})=>{
      if (app.getPath('userData')!==profile) throw Error('队列演练目录不匹配')
      // 即使手动预览误点目录选择，也只能返回本次新建的虚构父目录。
      dialog.showOpenDialog=async(_win,options)=>options.properties.includes('openDirectory')?
        {canceled:false,filePaths:[sample]}:{canceled:true,filePaths:[]}
      BrowserWindow.getAllWindows()[0].setContentSize(width,900)
    },{profile,width,sample:context.sample})
    const page=await app.firstWindow()
    page.on('pageerror',error=>errors.push(error.message))
    page.setDefaultTimeout(8000)
    const shot=recorder(page,width,capacity)
    // 依赖对照只借用两个空项目，另建一项多步骤任务，避免独立任务争用本次名额。
    const observations=await seedQueue(page,{preview:preview||dependencies,shot:capacity===2?shot:undefined})
    if (dependencies) {
      const result=await checkDependencies(page,shot)
      assert.deepEqual(errors,[])
      return {width,capacity,...result}
    }
    // 手动预览只停在虚构文字和演练入口，不能把预填示例记入自动验收。
    if (preview) {
      await button(page,'执行队列').waitFor()
      if (!process.argv.includes('--check-preview')) await app.waitForEvent('close',{timeout:0})
      return
    }
    const ui=desk(page,observations,shot)
    // 单名额核对撤回与整项暂停，双名额核对定向打断，均等模拟回合收尾再读取本地事实。
    await begin(ui,capacity)
    if (capacity===1) await oneSlot(ui)
    else await twoSlots(ui)
    await drain(ui,capacity)
    const facts=await queueSnapshot(context,capacity)
    assert.deepEqual(errors,[])
    // 仅保留本轮随机标记与可对照的操作时点，不把内部请求号和任务号导出到证据。
    const submitted=observations.map(({taskId,draftId,...rest})=>rest)
    return {width,capacity,submitted,stages:ui.stages,...facts}
  } catch (error) {
    // 出错只摘取演练窗口内的状态和提示，保留原异常以阻止本轮结果归档。
    for (const page of app.windows()) console.error(width,capacity,errors,
      await page.locator('dialog[open] .pill,dialog[open] .warm,[role="alert"]').allTextContents())
    throw error
  } finally {
    if (app.windows().length) {
      // 仅关闭当前隔离窗口，绝不根据名称结束其他进程或清理用户目录。
      await app.evaluate(({app,dialog},profile)=>{
        if (app.getPath('userData')!==profile) throw Error('窗口已变化')
        dialog.showMessageBoxSync=()=>1
      },profile)
      await app.close()
    }
  }
}

if (preview) await run(1280,2)
else {
  const results=[],dependencies=[]
  for (const width of [1440,1280,1024]) {
    for (const capacity of [1,2]) {
      const data=await run(width,capacity)
      results.push(data)
      console.log('QUEUE-01 实窗通过',width,'名额',capacity,'模拟启动',data.simulatedStarts)
    }
    // 依赖失败需要独立任务与全新试验库，不能继承此前两轮的工作和额度。
    dependencies.push(await run(width,2,true))
    console.log('QUEUE-01 依赖和共享额度通过',width)
  }
  writeFileSync(join(evidence,'核验结果.json'),JSON.stringify(results,null,2)+'\n')
  writeFileSync(join(evidence,'依赖与额度.json'),JSON.stringify(dependencies,null,2)+'\n')
}

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fixture} from './org-fixture.mjs'
import {seedQueue} from './queue-setup.mjs'

const evidence=resolve('docs/evidence/p2-queue/single')
mkdirSync(evidence,{recursive:true})

/** 工作台切换项目时仍按原任务编号查队列，避免同名工作串到另一项目。 */
function desk(page,tasks){
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  const [a,b]=tasks.map(task=>panel.locator('[data-queue-task="'+task.taskId+'"]'))
  const question=panel.locator('[data-queue-task=""]')
  const row=(card,index=0)=>card.locator('[data-queue-item]').nth(index)
  return {page,panel,a,b,question,first:row(a),other:row(b)}
}

/** 只点击目标行或决定框内的准确名称，不按按钮位置操作。 */
function button(root,name){
  return root.getByRole('button',{name,exact:true})
}

/** 用卡片和名额的实际显示作为同步信号。队列更新不会自动替用户重开决定。 */
async function state(ui,first,occupied){
  await ui.first.getByText(first,{exact:true}).waitFor()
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
  // 截图只记录本次观察时点，交互是否生效还要对照任务行状态和名额占用。
  assert.deepEqual(overflow,[],label)
  assert.equal(await ui.panel.getByRole('alert').count(),0)
  const file='单窗队列-'+label+'-'+width+'.png'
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
  // 两个项目分别执行首回合，普通问题不得成为第三份项目授权或进入项目队列。
  await button(panel,'调度就绪项').click()
  await state(ui,'执行中',2)
  await other.getByText('执行中',{exact:true}).waitFor()
  await panel.getByLabel('普通问题',{exact:true}).fill(question)
  await button(panel,'受理问题').click()
  // 在首问实际排队后暂停，保留一条项目队列不得看到的记录，同时排除它接替商城的可能。
  await ui.question.getByText('等待名额',{exact:true}).waitFor()
  await button(ui.question,'暂停').click()
  await button(panel,'确认暂停').click()
  await ui.question.locator('[data-queue-item] .pill').getByText('已暂停',{exact:true}).waitFor()
}

/** 不仅核对当前任务卡，还检查队列事件与输入框。导航栏仍可列项目名称，但项目队列不能汇总其他任务。 */
async function isolated(ui,card,forbidden){
  await card.waitFor()
  assert.equal(await ui.panel.locator('[data-queue-task]').count(),1)
  assert.equal(await button(ui.panel,'设置名额').count(),0)
  assert.equal(await ui.panel.getByLabel('普通问题',{exact:true}).count(),0)
  // 输入框实时值可能不在节点文本里，额外核对它，防止跨项目带入草稿仍被判为通过。
  const text=await ui.panel.evaluate(node=>[node.textContent,...[...node.querySelectorAll('textarea,input')].map(n=>n.value)].join('\n'))
  for(const value of forbidden)assert.ok(!text.includes(value),'项目队列出现其他范围内容')
}

// 按项目分别提交模拟回执。切换项目必须撤下原卡和个人问题，回到全局队列才可见两条结果。
async function finishProject(ui,project,shot){
  const {page,panel}=ui
  await button(panel,'关闭执行队列').click()
  await button(page,project.name).click()
  await button(page,'执行队列').click()
  // 只核对当前项目的行，不能以隐藏其他行而仍保留输入值的方式通过。
  await isolated(ui,project.card,project.forbidden)
  await button(project.row,'模拟完成').click()
  await project.row.getByText('已完成',{exact:true}).waitFor()
  await shot(ui,project.name)
}

/** 每档独立试验包和全新虚构库。区分真实窗口操作与模拟端事实，不连接外部客户端。 */
async function run(width){
  const {app,profile}=await fixture({queue:true})
  const errors=[],stages=[]
  const question='今天星期几？ '+randomUUID().slice(0,8)
  /** 锁定这一次临时窗口的尺寸，目录选择一律取消，不接触已存在的业务目录。 */
  async function size(){
    await app.evaluate(({app,dialog,BrowserWindow},{profile,width})=>{
      if(app.getPath('userData')!==profile)throw Error('隔离目录不匹配')
      dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
      for(const win of BrowserWindow.getAllWindows())win.setContentSize(width,900)
    },{profile,width})
  }
  /** 工作台监听脚本异常，任何一端失败均不作为通过证据。 */
  function watch(page){
    page.setDefaultTimeout(8000)
    page.on('pageerror',error=>errors.push(error.message))
    return page
  }
  try{
    await size()
    const page=watch(await app.firstWindow())
    const tasks=await seedQueue(page)
    // 一个工作台先调度两项工作，再由各自的原项目发回模拟结果。
    app.on('window',()=>errors.push('意外开窗'))
    const main=desk(page,tasks)
    const shot=(ui,label)=>capture(ui,width,label,stages)
    await prepare(main,question)
    // 个人问题与另一项目的工作均不得出现在本项目的队列。
    const hidden=['个人空间','普通问答',question]
    await finishProject(main,{name:'A 商城',card:main.a,row:main.first,forbidden:['B 订单','小谭',...hidden]},shot)
    await finishProject(main,{name:'B 订单',card:main.b,row:main.other,forbidden:['A 商城','小林',...hidden]},shot)
    // 两个名额都释放后，暂停的个人问题仍不能被自动执行。
    await button(main.panel,'关闭执行队列').click()
    await button(page,'主会话').click()
    await button(page,'执行队列').click()
    await state(main,'已完成',0)
    // 再从原主会话核对订单回执，不能只依赖项目页上的临时显示。
    await main.other.getByText('已完成',{exact:true}).waitFor()
    await main.question.locator('[data-queue-item] .pill').getByText('已暂停',{exact:true}).waitFor()
    assert.deepEqual(errors,[])
    return {宽度:width,高度:900,窗口数:app.windows().length,实际客户端调用:'未发起，仅本机模拟',阶段:stages}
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
  console.log('QUEUE-01 单窗队列实测通过',width)
}
writeFileSync(join(evidence,'单窗队列记录.json'),JSON.stringify(results,2)+'\n')

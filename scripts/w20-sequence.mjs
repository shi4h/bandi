import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {button} from './home-check.mjs'
import {openTaskDraft,seedEmptyProjects} from './queue-setup.mjs'
import {send,verify} from './w20-delivery-read.mjs'
import {usage} from './w20-window.mjs'
import {safeJson,checkImage} from './win-report.mjs'
import {confirmTrialExit,resize,watchMainWindow} from './win-window.mjs'

const items=[
  ['A','A 商城','新增登录','虚构登录页的密码错误应显示错误提示吗？答复须提及“错误提示”。','错误提示'],
  ['B','B 订单','修复翻页','虚构订单列表选择了筛选条件，翻页时应否保留该筛选条件？答复请用“保留”。','保留'],
  ['P','个人空间','列清单','清单上只有帽子，清单内容是什么？','帽子'],
  ['Q',null,null,'示例日期写作星期三。它是星期几？请用中文数字回答。','三']
]

/** 只把独立虚构题写入对应步骤。scope 为空的第四句保持个人问答，严禁创建草案、占用任务额度或串用项目任职。 */
async function prepare(page,[label,scope,goal,prompt,expected]) {
  const tag='SEQ-'+label+'-'+randomBytes(6).toString('hex').toUpperCase()
  const question='虚构核对 '+tag+'。'+prompt+' 请先逐字写题号，再给出简短结论。'
  const spec={tag,question,expected,regular:!scope}
  if(!scope)return {...spec,id:''}
  const title=scope+goal
  await openTaskDraft(page,{scope,title})
  const dialog=page.getByRole('dialog',{name:'任务分工',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  await field('验收条件').fill('只核对本步虚构文字，不操作文件、账号或命令')
  await field('步骤1输入').fill(question)
  // 明确选择本步引擎。默认负责人、账号、目录均不在本次核对中变更。
  await field('步骤1引擎').selectOption('Codex')
  await button(dialog,'核对分工').click()
  await button(dialog,'确认分工').waitFor()
  assert.ok((await dialog.innerText()).includes(tag))
  await button(dialog,'确认分工').click()
  await dialog.waitFor({state:'hidden'})
  const id=await page.locator('[data-task-id]').filter({hasText:title}).getAttribute('data-task-id')
  assert.ok(id)
  return {...spec,id}
}

/** 两种第四句入口共用原三次分工与四个独立标记。此处只准备第四句内容，不决定它在队列还是个人聊天受理。 */
export async function prepareSequence(page){
  const tasks=[]
  await seedEmptyProjects(page)
  for(const item of items)tasks.push(await prepare(page,item))
  assert.equal(new Set(tasks.map(row=>row.id)).size,4)
  return tasks
}

/** 在可见执行队列仅设定名额和三份任务额度。分离第四句入口，确保主聊天对照组不会添加队列普通问题。 */
export async function prepareQueue(page,tasks,capacity) {
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  const details=panel.locator('.queueDetails')
  await panel.getByLabel('并发名额',{exact:true}).fill(String(capacity))
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / '+capacity,{exact:true}).waitFor()
  const cards=tasks.map(item=>({...item,card:panel.locator('[data-queue-task="'+item.id+'"]')}))
  assert.equal(await panel.locator('.queueSignals').count(),0)
  assert.equal(await button(panel,'调度就绪项').count(),0)
  for(const {card} of cards.slice(0,3)){
    await card.getByLabel('追加调用数',{exact:true}).fill('1')
    await button(card,'追加额度').click()
    await card.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  }
  return {panel,details,cards}
}

/** 原队列四句组仍需先受理普通问题，不允许此处就打开验证或投递管道。 */
async function board(page,tasks,capacity) {
  const {panel,details,cards}=await prepareQueue(page,tasks,capacity)
  // 第四句仍从主会话队列明确提交。不从个人问答、方案或其他菜单回填用户未选择的内容。
  const q=cards[3]
  await details.getByLabel('普通问题',{exact:true}).fill(q.question)
  await button(details,'受理问题').click()
  await button(q.card,'核对普通问题').waitFor()
  assert.equal(await panel.locator('[data-queue-item]').count(),4)
  assert.equal(await q.card.getByLabel('追加调用数',{exact:true}).count(),0)
  return {panel,details,cards}
}

/** 在同一窗口截取固定阶段的可见布局。仅允许受控样本，遮住题号、身份和输入原文，拒绝可见的路径和跨窗。 */
async function screenshot(ui,width,label) {
  const {page,output,files}=ui
  const name='组合一-'+label+'-'+width+'.png'
  const layout=await page.evaluate(()=>({width:innerWidth,height:innerHeight,
    overflow:[document.documentElement,...document.querySelectorAll('dialog[open],.queueDetails,.queueCard')]
      .some(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1)}))
  assert.deepEqual(layout,{width,height:900,overflow:false})
  // 不从文字错误中回传路径，也不截取任何外部应用。检查可见文字并覆盖带有本轮标识的控件。
  const ids=await page.locator('[data-task-id]').evaluateAll(nodes=>nodes.map(node=>node.dataset.taskId))
  let visible=await page.locator('body').innerText()
  for(const id of ids)visible=visible.replaceAll(id,'任务')
  safeJson(visible.replaceAll('\\','/'))
  const mask=[page.locator('textarea,input[type=text],span[title],.source>small,[data-reading-input],[data-reading-answer]'),
    ...ids.map(id=>page.getByText(id))]
  const data=await page.screenshot({scale:'css',mask,maskColor:'#d9dbe6'})
  writeFileSync(join(output,name),data,{flag:'wx'})
  checkImage(join(output,name),width)
  files.push(name)
}

/** 从本批登记的唯一原库核对四个意图、受理及事件。返回数字和相对时间，绝不以截图或收到答案推算启动。 */
async function records({app,profile,database},cards,done) {
  const observations=await app.evaluate(({app},{profile,database,ids})=>{
    const {join}=process.getBuiltinModule('node:path')
    if(app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))throw Error('WRONG_SCOPE')
    const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(database,{readOnly:true})
    try {
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233)throw Error('WRONG_DB')
      db.exec('BEGIN')
      // 按入队次序核对四项。普通问答没有任务编号也没有计划步骤，不能以末项顺序代替实际关联。
      const rows=db.prepare(`SELECT i.taskId,i.step,i.state,a.startedAt,a.endedAt,a.state AS final,c.state AS charge
        FROM queue_items i LEFT JOIN queue_attempts a ON a.itemId=i.id LEFT JOIN queue_calls c ON c.attemptId=a.id
        WHERE a.id IS NULL OR c.taskId IS i.taskId AND c.scope=i.scope ORDER BY i.ordinal`).all()
      const first=Date.parse(rows[0]?.startedAt)
      const outcomes=rows.map(({taskId,step,state,startedAt,endedAt,final,charge},i)=>({
        same:taskId===(ids[i]||null)&&!!step===!!ids[i],state,final,charge,
        开始毫秒:startedAt?Date.parse(startedAt)-first:null,结束毫秒:endedAt?Date.parse(endedAt)-first:null}))
      // 三份确认方案和四次独立调用，排除模拟回执、隐式重试及夹带的个人问答。
      const n=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
      return {outcomes,plans:n('plan_versions'),calls:n('queue_calls'),attempts:n('queue_attempts'),
        replies:n('queue_read_answers'),other:n('attempts'),mock:db.prepare("SELECT count(*) n FROM queue_events WHERE label LIKE '模拟%'").get().n}
    }finally{db.close()}
  },{profile,database,ids:cards.map(row=>row.id)})
  const {outcomes,...totals}=observations,n=done?4:0
  assert.deepEqual(totals,{plans:3,calls:n,attempts:n,replies:n,other:0,mock:0})
  assert.equal(outcomes.length,4)
  return outcomes.map(({same,state,final,charge,...time})=>{
    assert.ok(same&&state===(done?'done':'queued'))
    if(done){
      assert.equal(final,'done')
      assert.equal(charge,'ended')
      assert.ok(Number.isSafeInteger(time.开始毫秒)&&time.开始毫秒>=0&&time.结束毫秒>=time.开始毫秒)
    }
    return time
  })
}

/** 通过原任务卡核实单次扣次、本题内容和唯一标记。返回原答复供同库重开逐字比较，不交给归档。 */
export async function readSequenceAnswer({cards,details},{card,tag,expected,question,regular}){
  await button(card,'查看答复').waitFor({timeout:180000})
  if(!regular)await card.getByText('已用 1 / 1 次　预留 0 次',{exact:true}).waitFor()
  await button(card,'查看答复').click()
  const text=await details.locator('[data-reading-answer]').textContent()
  // 原题号、关键约束和无其他题号同时成立，不能用相同关键词代替原回执。
  assert.ok(text?.includes(tag)&&text.includes(expected)&&!cards.some(item=>item.tag!==tag&&text.includes(item.tag)))
  assert.ok(await details.locator('[data-reading-input]').textContent()===question)
  return text
}

/** 按名额逐组核对，不让较慢的第三方耗尽早一组的资格。确认条件变化时直接结束，失败不会自动重发。 */
async function exercise(ui,work,capacity) {
  const {panel,cards}=work,stages=[]
  const values=[]
  for(let offset=0;offset<4;offset+=capacity){
    const group=cards.slice(offset,offset+capacity)
    for(const card of group){
      await verify(work,card)
      stages.push(...Array(4).fill('verify'))
    }
    // 每次发送仍要在该条明确点击。即便是真实第三方，最初一项也必须占有名额后才能检查等待状态。
    for(const card of group){
      await send(work,card)
      stages.push('ask')
    }
    const full='并发名额　'+capacity+' / '+capacity
    await panel.getByText(full,{exact:true}).waitFor()
    if(offset===0){
      await cards[capacity].card.getByText('等待名额',{exact:true}).waitFor()
      await screenshot(ui,1440,'已占用'+capacity+'名额')
    }
    for(const item of group)values.push(await readSequenceAnswer(work,item))
    await panel.getByText('并发名额　0 / '+capacity,{exact:true}).waitFor()
  }
  return {values,stages}
}

/** 一次完整的四句测试从空工作区开始。脚本只操作可见控件，最终用重开及原库独立计数验证，不代替人判断。 */
export async function sequence({launch,output,runtime,stage,capacity}) {
  assert.ok([1,2].includes(capacity))
  assert.equal(process.env.BANDI_WIN_ACCEPTANCE,stage?'stage':'installed')
  const first=await launch({mode:'desk',runtime}),watch=watchMainWindow(first)
  const ui={...first,output,files:[]}
  const {page}=first
  let ledger,prior,phases,stages,tasks
  try{
    page.setDefaultTimeout(12000)
    await resize(first,1440)
    tasks=await prepareSequence(page)
    const work=await board(page,tasks,capacity)
    await records(ui,tasks,false)
    const observed=await exercise(ui,work,capacity)
    prior=observed.values
    stages=observed.stages
    // 一档必须串行，二档两对都要真实启动重叠。终态已收到不代表排队期间没有越额。
    phases=await records(ui,tasks,true)
    for(let i=1;i<4;i++){
      const before=phases[i-1],current=phases[i]
      if(capacity===2&&i%2)assert.ok(current.开始毫秒<before.结束毫秒)
      else assert.ok(current.开始毫秒>=before.结束毫秒)
    }
    ledger=usage(first.profile,stages)
    await resize(first,1280)
    await screenshot(ui,1280,'三任务一问答归零')
    await button(work.panel,'关闭执行队列').click()
    // 同一主会话有三个明确目标，后续含糊追问不得静默指派最后一项或把问题升格为第四项。
    await first.field('草稿').fill('给刚才那个补测试')
    await button(page,'追加要求').click()
    assert.equal(await first.field('选择原任务').inputValue(),'')
    assert.equal(await first.field('选择原任务').locator('option').count(),4)
    assert.ok(await button(page,'选择影响步骤').isDisabled())
    await button(page,'关闭追加要求').click()
    await first.field('草稿').fill('')
    await page.getByText('草稿已同步',{exact:true}).waitFor()
    assert.deepEqual(first.errors,[])
    watch.check()
  }finally{watch.end();await first.app.close()}
  confirmTrialExit(first.child)
  // 第二次由工作区登记重新定位同一库，不调用第一进程的结果缓存或继续先前资格。
  const later=await launch({mode:'desk',runtime}),observer=watchMainWindow(later)
  try{
    assert.equal(later.database,first.database)
    await resize(later,1024)
    await button(later.page,'执行队列').click()
    const panel=later.page.getByRole('dialog',{name:'执行队列',exact:true})
    for(const [n,{id}] of tasks.entries()){
      const card=panel.locator('[data-queue-task="'+id+'"]')
      await button(card,'查看答复').click()
      const actual=await panel.locator('[data-reading-answer]').textContent()
      assert.ok(actual===prior[n])
    }
    await screenshot({...later,output,files:ui.files},1024,'重开原答复')
    assert.deepEqual(await records(later,tasks,true),phases)
    assert.deepEqual(usage(later.profile,stages),ledger)
    assert.deepEqual(later.errors,[])
    observer.check()
  }finally{observer.end();await later.app.close()}
  confirmTrialExit(later.child)
  return {场景:'组合一',名额:capacity,任务数:3,普通问题:1,普通问题新增任务:0,确认前执行:0,独立核验次数:16,本题答复:4,
    首组等待名额:true,均无前序:true,含糊追问待指定:true,重开逐字一致:4,未自动补发:true,额外窗口:0,
    顺序:['登录','翻页','个人清单','普通问题'],相对时间:phases,截图:ui.files,[stage?'环回':'实传']:ledger}
}

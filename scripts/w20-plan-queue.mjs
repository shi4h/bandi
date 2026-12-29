import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdirSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {finishFiles} from './file-window.mjs'
import {button} from './home-check.mjs'
import {seedQueue} from './queue-setup.mjs'
import {confirmTrialExit,watchMainWindow} from './win-window.mjs'
import {controls} from './w20-lead-window.mjs'

/** 核实每个任务及普通问题的真实本机关联、启动顺序与实际次数。只返回时刻和状态，不归档原始标识、文本或位置。 */
async function times({app,database,profile,inspect},ids){
  const {counts}=inspect()
  assert.ok(counts.任务===3&&counts.个人回合===0&&counts.操作===0&&counts.旧任务执行===0&&counts.调用===4)
  const observed=await app.evaluate(({app},{database,profile,ids})=>{
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite')
    const {join}=process.getBuiltinModule('node:path')
    if(app.getPath('userData')!==profile||database!==join(profile,'bandi-p3-review.sqlite'))throw Error('队列归属不符')
    const db=new DatabaseSync(database,{readOnly:true})
    try{
      db.exec('BEGIN')
      if(db.prepare('PRAGMA application_id').get().application_id!==0x42445233||
        db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('队列库版本不符')
      // 尝试、计量和事件各自检查，不能只凭用户界面显示“已完成”或四次点击推断实际模拟启动。
      const starts=db.prepare("SELECT count(*) n FROM queue_events WHERE label='模拟已启动'").get().n
      // 状态流转每次都会改写条目时间，终态时拿它核对会误报启动早于入队。只按原条目的首个排队事件取时。
      const rows=db.prepare(`SELECT i.taskId,e.at,i.state,a.startedAt,a.endedAt,c.state AS charged,a.state AS attempt
        FROM queue_items i JOIN queue_attempts a ON a.itemId=i.id AND a.id=i.attemptId JOIN queue_calls c ON c.attemptId=a.id
        JOIN queue_events e ON e.itemId=i.id AND e.label='已排队' AND e.attemptId IS NULL
        WHERE c.taskId IS i.taskId AND c.scope=i.scope ORDER BY i.ordinal`).all()
      // 实窗回调的失败统一落在入口行。把只含比较值和时刻的最小观察带回脚本，分别定位原任务、计量和时间差异。
      return {starts,rows:rows.map((row,index)=>({
        same:row.taskId===(ids[index]??null),item:row.state,attempt:row.attempt,charged:row.charged,
        排队:row.at,模拟启动:row.startedAt,模拟结束:row.endedAt
      }))}
    }finally{db.close()}
  },{database,profile,ids})
  assert.equal(observed.starts,4)
  assert.equal(observed.rows.length,4)
  return observed.rows.map(({same,item,attempt,charged,...phase})=>{
    assert.ok(same)
    assert.equal(item,'done')
    assert.equal(attempt,'done')
    assert.equal(charged,'ended')
    // 前一条的时间戳不得大于后一条，毫秒内同刻由界面上的占用和等待状态区分。
    assert.ok(Date.parse(phase.排队)<=Date.parse(phase.模拟启动))
    assert.ok(Date.parse(phase.模拟启动)<=Date.parse(phase.模拟结束))
    return phase
  })
}

/** 给每项任务各一个额度。确认、调额和调度相互独立，用户主动调度前不能启动。 */
async function budget({page,panel,cards,inspect,capacity}){
  await button(page,'执行队列').click()
  await panel.getByText('仅模拟执行与回执，不调用外部引擎。',{exact:true}).waitFor()
  await panel.getByLabel('并发名额',{exact:true}).fill(String(capacity))
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / '+capacity,{exact:true}).waitFor()
  for(const card of cards){
    await card.getByLabel('追加调用数',{exact:true}).fill('1')
    await button(card,'追加额度').click()
    await card.getByText('已用 0 / 1 次　预留 0 次',{exact:true}).waitFor()
  }
  assert.equal(inspect().counts.队列尝试,0)
  assert.deepEqual(await panel.locator('.queueItem .pill').allTextContents(),Array(3).fill('等待调度'))
  await button(panel,'调度就绪项').click()
}

/** 仅给当前行状态胶囊判定回执，不拿同任务其他行或历史事件计数。 */
async function state(row,text){
  await row.locator('.pill').filter({hasText:new RegExp('^'+text+'$')}).waitFor()
  assert.equal(await row.locator('.pill').innerText(),text)
}

/** 已占满时仍可受理独立普通问题。暂离队列回主会话测试含糊追问不能自动投到最近的任务。 */
async function ask({page,panel,rows,shot,field,inspect,size,capacity}){
  const [a,b,c,q]=rows
  await state(a,'执行中')
  await state(b,capacity===1?'等待名额':'执行中')
  await state(c,'等待名额')
  await shot('项目并发与排队')
  await panel.getByLabel('普通问题',{exact:true}).fill('虚构任务说明里的示例日期是星期几？')
  await button(panel,'受理问题').click()
  await state(q,'等待名额')
  await q.evaluate(node=>node.scrollIntoView({block:'center'}))
  await shot('普通问题单独受理')
  const before=inspect()
  assert.ok(before.counts.任务===3&&before.counts.调用===capacity)
  await button(panel,'关闭执行队列').click()
  // 上一任务仍在执行。追问既不自动命中，也不能从任职、最近项目或队列顺序推断其目标。
  await size(1024)
  await field('草稿').fill('给刚才那个补测试')
  await button(page,'追加要求').click()
  assert.equal(await field('选择原任务').inputValue(),'')
  assert.equal(await field('选择原任务').locator('option').count(),4)
  assert.ok(await button(page,'选择影响步骤').isDisabled())
  await shot('含糊追问待指定')
  await button(page,'关闭追加要求').click()
  await field('草稿').fill('')
  assert.deepEqual(inspect(),before)
  await size(1280)
  await button(page,'执行队列').click()
  await state(q,'等待名额')
}

/** 一项一项明确发回模拟完成。空出的名额须由等待最久的独立工作接替，所有结束后计量占用归零。 */
async function drain({panel,rows,capacity,shot}){
  for(const [i,row] of rows.entries()){
    await state(row,'执行中')
    assert.match(await row.innerText(),/尝试 1 次/)
    await button(row,'模拟完成').click()
    await state(row,'已完成')
    if(i+capacity<rows.length)await state(rows[i+capacity],'执行中')
  }
  await panel.getByText('并发名额　0 / '+capacity,{exact:true}).waitFor()
  await shot('结束占用归零')
}

/** 每档使用新 qsim 库及独立窗口，顺序关闭后再开下一档，严禁接入真实项目或个人外发。 */
async function exercise(launch,output,capacity){
  const token=()=>randomBytes(24).toString('hex')
  const first=await launch({mode:'qsim',channel:token()+'.'+token()}),watch=watchMainWindow(first)
  try{
    first.page.setDefaultTimeout(12000)
    const ui=await controls({ui:first,output},'qsim')
    const {page,files,shot}=ui
    const tasks=await seedQueue(page,{shot}),ids=tasks.map(task=>task.taskId)
    const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
    const cards=ids.map(id=>panel.locator('[data-queue-task="'+id+'"]'))
    const rows=[...cards,panel.locator('[data-queue-task=""]')].map(card=>card.locator('[data-queue-item]'))
    const work={...ui,panel,cards,rows,capacity}
    await budget(work)
    await ask(work)
    await drain(work)
    const phases=await times(work,ids)
    // 对照原计量时刻和界面状态，确认首两项是否并行，后两项没有抢占尚未释放的名额。
    for(let i=capacity;i<4;i++)assert.ok(Date.parse(phases[i].模拟启动)>=Date.parse(phases[i-capacity].模拟结束))
    if(capacity===2)assert.ok(Date.parse(phases[1].模拟启动)<Date.parse(phases[0].模拟结束))
    const entries=tasks.map(({scope,owner,draftObservedAt,confirmClickedAt},i)=>({
      范围:scope,交付人:owner,草案可见:draftObservedAt,确认点击:confirmClickedAt,...phases[i]}))
    assert.deepEqual(first.errors,[])
    return {名额:capacity,新增窗口:watch.check(),任务:entries,独立问答:phases[3],追问未自动派发:true,结束占用:0,截图:files}
  }finally{
    watch.end()
    await finishFiles(first)
    confirmTrialExit(first.child)
  }
}

/** 组合一只使用本机模拟，不将受理、启动和回执等同于真实外部调用。一次返回两份独立样本的脱敏结果。 */
export async function runQueue({launch,output}){
  assert.equal(readdirSync(output).length,0)
  const runs=[]
  for(const capacity of [1,2]){
    const folder=join(output,capacity+'名额')
    mkdirSync(folder)
    runs.push(await exercise(launch,folder,capacity))
  }
  return {场景:'组合一',操作:'脚本代点',来源:'本机模拟队列',外发:0,结果:runs}
}

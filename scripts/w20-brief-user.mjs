import assert from 'node:assert/strict'
import {button} from './home-check.mjs'
import {choose,generate,order,row} from './brief-actions.mjs'
import {openTaskDraft} from './queue-setup.mjs'

const first='甲巡检组',second='乙排班组'
const pair=[first,second],fields=['待决定数']
const subjects=[first+'核对灯箱清单',second+'核对值日清单']

/** 在当前单窗依次建两个无目录项目和独立现任，逐份打开主会话原草案再关闭。此处只受理，不确认分工或启动执行。 */
async function prepare({page,field,click,inspect}){
  for(const [index,scope] of pair.entries()){
    await click('AI 组织')
    await click('新建项目')
    await field('项目名称').fill(scope)
    await field('专属 Bot 名称').fill(index?'小光':'小竹')
    // 等首任落定，项目才是本轮可以在简报选择并查验的范围。
    await click('创建并进入')
    await button(page,'更换负责人').waitFor()
  }
  await click('主会话')
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  for(const [index,scope] of pair.entries()){
    await openTaskDraft(page,{scope,title:subjects[index]})
    assert.equal(await field('任务目标').inputValue(),subjects[index])
    await click('关闭任务分工')
    await editor.waitFor({state:'detached'})
  }
  // 原件取本轮库的草案状态，避免把同名未发消息当作负责人参与的正式待办。
  const created=inspect()
  assert.deepEqual(created.drafts.slice(-2),pair.map(scope=>({scope,status:'open'})))
  await click('去总览选择项目和字段')
  await page.locator('.inboxResults[aria-busy=false] [data-inbox-key]').first().waitFor()
  await click('项目简报')
  await page.getByText('还没有查询任何项目。',{exact:true}).waitFor()
  assert.equal(await page.locator('.briefSelection input:checked').count(),0)
  return created
}

/** 比对用户本轮勾选与主进程各次读数。仅按钮可开始查看，按卡片绑定的原项目核实次数，动态号留在进程内。 */
async function compare({app,page,shot},selected,statuses,label,refresh=false){
  await app.evaluate(()=>{globalThis.briefProbe.events=[]})
  if(!refresh)await choose(page,selected,fields)
  assert.deepEqual(await order(page),[])
  assert.ok(!await app.evaluate(()=>globalThis.briefProbe.events.some(e=>['begin','read'].includes(e.kind))))
  // 卡面不得带出本人草案内容；只选了计数，不能推导目标、负责人姓名或未选的比较项。
  const text=await generate(page,selected,refresh)
  assert.doesNotMatch(text,/灯箱清单|值日清单|小光|小竹|截止时间|已等 |等我|AI 执行中/)
  const keys=[]
  for(const [index,scope] of selected.entries()){
    const card=row(page,scope)
    assert.equal(await card.locator('.pill').innerText(),'完整可见')
    assert.equal(await card.locator('p').first().innerText(),statuses[index]?'1 项待决定（待派发 1）':'0 项待决定')
    keys.push(await card.getAttribute('data-brief-scope'))
  }
  // 结果项只允许带定位引用，零项不能把其他项目占位成代表请求。复核印记与读取卡片分开计量。
  const events=await app.evaluate(()=>globalThis.briefProbe.events)
  assert.equal(events.filter(e=>e.kind==='begin').length,1)
  const reads=events.filter(e=>e.kind==='read')
  assert.deepEqual(reads.map(e=>e.scope),keys)
  assert.deepEqual(reads.map(e=>e.item),statuses.map(n=>n?['ref']:[]))
  await shot(label)
  return keys
}

/** 从甲的本次可见引用打开本人原草案，取消后旧读数必须失效。只改变一份授权范围内的草案，乙仍待决定。 */
async function cancelFirst({click,field,page,app,inspect},created){
  await button(row(page,first),'查看原请求').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  await editor.waitFor()
  assert.equal(await field('任务目标').inputValue(),subjects[0])
  await click('取消草案')
  await field('取消原因').fill('灯箱清单待整理')
  await click('确认取消')
  await editor.waitFor({state:'detached'})
  // 编辑器退出后回到简报，窗口不能悄悄取代用户发起第二次查询。
  await click('返回简报')
  await page.getByRole('alert').filter({hasText:'简报已过期'}).waitFor()
  assert.equal(await app.evaluate(()=>globalThis.briefProbe.events.filter(e=>e.kind==='read').length),2)
  const drafts=created.drafts.map(d=>d.scope===first?{...d,status:'cancelled'}:d)
  assert.deepEqual(inspect(),{...created,drafts})
}

/** 从本次原生入口再选一次乙，以旧查看或未选甲尝试只读核验，均须明确拒绝且不给任何卡片。 */
async function reject({page,app},excluded,previous){
  const proof=await app.evaluate(()=>globalThis.briefProbe.proof)
  assert.notEqual(previous,proof.viewId)
  assert.ok(await page.evaluate(async({excluded,proof,previous})=>{
    const commands=[{scopeId:excluded,viewId:proof.viewId},{scopeId:proof.scopeId,viewId:previous}]
    for(const keys of commands){
      const requestId=crypto.randomUUID()
      const result=await window.organization({op:'brief',requestId,command:{kind:'read',...keys}})
      if(result.requestId!==requestId||result.error!=='SCOPE_DENIED'||result.brief)return false
    }
    return true
  },{excluded,proof,previous}))
  assert.deepEqual(await order(page),[second])
}

/** 在同窗旧场景结束后从零建立两位现任和本人草案。三轮均由本人主动点击，原任务、队列和记忆保持不变。 */
export async function authorise(ui){
  const created=await prepare(ui)
  const ids=await compare(ui,pair,[1,1],'本人选甲乙')
  assert.deepEqual(ui.inspect(),created)
  await cancelFirst(ui,created)
  const cancelled=ui.inspect()
  assert.deepEqual(await compare(ui,pair,[0,1],'本人刷新甲零乙一',true),ids)
  const previous=await ui.app.evaluate(()=>globalThis.briefProbe.proof.viewId)
  assert.deepEqual(await compare(ui,[second],[1],'本人仅选乙'),ids.slice(1))
  await reject(ui,ids[0],previous)
  assert.deepEqual(ui.inspect(),cancelled)
  return {新建项目:2,本人草案:2,按次查询:[[1,1],[0,1],[1]],越权拒绝:2,新增队列尝试:0,来源:'本机现任权限内的原草案'}
}

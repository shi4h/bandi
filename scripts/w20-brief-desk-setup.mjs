import assert from 'node:assert/strict'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'

export const projects=['甲书展','乙灯会','丙巡检']
const people=['小林','资料 Bot','小竹']

/** 按任务指定日期独立取本地偏移，回读原卡秒数和简报分钟数。拒绝以采集当天的偏移代替所选日期。 */
export function dates(day){
  const local='2031-05-'+day+'T09:30',minutes=-new Date(local).getTimezoneOffset()
  const two=n=>String(Math.abs(n)).padStart(2,'0')
  const zone=' UTC'+(minutes<0?'-':'+')+two(Math.trunc(minutes/60))+':'+two(minutes%60)
  const wall=local.replace('T',' ')
  return {local,original:wall+':00'+zone,display:wall+zone}
}

/** 通过新建项目面板确认首任来源与零目录。只有确认以后进入对应第一任期且资料、消息为空，才记为成功。 */
async function create({page,shot},index){
  const name=people[index],shared=index===1
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  const dialog=page.getByRole('dialog',{name:'新建项目',exact:true})
  const field=name=>dialog.getByLabel(name,{exact:true})
  await field('项目名称').fill(projects[index])
  // 乙明确复用公共身份，甲丙分别创建不同专属身份。纯文字对照不选目录和资料。
  if(shared){
    await field('选用公共 Bot').check()
    await field('公共 Bot').selectOption({label:name})
  }else await field('专属 Bot 名称').fill(name)
  const summary=dialog.locator('.orgCreateSummary')
  await summary.getByText('首任负责人 · '+name,{exact:true}).waitFor()
  const kind=shared?'复用公共身份':'新建专属身份'
  await summary.getByText(kind+' · 新增项目任职 · Codex',{exact:true}).waitFor()
  await summary.getByText('已预览 0 个目录',{exact:true}).waitFor()
  if(index<2)await shot(index)
  // 预览不等于实际任职。首任落定后核对项目、在任版本和可见资料。
  await button(dialog,'创建并进入').click()
  await dialog.waitFor({state:'hidden'})
  await page.getByText('项目负责人 · '+name+' · v1',{exact:true}).waitFor()
  await page.getByText(/项目负责人对话.*可见资料 0/).waitFor()
  assert.equal(await page.getByLabel('消息草稿',{exact:true}).inputValue(),'')
  return kind.slice(2,4)
}

/** 在具体任务卡设置日历时间并核对版本内编号。原卡和后续简报分别回读，防止自动填充或误改相邻任务。 */
async function deadline(page,card,number,day){
  const due=dates(day),prefix='任务 #'+number+'　·　截止时间　'
  assert.equal(await card.locator('.taskDeadline > span').textContent(),prefix+'未设置')
  await button(card,'截止时间').click()
  const modal=page.getByRole('dialog',{name:'任务截止时间',exact:true})
  await modal.getByLabel('本地截止时间',{exact:true}).fill(due.local)
  // 校验界面实际承诺的时区，再单独点确认。关面板后必须是原任务出现新时间。
  await modal.getByText('本次设置　'+due.original,{exact:true}).waitFor()
  await button(modal,'确认设置').click()
  await modal.waitFor({state:'hidden'})
  await card.getByText(prefix+due.original,{exact:true}).waitFor()
  return due.display
}

/** 从项目现任对话明确拟定一份单步任务，不发送消息。返回的任务号仅在这次只读队列对账期间使用。 */
async function plan(page,index,number,day){
  const scope=projects[index],owner=people[index],goal=scope+'核对虚构'+['书签','台签','灯牌'][17-day]
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  const draft=page.getByLabel('消息草稿',{exact:true})
  await draft.fill(goal)
  await button(page,'用本条拟定分工').click()
  const field=name=>editor.getByLabel(name,{exact:true})
  // 防止切换后错误带入他人或额外步骤。空覆盖意味着沿用首任的默认引擎。
  for(const label of ['交付负责人','步骤1执行者'])assert.equal(await field(label).locator('option:checked').innerText(),owner)
  assert.equal(await field('步骤1输入').inputValue(),goal)
  assert.equal(await field('步骤2名称').count(),0)
  assert.equal(await field('步骤1引擎').inputValue(),'')
  await field('验收条件').fill('仅比较虚构标牌期限，本次不执行。')
  // 本批只确认三份分工，核对后不追加额度、选择资料、验证或投递。
  await button(editor,'核对分工').click()
  await button(editor,'确认分工').waitFor()
  const preview=await editor.innerText()
  assert.ok(preview.includes(goal)&&preview.includes('默认 Codex')&&/目录\s*无/.test(preview))
  await button(editor,'确认分工').click()
  await editor.waitFor({state:'hidden'})
  const card=page.locator('[data-task-id]').filter({hasText:goal})
  await button(card,'查看分工').waitFor()
  const id=await card.getAttribute('data-task-id')
  assert.ok(id)
  await draft.fill('')
  return {id,scope,owner,goal,number,due:await deadline(page,card,number,day)}
}

/** 只查当前页面的正式队列列表。业务编号限留驱动内存，不请求正文、令牌、执行、记忆或调度操作。 */
async function list(page){
  return page.evaluate(async()=>{
    const requestId=crypto.randomUUID(),r=await window.organization({op:'queue',requestId,command:{kind:'list'}})
    if(r.requestId!==requestId||r.error||!r.queue)throw Error('BRIEF_DESK_QUEUE')
    const {capacity,occupied,simulated,groups}=r.queue.view
    // 只交叉核对固定首任、任务和排队身份。任何关联条目数变化均需阻断，不能只取第一条继续。
    const tasks=groups.map(({scopeId,taskId,scope,lead,delivery,sameOwner,version,goal,budget,rows})=>{
      if(rows.length!==1)throw Error('BRIEF_DESK_ROWS')
      const [{itemId,revision,status,position,attempts,engine,executor}]=rows
      return {scopeId,taskId,scope,lead,delivery,sameOwner,version,goal,budget,itemId,revision,status,position,attempts,engine,executor}
    })
    return {capacity,occupied,simulated,tasks}
  })
}

/** 校验三项确属本批且没有用量。乙空缺后仅允许该项失权暂停，不能将其他任务的冻结解释为正常手调。 */
export function inspectQueue(view,plans,vacant=false){
  const {capacity,occupied,simulated,tasks}=view
  assert.ok(capacity===1&&occupied===0&&simulated===false&&plans.length===3&&tasks.length===3)
  assert.ok(new Set(plans.map(p=>p.id)).size===3&&new Set(tasks.map(t=>t.itemId)).size===3)
  const scopes=new Map()
  for(const {id,scope,owner,goal} of plans){
    const t=tasks.find(item=>item.taskId===id),removed=vacant&&scope===projects[1]
    assert.ok(t?.scopeId&&t.itemId&&t.scope===scope&&t.goal===goal&&t.version===1&&t.executor===owner)
    assert.ok(t.lead===(removed?'待指定':owner)&&t.delivery===owner&&t.sameOwner===!removed)
    // 零消耗仍须验证无预留、无预算、无已启动尝试，失权后的旧任职不得留在可调度状态。
    assert.ok(t.engine==='Codex'&&t.attempts===0&&t.status===(removed?'已暂停':'等待额度'))
    assert.ok(same(t.budget,{limit:0,used:0,held:0,revision:0}))
    if(scopes.has(scope))assert.ok(scopes.get(scope)===t.scopeId)
    scopes.set(scope,t.scopeId)
  }
  const pair=projects.slice(0,2).map(p=>scopes.get(p))
  assert.ok(pair.every(Boolean)&&pair[0]!==pair[1])
  return pair
}

/** 通过同一用户查询重新比较首版任务和排队条目。仅最终撤销乙任职允许乙相应变化，甲仍须和最初完全相同。 */
export async function unchanged(work,vacant=false){
  const {page,plans,before}=work,now=await list(page)
  inspectQueue(now,plans,vacant)
  if(!vacant)assert.ok(same(now,before))
  else for(const prior of before.tasks){
    const next=now.tasks.find(task=>task.taskId===prior.taskId)
    assert.ok(next.scopeId===prior.scopeId&&next.itemId===prior.itemId)
    if(prior.scope===projects[0])assert.ok(same(next,prior))
  }
  return now
}

/** 创建三个全新虚构项目。甲两项故意先登记较晚期限，乙最早，丙全程不勾选；只用一名额显露真实等待额度状态。 */
export async function setup(work){
  const {page}=work,initial=await list(page),roles=[],plans=[]
  assert.ok(same(initial,{simulated:false,capacity:0,occupied:0,tasks:[]}))
  for(const index of projects.keys()){
    roles.push(await create(work,index))
    if(index===0)plans.push(await plan(page,index,1,17),await plan(page,index,2,16))
    if(index===1)plans.push(await plan(page,index,1,15))
  }
  // 不追加调用数。名额未设置时显示的等待名额不可当作正式的用户额度决定。
  await button(page,'主会话').click()
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('并发名额　0 / 0',{exact:true}).waitFor()
  assert.equal(await panel.locator('[data-queue-task]').count(),plans.length)
  await panel.getByLabel('并发名额',{exact:true}).fill('1')
  await button(panel,'设置名额').click()
  await panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  await button(panel,'关闭执行队列').click()
  await panel.waitFor({state:'hidden'})
  const before=await list(page)
  return {roles,plans,before,ids:inspectQueue(before,plans)}
}

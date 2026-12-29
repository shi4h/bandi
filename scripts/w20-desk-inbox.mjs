import assert from 'node:assert/strict'
import {isDeepStrictEqual as same} from 'node:util'
import {button,reference} from './home-check.mjs'
import {openTaskDraft,seedEmptyProjects} from './queue-setup.mjs'
import {deskWindows} from './w20-desk-order-window.mjs'
import {inboxProof,inboxShots} from './w20-desk-inbox-proof.mjs'

const cases=[
  {scope:'A 商城',owner:'小林',title:'A 商城核对虚构书签'},
  {scope:'B 订单',owner:'小谭',title:'B 订单核对虚构折扇'},
  {scope:'C 报表',owner:'小禾',title:'C 报表核对虚构纸船'}
]

/** 三个专属任职只撤第二项。按本次实际列表顺序定位受影响项目，不假定服务按名称或按创建时刻排序。 */
export function inboxFacts({drafts,posts},plans,removed,original){
  assert.ok(plans.length===3&&posts.length===3&&drafts.length===3&&new Set(plans.map(row=>row.draftId)).size===3)
  for(const [index,plan] of plans.entries()){
    const draft=drafts.find(row=>row.draftId===plan.draftId)
    assert.ok(draft&&draft.status==='open'&&draft.taskId===''&&draft.revision===1)
    const post=posts.find(row=>row.id===draft.scope)
    assert.ok(post&&post.name===plan.scope&&post.owner===plan.owner&&post.active===Number(!removed||index!==1))
    // 项目正文、目标、交付和执行任职均来自该单，不能用另一个同名草案替代失效草案。
    const form=JSON.parse(draft.form)
    assert.ok(form.goal===plan.title&&form.deliveryId===post.post&&form.steps.length===1&&form.steps[0].postId===post.post&&
      form.steps[0].input===plan.title&&same(form.steps[0].resourceIds,[]))
  }
  // 撤任后不能把删除旧项、转派新成员或取消草案伪装为正常跳过。按原始快照只允许一位成员失去任职。
  if(original){
    const expected=structuredClone(original)
    if(removed)expected.posts.find(row=>row.name===plans[1].scope).active=0
    assert.ok(same(expected,{drafts,posts}))
  }else assert.ok(!removed)
  return {drafts,posts}
}

/** 通过普通组织面板补建第三个无目录项目。独立草案保持未确认，不从受控服务注入任务或人为指定排序。 */
async function prepare(page){
  await seedEmptyProjects(page)
  await button(page,'AI 组织').click()
  await button(page,'新建项目').click()
  const dialog=page.getByRole('dialog',{name:'新建项目',exact:true})
  await dialog.getByLabel('项目名称',{exact:true}).fill(cases[2].scope)
  await dialog.getByLabel('专属 Bot 名称',{exact:true}).fill(cases[2].owner)
  await dialog.getByText('已预览 0 个目录',{exact:true}).waitFor()
  await button(dialog,'创建并进入').click()
  await button(page,'更换负责人').waitFor()
  await button(page,'主会话').click()
  const plans=[]
  for(const spec of cases){
    // 仅先核原目标，关闭分工窗口不触碰确认、取消或派发。每份草案的原号只留在控制器内存。
    const {draftId}=await openTaskDraft(page,spec)
    const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
    assert.ok(draftId&&await editor.getByLabel('任务目标',{exact:true}).inputValue()===spec.title)
    await button(editor,'关闭任务分工').click()
    await editor.waitFor({state:'hidden'})
    plans.push({...spec,draftId})
  }
  return plans
}

/** 只从当前可见行取得服务印记。三项独立未派发，撤任后的两项必须是原第一、第三项且原印记未换。 */
async function current(page,plans,later){
  const expected=later?[plans[0],plans[2]]:plans
  await page.waitForFunction(count=>document.querySelector('.inboxResults[aria-busy=false]')&&
    document.querySelectorAll('.inboxResults [data-inbox-key]').length===count,expected.length)
  const ordered=[],rows=page.locator('.inboxResults [data-inbox-key]')
  for(let i=0;i<expected.length;i++){
    const line=rows.nth(i),text=await line.innerText(),ref=await reference(line)
    const matches=expected.filter(row=>text.includes(row.scope)&&text.includes(row.owner))
    assert.ok(ref.key&&ref.stamp&&matches.length===1&&text.includes('草案待核对，尚未派发。'))
    ordered.push({...matches[0],ref})
  }
  assert.ok(new Set(ordered.map(row=>row.draftId)).size===expected.length)
  if(later)assert.ok(same(ordered,expected))
  return ordered
}

/** 读取原失效印记两次，不能返回可操作目标或自动指向其余任职。该查询只走公开只读定位，不改选择游标。 */
async function expired(page,ref){
  assert.ok(await page.evaluate(async ref=>{
    for(let n=0;n<2;n++){
      const requestId=crypto.randomUUID()
      const result=await window.organization({op:'inbox',requestId,command:{kind:'locate',ref}})
      const location=result.inbox?.location
      if(requestId!==result.requestId||location?.state!=='expired'||'target' in location||'item' in location)return false
    }
    return true
  },ref))
}

/** 首次等当前窗口真实展示三项后再核实已读，之后原服务应一直没有新增提醒。控制器只读列表，绝不代发已读。 */
async function noReminder(work,visible,first=false){
  const {page}=work.ui
  if(first){
    // 必须由前台窗口自行完成可见性核验，不能用隐藏列表或直接标为已读代替。三行依次滚入可见区。
    await page.waitForFunction(()=>document.hasFocus()&&!document.hidden)
    const rows=page.locator('.inboxResults [data-inbox-key]')
    for(let i=0;i<visible.length;i++)await rows.nth(i).scrollIntoViewIfNeeded()
    await page.locator('.navBell[data-unread=false]').waitFor({state:'attached'})
  }
  const clear=await page.evaluate(async refs=>{
    const requestId=crypto.randomUUID()
    const result=await window.organization({op:'inbox',requestId,command:{kind:'list',filter:{group:'pending'},limit:24}})
    const view=result.inbox?.view
    // 只核同一份原印记，不能用“待办已丢失”解释没有未读。重启会重建服务，不在此断言跨进程已读。
    return result.requestId===requestId&&!result.error&&view?.notices.length===0&&view.items.length===refs.length&&
      view.items.every((item,i)=>item.key===refs[i].key&&item.stamp===refs[i].stamp)
  },visible.map(plan=>plan.ref))
  assert.ok(clear)
  work.reads++
}

/** 每次只能由总览按钮主动定位。以真实编辑器原号、版次、输入和执行者确认落点，不把原项回查当成下一项。 */
async function next(work,index){
  work.step=index===0?'FIRST_TARGET':'THIRD_TARGET'
  const {page}=work.ui,plan=work.plans[index]
  await button(page.locator('.inboxPage'),'查看下一项').click()
  const editor=page.getByRole('dialog',{name:'任务分工',exact:true})
  const anchor=editor.locator('[data-inbox-plan]')
  const source=work.before.drafts.find(row=>row.draftId===plan.draftId)
  assert.ok(await anchor.getAttribute('data-inbox-plan')===plan.draftId&&await anchor.getAttribute('data-inbox-scope')===source.scope&&
    await anchor.getAttribute('data-inbox-revision')===String(source.revision))
  assert.ok(await editor.getByLabel('任务目标',{exact:true}).inputValue()===plan.title&&
    await editor.getByLabel('步骤1执行者',{exact:true}).locator('option:checked').innerText()===plan.owner)
  work.visited.push(index+1)
  if(index===2)await work.shot(1)
  // 仅关闭核对，不签收、派发或再次生成。返回总览从原筛选重新读取，并保留本次主动定位位置。
  await button(editor,'关闭任务分工').click()
  await editor.waitFor({state:'hidden'})
  work.step=index===0?'FIRST_RETURN':'THIRD_RETURN'
  await button(page,'返回总览').click()
  const visible=await current(page,work.plans,index===2)
  await noReminder(work,visible)
}

/** 由使用者可见的原组织面板只撤一名项目专属负责人。只在无已派发步骤的情况下确认，绝不改派或补任。 */
async function revoke(page,plan){
  await button(page,plan.scope).click()
  await button(page,'撤销'+plan.owner+'的任职').click()
  const dialog=page.getByRole('dialog',{name:'撤销任职',exact:true})
  await dialog.getByText(plan.scope+' · '+plan.owner,{exact:true}).waitFor()
  await dialog.getByText('确认后受影响的步骤 · 0',{exact:true}).waitFor()
  assert.ok((await dialog.innerText()).includes('专属身份仍归本项目。'))
  await button(dialog,'确认撤销').click()
  await button(page,'补任负责人').waitFor()
  await button(page,'工作总览').click()
}

/** 首窗从零建三份独立草案。先定位首项，撤任第二项后原序再前进一次，避免全部失效时误判为成功。 */
async function initial(work){
  const {page}=work.ui
  work.step='EMPTY'
  assert.ok(same(await work.inspect(),{drafts:[],posts:[]}))
  work.step='DRAFTS'
  const plans=await prepare(page)
  work.step='INITIAL_LIST'
  await button(page,'工作总览').click()
  work.plans=await current(page,plans,false)
  work.visited=[]
  work.reads=0
  work.before=inboxFacts(await work.inspect(),work.plans,false)
  work.counts=[work.plans.length]
  work.step='INITIAL_READ'
  await noReminder(work,work.plans,true)
  await work.shot(0)
  // 必须先定位第一项，撤销后再走同一总览的“下一项”，不得通过改筛选直接跳到第三项。
  await next(work,0)
  inboxFacts(await work.inspect(),work.plans,false,work.before)
  await work.resize(1280)
  const second=work.plans[1]
  work.step='REVOKE'
  await revoke(page,second)
  work.step='EXPIRED'
  work.counts.push((await current(page,work.plans,true)).length)
  await expired(page,second.ref)
  await next(work,2)
  // 除了只读服务的未读计数，再查真实通知记录。即使旧项已归为历史，也不能重新出现可操作的原项。
  work.step='REMINDERS'
  await button(page,'通知记录').click()
  const dialog=page.getByRole('dialog',{name:'通知记录',exact:true})
  await dialog.getByText('没有未读提醒。已读事项仍可在工作总览中处理。',{exact:true}).waitFor()
  assert.ok(!await button(dialog,'查看原项').count())
  await button(dialog,'关闭通知记录').click()
  await dialog.waitFor({state:'hidden'})
  inboxFacts(await work.inspect(),work.plans,true,work.before)
}

/** 冷启后仅回到总览。两条原项目印记和三份原草案仍各归其主，撤销的任职不能通过旧通知回到分工。 */
async function reopened(work){
  const {page}=work.ui
  work.step='COLD_LIST'
  await button(page,'工作总览').click()
  work.counts.push((await current(page,work.plans,true)).length)
  work.step='COLD_EXPIRED'
  await expired(page,work.plans[1].ref)
  await work.shot(2)
  const {drafts,posts}=inboxFacts(await work.inspect(),work.plans,true,work.before)
  work.facts={独立项目:posts.length,原草案:drafts.length,第二项撤任:posts.filter(post=>!post.active).length,待派发数:work.counts,
    主动下一项:work.visited,原失效项无目标:true,原两项印记不变:true,原窗已读复查:work.reads,原窗重复提醒:0,草案未改写:true,派发:0}
}

/** 使用已安装的普通工作区，入参限当前模式、控制器、截图目录与阶段。两次启动均为空运行时，返回本地脱敏报告。 */
export async function deskInbox(options){
  return deskWindows(options,{shots:inboxShots,first:initial,second:reopened,proof:inboxProof})
}

import assert from 'node:assert/strict'
import {isDeepStrictEqual as same} from 'node:util'
import {button} from './home-check.mjs'
import {deskWindows} from './w20-desk-order-window.mjs'
import {orderProof,orderShots} from './w20-desk-order-proof.mjs'

const questions=['虚构灯会几点开始？','虚构灯会几点结束？']
const states=['等待前序','已暂停','等待调度','等待调度']
const restoredNotice='已恢复原问题。尚未验证或发送，请重新核对。'
const restoredTitle='个人空间 · 普通问答 · 用户确认恢复'

/** 比对同一总管、原受理号和前后序。恢复只许改变队列状态，改题、换人、重新受理或自动调度都应中止。 */
export function orderFacts({items,events,receipts,capacity},phase,prior){
  assert.ok(Number.isInteger(phase)&&phase>=0&&phase<4&&items.length===2&&capacity===1)
  const [a,b]=items
  assert.ok(a.id&&b.id&&a.id!==b.id&&a.scope&&a.scope===b.scope&&a.lane&&a.lane===b.lane)
  assert.ok(a.state===(phase?'withdrawn':'queued')&&b.state===(phase===1?'paused':'queued'))
  const original=items.map(({id,scope,lane,body,source,taskId,step,armed,attemptId},index)=>{
    // 第一题的恢复草稿和第二题的待核对文字是两件独立原件。必须各有独立受理，且不能有任务归属。
    const input=JSON.parse(source)
    assert.ok(taskId===null&&step===null&&armed===0&&attemptId===null&&body===questions[index])
    assert.ok(input.scope===scope&&input.input===body&&input.engine==='Codex'&&input.questionReceipt&&
      receipts[index+1]?.requestId===input.questionReceipt&&
      input.postId&&input.taskId===null&&input.step===null&&same(input.paths,[]))
    return {id,scope,lane,body,input}
  })
  const [{input:first},{input:second}]=original
  assert.ok(first.questionReceipt!==second.questionReceipt&&first.postId===second.postId&&first.permission===second.permission)
  assert.ok(phase===0?!prior:same(prior,original))
  // 设置名额、两次独立受理、撤回和恢复各占一份原回执。只有撤回对应的决定可取回第一题。
  assert.ok(receipts.length===3+Math.min(phase,2)&&new Set(receipts.map(row=>row.requestId)).size===receipts.length)
  assert.ok(receipts.every((row,i)=>row.restored===(i===3?a.id:null)))
  // 只有明确点击恢复后的第五份原回执可以给出该结论，冷启仍须核对同一决定和完整的未发送说明。
  assert.ok(receipts.every((row,i)=>(row.notice===restoredNotice)===(i===4)))
  // 精确约束独立恢复次数，不能只看终态。冷启禁止第二次恢复、追加请求或产生调度事件。
  const expected=[[a.id,'已排队'],[b.id,'已排队']]
  if(phase>0)expected.push([a.id,'已撤回'],[b.id,'已暂停'])
  if(phase>1)expected.push([b.id,'用户确认恢复'])
  assert.ok(same(events.map(row=>[row.itemId,row.label]),expected))
  return original
}

/** 核对原队列倒序展示的五条记录。只允许最新一条是独立恢复，错误范围、重复事件和缺失等待说明均不能过关。 */
export function resumeEvent(rows){
  assert.ok(rows.length===5&&rows[0].title===restoredTitle&&rows[0].detail==='保留原配置，等待本人核对普通问题。')
  assert.ok(rows.filter(row=>row.title?.includes('用户确认恢复')).length===1)
  assert.ok(rows.every((row,index)=>row.sequence?.startsWith('第 '+(5-index)+' 条 · ')))
}

/** 首窗确认后和冷启时均从队列记录核对。只观察产品原始展示和错误状态，不重按恢复、不触发验证。 */
async function receipt(panel,details){
  // qzjcnlqx 在 queue-change 后触发后台刷新，页脚最近回执会被主动清除。等待持久化的原事件，
  // 并由 orderFacts 严查同次决定的原提示，防止漏掉短暂提示或仅凭终态把一次失败判为成功。
  await details.getByText(restoredTitle,{exact:true}).waitFor()
  assert.ok(!await panel.getByRole('alert').count()&&!await button(panel,'核对原请求').count())
  const rows=await details.locator('.source').evaluateAll(nodes=>nodes.map(node=>({
    title:node.querySelector('b')?.textContent,detail:node.querySelector('p')?.textContent,
    sequence:node.querySelector('small')?.textContent
  })))
  resumeEvent(rows)
}

/** 只在主会话打开原执行队列。首次由本人界面设置名额，冷启必须直接读回，不能再次调整。 */
async function enter(work,initial){
  const {page}=work.ui
  await button(page,'执行队列').click()
  const panel=page.getByRole('dialog',{name:'执行队列',exact:true})
  await panel.getByText('受控项目',{exact:true}).waitFor()
  if(initial){
    await panel.getByLabel('并发名额',{exact:true}).fill('1')
    await button(panel,'设置名额').click()
  }
  await panel.getByText('并发名额　0 / 1',{exact:true}).waitFor()
  const details=panel.locator('.queueDetails')
  assert.ok(!await button(panel,'调度就绪项').count()&&!await panel.locator('.queueSignals').count())
  return {panel,details,field:details.getByLabel('普通问题',{exact:true})}
}

/** 查看两条原卡和当批只读流水。先等实际刷新，再固定原号复查，避免两题文案相近导致误认或观察到旧画面。 */
async function inspectPhase(work,panel,phase){
  const cards=panel.locator('[data-queue-task=""] [data-queue-item]')
  await cards.nth(1).getByText(states[phase],{exact:true}).waitFor()
  assert.ok(await panel.locator('[data-queue-item]').count()===2&&await cards.count()===2)
  const original=orderFacts(await work.inspect(),phase,work.original)
  work.original=original
  // 用实际状态入证，不用截图文字或事件历史替代卡片。第一题撤回后不得再有验证入口。
  const first=cards.first(),second=cards.nth(1)
  assert.ok(await first.getAttribute('data-queue-item')===original[0].id&&await second.getAttribute('data-queue-item')===original[1].id)
  assert.ok(await first.getAttribute('data-state')===(phase?'已撤回':'等待调度'))
  // 固定的受理序号与当前排队位置不是同一概念。撤回前题后，第二条仍是原第二题，但位置已变为第一位。
  assert.ok(await second.getByText('普通问答 · 第 2 条',{exact:true}).count()===1)
  assert.ok((await second.innerText()).includes('同会话第 '+(phase?1:2)+' 位'))
  assert.ok(await button(first,'核对普通问题').count()===(phase?0:1)&&await button(second,'核对普通问题').count()===(phase>=2?1:0))
  assert.ok(!await panel.getByLabel('追加调用数',{exact:true}).count()&&await panel.getByText('并发名额　0 / 1',{exact:true}).isVisible())
  work.states.push(await second.getAttribute('data-state'))
  return {first,second}
}

/** 分别在原受理和冷启后核对第二题，始终停在未勾选验证页。任何现成资格、旧答复或错误正文都不得通过。 */
async function preview(second,details){
  await button(second,'核对普通问题').click()
  const verify=button(details,'仅验证本题 4 题')
  await verify.waitFor()
  const checkbox=details.getByRole('checkbox',{name:'已核对，输入全为虚构，仅需文字答复',exact:true})
  assert.ok(await details.locator('[data-reading-input]').textContent()===questions[1]&&!await checkbox.isChecked())
  assert.ok(await verify.isDisabled()&&!await button(details,'只发送本题一次').count()&&!await details.locator('[data-reading-answer]').count())
}

/** 用原受理按钮依次登记两题。撤回第一题时看回原稿，并只清空本次生成的已核对草稿，避免关闭时误触未保存决定。 */
async function withdraw(work,panel,details,field){
  work.step='REGISTER'
  for(const [index,text] of questions.entries()){
    assert.ok(await field.inputValue()==='')
    await field.fill(text)
    await button(details,'受理问题').click()
    await panel.locator('[data-queue-item]').nth(index).waitFor()
  }
  work.step='WAIT'
  const {first}=await inspectPhase(work,panel,0)
  await work.shot(0)
  await work.resize(1280)
  work.step='WITHDRAW'
  await button(first,'撤回').click()
  // 仅允许原前题的预览列出同会话第二条。没有后续影响或额外受影响项都不能确认。
  await details.getByText('普通问答 · 第 2 条',{exact:true}).waitFor()
  assert.ok(same(await details.locator('h4 ~ p').allTextContents(),['普通问答 · 第 2 条']))
  await button(details,'确认撤回').click()
  const origin=details.getByLabel('撤回原文',{exact:true})
  assert.ok(await origin.inputValue()===questions[0])
  work.step='PAUSED'
  const {second}=await inspectPhase(work,panel,1)
  assert.ok(await button(second,'恢复').count()===1)
  await work.shot(1)
  // 撤回原文只保留在当前窗口。冷启仅核验持久化的撤回状态，不声称此处的暂存输入会跨窗口恢复。
  await button(details,'查看草稿').click()
  assert.ok(await field.inputValue()===questions[0])
  await field.fill('')
  return second
}

/** 首窗在两题均未验证时撤回前序，确认后续暂停，再独立恢复原配置。此处永远不点击核验或发送。 */
async function initial(work){
  work.step='EMPTY'
  assert.ok(same(await work.inspect(),{items:[],events:[],receipts:[],capacity:0}))
  work.states=[]
  const {panel,details,field}=await enter(work,true)
  const second=await withdraw(work,panel,details,field)
  work.step='RESUME'
  await button(second,'恢复').click()
  await details.getByText(/固定配置.*Codex/).waitFor()
  await button(details,'确认恢复').click()
  work.step='RESUME_EVENT'
  await receipt(panel,details)
  work.step='RESUME_STATE'
  const seen=await inspectPhase(work,panel,2)
  work.step='PREVIEW'
  await preview(seen.second,details)
  await button(panel,'关闭执行队列').click()
  await panel.waitFor({state:'hidden'})
  work.final=await work.inspect()
  orderFacts(work.final,2,work.original)
}

/** 冷启动不再填入任何内容。原两题和事件保持不变，第二题仍须从未勾选的原文开始核对。 */
async function reopened(work){
  work.step='COLD_QUEUE'
  const {panel,details,field}=await enter(work,false)
  assert.ok(await field.inputValue()==='')
  work.step='COLD_EVENT'
  await receipt(panel,details)
  work.step='COLD_STATE'
  const {second}=await inspectPhase(work,panel,3)
  work.step='COLD_PREVIEW'
  await preview(second,details)
  await work.shot(2)
  await button(panel,'关闭执行队列').click()
  await panel.waitFor({state:'hidden'})
  work.step='COLD_RECEIPTS'
  const final=await work.inspect()
  assert.ok(same(final,work.final))
  const rows=orderFacts(final,3,work.original)
  work.facts={并发名额:1,普通问题:rows.length,同会话:rows[0].lane===rows[1].lane,前题撤回:1,原稿逐字一致:true,
    后题状态:work.states,撤回预览影响:1,原回执:final.receipts.length,确认恢复:1,原配置与正文不变:true,
    重开保留撤回:true,重开未勾选验证:true,任务:0}
}

/** 仅第八候选实装的普通工作区。入口参数由外层提供原启动器、阶段、模式及当批图片目录，返回独立的本地报告。 */
export async function deskOrder(options){
  return deskWindows(options,{shots:orderShots,first:initial,second:reopened,proof:orderProof})
}

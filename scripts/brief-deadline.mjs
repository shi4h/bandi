import assert from 'node:assert/strict'
import {button} from './home-check.mjs'

const local='2031-05-15T09:30'
const displayed=/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC[+-]\d\d:\d\d$/

/** 只读取原卡显示的期限。编号在窗口内核对，不把项目内序号、任务标识或路径写进证据。 */
async function due(card){
  const line=await card.locator('.taskDeadline > span').innerText()
  const match=line.match(/^任务 #\d+\s*·\s*截止时间\s+(.+)$/)
  assert.ok(match,'未找到原项目任务的截止时间')
  const value=match[1]
  if(value!=='未设置')assert.match(value,displayed)
  return value
}

/** 用该实窗在指定日期的时区独立核对偏移，不能把演练机器今天的偏移或固定地区作为期望值。 */
async function expected(page){
  const minutes=await page.evaluate(()=>-new Date(2031,4,15,9,30).getTimezoneOffset())
  assert.ok(Number.isInteger(minutes))
  const offset=Math.abs(minutes)
  return '2031-05-15 09:30:00 UTC'+(minutes<0?'-':'+')+
    String(Math.floor(offset/60)).padStart(2,'0')+':'+String(offset%60).padStart(2,'0')
}

/** 用户打开原卡、修改后取消。只改选择器不能改记录，重新打开时仍须显示先前已登记的值。 */
async function cancelEdit({card,panel,input,old}){
  await button(card,'截止时间').click()
  await panel.waitFor()
  assert.ok((await panel.innerText()).includes(old))
  assert.ok(await button(panel,'确认设置').isDisabled())
  // 使用与正式确认不同的日期，确保下一次打开看到的是原件而非未提交输入。
  const temporary=old.startsWith('2031-05-16')?'2031-05-17T10:00':'2031-05-16T10:00'
  await input.fill(temporary)
  assert.ok(await button(panel,'确认设置').isEnabled())
  await button(panel,'取消').click()
  await panel.waitFor({state:'hidden'})
  const retained=await due(card)
  assert.equal(retained,old)
  return retained
}

/** 明确确认一次带时区的新期限，在弹窗预览、提交前原卡和提交后原卡分别核对，避免把输入值当成保存结果。 */
async function setDeadline({card,panel,input,old,target,shot}){
  await button(card,'截止时间').click()
  await panel.waitFor()
  assert.ok((await panel.innerText()).includes(old))
  assert.ok(await button(panel,'确认设置').isDisabled())
  await input.fill(local)
  // 比较完整的本地时间和偏移，不能只匹配当天日期或小时。
  assert.ok((await panel.innerText()).includes(target))
  assert.equal(await due(card),old)
  await shot('原任务截止确认')
  await button(panel,'确认设置').click()
  await panel.waitFor({state:'hidden'})
  const saved=await due(card)
  assert.equal(saved,target)
  return saved
}

/** 明确清除前仍应保留刚确认的值。空输入不能代替清除决定，只有点确认清除后才显示未设置。 */
async function clearDeadline({card,panel,input,target,shot}){
  await button(card,'截止时间').click()
  await panel.waitFor()
  assert.ok((await panel.innerText()).includes(target))
  assert.ok([local,local+':00'].includes(await input.inputValue()))
  // 清空输入只用于核对保存保护，不应自行生成清除请求。
  await input.fill('')
  assert.ok(await button(panel,'确认设置').isDisabled())
  await button(panel,'清除截止时间').click()
  await panel.getByText('确认后清除此版任务的截止时间。',{exact:true}).waitFor()
  const before=await due(card)
  assert.equal(before,target)
  await shot('原任务截止清除')
  await button(panel,'确认清除').click()
  await panel.waitFor({state:'hidden'})
  const after=await due(card)
  assert.equal(after,'未设置')
  return {确认清除前:before,确认清除后:after}
}

/** 调用方已从简报进入养老项目的原申请。仅在该原卡操作期限，完成后保留项目现场与原步骤状态。 */
export async function checkDeadline({page,shot}){
  const project=page.locator('main .top').getByText('养老服务平台',{exact:true})
  await project.waitFor()
  const card=page.locator('main [data-task-id]')
  await card.locator('.taskSteps [data-work-id]').filter({hasText:'等待测试许可'}).waitFor()
  assert.equal(await card.count(),1)
  // 仅用明确标注过时区的已有期限做对照。防止误用未设期限的其他样本或本次设定与原值相同。
  const old=await due(card)
  const target=await expected(page)
  assert.match(old,displayed)
  assert.notEqual(old,target)
  const prior=await card.locator('.taskSteps').innerText()
  const panel=page.getByRole('dialog',{name:'任务截止时间',exact:true})
  const input=panel.getByLabel('本地截止时间',{exact:true})
  const ui={card,panel,input,old,target,shot}
  const cancelled=await cancelEdit(ui)
  const saved=await setDeadline(ui)
  const cleared=await clearDeadline(ui)
  // 期限操作不能切换项目、改派任务或处理原申请。只返回脱敏时间和核验状态。
  assert.equal(await project.innerText(),'养老服务平台')
  assert.equal(await card.locator('.taskSteps').innerText(),prior)
  assert.equal(await page.locator('dialog[open],[role="alert"]').count(),0)
  return {旧值:old,取消后:cancelled,新值:saved,...cleared,原步骤未变:true,停留原项目:true}
}

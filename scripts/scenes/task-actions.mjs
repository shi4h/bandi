import assert from 'node:assert/strict'
import {button} from '../home-check.mjs'

export function progressActions(entry) {
  return entry.getByRole('button',{name:/继续|重试|派发|恢复执行|确认执行|提交代码|标记完成/})
}

/** 只检查指定回合或入口，避免把其他任务的操作当作当前任务的操作。 */
export async function checkActions(entry,primary) {
  await entry.waitFor()
  const actions=entry.locator('button.primary:visible')
  assert.deepEqual(await actions.allInnerTexts(),primary?[primary]:[])
  const advance=progressActions(entry)
  if(primary)await button(entry,primary).click({trial:true})
  assert.deepEqual(await advance.allInnerTexts(),primary?[primary]:[])
}

/** 当前任务的详情默认折叠。展开后与结果卡、待办逐项核对相同的两条宿主意见。 */
export async function checkFailure(entry,reasons) {
  const notice=entry.locator('.failureNotice')
  await notice.waitFor()
  const folded=notice.locator('details:not([open]) summary')
  if(await folded.count())await folded.click()
  const text=await notice.innerText()
  assert.match(text,/本轮已停止 · 验收未通过 · 任务未完成/)
  assert.match(text,/剩余 0 次（已用尽） · 不会自动继续 · 未交付/)
  assert.deepEqual(await notice.locator('p:visible').allInnerTexts(),reasons)
  await checkActions(entry,'继续修复并复验')
}

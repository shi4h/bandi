import assert from 'node:assert/strict'
import {openQueue} from './queue-reopen.mjs'
import {seedQueue} from './queue-setup.mjs'
import {begin,queueSummary,recover} from './recovery-queue.mjs'
import {trialHome,trialWindow} from './win-input.mjs'
import {safeJson} from './win-report.mjs'
import {inWindow,resize} from './win-window.mjs'

const pictures=['暂停未决','重开核对占用','旧回执不调度','主动调度清单']

/** 仅放行本档按序出现的四个固定阶段。整窗也会拍到弹窗背景，须在落盘前核对页面与可见输入框没有路径。 */
async function beforeCapture({page,panel,trial},label) {
  assert.ok(label===pictures[trial.files.length]&&label!==undefined,'队列截图阶段不符')
  await panel.waitFor()
  // 队列样本没有绑定目录。复用实窗脱敏规则，发现位置、身份或认证原文即中止，不把页面文字写入报告。
  const fields=await page.locator('textarea:visible,input:visible').evaluateAll(nodes=>nodes.map(node=>node.value))
  safeJson([await page.locator('body').innerText(),...fields])
}

/** 用同一 pack 两次启动，trial 只在本档内存保留原任务和步骤编号。返回两次主窗核对结果及模拟端计数。 */
async function checkWidth(pack,width,output) {
  assert.ok(pack?.trial===true,'队列恢复只允许独立实窗测试包')
  const trial={width,output,beforeCapture,files:[],stages:[]}
  const first=await inWindow(pack,async ui=>{
    await trialHome(ui,true)
    await resize(ui,width)
    // 仅在首窗空库用可见控件造样。沿用本次窗口的异常监听，避免错把重开前的异常算作新窗结果。
    trial.errors=ui.errors
    trial.tasks=await seedQueue(ui.page)
    await begin(await openQueue(ui.page,trial))
  })
  // inWindow 已确认首进程正常退出。重开只按原编号连接队列，找不到时不得补建同名任务。
  const reopened=await inWindow(pack,async ui=>{
    await trialWindow(ui.page)
    await resize(ui,width)
    trial.errors=ui.errors
    await recover(await openQueue(ui.page,trial))
  })
  // 既核对两次运行版本，又核准实际生成的图名，禁止从输出目录枚举其他文件补齐证据。
  assert.deepEqual(first.运行版本,reopened.运行版本)
  assert.deepEqual(trial.files,pictures.map(label=>label+'-'+width+'.png'))
  return {...first,...queueSummary(trial),重开:reopened}
}

/** fresh 由实装检查提供，逐档分配新库。output 仅收本轮截图，返回三档恢复记录和归档前待复核的文件名。 */
export async function checkInstalledQueue({fresh,output}) {
  const rows=[]
  for(const width of [1440,1280,1024])rows.push(await checkWidth(fresh(),width,output))
  // 连日常复跑也要检查脱敏，避免只有发布时才发现不应外传的标识。
  const result={队列恢复:rows,截图:rows.flatMap(row=>row.截图)}
  safeJson(result)
  return result
}

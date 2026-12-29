import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {writeFileSync,realpathSync} from 'node:fs'
import {basename,join,resolve} from 'node:path'
import {workspaceSampleScope} from './workspace-sample.mjs'
import {safeJson} from './win-report.mjs'
import {observeCards,queueSnapshot,typeDraft} from './workspace-metrics-events.mjs'
import {observeWorkspace,resourceWindow} from './workspace-metrics-process.mjs'
import {compareMetrics,duringTyping} from './workspace-metrics-budget.mjs'

/** 零任务用整个空闲窗口，一或四项用本次投递与明确终态的交集。不能从进度动画或耗时猜测真实共同区间。 */
export function activePeriod(rows,frames) {
  if(!frames.length)return null
  if(!rows.length)return [frames[0].before,frames.at(-1).after]
  if(rows.some(row=>!Number.isFinite(row.submitted)||!Number.isFinite(row.ended)))return null
  const start=Math.max(...rows.map(row=>row.submitted)),end=Math.min(...rows.map(row=>row.ended))
  return start<end?[start,end]:null
}

/** 每次实窗留一份独占脱敏样本。先检查范围和敏感项，再写文件，不覆盖前一次或把大量采样帧拼进终端。 */
function archive(ui,packet) {
  const {root,output}=ui
  assert.ok(output===resolve('release',basename(root))&&realpathSync.native(output)===output)
  safeJson(packet)
  const text=JSON.stringify(packet)+'\n',name='workspace-metrics.json'
  writeFileSync(join(output,name),text,{flag:'wx'})
  return {样本文件:name,字节:Buffer.byteLength(text),SHA256:createHash('sha256').update(text).digest('hex')}
}

/** 建立本次实窗观测。tasks 为已确认分工、尚未派发的 0、1 或 4 个原任务号，均为独立单步。
 * 只在启用观测的调用者显式调用 typing 时合成输入。此模块不建任务、不授权、不发送、不重跑失败样本。 */
export async function workspaceMetrics(ui,{tasks=[]}={}) {
  assert.ok(Array.isArray(tasks)&&[0,1,4].includes(tasks.length)&&new Set(tasks).size===tasks.length&&
    tasks.every(key=>typeof key==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)))
  tasks=[...tasks]
  const {root,profile,app,page,draftMs}=ui
  const scope=workspaceSampleScope(root)
  assert.ok(scope.profile===profile)
  const epoch=Date.now(),baseline=performance.now()
  let drift=0
  /** 队列和原生时间戳均为本机 UTC 毫秒。额外用单调时钟核查跨组件时间漂移，异常时保留原数据。 */
  function clock() {
    const wall=Date.now()-epoch
    drift=Math.max(drift,Math.abs(performance.now()-baseline-wall))
    return wall
  }
  const initial=await queueSnapshot(app,scope,tasks,epoch)
  const {totals}=initial
  assert.ok(totals.items===tasks.length&&!totals.personal&&!totals.history&&!totals.personalUsage&&
    !totals.attempts&&!totals.calls&&!totals.logs&&!totals.simulated&&initial.rows.every(row=>!row.confirmed&&row.item==='queued'))
  const observer=await observeCards(page,tasks,epoch)
  const probe=await observeWorkspace(app,clock).catch(async error=>{await observer();throw error})
  let attempted=false,done=false,input
  /** 供调用者在最后一次确认后核对实际受理；不轮询 UI，不强制等待所有回合启动，以免补录不存在的共同窗口。 */
  async function live() {
    assert.ok(!done)
    const {totals,rows}=await queueSnapshot(app,scope,tasks,epoch)
    return {submitted:rows.filter(row=>row.submitted!==null).length,started:rows.filter(row=>row.started!==null).length,
      ended:rows.filter(row=>row.ended!==null).length,occupied:totals.occupied,
      active:rows.filter(row=>row.submitted!==null&&row.ended===null&&row.settled===null).length}
  }
  /** 一份原稿只测一次，失败也不能清空后重试，避免改动证据。 */
  async function typing() {
    assert.ok(!done&&!attempted)
    attempted=true
    input=await typeDraft(page,clock)
    return structuredClone(input)
  }
  /** 在关窗前结束取样并复核当前原库。输入或回合失败不强行生成通过记录，保留原样本和可独立核验的项目。 */
  async function stop() {
    assert.ok(!done)
    done=true
    const sample=await probe.stop(!tasks.length)
    const cards=await observer()
    const {totals,rows}=await queueSnapshot(app,scope,tasks,epoch)
    const frames=sample.frames,period=activePeriod(rows,frames)
    const resources=resourceWindow(sample,period,tasks.length)
    clock()
    const measures={draftMs,totals,rows,cards,input,period,drift}
    const checks=compareMetrics({...measures,resources})
    // 证据只含同一原件摘要、计数、相对毫秒和匿名角色。原始 CPU 是 100 ns 单位的系统累计时间。
    const proof=ui.report?.原件
    const file=archive(ui,{版本:1,安装包:proof?.安装包,业务:proof?.业务,清单:proof?.清单,
      说明:'rows 每行依次为本轮序号、角色、客户端根序号、工作集 KiB、峰值 KiB、累计 CPU 计数（100 ns）',
      ...measures,...sample})
    return {任务:tasks.length,...file,测量口径:'单窗观察。合成预编辑。按本机投递至原生终态取交集，不代表 HTTP 传输。共享页会重复计数。',
      逻辑核数:frames[0].cores,时钟最大偏差毫秒:drift,共同区间毫秒:period,帧数:frames.length,队列:totals,
      输入:input??null,输入期间事件:duringTyping(measures),进程:resources,...checks}
  }
  return {typing,live,stop,closed:probe.closed}
}

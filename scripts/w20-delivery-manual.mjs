import assert from 'node:assert/strict'
import {checkProjectFiles} from './project-window.mjs'
import {ledger} from './review-proof.mjs'
import {relayReview} from './project-channel.mjs'
import {bindWritten} from './w20-project-originals.mjs'

/** 只绑定已结算后的本批专用窗口，退回和补样仍由本人单独授权。交接前也须核对原库、双仓、实际补样文件。 */
function sample(ui,output) {
  checkProjectFiles(ui,output,true)
  const {app,folder}=ui,files=bindWritten(ui)
  /** 旧驱动只在入口核过路径，等待中若改名并改写路径参数就会跟随原文件。固定原窗及原位置后再核实每个交接点。 */
  function check() {
    assert.ok(ui.app===app&&ui.folder===folder)
    files.check()
    checkProjectFiles(ui,output,true)
  }
  /** 只有服务已收到本人的退回和额外补样决定，才供给本轮唯一固定文件。原件变化时绝不覆盖或重试。 */
  async function provide() {
    check()
    const {导出:task}=await ledger(ui)
    assert.ok(task.负责人不变&&task.独立任职&&task.尝试总数===1&&task.复核次数===0&&task.未结束===0)
    assert.deepEqual(task.决定.map(entry=>entry.动作),['准备','退回'])
    const [first]=task.版本
    // 首版无独立复核、无提交，只有已核准的首行测试。用例来自本人本轮的单独决定，不记作模型写入。
    assert.ok(first.阶段==='已退回'&&first.测试项===1&&first.原操作?.原写入回执及后态一致)
    // 查询实际回执时可能换件。只在核权成功后复查同一组原件，再用独占文件句柄建立用例。
    check()
    files.provide()
  }
  return {provide,check}
}

/** 仅供 W20 实装手动控制器在已结算开发后等待。由服务的单次许可限定时长，退出或超时没有交接就不启动客户端。 */
export async function manualReview({ui,host,control,output}) {
  const {provide,check}=sample(ui,output)
  const first=await host.read(2048,0,true)
  if(first===null)return 'unused'
  assert.deepEqual(first,{example:true})
  await provide()
  host.write({provided:true})
  // 用户可在提供用例后直接离开。只有真实二版交接到达才向外层请求两次独立挑战和一次复核。
  const next=await host.read(4096,0,true)
  if(next===null)return 'unused'
  assert.deepEqual(Object.keys(next),['review'])
  // 从补样到本人选择复核之间可能改变任一文件，禁止把同名替身传给独立复核。
  check()
  return relayReview(control,host,next.review)
}

import assert from 'node:assert/strict'
import {passedChecks,writeChecks} from './suite-report.mjs'

/** 只提取本轮通过的中文场景、三类受控诊断和核验时间。跳过警告、临时目录、原始堆栈和环境信息。 */
export function recordChecks(log){
  const {lines,names,passed,total}=passedChecks(log)
  // 不把未测能力混入通过说明，不接受跨范围样本标记或机器特定路径。
  const details=lines.filter(line=>/^ℹ (?:甲|14 份输入|未验证真实引擎)/.test(line)).map(line=>line.slice(2))
  assert.ok(details.some(line=>line.includes('占用为零'))&&details.some(line=>line.includes('跨项目标记命中 0')))
  writeChecks('p2-brief',{记录时间:new Date().toISOString(),范围:'本机新建隔离库或纯内存，虚构项目与模拟回执',
    总数:total,通过:passed,核验结果:details,场景:names})
}

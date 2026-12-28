import assert from 'node:assert/strict'
import {recordSuite} from './suite-report.mjs'

/** 仅完整的本机 FILE-01 专项可写档。hasGit 来自本次测试实际注入的工具，归档不接收其路径。 */
export function recordChecks(log,hasGit){
  assert.ok(hasGit,'未找到本机 Git，文件专项不生成联测记录')
  recordSuite(log,'p3-file')
}

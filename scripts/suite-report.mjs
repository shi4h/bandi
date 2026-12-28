import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'

/** 从本轮 spec 输出中提取通过场景和真实计数。原始行仅供对应专项筛选诊断，不直接写入证据。 */
export function passedChecks(log){
  const lines=log.split(/\r?\n/)
  const names=lines.filter(line=>line.startsWith('✔ ')).map(line=>line.slice(2).replace(/ \([\d.]+ms\)$/,''))
  const passed=Number(log.match(/^ℹ pass (\d+)\r?$/m)?.[1])
  const total=Number(log.match(/^ℹ tests (\d+)\r?$/m)?.[1])
  assert.ok(total>0&&passed===total&&names.length===total,'通过数、总数或场景清单不完整')
  return {lines,names,passed,total}
}

/** 仅按明确的专项名称归档本轮全部通过的结果。失败或跳过不能覆盖原记录，双引擎的本地检查不代替客户端实测。 */
export function recordSuite(log,folder){
  assert.ok(['p3-file','p3-auth','p3-review','p3-dual','p4-recovery'].includes(folder))
  const {lines,names,passed,total}=passedChecks(log)
  // 跳过和待办也可能以成功状态退出。每项统计都必须明确为零，不能凭退出码认定实际运行。
  for(const field of ['fail','cancelled','skipped','todo']){
    const values=lines.filter(line=>line.startsWith('ℹ '+field+' '))
    assert.ok(values.length===1&&values[0]==='ℹ '+field+' 0','专项存在未通过、未执行或缺失的统计，未写入档案')
  }
  // 场景只保留固定中文标题，排除路径、控制字符和原始对象摘要。子进程诊断、回显和堆栈均不入档。
  assert.ok(names.every(name=>/\p{Script=Han}/u.test(name)&&!/[\\/:@\x00-\x1f]|[0-9a-f]{24,}/i.test(name)),
    '专项场景含非标题信息，未写入档案')
  writeChecks(folder,{记录时间:new Date().toISOString(),总数:total,通过:passed,场景:names})
}

/** 仅由专项入口传入固定证据子目录和筛选后的字段。路径、样本标记或原始编号出现时在建目录之前拒绝。 */
export function writeChecks(folder,record){
  const json=JSON.stringify(record,null,2)
  assert.ok(!/样本标记-|[A-Za-z]:[\\/]|[0-9a-f]{8}-[0-9a-f]{4}-/i.test(json),'联测记录含未脱敏信息，未写入档案')
  const output=resolve('docs/evidence',folder)
  mkdirSync(output,{recursive:true})
  writeFileSync(join(output,'联测记录.json'),json+'\n')
}

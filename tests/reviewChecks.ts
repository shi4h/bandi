import assert from 'node:assert/strict'
import {test} from 'node:test'
import {exportExample,exportHeader,runExportChecks,runLoginChecks,type ReviewTest} from '../desktop/reviewChecks'

/** 检查每次执行的实际计时与独立尝试号。虚构的登录秒数不能拿来充当测试运行时长。 */
function measured(row:ReviewTest,start:number){
  assert.equal(row.source,'memory')
  assert.match(row.attemptId,/^[a-f0-9-]{36}$/)
  assert.ok(start<=Date.parse(row.startedAt)&&Date.parse(row.startedAt)<=Date.parse(row.finishedAt))
  assert.ok(Date.parse(row.finishedAt)<=Date.now())
}

test('REVIEW-01 列检查与新增空值用例分别运行，错位表头实际产生两项失败',()=>{
  const start=Date.now()
  const only=runExportChecks(exportHeader)
  const full=runExportChecks(exportHeader,exportExample)
  const wrong=runExportChecks('姓名,电话,房间',exportExample)
  // 空值用例须真的收到并运行，单凭先前表头正确不产生这项结果。
  assert.deepEqual(only.checks,[{name:'columns',passed:true,observed:'字段顺序正确'}])
  assert.deepEqual(full.checks,[...only.checks,{name:'empty',passed:true,observed:'房间列保留空值，电话仍在第三列'}])
  assert.deepEqual(wrong.checks,[{name:'columns',passed:false,observed:'字段顺序不符'},
    {name:'empty',passed:false,observed:'空房间号对应的电话列错位'}])
  for(const row of [only,full,wrong])measured(row,start)
  assert.equal(new Set([only.attemptId,full.attemptId,wrong.attemptId]).size,3)
})

test('REVIEW-01 纯内存测试拒绝任意输入行和未知有效期，不接受未明确的用例',()=>{
  // 与固定示例只有一个换行的差别也属于另一份输入。没有提供样本时走单独的表头分支。
  for(const text of ['',exportExample.trimEnd(),exportExample+'额外一行\n',exportExample.replace('小禾','另一名')])
    assert.throws(()=>runExportChecks(exportHeader,text),/INVALID_REQUEST/)
  assert.throws(()=>runExportChecks(exportExample),/INVALID_REQUEST/)
  for(const minutes of [0,6,60,Number.NaN])assert.throws(()=>runLoginChecks(minutes as 5),/INVALID_REQUEST/)
})

test('REVIEW-01 旧十分钟与本次五分钟均实际核对刚到期、前后各一秒、错误输入和重发',()=>{
  const start=Date.now()
  const old=runLoginChecks(10),current=runLoginChecks(5),again=runLoginChecks(10)
  for(const [result,seconds] of [[old,600],[current,300],[again,600]] as const){
    measured(result,start)
    assert.deepEqual(result.checks.map(row=>row.name),['login','wrong','before','expiry','after','resend'])
    // 分别对照通过和拒绝观察；仅看到“通过”布尔值不足以证明临界时刻的行为。
    assert.ok(result.checks.every(row=>row.passed))
    assert.deepEqual(result.checks.map(row=>row.observed),['第 0 秒可登录','错误输入被拒绝',
      '第 '+(seconds-1)+' 秒可登录','第 '+seconds+' 秒被拒绝','第 '+(seconds+1)+' 秒被拒绝','重发后旧码失效，新码可登录'])
  }
  // 任务专用要求不得回写项目默认规则，也不能复用以前的测试尝试。
  assert.deepEqual(old.checks,again.checks)
  assert.equal(new Set([old.attemptId,current.attemptId,again.attemptId]).size,3)
})

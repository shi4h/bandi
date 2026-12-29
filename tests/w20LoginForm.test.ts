import assert from 'node:assert/strict'
import {test} from 'node:test'
import {exportHeader,runLoginChecks,runLoginFormChecks} from '../desktop/reviewChecks'

const form={header:'姓名,房间,电话',minutes:5} as const
const times=['第 0 秒可登录','错误输入被拒绝','第 299 秒可登录','第 300 秒被拒绝','第 301 秒被拒绝','重发后旧码失效，新码可登录']

test('W20 从本版首行构造登录表单，三个字段及空值观察和六个时钟样本属于同一份内存回执',()=>{
  const start=Date.now(),result=runLoginFormChecks(form)
  assert.equal(result.source,'memory')
  assert.ok(start<=Date.parse(result.startedAt)&&Date.parse(result.startedAt)<=Date.parse(result.finishedAt))
  assert.ok(Date.parse(result.finishedAt)<=Date.now())
  // 不能仅凭总数或布尔标识判定核实。每个字段及允许或拒绝的边界均须有独立观察。
  assert.deepEqual(result.checks.map(c=>c.name),['columns','fields','blankName','blankPhone','empty',
    'login','wrong','before','expiry','after','resend'])
  assert.deepEqual(result.checks.map(c=>c.observed),['表单依次为姓名、房间、电话','三个字段有效，可模拟登录',
    '空姓名被拒绝','空电话被拒绝','房间留空可登录，电话仍在第三列',...times])
  assert.ok(result.checks.every(row=>row.passed))
  assert.doesNotMatch(JSON.stringify(result),/小禾|甲室|示例号码|用户备注/)
})

test('W20 旧列序、缺列、重复列、完整文件和非五分钟均不产生登录核验凭据',()=>{
  for(const header of ['姓名,电话,房间','姓名,房间','姓名,姓名,电话',' 姓名,房间,电话',exportHeader+',备注',
    exportHeader+'\n用户备注，保持原样','姓名，房间，电话','']) {
    assert.throws(()=>runLoginFormChecks({header,minutes:5}),/INVALID_REQUEST/)
  }
  // 类型检查外再覆盖反序列化得到的错时长和多余内容，拒绝按默认十分钟或传入的任意业务数据运行。
  for(const minutes of [10,0,300,'5',null,NaN])assert.throws(()=>runLoginFormChecks({header:exportHeader,minutes} as typeof form),/INVALID_REQUEST/)
  for(const value of [null,{},[form],{...form,note:'备注'},{...form,phone:'号码'}])
    assert.throws(()=>runLoginFormChecks(value as typeof form),/INVALID_REQUEST/)
})

test('W20 同版重测生成独立尝试，旧版十分钟规则及六项检查保持原义',()=>{
  const old=runLoginChecks(10),first=runLoginFormChecks(form)
  const repeat=runLoginFormChecks(form),back=runLoginChecks(10)
  assert.deepEqual(first.checks,repeat.checks)
  assert.equal(new Set([old,first,repeat,back].map(result=>result.attemptId)).size,4)
  // 表单版不能改写旧版投影或默认时长；两类检查的原六项都走受控时钟。
  assert.deepEqual(first.checks.slice(5),runLoginChecks(5).checks)
  assert.deepEqual(old.checks,back.checks)
  assert.equal(old.checks.length,6)
  assert.equal(back.checks[3].observed,'第 600 秒被拒绝')
})

import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {ProjectTracking} from '../desktop/providers/projectTracking'

/** 创建唯一合成提议，不启动应用。用独立计数区分按钮点击、本机领取、断管与真正的业务回执。 */
function opened() {
  const tracker=new ProjectTracking()
  const effects={starts:0,stops:0}
  tracker.connect(()=>effects.starts++,()=>effects.stops++)
  const row={case:'W17-1234567890123456',attemptId:randomUUID(),progress:{seq:1,bytes:19}}
  return {tracker,row,effects}
}

test('同窗状态查询和取消不启动，开始仅唤醒一次，预检中断不得再次领取',()=>{
  const {tracker,row,effects}=opened()
  assert.equal(tracker.handle('status').state,'idle')
  assert.throws(()=>tracker.reserve(row.attemptId,row.case))
  assert.equal(tracker.handle('stop').state,'idle')
  assert.equal(effects.starts,0)
  // 核对时的重复决定和重开后的再次点击都不能重复交给原生进程。
  tracker.handle('begin')
  tracker.handle('begin')
  tracker.close()
  assert.equal(tracker.handle('begin').state,'unavailable')
  assert.deepEqual(effects,{starts:1,stops:0})
})

test('非本题、错号、额外正文和不连续进度不能代替正式候选',()=>{
  const {tracker,row}=opened()
  tracker.handle('begin')
  tracker.reserve(row.attemptId,row.case)
  assert.throws(()=>tracker.candidate())
  // 进度只能顺序到达且含严格递增的实收字节。回显任意字段即拒绝，原窗口读不到该字段。
  for(const change of [{attemptId:randomUUID()},{case:'W17-abcdef0123456789'},{text:'虚构'},
    {progress:{seq:2,bytes:19}},{progress:{seq:1,bytes:true}},{progress:{seq:1,bytes:4194305}}])
    assert.throws(()=>tracker.observe({...row,...change}))
  assert.equal(tracker.handle('status').bytes,0)
  assert.deepEqual(tracker.observe(row),{seq:1,tracking:true})
  assert.throws(()=>tracker.observe(row))
  assert.throws(()=>tracker.observe({...row,progress:{seq:2,bytes:18}}))
  assert.equal(tracker.handle('status').state,'running')
})

test('停止与断管都保留同一尝试，迟到候选不能生成申请',()=>{
  for(const stop of [true,false]){
    const {tracker,row,effects}=opened()
    tracker.handle('begin')
    tracker.reserve(row.attemptId,row.case)
    tracker.observe(row)
    if(stop)tracker.handle('stop')
    // 原尝试一旦未知，重按和再次开始都不能重复断管或生成第二次传输。
    tracker.close()
    assert.deepEqual(tracker.handle('stop'),{state:'unknown',bytes:19})
    assert.throws(()=>tracker.offered())
    assert.throws(()=>tracker.reserve(randomUUID(),row.case))
    assert.equal(tracker.handle('begin').state,'unknown')
    assert.deepEqual(effects,{starts:1,stops:Number(stop)})
  }
})

test('转入逐次审批后旧停止操作失效，已结算的开发状态不能由断管或迟到回包改写',()=>{
  for(const result of ['done','stopped'] as const){
    const {tracker,row,effects}=opened()
    tracker.handle('begin')
    tracker.reserve(row.attemptId,row.case)
    tracker.observe(row)
    tracker.offered()
    // 提议阶段结束后只有原任务的审批结果才有效，独立复核没有使用这份开发授权的入口。
    assert.equal(tracker.handle('stop').state,'approval')
    tracker.settle(result)
    tracker.close()
    assert.equal(tracker.handle('status').state,result)
    assert.equal(effects.stops,0)
    assert.throws(()=>tracker.settle('done'))
  }
})

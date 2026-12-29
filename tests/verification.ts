import assert from 'node:assert/strict'
import {test} from 'node:test'
import {afterAssessment,begin,canDeliver,planNext,recordCheck,verificationState} from '../shared/verification'

const config={test:true,review:true}
const docs={...config,files:['README.md'],diff:'文档'}
test('OnCue V02 严格状态与完整低风险豁免',()=>{
  const state=afterAssessment(begin(1),docs)
  assert.ok(verificationState.safeParse(state).success)
  assert.equal(verificationState.safeParse({...state,skip:true}).success,false)
  assert.equal(canDeliver(state,config),true)
  assert.equal(canDeliver(state,{test:false,review:false}),false)
  assert.equal(canDeliver(afterAssessment(state,{...docs,incompleteDiff:true}),config),false)
})
test('OnCue V02 返修次数和风险跨恢复保留，重试清空结论和预算消耗',()=>{
  const state=afterAssessment(begin(1),{...docs,files:['auth.ts']})
  const failed=recordCheck(recordCheck(state,'test','fail'),'review','pass')
  const next=planNext(failed,false)
  assert.equal(next.action,'repair')
  const resumed=afterAssessment(begin(1,next.state),docs)
  assert.equal(resumed.risk,'high')
  assert.equal(resumed.attempt,1)
  assert.equal(canDeliver(resumed,config),false)
  assert.equal(planNext(recordCheck(resumed,'test','fail'),false).action,'attention')
  const retry=begin(1,next.state,true)
  assert.equal(retry.risk,'high')
  assert.equal(retry.attempt,0)
  assert.notEqual(retry.checks.review,'pass')
  assert.notEqual(retry.checks.test,'fail')
  assert.equal(canDeliver(retry,config),false)
})
test('OnCue V02 未知结论待核实，累计文件只保留十六个',()=>{
  const state=afterAssessment(begin(0),{...docs,files:Array.from({length:20},(_,i)=>i+'.md')})
  assert.equal(state.files.length,16)
  assert.equal(state.risk,'high')
  assert.equal(state.maxFixes,1)
  assert.equal(planNext(recordCheck(state,'review','unknown'),false).action,'attention')
})

for(const verdict of ['fail','unknown'] as const)test('OnCue W06 未完审核不能覆盖测试终止结论 · '+verdict,()=>{
  const state=afterAssessment(begin(1),{...docs,files:['app.ts']})
  const paused=recordCheck(state,'test',verdict)
  assert.equal(planNext(paused,true).action,'attention')
  assert.equal(canDeliver(paused,config),false)
  const next=planNext(paused,false)
  if(verdict==='unknown')return assert.equal(next.action,'attention')
  assert.equal(next.action,'repair')
  assert.equal(next.state.attempt,1)
  const again=planNext(verificationState.parse(next.state),false)
  assert.equal(again.action,'repair')
  assert.equal(again.state.attempt,1)
  const retest=afterAssessment(again.state,docs)
  assert.equal(retest.checks.test,'pending')
  assert.equal(canDeliver(retest,config),false)
  assert.equal(planNext(recordCheck(retest,'test','fail'),false).action,'attention')
})

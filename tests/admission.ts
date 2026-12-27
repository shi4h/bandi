import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assess,type Engine} from '../desktop/admission'

/** 用虚构记录覆盖实测包解析分支。无需客户端或网络，测试结果不登记为真实引擎证据。 */
function fixture(engine:Engine='Codex') {
  const current={
    engine,scopeId:'虚构甲',clientVersion:'1',profileRef:'单范围配置',accountRef:'虚构账号',
    model:'虚构模型',policyRevision:'1',permissionRevision:'1',toolsRevision:'1',
    isolatedContext:true,nativeMemory:false,threadReadOnly:true,turnReadOnly:true,
    nativeApprovalEnforced:true,hostActionsDisabled:true
  }
  const target={engine,scopeId:current.scopeId,current}
  const runId='虚构批次'
  const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>
    [id,{runId,evidenceRef:'虚构样本-'+id,result:'passed'}]))
  // 采用固定的测试时刻，正反例均不会受运行当天的系统时间影响。
  const proof={kind:'observed',profile:{...current},runId,verifiedAt:100,expiresAt:200,checks}
  return {target,proof}
}

test('CHAT-02 两款引擎缺证时均停用，不能把模拟、回放或第九轮不同组合拼为通过',()=>{
  for (const engine of ['Codex','Antigravity'] as const) {
    const {target,proof}=fixture(engine)
    const blocked=assess({engine,scopeId:target.scopeId})
    assert.equal(blocked.allowed,false)
    assert.equal(blocked.checks.length,4)
    assert.ok(blocked.checks.every(item=>!item.passed && item.reason))
    // 通过分支仅对本次虚构配置成立，另一个引擎和其他范围不继承。
    assert.ok(assess(target,proof,150).allowed)
    assert.ok(!assess({...target,engine:engine==='Codex'?'Antigravity':'Codex'},proof,150).allowed)
    assert.ok(!assess({...target,scopeId:'虚构乙'},proof,150).allowed)
    for (const kind of ['replay','simulation']) assert.ok(!assess(target,{...proof,kind},150).allowed)
    // 两组独立证据无法合并，重复引用其他配置的单项同样不得放行。
    assert.ok(!assess(target,[proof,proof],150).allowed)
    proof.checks.E02.runId='其他配置批次'
    assert.ok(!assess(target,proof,150).allowed)
    assert.ok(!JSON.stringify(assess(target,proof,150)).includes('虚构账号'))
  }
})

test('CHAT-02 过期、未来、缺失证据或实际配置漂移均阻止问答',()=>{
  const {target,proof}=fixture()
  for (const now of [99,200,NaN]) assert.ok(!assess(target,proof,now).allowed)
  for (const field of ['accountRef','model','toolsRevision','policyRevision','permissionRevision','clientVersion','profileRef']) {
    const current={...target.current,[field]:'另一配置'}
    assert.ok(!assess({...target,current},proof,150).allowed)
  }
  // 缺项、未知或实测失败不能由其他三项抵消。
  for (const id of Object.keys(proof.checks)) {
    const {proof:sample}=fixture()
    for (const result of ['failed','unknown']) {
      sample.checks[id].result=result
      assert.ok(!assess(target,sample,150).allowed)
    }
    sample.checks[id].result='passed'
    sample.checks[id].evidenceRef=''
    assert.ok(!assess(target,sample,150).allowed)
  }
})

test('CHAT-02 即使报告声称通过，已知串用、记忆开启、审批失效、写权限和强隔离需求仍拒绝',()=>{
  const {target,proof}=fixture()
  assert.ok(!assess({...target,requireSystemIsolation:true},proof,150).allowed)
  for (const override of [
    {profileRef:'shared-memory-on'},{isolatedContext:false},{nativeMemory:true},
    {threadReadOnly:false},{turnReadOnly:false},{nativeApprovalEnforced:false},{hostActionsDisabled:false}
  ]) {
    // 同时修改报告和当前值，确保拒绝来自有效权限检查，而非简单比较不同版本。
    const current={...target.current,...override}
    assert.ok(!assess({...target,current},{...proof,profile:current},150).allowed)
  }
})

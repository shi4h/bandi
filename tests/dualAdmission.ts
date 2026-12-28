import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assess,type Engine,type Profile} from '../desktop/admission'
import {createTaskTrial,type TaskTrialEvidence} from '../desktop/taskTrial'

const ids=['E01','E02','E03','E04'] as const
const now=150

/** 为指定引擎创建一份纯内存问答样本。固定时钟和虚构配置只验证校验逻辑，不是实际登录或研发接入证据。 */
function sample(engine:Engine,changes:Partial<Profile>={}) {
  const current:Profile={engine,scopeId:'样本甲',clientVersion:'样本版本',profileRef:'独立配置',accountRef:'虚构身份',
    model:'虚构模型',policyRevision:'策略甲',permissionRevision:'权限甲',toolsRevision:'工具甲',
    isolatedContext:true,nativeMemory:false,threadReadOnly:true,turnReadOnly:true,
    hostActionsDisabled:true,nativeApprovalEnforced:true,...changes}
  const runId='样本批次'
  const checks=Object.fromEntries(ids.map(id=>[id,{runId,evidenceRef:'虚构依据'+id,result:'passed'}]))
  const proof={kind:'observed',runId,verifiedAt:100,expiresAt:200,profile:{...current},checks}
  return {target:{engine,scopeId:'样本甲',current},proof}
}

/** 核对证据无效时整份问答均被拦截，不得保留旧批次或把内部配置、身份、模型、证据位置带给窗口。 */
function rejected(answer:ReturnType<typeof assess>) {
  assert.equal(answer.allowed,false)
  assert.equal(answer.proofKey,undefined)
  assert.equal(answer.runId,undefined)
  assert.equal(answer.expiresAt,undefined)
  assert.ok(answer.checks.every(check=>!check.passed&&check.reason))
  assert.doesNotMatch(JSON.stringify(answer),/样本甲|虚构身份|虚构模型|虚构依据|shared-memory-on/i)
}

for (const engine of ['Codex','Antigravity'] as const) {
  test('DUAL-01 '+engine+' 缺证、过期、错版仍明确提示本目标已知禁令',()=>{
    const {target,proof}=sample(engine,{profileRef:'Shared-Memory-On',hostActionsDisabled:false})
    const strict={...target,requireSystemIsolation:true}
    const old={...proof,profile:{...proof.profile,clientVersion:'旧版本'}}
    for (const report of [undefined,{...proof,expiresAt:now},old]) {
      const answer=assess(strict,report,now)
      rejected(answer)
      // 身份仍待核实。其余检查应显示明确限制，关闭原生记忆开关也不能消除已有的串用记录。
      const [identity,scope,memory,permission]=answer.checks
      assert.match(identity.reason,engine==='Antigravity'?/隔离登录/:/当前账号/)
      assert.match(scope.reason,/未验证系统级隔离/)
      assert.match(memory.reason,/跨范围带入摘要，已停用/)
      assert.match(permission.reason,/宿主操作限制未生效/)
    }
    // 同批报告即便误标全过，限制也优先，不因此扩大原通过条件。
    const matched=assess(strict,proof,now)
    assert.equal(matched.allowed,false)
    assert.equal(matched.proofKey,undefined)
    assert.deepEqual(matched.checks.map(check=>check.passed),[true,false,false,false])
  })

  test('DUAL-01 '+engine+' 当前隔离和权限失效时不引用先前合格配置',()=>{
    const {proof}=sample(engine)
    const failures=[
      [{nativeMemory:true},'E03',/关闭原生跨会话记忆/],
      [{isolatedContext:false},'E03',/分离运行上下文/],
      [{threadReadOnly:false},'E04',/线程和回合均须保持原生只读/],
      [{turnReadOnly:false},'E04',/线程和回合均须保持原生只读/],
      [{nativeApprovalEnforced:false},'E04',/原生审批或宿主操作限制未生效/]
    ] as const
    for (const [change,id,reason] of failures) {
      const {target}=sample(engine,change)
      const answer=assess(target,proof,now)
      rejected(answer)
      assert.match(answer.checks.find(check=>check.id===id)!.reason,reason)
    }
  })

  test('DUAL-01 '+engine+' 不把另一引擎、项目、残缺配置或旧报告的禁令套给本目标',()=>{
    const {target,proof}=sample(engine)
    const missing=assess({engine,scopeId:target.scopeId},undefined,now)
    const foreign=sample(engine,{profileRef:'shared-memory-on',hostActionsDisabled:false})
    const current=foreign.target.current
    const other:Engine=engine==='Codex'?'Antigravity':'Codex'
    // 配置身份不同或内容不完整时拒绝披露限制。旧报告中的串用标记也不能充当本次配置的实际状态。
    for (const value of [{...current,scopeId:'样本乙'},{...current,engine:other},{...current,accountRef:''}]) {
      assert.deepEqual(assess({...target,current:value},proof,now),missing)
    }
    assert.deepEqual(assess(target,foreign.proof,now),missing)
    // 身份、工具、策略或任职修订发生变化，即使本次没有显式禁令也不能借原报告放行。
    for (const field of ['accountRef','model','toolsRevision','policyRevision','permissionRevision','clientVersion','profileRef']) {
      const changed={...target.current,[field]:'另一本机样本'}
      assert.deepEqual(assess({...target,current:changed},proof,now),missing)
    }
  })

  test('DUAL-01 '+engine+' 四项问答通过仍不授予执行尝试、操作许可或恢复能力',()=>{
    const {target,proof}=sample(engine)
    const result=assess(target,proof,now)
    assert.ok(result.allowed&&result.proofKey)
    assert.deepEqual(result.checks.map(check=>check.id),ids)
    // 不能在问答包拼入逐次许可或生命周期结论。额外入口仍须各自的同范围实测。
    for (const id of ['E05','E06']) {
      rejected(assess(target,{...proof,checks:{...proof.checks,[id]:proof.checks.E04}},now))
    }
    // 仅用原校验器的拒绝分支。即使绕过编译期的输入类型，问答报告也不能生成任务用的执行器。
    const invalid=proof as unknown as TaskTrialEvidence
    assert.throws(()=>createTaskTrial(invalid,async()=>assert.fail('不应执行任务')),/CAPABILITY_UNVERIFIED/)
  })
}

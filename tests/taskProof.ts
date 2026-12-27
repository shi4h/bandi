import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {verifyTaskProof} from '../scripts/task-proof'

/** 独立复刻本轮 Python 成功报文与调度器固定选区。只用内存和虚构编号，不读取文件或启动客户端。 */
function fixture() {
  const owner={sessionId:randomUUID(),turnId:randomUUID(),attemptId:randomUUID()}
  const packet={...owner,goal:'整理上线计划',criteria:'保留日期出处',message:'【模拟】两份日期不一致，最终日期待确认。',
    excerpts:[{number:1,text:'计划 6 月 18 日上线，周三再核对准备情况。'},
      {number:2,text:'建议改到 6 月 20 日，等产品负责人确认。'},
      {number:3,text:'A6  上线准备清单已完成首轮核对，最终日期待确认。'}]}
  // 期望结果使用固定全文，不能通过同步修改输入和回执绕过核验。
  const result=['计划 6 月 18 日上线，周三再核对准备情况。 [1]','建议改到 6 月 20 日，等产品负责人确认。 [2]',
    'A6  上线准备清单已完成首轮核对，最终日期待确认。 [3]','待核实：最终日期尚未确定。'].join('\n')
  const row={localRequests:1,selected:3,toolsDropped:5,threadChecked:true,presetExcluded:true,nativeMemoryRows:[0,0,1]}
  const evidence={ok:true,externalRequests:0,cases:{chat:row,task:structuredClone(row)},agentId:'Codex',
    clientVersion:'0.180.0',binary:'1ced3037c27ab68bd7e53e7ef5801293fea743ec7474b6318d2788c8d0bbf9a2',
    profileRef:'CDX-task-loopback-01',policyRevision:'P1-CDX-TASK-LOCAL-01',nativeMemory:false,
    distinctRoots:true,distinctCacheKeys:true,distinctThreads:true,distinctTurns:true,originalQuestionExcluded:true}
  return {packet,raw:{evidence,receipt:{...owner,state:'submitted',result}}}
}

/** 固定失败码不得带出子进程报文、私密标记、文件路径或调度标识。 */
function denied(packet:Parameters<typeof verifyTaskProof>[0],raw:unknown) {
  assert.throws(()=>verifyTaskProof(packet,raw),{message:'OUTCOME_UNKNOWN'})
}

test('TASK-02 两组独立环回的完整证据与原领取匹配，仅返回可单独落盘的脱敏副本',()=>{
  const {packet,raw}=fixture()
  const checked=verifyTaskProof(packet,JSON.parse(JSON.stringify(raw)))
  assert.deepEqual(checked,raw)
  const saved=JSON.stringify(checked.evidence)
  for (const value of [packet.goal,packet.message,packet.sessionId,packet.turnId,packet.attemptId,raw.receipt.result])
    assert.ok(!saved.includes(value))
  // 调用者修改返回值不能污染原始证据、另一组或后续核验。
  checked.evidence.cases.chat.nativeMemoryRows[0]=7
  assert.equal(checked.evidence.cases.task.nativeMemoryRows[0],0)
  assert.deepEqual(verifyTaskProof(packet,raw),raw)
})

test('TASK-02 拒绝旧报告、问答与记忆配置、版本漂移、外部调用和隔离条件失效',()=>{
  const {packet,raw}=fixture()
  const {distinctThreads,distinctTurns,...historical}=raw.evidence
  denied(packet,{...raw,evidence:historical})
  denied(packet,historical)
  // 即使仅有一个声明不符，也不能靠其他字段都通过来补证。
  for (const patch of [{profileRef:'CDX-local-projection-http-01'},{profileRef:'CDX-memory-loopback-01'},
    {policyRevision:'P1-CDX-LOCAL-01'},{agentId:'Antigravity'},{clientVersion:'0.180.1'},{binary:'0'.repeat(64)},
    {ok:1},{ok:false},{externalRequests:1},{externalRequests:false},{nativeMemory:true},{distinctRoots:false},
    {distinctCacheKeys:false},{distinctThreads:false},{distinctTurns:false},{originalQuestionExcluded:false}])
    denied(packet,{...raw,evidence:{...raw.evidence,...patch}})
})

test('TASK-02 逐组检查收件次数、选区、工具与记忆库，拒绝任何层级的报告夹带',()=>{
  const {packet,raw}=fixture()
  const {evidence,receipt}=raw
  const extra={privateValue:'不得保留的私密值'}
  for (const bad of [null,[],{...raw,...extra},{evidence},{receipt},{...raw,receipt:{...receipt,...extra}},
    {...raw,evidence:{...evidence,...extra}},{...raw,evidence:{...evidence,cases:{...evidence.cases,...extra}}}])
    denied(packet,bad)
  // 不接受以两组统计之和替代各自的单次原生线程证据。
  for (const group of ['chat','task'] as const) {
    for (const patch of [extra,{threadChecked:false},{presetExcluded:false},{localRequests:2},{localRequests:true},
      {selected:2},{toolsDropped:3},{nativeMemoryRows:[0,1,0]},{nativeMemoryRows:[0,0,true]}]) {
      const cases={...evidence.cases,[group]:{...evidence.cases[group],...patch}}
      denied(packet,{...raw,evidence:{...evidence,cases}})
    }
  }
})

test('TASK-02 回执必须逐字匹配合成候选稿，原领取标识不可伪造、复用或从另一尝试借用',()=>{
  const {packet,raw}=fixture()
  const {receipt}=raw
  denied(packet,fixture().raw)
  for (const key of ['sessionId','turnId','attemptId']) {
    denied(packet,{...raw,receipt:{...receipt,[key]:randomUUID()}})
    // 两端同时用非 UUID 字符串也不能把额外信息藏在回执标识中。
    const invalid={[key]:'禁止带出'}
    denied({...packet,...invalid},{...raw,receipt:{...receipt,...invalid}})
  }
  const repeated={turnId:packet.sessionId}
  denied({...packet,...repeated},{...raw,receipt:{...receipt,...repeated}})
  for (const patch of [{state:'failed'},{state:'not_started'},{result:receipt.result+'\n'},
    {result:receipt.result.replace('[1]','[2]')},{result:receipt.result.replaceAll('\n','\r\n')}])
    denied(packet,{...raw,receipt:{...receipt,...patch}})
})

test('TASK-02 同步替换任务和结果仍拒绝，任务内容只接受固定的本轮三段虚构选区',()=>{
  const {packet,raw}=fixture()
  for (const patch of [{goal:'另一任务'},{criteria:'可省略出处'},{message:'另一原答复'},{question:'禁止夹入原题'},
    {excerpts:packet.excerpts.slice().reverse()},{excerpts:packet.excerpts.slice(1)}]) denied({...packet,...patch},raw)
  // 标号、空格与原件逐字一致，不能只验证结果与调用者提供的内容彼此相同。
  packet.excerpts[2].text=packet.excerpts[2].text.replace('A6  ','A6 ')
  raw.receipt.result=raw.receipt.result.replace('A6  ','A6 ')
  denied(packet,raw)
})

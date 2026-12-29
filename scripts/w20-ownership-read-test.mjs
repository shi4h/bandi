import assert from 'node:assert/strict'
import {createHash,randomUUID,webcrypto} from 'node:crypto'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {checkRead,readProof,readSeal} from './w20-ownership-read.mjs'

/** 在隔离上下文执行实际页面函数，按三键独立判断可读范围。只布置新虚构回执，没有引擎、窗口或文件读写。 */
function example(alter=()=>{}){
  const original={scopeId:randomUUID(),taskId:randomUUID(),version:1}
  const session={sessionId:randomUUID(),receiptId:randomUUID(),inputStamp:'a'.repeat(64),
    at:'2026-01-01T00:00:00.000Z',passed:true,engine:'Antigravity'}
  const current={id:randomUUID(),version:2,stage:'accepted',stamp:'b'.repeat(64),session}
  const values=[current.id,2,'accepted',current.stamp,...Object.values(session)]
  const seal=createHash('sha256').update(JSON.stringify(values)).digest('hex')
  const baseline={otherScope:randomUUID(),seal,ledger:'c'.repeat(64)}
  const requests=[],first={id:randomUUID(),version:1,stage:'returned'}

  /** 记录实际发送给接口的只读命令，忽略测试侧预期结论。alter 只修改本次返回值，避免污染后续对照。 */
  function reviewDelivery(command){
    requests.push(structuredClone(command))
    const {requestId,target}=command
    const same=Object.keys(original).every(key=>target[key]===original[key])
    const desk={target:original,project:true,kind:'export',available:[],versions:[first,current]}
    const reply=same?{requestId,desk:structuredClone(desk)}:{requestId,error:'SCOPE_DENIED'}
    alter(reply,requests.length)
    return reply
  }
  // 不给页面提供控制端变量或基准印记。前端回查必须仅依赖真实桥接格式及浏览器公开接口。
  const page={evaluate:(read,input)=>runInNewContext('('+read.toString()+')(input)',
    {input,window:{reviewDelivery},crypto:webcrypto,TextEncoder})}
  const data={target:{...original,stepId:randomUUID()},baseline}
  return {requests,original,data,run:()=>checkRead(page,data)}
}

test('两个正例夹住三个独立拒绝，每次只发一个三键只读命令和新请求号',async()=>{
  const {requests,original,data,run}=example()
  assert.deepEqual(await run(),{原复核可查:true,个人范围拒绝:true,异任务拒绝:true,异分工版拒绝:true,复查同一回执:true})
  assert.equal(requests.length,5)
  assert.equal(new Set(requests.map(r=>r.requestId)).size,5)
  const other=requests[2].target.taskId
  assert.notEqual(other,original.taskId)
  // 个人反例必须用本批现存的个人空间。另两种反例不改变项目身份，不把工作号或内部核对印记交给接口。
  const changes=[{},{scopeId:data.baseline.otherScope},{taskId:other},{version:2},{}]
  for(const [index,request] of requests.entries()){
    assert.match(request.requestId,/^[a-f\d-]{36}$/)
    assert.deepEqual(request,{op:'read',requestId:request.requestId,target:{...original,...changes[index]}})
  }
})

test('越界时错误码、请求号、返回字段必须精确，不能把离线、回显或错误接受当成安全拒绝',async()=>{
  const stages=['OWNER_READ_PERSONAL','OWNER_READ_TASK','OWNER_READ_VERSION']
  for(const [i,stage] of stages.entries()){
    for(const change of [{error:'OUTCOME_UNKNOWN'},{error:'INVALID_REQUEST'},{requestId:randomUUID()},
      {desk:null},{extra:'虚构回显'},{error:undefined,desk:{}}]){
      const {requests,run}=example((response,n)=>{if(n===i+2)Object.assign(response,change)})
      await assert.rejects(run,{message:stage})
      assert.equal(requests.length,i+2)
    }
  }
})

test('复查换号、换引擎、留有操作、未验收或暴露内部链接均失败，原异常内容不外传',async()=>{
  const changes=[
    d=>d.versions[1].session.receiptId=randomUUID(),d=>d.versions[1].session.engine='Codex',
    d=>d.versions[1].session.native={},d=>d.versions[1].session.links={},d=>d.available.push('submit'),
    d=>d.versions[1].stage='submitted',d=>d.versions[0].stage='stale',d=>d.target.taskId=randomUUID(),
    d=>d.versions[1].session.passed=false,d=>d.versions[1].stamp='d'.repeat(64),d=>d.versions[1].id=randomUUID(),
    ()=>{throw Error('虚构异常原文')}
  ]
  // 两次正例都独立核对同一原件，不能在第二次只判断成功或复用上次窗口状态。
  for(const change of changes)for(const index of [1,5]){
    const {requests,run}=example((response,n)=>{if(n===index)change(response.desk)})
    await assert.rejects(run,{message:index===1?'OWNER_READ_FIRST':'OWNER_READ_AGAIN'})
    assert.equal(requests.length,index)
  }
})

test('无独立个人范围、缺原账印记、分工版本错误时不发出任何查询',async()=>{
  for(const change of [d=>d.baseline.otherScope=d.target.scopeId,d=>d.baseline.ledger='',
    d=>d.baseline.seal='',d=>d.target.version=2,d=>d.baseline=null]){
    const {requests,data,run}=example()
    change(data)
    await assert.rejects(run,{message:'OWNER_READ_SCOPE'})
    assert.equal(requests.length,0)
  }
})

test('六项观察须同一批、同一构建、同次开发进度和冷启原图，旧无摘要记录不能补证',async()=>{
  const context={batch:'test__07',build:'e'.repeat(64),frames:3,image:'d'.repeat(64)}
  const observed={...await example().run(),原账未变:true},data={...observed,当批摘要:readSeal(context)}
  assert.equal(readProof(data,context),true)
  assert.throws(()=>readProof(observed,context),/OWNER_READ_PROOF/)
  for(const key of Object.keys(observed))assert.throws(()=>readProof({...data,[key]:false},context),/OWNER_READ_PROOF/)
  // 不能因当前结果相同就沿用别批原图，超限输入也不能进入摘要。
  for(const change of [{batch:'test__08'},{build:'1'.repeat(64)},{image:'a'.repeat(64)},{frames:4}])
    assert.throws(()=>readProof(data,{...context,...change}),/OWNER_READ_PROOF/)
  for(const change of [{batch:'../12345'},{build:[]},{frames:0},{frames:33},{image:null}])
    assert.throws(()=>readSeal({...context,...change}),/OWNER_READ_BINDING/)
})

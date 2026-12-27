import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {confirmTask,increaseAllowance,inspectTask,type Simulation} from '../desktop/dispatch'
import {beginHistory,finishHistory} from '../desktop/history'
import {simulateStep} from '../desktop/step'
import {Records} from '../desktop/records'
import {preview,resolveSelection} from '../desktop/sources'
import {cancelTask,prepareTask,taskStatus} from '../desktop/task'

/** 按用例独立建库，allowance 仅用于本地模拟任务。原问答使用虚构回执，原件只有首段获选。 */
function fixture(t:TestContext,allowance=1) {
  const root=fs.mkdtempSync(join(tmpdir(),'bandi-dispatch-'))
  const records=new Records(root)
  t.after(()=>{if (records.db.isOpen) records.db.close()})
  const {scopeId,chatId,chats,botId,permission,skill,skillRevision}=records.locate()
  const address={scopeId,chatId},other={scopeId,chatId:chats[1].chatId}
  // 真实解析本次新建的虚构原件，不把路径或未选段落写入历史。
  const paths=[join(root,'例会.md')]
  fs.writeFileSync(paths[0],'计划 6 月 18 日上线。\n\n未选段落',{flag:'wx'})
  const {id,version}=preview(paths[0])
  const source=resolveSelection({id,version,path:paths[0],location:'第 1 段'})
  const owner={...address,requestId:randomUUID(),attemptId:randomUUID()}
  // 登记来源问答只占用本次临时库，不使用任务的目标配置作为问答凭据。
  const {db}=records
  db.exec('BEGIN')
  db.prepare("INSERT INTO attempts VALUES(?,?,?,'running',0)").run(owner.attemptId,scopeId,chatId)
  beginHistory(db,owner,{...address,botId,permission,skill,skillRevision,engine:'Codex',revision:0,
    question:'何时上线？',sources:[source]},{profileRef:'模拟问答',clientVersion:'模拟',model:'模拟问答',policyRevision:'1'})
  db.exec('COMMIT')
  assert.ok(finishHistory(records,owner,1,{...owner,output:[
    {type:'message',state:'completed',text:'日期待确认',citations:[1]}]}))
  // 只核对单步草案，正式确认留给各用例触发。
  const draft=prepareTask(records,address,{attemptId:owner.attemptId,revision:0,owner:botId,engine:'Codex',
    goal:'整理上线计划',criteria:'保留日期出处',indices:[0]})
  const input={requestId:randomUUID(),attemptId:owner.attemptId,revision:draft.revision,allowance}
  const target:Simulation={purpose:'task-simulation',scopeId,engine:'Codex',profileRef:'模拟任务',model:'模拟模型',policyRevision:'1'}
  return {records,root,address,other,input,target,paths}
}

/** 回执允许多对一。逐表检查方案、队列与额度决定，不用任务总数代替是否启动过的证据。 */
function counts(records:Records,receipts:number,increases=0) {
  const tasks=receipts?1:0
  const expected={local_tasks:tasks,task_plans:tasks,task_steps:tasks,task_queue:tasks,
    task_receipts:receipts,task_increases:increases,task_runs:0}
  for (const [table,n] of Object.entries(expected))
    assert.equal(records.db.prepare('SELECT count(*) n FROM '+table).get()?.n,n,table)
  // 所有仅受理、仅查回执操作都不能把任务尝试登记到来源问答。
  assert.deepEqual({...records.db.prepare('SELECT count(*) n,sum(calls) calls FROM attempts').get()},{n:1,calls:0})
}

test('TASK-02 待办登记失败完整回滚，保留原草案与首次确认机会',t=>{
  const {records,address,input,target,paths}=fixture(t)
  const before=taskStatus(records,address,input.attemptId)
  records.db.exec(`CREATE TEMP TRIGGER block_queue BEFORE INSERT ON task_queue
    BEGIN SELECT RAISE(ABORT,'模拟待办失败'); END`)
  assert.throws(()=>confirmTask(records,address,input,target,paths),/模拟待办失败/)
  // 任务、回执、方案、步骤均已走过写入分支，最后一处异常也不能留下半份任务。
  assert.ok(!records.db.isTransaction)
  counts(records,0)
  assert.deepEqual(taskStatus(records,address,input.attemptId),before)
  assert.throws(()=>inspectTask(records,address,input.requestId),/SCOPE_DENIED/)
  records.db.exec('DROP TRIGGER block_queue')
  const accepted=confirmTask(records,address,input,target,paths)
  assert.equal(accepted.state,'ready')
  assert.deepEqual(taskStatus(records,address,input.attemptId),{revision:2})
  counts(records,1)
})

test('TASK-02 重开查回执不重读原件，同版双确认只产生一个任务且异内容冲突',t=>{
  const {root,records,address,other,input,target,paths}=fixture(t)
  const {sources,skillRevision}=taskStatus(records,address,input.attemptId).draft!
  const first=confirmTask(records,address,input,target,paths)
  const {taskId,planId,stepId,queueId}=first
  assert.equal(new Set([taskId,planId,stepId,queueId,input.requestId,input.attemptId]).size,6)
  // 方案保留位置、版本和能力，不复制提问、回答、原件路径或完整正文。
  assert.deepEqual(first,{requestId:input.requestId,taskId,planId,stepId,queueId,state:'ready',taskState:'in_progress',reason:undefined,target,allowance:1,budgetRevision:1,
    started:0,pending:0,attempts:[],candidate:null,plan:{attemptId:input.attemptId,revision:1,sources,skillRevision,
      owner:'research',engine:'Codex',goal:'整理上线计划',criteria:'保留日期出处',indices:[0]}})
  // 删除本例原件，重开只查历史受理事实，不借原回执重新授权任何文件。
  records.db.close()
  fs.unlinkSync(paths[0])
  const back=new Records(root)
  t.after(()=>back.db.close())
  assert.deepEqual(inspectTask(back,address,input.requestId),first)
  assert.deepEqual(confirmTask(back,address,input,target,[]),first)
  const second={...input,requestId:randomUUID()}
  assert.deepEqual(confirmTask(back,address,second,target,[]),{...first,requestId:second.requestId})
  assert.deepEqual(inspectTask(back,address,second.requestId),{...first,requestId:second.requestId})
  // 相同编号及不同编号都不能把新目标或额度套到同一份确认上。
  for (const requestId of [input.requestId,randomUUID()]) {
    const request={...input,requestId}
    assert.throws(()=>confirmTask(back,address,{...request,allowance:9},target,[]),/REQUEST_CONFLICT/)
    assert.throws(()=>confirmTask(back,address,request,{...target,model:'另一目标'},[]),/REQUEST_CONFLICT/)
  }
  assert.throws(()=>confirmTask(back,address,{...input,attemptId:randomUUID()},target,[]),/REQUEST_CONFLICT/)
  assert.throws(()=>inspectTask(back,other,input.requestId),/SCOPE_DENIED/)
  back.db.exec('UPDATE posts SET permission=permission+1')
  assert.throws(()=>inspectTask(back,address,input.requestId),/SCOPE_DENIED/)
  assert.throws(()=>confirmTask(back,address,input,target,[]),/SCOPE_DENIED/)
  counts(back,2)
})

test('TASK-02 未知目标、问答配置、越权与原件变化在确认前拒绝，不消费草案',t=>{
  const {records,address,other,input,target,paths}=fixture(t)
  const before=taskStatus(records,address,input.attemptId)
  for (const invalid of [{purpose:'question'},{scopeId:randomUUID()},{engine:'Antigravity'},
    {profileRef:'shared-memory-on'},{model:''},{allowWrite:true}]) {
    const bad={...target,...invalid} as Simulation
    assert.throws(()=>confirmTask(records,address,input,bad,paths),/CAPABILITY_UNVERIFIED/)
  }
  // 失去原任职及同一范围下切到另一聊天时，不能按回答编号调出原方案。
  assert.throws(()=>confirmTask(records,other,input,target,paths),/SCOPE_DENIED/)
  records.db.exec('UPDATE posts SET active=0')
  assert.throws(()=>confirmTask(records,address,input,target,paths),/SCOPE_DENIED/)
  records.db.exec('UPDATE posts SET active=1')
  assert.throws(()=>confirmTask(records,address,input,target,[]),/SOURCE_CHANGED/)
  fs.writeFileSync(paths[0],'同名替换，不属于原版本')
  assert.throws(()=>confirmTask(records,address,input,target,paths),/SOURCE_CHANGED/)
  assert.deepEqual(taskStatus(records,address,input.attemptId),before)
  counts(records,0)
})

test('TASK-02 额度追加受版本和请求号约束，回执重送不扣次数、不重复追加或回退',t=>{
  const {records,address,other,input,target,paths}=fixture(t,0)
  const first=confirmTask(records,address,input,target,paths)
  const add={requestId:randomUUID(),revision:1,extra:2}
  const increase=(request:typeof add)=>increaseAllowance(records,address,input.requestId,request)
  assert.equal(first.allowance,0)
  // 故意阻断额度更新，确认同一事务内登记的追加回执也被撤销。
  records.db.exec(`CREATE TEMP TRIGGER block_budget BEFORE UPDATE OF allowance ON local_tasks
    BEGIN SELECT RAISE(ABORT,'模拟额度失败'); END`)
  assert.throws(()=>increase(add),/模拟额度失败/)
  counts(records,1)
  records.db.exec('DROP TRIGGER block_budget')
  const raised=increase(add)
  assert.deepEqual(raised,{...first,allowance:2,budgetRevision:2})
  assert.deepEqual(increase(add),raised)
  assert.throws(()=>increase({...add,extra:3}),/REQUEST_CONFLICT/)
  assert.throws(()=>increase({...add,requestId:randomUUID()}),/REVISION_CONFLICT/)
  // 其他会话不能追加，限额溢出不登记回执。后续合法决定不能被最初确认回滚。
  const next={requestId:randomUUID(),revision:2,extra:1}
  assert.throws(()=>increaseAllowance(records,other,input.requestId,next),/SCOPE_DENIED/)
  assert.throws(()=>increase({...next,extra:Number.MAX_SAFE_INTEGER}),/INVALID_REQUEST/)
  const latest=increase(next)
  assert.deepEqual(latest,{...first,allowance:3,budgetRevision:3})
  assert.deepEqual(increase(add),latest)
  assert.deepEqual(confirmTask(records,address,input,target,[]),latest)
  counts(records,1,2)
})

test('TASK-02 两个连接在核实原件期间交错确认，不同回执只关联到先受理的一份方案',t=>{
  const {root,records,address,input,target,paths}=fixture(t)
  const second=new Records(root)
  t.after(()=>second.db.close())
  const rival={...input,requestId:randomUUID()}
  let entered=false,winner:ReturnType<typeof confirmTask>|undefined
  const open=fs.openSync
  // 第一个连接已查过旧草案，读取原件时让第二连接先完成确认，确定性覆盖第二次事务复验。
  t.mock.method(fs,'openSync',(...args:Parameters<typeof open>)=>{
    if (!entered && args[0]===paths[0]) {
      entered=true
      assert.ok(!records.db.isTransaction)
      winner=confirmTask(second,address,rival,target,paths)
    }
    return open(...args)
  })
  const result=confirmTask(records,address,input,target,paths)
  assert.ok(entered && winner)
  assert.deepEqual(result,{...winner,requestId:input.requestId})
  assert.deepEqual(inspectTask(second,address,input.requestId),{...inspectTask(records,address,rival.requestId),requestId:input.requestId})
  counts(records,2)
})

test('TASK-02 取消与确认按先后顺序生效，迟到取消不得影响已确认方案和重建的草案',t=>{
  const {records,address,input,target,paths}=fixture(t)
  const {attemptId,revision}=input
  const draft=taskStatus(records,address,attemptId).draft!
  const {goal,owner,criteria,indices,engine}=draft
  const fields={goal,owner,criteria,indices,engine,attemptId}
  // 取消先完成，过期的确认不允许恢复旧草案。
  const canceled=cancelTask(records,address,{attemptId,revision})
  assert.throws(()=>confirmTask(records,address,input,target,paths),/REVISION_CONFLICT/)
  counts(records,0)
  const rebuilt=prepareTask(records,address,{...fields,revision:canceled.revision})
  const second={...input,requestId:randomUUID(),revision:rebuilt.revision}
  const accepted=confirmTask(records,address,second,target,paths)
  // 确认也会清空草稿。此时拒绝迟到的取消，不能将空白状态误报为取消成功。
  assert.throws(()=>cancelTask(records,address,{attemptId,revision:rebuilt.revision}),/REVISION_CONFLICT/)
  assert.deepEqual(inspectTask(records,address,second.requestId),accepted)
  // 同一回答另拟一份草案后，前一版的取消再到达不能误清新草稿或撤销正式受理。
  const fresh=prepareTask(records,address,{...fields,goal:'另一项计划',revision:rebuilt.revision+1})
  assert.throws(()=>cancelTask(records,address,{attemptId,revision:rebuilt.revision}),/REVISION_CONFLICT/)
  assert.deepEqual(taskStatus(records,address,attemptId).draft,fresh)
  assert.deepEqual(inspectTask(records,address,second.requestId),accepted)
  counts(records,1)
})

type Packet=Parameters<Parameters<typeof simulateStep>[3]>[0]

/** 只回传本次尝试的三个标识，不复制原消息或资料正文，避免测试模拟器扩大回执范围。 */
function binding({sessionId,turnId,attemptId}:Packet) {
  return {sessionId,turnId,attemptId}
}

/** 只在新库确认模拟任务。每次领取有单独编号，确认回执和领取请求重送可分别验证。 */
function accepted(t:TestContext,allowance=1) {
  const sample=fixture(t,allowance)
  const {records,address,input,target,paths}=sample
  const first=confirmTask(records,address,input,target,paths)
  const claim={confirmationId:input.requestId,claimId:randomUUID(),paths,target}
  return {...sample,claim,first}
}

test('TASK-02 领取 · 双连接争最后一次只启动一次，等待中原聊天可写，候选不自动验收',async t=>{
  const {records,root,address,input,claim,first}=accepted(t)
  const second=new Records(root)
  t.after(()=>second.db.close())
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  const packets:Packet[]=[]
  // 只阻塞模拟执行，期间另一个连接可立即查询、写聊天及竞争同一项工作。
  const started=simulateStep(records,address,claim,async packet=>{
    packets.push(packet)
    await gate
    return {...binding(packet),state:'submitted',result:'虚构候选稿'}
  })
  assert.equal(records.db.isTransaction,false)
  const competing=await simulateStep(second,address,{...claim,claimId:randomUUID()},async packet=>{
    packets.push(packet)
    return {...binding(packet),state:'failed'}
  })
  assert.deepEqual([competing.pending,competing.started,competing.state],[1,0,'unknown'])
  second.db.prepare("UPDATE chats SET body='后续问题' WHERE id=?").run(address.chatId)
  release()
  const final=await started
  // 原问答的会话、回合、问题和未选片段均不能进入任务执行。
  assert.equal(packets.length,1)
  const [{sessionId,turnId,...content}]=packets
  const chat=records.db.prepare('SELECT sessionId,turnId FROM chat_history WHERE attemptId=?').get(input.attemptId)!
  assert.notEqual(sessionId,chat.sessionId)
  assert.notEqual(turnId,chat.turnId)
  assert.notEqual(content.attemptId,input.attemptId)
  assert.deepEqual(content,{attemptId:final.attempts[0].id,goal:'整理上线计划',criteria:'保留日期出处',
    message:'日期待确认',excerpts:[{number:1,text:'计划 6 月 18 日上线。'}]})
  // 原回执重查只取当前候选，既不重新执行也不产生正式文档。
  assert.deepEqual([final.started,final.pending,final.state,final.candidate],[1,0,'submitted','虚构候选稿'])
  assert.equal(final.taskId,first.taskId)
  assert.equal(final.attempts.length,1)
  assert.deepEqual(inspectTask(second,address,input.requestId),final)
  assert.equal(records.locate(address).draft.body,'后续问题')
  assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,1)
})

test('TASK-02 额度 · 零额度不启动，明确未启动才释放，重送旧领取只查结果，失败保留消耗',async t=>{
  const {records,address,claim,first,root}=accepted(t,0)
  let calls=0
  const failed=async(packet:Packet)=>{calls++;return {...binding(packet),state:'failed' as const}}
  await assert.rejects(simulateStep(records,address,claim,failed),/BUDGET_EXHAUSTED/)
  const raised=increaseAllowance(records,address,claim.confirmationId,{requestId:randomUUID(),revision:1,extra:1})
  assert.deepEqual([raised.attempts.length,calls],[0,0])
  // 模拟器明确拒绝且确定没有启动。只有显式换一个新领取编号才能继续。
  const rejected=await simulateStep(records,address,claim,async packet=>({...binding(packet),state:'not_started'}))
  assert.deepEqual([rejected.started,rejected.pending,rejected.state],[0,0,'ready'])
  assert.deepEqual(await simulateStep(records,address,claim,failed),rejected)
  const lost=await simulateStep(records,address,{...claim,claimId:randomUUID()},failed)
  assert.deepEqual([lost.taskId,lost.started,lost.state,calls],[first.taskId,1,'failed',1])
  assert.deepEqual(lost.attempts.map(row=>row.state),['not_started','failed'])
  // 关闭最后一个连接后再开库。追加不能把失败当作未派发，或触发原尝试重放。
  records.db.close()
  const next=new Records(root)
  t.after(()=>next.db.close())
  const more=increaseAllowance(next,address,claim.confirmationId,{requestId:randomUUID(),revision:2,extra:1})
  assert.equal(more.allowance,2)
  assert.deepEqual(await simulateStep(next,address,{...claim,claimId:randomUUID()},failed),more)
  assert.equal(calls,1)
})

test('TASK-02 失联 · 断线或非协议回执保留占用，重开后追加额度不能重放',async t=>{
  for (const disconnect of [true,false]) {
    const {records,address,root,claim}=accepted(t)
    let calls=0
    const result=await simulateStep(records,address,claim,async packet=>{
      calls++
      if (disconnect) throw Error('虚构异常正文')
      return {...binding(packet),turnId:randomUUID(),state:'not_started'}
    })
    assert.deepEqual([result.started,result.pending,result.state],[0,1,'unknown'])
    assert.doesNotMatch(JSON.stringify(result),/虚构异常正文|回执冲突/)
    records.db.close()
    const next=new Records(root)
    t.after(()=>next.db.close())
    // 原聊天的待核实数始终独立，任务只能查询未知状态。
    assert.equal(next.locate(address).pending,0)
    const more=increaseAllowance(next,address,claim.confirmationId,{requestId:randomUUID(),revision:1,extra:1})
    const again=await simulateStep(next,address,{...claim,claimId:randomUUID()},async packet=>{
      calls++
      return {...binding(packet),state:'failed'}
    })
    assert.deepEqual(again,more)
    assert.equal(again.pending,1)
    assert.equal(calls,1)
  }
})

test('TASK-02 领取 · 配置、能力、原件和定稿变化均不得预留，不能越权领取或回查',async t=>{
  const {records,address,other,claim,paths}=accepted(t)
  let starts=0
  const run=async(packet:Packet)=>{starts++;return {...binding(packet),state:'failed' as const}}
  for (const field of [{model:'其他'},{profileRef:'其他'},{policyRevision:'2'}]) {
    await assert.rejects(simulateStep(records,address,{...claim,target:{...claim.target,...field}},run),/CAPABILITY_UNVERIFIED/)
  }
  await assert.rejects(simulateStep(records,other,claim,run),/SCOPE_DENIED/)
  // 替换和还原都仅操作当前用例的临时文件，保留引用位置也必须复核版本。
  const original=fs.readFileSync(paths[0])
  fs.writeFileSync(paths[0],'替换后的虚构日期')
  await assert.rejects(simulateStep(records,address,claim,run),/SOURCE_CHANGED/)
  fs.writeFileSync(paths[0],original)
  records.db.exec('UPDATE skills SET revision=2')
  await assert.rejects(simulateStep(records,address,claim,run),/REVISION_CONFLICT/)
  // 重新开放原能力也不能绕过定稿摘要或再次使用已失效的权限。
  records.db.exec("UPDATE skills SET revision=1;UPDATE chat_history SET text='另一条正文'")
  await assert.rejects(simulateStep(records,address,claim,run),/SOURCE_CHANGED/)
  records.db.exec('UPDATE posts SET permission=2')
  await assert.rejects(simulateStep(records,address,claim,run),/SCOPE_DENIED/)
  assert.throws(()=>inspectTask(records,address,claim.confirmationId),/SCOPE_DENIED/)
  assert.equal(records.db.prepare('SELECT count(*) n FROM task_runs').get()?.n,0)
  assert.equal(starts,0)
})

test('TASK-02 编号边界 · 确认与追加不得复用问答或彼此的回执，领取编号不作为尝试编号',async t=>{
  const {records,address,claim,input,target,paths}=accepted(t)
  const {db}=records
  const add={requestId:randomUUID(),revision:1,extra:1}
  // 已确认不能再次转成额度许可。相反方向也不能把已追加记录当作确认回执。
  assert.throws(()=>increaseAllowance(records,address,input.requestId,{...add,requestId:input.requestId}),/REQUEST_CONFLICT/)
  increaseAllowance(records,address,input.requestId,add)
  assert.throws(()=>confirmTask(records,address,{...input,requestId:add.requestId},target,paths),/REQUEST_CONFLICT/)
  const save=db.prepare("INSERT INTO receipts VALUES(?,'模拟摘要',1,?,?)")
  assert.throws(()=>save.run(input.requestId,address.scopeId,address.chatId),/REQUEST_CONFLICT/)
  // 模拟普通聊天持有的回执，并检查强行传入来源尝试编号仍生成独立任务尝试。
  const savedId=randomUUID()
  save.run(savedId,address.scopeId,address.chatId)
  assert.throws(()=>confirmTask(records,address,{...input,requestId:savedId},target,paths),/REQUEST_CONFLICT/)
  const view=await simulateStep(records,address,{...claim,claimId:input.attemptId},async packet=>({
    ...binding(packet),state:'failed'
  }))
  assert.equal(view.attempts.length,1)
  assert.notEqual(view.attempts[0].id,input.attemptId)
  assert.equal(view.taskState,'waiting')
})

test('TASK-02 故障 · 预留写入失败不启动，已启动后回执写入失败保持未知，均无半份结果',async t=>{
  const {records,address,claim}=accepted(t)
  const {db}=records
  let starts=0
  const simulate=async(packet:Packet)=>{
    starts++
    return {...binding(packet),state:'submitted' as const,result:'虚构候选'}
  }
  // 领取待办后，尝试插入失败必须一并回滚，允许调用方用原领取编号重查再申请。
  db.exec(`CREATE TEMP TRIGGER block_run BEFORE INSERT ON task_runs
    BEGIN SELECT RAISE(ABORT,'预留失败'); END`)
  await assert.rejects(simulateStep(records,address,claim,simulate),/预留失败/)
  const ready=inspectTask(records,address,claim.confirmationId)
  assert.deepEqual([ready.state,ready.attempts.length,starts],['ready',0,0])
  // 回执落库前断开时不能假设未启动，也不能交付写入了一半的候选。
  db.exec(`DROP TRIGGER block_run; CREATE TEMP TRIGGER block_result BEFORE UPDATE ON task_queue
    WHEN NEW.state='submitted' BEGIN SELECT RAISE(ABORT,'回填失败'); END`)
  await assert.rejects(simulateStep(records,address,claim,simulate),/回填失败/)
  const unknown=await simulateStep(records,address,claim,simulate)
  assert.deepEqual([unknown.state,unknown.pending,unknown.candidate,unknown.attempts[0].state,starts],
    ['unknown',1,null,'unknown',1])
})

test('TASK-02 并发撤权 · 原领取回执必须入账，旧任职不能读到结果',async t=>{
  const {records,address,claim,root}=accepted(t)
  const second=new Records(root)
  t.after(()=>second.db.close())
  // 模拟回执到达前另一连接撤权，原步骤的已启动记录必须仍可核算。
  const finish=simulateStep(records,address,claim,async packet=>{
    second.db.exec('UPDATE posts SET active=0')
    return {...binding(packet),state:'failed'}
  })
  await assert.rejects(finish,/SCOPE_DENIED/)
  assert.throws(()=>inspectTask(second,address,claim.confirmationId),/SCOPE_DENIED/)
  const evidence=records.db.prepare('SELECT state,count(*) n FROM task_runs GROUP BY state').all()
  assert.deepEqual(evidence.map(row=>[row.state,row.n]),[['failed',1]])
})

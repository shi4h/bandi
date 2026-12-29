import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {directory} from '../desktop/projectIndex'
import {enableQueueReading} from '../desktop/queueReading'
import {recoverQueue} from '../desktop/queueSchedule'
import {isolateProject} from '../desktop/queueState'
import {Records} from '../desktop/records'
import {initializeReview} from '../desktop/reviewRecords'
import {textInput} from '../desktop/readonly'
import {queueCommand,type QueueCommand,type QueueRow,type ReadingCommand} from '../shared/queue'
import {plans,windowFor} from './authFixture'
import {memoryPipe} from './w20ContextQuestion'

/** 仅经本人建项目、草案、核对、确认产生步骤，不伪造队列事实。题目与目标不同，便于发现错传字段。 */
function plan(send:ReturnType<typeof windowFor>,label:string) {
  const {id,revision}=send({op:'open'}).view!.scope
  const view=send({op:'project',scopeId:id,revision,name:'虚构活动'+label,botName:'组员'+label,
    engine:'Codex',skills:['项目跟进'],selection:[]}).view!
  const scopeId=view.scope.id
  const {submit,edit}=plans(send,scopeId)
  const model=submit({kind:'new',scopeId,entry:'project',body:'核对测试目标'+label}).model!
  // 只将这一个字段作为可外发的虚构问题。目标、验收和组织名称全部留在本地。
  const question='仅回复虚构编号 '+label
  model.form.acceptance='本地检查回复，不外发'
  model.form.steps[0].input=question
  const reviewed=edit(model,{kind:'review',form:model.form}).model!
  const {taskId}=edit(reviewed,{kind:'confirm',reviewId:reviewed.reviewId!})
  assert.ok(taskId)
  return {scopeId,taskId,question}
}

/** 每个临时库只注入内存管道，允许在出站前、计量后和同库重开处检查决定是否被错误重用。 */
function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-qread-'))
  const identity=directory(root).identity
  const pipes:ReturnType<typeof memoryPipe>[]=[]
  const open=()=>new Records(root,{delivery:true,initialize:initializeReview}).db
  let db=open(),send=windowFor(db)
  let missing=false
  /** 失去任一同批证明时，整个已选实例不具备投递资格，测试不能复用之前成功的证明。 */
  const connect=()=>{
    const host=memoryPipe()
    if (missing) host.binding.checks.E03=false
    pipes.push(host)
    return host.pipe
  }
  const notify=()=>{}
  isolateProject(db,'delivery')
  let port=enableQueueReading({db,created:true,notify,connect})
  t.after(()=>{
    port.close()
    db.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===identity)
    rmSync(root,{recursive:true})
  })
  const a=plan(send,'甲'),b=plan(send,'乙')
  const queue=(command:QueueCommand)=>send({op:'queue',command}).queue!
  const view=()=>queue({kind:'list'}).view
  const row=(index:number)=>view().groups[index].rows[0]
  const read=({itemId,token}:QueueRow,decision:ReadingCommand['decision']={action:'status'})=>
    queue({kind:'reading',itemId,token,decision}).reading!
  /** 重开原库只恢复队列未知状态和可读答复，验证凭据绝不能随之复原。 */
  function reopen() {
    port.close()
    db.close()
    db=open()
    isolateProject(db,'delivery')
    recoverQueue(db)
    port=enableQueueReading({db,created:false,notify,connect})
    send=windowFor(db)
  }
  // 先证明没有名额时不能验证；新任务各追加一次，不能同时挪用另一项目的额度。
  assert.equal(read(row(0)).state,'blocked')
  queue({kind:'capacity',capacity:1,expected:0})
  for (const {taskId} of [a,b]) queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  /** 明确两次原文相同才返回核验号。此时仅限四个验证授权，不能有第五个出站动作。 */
  async function verify(index:number) {
    const entry=row(index)
    const preview=read(entry)
    assert.ok(preview.state==='idle')
    const decision={action:'verify',intent:preview.intent,fiction:true} as const
    assert.equal(read(entry,decision).state,'checking')
    const host=pipes.at(-1)!
    await setImmediate()
    const ready=read(entry)
    assert.ok(ready.state==='ready')
    assert.equal(ready.question,preview.question)
    assert.equal(host.commands.length,5)
    const deliver=()=>read(entry,{action:'send',textOnly:true,ticket:ready.ticket})
    return {host,ready,entry,decision,deliver}
  }
  /** 独立答复的守卫可暂挂在计量前，以便同时检查两个原生首次出站各自归属。 */
  function answer(host:ReturnType<typeof memoryPipe>,text:string) {
    const meter={op:'meter',status:200,elapsedMs:1,requestBytes:20,responseBytes:40,tokens:3}
    const end={op:'answer',answer:{text,citations:[]}}
    host.frames.push(host.guard(),{op:'delta',text:text.slice(0,1)},meter,end)
  }
  /** 通过任职设置撤销原技能与引擎，不直接改库，覆盖原核对之后权限修订改变的真实处理。 */
  function revoke() {
    const {scope,posts}=send({op:'visit',targetId:a.scopeId}).view!
    send({op:'configure',scopeId:scope.id,revision:scope.revision,postId:posts[0].id,
      engine:'Antigravity',skills:['需求分析'],resources:[]})
  }
  return {a,b,read,reopen,queue,view,row,verify,pipes,answer,revoke,
    missing:()=>{missing=true},detach:()=>port.detach()}
}

test('两路原步骤各验四题，第一项占满后第二项只有提高名额才可发送，答复经原任务重开',async t=>{
  const h=fixture(t)
  const first=await h.verify(0),second=await h.verify(1)
  assert.equal(first.ready.question,h.a.question)
  assert.equal(second.ready.question,h.b.question)
  assert.equal(h.read(first.entry,{action:'send',ticket:second.ready.ticket,textOnly:true}).state,'blocked')
  for (const [index,call] of [first,second].entries()) {
    const text=index?'乙答复':'甲答复'
    h.answer(call.host,text)
    assert.equal(call.deliver().state,'busy')
    assert.equal(h.view().occupied,index+1)
    assert.deepEqual(call.host.commands[5],{op:'ask',packet:textInput({question:call.ready.question,sources:[]})})
    // 一名额时第二路不能领取，增加名额只是本地决定，未经独立确认不得开工。
    if (!index) {
      assert.equal(h.row(1).status,'等待名额')
      h.queue({kind:'capacity',capacity:2,expected:1})
      assert.equal(h.view().occupied,1)
    }
  }
  await setImmediate()
  assert.equal(h.view().occupied,0)
  assert.ok(h.view().groups.every(g=>g.budget.used===1&&g.budget.held===0))
  assert.ok(!JSON.stringify(h.view()).includes('甲答复'))
  assert.equal(h.pipes.length,2)
  h.reopen()
  assert.deepEqual(h.read(h.row(0)),{state:'done',question:h.a.question,text:'甲答复'})
  assert.deepEqual(h.read(h.row(1)),{state:'done',question:h.b.question,text:'乙答复'})
  assert.equal(first.deliver().state,'blocked')
  assert.ok(h.pipes.every(p=>p.commands.length===7&&p.state.closed))
})

test('拒绝本人虚构确认缺失、错号、重复核验、改配置和重开前取得的核验号',async t=>{
  const h=fixture(t)
  const {entry,ready,decision}=await h.verify(0)
  const target={kind:'reading',itemId:entry.itemId,token:entry.token}
  assert.equal(queueCommand.safeParse({...target,decision:{...decision,fiction:false}}).success,false)
  assert.equal(queueCommand.safeParse({...target,decision:{...decision,question:'越权'}}).success,false)
  assert.equal(h.read(entry,{action:'cancel',intent:ready.intent}).state,'blocked')
  assert.equal(h.read(entry,decision).state,'blocked')
  const next=await h.verify(0)
  next.host.state.changed=true
  assert.equal(next.deliver().state,'blocked')
  const last=await h.verify(1)
  h.reopen()
  assert.equal(last.deliver().state,'blocked')
  assert.equal(h.pipes.length,3)
  assert.ok(h.pipes.every(p=>p.commands.length===5))
  assert.equal(h.view().occupied,0)
})

test('重载丢弃核验，撤权只阻断原任职，缺撤销证据不得签发下一题',async t=>{
  const h=fixture(t)
  const first=await h.verify(0)
  h.detach()
  assert.equal(first.deliver().state,'blocked')
  const second=await h.verify(0)
  h.revoke()
  assert.equal(second.deliver().state,'blocked')
  assert.equal(h.row(0).reading,undefined)
  h.missing()
  const row=h.row(1),preview=h.read(row)
  assert.ok(preview.state==='idle')
  h.read(row,{action:'verify',fiction:true,intent:preview.intent})
  await setImmediate()
  assert.equal(h.read(row).state,'blocked')
  assert.equal(h.view().occupied,0)
  assert.ok(h.pipes.every(p=>p.commands.length===5&&p.state.closed))
})

test('两路同窗时打断一项仅停其本机接收，另一项原凭证有效，重开不重送',async t=>{
  const h=fixture(t)
  h.queue({kind:'capacity',capacity:2,expected:1})
  const a=await h.verify(0),b=await h.verify(1)
  let reply:((value:unknown)=>void)|undefined
  const next=a.host.pipe.next
  a.host.frames.push(a.host.guard())
  a.host.pipe.next=async()=>a.host.frames.length?next():new Promise(resolve=>{reply=resolve})
  a.deliver()
  await setImmediate()
  h.answer(b.host,'乙已核对')
  b.deliver()
  const {itemId,token}=h.row(0)
  h.queue({kind:'act',action:'stop',itemId,token})
  assert.ok(a.host.state.closed&&!b.host.state.closed)
  reply?.({op:'delta',text:'甲迟到'})
  await setImmediate()
  h.reopen()
  assert.equal(h.row(0).status,'待核实')
  assert.equal(h.view().occupied,1)
  assert.deepEqual(h.read(h.row(1)),{state:'done',question:h.b.question,text:'乙已核对'})
  assert.equal(h.pipes.length,2)
})

for (const stop of [false,true]) test(stop?'已见原生启动再打断保留占用，不借迟到答复结算':'守卫前失联保留预留，重开不得补发',async t=>{
  const h=fixture(t)
  const {host,deliver}=await h.verify(0)
  let late:((frame:unknown)=>void)|undefined
  if (stop) {
    host.frames.push(host.guard())
    const original=host.pipe.next
    host.pipe.next=async()=>host.frames.length?original():new Promise(resolve=>{late=resolve})
  }
  assert.equal(deliver().state,'busy')
  await setImmediate()
  if (stop) {
    const {itemId,token,status}=h.row(0)
    assert.equal(status,'执行中')
    h.queue({kind:'act',action:'stop',itemId,token})
    assert.ok(host.state.closed)
    // 断开后的迟到帧只结束本地等待，不能被解读为未发生过调用。
    late?.({op:'delta',text:'迟到'})
    await setImmediate()
  }
  // 每次仅保留已实际核实的启动，缺证时不释放占用，不按新的意图自动重投。
  h.reopen()
  assert.equal(h.view().occupied,1)
  assert.equal(h.row(0).status,'待核实')
  assert.equal(h.row(0).attempts,Number(stop))
  assert.equal(h.view().groups[0].budget.held,Number(!stop))
  assert.equal(h.read(h.row(0)).state,'blocked')
  assert.equal(h.pipes.length,1)
})

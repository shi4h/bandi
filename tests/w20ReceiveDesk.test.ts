import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import type {QueueCommand,ReadingCommand} from '../shared/queue'
import {directory} from '../desktop/projectIndex'
import {Records} from '../desktop/records'
import {initializeReview} from '../desktop/reviewRecords'
import {isolateProject} from '../desktop/queueState'
import {enableQueueReading} from '../desktop/queueReading'
import {recoverQueue} from '../desktop/queueSchedule'
import {plans,windowFor} from './authFixture'
import {memoryPipe} from './w20ContextQuestion'

const first='每个虚构书架放三本书',body='仅保留虚构书签'
const answer=first+'\n'+body

/** 在全新独占库经组织界面协议提交首版和补充。不构造正式回执，外部只读通道用内存帧隔离。 */
function desk(t:TestContext,header='逐行原文\n'){
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-receive-'))
  const identity=directory(root).identity
  const pipes:ReturnType<typeof memoryPipe>[]=[]
  const open=()=>new Records(root,{delivery:true,initialize:initializeReview}).db
  let db=open(),send=windowFor(db)
  /** 每次原库重开都丢弃签收窗口的资格，不为已有库补建任何表。 */
  function attach(created:boolean) {
    isolateProject(db,'delivery')
    recoverQueue(db)
    return enableQueueReading({db,created,notify:()=>{},connect:()=>{
      const host=memoryPipe()
      pipes.push(host)
      return host.pipe
    }})
  }
  let port=attach(true)
  t.after(()=>{
    port.close()
    db.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===identity)
    rmSync(root,{recursive:true})
  })
  const {id,revision}=send({op:'open'}).view!.scope
  const scopeId=send({op:'project',scopeId:id,revision,name:'虚构阅览室',botName:'组员',engine:'Codex',
    skills:['项目跟进'],selection:[]}).view!.scope.id
  const {submit,edit}=plans(send,scopeId)
  const model=submit({kind:'new',scopeId,entry:'hub',body:'虚构阅览室校对书签清单'}).model!
  model.form.acceptance=header+first
  model.form.steps[0].input='只回复以下原文\n'+first
  const reviewed=edit(model,{kind:'review',form:model.form}).model!
  const {taskId}=edit(reviewed,{kind:'confirm',reviewId:reviewed.reviewId!})
  assert.ok(taskId)
  const queue=(command:QueueCommand)=>send({op:'queue',command}).queue!
  const group=()=>queue({kind:'list'}).view.groups[0]
  queue({kind:'capacity',capacity:1,expected:0})
  queue({kind:'budget',taskId,version:1,amount:2,revision:0})
  // 只追加一个已确认的原步骤。签收和新版的可用次数必须来自同一任务。
  const change=submit({kind:'append',scopeId,entry:'project',taskId,baseVersion:1,body}).model!
  const draft=edit(change,{kind:'record',body,affected:[model.form.steps[0].key]}).model!
  const progress=()=>plans(send,scopeId).submit({kind:'list'}).list!.tasks[0].progress!
  const read=(decision:ReadingCommand['decision']={action:'status'},row=group().rows[0])=>
    queue({kind:'reading',itemId:row.itemId,token:row.token,decision}).reading!
  /** 必须在同一条目按预览、验证、发送分别决定。只有明确出站后，守卫才能登记启动。 */
  async function verify(){
    const row=group().rows[0],preview=read()
    assert.ok(preview.state==='idle')
    assert.equal(read({action:'verify',fiction:true,intent:preview.intent}).state,'checking')
    await setImmediate()
    const ready=read()
    assert.ok(ready.state==='ready')
    const host=pipes.at(-1)!
    assert.equal(host.commands.length,5)
    const deliver=()=>read({action:'send',textOnly:true,ticket:ready.ticket},row)
    /** 只有内存回合返回终态后才能推进回执，重放旧发送票据不再新增占用。 */
    async function finish(text:string){
      host.frames.push(host.guard(),{op:'delta',text:text[0]},
        {op:'meter',status:200,elapsedMs:2,requestBytes:20,responseBytes:40,tokens:4},
        {op:'answer',answer:{text,citations:[]}})
      assert.equal(deliver().state,'busy')
      await setImmediate()
      assert.equal(deliver().state,'blocked')
    }
    return {question:ready.question,finish,deliver}
  }
  /** 从已核对的问题中提取本次要求的唯一回声，绝不把原任务输入或验收条件带往签收端。 */
  async function sign(){
    const {question,finish}=await verify()
    assert.ok(question.endsWith('\n'+body)&&!question.includes(first)&&!question.includes('虚构阅览室'))
    await finish(question.slice(question.indexOf('\n')+1))
    assert.equal(progress().received,'readonly')
  }
  /** 原草案由服务按原版回查，核对后另行确认；已保存补充不等于纳入或验证。 */
  function include(acceptance=header+answer){
    const {submit,edit}=plans(send,scopeId)
    const next=submit({kind:'open',entry:'hub',scopeId,draftId:draft.draftId}).model!
    next.form.acceptance=acceptance
    const reviewed=edit(next,{kind:'review',form:next.form}).model!
    assert.equal(edit(reviewed,{kind:'confirm',reviewId:reviewed.reviewId!}).version,2)
  }
  /** 仅关闭当前独占库并重新注入同样的内存端，不能凭待核实占用二次发送。 */
  function reopen(){
    port.close()
    db.close()
    db=open()
    port=attach(false)
    send=windowFor(db)
  }
  /** 模拟本人撤权。权限失效不得复用旧预览，已产生的真实计量也不能撤销。 */
  function revoke(){
    const {scope,posts}=send({op:'visit',targetId:scopeId}).view!
    send({op:'configure',scopeId,revision:scope.revision,postId:posts[0].id,
      engine:'Antigravity',skills:['需求分析'],resources:[]})
  }
  return {sign,verify,group,include,read,progress,reopen,revoke,pipes,current:()=>db}
}

test('本人先签收原版再确认新版，逐项文字需另行核对，重开从原件复算，缺件不再给通过',async t=>{
  const h=desk(t)
  assert.equal(h.group().rows[0].reading,'receipt')
  assert.equal(h.progress().received,undefined)
  await h.sign()
  assert.equal(h.group().rows[0].attempts,0)
  assert.equal(h.group().budget.used,1)
  assert.equal(h.progress().included,undefined)
  h.reopen()
  h.include()
  assert.equal(h.progress().included,2)
  const next=await h.verify()
  assert.equal(next.question,'只回复以下原文\n'+answer)
  await next.finish(answer)
  const saved=h.read()
  assert.ok(saved.state==='done'&&saved.lines?.ticket&&saved.lines.count===2)
  assert.equal(h.progress().verified,undefined)
  assert.equal(h.read({action:'checkLines',ticket:'0'.repeat(64)}).state,'blocked')
  assert.equal(h.progress().verified,undefined)
  const done=h.read({action:'checkLines',ticket:saved.lines.ticket})
  assert.ok(done.state==='done'&&done.lines?.passed)
  h.reopen()
  assert.equal(h.progress().verified,'readonly')
  assert.equal(h.group().budget.used,2)
  assert.equal(h.pipes.length,2)
  // 单测独占库故意破坏答复，证明有历史 verified 事件也不能替代原件及逐行依据。
  h.current().prepare("UPDATE queue_read_answers SET text='替换'").run()
  assert.equal(h.progress().verified,undefined)
  h.current().prepare("UPDATE queue_read_receipts SET answer='错题'").run()
  assert.equal(h.progress().received,undefined)
})

test('非文字首版、撤权、失联和错误签收均不重投或虚报接收',async t=>{
  assert.equal(desk(t,'开发要求\n').read().state,'blocked')
  const changed=desk(t),old=await changed.verify()
  changed.revoke()
  assert.equal(old.deliver().state,'blocked')
  assert.equal(changed.group().budget.used,0)
  const lost=desk(t),pending=await lost.verify()
  assert.equal(pending.deliver().state,'busy')
  lost.reopen()
  assert.equal(lost.read().state,'blocked')
  assert.equal(lost.group().budget.held+lost.group().budget.used,1)
  assert.equal(lost.progress().received,undefined)
  assert.throws(()=>lost.include())
  assert.equal(lost.progress().included,undefined)
  const other=desk(t),wrong=await other.verify()
  await wrong.finish('已接收\n'+body)
  assert.equal(other.progress().received,undefined)
  assert.equal(other.group().budget.used,1)
  assert.equal(other.read().state,'blocked')
})

test('缺签收、漏行、增加解释或修改验收条件时，已收文字不能推断为逐项通过',async t=>{
  for(const [signed,text,acceptance] of [[false,answer],[true,first],[true,answer+'\n备注'],[true,answer,'逐行原文\n'+first]] as const){
    const h=desk(t)
    if(signed)await h.sign()
    h.include(acceptance)
    await (await h.verify()).finish(text)
    const result=h.read()
    assert.ok(result.state==='done'&&!result.lines)
    assert.equal(h.progress().verified,undefined)
    assert.equal(h.group().budget.used,signed?2:1)
  }
})

test('本次独占库模拟缺表后仅保留原分工与未发记录，重开不补表且不启用独立签收',t=>{
  const h=desk(t)
  // 仅本轮新建空签收表用于合成旧版结构，不接触任何已安装或既有工作区。
  h.current().exec('DROP TABLE queue_read_receipts')
  h.reopen()
  assert.equal(h.current().prepare("SELECT 1 FROM sqlite_master WHERE name='queue_read_receipts'").get(),undefined)
  assert.equal(h.read().state,'blocked')
  assert.equal(h.progress().received,undefined)
  assert.equal(h.group().budget.used,0)
  assert.equal(h.pipes.length,0)
})

test('原版签收后撤销执行能力，原回执仍保留但不再作为当前有效任职证据',async t=>{
  const h=desk(t)
  await h.sign()
  h.revoke()
  assert.equal(h.progress().received,undefined)
  assert.equal(h.current().prepare("SELECT count(*) AS n FROM plan_events WHERE kind='received'").get()?.n,1)
  assert.equal(h.group().budget.used,1)
  assert.equal(h.pipes.length,1)
})

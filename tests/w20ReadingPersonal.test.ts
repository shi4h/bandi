import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {directory} from '../desktop/projectIndex'
import {Records} from '../desktop/records'
import {initializeReview} from '../desktop/reviewRecords'
import {OrganizationService} from '../desktop/organization'
import {QueueService} from '../desktop/queueService'
import {enableQueueReading} from '../desktop/queueReading'
import {atomic,enqueue,itemOf} from '../desktop/queueRecords'
import {questionSource} from '../desktop/queueSource'
import {isolateProject} from '../desktop/queueState'
import {recoverQueue} from '../desktop/queueSchedule'
import {textInput} from '../desktop/readonly'
import type {QueueCommand,QueueRow,ReadingCommand} from '../shared/queue'
import {plans,windowFor} from './authFixture'
import {memoryPipe} from './w20ContextQuestion'

const checklist='仅回答虚构清单编号 AP-1'
const ordinary='虚构纸船有几只？只答两只。'

/** 通过原个人分工窗口的草案、核对、本人确认创建清单；验收条件和标题不能随步骤输入一并发送。 */
function plan(send:ReturnType<typeof windowFor>) {
  const scopeId=send({op:'open'}).view!.scope.id
  const {submit,edit}=plans(send,scopeId)
  const draft=submit({kind:'new',scopeId,entry:'hub',body:'个人虚构清单'}).model!
  draft.form.acceptance='仅核对第一条，不投递本验收条件。'
  draft.form.steps[0].input=checklist
  const review=edit(draft,{kind:'review',form:draft.form}).model!
  const {taskId}=edit(review,{kind:'confirm',reviewId:review.reviewId!})
  assert.ok(taskId)
  return taskId
}

/** 每例只在全新临时库启用内存协议端。重开时更换整个组织服务，不给管道、验证和占用提供非产品恢复入口。 */
function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-personal-read-'))
  const identity=directory(root).identity
  const pipes:ReturnType<typeof memoryPipe>[]=[]
  let missing=false
  /** 按场景决定是否故意缺少撤销证据。即使验证失败也保留本批所有合成帧供计数。 */
  function connect() {
    const wire=memoryPipe()
    if(missing)wire.binding.checks.E03=false
    pipes.push(wire)
    return wire.pipe
  }
  /** 返回新服务与本次连接，故障恢复时只读回原身份和本地状态，不复用旧管道。 */
  function start(created:boolean) {
    const {db}=new Records(root,{delivery:true,initialize:initializeReview})
    isolateProject(db,'delivery')
    if (!created) recoverQueue(db)
    const org=new OrganizationService(db,false,true)
    const port=enableQueueReading({db,created,notify:()=>{},connect})
    return {db,org,port,close(){port.close();db.close()}}
  }
  let current=start(true)
  const scope=current.org.handle({op:'open',requestId:randomUUID()}).view!.scope
  t.after(()=>{
    current.close()
    assert.ok(dirname(root)===parent&&directory(root).identity===identity)
    rmSync(root,{recursive:true})
  })
  /** 登录本机主窗后的真实队列命令。默认签发新操作，仅在查旧回执时携带同一个请求号。 */
  const request=(command:QueueCommand,requestId:string=randomUUID())=>current.org.handle({op:'queue',requestId,command})
  /** 正常决定必须取得匹配的队列回执。需要检查明确拒绝时直接使用 request。 */
  function queue(command:QueueCommand) {
    const result=request(command)
    assert.ok(!result.error&&result.queue)
    return result.queue
  }
  const view=()=>queue({kind:'list'}).view
  const group=(taskId:string|null=null)=>view().groups.find(row=>row.taskId===taskId)!
  const row=(index=0)=>group().rows[index]
  const read=({itemId,token}:QueueRow,decision:ReadingCommand['decision']={action:'status'})=>
    queue({kind:'reading',itemId,token,decision}).reading!
  /** 每题先见到原文才允许四个合成挑战，检验同一核对号的重复确认不会引发二次启动。 */
  async function verify(entry:QueueRow) {
    const preview=read(entry)
    assert.ok(preview.state==='idle')
    assert.equal(read(entry,{action:'verify',intent:preview.intent,fiction:true}).state,'checking')
    const wire=pipes.at(-1)!
    await setImmediate()
    // 核权回执必须仍然对应本人看到的那一题，未经发送决定不能取得第五个许可。
    const ready=read(entry)
    assert.ok(ready.state==='ready'&&ready.question===preview.question)
    assert.equal(wire.commands.length,5)
    const send=()=>read(entry,{action:'send',ticket:ready.ticket,textOnly:true})
    return {wire,ready,entry,send}
  }
  /** 仅向指定内存管道投递一个合成终帧。原业务层必须已完成受理并真正领取，否则没有第五个放行。 */
  function answer(wire:ReturnType<typeof memoryPipe>,text:string) {
    const meter={op:'meter',status:200,elapsedMs:3,requestBytes:300,responseBytes:600,tokens:null}
    wire.frames.push(wire.guard(),{op:'delta',text:text.slice(0,1)},meter,{op:'answer',answer:{text,citations:[]}})
  }
  /** 由当前任职设置变更版本，验证出站和历史核权。权限失效后不得自动切换引擎。 */
  function change() {
    const personal=current.org.handle({op:'open',requestId:randomUUID()}).view!
    const result=current.org.handle({op:'configure',requestId:randomUUID(),scopeId:scope.id,
      revision:personal.scope.revision,postId:scope.leadId,engine:'Antigravity',skills:['项目跟进'],resources:[]})
    assert.ok(!result.error)
  }
  return {get db(){return current.db},scope,pipes,request,queue,view,group,row,read,verify,answer,change,
    missing:()=>{missing=true},reopen(){current.close();current=start(false)}}
}

test('组合一 个人清单和独立普通问题分别绑定四证，两个名额仅清单扣任务次数，重开仅原题可查',async t=>{
  const h=fixture(t)
  const taskId=plan(windowFor(h.db))
  const intent={kind:'question',body:ordinary} as const
  const id=randomUUID()
  assert.ok(h.request(intent,id).queue)
  // 原请求重查只允许取回同一笔本地受理；更改正文、正式领取或新增条目都不属于重查。
  assert.ok(h.request(intent,id).queue)
  assert.equal(h.request({...intent,body:'同号另一题'},id).error,'REQUEST_CONFLICT')
  assert.equal(h.view().groups.length,2)
  assert.equal(h.group().rows.length,1)
  // 已在队列并不代表具有名额，连开启四证验证也须先过本机容量检查。
  assert.equal(h.read(h.row()).state,'blocked')
  assert.equal(h.read(h.group(taskId).rows[0]).state,'blocked')
  assert.equal(h.db.prepare('SELECT count(*) n FROM queue_calls').get()?.n,0)
  // 名额和任务额度独立。个人普通问答只要名额，清单必须另有本人核定的可用次数。
  h.queue({kind:'capacity',capacity:1,expected:0})
  assert.equal(h.group(taskId).rows[0].status,'等待额度')
  assert.equal(h.row().reading,'preview')
  h.queue({kind:'budget',taskId,version:1,amount:1,revision:0})
  assert.equal(h.pipes.length,0)
  // 每一路独立验证，不得复用相同总管在另一份工作里的凭证。
  const list=await h.verify(h.group(taskId).rows[0]),question=await h.verify(h.row())
  assert.equal(list.ready.question,checklist)
  assert.equal(question.ready.question,ordinary)
  // 同账号不同核对号不能相互代答。先占唯一名额后普通问题进入等待，增额不代发。
  assert.equal(h.read(question.entry,{action:'send',ticket:list.ready.ticket,textOnly:true}).state,'blocked')
  h.answer(list.wire,'清单答复')
  assert.equal(list.send().state,'busy')
  assert.equal(h.row().status,'等待名额')
  h.queue({kind:'capacity',capacity:2,expected:1})
  assert.equal(h.view().occupied,1)
  // 同一许可连续提交时只观察已受理的状态。第二题不能因双击多占一次。
  h.answer(question.wire,'两只')
  assert.equal(question.send().state,'busy')
  assert.equal(question.send().state,'busy')
  assert.equal(h.view().occupied,2)
  await setImmediate()
  // 比对送至原生宿主前的全部投影。仅原问题和只读规则，禁止混入任务名、目录、消息、其他题与验收条件。
  for (const {wire,ready} of [list,question]) {
    assert.deepEqual(wire.commands[5],{op:'ask',packet:textInput({question:ready.question,sources:[]})})
    assert.equal(wire.commands.length,7)
    assert.ok(wire.state.closed)
  }
  assert.equal(h.view().occupied,0)
  assert.equal(h.group(taskId).budget.used,1)
  assert.deepEqual(h.group().budget,{limit:0,used:0,held:0,revision:0})
  // 普通题只有同一会话中的调用登记，绝不派生第二个任务、步骤凭据或任务预算。
  assert.equal(h.db.prepare('SELECT count(*) n FROM plan_versions').get()?.n,1)
  assert.equal(h.db.prepare('SELECT count(*) n FROM plan_sample_attempts').get()?.n,1)
  assert.equal(h.db.prepare("SELECT count(*) n FROM queue_calls WHERE taskId IS NULL AND state='ended'").get()?.n,1)
  h.reopen()
  // 独立的新服务只可查看原答复，旧核对号不再拥有任何启动能力。
  assert.deepEqual(h.read(h.group(taskId).rows[0]),{state:'done',text:'清单答复',question:checklist})
  assert.deepEqual(h.read(h.row()),{state:'done',text:'两只',question:ordinary})
  assert.equal(question.send().state,'blocked')
  assert.equal(h.pipes.length,2)
})

test('组合一 缺少任一验证证据时本人可撤回原题，无任务无外发，旧验证失效',async t=>{
  const h=fixture(t)
  h.queue({kind:'question',body:ordinary})
  assert.equal(h.row().status,'等待名额')
  assert.equal(h.row().inputPreview,ordinary)
  h.queue({kind:'capacity',capacity:1,expected:0})
  // 缺撤销证据时即使本人已确认是虚构题，也不得把普通问题交给宿主。
  const entry=h.row(),preview=h.read(entry)
  assert.ok(preview.state==='idle'&&preview.question===ordinary)
  h.missing()
  const proof={action:'verify',intent:preview.intent,fiction:true} as const
  assert.equal(h.read(entry,proof).state,'checking')
  await setImmediate()
  assert.equal(h.read(entry).state,'blocked')
  assert.equal(h.pipes[0].commands.length,5)
  // 撤回仅取回本人原问题。没有产生尝试，任务和额度各自保持空白。
  const restored=h.queue({kind:'act',action:'withdraw',itemId:entry.itemId,token:entry.token}).restored
  assert.ok(restored?.question&&restored.body===ordinary)
  assert.equal(h.read(entry,proof).state,'blocked')
  for(const table of ['queue_calls','queue_budgets','queue_attempts','plan_versions','org_work'])
    assert.equal(h.db.prepare('SELECT count(*) n FROM '+table).get()?.n,0)
})

test('T06 同会话第二题等前序，改配置挡住原许可，不能借用其他入口或模拟派发',async t=>{
  const h=fixture(t)
  h.queue({kind:'capacity',capacity:2,expected:0})
  h.queue({kind:'question',body:ordinary})
  h.queue({kind:'question',body:'虚构纸船是什么颜色？'})
  assert.equal(h.row(1).status,'等待前序')
  assert.equal(h.read(h.row(1)).state,'blocked')
  const {entry,send,wire}=await h.verify(h.row())
  // 原入口不能授予模拟信号或批量派发，副窗口也不能代主会话接收普通问题。
  const target={itemId:entry.itemId,token:entry.token}
  assert.equal(h.request({kind:'dispatch'}).error,'SCOPE_DENIED')
  assert.equal(h.request({kind:'sample',signal:'done',...target}).error,'SCOPE_DENIED')
  const other=new QueueService(h.db,true)
  assert.throws(()=>other.handle({requestId:randomUUID(),command:{kind:'question',body:ordinary}},h.scope.id),/SCOPE_DENIED/)
  // 原核对的引擎已被本人撤换，不能默认为改后配置而继续出站。
  h.change()
  assert.equal(send().state,'blocked')
  assert.equal(wire.commands.length,5)
  assert.equal(h.request({kind:'question',body:ordinary}).error,'SCOPE_DENIED')
  assert.equal(h.view().occupied,0)
})

test('T06 受理后守卫前权限变化保留预留，重开不补投，不可撤回冒充未启动',async t=>{
  const h=fixture(t)
  h.queue({kind:'capacity',capacity:1,expected:0})
  h.queue({kind:'question',body:ordinary})
  const {wire,send}=await h.verify(h.row())
  h.answer(wire,'两只')
  assert.equal(send().state,'busy')
  // 受理已写入，但内存挑战仍等待异步回信，立即换任不得给出第五份许可。
  h.change()
  await setImmediate()
  assert.equal(wire.commands.length,6)
  h.reopen()
  // 缺启动证据保留预留，重开不能自动标为失败或者解除占用。
  assert.equal(h.row().status,'待核实')
  assert.deepEqual(h.row().actions,[])
  assert.equal(h.view().occupied,1)
  assert.equal(h.db.prepare('SELECT state FROM queue_calls').get()?.state,'held')
  assert.equal(h.pipes.length,1)
})

test('T06 拒绝模拟来源、受理号复制、跨项目文字和团队入口',t=>{
  const h=fixture(t)
  const send=windowFor(h.db)
  const {id,revision}=send({op:'open'}).view!.scope
  const team=send({op:'team',scopeId:id,revision,name:'虚构组'}).view!.scope
  const hub=send({op:'open'}).view!.scope
  // 明确指向另一项目时先拒绝本地登记；指定团队即使复制了个人受理号也不能查看或投递。
  send({op:'project',scopeId:id,revision:hub.revision,name:'云舟项目',botName:'虚构组员',engine:'Codex',skills:['项目跟进'],selection:[]})
  assert.equal(h.request({kind:'question',body:'云舟项目本轮进展？'}).error,'SCOPE_DENIED')
  h.queue({kind:'capacity',capacity:2,expected:0})
  h.queue({kind:'question',body:ordinary})
  const item=itemOf(h.db,h.row().itemId),service=new QueueService(h.db)
  const command:QueueCommand={kind:'reading',scopeId:team.id,itemId:item.id,token:h.row().token,decision:{action:'status'}}
  assert.throws(()=>service.handle({requestId:randomUUID(),command},team.id),/SCOPE_DENIED/)
  // 仅本次新隔离库内造两条无受理或错受理的反例，模拟端入队和同号复制都不得取得有效投递资格。
  atomic(h.db,()=>{
    enqueue(h.db,questionSource(h.db,id,ordinary),ordinary,randomUUID())
    enqueue(h.db,item.source,ordinary,randomUUID())
  })
  assert.equal(h.row().reading,'preview')
  for(const index of [1,2])assert.equal(h.read(h.row(index)).state,'blocked')
  assert.equal(h.pipes.length,0)
})

test('组合一 撤回前题只暂停后题，后题恢复只回原配置待核对，不派发或自动验证',async t=>{
  const h=fixture(t),second='虚构灯会几点开始？'
  h.queue({kind:'capacity',capacity:1,expected:0})
  h.queue({kind:'question',body:ordinary})
  h.queue({kind:'question',body:second})
  const first=await h.verify(h.row())
  const original=itemOf(h.db,h.row(1).itemId)
  assert.equal(h.row(1).status,'等待前序')
  // 验完第一题但没有确认发送。本人撤回前题后，后面单独受理的第二题应有明确的手动恢复入口。
  const {itemId,token}=first.entry
  assert.equal(h.queue({kind:'act',action:'withdraw',itemId,token}).restored?.body,ordinary)
  assert.equal(first.send().state,'blocked')
  const paused=h.row(1)
  assert.equal(paused.status,'已暂停')
  assert.ok(paused.actions.includes('resume'))
  // 旧按钮绑定原修订。第一次恢复已生效，第二次不得继续沿用暂停时的决定。
  const resume={kind:'act',action:'resume',itemId:paused.itemId,token:paused.token} as const
  h.queue(resume)
  assert.equal(h.request(resume).error,'REVISION_CONFLICT')
  const restored=itemOf(h.db,paused.itemId)
  // 按原文和当前任职恢复等待；已撤回原题的验证不能继承给下一题。
  assert.deepEqual(restored.source,original.source)
  assert.ok(restored.body===second&&restored.lane===original.lane&&!restored.attemptId&&!restored.armed)
  assert.equal(h.row(1).reading,'preview')
  assert.equal(h.read(h.row(1)).state,'idle')
  // 恢复不主动验证，原有管道只处理过前题的四项合成核验。
  assert.equal(h.pipes.length,1)
  assert.equal(h.pipes[0].commands.length,5)
  assert.equal(h.view().occupied,0)
  assert.equal(h.db.prepare('SELECT count(*) n FROM queue_calls').get()?.n,0)
})

test('T06 首题在途失联后，原条目和暂停的下一题均不能靠恢复释放名额',async t=>{
  const h=fixture(t)
  h.queue({kind:'capacity',capacity:1,expected:0})
  h.queue({kind:'question',body:ordinary})
  h.queue({kind:'question',body:'虚构灯会第二题'})
  const first=await h.verify(h.row())
  // 守卫通过后不给计量和终态。原回合应继续占用，重开不能把同一会话后题当成新的起点。
  first.wire.frames.push(first.wire.guard())
  assert.equal(first.send().state,'busy')
  await setImmediate()
  h.reopen()
  assert.equal(h.row().status,'待核实')
  assert.equal(h.row(1).status,'已暂停')
  // 服务端和界面入口都必须拦住未决占用，不能只隐藏按钮。
  for(const row of [h.row(),h.row(1)]) {
    assert.ok(!row.actions.includes('resume'))
    assert.ok(h.request({kind:'act',action:'resume',itemId:row.itemId,token:row.token}).error)
  }
  assert.equal(h.view().occupied,1)
  assert.equal(h.pipes.length,1)
  assert.equal(h.db.prepare('SELECT state FROM queue_calls').get()?.state,'started')
})

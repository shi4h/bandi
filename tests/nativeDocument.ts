import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {CliSelection,type Profile} from '../desktop/admission'
import {Channel} from '../desktop/channel'
import type {Transport} from '../desktop/delivery'
import {inspectTask} from '../desktop/dispatch'
import {historyPage,initializeNativeHistory} from '../desktop/history'
import {LocalProjects} from '../desktop/localProjects'
import {enableNativePersonalSelection,enablePersonalSelection} from '../desktop/memoryInput'
import {nativePolicy,nativeWindows} from '../desktop/nativeMode'
import {directory} from '../desktop/projectIndex'
import {NativeDocument,checkDocumentSource,documentKey} from '../desktop/providers/documentChannel'
import {questionProvider,type QuestionDriver} from '../desktop/providers/questions'
import {ProviderInstances} from '../desktop/providers/registry'
import {Records} from '../desktop/records'
import {TaskDesk} from '../desktop/taskDesk'
import type {Answer} from '../shared/local'

const facts=['虚构活动初定周二。','评审提议改在周三。']
const message='虚构活动的日期有冲突。'
const note='待核实：请负责人确认周二或周三。'
const first='2,1\n'+note
const revised='1,2\n'+note+'\n1|1|已将初始安排放在第一段'

/** 每个用例创建全新 Windows 本机库。只以手写端口代替客户端传输，复用实际实例选择、受理、任务和反馈服务。 */
function fixture(t:TestContext,isolation=false,workspace=false) {
  assert.equal(nativeWindows,true,'此文件必须使用独立的 Windows 原生工作台构建常量编译')
  const parent=realpathSync.native(tmpdir()),root=mkdtempSync(join(parent,'bandi-native-paper-'))
  const identity=directory(root).identity,instances=new ProviderInstances()
  const records=new Records(root,workspace?{nativeWork:true,chatIsolation:true,initialize:initializeNativeHistory}:
    isolation?{initialize:()=>{},chatIsolation:true}:undefined)
  const paper=new NativeDocument(records,instances)
  const api=new Channel(records,questionProvider(instances,records),{document:paper,quick:paper.quick})
  t.after(()=>{
    api.close()
    instances.close()
    records.db.close()
    // 仅回收本例原始目录。测试不使用已安装工作区、登录配置、模型程序或现有历史。
    assert.equal(dirname(root),parent)
    assert.equal(directory(root).identity,identity)
    rmSync(root,{recursive:true,force:true})
  })
  records.projects=new LocalProjects(records.db,root)
  records.personalDefault='Codex'
  // 系统隔离对照另开受控的新库，不给普通 Windows 工作区启用试验版的新建聊天权限。
  if(isolation)enablePersonalSelection(records)
  else enableNativePersonalSelection(records)
  const {scopeId,chatId,botId,permission,skillRevision,revision}=records.locate()
  const paths=facts.map((text,i)=>{
    const path=join(root,'本例原件'+i+'.txt')
    writeFileSync(path,text+'\n\n不在选区的另一段。',{flag:'wx'})
    return path
  })
  // 新选择只绑定本题模型和本机安装身份。无任何外部目标，所有模拟结果都由用例显式放入队列。
  const instanceId='cli-Codex',packets:Parameters<Transport>[0][]=[],answers:string[]=[]
  const profile:Profile={scopeId,engine:'Codex',profileRef:instanceId,clientVersion:'虚构版本',model:'客户端默认',
    policyRevision:nativePolicy,permissionRevision:String(permission),toolsRevision:'text-1',accountRef:'虚构身份',
    isolatedContext:false,nativeMemory:false,threadReadOnly:false,turnReadOnly:false,hostActionsDisabled:true,nativeApprovalEnforced:false}
  const controls={available:true,selection:new CliSelection(profile,()=>true),guarded:0,before:()=>{},after:()=>{}}
  const driver:QuestionDriver={excerpts:true,maxBytes:256000,probe:()=>({
    current:profile,evidence:controls.selection,recipient:'本例客户端',notice:'仅限内存验证',
    async transport(packet,_emit,_signal,canSend,stats) {
      await Promise.resolve()
      controls.guarded++
      controls.before()
      if(!canSend())throw Error('MODEL_FAILED')
      // 只登记守卫真正放行的包，不把预览、模拟文案或拒绝计为实际送达。
      packets.push(structuredClone(packet))
      const text=answers.shift()
      if(!text)throw Error('OUTCOME_UNKNOWN')
      // 工作区模拟客户端回报累计数字，用于核实任务和来源问题分账；旧版试验不得额外取得观测回调。
      if(workspace) {
        assert.ok(stats)
        stats.submitted()
        stats.started()
        stats.reportTokens(10*packets.length)
        stats.ended('completed')
      } else assert.equal(stats,undefined)
      controls.after()
      return {text,citations:packet.excerpts.map(item=>item.number)}
    }
  })}
  /** 保持客户端名称、配置和同一份选择不变，仅重新登记实例，以隔离注册表代次的影响。 */
  function register(port=driver) {
    instances.remove(scopeId,instanceId)
    instances.register({scopeId,engine:'Codex',instanceId,available:()=>controls.available,driverKind:'离线桩',ports:{question:port}})
    instances.select(scopeId,instanceId,'question')
  }
  register()
  const view={scopeId,chatId,revision,viewId:randomUUID()}
  const action=(op:string)=>({...view,op,requestId:randomUUID()})
  /** 模拟窗口从服务获取最新的聊天修订，不向工作台提供任何伪造的任务目标或计量。 */
  function invoke(op:string,fields:object={},files:string[]=[]) {
    const result=api.handle({...action(op),...fields},files)
    if(result.accepted!==undefined)view.revision=result.accepted
    return result
  }
  assert.equal(invoke('view.subscribe').viewId,view.viewId)
  /** 以两份本批原件的第一段取得一次正常定稿，memory 仅代表本人选中的一项已确认记忆。 */
  async function ask(memory?:{id:string;revision:number}) {
    const selected=invoke('source.pick',{},paths).previews
    assert.equal(selected?.length,2)
    const items=selected.map(source=>({id:source.id,location:'第 1 段'}))
    assert.ok(invoke('source.replace',{items}).accepted)
    assert.ok(invoke('draft.save',{body:'虚构活动定在哪天？',engine:''}).accepted)
    // 传输之前必须明确核对，接收完成后通过原历史视图取得可用标记。
    const review=invoke('chat.check',{permission,skillRevision,...(memory?{memory}:{})}).review
    assert.ok(review?.delivery?.cli)
    answers.push(message)
    assert.ok(invoke('chat.send',{reviewId:review.delivery.id}).accepted)
    await setImmediate()
    const item=invoke('chat.history').history?.items.at(-1)
    assert.ok(item&&item.state==='completed'&&item.text===message)
    return item
  }
  return {api,view,records,paper,paths,botId,controls,register,profile,driver,packets,answers,invoke,action,ask}
}

/** 用快捷摘要的可编辑字段建正式草案。重复重选原件会取得不同票，不能由本机收件端替用户确认。 */
async function prepare(t:TestContext,workspace=false) {
  const h=fixture(t,false,workspace),item=await h.ask()
  assert.equal(item.nativeDocument,true)
  const {attemptId}=item
  const status=()=>h.invoke('task.status',{attemptId}).status
  const initial=status()
  assert.ok(initial?.quick&&initial.offer?.native&&initial.offer.live)
  const {revision,goal,criteria,indices,owner,engine}=initial.quick
  const saved=h.invoke('task.prepare',{input:{revision,goal,criteria,indices,owner,engine,attemptId}})
  assert.equal(saved.status?.draft?.revision,1)
  /** 只接受本次重新选择的原件。倒序传入路径，交付顺序仍应依据原定稿的引用序号。 */
  function ticket() {
    const input={attemptId,revision:1}
    const result=h.invoke('task.review',{input},[...h.paths].reverse())
    const offer=result.status?.offer
    assert.ok(offer?.native&&offer.live&&offer.reviewId&&offer.expiresAt)
    assert.equal(offer.model,'客户端默认')
    assert.deepEqual(offer.excerpts,facts)
    assert.equal(offer.expiresAt,h.controls.selection.expiresAt)
    return {...h.action('task.confirm'),input:{...input,reviewId:offer.reviewId}}
  }
  return {...h,attemptId,status,ticket}
}

/** 对所有文档成功回执要求明确的本机标记、已落库版本和历史，避免两份未定义结果相等造成假阳性。 */
function work(answer:Answer) {
  assert.equal(answer.error,undefined)
  const value=answer.status?.work
  assert.ok(value?.native&&value.live&&value.document&&value.history)
  return {...value,document:value.document,history:value.history}
}

test('本机原题定稿只提供核对权，重选原件并确认一次才可成文，重查不生成第二次',async t=>{
  const h=await prepare(t,true),submit=h.ticket()
  assert.equal(h.packets.length,1)
  h.answers.push(first)
  const result=work(await h.api.receive(submit))
  assert.equal(result.document.body,[facts[1]+' [2]',facts[0]+' [1]',note].join('\n'))
  assert.equal(result.documentUsage?.tokens,20)
  assert.equal(result.documentUsage?.firstFromFinal,true)
  assert.equal(result.documentUsage?.packetBytes,Buffer.byteLength(JSON.stringify(h.packets[1])))
  assert.equal(h.invoke('chat.history').history?.items[0].usage?.tokens,10)
  assert.deepEqual(h.packets[1].excerpts,facts.map((text,i)=>({number:i+1,text})))
  assert.doesNotMatch(JSON.stringify(h.packets[1]),/不在选区|本例原件|虚构身份|attemptId|scopeId/)
  // 同一个确认号只读原回执，另换编号也不能重复领取同一张票。
  assert.deepEqual(work(await h.api.receive(submit)),result)
  assert.equal((await h.api.receive({...submit,requestId:randomUUID()})).error,'REVISION_CONFLICT')
  assert.equal(inspectTask(h.records,h.view,submit.requestId).started,1)
  assert.equal(h.packets.length,2)
})

test('原选择对象换代和同名实例重新登记各自令旧票失效，不能靠还原相同配置续用',async t=>{
  const h=await prepare(t),{records,view,paper,controls}=h
  const original=paper.target(view.scopeId)
  assert.throws(()=>documentKey(records,view,{...original}),/CAPABILITY_UNVERIFIED/)
  assert.throws(()=>paper.target(randomUUID()),/SCOPE_DENIED/)
  // 稳定任务键用于回看，原件核对键必须额外绑定实例代次和实际的本机选择。
  const key=documentKey(records,view,original),review=documentKey(records,view,original,true)
  const firstTicket=h.ticket()
  controls.selection=new CliSelection(h.profile,()=>true)
  assert.throws(()=>documentKey(records,view,original),/CAPABILITY_UNVERIFIED/)
  const same=paper.target(view.scopeId)
  assert.equal(documentKey(records,view,same),key)
  assert.notEqual(documentKey(records,view,same,true),review)
  assert.equal((await h.api.receive(firstTicket)).error,'CAPABILITY_UNVERIFIED')
  const next=h.ticket()
  h.register()
  assert.throws(()=>documentKey(records,view,same),/CAPABILITY_UNVERIFIED/)
  assert.equal((await h.api.receive(next)).error,'CAPABILITY_UNVERIFIED')
  assert.equal(h.packets.length,1)
  assert.equal(records.db.prepare('SELECT count(*) n FROM task_runs').get()?.n,0)
})

test('有资料的已确认记忆问答仍只供回看，不能取得真实文档核对资格',async t=>{
  const h=fixture(t),source=await h.ask()
  const memory=h.invoke('memory.propose',{input:{attemptId:source.attemptId,revision:0,botId:h.botId,
    kind:'preference',body:'本题采用虚构灯会名称。'}}).memory
  assert.ok(memory)
  const input={id:memory.id,revision:memory.revision}
  assert.equal(h.invoke('memory.confirm',{input}).memory?.state,'confirmed')
  const item=await h.ask(input)
  // 确认第二题确有本人选择的记忆和两条真实选区，不能因缺资料、失败或不匹配引擎误判为阻断。
  assert.match(h.packets[1].question,/虚构灯会名称/)
  assert.equal(item.sources.length,2)
  assert.equal(item.nativeDocument,undefined)
  const status=h.invoke('task.status',{attemptId:item.attemptId}).status
  assert.ok(status)
  assert.equal(status.offer,undefined)
  assert.equal(h.packets.length,2)
})

test('来源须是原生同版、完整答复和唯一一次调用，旧历史及选区缺标识都不能追认',async t=>{
  const h=await prepare(t),{records,view,paper}=h
  const draft=h.status()?.draft
  assert.ok(draft)
  const target=paper.target(view.scopeId)
  checkDocumentSource(records,view,target,draft)
  // 仅在本例新库中逐次制造一个异常，回滚后用原答复做阳性，防止上一个反例造成后续假阴性。
  const checks=[
    'UPDATE attempts SET calls=0','UPDATE attempts SET calls=2',
    "UPDATE chat_history SET engine='Antigravity'","UPDATE chat_history SET profileRef='其他实例'",
    "UPDATE chat_history SET policyRevision='其他策略'","UPDATE chat_history SET clientVersion='其他版本'",
    "UPDATE chat_history SET selection=json_remove(selection,'$[1].document')",
    "UPDATE chat_history SET selection='[]'","UPDATE chat_history SET sources='[]'",
    'UPDATE chat_history SET requiredSeq=seq+1','UPDATE chat_history SET seq=0'
  ]
  for(const sql of checks) {
    records.db.exec('BEGIN')
    try {
      records.db.exec(sql)
      assert.throws(()=>checkDocumentSource(records,view,target,draft),/CAPABILITY_UNVERIFIED/,sql)
      // 历史只携带原时点的资格，运行中的程序版本另由成文入口核实。其余错误来源不应给页面快捷入口。
      if(!sql.includes('clientVersion'))assert.equal(historyPage(records.db,view).items[0].nativeDocument,undefined,sql)
    } finally {records.db.exec('ROLLBACK')}
    checkDocumentSource(records,view,target,draft)
  }
  for(const change of [{message:'换了原文'},{permission:draft.permission+1},{sources:[]}])
    assert.throws(()=>checkDocumentSource(records,view,target,{...draft,...change}),/CAPABILITY_UNVERIFIED/)
  assert.equal(h.packets.length,1)
})

test('要求系统隔离的真实聊天不能拿普通本机任务目标，错位时不沿用个人原件',async t=>{
  const h=fixture(t,true),item=await h.ask(),target=h.paper.target(h.view.scopeId)
  const draft=h.invoke('task.status',{attemptId:item.attemptId}).status?.quick
  assert.ok(draft)
  checkDocumentSource(h.records,h.view,target,draft)
  const chatId=h.invoke('chat.create',{requireSystemIsolation:true}).createdChatId
  assert.ok(chatId)
  const other={scopeId:h.view.scopeId,chatId}
  assert.equal(h.records.locate(other).isolation,'system')
  assert.throws(()=>checkDocumentSource(h.records,other,target,draft),/CAPABILITY_UNVERIFIED/)
  assert.equal(h.packets.length,1)
})

test('模拟通道不得凭同名目标领取本机成文，复制的选择、错引擎与失效身份不签票',async t=>{
  const h=await prepare(t),{scopeId}=h.view
  const native=h.paper.target(scopeId)
  let simulated=0
  const simulation=new TaskDesk(h.records,{target:()=>({...native,purpose:'task-simulation'}),
    simulate:async()=>{simulated++;throw Error('不应执行')}})
  assert.throws(()=>simulation.status(h.view,h.attemptId),/CAPABILITY_UNVERIFIED/)
  assert.equal(simulated,0)
  // 实例名和版本完全一致也不能从反序列化的普通对象重建原生选择。
  h.register({...h.driver,probe:metadata=>({...h.driver.probe(metadata)!,evidence:{...h.controls.selection}})})
  assert.equal(h.status()?.offer,undefined)
  h.register()
  h.records.personalDefault='Gemini'
  assert.equal(h.status()?.offer,undefined)
  h.records.personalDefault='Codex'
  h.records.personalRoles={development:{engine:'',model:''},review:{engine:'',model:''},docs:{engine:'Antigravity',model:''}}
  assert.equal(h.status()?.offer,undefined)
  h.records.personalRoles=undefined
  h.controls.selection=new CliSelection(h.profile,()=>false)
  assert.equal(h.status()?.offer,undefined)
  assert.equal(h.packets.length,1)
})

test('同一视图和相同公开目标下模拟入口与原生入口不能对用核对号或代为发布',async t=>{
  const h=await prepare(t),native=h.ticket()
  const {scopeId,profileRef,model,policyRevision,engine}=h.paper.target(h.view.scopeId)
  let simulated=0
  const other=new Channel(h.records,undefined,{
    target:()=>({purpose:'task-simulation',scopeId,profileRef,model,policyRevision,engine}),
    simulate:async()=>{simulated++;throw Error('不应执行')}
  })
  try {
    assert.equal(other.handle(h.action('view.subscribe')).viewId,h.view.viewId)
    const input={attemptId:h.attemptId,revision:1}
    const preview=other.handle({...h.action('task.review'),input},h.paths).status?.offer
    assert.ok(preview?.reviewId&&!preview.live&&!preview.native)
    // 两张票都真实存在，只交换收件通道。不能把“模拟通道本来就拿不到票”当成隔离证明。
    const local={...h.action('task.confirm'),input:{...input,reviewId:preview.reviewId}}
    assert.equal((await other.receive(native)).error,'REVISION_CONFLICT')
    assert.equal((await h.api.receive(local)).error,'REVISION_CONFLICT')
    assert.equal(h.packets.length,1)
    // 仍按本人原决定使用真实票。另一宿主即使知道正确的确认号，也无权重复领取和发布。
    h.answers.push(first)
    assert.equal(work(await h.api.receive(native)).document.version,1)
    assert.equal(other.handle({...h.action('task.publish'),confirmationId:native.requestId}).error,'CAPABILITY_UNVERIFIED')
    assert.equal(h.packets.length,2)
    assert.equal(simulated,0)
  } finally {other.close()}
})

test('退回后本人单独追加一次，只认本版新票，迟到的旧票既不能投递也不能冲掉新票',async t=>{
  const h=await prepare(t,true),submit=h.ticket(),confirmationId=submit.requestId
  h.answers.push(first)
  work(await h.api.receive(submit))
  const base={confirmationId,version:1},items=[{text:'先列初始安排',required:true}]
  assert.ok(work(h.invoke('task.return',{...base,items})).history.returned)
  const granted=work(h.invoke('task.allow',{...base,budgetRevision:1}))
  assert.equal(granted.history.remaining,1)
  assert.ok(granted.reviewId)
  const redo=(reviewId?:string)=>({...h.action('task.redo'),...base,reviewId})
  // 本人追加额度不投递。即使模型和程序名相同，重新登记也要另取一张本任务的重做票。
  assert.equal(h.packets.length,2)
  h.register()
  assert.equal((await h.api.receive(redo(granted.reviewId),h.paths)).error,'CAPABILITY_UNVERIFIED')
  const current=h.status()?.work
  assert.ok(current?.reviewId&&current.reviewId!==granted.reviewId)
  assert.equal((await h.api.receive(redo(granted.reviewId),h.paths)).error,'REVISION_CONFLICT')
  assert.equal((await h.api.receive(redo(),h.paths)).error,'REVISION_CONFLICT')
  assert.equal(h.packets.length,2)
  // 首轮生成与重做均只走一次问答端口。旧票即使更换请求编号也得不到第三次文档调用。
  h.answers.push(revised)
  const result=work(await h.api.receive(redo(current.reviewId),h.paths))
  assert.equal(result.document.version,2)
  assert.equal(result.documentUsage?.tokens,30)
  assert.equal(h.records.db.prepare('SELECT count(*) n FROM native_document_usage').get()?.n,2)
  assert.equal(result.history.remaining,0)
  assert.equal((await h.api.receive(redo(current.reviewId),h.paths)).error,'REVISION_CONFLICT')
  assert.equal(h.packets.length,3)
})

for(const phase of ['before','after'] as const)for(const kind of ['选择换代','程序失效','文档模型改变']) {
  test('已领取后，'+(phase==='before'?'发送前':'交回前')+kind+'，原尝试只留待核实',async t=>{
    const h=await prepare(t)
    let current=true
    h.controls.selection=new CliSelection(h.profile,()=>current)
    const submit=h.ticket()
    let pending=false
    h.controls[phase]=()=>{
      // 仅在原生传输桩内变更，确保已确实预留本次尝试。程序失效时不更换选择对象，避免混淆两种守卫。
      pending=h.records.db.prepare("SELECT count(*) n FROM task_runs WHERE state='unknown'").get()?.n===1
      if(kind==='选择换代')h.controls.selection=new CliSelection(h.profile,()=>true)
      else if(kind==='程序失效')current=false
      else h.records.personalRoles={development:{engine:'',model:''},review:{engine:'',model:''},docs:{engine:'Codex',model:'other'}}
    }
    h.answers.push(first)
    await h.api.receive(submit)
    assert.equal(pending,true)
    assert.equal(h.controls.guarded,2)
    assert.equal(h.packets.length,phase==='before'?1:2)
    // 即使交回的是完整成功答复，换票后的文档和正文也不得入库。保留原领取占用，不能回退成未出站。
    const prior=inspectTask(h.records,h.view,submit.requestId)
    assert.equal(prior.state,'unknown')
    assert.equal(prior.pending,1)
    assert.equal(prior.attempts.length,1)
    assert.equal(prior.candidate,null)
    assert.equal(h.records.db.prepare('SELECT count(*) n FROM documents').get()?.n,0)
    // 恢复配置再按旧编号及新编号各查询一次，不能用新的选择替原不确定尝试补发。
    h.records.personalRoles=undefined
    h.controls.selection=new CliSelection(h.profile,()=>true)
    await h.api.receive(submit)
    await h.api.receive({...submit,requestId:randomUUID()})
    assert.deepEqual(inspectTask(h.records,h.view,submit.requestId),prior)
    assert.equal(h.controls.guarded,2)
    assert.equal(h.packets.length,phase==='before'?1:2)
  })
}

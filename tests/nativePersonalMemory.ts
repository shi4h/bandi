import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import type {Profile} from '../desktop/admission'
import type {QuestionDriver} from '../desktop/providers/questions'
import type {Transport} from '../desktop/delivery'
import type {UsageCallbacks} from '../desktop/nativePersonalUsage'

const body='希望例子使用“灯塔”。\n只写两句。'
const question='虚构灯会有哪些安排？'

/** 文件在独立 Node 测试进程中加载。只给本文件的模块初始化提供原生构建常量，不启动客户端或读取设置。 */
async function runtime() {
  const flags={__WORKBENCH__:'questions',__CLI_SETTINGS__:true,__NATIVE_WINDOWS_CLI__:true}
  for(const key of Object.keys(flags))assert.equal(Object.hasOwn(globalThis,key),false)
  Object.assign(globalThis,flags)
  try {
    const mode=await import('../desktop/nativeMode')
    assert.equal(mode.nativeWindows,true)
    // 复用生产端的身份准入、实例代次和传输守卫。仅在实际问答端口改用内存应答。
    return {mode,...await import('../desktop/channel'),...await import('../desktop/records'),
      ...await import('../desktop/localProjects'),...await import('../desktop/providers/questions'),
      ...await import('../desktop/providers/registry'),...await import('../desktop/admission'),
      ...await import('../desktop/memoryInput'),...await import('../desktop/history')}
  } finally {
    for(const key of Object.keys(flags))Reflect.deleteProperty(globalThis,key)
  }
}

/** 每例创建独占新库，按 Windows 本机问答的同一入口订阅。t 只负责回收本次新目录。 */
async function fixture(t:TestContext,workspace?:{observe?:(callbacks:UsageCallbacks,emit:(text:string)=>void)=>void}) {
  const local=await runtime(),parent=realpathSync.native(tmpdir())
  const root=mkdtempSync(join(parent,'bandi-native-memory-'))
  // 旧版夹具与正式工作区使用各自独立的新库。两者共用原生端口与守卫，只有后者初始化实际用量记录。
  const records=new local.Records(root,workspace?{nativeWork:true,chatIsolation:true,initialize:local.initializeNativeHistory}:undefined)
  const providers=new local.ProviderInstances()
  const api=new local.Channel(records,local.questionProvider(providers,records))
  t.after(()=>{
    api.close()
    providers.close()
    records.db.close()
    // 不清理其他测试的根，也不跟随被替换过的根。
    assert.equal(realpathSync.native(root),root)
    assert.equal(dirname(root),parent)
    rmSync(root,{recursive:true})
  })
  records.projects=new local.LocalProjects(records.db,root)
  const {scopeId,chatId,botId,permission,skillRevision,chats}=records.locate()
  const instanceId='cli-Codex'
  const current:Profile={engine:'Codex',clientVersion:'虚构',model:'默认',profileRef:instanceId,scopeId,
    permissionRevision:String(permission),policyRevision:local.mode.nativePolicy,accountRef:'本机',toolsRevision:'text-1',
    isolatedContext:false,nativeMemory:false,threadReadOnly:false,turnReadOnly:false,hostActionsDisabled:true,nativeApprovalEnforced:false}
  // 只记录最后一道守卫通过的包。用异步握手留出撤销时点，不能只测试早于受理的预览检查。
  const packets:Parameters<Transport>[0][]=[]
  const evidence=new local.CliSelection(current,()=>true)
  const port:QuestionDriver={maxBytes:256000,excerpts:true,probe:()=>({
    current,evidence,recipient:'虚构本机客户端',notice:'本例不出站',
    async transport(packet,emit,_signal,canSend,callbacks) {
      await Promise.resolve()
      if(!canSend())throw Error('MODEL_FAILED')
      packets.push(structuredClone(packet))
      if(workspace) {
        assert.ok(callbacks)
        workspace.observe?.(callbacks,emit)
      } else assert.equal(callbacks,undefined)
      return {text:'虚构答复原文',citations:packet.excerpts.length?[1]:[]}
    }
  })}
  /** 模拟重扫后仍选同一款程序，保留同一底层证据对象，确保仅代次变化也能阻止旧确认。 */
  function register(driver=port) {
    providers.remove(scopeId,instanceId)
    providers.register({scopeId,instanceId,engine:'Codex',driverKind:'虚构',available:()=>true,ports:{question:driver}})
    providers.select(scopeId,instanceId,'question')
  }
  /** 用同名、同平台标识的完整合成四证替换本机选择。先证明旧门禁有效，再确认本机入口单独拒收。 */
  function replaceWithReport() {
    const profile={...current,isolatedContext:true,threadReadOnly:true,turnReadOnly:true,nativeApprovalEnforced:true}
    const verifiedAt=Date.now(),runId=randomUUID()
    const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>[id,{runId,result:'passed',evidenceRef:id}]))
    const report={profile,kind:'observed',verifiedAt,expiresAt:verifiedAt+60000,runId,checks}
    assert.ok(local.assessQuestion({scopeId,engine:'Codex',current:profile},report).allowed)
    register({...port,probe:target=>({...port.probe(target)!,current:profile,evidence:report})})
  }
  let view={scopeId,chatId,revision:0,viewId:randomUUID()}
  /** 按窗口协议提交 op，fields 只传真实页面字段。引用选框仅代入本例新建的虚构文件。 */
  function invoke(op:string,fields:object={},paths:string[]=[]) {
    const answer=api.handle({...view,op,requestId:randomUUID(),...fields},paths)
    if(answer.accepted!==undefined)view.revision=answer.accepted
    return answer
  }
  /** 用同一工作区切换当前聊天，每次换新访次，不复用历史核对号。 */
  function open(id:string) {
    view={scopeId,chatId:id,revision:records.locate({scopeId,chatId:id}).revision,viewId:randomUUID()}
    return invoke('view.subscribe')
  }
  /** 提交当前任职的本题核对，memory 缺省时严禁附带之前已确认的记忆。 */
  function check(memory?:{id:string;revision:number}) {
    return invoke('chat.check',{permission,skillRevision,...(memory?{memory}:{})})
  }
  assert.equal(open(chatId).memorySelection,undefined)
  local.enableNativePersonalSelection(records)
  assert.equal(open(chatId).memorySelection,undefined)
  records.personalDefault='Codex'
  register()
  assert.equal(open(chatId).memorySelection,true)
  // 用原生问答协议完成原题，从已完成回答按普通操作逐条提议并确认，不写造记忆记录。
  invoke('draft.save',{body:'虚构首题',engine:''})
  assert.ok(invoke('chat.send',{reviewId:check().review?.delivery?.id}).accepted)
  await setImmediate()
  const item=invoke('chat.history').history?.items[0]
  assert.ok(item&&item.state==='completed')
  /** 用户手写 text 后逐条人工决定，以返回的标识与修订供另一聊天显式选择。 */
  function confirm(text:string,attemptId=item!.attemptId) {
    const memory=invoke('memory.propose',{input:{attemptId,revision:0,botId,kind:'preference',body:text}}).memory
    assert.ok(memory)
    const input={id:memory.id,revision:memory.revision}
    assert.equal(invoke('memory.confirm',{input}).memory?.state,'confirmed')
    return input
  }
  const reference=confirm(body)
  confirm('未选入的另一项')
  const pathRef=confirm('虚构目录 Z:\\demo\\folder')
  open(chats[1].chatId)
  assert.ok(invoke('draft.save',{body:question,engine:''}).accepted)
  return {root,records,register,replaceWithReport,open,invoke,check,confirm,reference,pathRef,packets,chatId,scopeId,botId}
}

test('Windows 资料问答仅交付本次核对的一条记忆和手选片段，另一题与历史不复制原文',async t=>{
  const {root,invoke,check,reference,packets}=await fixture(t)
  assert.equal(invoke('chat.create').error,'SCOPE_DENIED')
  const file=join(root,'不外发的资料名.txt')
  writeFileSync(file,'灯会周二开始。\n\n未选段落。',{flag:'wx'})
  const source=invoke('source.pick',{},[file]).previews?.[0]
  assert.ok(source&&!source.error)
  assert.ok(invoke('source.replace',{items:[{id:source.id,location:'第 1 段'}]}).accepted)
  // 核对带原文、接收方和真实输入说明。未确认之前既不启动问答，也不透传其他条目。
  const preview=check(reference).review
  assert.ok(preview?.delivery?.cli)
  assert.deepEqual(preview.memory,{kind:'preference',body})
  assert.match(preview.checks.find(c=>c.id==='E02')!.reason,/一条已确认记忆/)
  assert.equal(packets.length,1)
  assert.ok(invoke('chat.send',{reviewId:preview.delivery.id}).accepted)
  await setImmediate()
  assert.equal(packets.length,2)
  assert.deepEqual(JSON.parse(packets[1].question),{question,memories:[{kind:'preference',body}]})
  assert.deepEqual(packets[1].excerpts,[{number:1,text:'灯会周二开始。'}])
  assert.doesNotMatch(JSON.stringify(packets[1]),/虚构答复原文|未选|不外发的资料名|attemptId|scopeId|project/)
  // 记忆是一次输入，不写入原题正文，也不会让本机选入状态续到下一题。
  const answer=invoke('chat.history').history?.items[0]
  assert.equal(answer?.question,question)
  assert.equal(answer?.state,'completed')
  assert.ok(invoke('draft.save',{body:'虚构新题',engine:''}).accepted)
  const next=check().review
  assert.equal(next?.memory,undefined)
  assert.ok(invoke('chat.send',{reviewId:next?.delivery?.id}).accepted)
  await setImmediate()
  assert.equal(packets[2].question,'虚构新题')
})

test('Windows 撤销后旧票及原标识均拒绝，再核对不降级为空选择',async t=>{
  const {invoke,check,reference,packets}=await fixture(t)
  const reviewId=check(reference).review!.delivery!.id
  assert.equal(invoke('memory.revoke',{input:reference}).memories?.length,2)
  assert.equal(invoke('chat.send',{reviewId}).error,'REQUEST_CONFLICT')
  // 失效提示保留当前原问题，不能代为重做一次无记忆的核对。
  const again=check(reference)
  assert.equal(again.review,undefined)
  assert.match(again.reason!,/记忆已失效/)
  assert.equal(again.snapshot?.draft.body,question)
  assert.equal(packets.length,1)
})

test('Windows 受理后、原生握手完成前撤销，临发守卫阻止交题且不补发',async t=>{
  const {invoke,check,reference,packets}=await fixture(t)
  const reviewId=check(reference).review!.delivery!.id
  assert.ok(invoke('chat.send',{reviewId}).accepted)
  assert.equal(invoke('memory.revoke',{input:reference}).memories?.length,2)
  // 此时已受理不可退回成未尝试；模拟接收端仍只收到建立夹具的第一题。
  await setImmediate()
  assert.equal(invoke('chat.history').history?.items[0].state,'failed')
  assert.equal(packets.length,1)
})

test('Windows 同名重扫、未选客户端、改任职和伪造路径不能带走本题记忆',async t=>{
  const {records,register,invoke,check,reference,pathRef,packets,scopeId,botId}=await fixture(t)
  assert.equal(check(pathRef).review,undefined)
  const reviewId=check(reference).review!.delivery!.id
  register()
  assert.equal(invoke('chat.send',{reviewId}).snapshot?.draft.body,question)
  // 默认值即使仍显示 Codex，缺少当前本人设置也不能把旧配置当作许可。
  records.personalDefault=undefined
  assert.equal(check(reference).review,undefined)
  records.personalDefault='Antigravity'
  assert.equal(check(reference).review,undefined)
  records.personalDefault='Codex'
  const next=check(reference).review!.delivery!.id
  records.db.prepare('UPDATE posts SET permission=permission+1 WHERE scope=? AND bot=?').run(scopeId,botId)
  assert.equal(invoke('chat.send',{reviewId:next}).accepted,undefined)
  assert.equal(invoke('memory.list',{botId}).memories?.length,0)
  assert.equal(packets.length,1)
})

test('Windows 本题记忆只认原生选择，同名实例的四证不能替代或触发降级发送',async t=>{
  const {invoke,check,reference,replaceWithReport,packets}=await fixture(t)
  const reviewId=check(reference).review!.delivery!.id
  replaceWithReport()
  assert.equal(invoke('chat.send',{reviewId}).snapshot?.draft.body,question)
  // 不能只拒旧票，新核对同样没有发送资格，服务不应产生第二份对话尝试。
  assert.equal(check(reference).review,undefined)
  assert.equal(invoke('chat.history').history?.items.length,0)
  assert.equal(packets.length,1)
})

test('Windows 同 Bot 的项目来源即使已经移除也不得带入个人题，项目页不能借个人授权',async t=>{
  const {records,root,open,chatId,scopeId,botId,invoke,check,confirm,reference,packets}=await fixture(t)
  const dir=join(root,'虚构灯会')
  mkdirSync(dir)
  writeFileSync(join(dir,'README.md'),'仅项目内可读。',{flag:'wx'})
  const projectId=records.projects!.add(scopeId,botId,dir)
  assert.equal(open(projectId).memorySelection,undefined)
  assert.ok(invoke('draft.save',{body:'概括虚构灯会。',engine:''}).accepted)
  assert.equal(check(reference).review,undefined)
  // 无记忆的项目题仍走原有流程，来源为同一个人范围和任职，专门排除只校验 Bot 的实现。
  assert.ok(invoke('chat.send',{reviewId:check().review!.delivery!.id}).accepted)
  await setImmediate()
  const item=invoke('chat.history').history!.items[0]
  assert.equal(item.state,'completed')
  const fromProject=confirm('仅项目内适用。',item.attemptId)
  open(chatId)
  assert.ok(invoke('draft.save',{body:question,engine:''}).accepted)
  assert.equal(check(fromProject).review,undefined)
  records.projects!.remove({scopeId,chatId:projectId})
  assert.equal(check(fromProject).review,undefined)
  assert.ok(check(reference).review?.delivery?.cli)
  assert.equal(packets.length,2)
})

test('工作区问答仅保存当前尝试的累计终值，迟报和同名其他对话不能改写',async t=>{
  let last:UsageCallbacks|undefined
  const {invoke,check,open,chatId,packets,records,reference}=await fixture(t,{observe(stats,emit) {
    stats.submitted()
    stats.started()
    emit('虚构')
    // 模拟累计通报和重复尾帧。不能把三次事件当作不同调用，不能以终稿覆盖先到的真实可见文字。
    stats.reportTokens(5)
    stats.reportTokens(12)
    stats.reportTokens(12)
    stats.ended('completed')
    last=stats
  }})
  assert.equal(invoke('chat.history').history?.items.length,0)
  const preview=check(reference).review
  assert.equal(records.db.prepare('SELECT count(*) n FROM native_personal_usage').get()?.n,1)
  assert.ok(invoke('chat.send',{reviewId:preview?.delivery?.id}).accepted)
  await setImmediate()
  last!.reportTokens(700)
  const item=invoke('chat.history').history!.items[0],usage=item.usage!
  assert.equal(usage.tokens,12)
  assert.equal(usage.packetBytes,Buffer.byteLength(JSON.stringify(packets[1])))
  assert.equal(usage.firstFromFinal,false)
  assert.ok([usage.firstMs,usage.submittedMs,usage.startedMs,usage.endedMs].every(v=>v!==null&&v>=0))
  // 重新订阅同一身份依然逐条核计，占用和回传不共享。回到第一题只可查到原始输入长度。
  const first=open(chatId).history!.items[0]
  assert.notEqual(first.attemptId,item.attemptId)
  assert.equal(first.usage?.packetBytes,Buffer.byteLength(JSON.stringify(packets[0])))
  assert.equal(records.db.prepare('SELECT count(*) n FROM native_personal_usage').get()?.n,2)
})

test('工作区终态后到的真实零与缺报、倒退、缺终态分开，终稿不会冒充流式首段',async t=>{
  let turn=0
  const {invoke,check,open,chatId,records}=await fixture(t,{observe(stats) {
    stats.submitted()
    stats.started()
    // ACP 可以先见终态再报精确计量。无终态只见阶段值，必须保留未知。
    if(turn===1||turn===2)stats.reportTokens(11)
    if(turn===1)stats.reportTokens(9)
    if(turn!==2)stats.ended('completed')
    if(turn===0)stats.reportTokens(0)
    turn++
  }})
  for(let i=0;i<3;i++) {
    if(i)assert.ok(invoke('draft.save',{body:question+i,engine:''}).accepted)
    assert.ok(invoke('chat.send',{reviewId:check().review!.delivery!.id}).accepted)
    await setImmediate()
    const item=invoke('chat.history').history!.items.at(-1)!
    assert.equal(item.usage?.tokens,null)
    assert.equal(item.usage?.firstFromFinal,true)
  }
  assert.equal(open(chatId).history!.items[0].usage?.tokens,0)
  assert.equal(records.db.prepare('SELECT count(*) n FROM native_personal_usage WHERE ended_ms IS NULL').get()?.n,1)
})

test('工作区个人偏好只在新题选中时可见，系统隔离对话连本地投影和原确认号也不可借用',async t=>{
  const {records,scopeId,invoke,open,packets,reference,check}=await fixture(t,{})
  const local=await runtime()
  const fresh=invoke('chat.create').createdChatId!
  const state=open(fresh)
  assert.equal(state.memorySelection,true)
  assert.equal(state.history?.items.length,0)
  assert.equal(state.snapshot?.draft.body,'')
  assert.ok(invoke('draft.save',{body:question,engine:''}).accepted)
  assert.equal(check().review?.memory,undefined)
  const picked=check(reference).review!
  assert.equal(picked.memory?.body,body)
  // 不能把同一个人已同意的普通范围扩大到需要系统隔离的聊天中，明确选中也不允许。
  const id=invoke('chat.create',{requireSystemIsolation:true}).createdChatId!
  assert.equal(open(id).memorySelection,undefined)
  assert.ok(invoke('draft.save',{body:question,engine:''}).accepted)
  assert.equal(invoke('chat.send',{reviewId:picked.delivery!.id}).accepted,undefined)
  assert.equal(check(reference).review,undefined)
  assert.throws(()=>local.memoryInput(records,{scopeId,chatId:id},[reference]),/CAPABILITY_UNVERIFIED/)
  assert.equal(invoke('chat.history').history?.items.length,0)
  assert.equal(packets.length,1)
})

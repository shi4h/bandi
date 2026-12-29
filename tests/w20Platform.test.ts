import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {lstatSync,mkdtempSync,realpathSync,renameSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {acceptQuestion} from '../desktop/accept'
import {assessQuestion,CliSelection,type Profile} from '../desktop/admission'
import {Channel} from '../desktop/channel'
import {prepareInput,type PreparedInput} from '../desktop/input'
import {questionProvider,type QuestionDriver} from '../desktop/providers/questions'
import {ProviderInstances} from '../desktop/providers/registry'
import {Records} from '../desktop/records'

const checks=['E01','E02','E03','E04'] as const
const body='请核对本次虚构选段'
const original='只选虚构第一段\n\n未选第二段'

/** 按本例个人范围和任职版本合成一批四项证据。报告与当前配置独立，便于模拟仅换一项或混入旧批次。 */
function report(scopeId:string,permission:number) {
  const current:Profile={engine:'Codex',scopeId,clientVersion:'虚构版本',profileRef:'虚构实例',accountRef:'不应公开的账号',
    model:'虚构模型',policyRevision:'1',toolsRevision:'1',permissionRevision:String(permission),isolatedContext:true,
    nativeMemory:false,threadReadOnly:true,turnReadOnly:true,nativeApprovalEnforced:true,hostActionsDisabled:true}
  const runId=randomUUID(),verifiedAt=Date.now()
  const items=Object.fromEntries(checks.map(id=>[id,{runId,result:'passed',evidenceRef:id}]))
  return {current,evidence:{kind:'observed',runId,verifiedAt,expiresAt:verifiedAt+60000,profile:{...current},checks:items}}
}

/** 新建独立个人库和本例文件位置，保留目录物理身份以限制清理范围。只重开本次新建的库。 */
function sandbox() {
  const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'bandi-w20-platform-'))
  const originalDir=lstatSync(dir,{bigint:true})
  const file=join(dir,'README.md'),moved=join(dir,'原虚构说明.md'),code=join(dir,'main.ts')
  /** 只回收已知普通文件。目录被替换或出现其他文件时保留现场，不递归清理。 */
  function cleanup() {
    const now=lstatSync(dir,{bigint:true})
    assert.ok(now.isDirectory()&&now.dev===originalDir.dev&&now.ino===originalDir.ino&&realpathSync.native(dir)===dir)
    for(const path of [file,moved,code,join(dir,'bandi-p1.sqlite')]){
      const info=lstatSync(path,{throwIfNoEntry:false})
      if(!info)continue
      assert.ok(info.isFile()&&info.nlink===1)
      unlinkSync(path)
    }
    rmdirSync(dir)
  }
  return {dir,file,moved,code,cleanup}
}

/** 只给本例新库登记内存端口，按需抛出约定错误。分别统计探测、受理和传输，防止错误回执掩盖越权调用。 */
function fixture(t:TestContext,error?:string) {
  const {dir,file,moved,code,cleanup}=sandbox()
  const records=new Records(dir),instances=new ProviderInstances()
  const {scopeId,chatId,revision,permission,skillRevision}=records.locate()
  const view={scopeId,chatId,revision,viewId:randomUUID()}
  const {current,evidence}=report(scopeId,permission)
  const counts={accepted:0,probes:0},calls:unknown[]=[]
  // 历史中转登录资料、外部命令与网络均不参与。只有真正到达合成端口的投递才记一次。
  const question:QuestionDriver={excerpts:true,maxBytes:4096,probe(){
    counts.probes++
    return {current,evidence,recipient:'本机合成',notice:'没有外发',async transport(packet) {
      calls.push(packet)
      if(error)throw Error(error)
      return {text:'已核对虚构选段',citations:[1]}
    }}
  }}
  const provider=questionProvider(instances,records)
  const api=new Channel(records,provider,undefined,()=>{counts.accepted++})
  t.after(()=>{
    api.close()
    instances.close()
    if(records.db.isOpen)records.db.close()
    cleanup()
  })
  // 同时挂一个能响应探测的虚构 Gemini 端口，不能因“实例不存在”而误判服务已阻断跨平台目标。
  for(const engine of ['Codex','Gemini']){
    const instanceId=engine==='Codex'?current.profileRef:'模拟另一引擎'
    instances.register({engine,scopeId,instanceId,driverKind:'test',ports:{question},available:()=>true})
    instances.select(scopeId,instanceId,'question')
  }
  writeFileSync(file,original)
  writeFileSync(code,'虚构源码内容')
  const [picked]=records.sources.pick([file])
  records.sources.replace(view,records.sources.prepare(view,[{id:picked.id,location:'第 1 段'}]))
  // 只预置本题的草稿与选段。核对、受理、错误和重连均走窗口同一服务，不直接写回执。
  records.db.prepare("UPDATE chats SET body=?,engine='Codex' WHERE id=?").run(body,chatId)
  const subscribe={...view,op:'view.subscribe',requestId:randomUUID()}
  assert.equal(api.handle(subscribe).snapshot?.draft.body,body)
  const check=()=>({...view,op:'chat.check',requestId:randomUUID(),permission,skillRevision})
  const send=(reviewId:string)=>({...view,op:'chat.send',requestId:randomUUID(),reviewId})
  return {api,records,dir,file,moved,code,provider,view,current,evidence,counts,calls,check,send,subscribe}
}

test('Windows 带本地项目前缀的普通聊天仍按原编号恢复，不读取目录或回落到主会话',t=>{
  const {records,api}=fixture(t)
  const {scopeId,chats}=records.locate()
  const {chatId}=chats[1]
  records.rememberView({scopeId,chatId})
  // 标题相似不能导致原聊天被隐藏、错误展示另一份草稿或取得项目问答能力。
  records.db.prepare("UPDATE chats SET title='本地项目 · 虚构',body='另一份虚构原稿' WHERE id=?").run(chatId)
  const result=api.handle({op:'workspace.open',requestId:randomUUID()})
  assert.equal(result.snapshot?.chatId,chatId)
  assert.equal(result.snapshot?.project,undefined)
  assert.equal(result.snapshot?.draft.body,'另一份虚构原稿')
  assert.equal(result.projectPaths,undefined)
})

type Fixture=ReturnType<typeof fixture>

/** 核查拒绝后的数据库、核对时计量与合成端口，保证本题原稿、引用和修订均未消费。 */
function untouched(h:Fixture) {
  const state=h.records.locate(h.view)
  assert.deepEqual([state.revision,state.draft.body,state.pending,h.records.sources.saved(h.view).length],[0,body,0,1])
  assert.equal(h.records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,0)
  assert.equal(h.records.db.prepare('SELECT count(*) n FROM receipts').get()?.n,0)
  assert.deepEqual([h.calls.length,h.counts.accepted],[0,0])
}

test('Windows 目录操作和非本平台目标均在服务端拒绝，普通资料仍不支持源码',t=>{
  const h=fixture(t),{api,records,view,dir,code}=h
  const initial=records.locate().chats
  const pick=t.mock.method(records.sources,'pick')
  for(const action of [
    {op:'project.add'},{op:'project.remove',projectId:randomUUID()},{op:'source.pick',project:true},
    ...['Gemini','development','review'].map(engine=>({op:'draft.save',body:'越权覆盖',engine}))
  ]){
    // 指定真实存在的虚构 README 目录，区分权限拒绝和偶然找不到文件。
    const requestId=randomUUID()
    assert.deepEqual(api.handle({...view,requestId,...action},[dir]),{requestId,error:'INVALID_REQUEST'})
  }
  assert.equal(pick.mock.callCount(),0)
  assert.deepEqual(records.locate().chats,initial)
  assert.ok(!records.db.prepare('PRAGMA database_list').all().some(row=>row.name==='local_projects'))
  const result=api.handle({...view,requestId:randomUUID(),op:'source.pick'},[code])
  assert.equal(result.previews?.[0].error,'不支持此格式')
  assert.doesNotMatch(JSON.stringify(result),/虚构源码内容/)
  untouched(h)
})

test('Windows 旧草稿的 Gemini、可解析角色及伪造项目快照均在读取选区前拒绝',t=>{
  const h=fixture(t),{records,view}=h
  const saved=t.mock.method(records.sources,'saved')
  // 角色确实可解析到已有 Codex，防止因模型为空或缺少实例而误过反例。
  records.personalRoles={development:{engine:'Codex',model:'dev-1'},review:{engine:'Codex',model:''}}
  const update=records.db.prepare('UPDATE chats SET engine=? WHERE id=?')
  for(const engine of ['Gemini','development','review']){
    update.run(engine,view.chatId)
    assert.throws(()=>prepareInput(records,view),/^Error: CAPABILITY_UNVERIFIED$/)
  }
  update.run('Codex',view.chatId)
  const state=records.locate(view)
  // 模拟服务读到带目录的异常状态。无须挂载项目库，亦不能先尝试枚举该目录再拒绝。
  const locate=t.mock.method(records,'locate',()=>({...state,project:{name:'虚构',path:h.dir,identity:'无效'}}))
  assert.throws(()=>prepareInput(records,view),/^Error: CAPABILITY_UNVERIFIED$/)
  locate.mock.restore()
  assert.equal(saved.mock.callCount(),0)
  untouched(h)
})

test('Windows 即使模拟本机分工也不能传入模型、角色、项目或 Gemini 探测已注册实例',t=>{
  const h=fixture(t),input=prepareInput(h.records,h.view)
  h.records.personalDefault='Codex'
  const extra:Partial<PreparedInput>[]=[{requestedModel:h.current.model},{questionRole:'general'},
    {questionRole:'development'},{questionRole:'review'},{engine:'Gemini'},
    {project:{name:'虚构',structure:['main.ts'],files:[{path:'main.ts',line:1,text:'虚构源码内容',partial:false}]}}]
  // 单独修改每一字段。即使命中当前模型名，也不能把本机特有的选择当作三方中转授权。
  // 这里刻意构造正常类型不允许的字段组合，验证运行时对逐个夹带的字段同样拒绝。
  for(const field of extra)assert.equal(h.provider({...input,...field} as PreparedInput),undefined)
  assert.equal(h.counts.probes,0)
  assert.ok(h.provider(input))
  assert.equal(h.counts.probes,1)
  untouched(h)
})

test('Windows 四证缺一、单项换批及 CLI 本机选择均不能代替同一次实测',t=>{
  const h=fixture(t),{current,evidence,view,api,check,records}=h
  const {scopeId,chatId,revision,permission,skillRevision}=check()
  const intent={scopeId,chatId,revision,permission,skillRevision,engine:current.engine,requestId:randomUUID()}
  const target={engine:current.engine,scopeId,current}
  assert.equal(assessQuestion(target,evidence).allowed,true)
  for(const id of checks){
    const saved=evidence.checks[id]
    delete evidence.checks[id]
    const result=api.handle(check())
    assert.equal(result.review?.delivery,undefined)
    assert.ok(result.review?.checks.some(item=>item.id===id&&!item.passed))
    // 提交时也要检查同批次。给其余三项有效证据，保留被换项的成功值，仅替换已签发的批次号。
    evidence.checks[id]={...saved,runId:randomUUID()}
    assert.equal(api.handle(check()).review?.delivery,undefined)
    assert.throws(()=>acceptQuestion(records,intent,target,evidence),/^Error: CAPABILITY_UNVERIFIED$/)
    evidence.checks[id]=saved
  }
  // 使用与独立客户端相同的策略标签和实例名，即使程序身份回调会通过也不能把选择直接换成四证。
  const profile={...current,policyRevision:'mac-cli-1',profileRef:'cli-Codex',isolatedContext:false,
    threadReadOnly:false,turnReadOnly:false,nativeApprovalEnforced:false}
  const probe=t.mock.fn(()=>true),selection=new CliSelection(profile,probe)
  const direct={...target,current:profile}
  assert.equal(assessQuestion(direct,selection).allowed,false)
  assert.throws(()=>acceptQuestion(records,intent,direct,selection),/^Error: CAPABILITY_UNVERIFIED$/)
  assert.equal(probe.mock.callCount(),0)
  assert.equal(records.locate(view).draft.engine,'Codex')
  untouched(h)
})

test('Windows 仅核对不受理，换证、夹带模型和同文换件均不得消费原稿',t=>{
  const h=fixture(t),{api,check,send,evidence,file,moved}=h
  const first=api.handle(check()).review!.delivery!
  assert.equal(first.cli,undefined)
  assert.deepEqual([h.counts.accepted,h.calls.length],[0,0])
  // 即使提交时指定与服务一致的模型也不接受。窗口只能返回同一视图本轮核对号。
  for(const extra of [{requestedModel:first.model},{model:first.model},{questionRole:'general'},{project:{}}]){
    assert.equal(api.handle({...check(),...extra}).error,'INVALID_REQUEST')
    assert.equal(api.handle({...send(first.id),...extra}).error,'INVALID_REQUEST')
  }
  const saved=evidence.checks.E03
  evidence.checks.E03={...saved,runId:randomUUID()}
  const refused=api.handle(send(first.id))
  assert.ok(refused.reason&&!refused.accepted)
  assert.equal(refused.snapshot?.draft.body,body)
  evidence.checks.E03=saved
  // 原件移走后同路径同字节的新文件仍要重新选择。不能按文字相等放行或偷偷引用旧原件。
  const second=api.handle(check()).review!.delivery!
  renameSync(file,moved)
  writeFileSync(file,original)
  const changed=api.handle(send(second.id))
  assert.match(changed.reason??'',/资料已变化/)
  assert.ok(changed.snapshot?.references[0].error)
  assert.equal(api.handle(send(second.id)).error,'REQUEST_CONFLICT')
  untouched(h)
})

/** 只重开本例刚关闭的虚构问答库。通过重连查原回执，再重放同一确认验证没有第二次领取或补发。 */
function reopen(h:Fixture,request:ReturnType<Fixture['send']>) {
  h.api.close()
  h.records.db.close()
  const records=new Records(h.dir),api=new Channel(records,()=>{throw Error('重连不得探测实例')})
  try {
    const result=api.handle({...h.subscribe,lookup:request.requestId})
    assert.equal(result.accepted,1)
    assert.equal(api.handle(request).accepted,1)
    // 计量以受理事务和原尝试为准，重连回执不得占新名额。
    assert.deepEqual([h.counts.accepted,h.calls.length],[1,1])
    assert.equal(records.db.prepare('SELECT count(*) n FROM attempts').get()?.n,1)
    assert.equal(records.db.prepare('SELECT calls FROM attempts').get()?.calls,1)
    return result
  } finally {api.close();records.db.close()}
}

test('Windows 通过本次四证后只投本人核对的选段，回执重开仍可查且只计一次',async t=>{
  const h=fixture(t)
  const result=h.api.handle(h.check())
  assert.deepEqual(result.review?.checks.map(item=>item.passed),[true,true,true,true])
  const request=h.send(result.review!.delivery!.id)
  assert.equal(h.api.handle(request).accepted,1)
  await tick()
  // 核对目标、文件名、路径与未选段落不得进入纯文本传输。
  const packet=h.calls[0] as Record<string,unknown>
  assert.deepEqual(Object.keys(packet).sort(),['excerpts','question','rule'])
  assert.equal(packet.question,body)
  assert.deepEqual(packet.excerpts,[{number:1,text:'只选虚构第一段'}])
  assert.doesNotMatch(JSON.stringify(packet),/README|未选第二段|不应公开的账号/)
  const replay=reopen(h,request)
  const item=replay.history!.items[0]
  assert.deepEqual([item.state,item.text,item.sources[0].location],['completed','已核对虚构选段','第 1 段'])
  assert.equal(replay.snapshot?.pending,0)
})

test('Windows 停止跟踪后迟到的完整回包也不能释放占用或覆盖待核实记录',async t=>{
  const h=fixture(t)
  const request=h.send(h.api.handle(h.check()).review!.delivery!.id)
  const sent=h.api.handle(request)
  assert.deepEqual([sent.history?.items[0].state,h.calls.length],['running',1])
  // 合成传输已被领取，但尚未处理 Promise 的回包。在同一轮事件中停止跟踪，随后让完整结果抵达。
  const attemptId=sent.history!.items[0].attemptId
  const stopped=h.api.handle({...h.view,revision:1,op:'chat.stopTracking',attemptId,requestId:randomUUID()})
  assert.equal(stopped.history?.items[0].state,'unknown')
  await tick()
  const replay=reopen(h,request)
  const item=replay.history!.items[0]
  assert.deepEqual([item.state,item.text,item.sources,replay.snapshot?.pending],['unknown','',[],1])
})

// Windows 只信任中转既有的明确失败码。本机 CLI 专属码或任意异常都继续占用，禁止用配置标签改写结论。
for(const code of ['CLI_AUTH','CLI_FORMAT','CLI_MODEL','CLI_START','虚构断管','MODEL_FAILED']){
  test('Windows 中转错误重开沿用原状态与计量 · '+code,async t=>{
    const h=fixture(t,code)
    const request=h.send(h.api.handle(h.check()).review!.delivery!.id)
    assert.equal(h.api.handle(request).accepted,1)
    await tick()
    const failed=code==='MODEL_FAILED'
    assert.equal(h.records.locate().pending,failed?0:1)
    if(!failed){
      // 模拟同名配置曾被写入本地记录，不能凭历史标签套用本机 CLI 对旧停止记录的豁免。
      h.records.db.exec("UPDATE chat_history SET profileRef='cli-Codex',policyRevision='mac-cli-1'")
    }
    const replay=reopen(h,request)
    assert.equal(replay.snapshot?.pending,failed?0:1)
    assert.equal(replay.history?.items[0].state,failed?'failed':'unknown')
    assert.equal(replay.history?.items[0].requestedModel,undefined)
    assert.ok(!JSON.stringify(replay).includes(code))
  })
}

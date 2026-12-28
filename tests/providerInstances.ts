import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate} from 'node:timers/promises'
import {Channel} from '../desktop/channel'
import {Records} from '../desktop/records'
import {prepareInput} from '../desktop/input'
import {textInput} from '../desktop/readonly'
import type {Engine} from '../desktop/admission'
import {questionProvider,type QuestionDriver} from '../desktop/providers/questions'
import {acpQuestions,collectAcp,openPersonalAcp} from '../desktop/providers/acp'
import {ProviderInstances} from '../desktop/providers/registry'
import {roleSettings} from '../shared/local'

/** 用同一个资料 Bot 和一份真实选区测试主服务读写。所有身份与回包均为本次内存样本。 */
function fixture(t:TestContext,engine:Engine='Codex') {
  const root=mkdtempSync(join(tmpdir(),'bandi-providers-')),records=new Records(root)
  const providers=new ProviderInstances(),api=new Channel(records,questionProvider(providers,records))
  t.after(()=>{api.close();providers.close();records.db.close();rmSync(root,{recursive:true,force:true})})
  const {scopeId,chatId,revision,permission,skillRevision}=records.locate()
  const view={scopeId,chatId,viewId:randomUUID(),revision}
  // 仅第一段被选中，路径和第二段均不得出现在传输里。
  const file=join(root,'不发送文件名.md')
  writeFileSync(file,'仅选本段\n\n未选内容')
  const [picked]=records.sources.pick([file])
  records.sources.replace(view,records.sources.prepare(view,[{id:picked.id,location:'第 1 段'}]))
  records.db.prepare("UPDATE chats SET body='请概括',engine=? WHERE id=?").run(engine,chatId)
  // 使用与实际页面相同的订阅、核对和确认，不手工登记已受理或已完成状态。
  api.handle({...view,op:'view.subscribe',requestId:randomUUID()})
  const check=()=>api.handle({...view,op:'chat.check',requestId:randomUUID(),permission,skillRevision})
  const send=(reviewId:string)=>api.handle({...view,op:'chat.send',requestId:randomUUID(),reviewId})
  const read=()=>api.handle({...view,revision:1,op:'chat.history',requestId:randomUUID()}).history!.items[0]
  return {scopeId,engine,providers,records,check,send,read,permission}
}

type Fixture=ReturnType<typeof fixture>

/** 每个实例独立签发一次合成证据，试验不同账号、工具或配置不能拿别人的通过项。 */
function sample(h:Fixture,instanceId:string) {
  const {scopeId,engine,permission}=h
  const current={scopeId,engine,profileRef:instanceId,accountRef:'隐私-'+instanceId,permissionRevision:String(permission),
    clientVersion:'1',model:'本地模型',policyRevision:'1',toolsRevision:'1',isolatedContext:true,nativeMemory:false,
    threadReadOnly:true,turnReadOnly:true,hostActionsDisabled:true,nativeApprovalEnforced:true}
  const runId=randomUUID(),verifiedAt=Date.now()
  const checks=Object.fromEntries(['E01','E02','E03','E04'].map(id=>[id,{result:'passed',runId,evidenceRef:id}]))
  const evidence={kind:'observed',runId,verifiedAt,expiresAt:verifiedAt+60000,profile:{...current},checks}
  const info={current,evidence,recipient:'接收方 '+instanceId,notice:'本机合成'}
  const calls:unknown[]=[]
  // 被动核对应拿不到选区和题目。实际投递仅收可传输的纯文本投影。
  const question:QuestionDriver={excerpts:true,maxBytes:4096,probe(target) {
    assert.deepEqual(target,{scopeId,engine,permission})
    return {...info,async transport(packet) {
      calls.push(packet)
      return {text:instanceId,citations:[1]}
    }}
  }}
  const config={scopeId,engine,instanceId,driverKind:'test',available:()=>true,ports:{question}}
  return {config,info,calls,select:()=>h.providers.select(scopeId,instanceId,'question')}
}

test('同一 Bot 选择同驱动下两个账号，未选、切走切回、重装同名实例都不能沿用确认',async t=>{
  const h=fixture(t),a=sample(h,'甲'),b=sample(h,'乙')
  const {providers,scopeId}=h
  providers.register(a.config)
  providers.register(b.config)
  assert.throws(()=>providers.register(a.config))
  assert.equal(h.check().review?.delivery,undefined)
  a.select()
  const original=h.check().review!.delivery!
  b.select()
  a.select()
  assert.equal(h.send(original.id).snapshot?.draft.body,'请概括')
  // 即使原配置和批次未变，重装也必须重新核对，不能隐式重新投递。
  const second=h.check().review!.delivery!
  providers.remove(scopeId,'甲')
  providers.register(a.config)
  a.select()
  assert.equal(h.send(second.id).accepted,undefined)
  b.select()
  const chosen=h.check().review!.delivery!
  assert.equal(chosen.recipient,'接收方 乙')
  assert.doesNotMatch(JSON.stringify(chosen),/隐私|generation/)
  assert.equal(h.send(chosen.id).accepted,1)
  await setImmediate()
  // 正文、服务端配置和调用次数三者均应归乙，历史不写入私有账号。
  assert.equal(h.read().text,'乙')
  assert.equal(h.records.db.prepare('SELECT profileRef FROM chat_history').get()?.profileRef,'乙')
  assert.equal(a.calls.length,0)
  assert.equal(b.calls.length,1)
  assert.doesNotMatch(JSON.stringify(b.calls),/未选内容|不发送文件名|scopeId|botId/)
})

test('未核实范围、材料能力、容量或配置时不占调用，没有隐式回退',t=>{
  const h=fixture(t),{scopeId,providers}=h,a=sample(h,'甲'),b=sample(h,'乙')
  providers.register(b.config)
  providers.register({...a.config,scopeId:'另一项目'})
  providers.select('另一项目','甲','question')
  assert.equal(h.check().review?.delivery,undefined)
  // 有可用的乙也不自动切换。范围复用同一名称时只查当前作用域。
  for (const config of [{excerpts:false},{maxBytes:2},{probe:()=>undefined},{probe:b.config.ports.question.probe}]) {
    providers.register({...a.config,ports:{question:{...a.config.ports.question,...config}}})
    a.select()
    assert.equal(h.check().review?.delivery,undefined)
    assert.throws(()=>providers.select(scopeId,'甲','review'))
    providers.remove(scopeId,'甲')
  }
  b.select()
  b.info.current.nativeMemory=true
  assert.ok(h.check().review?.checks.some(row=>!row.passed&&row.id==='E03'))
  assert.equal(h.records.db.prepare('SELECT count(*) AS n FROM attempts').get()?.n,0)
  assert.deepEqual(b.calls,[])
})

test('撤销能力仅停止原实例，迟到的成功不得改写未知或占用其他实例',async t=>{
  const h=fixture(t),{providers,scopeId}=h,a=sample(h,'甲'),b=sample(h,'乙')
  let signal:AbortSignal|undefined,finish!:()=>void
  const waiting=new Promise<void>(resolve=>{finish=resolve})
  const question:QuestionDriver={maxBytes:4096,excerpts:true,probe:()=>({...a.info,async transport(_,emit,stop){
    signal=stop
    await waiting
    emit('迟到')
    return {text:'迟到',citations:[1]}
  }})}
  providers.register({...a.config,ports:{question}})
  providers.register(b.config)
  a.select()
  assert.equal(h.send(h.check().review!.delivery!.id).accepted,1)
  assert.equal(providers.resolve(h,'question'),undefined)
  b.select()
  assert.ok(providers.resolve(h,'question'))
  // 切换不取消已受理请求，移除才撤销原实例，不能把迟到结果发给新账号。
  assert.equal(signal?.aborted,false)
  providers.remove(scopeId,'甲')
  assert.equal(signal?.aborted,true)
  finish()
  await setImmediate()
  assert.equal(h.read().state,'unknown')
  assert.equal(h.read().text,'')
  assert.equal(providers.list(scopeId)[0].busy,false)
  assert.equal(b.calls.length,0)
})

/** 通用 ACP 的一轮合成标准帧。刻意把模式放在分组选项，检查从 One 引入的解析与模型核对。 */
function frames() {
  const response=(id:number,result:object)=>({jsonrpc:'2.0',id,result})
  const configOptions=['mode','model'].map((category,i)=>{
    const value=i?'本地模型':'read'
    return {type:'select',category,currentValue:value,options:[{options:[{value,name:value}]}]}
  })
  const update={sessionUpdate:'agent_message_chunk',content:{type:'text',text:JSON.stringify({text:'已核对',citations:[1]})}}
  return [
    response(1,{protocolVersion:1,agentInfo:{name:'本地对端',version:'1'},agentCapabilities:{}}),
    response(2,{sessionId:'session',configOptions}),
    {jsonrpc:'2.0',method:'session/update',params:{sessionId:'session',update}},
    response(3,{stopReason:'end_turn'})
  ]
}

test('Mac 本机主会话使用通用助手，资料整理只用于直接联系，切走后主会话仍可引用选段',t=>{
  const {records}=fixture(t)
  records.personalDefault='Codex'
  const main=records.locate()
  const contact={scopeId:main.scopeId,chatId:main.chats[1].chatId}
  records.db.prepare("UPDATE chats SET body='请概括' WHERE id=?").run(contact.chatId)
  const bot=textInput(prepareInput(records,contact))
  assert.match(bot.rule,/仅根据本次问题和所选资料/)
  const question=textInput(prepareInput(records,main))
  assert.match(question.rule,/通用助手/)
  assert.deepEqual(question.excerpts,[{number:1,text:'仅选本段'}])
  records.sources.replace(main,[])
  const plain=textInput(prepareInput(records,records.locate()))
  assert.match(plain.rule,/通用助手/)
  assert.doesNotMatch(plain.rule,/资料|引用/)
})

test('Mac 按用途解析本题模型，更换设置后重新核对，普通联系人无法借用分工',t=>{
  const {records}=fixture(t)
  records.personalDefault='Codex'
  const roles=roleSettings.parse({development:{engine:'Codex',model:'dev-1'},review:{engine:'Gemini',model:'audit-2'}})
  records.personalRoles=roles
  const main=records.locate()
  const set=records.db.prepare("UPDATE chats SET body='请查看代码',engine=? WHERE id=?")
  set.run('development',main.chatId)
  const dev=prepareInput(records,main)
  assert.deepEqual([dev.engine,dev.requestedModel],['Codex','dev-1'])
  assert.match(textInput(dev).rule,/主力开发/)
  set.run('review',main.chatId)
  const review=prepareInput(records,main)
  assert.deepEqual([review.engine,review.requestedModel],['Gemini','audit-2'])
  assert.match(textInput(review).rule,/代码审核/)
  roles.review={engine:'',model:''}
  assert.equal(prepareInput(records,main).engine,'Codex')
  set.run('review',main.chats[1].chatId)
  assert.throws(()=>prepareInput(records,{scopeId:main.scopeId,chatId:main.chats[1].chatId}),/CAPABILITY_UNVERIFIED/)
  for(const model of ['--model','id with spaces','../config','https://host/path'])
    assert.equal(roleSettings.safeParse({...roles,review:{engine:'Gemini',model}}).success,false)
})

test('ACP 模型配置绑定会话，切换回执中的选项不同则中断',async()=>{
  const option={category:'model',id:'model',type:'select',currentValue:'default'}
  for(const currentValue of ['audit-2','other']) {
    const rows=[
      {jsonrpc:'2.0',id:1,result:{protocolVersion:1,agentInfo:{name:'test',version:'1'},agentCapabilities:{}}},
      {jsonrpc:'2.0',id:2,result:{sessionId:'new',configOptions:[option]}},
      {jsonrpc:'2.0',id:5,result:{configOptions:[{...option,currentValue}]}}
    ]
    const sent:object[]=[]
    const pipe={cwd:'独立目录',send:(row:object)=>sent.push(row),receive:async()=>rows.shift(),close:()=>{}}
    const opening=openPersonalAcp(pipe,'test','1','audit-2')
    if(currentValue==='audit-2')assert.equal(await opening,'new')
    else await assert.rejects(opening,/CLI_MODEL/)
    assert.deepEqual(sent[2],{jsonrpc:'2.0',id:5,method:'session/set_config_option',params:{sessionId:'new',configId:'model',value:'audit-2'}})
  }
})

test('Mac Gemini 在确认计划模式时可收到命令列表和模式提示，只有本题正文进入结果',async()=>{
  const rows:unknown[]=[
    {jsonrpc:'2.0',id:1,result:{protocolVersion:1,agentInfo:{name:'gemini-cli',version:'0.73.0'},agentCapabilities:{}}},
    {jsonrpc:'2.0',id:2,result:{sessionId:'new',modes:{currentModeId:'default',availableModes:[{id:'plan',name:'Plan'}]}}},
    {jsonrpc:'2.0',method:'session/update',params:{sessionId:'new',update:{sessionUpdate:'available_commands_update'}}},
    {jsonrpc:'2.0',method:'session/update',params:{sessionId:'new',update:{sessionUpdate:'agent_message_chunk',
      content:{type:'text',text:'[MODE_UPDATE] plan'}}}},
    {jsonrpc:'2.0',id:4,result:{}},
    {jsonrpc:'2.0',method:'session/update',params:{sessionId:'new',update:{sessionUpdate:'agent_thought_chunk',
      content:{type:'text',text:'内部思考'}}}},
    {jsonrpc:'2.0',method:'session/update',params:{sessionId:'new',update:{sessionUpdate:'agent_message_chunk',
      content:{type:'text',text:'虚构'}}}},
    {jsonrpc:'2.0',method:'session/update',params:{sessionId:'new',update:{sessionUpdate:'agent_message_chunk',
      content:{type:'text',text:'答复'}}}},
    {jsonrpc:'2.0',method:'session/update',params:{sessionId:'new',update:{sessionUpdate:'usage_update'}}},
    {jsonrpc:'2.0',id:3,result:{stopReason:'end_turn'}}
  ]
  const sent:object[]=[]
  const pipe={cwd:'独立目录',send:(row:object)=>sent.push(row),receive:async()=>rows.shift(),close:()=>{}}
  const session=await openPersonalAcp(pipe,'gemini-cli','0.73.0')
  assert.deepEqual(sent[2],{jsonrpc:'2.0',id:4,method:'session/set_mode',params:{sessionId:'new',modeId:'plan'}})
  const signal=new AbortController().signal
  const previews:string[]=[]
  assert.equal(await collectAcp(pipe,session,signal,true,body=>previews.push(body)),'虚构答复')
  assert.deepEqual(previews,['虚构','虚构答复'])
  for(const extra of [{sessionId:'other'},{sessionId:'new',id:5}]) {
    const {sessionId,...other}=extra
    rows.push({jsonrpc:'2.0',method:'session/update',...other,params:{sessionId,update:{sessionUpdate:'usage_update'}}},
      {jsonrpc:'2.0',id:3,result:{stopReason:'end_turn'}})
    await assert.rejects(collectAcp(pipe,session,signal,true))
    rows.length=0
  }
})

/** 接入同一份班底发送通道，模拟对端只实现帧读写，不读取环境或启动客户端。 */
function acp(h:Fixture,replies:unknown[],modeId='read') {
  const {config,info,select}=sample(h,'独立配置')
  const sent:object[]=[]
  let closed=0
  const question=acpQuestions({agentName:'本地对端',modeId,maxBytes:4096,excerpts:true,inspect:()=>info,
    connect:async()=>({cwd:'空临时目录',send:row=>sent.push(row),receive:async()=>replies.shift(),close:()=>{closed++}})})
  h.providers.register({...config,driverKind:'acp',ports:{question}})
  select()
  return {sent,closed:()=>closed,info}
}

test('本次覆盖 Antigravity，经标准 ACP 新建会话并只收正文与原选区引用',async t=>{
  const h=fixture(t,'Antigravity'),peer=acp(h,frames())
  const review=h.check().review!
  assert.equal(review.engine,'Antigravity')
  assert.equal(peer.sent.length,0)
  assert.equal(h.send(review.delivery!.id).accepted,1)
  await setImmediate()
  assert.equal(h.read().state,'completed')
  assert.equal(h.read().sources[0].location,'第 1 段')
  assert.deepEqual(peer.sent.map(frame=>(frame as {method:string}).method),['initialize','session/new','session/prompt'])
  assert.doesNotMatch(JSON.stringify(peer.sent),/隐私|未选内容|不发送文件名|scopeId|botId/)
  assert.match(JSON.stringify(peer.sent[2]),/仅选本段/)
  assert.equal(peer.closed(),1)
})

for (const fault of ['模式','模型','工具','异会话','失联','中途撤权','任职变化']) {
  test('ACP 拒绝'+fault+'，保留原尝试且不重发',async t=>{
    const h=fixture(t,'Antigravity'),rows:unknown[]=frames()
    if (fault==='工具') rows[2]={jsonrpc:'2.0',id:4,method:'fs/read_text_file',params:{}}
    if (fault==='异会话') rows[2]=JSON.parse(JSON.stringify(rows[2]).replace('"session"','"other"'))
    if (fault==='失联') rows.pop()
    if (fault==='模型') rows[1]=JSON.parse(JSON.stringify(rows[1]).replaceAll('本地模型','另一目标'))
    const peer=acp(h,rows,fault==='模式'?'未验证模式':'read')
    assert.equal(h.send(h.check().review!.delivery!.id).accepted,1)
    // 模式、模型或授权不符时在发送正文前终止。投递后出现异常不得推测费用或自动释放占用。
    if (fault==='中途撤权') peer.info.evidence.expiresAt=1
    if (fault==='任职变化') h.records.db.exec('UPDATE posts SET permission=permission+1')
    await setImmediate()
    assert.equal(peer.sent.length,['模式','模型','中途撤权','任职变化'].includes(fault)?2:3)
    assert.equal(peer.closed(),1)
    // 换任后旧答复不可见，直接核对本次隔离库的原尝试。
    assert.equal(h.records.db.prepare('SELECT state FROM attempts').get()?.state,'unknown')
  })
}

import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {reviewNativeProject} from '../desktop/nativeReview'
import {directory} from '../desktop/projectIndex'
import {collectAcp,type AcpConnection} from '../desktop/providers/acp'
import type {AgentRun} from '../desktop/providers/projectAgent'
import type {Step} from '../shared/agent'

type Send=NonNullable<Parameters<typeof reviewNativeProject>[3]>
const question='只核对 app.ts'
const response='[PASS]\n依据为原件第一行。'

/** 同 providerInstances 的离线管道，仅接收本例 rows 中的预置帧。读空即失联，禁止接收方另发请求或借用真实客户端。 */
function channel(rows:unknown[],reportTokens?:AcpConnection['reportTokens']):AcpConnection {
  return {cwd:'虚构空目录',send:()=>assert.fail('本例不得另行发题'),close:()=>{},reportTokens,receive:async()=>{
    if(!rows.length)throw Error('OUTCOME_UNKNOWN')
    return rows.shift()
  }}
}

/** 为同一独立会话构造正文或元信息通知，sessionId 可指定其他会话，确认外来计量也会阻断本轮。 */
function update(update:object,sessionId='new') {
  return {jsonrpc:'2.0',method:'session/update',params:{sessionId,update}}
}

/** 拆分通过标记与理由。中途已收到通过字样不等于终态签收，正文归属仍须由 collectAcp 校验。 */
function chunk(text:string,sessionId='new') {
  return update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}},sessionId)
}

/** 本例请求号固定为三。用量来自本题终态，usage_update 刻意采用另一数字模拟上下文占用。 */
function end(usage?:unknown) {
  return {jsonrpc:'2.0',id:3,result:{stopReason:'end_turn',usage}}
}

/** 每题创建独立无仓项目和无效客户端标识。仅记录相对路径步骤、终值及用量，任何会话、工具或审批回调均应拒绝。 */
function fixture(t:TestContext) {
  const parent=realpathSync.native(tmpdir()),path=mkdtempSync(join(parent,'bandi-native-review-'))
  const root=directory(path),source=join(path,'app.ts'),controller=new AbortController()
  writeFileSync(source,'虚构原件\n')
  writeFileSync(join(path,'README.md'),'本题范围以外的说明')
  t.after(()=>{
    // 原件置换只发生在这个新建项目中；不跟随重定向，也不能回收其他目录。
    assert.equal(dirname(path),parent)
    assert.equal(directory(path).identity,root.identity)
    rmSync(path,{recursive:true,force:true})
  })
  const output:string[]=[],steps:Step[]=[],tokens:number[]=[]
  let allowed=true
  const forbidden=()=>assert.fail('独立文字审核禁止进入原项目工具或历史会话')
  const run:AgentRun={client:{engine:'Antigravity',file:'',version:'离线',env:{},current:()=>true},
    cwd:path,prompt:question+'\n虚构开发回报',permission:'read',mcp:false,model:'虚构审核模型',
    signal:controller.signal,valid:()=>allowed,text:text=>output.push(text),step:step=>steps.push(step),
    tokens:count=>tokens.push(count),ask:forbidden,diff:forbidden,sessionReady:forbidden}
  return {root,run,source,output,steps,tokens,controller,revoke:()=>{allowed=false}}
}

type Hooks={handshake?:()=>void;received?:()=>void;error?:string}

/** hooks 可在握手后或响应到达时改变授权与原件。区分进入握手、通过守卫、实际投题和终值展示，拒绝重试。 */
function review(t:TestContext,hooks:Hooks={}) {
  const h=fixture(t),packets:Parameters<Send>[0]['packet'][]=[],guards:boolean[]=[],previews:string[]=[]
  let started=0
  const send:Send=async input=>{
    started++
    hooks.handshake?.()
    // 与问答宿主的最后一道投递检查顺序相同，先重核本批资料，再核停止、身份及权限。
    const ready=await input.beforeSend?.()
    guards.push(ready===true)
    if(!ready||!input.canSend()||!input.client.current()||input.signal.aborted)throw Error('MODEL_FAILED')
    packets.push(input.packet)
    if(hooks.error)throw Error(hooks.error)
    // 两段可见正文经过真实 ACP 收束器。预览实际命中才有资格断言项目审核不展示中途标记。
    const frames=[chunk('[PASS]'),update({sessionUpdate:'usage_update',used:803}),chunk('\n依据为原件第一行。'),end({totalTokens:37})]
    const text=await collectAcp(channel(frames,input.reportTokens),'new',input.signal,true,body=>{
      previews.push(body)
      input.emit(body)
    })
    hooks.received?.()
    return {text,citations:[]}
  }
  return {...h,packets,guards,previews,started:()=>started,start:()=>reviewNativeProject(h.run,h.root,question,send)}
}

test('独立审核仅交一次所选原件，先收真实解析的两次预览，最终步骤不含目录、未选资料或私有标记',async t=>{
  const h=review(t,{received:()=>assert.deepEqual(h.output,[])})
  await h.start()
  assert.equal(h.started(),1)
  assert.deepEqual(h.guards,[true])
  assert.equal(h.packets.length,1)
  // 明确核实完整的问题结构，目录绝对位置及未点名的说明不可能通过额外字段附送。
  const [packet]=h.packets
  assert.deepEqual(Object.keys(packet).sort(),['excerpts','question','rule'])
  assert.deepEqual(packet.excerpts,[])
  assert.match(packet.rule,/绝不使用工具/)
  assert.ok(!packet.rule.includes(h.root.path))
  assert.deepEqual(JSON.parse(packet.question),{要求及前段回报:h.run.prompt,本次核对:{
    files:[{path:'app.ts',line:1,text:'虚构原件\n',partial:false}],git:false,changes:[]}})
  // 回执只展示文件相对名，预览未写进任务历史，用量也仅采信这一次成功终态。
  assert.deepEqual(h.steps,[{id:'review-materials',state:'done',title:'班底只读核对材料',detail:'app.ts'}])
  assert.deepEqual(h.previews,['[PASS]',response])
  assert.deepEqual(h.output,[response])
  assert.deepEqual(h.tokens,[37])
})

test('不允许越权、改引擎、借原会话、换项目、已停止或含敏感报告进入握手',async t=>{
  const h=review(t),original={...h.run}
  for(const invalid of [{permission:'edit'},{permission:'ask'},{manager:true},{mcp:true},{session:'旧会话'},
    {client:{...original.client,engine:'Codex'}},{cwd:'另一个项目'},{valid:()=>false}]) {
    Object.assign(h.run,original,{session:undefined,manager:false},invalid)
    await assert.rejects(h.start(),/^Error: 当前项目或审核授权已变化，已停止。$/)
  }
  // 路径和敏感文字只能得到固定拒绝提示，不能进入材料、任务步骤或异常文本。
  for(const prompt of ['回报 '+h.root.path,'api_key=本例虚构占位']) {
    Object.assign(h.run,original,{manager:false,session:undefined,prompt})
    await assert.rejects(h.start(),/^Error: 本次要求或回报中含有待确认的路径或敏感字段，未发送给审核方。$/)
  }
  h.controller.abort()
  await assert.rejects(h.start(),/授权已变化/)
  assert.equal(h.started(),0)
  assert.deepEqual([h.packets,h.steps,h.output,h.tokens],[[],[],[],[]])
})

test('材料准备期间撤权不能进入握手，握手后撤权、停止或同字节替换原件不能投题',async t=>{
  const early=review(t)
  const pending=early.start()
  early.revoke()
  await assert.rejects(pending,/材料准备期间项目或审核授权已变化/)
  assert.equal(early.started(),0)
  for(const mode of ['撤权','停止','替换']) {
    const h=review(t,{handshake:()=>{
      if(mode==='撤权')h.revoke()
      else if(mode==='停止')h.controller.abort()
      else {
        renameSync(h.source,h.source+'旧')
        writeFileSync(h.source,'虚构原件\n')
      }
    }})
    await assert.rejects(h.start(),mode==='替换'?/投递前原件或差异已变化/:/本次不会自动重发/)
    assert.equal(h.started(),1)
    assert.deepEqual(h.guards,[false])
    assert.deepEqual([h.packets,h.output,h.tokens],[[],[],[]])
  }
})

test('投题后原件、授权或停止状态变化，只保留原始终态用量，不能向任务签收正文或补发',async t=>{
  for(const mode of ['撤权','停止','改动']) {
    const h=review(t,{received:()=>{
      if(mode==='撤权')h.revoke()
      else if(mode==='停止')h.controller.abort()
      else writeFileSync(h.source,'新的虚构内容\n')
    }})
    await assert.rejects(h.start(),/^Error: 审核期间原件或授权已变化，结论待核实。$/)
    assert.equal(h.started(),1)
    assert.equal(h.packets.length,1)
    assert.deepEqual(h.tokens,[37])
    assert.deepEqual(h.output,[])
  }
})

test('客户端失联只返回固定提示，不泄露原错误，不使用另一个会话再收一次',async t=>{
  const h=review(t,{error:'示例错误含虚构位置或报告原文'})
  await assert.rejects(h.start(),/^Error: 独立审核未取得可核实的答复，请检查客户端状态。本次不会自动重发。$/)
  assert.equal(h.started(),1)
  assert.equal(h.packets.length,1)
  assert.deepEqual([h.output,h.tokens],[[],[]])
})

test('ACP 成功终态只取本次非负整数总量，缺项、异常和上下文占用一律不推算',async()=>{
  for(const totalTokens of [0,41,undefined,null,-1,1.5,'41',Number.MAX_SAFE_INTEGER+1]) {
    const tokens:number[]=[],signal=new AbortController().signal
    const completed=end(totalTokens===undefined?undefined:{totalTokens,inputTokens:12})
    // 对照隐含管道归属与显式同号，防止拒绝外会话时连同本会话的有效计量一起丢弃。
    const final=totalTokens===41?{...completed,result:{...completed.result,sessionId:'new'}}:completed
    const pipe=channel([update({sessionUpdate:'usage_update',used:999,totalTokens:999}),chunk(response),final],count=>tokens.push(count))
    assert.equal(await collectAcp(pipe,'new',signal,true),response)
    assert.deepEqual(tokens,totalTokens===0||totalTokens===41?[totalTokens]:[])
  }
})

test('ACP 错误、错号、外会话、异常结束与断管都不能把已见的数字算作终态用量',async()=>{
  const completed=end({totalTokens:37})
  for(const tail of [[],[{...completed,id:4}],[{jsonrpc:'2.0',id:3,error:{code:-1,message:'虚构故障'}}],
    [{...completed,result:{...completed.result,stopReason:'cancelled'}}],[chunk('外来内容','other'),completed],
    [{...completed,result:{...completed.result,sessionId:'other'}}],
    [update({sessionUpdate:'usage_update',used:55},'other'),completed]]) {
    const tokens:number[]=[],signal=new AbortController().signal
    const pipe=channel([chunk('[PASS]'),update({sessionUpdate:'usage_update',used:999}),...tail],count=>tokens.push(count))
    await assert.rejects(collectAcp(pipe,'new',signal,true))
    assert.deepEqual(tokens,[])
  }
})

test('ACP 等待终态时中止，即使同号成功帧随后到达也不能签收计量',async()=>{
  const controller=new AbortController(),tokens:number[]=[]
  const pipe=channel([chunk('[PASS]'),end({totalTokens:37})],count=>tokens.push(count))
  // 在第一段正文回调里停止，下一次读取会取得合法终态，必须先检查本题停止信号。
  await assert.rejects(collectAcp(pipe,'new',controller.signal,true,()=>controller.abort()),{name:'AbortError'})
  assert.deepEqual(tokens,[])
})

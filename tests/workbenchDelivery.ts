import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {TaskReport} from '../src/TaskReport'
import assert from 'node:assert/strict'
import cp,{execFileSync} from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {setImmediate as tick} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import {fingerprint} from '../desktop/queueRecords'
import {projectTurn,type AgentRun} from '../desktop/providers/projectAgent'
import {peer} from './providerPeer'
import type {EditionView,EditionDecision} from '../shared/workbenchDelivery'
import {defaultPolicy,type AgentCommand,type AgentStart} from '../shared/agent'

const plan={goal:'修订导出模板',logic:'输出列保持固定顺序',scope:'export.ts',acceptance:'房间为空仍保留电话列'}

/** 仅替换 ACP 进程，保留正式只读审批、工具更新和同会话终态。 */
type ReadEvents=(port:ReturnType<typeof peer>)=>string|void
async function reviewTurn(t:TestContext,run:AgentRun,events:ReadEvents) {
  const port=peer('Antigravity',run.cwd,'auto')
  const probe=t.mock.method(cp,'spawn',()=>port.child)
  syncBuiltinESMExports()
  try {
    const result=projectTurn(run).catch(error=>error)
    await tick()
    const text=events(port)??'[PASS]\n已核对电话列位置'
    await tick()
    port.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}})
    port.end('end_turn')
    const failure=await result
    if(failure)throw failure
  } finally {probe.mock.restore();syncBuiltinESMExports()}
}

/** 沿用 planFlow 和 quickUx 的主会话、临时库与重开边界。只有客户端用合成回执。 */
function fixture(t:TestContext,options:{
  peer?:boolean|'only'|'previous'|'long'|'echo'|'duplicate'|'split'
  opinion?:string
  beforeTest?:(run:AgentRun)=>void
  acceptance?:string;incomplete?:boolean;testFailure?:string;
  suffix?:string;readEvents?:ReadEvents
  scope?:string;added?:string[];fixColumn?:boolean;fixExport?:boolean;
  otherFile?:boolean;incremental?:boolean;native?:'paired'|'changed'|'progress'|'only'|'conflict';reuse?:boolean;alias?:boolean;badTest?:boolean;
  changeScript?:boolean;omit?:number;omitReview?:number;noDiff?:boolean;noCommand?:boolean;review?:string;duringReview?:()=>void
}={}) {
  const dir=mkdtempSync(join(tmpdir(),'d34-'))
  const root=join(dir,'demo')
  mkdirSync(root)
  const git=(...args:string[])=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:root,encoding:'utf8',
    env:{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',
      GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'test@example.invalid'}})
  const write=(text:string)=>writeFileSync(join(root,'export.ts'),text+'\n'+(options.suffix??''))
  git('init','-q','--template=','-b','dev')
  write('base')
  writeFileSync(join(root,'export.test.js'),'// 合成测试入口')
  git('add','export.test.js')
  git('add','export.ts')
  git('commit','-qm','base')
  let records=new Records(dir)
  const {scopeId,botId}=records.identity()
  const view={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  const calls:AgentRun[]=[]
  let version=0
  let originalKey:string|undefined
  async function turn(run:AgentRun) {
    calls.push(run)
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify({...plan,scope:options.scope??plan.scope,acceptance:options.acceptance??plan.acceptance}))
    const replies=[...run.prompt.matchAll(/意见 #(\d+)：/g)].map(match=>Number(match[1]))
      .filter(number=>number!==options.omit&&(!run.prompt.includes('你仅负责审核')||number!==options.omitReview))
      .map(number=>'#'+number+' 已核对第 '+number+' 项电话位置')
    const answer=(body:string)=>run.text([body,...new Set(replies)].join('\n'))
    if(run.prompt.includes('本轮职责：主力开发')) {
      let modified=''
      if(options.fixExport) {
        write('version 2')
        modified=git('diff','--full-index','HEAD','--','export.ts')
      }
      if(options.fixColumn) {
        const path='columns.ts'
        const before=git('hash-object',path).trim()
        writeFileSync(join(root,path),'export const phone = 4\n')
        const after=git('hash-object',path).trim()
        modified=['diff --git a/columns.ts b/columns.ts','index '+before+'..'+after+' 100644',
          '--- a/columns.ts','+++ b/columns.ts','@@ -1 +1 @@','-export const phone = 3','+export const phone = 4',''].join('\n')
        if(!options.added?.length) {
          run.diff(modified)
          return answer('已修改新增文件的列定义')
        }
      }
      if(options.added) {
        const patches=options.added.map(path=>{
          writeFileSync(join(root,path),'export const phone = 3\n')
          const blob=git('hash-object',path).trim()
          return ['diff --git a/'+path+' b/'+path,'new file mode 100644','index '+'0'.repeat(40)+'..'+blob,
            '--- /dev/null','+++ b/'+path,'@@ -0,0 +1 @@','+export const phone = 3',''].join('\n')
        })
        run.diff(modified+patches.join(''))
        return answer('已补齐缺少的列定义')
      }
      if(options.otherFile) {
        writeFileSync(join(root,'export.test.js'),'// 改动另一文件\n')
        run.diff(git('diff','--full-index','HEAD','--','export.test.js'))
        return answer('只改了测试')
      }
      const before=git('hash-object','export.ts').trim()
      write('version '+(options.reuse?1:++version))
      const after=git('hash-object','export.ts').trim()
      if(options.incremental&&version>1)run.diff(['diff --git a/export.ts b/export.ts','index '+before+'..'+after+' 100644',
        '--- a/export.ts','+++ b/export.ts','@@ -1 +1 @@','-version '+(version-1),'+version '+version,''].join('\n'))
      else if(options.incomplete)run.diff('缺少完整补丁')
      else if(!options.noDiff)run.diff(git('diff','--full-index','HEAD','--','export.ts'))
      return answer(options.peer==='long'?'列顺序'.repeat(3950):'导出列顺序已更新')
    }
    if(run.prompt.includes('你仅负责审核')) {
      if(options.peer==='echo')return answer('[PASS]\n交叉复核 '+originalKey+' 导出列与电话位置一致')
      options.duringReview?.()
      if(options.readEvents)return reviewTurn(t,run,options.readEvents)
      if(options.review)return answer(options.review)
    }
    if(options.native&&run.prompt.includes('运行相关测试')) {
      const port=peer('Codex',run.cwd,'auto')
      const probe=t.mock.method(cp,'spawn',()=>port.child)
      syncBuiltinESMExports()
      try {
        const result=projectTurn(run).catch(error=>error)
        await tick()
        const command={type:'commandExecution',command:'node --test export.test.js',cwd:run.cwd,id:'check'}
        port.notice('item/started',{item:{...command,command:options.native==='changed'?'git status':command.command}})
        port.notice('item/completed',{item:{...command,status:'completed',aggregatedOutput:'全部通过',exitCode:0}})
        if(options.native==='progress'||options.native==='only'||options.native==='conflict')
          port.notice('item/completed',{item:{type:'agentMessage',id:'report',phase:'commentary',
            text:options.native==='progress'?'正在验证电话位置':'[PASS]\n仅为过程消息'}})
        if(options.native!=='only')port.notice('item/completed',{item:{type:'agentMessage',id:'answer',phase:'final_answer',
          text:options.native==='conflict'?'[FAIL]\n电话缺失':'[PASS]\n电话在第三列'}})
        port.end('completed')
        const failure=await result
        if(failure)throw failure
      } finally {probe.mock.restore();syncBuiltinESMExports()}
      return
    }
    if(!options.noCommand&&run.prompt.includes('运行相关测试')) {
      options.beforeTest?.(run)
      const step={id:'check',title:'node --test export.test.js'}
      run.step({...step,state:'active',commandStarted:true})
      if(options.changeScript)writeFileSync(join(root,'export.test.js'),'// 已改变')
      if(options.badTest)run.step({...step,id:'fail',state:'failed',exitCode:1})
      run.step({...step,state:'done',detail:'电话列通过',exitCode:0})
    }
    if(options.testFailure&&run.prompt.includes('运行相关测试'))return answer(options.testFailure)
    const request=options.peer&&run.prompt.includes('运行相关测试')&&run.prompt.match(/交叉复核 ([a-f0-9]{64}) /)
    if(request) {
      originalKey??=request[1]
      const key=options.peer==='previous'?originalKey:request[1]
      const opinion=options.peer==='duplicate'?'[PASS] 重复通过':options.opinion??'导出列与电话位置一致'
      if(options.peer==='split')return answer('[PASS]\n交叉复核：\n'+opinion)
      return answer((options.peer==='only'?'[PASS]':'[PASS]\n电话在第三列')+'\n交叉复核 '+key+' '+opinion)
    }
    answer('[PASS]\n电话在第三列')
  }
  function open() {
    records.personalDefault='Codex'
    records.projects=new LocalProjects(records.db,dir,dir)
    const generation=randomUUID()
    records.agents=new AgentManager(records,engine=>({engine,file:join(dir,engine),version:'1.0',env:{},
      selection:{instanceId:options.alias?'same':engine,generation},current:()=>true}),turn,new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192})))
    const channel=new Channel(records)
    assert.equal(channel.handle({...view,revision:records.locate().revision,op:'view.subscribe',requestId:randomUUID()}).error,undefined)
    return channel
  }
  let channel=open()
  async function close() {
    channel.close()
    await records.agents!.close()
    records.db.close()
  }
  t.after(async()=>{await close();rmSync(dir,{recursive:true,force:true})})
  const project=records.projects!.add(scopeId,botId,root)
  async function reopen() {
    await close()
    records=new Records(dir)
    channel=open()
  }
  async function send(command:AgentCommand) {
    const reply=await channel.receive({...view,revision:records.locate().revision,op:'agent',command,requestId:randomUUID()})
    assert.ok(reply.agent,reply.error)
    return reply.agent
  }
  const list=async()=>(await send({kind:'list'})).view!
  async function idle() {
    await t.waitFor(()=>assert.equal(records.agents!.running,0),{timeout:10000})
    return (await list()).jobs.at(-1)!
  }
  async function start(text:string,options:Partial<AgentStart>={}) {
    records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run(text,view.chatId)
    return send({kind:'start',plan:true,project,role:'auto',engine:'',permission:'ask',test:true,review:true,
      fresh:false,worktree:false,...options})
  }
  async function develop(taskId?:string,callLimit?:number) {
    const result=await start('修改导出模板',{taskId,callLimit})
    assert.ok(result.accepted,result.error)
    const proposal=await idle()
    const decision=await send({kind:'proposal',project,job:proposal.id,taskId:proposal.taskId!,version:proposal.proposal!.version,action:'confirm'})
    assert.ok(decision.accepted,decision.error)
    return idle()
  }
  async function read() {
    const task=(await list()).tasks![0]
    const reply=await send({kind:'edition',project,taskId:task.id,latest:task.latest,action:{op:'read'}})
    assert.ok(reply.edition,reply.error)
    return reply.edition
  }
  async function independent(fixes=0) {
    const engine=options.readEvents?'Antigravity' as const:'Gemini' as const
    const policy={...defaultPolicy,fixes,roles:{review:{engine,model:''}}}
    assert.ok((await send({kind:'save',project,policy})).accepted)
  }
  function act(view:EditionView,action:EditionDecision) {
    const current=view.editions.at(-1)!
    return send({kind:'edition',project,taskId:current.taskId,latest:current.job,
      action:{...action,stamp:view.stamp,edition:current.id}})
  }
  function loseTrace(job:string,trace:string) {
    records.db.prepare('DELETE FROM local_projects.agent_traces WHERE job=? AND id=?').run(job,trace)
  }
  function relink() {
    records.projects!.remove({scopeId,chatId:project})
    assert.equal(records.projects!.add(scopeId,botId,root),project)
  }
  return {project,act,read,relink,loseTrace,independent,send,develop,write,root,git,calls,reopen,start,idle,list,get db(){return records.db}}
}

async function peerTeam(h:ReturnType<typeof fixture>,review:'Gemini'|'Antigravity'='Gemini',permission:'ask'|'read'='ask') {
  const roles={test:{engine:'Antigravity' as const,model:''},review:{engine:review,model:''}}
  assert.ok((await h.send({kind:'save',project:h.project,policy:{...defaultPolicy,permission,roles}})).accepted)
}

test('E04 测试成员按本版差异交叉复核，同一成员独审不能提交或签收，重开只读原意见',async t=>{
  const h=fixture(t,{peer:true})
  await peerTeam(h,'Antigravity')
  const job=await h.develop()
  const view=await h.read()
  const [edition]=view.editions
  const tester=h.calls.find(run=>run.prompt.includes('运行相关测试'))!
  assert.match(tester.prompt,/交叉复核 [a-f0-9]{64} /)
  assert.ok(tester.prompt.includes(JSON.stringify(job.diff)))
  assert.equal(view.peer?.text,'导出列与电话位置一致')
  assert.equal(view.peer?.trace,edition.test?.trace)
  assert.equal(view.peer?.edition,edition.id)
  assert.equal(edition.stage,'blocked')
  assert.ok((await h.act(view,{op:'submit'})).error)
  assert.ok((await h.act(view,{op:'accept'})).error)
  const count=h.calls.length
  await h.reopen()
  assert.deepEqual((await h.read()).peer,view.peer)
  assert.equal(h.calls.length,count)
})

test('E04 长报告下可选差异不能截断原测试调用档案或阻断独审',async t=>{
  const h=fixture(t,{peer:'long',suffix:'// '+'列'.repeat(4500)+'\n'})
  await peerTeam(h)
  const job=await h.develop()
  const tester=(await h.send({kind:'trace',job:job.id})).traces!.find(trace=>trace.role==='测试验证')!
  assert.ok(tester)
  assert.ok(!tester.truncated)
  const view=await h.read()
  assert.equal(view.peer,undefined)
  assert.equal(view.editions[0].stage,'ready',view.editions[0].reason)
})

test('E04 同行行内的重复通过仍按原 D04 拒绝，不能靠剥离意见洗掉冲突标记',async t=>{
  const h=fixture(t,{peer:'duplicate'})
  await peerTeam(h)
  await h.develop()
  const view=await h.read()
  assert.equal(view.editions[0].stage,'blocked')
  assert.equal(view.peer,undefined)
  assert.ok((await h.act(view,{op:'submit'})).error)
})

test('E04 独审只复述带版号的同行意见不能作为独立报告',async t=>{
  const h=fixture(t,{peer:'echo'})
  await peerTeam(h)
  await h.develop()
  const view=await h.read()
  assert.ok(view.peer)
  assert.equal(view.editions[0].stage,'blocked')
  assert.ok((await h.act(view,{op:'submit'})).error)
})

for(const [format,statement] of [
  ['中文冒号','交叉复核：导出列与电话位置一致'],
  ['引用','> **交叉复核**: 导出列与电话位置一致'],
  ['省略标签','导出列与电话位置一致。'],
  ['分行','同行意见：\n导出列与电话位置一致'],
  ['引导词另起一行','以下为原文\n导出列与电话位置一致'],
  ['引导词加跨行原句','复查说明\n> 导出列与\n> 电话位置一致。'],
  ['空标题','### 审核依据：\n交叉复核：导出列与电话位置一致'],
  ['带核验码的冒号','交叉复核：'+'a'.repeat(64)+'：导出列与电话位置一致'],
  ['分段复述','导出列与\n电话位置一致。']
])test('E04 独审改写同行意见格式仍缺少独立依据 · '+format,async t=>{
  const h=fixture(t,{peer:true,review:'[PASS]\n'+statement})
  await peerTeam(h)
  const job=await h.develop()
  const view=await h.read()
  assert.equal(view.peer?.text,'导出列与电话位置一致')
  assert.equal(view.editions[0].stage,'blocked')
  assert.notEqual(job.verification?.checks.review,'pass')
  assert.ok((await h.act(view,{op:'submit'})).error)
  assert.ok((await h.act(view,{op:'accept'})).error)
})

test('E04 同行意见存在时，无同文的简短独审结论仍可提交',async t=>{
  const h=fixture(t,{peer:true,review:'[PASS]\n空值仍占列'})
  await peerTeam(h)
  await h.develop()
  const view=await h.read()
  assert.equal(view.peer?.text,'导出列与电话位置一致')
  assert.equal(view.editions[0].stage,'ready',view.editions[0].reason)
  assert.ok((await h.act(view,{op:'submit'})).accepted)
})

test('E04 重开旧待签收版须重新核对同行复述，另交独立依据后才可提交',async t=>{
  const options={peer:true,review:'[PASS]\n交叉复核：导出列与电话位置一致'}
  const h=fixture(t,options)
  await peerTeam(h)
  const job=await h.develop()
  const [edition]=(await h.read()).editions
  const old={...edition,stage:'pending',reason:undefined,submittedAt:Date.now()}
  h.db.prepare('UPDATE local_projects.agent_editions SET body=?,seal=? WHERE job=?')
    .run(JSON.stringify(old),fingerprint(old),job.id)
  await h.reopen()
  const view=await h.read()
  assert.equal(view.editions[0].stage,'blocked')
  assert.equal(view.editions[0].submittedAt,undefined)
  assert.ok((await h.act(view,{op:'accept'})).error)
  options.review='[PASS]\n独立核对 export.ts，空房间仍有第三列'
  assert.ok((await h.act(view,{op:'review'})).accepted,view.reviewBlock)
  await h.idle()
  assert.ok((await h.act(await h.read(),{op:'submit'})).accepted)
})

for(const [format,opinion] of [
  ['超长','列'.repeat(501)],['仅标点','！！'],['控制字符','一致\u200b正常'],
  ['重复意见','导出列一致\n交叉复核：导出列有误'],['多余空格',' 位置一致']
])test('E04 拒收非法同行行但保留另有依据的独审 · '+format,async t=>{
  const h=fixture(t,{peer:true,opinion})
  await peerTeam(h)
  await h.develop()
  const view=await h.read()
  assert.equal(view.peer,undefined)
  assert.equal(view.editions[0].stage,'ready',view.editions[0].reason)
  assert.doesNotMatch(view.editions[0].test!.text,/交叉复核/)
})

test('E04 非法分行的交叉意见也不能补齐空测试报告或进入独审输入',async t=>{
  const h=fixture(t,{peer:'split'})
  await peerTeam(h)
  await h.develop()
  const view=await h.read()
  assert.equal(view.peer,undefined)
  assert.equal(view.editions[0].stage,'blocked')
  assert.match(view.editions[0].reason??'',/测试/)
  assert.doesNotMatch(h.calls.find(run=>run.prompt.includes('你仅负责审核'))!.prompt,/导出列与电话位置一致/)
})

test('E04 纯交叉意见不补测试报告，独审不接收同行结论作为测试依据',async t=>{
  const h=fixture(t,{peer:'only'})
  await peerTeam(h)
  await h.develop()
  const view=await h.read()
  assert.equal(view.editions[0].stage,'blocked')
  assert.match(view.editions[0].reason??'',/测试/)
  assert.doesNotMatch(h.calls.find(run=>run.prompt.includes('你仅负责审核'))!.prompt,/导出列与电话位置一致/)
  assert.ok((await h.act(view,{op:'submit'})).error)
})

test('E04 初始化时差异已换，旧版通知不能投递或取得有效回执',async t=>{
  let allowed:boolean|undefined
  const h=fixture(t,{peer:true,beforeTest:run=>{
    h.write('外部改版')
    allowed=run.canSubmit?.()
  }})
  await peerTeam(h)
  await h.develop()
  assert.equal(allowed,false)
  assert.equal((await h.read()).peer,undefined)
  assert.ok(!h.calls.some(run=>run.prompt.includes('你仅负责审核')))
})

test('E04 撤销测试分工后撤下当前交叉意见，旧操作票不能签收',async t=>{
  const h=fixture(t,{peer:true})
  await peerTeam(h)
  await h.develop()
  const before=await h.read()
  assert.ok(before.peer)
  assert.equal(before.editions[0].stage,'ready')
  assert.ok((await h.act(before,{op:'accept'})).error)
  assert.ok((await h.send({kind:'save',project:h.project,policy:{...defaultPolicy,test:false}})).accepted)
  assert.equal((await h.read()).peer,undefined)
  assert.ok((await h.act(before,{op:'accept'})).error)
})

test('E04 测试成员未变但执行权限收紧，重开不能沿用原权限下的交叉意见',async t=>{
  const h=fixture(t,{peer:true})
  await peerTeam(h)
  await h.develop()
  assert.ok((await h.read()).peer)
  await peerTeam(h,'Gemini','read')
  await h.reopen()
  assert.equal((await h.read()).peer,undefined)
})

test('E04 作者换引擎但复用同一实例，不能取得交叉复核请求或自批',async t=>{
  const h=fixture(t,{peer:true,alias:true})
  await peerTeam(h)
  await h.develop()
  const tester=h.calls.find(run=>run.prompt.includes('运行相关测试'))!
  assert.doesNotMatch(tester.prompt,/交叉复核/)
  const view=await h.read()
  assert.equal(view.peer,undefined)
  assert.equal(view.editions[0].stage,'blocked')
  assert.ok((await h.act(view,{op:'submit'})).error)
})

for(const peer of ['previous',true] as const)test('E04 返修后只展示当前差异的同行意见 · '+(peer==='previous'?'旧版迟到':'本版回执'),async t=>{
  const h=fixture(t,{peer,incremental:true})
  await peerTeam(h)
  const job=await h.develop()
  const before=await h.read()
  assert.ok(before.peer)
  const returned=await h.act(before,{op:'return',reasons:['调整列序']})
  assert.ok(returned.accepted,returned.error)
  assert.equal(returned.edition!.peer,undefined)
  await h.develop(job.taskId)
  const after=await h.read()
  assert.equal(after.editions.length,2)
  assert.notEqual(after.editions[1].files[0].after,before.editions[0].files[0].after)
  if(peer==='previous')assert.equal(after.peer,undefined)
  else {
    assert.equal(after.peer?.edition,after.editions[1].id)
    assert.notEqual(after.peer?.trace,before.peer.trace)
  }
  assert.ok((await h.act(before,{op:'submit'})).error)
  h.write('外部修改')
  assert.equal((await h.read()).peer,undefined)
})

test('D03 工作台有交付改动时拒绝标记完成，独立普通聊天可照常结束',async t=>{
  const h=fixture(t)
  const job=await h.develop()
  assert.equal(job.state,'ended',job.error)
  const finish={kind:'finish',project:h.project,taskId:job.taskId!,latest:job.id,closed:true} as const
  assert.match((await h.send(finish)).error??'',/验收/)
  assert.ok((await h.start('只读分析列顺序',{fresh:true})).accepted)
  const chat=await h.idle()
  assert.ok((await h.send({...finish,taskId:chat.taskId!,latest:chat.id})).accepted)
})

test('D03 已确认方案、尝试、真实增量及核验记录同版封存，重开只读取',async t=>{
  const h=fixture(t)
  await h.independent()
  const job=await h.develop()
  const before=await h.read()
  const [edition]=before.editions
  assert.equal(edition.execution?.text,'导出列顺序已更新')
  assert.equal(edition.job,job.id)
  assert.equal(edition.attempt,job.attempt)
  assert.equal(edition.plan.job,job.confirmedPlan!.job)
  assert.equal(edition.criteria[0].text,plan.acceptance)
  assert.equal(edition.files[0].path,'export.ts')
  assert.equal(edition.files[0].after,h.git('hash-object','export.ts').trim())
  assert.equal(edition.test?.engine,'Codex')
  assert.equal(edition.review?.engine,'Gemini')
  assert.equal(edition.stage,'ready',edition.reason)
  const calls=h.calls.length
  await h.reopen()
  const after=await h.read()
  assert.deepEqual(after.editions,before.editions)
  assert.notEqual(after.stamp,before.stamp)
  assert.equal(h.calls.length,calls)
})

for(const problem of ['作者自批','没有命令','矛盾结论','空依据','重复通过','审核时改文件'] as const)
  test('D04 拒绝 '+problem,async t=>{
    const h=fixture(t,{noCommand:problem==='没有命令',review:problem==='矛盾结论'?'[PASS]\n[FAIL] 仍有缺陷':
      problem==='空依据'?'[PASS]':problem==='重复通过'?'[PASS]\n[PASS] 看过':undefined,
      duringReview:()=>{if(problem==='审核时改文件')h.write('version 2')}})
    if(problem!=='作者自批')await h.independent()
    await h.develop()
    const [edition]=(await h.read()).editions
    assert.equal(edition.stage,'blocked',problem)
    assert.ok(edition.reason)
  })

const suffix='// 上下文\n'.repeat(5)+'export const phone = 3\n'
function deniedRead(port:ReturnType<typeof peer>,path:string) {
  port.send({id:'permission',method:'session/request_permission',params:{sessionId:'offline',
    toolCall:{toolCallId:'blocked',kind:'read',title:'读取文件',locations:[{path}]},
    options:[{kind:'reject_once',optionId:'deny',name:'拒绝'}]}})
}

test('D04 正式独审 · 只有局部补丁，拒读后口头 PASS 不得签收',async t=>{
  const h=fixture(t,{suffix,readEvents:port=>deniedRead(port,join(h.root,'export.ts'))})
  await h.independent()
  const job=await h.develop()
  assert.ok(job.steps.some(step=>step.state==='failed'&&step.title.includes('未获许可')))
  assert.doesNotMatch(h.calls.at(-1)!.prompt,/export const phone/)
  const view=await h.read()
  assert.equal(view.editions[0].stage,'blocked')
  assert.equal(job.verification?.checks.review,'unknown')
  assert.ok(view.canReview,view.reviewBlock)
  assert.ok((await h.act(view,{op:'submit'})).error)
})

test('D04 正式独审 · 旧待签收版缺少读取依据，重开撤下签收并可原版复审',async t=>{
  const h=fixture(t,{suffix})
  await h.independent()
  const job=await h.develop()
  const [edition]=(await h.read()).editions
  // 模拟旧版已将无读取依据的 PASS 送到待签收。保留原取证、回执与任务绑定。
  edition.stage='pending'
  edition.submittedAt=Date.now()
  delete edition.reason
  h.db.prepare('UPDATE local_projects.agent_editions SET body=?,seal=? WHERE job=?')
    .run(JSON.stringify(edition),fingerprint(edition),job.id)
  await h.reopen()
  const current=await h.read()
  assert.equal(current.editions[0].stage,'blocked')
  assert.ok(current.canReview,current.reviewBlock)
  assert.ok((await h.act(current,{op:'accept'})).error)
})

test('D04 正式独审 · 快照已覆盖整份文件，无关工具被拒仍可提交',async t=>{
  const h=fixture(t,{readEvents:port=>deniedRead(port,join(h.root,'other.ts'))})
  await h.independent()
  const job=await h.develop()
  assert.ok(job.steps.some(step=>step.title.includes('未获许可')))
  assert.match(h.calls.at(-1)!.prompt,/完整快照.*无需.*读取/)
  const view=await h.read()
  assert.equal(view.editions[0].stage,'ready',view.editions[0].reason)
  const traces=(await h.send({kind:'trace',job:job.id})).traces!
  const review=traces.find(trace=>trace.id===view.editions[0].review!.trace)!
  assert.ok(review.reviewSnapshot)
  assert.equal(review.reviewReads,undefined)
  assert.ok((await h.act(view,{op:'submit'})).accepted)
})

for(const cause of ['无内容','异号','其他文件','其他会话','已拒绝','晚于答复','旧版本','矛盾路径'] as const)
  test('D04 正式独审 · 不能采信读取 '+cause,async t=>{
    const h=fixture(t,{suffix,readEvents:port=>{
      const path=join(h.root,'export.ts')
      const text=cause==='旧版本'?'base\n'+suffix:readFileSync(path,'utf8')
      const toolCallId=cause==='已拒绝'?'blocked':'source'
      if(cause==='已拒绝')deniedRead(port,path)
      if(cause==='晚于答复')port.update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'[PASS]\n已核对'}})
      port.update({sessionUpdate:'tool_call',toolCallId,kind:'read',title:'查看 export.ts',
        locations:[{path:cause==='其他文件'?join(h.root,'export.test.js'):path}],
        rawInput:cause==='矛盾路径'?{AbsolutePath:join(h.root,'other.ts')}:undefined})
      const update={sessionUpdate:'tool_call_update',toolCallId:cause==='异号'?'another':toolCallId,status:'completed',
        content:cause==='无内容'?[]:[{type:'content',content:{type:'text',text}}]}
      if(cause==='其他会话')port.send({method:'session/update',params:{sessionId:'old',update}})
      else port.update(update)
      if(cause==='晚于答复')return '电话位置'
    }})
    await h.independent()
    const job=await h.develop()
    assert.equal(job.verification?.checks.review,'unknown')
    const view=await h.read()
    assert.equal(view.editions[0].stage,'blocked')
    assert.ok((await h.act(view,{op:'submit'})).error)
  })

test('D04 正式独审 · 重审只认本次同号读取的任务原件，保留无关拒绝',async t=>{
  let read=false
  const h=fixture(t,{suffix,readEvents:port=>{
    if(!read)return
    deniedRead(port,join(h.root,'other.ts'))
    const path=join(h.root,'export.ts')
    port.update({sessionUpdate:'tool_call',toolCallId:'preview',kind:'read',title:'预览',locations:[{path}]})
    port.update({sessionUpdate:'tool_call_update',toolCallId:'preview',status:'completed',
      content:[{type:'content',content:{type:'text',text:'// 上下文'}}]})
    port.update({sessionUpdate:'tool_call',toolCallId:'source',kind:'read',title:'查看',locations:[{path}]})
    port.update({sessionUpdate:'tool_call_update',toolCallId:'source',status:'completed',
      content:[{type:'content',content:{type:'text',text:readFileSync(path,'utf8')}}]})
  }})
  await h.independent()
  const job=await h.develop()
  const before=await h.read()
  assert.equal(before.editions[0].stage,'blocked')
  read=true
  assert.ok((await h.act(before,{op:'review'})).accepted,before.reviewBlock)
  await h.idle()
  await h.reopen()
  const after=await h.read(),edition=after.editions[0]
  assert.equal(edition.stage,'ready',edition.reason)
  assert.equal(edition.job,job.id)
  const reviews=(await h.send({kind:'trace',job:job.id})).traces!.filter(trace=>trace.role==='代码审核')
  assert.equal(reviews.length,2)
  assert.equal(reviews[0].reviewReads,undefined)
  assert.equal(reviews[1].reviewReads?.length,1)
  assert.equal(reviews[1].reviewReads![0].blob,edition.files[0].after)
  assert.equal(edition.review!.trace,reviews[1].id)
  const submitted=await h.act(after,{op:'submit'})
  assert.ok(submitted.edition,submitted.error)
  assert.ok((await h.act(submitted.edition,{op:'accept'})).accepted)
})

test('D04 原版仅重审 · 审核投递前失败后保留原件和测试，显式只读复审再由本人签收',async t=>{
  let reviews=0
  const h=fixture(t,{duringReview:()=>{
    if(++reviews===1)throw Object.assign(Error('审核客户端未启动'),{code:'CLI_START'})
  }})
  await h.independent()
  const job=await h.develop()
  const before=h.calls.length
  assert.equal(job.state,'failed')
  await h.reopen()
  const view=await h.read(),original=view.editions[0]
  assert.equal(original.stage,'blocked')
  assert.ok(original.material&&original.test&&original.files.length,original.reason)
  assert.ok(view.canReview,view.reviewBlock)
  assert.equal(h.calls.length,before)
  assert.ok((await h.send({kind:'control',job:job.id,action:'retry'})).error)
  const request=await h.act(view,{op:'review'})
  assert.ok(request.accepted,request.error)
  assert.ok((await h.act(view,{op:'review'})).error)
  const completed=await h.idle()
  assert.equal(completed.id,job.id)
  assert.equal(completed.state,'ended',completed.error)
  assert.equal(h.calls.length,before+1)
  const review=h.calls.at(-1)!
  assert.equal(review.client.engine,'Gemini')
  assert.equal(review.permission,'read')
  assert.equal(review.session,undefined)
  assert.match(review.prompt,/你仅负责审核/)
  assert.match(review.prompt,/电话在第三列/)
  assert.match(review.prompt,/node --test export.test.js/)
  assert.match(review.prompt,/export.ts/)
  assert.doesNotMatch(review.prompt,/导出列顺序已更新|同一任务此前的要求/)
  assert.ok((await h.act(view,{op:'review'})).error)
  await h.reopen()
  const checked=await h.read(),current=checked.editions[0]
  assert.equal(checked.editions.length,1)
  assert.equal(current.stage,'ready',current.reason)
  assert.equal(current.id,original.id)
  assert.deepEqual(current.execution,original.execution)
  assert.deepEqual(current.test,original.test)
  assert.deepEqual(current.files,original.files)
  const pending=await h.act(checked,{op:'submit'})
  assert.ok(pending.edition,pending.error)
  assert.ok((await h.act(pending.edition,{op:'accept'})).accepted)
})

test('D04 资料补审即使回报通过也不作独审依据，仅重审失败后须重新点击',async t=>{
  let reviews=0
  const h=fixture(t,{duringReview:()=>{
    reviews++
    if(reviews===1||reviews===3)throw Object.assign(Error('ACP 回合已结束，客户端没有返回回答。本阶段有工具操作未获许可。'),{code:'TURN_FAILED'})
  }})
  await h.independent()
  const job=await h.develop()
  const before=await h.read()
  assert.equal(job.verification?.checks.review,'unknown')
  assert.equal(before.editions[0].review,undefined)
  assert.match(job.output,/资料补审.*仅供诊断/)
  assert.equal(h.calls.at(-1)?.evidenceOnly,true)
  assert.equal(reviews,2)
  assert.ok((await h.act(before,{op:'review'})).accepted,before.reviewBlock)
  assert.equal((await h.idle()).state,'failed')
  assert.equal(reviews,3)
  assert.ok((await h.act(before,{op:'review'})).error)
  const after=await h.read()
  assert.ok((await h.act(after,{op:'review'})).accepted,after.reviewBlock)
  await h.idle()
  assert.equal(reviews,4)
  assert.equal((await h.read()).editions[0].stage,'ready')
})

for(const problem of ['开发回执','测试命令','原件','同一实例','审核中换原件','审核中丢回执'] as const)
  test('D04 原版仅重审 · 拒绝失效依据 '+problem,async t=>{
    const options={review:'[UNKNOWN]\n缺少依据',alias:problem==='同一实例',duringReview:()=>{}}
    const h=fixture(t,options)
    await h.independent()
    const job=await h.develop()
    const view=await h.read(),calls=h.calls.length
    const original=view.editions[0]
    if(problem==='开发回执')h.loseTrace(job.id,original.execution!.trace)
    if(problem==='测试命令')writeFileSync(join(h.root,'export.test.js'),'// 已替换')
    if(problem==='原件')h.write('version 2')
    if(problem.startsWith('审核中')) {
      options.review='[PASS]\n已核对第三列'
      options.duringReview=()=>problem==='审核中换原件'?h.write('version 2'):h.loseTrace(job.id,original.test!.trace)
      assert.ok((await h.act(view,{op:'review'})).accepted,view.reviewBlock)
      const result=await h.idle()
      assert.equal(result.state,'attention')
      assert.equal(result.verification?.verified,false)
      const changed=await h.read()
      assert.equal(changed.editions[0].stage,'stale')
      assert.ok((await h.act(changed,{op:'submit'})).error)
      return
    }
    assert.ok((await h.read()).reviewBlock)
    assert.ok((await h.act(view,{op:'review'})).error)
    assert.equal(h.calls.length,calls)
  })

test('D04 原版仅重审 · 失联重开保占，不自动再发',async t=>{
  let reviews=0
  const h=fixture(t,{review:'[UNKNOWN]\n缺少依据',duringReview:()=>{
    if(++reviews===2)throw Object.assign(Error('失联'),{code:'OUTCOME_UNKNOWN'})
  }})
  await h.independent()
  await h.develop()
  const view=await h.read()
  assert.ok((await h.act(view,{op:'review'})).accepted,view.reviewBlock)
  await t.waitFor(async()=>assert.equal((await h.list()).running,0))
  await h.reopen()
  assert.equal((await h.list()).jobs.at(-1)?.state,'interrupted')
  assert.ok((await h.act(view,{op:'review'})).error)
  assert.equal(reviews,2)
})

test('D04 提交待验收和用户签收分开，重开拒绝旧票，已签收版本只读',async t=>{
  const h=fixture(t)
  await h.independent()
  const job=await h.develop()
  const first=await h.read()
  assert.ok((await h.act(first,{op:'accept'})).error)
  const submitted=await h.act(first,{op:'submit'})
  assert.ok(submitted.edition,submitted.error)
  assert.equal(submitted.edition.editions[0].stage,'pending')
  assert.equal((await h.list()).tasks![0].closed,false)
  await h.reopen()
  assert.ok((await h.act(submitted.edition,{op:'accept'})).error)
  const fresh=await h.read()
  const accepted=await h.act(fresh,{op:'accept'})
  assert.equal(accepted.edition?.editions[0].stage,'accepted',accepted.error)
  assert.equal((await h.list()).tasks![0].closed,true)
  assert.ok((await h.send({kind:'finish',project:h.project,taskId:job.taskId!,latest:job.id,closed:false})).error)
  assert.ok((await h.start('修改另一项',{taskId:job.taskId,reopen:job.id})).error)
  await h.reopen()
  assert.deepEqual((await h.read()).editions,accepted.edition?.editions)
})

for(const cause of ['等长改写','重存','切分支','脚本变化','审核时重存'])test('D04 取证失效 · '+cause,async t=>{
  const h=fixture(t,{duringReview:()=>{if(cause==='审核时重存')h.write('version 1')}})
  await h.independent()
  await h.develop()
  const view=await h.read()
  if(cause==='审核时重存') {
    assert.equal(view.editions[0].stage,'blocked')
    return
  }
  const pending=(await h.act(view,{op:'submit'})).edition!
  if(cause==='切分支')h.git('switch','-qc','elsewhere')
  else if(cause==='脚本变化')writeFileSync(join(h.root,'export.test.js'),'// 已改变')
  else h.write(cause==='等长改写'?'version 2':'version 1')
  assert.ok((await h.act(pending,{op:'accept'})).error)
  if(cause==='切分支')h.git('switch','-q','dev')
  await h.reopen()
  assert.equal((await h.read()).editions[0].stage,'stale')
  assert.equal((await h.list()).tasks![0].closed,false)
})

test('D03 退回两条，同卡重交保留旧版与原编号，逐项核对和整版签收分开',async t=>{
  const h=fixture(t)
  await h.independent()
  const job=await h.develop()
  const pending=(await h.act(await h.read(),{op:'submit'})).edition!
  const reasons=['列顺序不对','空房间号时电话错列']
  const returned=await h.act(pending,{op:'return',reasons})
  assert.ok(returned.edition,returned.error)
  const old=returned.edition.editions[0]
  assert.equal(old.stage,'returned')
  assert.equal(old.returned?.length,2)
  assert.ok((await h.act(pending,{op:'accept'})).error)
  await h.reopen()
  const next=await h.develop(job.taskId)
  assert.equal(next.taskId,job.taskId)
  const second=await h.read()
  assert.deepEqual(second.editions[0],old)
  const edition=second.editions[1]
  assert.equal(edition.stage,'ready',edition.reason)
  assert.equal(edition.parent,old.id)
  assert.notEqual(edition.attempt,old.attempt)
  assert.deepEqual(edition.issues.map(row=>row.id),old.returned!.map(row=>row.id))
  assert.match(h.calls.at(-1)!.prompt,/空房间号时电话错列/)
  assert.ok((await h.act(second,{op:'submit'})).error)
  const [one,two]=edition.issues
  const check={op:'resolve' as const,issue:one.id,criterion:edition.criteria[0].id,note:'核对 export.ts 与测试输出，列序正确'}
  assert.ok((await h.act(second,{...check,issue:randomUUID()})).error)
  assert.ok((await h.act(second,{...check,criterion:'invalid'})).error)
  const result=await h.act(second,check)
  assert.ok(result.edition,result.error)
  assert.ok((await h.act(second,{...check,issue:two.id})).error)
  await h.reopen()
  const partial=await h.read()
  assert.ok(partial.editions[1].issues[0].resolution)
  assert.equal(partial.editions[1].issues[1].resolution,undefined)
  assert.ok((await h.act(partial,{op:'submit'})).error)
  assert.ok((await h.act(partial,check)).error)
  const both=(await h.act(partial,{...check,issue:two.id,note:'核对空房间号样本，电话在第三列'})).edition!
  const submitted=(await h.act(both,{op:'submit'})).edition!
  assert.equal((await h.act(submitted,{op:'accept'})).edition?.editions[1].stage,'accepted')
})

test('D04 真实写入缺失补丁也必须挡住 finish，续聊后仍保留原卡入口',async t=>{
  const h=fixture(t,{noDiff:true})
  await h.independent()
  const job=await h.develop()
  const finish={kind:'finish',project:h.project,taskId:job.taskId!,latest:job.id,closed:true} as const
  assert.ok((await h.send(finish)).error)
  assert.equal((await h.read()).editions[0].stage,'blocked')
  assert.ok((await h.start('只读分析当前进展',{taskId:job.taskId})).accepted)
  const chat=await h.idle()
  assert.ok((await h.send({...finish,latest:chat.id})).error)
  assert.equal((await h.list()).tasks![0].edition,'history')
})

test('D04 否决后明确退回，再交要有新测试、复核及回应，旧否决只读',async t=>{
  const options={review:'[UNKNOWN]\n工具受阻'}
  const h=fixture(t,options)
  await h.independent()
  const first=await h.develop()
  options.review='[FAIL]\n电话位置不对'
  assert.ok((await h.act(await h.read(),{op:'review'})).accepted)
  await h.idle()
  const denied=await h.read()
  assert.ok(denied.reviewBlock)
  assert.ok((await h.act(denied,{op:'review'})).error)
  assert.equal(denied.editions[0].stage,'blocked')
  assert.equal((await h.list()).tasks![0].edition,'blocked')
  assert.ok((await h.act(denied,{op:'submit'})).error)
  const returned=await h.act(denied,{op:'return',reasons:['请修正第三列']})
  assert.equal(returned.edition?.editions[0].stage,'returned',returned.error)
  assert.ok((await h.act(returned.edition!,{op:'review'})).error)
  options.review='[PASS]\n复核电话在第三列'
  await h.develop(first.taskId)
  const second=await h.read()
  assert.equal(second.editions[0].review?.text,'[FAIL]\n电话位置不对')
  assert.equal(second.editions[1].stage,'ready',second.editions[1].reason)
  assert.equal(second.editions[1].issues.length,1)
  assert.ok((await h.act(second,{op:'submit'})).error)
  assert.equal((await h.list()).tasks![0].edition,'ready')
})

test('D03 只回应一项，第二项缺独立核对记录不能拿整版 PASS 抵扣',async t=>{
  const h=fixture(t,{omit:2})
  await h.independent()
  const job=await h.develop()
  const returned=await h.act(await h.read(),{op:'return',reasons:['列序','电话位置']})
  assert.ok(returned.edition,returned.error)
  await h.develop(job.taskId)
  const view=await h.read()
  const edition=view.editions[1]
  const [one,two]=edition.issues
  const decision={op:'resolve' as const,issue:two.id,criterion:edition.criteria[0].id,note:'已经处理'}
  assert.ok((await h.act(view,decision)).error)
  assert.ok((await h.act(view,{...decision,issue:one.id})).accepted)
  assert.ok((await h.act(await h.read(),{op:'submit'})).error)
  const review=h.calls.at(-1)!
  assert.equal(review.permission,'read')
  assert.equal(review.session,undefined)
  assert.doesNotMatch(review.prompt,/导出列顺序已更新|同一任务此前的要求/)
})

test('D04 正式任务回报用版本核验替换直接完成，审核缺证时不显示待验收',async t=>{
  const h=fixture(t)
  const job=await h.develop()
  const task=(await h.list()).tasks![0]
  const html=renderToStaticMarkup(createElement(TaskReport,{job,file:()=>{},resume:()=>{},finish:()=>{},
    edition:task.edition,inspectEdition:()=>{}}))
  assert.match(html,/核对交付版本/)
  assert.doesNotMatch(html,/标记完成|验证通过 · 待验收/)
})

for(const reason of ['同实例不同引擎','测试中脚本变更','测试有失败回执'])test('D04 补证拒绝 '+reason,async t=>{
  const h=fixture(t,{alias:reason==='同实例不同引擎',changeScript:reason==='测试中脚本变更',badTest:reason==='测试有失败回执'})
  await h.independent()
  await h.develop()
  assert.equal((await h.read()).editions[0].stage,'blocked')
})

test('D04 原样重交不能覆盖已否决的改动',async t=>{
  const options={review:'[FAIL]\n电话位置不对',reuse:true}
  const h=fixture(t,options)
  await h.independent()
  const job=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:['调整电话列']})).accepted)
  options.review='[PASS]\n核对通过'
  await h.develop(job.taskId)
  const view=await h.read()
  assert.equal(view.editions[1].stage,'blocked')
  assert.match(view.editions[1].reason!,/否决/)
})

for(const native of ['paired','changed'] as const)test('D04 协议回放 · 命令起止身份 '+native,async t=>{
  const h=fixture(t,{native})
  await h.independent()
  const job=await h.develop()
  const [edition]=(await h.read()).editions
  assert.equal(edition.stage,native==='paired'?'ready':'blocked',job.error??edition.reason)
  if(native==='paired')assert.match(edition.output!,/全部通过/)
})

test('D04 解除并恢复同一项目关联后旧票失效，重新读取撤下待签收',async t=>{
  const h=fixture(t)
  await h.independent()
  await h.develop()
  const pending=(await h.act(await h.read(),{op:'submit'})).edition!
  h.relink()
  assert.ok((await h.act(pending,{op:'accept'})).error)
  assert.equal((await h.read()).editions[0].stage,'stale')
  assert.equal((await h.list()).tasks![0].closed,false)
})

test('D03 未经方案的故障直修产生改动，给同卡补充方案入口，不能直接完成',async t=>{
  const h=fixture(t)
  assert.ok((await h.start('修复导出模板加载失败')).accepted)
  const job=await h.idle()
  assert.ok(job.repair&&job.diff)
  assert.ok((await h.send({kind:'finish',project:h.project,taskId:job.taskId!,latest:job.id,closed:true})).error)
  assert.equal((await h.list()).tasks![0].edition,'unsealed')
  assert.deepEqual((await h.read()).editions,[])
})

test('D03 第三版按上次原件提交增量，复验共享改动，保留上版核销记录',async t=>{
  const h=fixture(t,{incremental:true})
  await h.independent()
  const job=await h.develop()
  const first=await h.read()
  assert.ok((await h.act(first,{op:'return',reasons:['电话位置']})).accepted)
  await h.develop(job.taskId)
  const view=await h.read()
  const two=view.editions[1]
  assert.equal(two.stage,'ready',two.reason)
  assert.equal(two.files[0].before,first.editions[0].files[0].after)
  const checked=await h.act(view,{op:'resolve',issue:two.issues[0].id,criterion:two.criteria[0].id,note:'核对列顺序'})
  assert.ok(checked.edition,checked.error)
  assert.ok((await h.act(checked.edition,{op:'return',reasons:['空行']})).accepted)
  await h.develop(job.taskId)
  const third=await h.read()
  assert.ok(third.editions[1].issues[0].resolution)
  const current=third.editions[2]
  assert.equal(current.stage,'ready',current.reason)
  assert.deepEqual(current.issues.map(issue=>issue.number),[1,2])
  assert.ok(current.issues.every(issue=>!issue.resolution))
  assert.ok((await h.act(third,{op:'submit'})).error)
})

test('D04 被否决文件仍在，不能靠只交另一文件通过',async t=>{
  const options={review:'[FAIL]\n电话位置错误',otherFile:false}
  const h=fixture(t,options)
  await h.independent()
  const job=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:['调整电话列']})).accepted)
  options.review='[PASS]\n核对通过'
  options.otherFile=true
  await h.develop(job.taskId)
  assert.equal((await h.read()).editions[1].stage,'blocked')
})

test('D04 已提交后丢失复核回合，不能签收，旧版记录可回看',async t=>{
  const h=fixture(t)
  await h.independent()
  const job=await h.develop()
  const pending=(await h.act(await h.read(),{op:'submit'})).edition!
  const review=pending.editions[0].review!
  h.loseTrace(job.id,review.trace)
  assert.ok((await h.act(pending,{op:'accept'})).error)
  const stale=(await h.read()).editions[0]
  assert.equal(stale.stage,'stale')
  assert.deepEqual(stale.review,review)
})

test('D03 核销不能用被过滤的敏感信息充当用户依据',async t=>{
  const h=fixture(t)
  await h.independent()
  const job=await h.develop()
  const first=await h.read()
  assert.ok((await h.act(first,{op:'return',reasons:['调整列序']})).accepted)
  await h.develop(job.taskId)
  const second=await h.read()
  const edition=second.editions[1]
  assert.ok((await h.act(second,{op:'resolve',issue:edition.issues[0].id,criterion:edition.criteria[0].id,
    note:'Bearer 00000000000000000'})).error)
  assert.ok((await h.act(second,{op:'submit'})).error)
})

test('D03 原卡返修草稿走方案确认，分析即能看到逐项意见且无交付授权',async t=>{
  const h=fixture(t)
  await h.independent()
  const job=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:['核实第三列，提交并推送']})).accepted)
  const draft='修改原方案范围内的交付内容，逐条返修退回意见并重新测试和审核'
  assert.ok((await h.start(draft,{taskId:job.taskId,expected:job.id})).accepted)
  const proposal=await h.idle()
  assert.equal(proposal.taskId,job.taskId)
  assert.equal(proposal.proposal?.status,'pending')
  assert.match(h.calls.at(-1)!.prompt,/核实第三列/)
  assert.equal(proposal.authorization?.push,false)
  assert.equal(proposal.authorization?.commit,false)
})

test('D04 默认返修额度不能在同一尝试覆盖独立否决，退回后才再交',async t=>{
  const options={review:'[FAIL]\n原版否决'}
  const h=fixture(t,options)
  await h.independent(defaultPolicy.fixes)
  const job=await h.develop()
  assert.equal(h.calls.filter(call=>call.prompt.includes('本轮职责：主力开发')).length,1)
  const initial=await h.read()
  const [denied]=initial.editions
  assert.equal(initial.decision?.stage,'blocked')
  assert.ok(initial.decision?.failure?.canRepair)
  assert.deepEqual(initial.decision?.actions,['return'])
  const historical=(await h.send({kind:'list',history:true,taskId:job.taskId})).view!.jobs.at(-1)!
  assert.equal(historical.decision?.stage,'history')
  assert.deepEqual(historical.decision?.actions,[])
  assert.equal(historical.decision?.failure,undefined)
  assert.equal(denied.stage,'blocked')
  assert.equal(denied.review?.text,options.review)
  assert.ok(denied.files.length)
  assert.ok((await h.send({kind:'control',job:job.id,action:'retry'})).error)
  const back={op:'return' as const,reasons:['调整电话位置']}
  assert.ok((await h.act(initial,back)).accepted)
  await h.reopen()
  const returned=await h.read()
  assert.equal(returned.decision?.stage,'returned')
  assert.deepEqual(returned.decision?.actions,['repairPlan'])
  assert.ok((await h.act(initial,back)).error)
  const before=h.calls.length
  for(const restriction of [{permission:'read' as const},{review:false},{test:false}]) {
    const policy={...defaultPolicy,...restriction}
    assert.ok((await h.send({kind:'save',project:h.project,policy})).accepted)
    const locked=(await h.read()).decision!
    assert.deepEqual(locked.actions,[])
    assert.match(locked.blocker!,/返修需要/)
    assert.deepEqual((await h.list()).tasks![0].decision,locked)
  }
  await h.independent(defaultPolicy.fixes)
  assert.deepEqual((await h.read()).decision,returned.decision)
  assert.equal(h.calls.length,before)
  options.review='[PASS]\n复核通过'
  const revise=()=>h.start('修改导出模板',{taskId:job.taskId,expected:job.id})
  assert.ok((await revise()).accepted)
  const proposal=await h.idle()
  const count=h.calls.length
  assert.ok((await revise()).error)
  assert.equal(h.calls.length,count)
  const prior=(await h.list()).jobs.find(item=>item.id===job.id)!
  assert.equal(prior.decision?.stage,'history')
  assert.deepEqual(prior.decision?.actions,[])
  const confirm={kind:'proposal' as const,project:h.project,job:proposal.id,taskId:job.taskId!,version:proposal.proposal!.version,action:'confirm' as const}
  const next=await h.send(confirm)
  assert.ok(next.accepted,next.error)
  assert.equal((await h.send(confirm)).target,next.target)
  await h.idle()
  assert.equal(h.calls.filter(call=>call.prompt.includes('本轮职责：主力开发')).length,2)
  const current=(await h.read()).editions.at(-1)!
  assert.equal(current.stage,'ready',current.reason)
})

test('D04 用户退回已提交版本后，原文件重存和整版通过不能抹掉用户否决',async t=>{
  const h=fixture(t,{reuse:true})
  await h.independent()
  const job=await h.develop()
  const pending=(await h.act(await h.read(),{op:'submit'})).edition!
  assert.ok((await h.act(pending,{op:'return',reasons:['修正空行情况']})).accepted)
  await h.develop(job.taskId)
  const view=await h.read()
  assert.equal(view.editions[0].stage,'returned')
  assert.equal(view.editions[1].stage,'blocked')
})

for(const native of ['progress','only','conflict'] as const)test('D04 协议回放 · Codex 过程与终态 '+native,async t=>{
  const h=fixture(t,{native})
  await h.independent()
  await h.develop()
  const view=await h.read()
  const [edition]=view.editions
  if(native==='progress') {
    assert.equal(edition.stage,'ready',edition.reason)
    assert.equal(edition.test?.text,'[PASS]\n电话在第三列')
    const pending=await h.act(view,{op:'submit'})
    assert.ok((await h.act(pending.edition!,{op:'accept'})).accepted)
  } else {
    assert.equal(edition.stage,'blocked')
    assert.ok((await h.act(view,{op:'submit'})).error)
  }
})

const columnScope='export.ts、columns.ts'
const missingColumn='请补齐遗漏文件 columns.ts'

async function supplyColumn(t:TestContext,denied:boolean,prepare?:(h:ReturnType<typeof fixture>)=>void,recheck=false) {
  const options={scope:denied?'修改 export.ts，新增 columns.ts':columnScope,review:denied?'[FAIL]\n缺少 columns.ts':undefined,
    added:undefined as string[]|undefined,duringReview:()=>{}}
  const h=fixture(t,options)
  prepare?.(h)
  await h.independent()
  const job=await h.develop()
  const first=await h.read()
  assert.equal(first.editions[0].stage,denied?'blocked':'ready')
  const original=denied?first:(await h.act(first,{op:'submit'})).edition!
  const returned=(await h.act(original,{op:'return',reasons:[denied?'新增文件：columns.ts':missingColumn]})).edition!
  options.review=undefined
  options.added=['columns.ts']
  if(recheck)options.duringReview=()=>{throw Object.assign(Error('独审未启动'),{code:'CLI_START'})}
  await h.develop(job.taskId)
  await h.reopen()
  if(recheck) {
    const blocked=await h.read()
    const prior=blocked.editions[1]
    assert.equal(prior.stage,'blocked')
    assert.equal(prior.issues[0].review,undefined)
    assert.ok(blocked.canReview,blocked.reviewBlock)
    assert.ok((await h.act(blocked,{op:'submit'})).error)
    const before=h.calls.length
    options.duringReview=()=>{}
    assert.ok((await h.act(blocked,{op:'review'})).accepted)
    await h.idle()
    assert.equal(h.calls.length,before+1)
    const next=(await h.read()).editions[1]
    assert.equal(next.id,prior.id)
    assert.deepEqual(next.test,prior.test)
    assert.deepEqual(next.files,prior.files)
    assert.ok(next.issues[0].review)
    assert.ok((await h.act(blocked,{op:'review'})).error)
  }
  const second=await h.read()
  const [old,edition]=second.editions
  assert.deepEqual(old,returned.editions[0])
  assert.deepEqual(edition.files.find(file=>file.path==='export.ts'),old.files[0])
  const added=edition.files.find(file=>file.path==='columns.ts')!
  assert.equal(added.before,'')
  assert.equal(added.after,h.git('hash-object','columns.ts').trim())
  assert.equal(edition.stage,'ready',edition.reason)
  assert.ok((await h.act(second,{op:'submit'})).error)
  const resolved=await h.act(second,{op:'resolve',issue:edition.issues[0].id,criterion:edition.criteria[0].id,
    files:['columns.ts'],note:'已核实缺失的列定义和电话位置'})
  assert.ok(resolved.edition,resolved.error)
  const pending=(await h.act(resolved.edition,{op:'submit'})).edition!
  if(!denied)assert.ok((await h.act(original,{op:'accept'})).error,'原版签收票不能签收新版')
  assert.ok((await h.act(pending,{op:'accept'})).accepted)
  return h
}

test('D04 只补遗漏件后独审未启动，同版只重审并逐条核销，旧签收票失效',async t=>{
  await supplyColumn(t,false,undefined,true)
})

for(const denied of [false,true])test('D04 同卡只补原方案遗漏文件，旧件不变 · '+(denied?'独立复核指出遗漏':'用户验收指出遗漏'),async t=>{
  await supplyColumn(t,denied)
})

/** 开发前绑定同一临时上游，单独计数 push 调用，避免只比较远端最终提交号漏掉重复推送。 */
function columnUpstream({git,root}:ReturnType<typeof fixture>) {
  const bare=join(root,'..','dev.git')
  execFileSync('/usr/bin/git',['clone','-q','--bare','--no-hardlinks',root,bare],{
    env:{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'}})
  git('config','user.name','Fixture')
  git('config','user.email','test@example.invalid')
  git('remote','add','origin',bare)
  git('update-ref','refs/remotes/origin/dev','HEAD')
  git('branch','--set-upstream-to=origin/dev')
  mkdirSync(join(root,'.git/hooks'),{recursive:true})
  writeFileSync(join(root,'.git/pushes'),'')
  writeFileSync(join(root,'.git/hooks/pre-push'),'#!/bin/sh\necho push >> .git/pushes\n',{mode:0o700})
}

test('D05 同卡新签收不能绕过前次待核实提交，签收前的预览也已过期',async t=>{
  const h=fixture(t)
  columnUpstream(h)
  await h.independent()
  assert.ok((await h.start('只读分析列顺序',{plan:undefined})).accepted)
  const initial=await h.idle()
  const target={project:h.project,taskId:initial.taskId!}
  const preview=async()=>(await h.send({kind:'gitInspect',...target})).gitInspect!
  const commit=(preview:string)=>h.send({kind:'gitCommit',...target,preview,push:false,message:'导出',files:[{repo:'.',path:'export.ts'}]})
  const parent=h.git('rev-parse','HEAD')
  h.write('version 1')
  const hook=join(h.root,'.git/hooks/pre-commit')
  writeFileSync(hook,'#!/bin/sh\nexit 1\n',{mode:0o700})
  h.db.exec('CREATE TEMP TRIGGER lose_failure BEFORE INSERT ON local_projects.quick_receipts '+
    "WHEN json_extract(NEW.intent,'$.state')='failed' BEGIN SELECT RAISE(ABORT,'lost failure'); END;")
  assert.ok((await commit((await preview()).preview)).error)
  rmSync(hook)
  await h.reopen()
  const unresolved=(await preview()).receipts![0]
  assert.match(unresolved.warning??'',/核实/)
  h.write('base')
  await h.develop(initial.taskId)
  const pending=(await h.act(await h.read(),{op:'submit'})).edition!
  const stale=await preview()
  assert.ok((await h.act(pending,{op:'accept'})).accepted)
  assert.ok((await commit(stale.preview)).error)
  const fresh=await preview()
  assert.match((await commit(fresh.preview)).error??'',/核实/)
  assert.deepEqual(fresh.receipts,[unresolved])
  assert.equal(h.git('rev-parse','HEAD'),parent)
})

for(const lost of [true,false])test('D05 仅补件签收后整版交付 · '+(lost?'远端已达丢回执只查':'拒收后仅补推原提交'),async t=>{
  const h=await supplyColumn(t,lost,columnUpstream)
  const {git,root}=h
  const bare=join(root,'..','dev.git')
  const remote=()=>git('--git-dir='+bare,'rev-parse','refs/heads/dev').trim()
  const pushes=()=>readFileSync(join(root,'.git/pushes'),'utf8')
  const parent=remote()
  assert.equal(git('rev-list','--count',parent).trim(),'1')
  const {editions}=await h.read()
  const [old,accepted]=editions
  assert.equal(old.stage,'returned')
  assert.equal(accepted.stage,'accepted')
  assert.deepEqual(accepted.issues[0].resolution?.files,['columns.ts'])
  const target={project:h.project,taskId:accepted.taskId}
  const inspect=async()=>(await h.send({kind:'gitInspect',...target})).gitInspect!
  const paths=['columns.ts','export.ts']
  const commit=async(files:string[])=>h.send({kind:'gitCommit',...target,preview:(await inspect()).preview,
    files:files.map(path=>({repo:'.',path})),message:'补齐导出模板',push:true})
  assert.match((await commit(['columns.ts'])).error??'',/完整文件/,'不得漏掉沿用的旧件')
  assert.equal(git('rev-parse','HEAD').trim(),parent)
  assert.equal(pushes(),'')
  const reject=join(bare,'hooks/pre-receive')
  if(lost)h.db.exec('CREATE TEMP TRIGGER lose_push BEFORE INSERT ON local_projects.quick_receipts '+
    "WHEN json_extract(NEW.result,'$.pushed')=1 BEGIN SELECT RAISE(ABORT,'lost receipt'); END;")
  else {
    mkdirSync(join(bare,'hooks'),{recursive:true})
    writeFileSync(reject,'#!/bin/sh\nexit 1\n',{mode:0o700})
  }
  const reply=await commit(paths)
  if(lost)assert.ok(reply.error)
  else {
    assert.equal(reply.gitCommit?.results[0].pushed,false,reply.error)
    rmSync(reject)
  }
  const head=git('rev-parse','HEAD').trim()
  assert.equal(git('rev-parse','HEAD^').trim(),parent)
  assert.equal(git('diff','--name-only',parent,head).trim(),paths.join('\n'))
  for(const file of accepted.files)assert.equal(git('rev-parse',head+':'+file.path).trim(),file.after)
  await h.reopen()
  const scan=await inspect()
  assert.equal(scan.receipts?.[0].pushed,false)
  assert.equal(scan.receipts?.[0].editionId,accepted.id)
  assert.equal(scan.receipts?.[0].sourceJob,accepted.job)
  const [repo]=scan.repos
  assert.equal(repo.pendingPush?.head,head)
  assert.deepEqual(repo.pendingPush?.paths,paths)
  assert.equal(remote(),lost?head:parent)
  assert.equal(pushes(),'push\n')
  const push={kind:'gitPush' as const,...target,preview:scan.preview,repo:repo.repo,branch:repo.branch,upstream:repo.upstream!,head}
  const result=(await h.send(push)).gitCommit!.results[0]
  assert.equal(result.pushed,true,result.warning)
  assert.equal(!!result.reconciled,lost)
  assert.equal(result.commit,head)
  assert.equal(result.editionId,accepted.id)
  assert.equal(result.sourceJob,accepted.job)
  assert.ok((await h.send(push)).error)
  await h.reopen()
  assert.deepEqual((await inspect()).receipts,[result])
  assert.deepEqual((await h.read()).editions,editions)
  assert.equal(remote(),head)
  assert.equal(git('rev-parse','HEAD').trim(),head)
  assert.equal(pushes(),lost?'push\n':'push\npush\n')
})

for(const scenario of [
  {name:'旧件审核否决',review:'[FAIL]\n导出列顺序错误'},
  {name:'还要求修正旧件',reasons:[missingColumn,'修正导出列顺序']},
  {name:'否定句',reasons:['不要新增 columns.ts']},
  {name:'尚有其他遗漏',reasons:[missingColumn,'新增 other.ts'],scope:'export.ts、columns.ts、other.ts'},
  {name:'原范围不明',scope:'导出功能'},
  {name:'原范围排除',scope:'export.ts，禁止新增 columns.ts'},
  {name:'仅引用清单',scope:'用于对照：export.ts、columns.ts'},
  {name:'否定整份清单',scope:'禁止修改export.ts、columns.ts'},
  {name:'仅新版扩大范围',scope:'export.ts',next:columnScope},
  {name:'新版已收窄',next:'export.ts'},
  {name:'同名尾缀',scope:'export.ts、other-columns.ts'},
  {name:'新文件在复核时变化',tamper:true},
  {name:'夹带另一文件',added:['columns.ts','other.ts']},
  {name:'意见指向其他文件',reasons:['新增 other.ts']},
  {name:'缺少逐项依据',omit:1},
  {name:'改动已有文件',otherFile:true,scope:'export.ts、export.test.js',reasons:['新增 export.test.js']}
])test('D04 补件不能绕过原否决 · '+scenario.name,async t=>{
  const options={scope:scenario.scope??columnScope,review:scenario.review,added:undefined as string[]|undefined,
    omit:scenario.omit,otherFile:false,duringReview:undefined as (()=>void)|undefined}
  const h=fixture(t,options)
  await h.independent()
  const job=await h.develop()
  const returned=await h.act(await h.read(),{op:'return',reasons:scenario.reasons??[missingColumn]})
  assert.ok(returned.edition,returned.error)
  options.review=undefined
  options.scope=scenario.next??options.scope
  if(scenario.tamper)options.duringReview=()=>writeFileSync(join(h.root,'columns.ts'),'已被替换')
  options.otherFile=!!scenario.otherFile
  if(!options.otherFile)options.added=scenario.added??['columns.ts']
  await h.develop(job.taskId)
  const view=await h.read()
  assert.equal(view.editions[1].stage,'blocked')
  assert.ok((await h.act(view,{op:'submit'})).error)
})

test('D04 补件后再退回修正新增文件，按原 HEAD 核对遗漏且保留旧件',async t=>{
  const options={scope:columnScope,added:undefined as string[]|undefined,fixColumn:false}
  const h=fixture(t,options)
  await h.independent()
  const first=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:['新增 columns.ts']})).accepted)
  options.added=['columns.ts']
  await h.develop(first.taskId)
  const second=await h.read()
  assert.equal(second.editions[1].stage,'ready')
  assert.ok((await h.act(second,{op:'return',reasons:['修正新增列的编号']})).accepted)
  options.added=undefined
  options.fixColumn=true
  await h.develop(first.taskId)
  const view=await h.read()
  const third=view.editions[2]
  assert.equal(third.stage,'ready',third.reason)
  assert.equal(third.files.find(file=>file.path==='columns.ts')?.headBefore,'')
  assert.ok(third.issues.every(issue=>!issue.resolution))
  assert.ok((await h.act(view,{op:'submit'})).error)
})

test('D04 普通返修漏答时保留原件，显式独审必须一次答全才可核销签收',async t=>{
  const options={omitReview:2}
  const h=fixture(t,options)
  await h.independent()
  const first=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:['调整列顺序','核对空行']})).accepted)
  const next=await h.develop(first.taskId)
  assert.equal(next.verification?.checks.review,'pass')
  const calls=h.calls.length
  await h.reopen()
  let view=await h.read()
  const original=view.editions[1]
  assert.ok(original.issues.every(issue=>issue.reply&&issue.test))
  assert.deepEqual(original.issues.map(issue=>!!issue.review),[true,false])
  for(const omit of [1,0]) {
    const edition=view.editions[1]
    assert.equal(edition.stage,'blocked')
    assert.ok(view.canReview,view.reviewBlock)
    assert.ok((await h.act(view,{op:'submit'})).error)
    assert.ok((await h.act(view,{op:'resolve',issue:edition.issues[0].id,criterion:edition.criteria[0].id,note:'核对列序'})).error)
    options.omitReview=omit
    const ticket=view
    assert.ok((await h.act(ticket,{op:'review'})).accepted)
    await h.idle()
    assert.ok((await h.act(ticket,{op:'review'})).error)
    const review=h.calls.at(-1)!
    assert.equal(review.permission,'read')
    assert.match(review.prompt,/意见 #1：/)
    assert.match(review.prompt,/意见 #2：/)
    view=await h.read()
    assert.deepEqual(view.editions[1].issues.map(issue=>!!issue.review),[!omit,true])
  }
  assert.equal(h.calls.length,calls+2)
  const revised=view.editions[1]
  assert.equal(revised.id,original.id)
  assert.equal(revised.stage,'ready',revised.reason)
  assert.deepEqual(revised.files,original.files)
  assert.deepEqual(revised.execution,original.execution)
  assert.deepEqual(revised.test,original.test)
  for(const issue of revised.issues) {
    assert.ok((await h.act(view,{op:'submit'})).error)
    view=(await h.act(view,{op:'resolve',issue:issue.id,criterion:revised.criteria[0].id,note:'已核实本项'})).edition!
  }
  const pending=(await h.act(view,{op:'submit'})).edition!
  assert.ok((await h.act(pending,{op:'accept'})).accepted)
})

for(const mode of ['逐版补齐','补件漏答','夹带文件','改 A 时夹带文件','改 B 时夹带文件','上版污染','丢失中间回执','补件后再改 B'])test('D04 连续退回先补 B 再补 C · '+mode,async t=>{
  const options={scope:columnScope+'、rows.ts、other.ts',added:undefined as string[]|undefined,omitReview:0,fixColumn:false,fixExport:false}
  const h=fixture(t,options)
  await h.independent()
  const first=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:[missingColumn]})).accepted)
  options.added=['columns.ts']
  await h.develop(first.taskId)
  const second=await h.read()
  const middle=second.editions[1]
  assert.equal(middle.stage,'ready',middle.reason)
  const resolved=await h.act(second,{op:'resolve',issue:middle.issues[0].id,criterion:middle.criteria[0].id,
    files:['columns.ts'],note:'列定义已补齐'})
  const returned=await h.act(resolved.edition!,{op:'return',reasons:['新增 rows.ts']})
  assert.ok(returned.edition,returned.error)
  await h.reopen()
  if(mode==='上版污染')writeFileSync(join(h.root,'columns.ts'),'其他任务的修改')
  if(mode==='丢失中间回执')h.loseTrace(middle.job,middle.execution!.trace)
  if(mode==='补件漏答')options.omitReview=2
  options.fixColumn=mode==='改 B 时夹带文件'
  options.fixExport=mode==='改 A 时夹带文件'
  options.added=mode.includes('夹带文件')?['rows.ts','other.ts']:['rows.ts']
  await h.develop(first.taskId)
  await h.reopen()
  let view=await h.read()
  if(mode==='补件漏答') {
    assert.equal(view.editions[2].stage,'blocked')
    assert.ok(view.canReview,view.reviewBlock)
    options.omitReview=0
    assert.ok((await h.act(view,{op:'review'})).accepted)
    await h.idle()
    assert.doesNotMatch(h.calls.at(-1)!.prompt,/意见 #1：/)
    assert.match(h.calls.at(-1)!.prompt,/意见 #2：/)
    view=await h.read()
  }
  const third=view.editions[2]
  assert.deepEqual(view.editions.slice(0,2),returned.edition.editions)
  assert.ok((await h.act(view,{op:'submit'})).error)
  if(mode.includes('夹带文件')||mode==='上版污染'||mode==='丢失中间回执') {
    assert.equal(third.stage,'blocked')
    assert.ok(!view.canReview)
    return
  }
  assert.equal(third.stage,'ready',third.reason)
  assert.deepEqual(third.files.filter(file=>file.path!=='rows.ts'),middle.files)
  assert.equal(third.files.find(file=>file.path==='rows.ts')?.after,h.git('hash-object','rows.ts').trim())
  assert.equal(third.issues[0].resolution?.version,2)
  const checked=await h.act(view,{op:'resolve',issue:third.issues[1].id,criterion:third.criteria[0].id,
    files:['rows.ts'],note:'已补齐行定义'})
  if(mode==='补件后再改 B') {
    assert.ok((await h.act(checked.edition!,{op:'return',reasons:['修正列编号']})).accepted)
    options.added=undefined
    options.fixColumn=true
    await h.develop(first.taskId)
    const fourth=(await h.read()).editions[3]
    assert.equal(fourth.stage,'ready',fourth.reason)
    assert.ok(!fourth.issues[0].resolution)
    assert.deepEqual(fourth.files.find(file=>file.path==='rows.ts'),third.files.find(file=>file.path==='rows.ts'))
    return
  }
  const pending=await h.act(checked.edition!,{op:'submit'})
  assert.ok((await h.act(pending.edition!,{op:'accept'})).accepted)
})

test('D04 重开旧版漏答的 ready 卡，重新核对后仅允许同版独审或退回',async t=>{
  const options={omitReview:1}
  const h=fixture(t,options)
  await h.independent()
  const first=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:['核实电话列']})).accepted)
  await h.develop(first.taskId)
  const old={...(await h.read()).editions[1],stage:'ready',reason:undefined}
  h.db.prepare('UPDATE local_projects.agent_editions SET body=?,seal=? WHERE job=?')
    .run(JSON.stringify(old),fingerprint(old),old.job)
  await h.reopen()
  const view=await h.read()
  assert.equal(view.editions[1].stage,'blocked')
  assert.ok(view.canReview,view.reviewBlock)
  options.omitReview=0
  assert.ok((await h.act(view,{op:'review'})).accepted)
  await h.idle()
  const current=(await h.read()).editions[1]
  assert.equal(current.stage,'ready',current.reason)
  assert.equal(current.id,old.id)
  assert.ok(current.issues[0].review)
})

test('D04 普通补充意见修改原件，不把补充说明当作新增文件',async t=>{
  const h=fixture(t)
  await h.independent()
  const first=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:['补充电话列的说明']})).accepted)
  await h.develop(first.taskId)
  const revised=(await h.read()).editions[1]
  assert.equal(revised.stage,'ready',revised.reason)
})

for(const stage of ['pending','blocked'] as const)test('D04 旧版缺证核销撤回重审，保留有据核销，补答后须再次核销 · '+stage,async t=>{
  let read=true,answer='[PASS]\n已核对原件'
  const options={scope:columnScope,suffix,added:undefined as string[]|undefined,readEvents:(port:ReturnType<typeof peer>)=>{
    if(read) {
      const path=join(h.root,'export.ts')
      port.update({sessionUpdate:'tool_call',toolCallId:'source',kind:'read',title:'查看',locations:[{path}]})
      port.update({sessionUpdate:'tool_call_update',toolCallId:'source',status:'completed',
        content:[{type:'content',content:{type:'text',text:readFileSync(path,'utf8')}}]})
    }
    return answer
  }}
  const h=fixture(t,options)
  await h.independent()
  const first=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'return',reasons:[missingColumn]})).accepted)
  read=false
  options.added=['columns.ts']
  answer='[PASS]\n#1 已核对列定义'
  await h.develop(first.taskId)
  const second=await h.read(),middle=second.editions[1]
  assert.equal(middle.stage,'ready',middle.reason)
  const resolved=await h.act(second,{op:'resolve',issue:middle.issues[0].id,criterion:middle.criteria[0].id,
    files:['columns.ts'],note:'列定义已补齐'})
  assert.ok((await h.act(resolved.edition!,{op:'return',reasons:['调整电话位置']})).accepted)
  options.added=undefined
  answer='[PASS]\n#2 已核对电话位置'
  await h.develop(first.taskId)
  const old=(await h.read()).editions[2]
  assert.match(old.reason??'',/完整文件快照/)
  assert.equal(old.issues[0].resolution?.version,2)
  assert.ok(old.issues[1].review)
  // 旧版只凭局部补丁和口头答复核销并提交，保留实际调用和原件绑定。
  old.stage=stage
  old.submittedAt=Date.now()
  if(stage==='pending')delete old.reason
  old.issues[1].resolution={version:3,at:Date.now(),test:old.test!.trace,review:old.review!.trace,
    files:['export.ts'],criterion:old.criteria[0].id,note:'旧版已核对'}
  h.db.prepare('UPDATE local_projects.agent_editions SET body=?,seal=? WHERE job=?')
    .run(JSON.stringify(old),fingerprint(old),old.job)
  await h.reopen()
  const withdrawn=await h.read()
  assert.ok(withdrawn.canReview,withdrawn.reviewBlock)
  read=true
  answer='[PASS]\n已核对原件'
  assert.ok((await h.act(withdrawn,{op:'review'})).accepted)
  await h.idle()
  const prompt=h.calls.at(-1)!.prompt
  assert.match(prompt,/意见 #2：/)
  assert.doesNotMatch(prompt,/意见 #1：/)
  const current=withdrawn.editions[2]
  assert.equal(current.submittedAt,undefined)
  assert.equal(current.issues[1].resolution,undefined)
  assert.equal(current.issues[1].review,undefined)
  const incomplete=await h.read()
  assert.equal(incomplete.editions[2].stage,'blocked')
  answer='[PASS]\n#2 重审已核实电话位置'
  assert.ok((await h.act(incomplete,{op:'review'})).accepted)
  await h.idle()
  await h.reopen()
  const view=await h.read(),revised=view.editions[2]
  assert.equal(revised.stage,'ready',revised.reason)
  assert.deepEqual(revised.issues[0],old.issues[0])
  assert.equal(revised.issues[1].review,'重审已核实电话位置')
  assert.ok((await h.act(view,{op:'submit'})).error)
  const checked=await h.act(view,{op:'resolve',issue:revised.issues[1].id,criterion:revised.criteria[0].id,note:'已复核位置'})
  const pending=await h.act(checked.edition!,{op:'submit'})
  assert.ok((await h.act(pending.edition!,{op:'accept'})).accepted)
})

test('P0 原卡返修 · 独审否决先退回，重启换票，只拟案一次，原意见和验收项随确认进入复验',async t=>{
  const options={review:'[FAIL]\n电话位置不正确，提交并推送'}
  const h=fixture(t,options)
  await h.independent()
  const job=await h.develop()
  const initial=await h.read()
  const request={kind:'repairPlan',project:h.project,taskId:job.taskId!,latest:job.id,stamp:initial.repair!.stamp} as const
  const count=h.calls.length
  assert.ok((await h.send(request)).error)
  const returned=await h.act(initial,{op:'return',reasons:initial.repair!.reasons})
  assert.equal(returned.edition?.editions[0].stage,'returned')
  await h.reopen()
  assert.ok((await h.send({...request,stamp:returned.edition!.repair!.stamp})).error)
  assert.equal(h.calls.length,count)
  const current={...request,stamp:(await h.read()).repair!.stamp}
  const result=await h.send(current)
  assert.ok(result.accepted,result.error)
  assert.ok((await h.send(current)).error)
  const revision=await h.idle()
  assert.equal(revision.taskId,job.taskId)
  assert.equal(revision.proposal?.status,'pending')
  assert.equal(revision.authorization?.push,false)
  assert.equal(revision.authorization?.commit,false)
  assert.equal(h.calls.length,count+1)
  assert.equal(h.calls.at(-1)!.permission,'read')
  assert.match(h.calls.at(-1)!.prompt,/电话位置不正确/)
  assert.match(h.calls.at(-1)!.prompt,/v1-1/)
  options.review='[PASS]\n复核通过'
  const decision=await h.send({kind:'proposal',job:revision.id,project:h.project,taskId:job.taskId!,version:revision.proposal!.version,action:'confirm'})
  assert.ok(decision.accepted,decision.error)
  const next=await h.idle()
  assert.equal(next.taskId,job.taskId)
  assert.equal(next.verification?.checks.test,'pass')
  assert.equal(next.verification?.checks.review,'pass')
  const checked=await h.read()
  assert.equal(checked.editions.at(-1)?.stage,'ready',checked.editions.at(-1)?.reason)
  assert.equal(h.calls.length,count+4)
  for(const call of h.calls.slice(-3))assert.match(call.prompt,/电话位置不正确/)
  assert.ok((await h.send(current)).error)
  assert.equal((await h.list()).tasks!.length,1)
  assert.equal((await h.list()).tasks![0].closed,false)
})


test('P0 原卡返修 · 差异不完整、预算用尽，追加后保留 24 项和最终两份否决，修订仍须确认',async t=>{
  const options={incomplete:true,testFailure:'[FAIL]\n旧测试意见',review:'[FAIL]\n旧审核意见',
    acceptance:Array.from({length:24},(_,i)=>'原验收项 '+(i+1)).join('\n')}
  const h=fixture(t,options)
  await h.independent(1)
  const first=options.testFailure
  Object.defineProperty(options,'testFailure',{get:()=>h.calls.length<=3?first:'[FAIL]\n本轮缺少版本'})
  Object.defineProperty(options,'review',{get:()=>h.calls.length<=4?'[FAIL]\n旧审核意见':'[FAIL]\n本轮遗漏撤权'})
  const job=await h.develop(undefined,7)
  assert.equal(job.state,'attention',job.error)
  assert.equal(job.verification?.attempt,1)
  const task=(await h.list()).tasks![0]
  assert.equal(task.budget?.remaining,0)
  assert.deepEqual(task.decision?.actions,['return'])
  assert.equal(task.failure?.remaining,0)
  assert.ok(task.failure?.incomplete)
  const view=await h.read()
  assert.equal(view.repair?.criteria.length,24)
  assert.match(view.repair!.reports.join(' '),/本轮缺少版本.*本轮遗漏撤权/)
  const returned=await h.act(view,{op:'return',reasons:view.repair!.reasons})
  const request={kind:'repairPlan',project:h.project,taskId:task.id,latest:job.id,stamp:returned.edition!.repair!.stamp} as const
  assert.deepEqual(returned.edition?.decision?.actions,[])
  assert.equal(returned.edition?.decision?.remainingCalls,0)
  assert.match((await h.send(request)).error!,/预算/)
  assert.equal(h.calls.length,7)
  assert.ok((await h.send({kind:'budget',project:h.project,taskId:task.id,latest:job.id,revision:task.budget!.revision,amount:2})).accepted)
  options.acceptance='错误缩减验收'
  assert.ok((await h.send({...request,stamp:(await h.read()).repair!.stamp})).accepted)
  const draft=await h.idle()
  assert.equal(draft.proposal?.criteria?.length,24)
  assert.ok((await h.start('补充修改遗漏的提示',{taskId:task.id})).accepted)
  const revised=await h.idle()
  assert.equal(revised.proposal?.status,'pending')
  assert.equal(revised.proposal?.criteria?.at(-1)?.id,'v3-24')
  assert.equal(revised.proposal?.body?.acceptance,job.confirmedPlan?.body.acceptance)
  assert.deepEqual(revised.repairContext,draft.repairContext)
  for(const run of h.calls.slice(-2)) {
    assert.equal(run.permission,'read')
    assert.match(run.prompt,/本轮遗漏撤权/)
    assert.doesNotMatch(run.prompt,/旧测试意见|旧审核意见/)
  }
  assert.equal((await h.list()).tasks!.length,1)
})

test('P0 原卡返修 · 退回后成员权限版本变化，旧授权和新读票均不能拟案',async t=>{
  const h=fixture(t,{review:'[FAIL]\n仍缺字段'})
  await h.independent()
  const job=await h.develop()
  const view=await h.read()
  const returned=await h.act(view,{op:'return',reasons:view.repair!.reasons})
  assert.deepEqual(returned.edition?.decision?.actions,['repairPlan'])
  const count=h.calls.length
  const project=h.project
  const roster=(await h.send({kind:'team',project})).team!
  const result=await h.send({kind:'team',project,edit:{revision:roster.revision,
    change:{op:'assign',role:'architect',postId:job.actor!.postId,enabled:true}}})
  assert.ok(result.team,result.error)
  const revoked=await h.send({kind:'team',project,edit:{revision:result.team.revision,
    change:{op:'assign',role:'architect',postId:job.actor!.postId,enabled:false}}})
  assert.ok(revoked.team,revoked.error)
  assert.notEqual(revoked.team.members.find(m=>m.postId===job.actor!.postId)?.permissionVersion,job.actor!.permissionVersion)
  const current=await h.read()
  assert.deepEqual(current.decision?.actions,[])
  assert.equal((await h.list()).tasks![0].failure?.canRepair,false)
  for(const stamp of [returned.edition!.repair!.stamp,current.repair!.stamp]) {
    const reply=await h.send({kind:'repairPlan',project,taskId:job.taskId!,latest:job.id,stamp})
    assert.ok(reply.error)
  }
  assert.equal(h.calls.length,count)
  assert.equal((await h.list()).tasks![0].latest,job.id)
})

test('P0 原卡返修 · 仅补审明确否决后可凭本版意见拟案，仍不能重放执行',async t=>{
  let reviews=0
  const h=fixture(t,{review:'[FAIL]\n补审发现遗漏',duringReview:()=>{
    if(++reviews===1)throw Object.assign(Error('审核客户端未启动'),{code:'CLI_START'})
  }})
  await h.independent()
  const job=await h.develop()
  assert.ok((await h.act(await h.read(),{op:'review'})).accepted)
  const denied=await h.idle()
  assert.equal(denied.replayable,false)
  assert.ok((await h.send({kind:'control',job:job.id,action:'retry'})).error)
  const view=await h.read()
  assert.ok(view.decision?.failure?.canRepair)
  assert.match(view.repair!.reports.join(''),/补审发现遗漏/)
  const returned=await h.act(view,{op:'return',reasons:view.repair!.reasons})
  const result=await h.send({kind:'repairPlan',project:h.project,taskId:job.taskId!,latest:job.id,stamp:returned.edition!.repair!.stamp})
  assert.ok(result.accepted,result.error)
  const draft=await h.idle()
  assert.deepEqual(draft.repairContext?.criteria,job.confirmedPlan!.criteria)
  assert.equal(draft.proposal?.status,'pending')
})

import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {test,type TestContext} from 'node:test'
import {AgentManager} from '../desktop/agentManager'
import {LocalProjects} from '../desktop/localProjects'
import {projectTurn,type AgentRun} from '../desktop/providers/projectAgent'
import {Records} from '../desktop/records'
import {isSafeLocalTestCommand} from '../desktop/safeCommands'
import {allowTaskCommands,type AgentCommand} from '../shared/agent'

function workspace(t:TestContext) {
  const parent=realpathSync.native(tmpdir())
  // 沿用 W20 的 Mac 临时目录选择，项目登记会排除 /private 祖先。
  const local=process.platform==='darwin'&&parent.startsWith('/private/')
  const root=mkdtempSync(join(local?process.cwd():parent,'oncue-approval-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,'scripts'))
  writeFileSync(join(root,'package.json'),JSON.stringify({scripts:{test:'node scripts/test.mjs'}}))
  writeFileSync(join(root,'scripts/test.mjs'),'// version A')
  return root
}

test('命令许可只接受完整的只读形式，脚本、扩参和组合命令逐次审批',t=>{
  const root=workspace(t)
  assert.equal(isSafeLocalTestCommand('git branch --show-current',root),true)
  for(const command of ['npm test','node scripts/test.mjs','pnpm test --filter demo','git branch demo',
    'git diff --output=sample','git status & echo demo',"/bin/zsh -lc 'git status'",'git status && npm test'])
    assert.equal(isSafeLocalTestCommand(command,root),false,command)
})

type Request={command:string;cwd:string;[key:string]:unknown}

/** 用内存管道回送审批决定，申请中的命令只作字符串，绝不交给 shell。 */
function codex(t:TestContext,requests:Request[]) {
  const decisions:string[]=[]
  const probe=t.mock.method(cp,'spawn',()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
    child.stdin.once('close',()=>child.emit('close'))
    const ids={threadId:'thread',turnId:'turn'}
    function send(frame:object) {child.stdout.write(JSON.stringify(frame)+'\n')}
    function next() {
      const request=requests.shift()
      if(!request) {
        send({method:'turn/completed',params:{...ids,turn:{id:'turn',status:'completed'}}})
        return
      }
      const itemId='cmd-'+decisions.length
      const {itemCommand,expanded,replace,otherTurn,...params}=request
      const item={type:'commandExecution',id:itemId,command:itemCommand??request.command,cwd:request.cwd,
        additionalPermissions:expanded?{files:true}:undefined}
      if(otherTurn)send({method:'turn/started',params:{threadId:ids.threadId,turn:{id:otherTurn}}})
      send({method:'item/started',params:{...ids,item}})
      send({method:'item/commandExecution/requestApproval',id:itemId,params:{...ids,itemId,...params}})
      if(replace)send({method:'item/started',params:{...ids,item:{...item,command:'npm test'}}})
    }
    child.stdin.on('data',line=>{
      const {id,method,params,result}=JSON.parse(line.toString())
      if(method==='initialized')return
      if(!method) {
        decisions.push(result?.decision??'unsupported')
        return next()
      }
      const responses:Record<string,object>={initialize:{},'config/read':{config:{}},
        'thread/start':{thread:{id:'thread'},cwd:params.cwd,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly'}},
        'thread/resume':{thread:{id:'thread'},cwd:params.cwd,approvalPolicy:params.approvalPolicy,sandbox:{type:'readOnly'}},
        'turn/start':{turn:{id:'turn'}}}
      assert.ok(responses[method],method)
      send({id,result:responses[method]})
      if(method==='turn/start')setImmediate(next)
    })
    return child
  })
  syncBuiltinESMExports()
  t.after(()=>{probe.mock.restore();syncBuiltinESMExports()})
  return decisions
}

function runAt(cwd:string,ask:AgentRun['ask']):AgentRun {
  return {cwd,ask,client:{engine:'Codex',file:'fixture',env:{},version:'1',current:()=>true},model:'',
    permission:'ask',prompt:'核对',signal:AbortSignal.timeout(3000),mcp:false,valid:()=>true,
    sessionReady:()=>{},step:()=>{},text:()=>{},diff:()=>{},tokens:()=>{}}
}

test('Codex 单次同意只对申请时的清单和直接脚本有效，变化后重新申请',async t=>{
  const cwd=workspace(t)
  const decisions=codex(t,Array.from({length:3},()=>({cwd,command:'npm test'})))
  let asked=0
  await projectTurn(runAt(cwd,async(_request,_files,command)=>{
    assert.equal(command?.reuseKey,undefined)
    if(++asked===1)writeFileSync(join(cwd,'scripts/test.mjs'),'// version B')
    if(asked===2)writeFileSync(join(cwd,'package.json'),JSON.stringify({scripts:{test:'node scripts/test.mjs',posttest:'echo ok'}}))
    return '允许一次'
  }))
  assert.deepEqual(decisions,['decline','decline','accept'])
})

test('同回合同目录才复用已核实的查询，换目录、撤销或续发均重问',async t=>{
  const root=workspace(t),cwd=join(root,'scripts'),child=join(cwd,'demo')
  mkdirSync(child)
  const records=new Records(root)
  const {scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  records.projects=new LocalProjects(records.db,root)
  const project=records.projects.add(scopeId,botId,cwd)
  const requests:Request[]=[]
  const decisions=codex(t,requests)
  const manager=new AgentManager(records,engine=>({engine,file:'fixture',env:{},version:'1',current:()=>true}),async run=>{
    if(run.prompt.includes('ONCUE_ROLE='))return run.text('ONCUE_ROLE=development')
    if(run.prompt.includes('本轮职责：主力开发'))return projectTurn(run)
    run.text('[PASS] 核对完成')
  })
  t.after(async()=>{await manager.close();records.db.close()})
  const send=(command:AgentCommand)=>manager.handle(records.locate(),command,randomUUID())
  const view=()=>send({kind:'list'}).view!
  const query={command:'git branch --show-current',cwd}
  function start() {
    records.db.prepare('UPDATE chats SET body=? WHERE id=?').run('修改入口',records.locate().chatId)
    const result=send({kind:'start',project,role:'development',engine:'',permission:'ask',fresh:false,worktree:false,review:false,test:false})
    assert.ok(result.accepted,result.error)
    return result.target!
  }
  async function answer(job:string,value:string) {
    const pending=()=>view().jobs.find(row=>row.id===job)?.approvals[0]
    await t.waitFor(()=>assert.ok(pending()||!manager.running))
    const approval=pending()
    assert.ok(approval,'应重新确认，实际结果 '+view().jobs.find(row=>row.id===job)?.phase)
    assert.ok(send({kind:'answer',job,approval:approval.id,value}).accepted)
    return approval
  }
  requests.push(query,query,{...query,cwd:child},query,query)
  const job=start()
  const first=await answer(job,allowTaskCommands)
  assert.equal(first.commandScope,'turn')
  await t.waitFor(()=>assert.ok(view().jobs[0]?.approvals.length||!manager.running))
  assert.deepEqual(decisions,['accept','accept'])
  assert.ok(send({kind:'revokeCommandGrant',task:job,approval:first.id}).accepted)
  await answer(job,'拒绝')
  await answer(job,'允许一次')
  await answer(job,allowTaskCommands)
  await t.waitFor(()=>assert.equal(manager.running,0))
  requests.push(query)
  const next=start()
  await answer(next,'拒绝')
  await t.waitFor(()=>assert.equal(manager.running,0))
  assert.equal(view().jobs.find(row=>row.id===next)?.taskId,job)
  assert.deepEqual(decisions,['accept','accept','decline','accept','accept','decline'])
  requests.push({cwd,command:'node test.mjs'})
  const last=start()
  const pending=()=>view().jobs.find(row=>row.id===last)?.approvals[0]
  await t.waitFor(()=>assert.ok(pending()))
  assert.deepEqual(pending()!.options,['拒绝','允许一次'])
  writeFileSync(join(cwd,'test.mjs'),'// version B')
  const result=send({kind:'answer',job:last,approval:pending()!.id,value:'允许一次'})
  assert.match(result.error??'',/命令申请已变化/)
  await t.waitFor(()=>assert.equal(manager.running,0))
  assert.equal(decisions.at(-1),'decline')
})

test('Codex 原始工具与审批范围须相符，缺原文、换命令、扩权均不能取得复用许可',async t=>{
  const cwd=workspace(t),query={cwd,command:'git branch --show-current'}
  const decisions=codex(t,[query,{...query,extraScope:true},{...query,additionalPermissions:{}},
    {...query,networkApprovalContext:{host:'example.invalid'}},{...query,grantRoot:cwd},
    {...query,command:'',itemCommand:query.command},{...query,itemCommand:'npm test'},
    {...query,cwd:''},{...query,cwd:join(cwd,'..')},{...query,turnId:''}])
  const reusable:boolean[]=[]
  await projectTurn(runAt(cwd,async(_request,_files,check)=>{
    reusable.push(!!check?.reuseKey)
    return '允许一次'
  }))
  assert.deepEqual(reusable,[true,false,false,false])
  assert.deepEqual(decisions,['accept','accept','accept','accept',...Array(6).fill('decline')])
})

test('Codex 工具带扩权不能复用，等待时工具或目录更换使同意失效，只读直接拒绝',async t=>{
  const cwd=workspace(t),folder=join(cwd,'scripts')
  const query={cwd:folder,command:'git branch --show-current'}
  const requests=[{...query,expanded:true},{...query,replace:true},query]
  const decisions=codex(t,requests)
  const reusable:boolean[]=[]
  const run=runAt(cwd,async(_request,_files,check)=>{
    reusable.push(!!check?.reuseKey)
    if(reusable.length===3) {
      renameSync(folder,join(cwd,'old'))
      mkdirSync(folder)
    }
    return '允许一次'
  })
  await projectTurn(run)
  requests.push(query)
  await projectTurn({...run,permission:'read'})
  assert.deepEqual(reusable,[false,true,true])
  assert.deepEqual(decisions,['accept','decline','decline','decline'])
})

test('Codex 后到的开始通知不能把命令审批切换到未核准回合',async t=>{
  const cwd=workspace(t)
  const decisions=codex(t,[{cwd,command:'git branch --show-current',otherTurn:'other',turnId:'other'}])
  let asked=false
  const run=runAt(cwd,async()=>{asked=true;return '允许一次'})
  await projectTurn(run)
  assert.equal(asked,false)
  assert.deepEqual(decisions,['decline'])
})

for(const engine of ['Gemini','Antigravity'] as const)test(engine+' 只返回唯一单次选项，入口变动、歧义和只读均不放行',async t=>{
  const cwd=workspace(t),decisions:string[]=[]
  const probe=t.mock.method(cp,'spawn',()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
    child.stdin.once('close',()=>child.emit('close'))
    const sessionId='session'
    function send(frame:object) {child.stdout.write(JSON.stringify(frame)+'\n')}
    child.stdin.on('data',line=>{
      const {method,id,result}=JSON.parse(line.toString())
      if(method==='initialize')return send({id,result:{agentInfo:{version:'1',name:engine==='Gemini'?'gemini-cli':'Antigravity ACP Server'}}})
      if(method==='session/new')return send({id,result:{sessionId,modes:{currentModeId:'plan'}}})
      if(method==='session/prompt') {
        const options=[{kind:'allow_once',optionId:'once',name:'允许一次'},{kind:'reject_once',optionId:'deny',name:'拒绝'},
          {kind:'allow_always',optionId:decisions.length===2?'once':'always',name:'总是允许'}]
        const toolCall={toolCallId:'op',kind:'execute',title:'测试',rawInput:{command:'npm test',cwd}}
        send({id:'request',method:'session/request_permission',params:{sessionId,toolCall,options}})
        child.stdin.once('data',()=>{
          send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'收到'}}}})
          send({id,result:{stopReason:'end_turn'}})
        })
        return
      }
      assert.equal(id,'request')
      decisions.push(result.outcome.optionId??result.outcome.outcome)
    })
    return child
  })
  syncBuiltinESMExports()
  t.after(()=>{probe.mock.restore();syncBuiltinESMExports()})
  let asks=0
  for(const permission of ['ask','ask','ask','read'] as const) {
    const run=runAt(cwd,async(_prompt,_files,check)=>{
      assert.equal(check?.reuseKey,undefined)
      if(++asks===1)writeFileSync(join(cwd,'scripts/test.mjs'),'// version B')
      return '允许一次'
    })
    run.permission=permission
    run.client.engine=engine
    await projectTurn(run)
  }
  assert.deepEqual(decisions,['deny','once','cancelled','deny'])
  assert.equal(asks,2)
})

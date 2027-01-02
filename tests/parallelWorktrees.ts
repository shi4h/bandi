import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {TaskRow} from '../src/TaskRow'
import assert from 'node:assert/strict'
import cp,{execFileSync,spawnSync} from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {setImmediate as tick} from 'node:timers/promises'
import {peer} from './providerPeer'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {AgentQueue} from '../desktop/agentQueue'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {projectTurn,type AgentRun} from '../desktop/providers/projectAgent'
import {Records} from '../desktop/records'
import {defaultPolicy,type AgentCommand,type AgentPolicy} from '../shared/agent'
import type {EditionDecision,EditionView} from '../shared/workbenchDelivery'
import {missingCriteria,planCriteria} from '../shared/planCriteria'
import {commandVersion} from '../desktop/safeCommands'
import type {UnitProposal} from '../shared/ownerFlow'
import {unitPlan,workAreas} from '../desktop/leadFlow'
import {directory} from '../desktop/projectIndex'
import {fingerprint} from '../desktop/queueRecords'

function git(cwd:string,...args:string[]) {
  return execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd,encoding:'utf8',
    env:{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',
      GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'test@example.invalid'}}).trim()
}

/** 沿用 planFlow 的主会话和资源夹具。Git 仅操作本例新仓，客户端接收宿主签发的实际目录。 */
async function project(t:TestContext,turn?:(run:AgentRun)=>Promise<void>,roles?:AgentPolicy['roles'],acceptance='联测登录',
    {task='前端和后端并行开发新增登录功能',scope='前端和后端',areas=['web','api'],units,mode,pending=false,limit=12,fixes=defaultPolicy.fixes}:
      {task?:string;scope?:string;areas?:string[];units?:UnitProposal[];mode?:'auto'|'batch';pending?:boolean;limit?:number;fixes?:number}={}) {
  const parent=realpathSync.native(tmpdir())
  const dir=mkdtempSync(join(process.platform==='darwin'&&parent.startsWith('/private/')?process.cwd():parent,'d02-'))
  const root=join(dir,'sample')
  mkdirSync(root)
  git(root,'init','-q','--template=','-b','dev')
  for(const name of areas) {
    mkdirSync(join(root,name),{recursive:true})
    writeFileSync(join(root,name,'login.ts'),'base\n')
  }
  writeFileSync(join(root,'.gitattributes'),'web/normalize.ts text eol=lf\n')
  if(roles) {
    writeFileSync(join(root,'login.test.mjs'),[
      "import fs from 'node:fs'",
      "import {test} from 'node:test'",
      "test('login modules',()=>{",
      "  for(const path of "+JSON.stringify(areas)+")if(!fs.readFileSync(path+'/login.ts','utf8').includes('登录'))throw Error(path)",
      '})',''
    ].join('\n'))
    writeFileSync(join(root,'other.test.mjs'),"import {test} from 'node:test'\ntest('unrelated',()=>{})\n")
    git(root,'add','login.test.mjs','other.test.mjs')
    writeFileSync(join(dir,'.gitconfig'),'[user]\n name = Fixture\n email = fixture@example.invalid\n')
  }
  git(root,'add',...areas,'.gitattributes')
  git(root,'commit','-qm','base')
  const head=git(root,'rev-parse','HEAD')
  const records=new Records(dir)
  records.personalDefault='Codex'
  const {scopeId,botId}=records.identity()
  const projects=records.projects=new LocalProjects(records.db,dir,dir)
  const project=projects.add(scopeId,botId,root)
  const calls:AgentRun[]=[]
  const sample={cores:16,load:0,availableMiB:16384}
  const generation=randomUUID()
  const instances:Record<string,string>={}
  const open=()=>records.agents=new AgentManager(records,engine=>roles&&engine!=='Codex'&&engine!=='Antigravity'?undefined:({engine,file:join(dir,engine),version:'1',env:{},
    selection:{instanceId:instances[engine]??'cli-'+engine,generation},current:()=>true}),async run=>{
    calls.push(run)
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify({goal:'新增登录',logic:'前端输入后端核实',scope,
      acceptance,units}))
    if(turn)return turn(run)
    run.text('[PASS] 已核对')
  },new AdaptiveConcurrency(()=>sample))
  let manager=open()
  async function restart() {
    await manager.close()
    manager=open()
  }
  const channel=new Channel(records)
  const view={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  const request=()=>({...view,revision:records.locate().revision,requestId:randomUUID()})
  assert.equal(channel.handle({...request(),op:'view.subscribe'}).error,undefined)
  t.after(async()=>{
    channel.close()
    await manager.close()
    records.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  function send(command:AgentCommand) {
    const response=channel.handle({...request(),op:'agent',command})
    assert.ok(response.agent,response.error)
    return response.agent
  }
  const row=()=>send({kind:'list'}).view!.jobs.at(-1)!
  const idle=()=>t.waitFor(()=>assert.equal(manager.running,0),{timeout:10000})
  if(roles)assert.ok(send({kind:'save',project,policy:{...defaultPolicy,roles,fixes}}).accepted)
  records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run(task,view.chatId)
  const response=await channel.receive({...request(),op:'agent',command:{kind:'start',plan:true,project,role:'auto',engine:'',
    permission:'ask',test:true,review:true,fresh:false,worktree:!mode,delegation:mode?{mode,projectRevision:0}:undefined,callLimit:mode?limit:undefined}})
  assert.ok(response.agent?.accepted,response.agent?.error??response.error)
  if(mode==='auto'&&!pending)await t.waitFor(()=>assert.ok(row().confirmedPlan||row().finished),{timeout:5000})
  else await idle()
  const plan=send({kind:'list'}).view!.jobs[0]
  assert.equal(plan.proposal?.status,mode==='auto'&&!pending?'confirmed':'pending',plan.error??row().error)
  function confirm() {
    const result=send({kind:'proposal',project,taskId:plan.taskId!,job:plan.id,version:plan.proposal!.version,action:'confirm'})
    assert.ok(result.accepted,result.error)
    return result.target
  }
  function enter(path:string) {
    const project=projects.add(scopeId,botId,path)
    records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run('查看项目',view.chatId)
    return send({kind:'start',project,role:'analysis',engine:'',permission:'read',test:false,review:false,fresh:true,worktree:false})
  }
  async function deliver(command:AgentCommand) {
    const result=await channel.receive({...request(),op:'agent',command})
    assert.ok(result.agent,result.error)
    return result.agent
  }
  async function repair() {
    const {id,tree,taskId}=row()
    const body='修改原方案范围内的交付内容，逐条返修退回意见并重新测试和审核'
    assert.ok(channel.handle({...request(),op:'draft.save',body,engine:'Codex'}).snapshot)
    const next=await deliver({kind:'start',project,taskId,tree,expected:id,plan:true,role:'auto',engine:'',
      permission:'ask',test:true,review:true,fresh:false,worktree:false})
    assert.ok(next.accepted,next.error)
    await idle()
    const draft=row()
    assert.equal(draft.taskId,taskId)
    assert.equal(draft.tree,tree)
    assert.equal(draft.proposal?.status,'pending',draft.error)
    const result=send({kind:'proposal',project,job:draft.id,taskId:taskId!,version:draft.proposal.version,action:'confirm'})
    assert.ok(result.accepted,result.error)
  }
  return {plan,root,head,calls,send,row,idle,confirm,enter,deliver,repair,sample,restart,instances,scopeId,db:records.db}
}

for(const input of [
  {task:'前端新增登录页面，调用既有后端接口'},
  {scope:'前端新增登录页面，调用既有后端接口'},
  {scope:'仅修改前端登录页'}
])test('D02 调用既有服务不派发后端开发 · '+JSON.stringify(input),async t=>{
  const host=await project(t,async run=>{
    if(run.permission==='ask'&&!run.prompt.includes('运行相关测试'))writeFileSync(join(run.cwd,'web/login.ts'),'login\n')
    run.text('[PASS] 登录页面已核对')
  },undefined,undefined,input)
  assert.equal(host.plan.flow,undefined)
  assert.equal(host.plan.proposal?.worktree,true)
  assert.equal(git(host.root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,1)
  host.confirm()
  await host.idle()
  assert.equal(host.row().state,'ended',host.row().error)
  assert.notEqual(host.row().cwd,host.root)
  assert.ok(host.calls.slice(1).every(run=>run.cwd===host.row().cwd&&!run.prompt.includes('当前子步骤')))
  assert.equal(git(host.root,'status','--porcelain'),'')
  assert.equal(readFileSync(join(host.row().cwd,'web/login.ts'),'utf8'),'login\n')
  assert.equal(git(host.root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,2)
  assert.equal(readFileSync(join(host.row().cwd,'api/login.ts'),'utf8'),'base\n')
})

test('D02 显式并行开发允许方案按页面和接口逐项列出范围',async t=>{
  const {plan}=await project(t,undefined,undefined,undefined,{scope:'前端登录页面、后端登录接口'})
  assert.deepEqual(plan.flow?.map(step=>step.folder),['web','api',undefined])
})

for(const check of ['分别核实','逐项核实'])test('E04 并行开发后'+check+'保留前后端和联测候选',async t=>{
  const {plan,calls,root}=await project(t,undefined,undefined,undefined,{
    task:'前端和后端并行开发新增登录功能，'+check+'两个模块的改动',
    scope:'前端和后端，'+check+'两个模块的改动'
  })
  assert.deepEqual(plan.flow?.map(step=>step.folder),['web','api',undefined])
  assert.deepEqual(plan.flow?.at(-1)?.after,[1,2])
  assert.deepEqual(calls.map(run=>run.permission),['read'])
  assert.equal(git(root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,1)
})

for(const input of [
  {task:'前端和后端并行开发，分别核实，别修改后端'},
  {scope:'前端和后端，后端部分别修改'},
  {task:'新增登录功能，分别核实前端和后端的修改情况'},
  {task:'前端和后端新增登录功能，后端部分别核实'},
  {scope:'前端和后端分别核实'}
])test('E04 否定或单纯核实不派发双模块开发 · '+JSON.stringify(input),async t=>{
  const {plan,calls}=await project(t,undefined,undefined,undefined,input)
  assert.equal(plan.flow,undefined)
  assert.deepEqual(calls.map(run=>run.permission),['read'])
})

test('D02 只读方案绑定同仓模块与原提交，确认前没有新工作树',async t=>{
  const {plan,root,head,calls}=await project(t)
  assert.deepEqual(plan.flow?.map(step=>step.folder),['web','api',undefined])
  assert.equal(plan.flow?.at(-1)?.base?.head,head)
  assert.deepEqual(calls.map(run=>run.permission),['read'])
  assert.equal(git(root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,1)
})

test('D02 D01 拟定后替换同仓基线，确认时拒绝建树及启动',async t=>{
  const {plan,db,send,calls,root}=await project(t)
  db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.flow[2].base.head',?) WHERE id=?").run('a'.repeat(40),plan.id)
  const result=send({kind:'proposal',action:'confirm',project:plan.project,taskId:plan.taskId!,job:plan.id,version:plan.proposal!.version})
  assert.match(result.error??'',/方案/)
  assert.equal(calls.length,1)
  assert.equal(git(root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,1)
})

async function permission(t:TestContext,host:Awaited<ReturnType<typeof project>>,title:RegExp) {
  const {row,send}=host
  await t.waitFor(()=>assert.ok(row().approvals.length||row().finished),{timeout:12000})
  const job=row(),request=job.approvals[0]
  assert.ok(request,job.error??job.state)
  assert.match(request.title,title)
  return {job,request,answer:(value='允许一次')=>send({kind:'answer',job:job.id,approval:request.id,value})}
}

for(const change of ['拒绝','分支变化'])test('D02 建树逐次许可 · '+change,async t=>{
  const host=await project(t)
  const {root,head,calls,confirm,row,idle}=host
  const id=confirm()
  assert.equal(confirm(),id)
  const {request,answer}=await permission(t,host,/创建.*工作树/)
  assert.ok(request.detail.includes(head))
  assert.deepEqual(request.options,['拒绝','允许一次'])
  if(change==='分支变化')git(root,'switch','-qc','different')
  assert.ok(answer(change==='拒绝'?'拒绝':'允许一次').accepted)
  await idle()
  assert.equal(git(root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,1)
  assert.equal(calls.length,1)
  assert.equal(row().state,'failed')
  assert.match(row().error!,/基线|许可/)
  assert.ok(answer().error)
})

async function createTrees(t:TestContext,host:Awaited<ReturnType<typeof project>>) {
  const id=host.confirm()
  for(const title of [/创建联测/,/创建前端/,/创建后端/]) {
    const {job,request,answer}=await permission(t,host,title)
    assert.equal(job.id,id)
    assert.ok(request.detail.includes(host.head))
    assert.ok(answer().accepted)
  }
}

for(const seats of [2,1])test('D02 同仓模块受全局名额约束，隔离执行 · '+seats,async t=>{
  let active=0,peak=0
  const host=await project(t,async run=>{
    peak=Math.max(peak,++active)
    if(seats===2)await t.waitFor(()=>assert.equal(peak,2),{timeout:4000})
    active--
    writeFileSync(join(run.cwd,'login.ts'),basename(run.cwd)+'\n')
    run.text('已完成模块')
  })
  const {send,calls,root,head,row,idle}=host
  assert.ok(send({kind:'concurrency',limit:seats,expected:8}).accepted)
  await createTrees(t,host)
  const {answer}=await permission(t,host,/整合/)
  assert.ok(answer('拒绝').accepted)
  await idle()
  assert.equal(peak,seats,row().error)
  assert.equal(row().state,'failed')
  assert.match(row().error!,/许可/)
  assert.equal(git(row().cwd,'status','--porcelain'),'')
  assert.equal(send({kind:'list'}).view!.tasks!.length,1)
  const modules=calls.slice(1).map(run=>run.cwd)
  assert.deepEqual(modules.map(path=>basename(path)).sort(),['api','web'])
  assert.equal(new Set([root,row().cwd,...modules.map(path=>dirname(path))]).size,4)
  for(const path of modules)assert.equal(git(path,'rev-parse','HEAD'),head)
})

async function develop(run:AgentRun) {
  if(run.prompt.includes('当前子步骤')) {
    const name=basename(run.cwd)
    writeFileSync(join(run.cwd,'login.ts'),name+'\n')
    if(name==='web')writeFileSync(join(run.cwd,'new file.ts'),'new\n')
    return run.text('模块完成')
  }
  run.text('[PASS] 已核对联测树')
}

test('D02 D01 确认后按 E05 恢复名额，D05 只能在获准的联测树提交并回查原方案',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const host=await deliveryProject(t,false,true)
  const {plan,root,head,sample,row,calls,deliver}=host
  sample.load=1
  t.mock.timers.tick(1000)
  const execution=host.confirm()
  assert.equal(row().state,'queued')
  assert.deepEqual(planCriteria(row().confirmedPlan),[{id:'v1-1',text:'联测登录'}])
  sample.load=0
  t.mock.timers.tick(1000)
  assert.equal(row().state,'queued')
  assert.equal(calls.length,1)
  assert.equal(git(root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,1)
  t.mock.timers.tick(1000)
  // E05 每连续两个空闲采样恢复一席，双模块屏障需要两席。
  t.mock.timers.tick(1000)
  t.mock.timers.tick(1000)
  await createTrees(t,host)
  assert.ok((await permission(t,host,/整合/)).answer().accepted)
  assert.ok((await permission(t,host,/执行登录联测/)).answer().accepted)
  await host.idle()
  const result=row()
  assert.equal(result.state,'ended',result.error)
  assert.equal(result.id,execution)
  assert.equal(result.confirmedPlan?.job,plan.id)
  assert.deepEqual(planCriteria(result.confirmedPlan),planCriteria(plan.proposal))
  const approved=result.flow!.map(step=>join(step.checkout!.path,step.folder??''))
  assert.ok(approved.every(path=>path!==root&&dirname(path)!==root))
  assert.ok(calls.slice(1).every(call=>approved.includes(call.cwd)))
  const target={project:plan.project,taskId:plan.taskId!,tree:result.tree}
  const task={kind:'edition' as const,project:plan.project,taskId:target.taskId,latest:execution!}
  const first=host.send({...task,action:{op:'read'}}).edition!
  const edition=first.editions[0].id
  const pending=host.send({...task,action:{op:'submit',edition,stamp:first.stamp}})
  assert.ok(pending.edition,pending.error??first.editions[0].reason)
  assert.ok(host.send({...task,action:{op:'accept',edition,stamp:pending.edition.stamp}}).accepted)
  const inspect={kind:'gitInspect' as const,...target}
  assert.ok((await deliver({...inspect,tree:undefined})).error)
  const scan=await deliver(inspect)
  assert.ok(scan.gitInspect,scan.error)
  const files=scan.gitInspect.repos.flatMap(repo=>repo.files.map(({repo,path})=>({repo,path})))
  assert.deepEqual(files.map(file=>file.path).sort(),['api/login.ts','web/login.ts','web/new file.ts'])
  const commit={kind:'gitCommit' as const,...target,preview:scan.gitInspect.preview,files,push:false,message:'联测通过'}
  assert.ok((await deliver({...commit,tree:undefined})).error)
  const reply=await deliver(commit)
  assert.ok(reply.gitCommit,reply.error)
  const receipt=reply.gitCommit.results[0]
  assert.equal(receipt.sourceJob,execution)
  assert.equal(receipt.editionId,edition)
  assert.equal(receipt.commit,git(result.cwd,'rev-parse','HEAD'),receipt.warning)
  assert.equal(receipt.pushed,false)
  assert.deepEqual((await deliver(inspect)).gitInspect?.receipts,[receipt])
  assert.equal(git(root,'rev-parse','HEAD'),head)
  assert.equal(git(root,'status','--porcelain'),'')
})

/** 双模块共用开发路由。只提供 Codex 开发、测试和 Antigravity 只读审核所需的合成回合。 */
function deliveryProject(t:TestContext,split=false,extraFile=false,retry=false,reviewBlocked=false) {
  const codex={engine:'Codex' as const,model:''},agy={engine:'Antigravity' as const,model:''}
  const started=new Set<string>()
  return project(t,async run=>{
    const {prompt,cwd}=run
    const feedback=[...prompt.matchAll(/意见 #(\d+)：/g)].map(match=>'\n#'+match[1]+' 核对登录提示').join('')
    if(prompt.includes('你仅负责审核')) {
      assert.equal(run.permission,'read')
      assert.equal(run.client.engine,'Antigravity')
      for(const name of ['web','api'])assert.match(readFileSync(join(cwd,name,'login.ts'),'utf8'),/登录/)
      if(reviewBlocked) {
        reviewBlocked=false
        throw Object.assign(Error('审核未启动'),{code:'CLI_START'})
      }
      return run.text('[PASS]\n已独立核对前后端代码与联测结果'+feedback)
    }
    if(prompt.includes('运行相关测试')) {
      if(retry) {
        retry=false
        return run.text('[UNKNOWN] 联测未完成')
      }
      const step={id:'login',title:'node --test login.test.mjs'}
      const version=commandVersion(step.title,cwd,cwd)
      assert.ok(version)
      const decision=await run.ask({title:'执行登录联测',detail:step.title,options:['拒绝','允许一次']},undefined,
        {current:()=>commandVersion(step.title,cwd,cwd)===version})
      if(run.signal.aborted)throw Object.assign(Error('联测已核停'),{code:'TURN_STOPPED'})
      assert.equal(decision,'允许一次')
      run.step({...step,state:'active',commandStarted:true})
      const detail=execFileSync(process.execPath,['--test','login.test.mjs'],{cwd,encoding:'utf8',
        env:{...process.env,NODE_TEST_CONTEXT:undefined}})
      assert.match(detail,/login modules/)
      assert.match(detail,/pass 1\b/)
      run.step({...step,state:'done',detail,exitCode:0})
      return run.text('[PASS]\n登录联测执行通过'+feedback)
    }
    assert.equal(run.client.engine,'Codex')
    if(prompt.includes('当前子步骤')) {
      started.add(basename(cwd))
      await t.waitFor(()=>assert.equal(started.size,2))
      writeFileSync(join(cwd,'login.ts'),basename(cwd)+' 登录\n')
      if(extraFile&&basename(cwd)==='web')writeFileSync(join(cwd,'new file.ts'),'new\n')
    } else {
      assert.ok(feedback)
      // 返修回执相对上一版，实际 Git 提交相对原始 HEAD。
      const partial=prompt.includes('意见 #4：')||prompt.includes('只调整后端')
      const patch=(partial?['api']:['web','api']).map(name=>{
        const path=name+'/login.ts'
        const before=git(cwd,'hash-object',path)
        const text=readFileSync(join(cwd,path),'utf8').trimEnd()
        const updated=text+'提示'
        writeFileSync(join(cwd,path),updated+'\n')
        const after=git(cwd,'hash-object',path)
        return ['diff --git a/'+path+' b/'+path,'index '+before+'..'+after+' 100644',
          '--- a/'+path,'+++ b/'+path,'@@ -1 +1 @@','-'+text,'+'+updated,''].join('\n')
      })
      run.diff(patch.join(''))
    }
    run.text('已修改登录'+feedback)
  },{development:codex,test:split?agy:codex,review:agy},extraFile?'联测登录':'前端登录；后端登录')
}

async function handoff(t:TestContext,split=false,retry:boolean|'原执行者复审'=false) {
  const host=await deliveryProject(t,split,false,!!retry)
  const {plan,send,row,deliver}=host
  await createTrees(t,host)
  assert.ok((await permission(t,host,/整合/)).answer().accepted)
  if(retry) {
    await host.idle()
    const prior=row()
    assert.equal(prior.state,'attention',prior.error)
    await host.restart()
    if(retry==='原执行者复审') {
      host.instances.Codex='new-test'
      host.instances.Antigravity='cli-Codex'
    }
    const next=send({kind:'control',action:'retry',job:prior.id})
    assert.ok(next.accepted,next.error)
  }
  async function verify() {
    assert.ok((await permission(t,host,/执行登录联测/)).answer().accepted)
    await host.idle()
    assert.equal(row().state,'ended',row().error)
  }
  await verify()
  const target={project:plan.project,taskId:plan.taskId!,tree:row().tree}
  function decide(view?:EditionView,decision?:EditionDecision) {
    return send({kind:'edition',project:target.project,taskId:target.taskId,latest:row().id,
      action:view&&decision?{...decision,edition:view.editions.at(-1)!.id,stamp:view.stamp}:{op:'read'}})
  }
  function edition(view?:EditionView,decision?:EditionDecision) {
    const response=decide(view,decision)
    assert.ok(response.edition,response.error)
    return response.edition
  }
  async function preview() {
    const scan=await deliver({kind:'gitInspect',...target})
    assert.ok(scan.gitInspect,scan.error)
    return {kind:'gitCommit' as const,...target,message:'交付登录',push:false,preview:scan.gitInspect.preview,
      files:['api/login.ts','web/login.ts'].map(path=>({repo:'.',path}))}
  }
  return {...host,verify,decide,edition,preview,target}
}

test('D04 同仓原版仅重审 · 复验主仓基线，保留两棵模块树与联测记录',async t=>{
  const h=await deliveryProject(t,false,false,false,true)
  await createTrees(t,h)
  assert.ok((await permission(t,h,/整合/)).answer().accepted)
  assert.ok((await permission(t,h,/执行登录联测/)).answer().accepted)
  await h.idle()
  const job=h.row(),calls=h.calls.length
  const cmd={kind:'edition' as const,project:job.project,taskId:job.taskId!,latest:job.id}
  const read=()=>h.send({...cmd,action:{op:'read'}}).edition!
  const view=read(),original=view.editions[0]
  assert.ok(view.canReview,view.reviewBlock)
  const review=()=>h.send({...cmd,action:{op:'review',stamp:view.stamp,edition:original.id}})
  git(h.root,'switch','-qc','other')
  assert.ok(review().error)
  assert.equal(h.calls.length,calls)
  git(h.root,'switch','-q','-')
  const reply=review()
  assert.ok(reply.accepted,reply.error)
  await h.idle()
  const current=read().editions[0]
  assert.equal(current.stage,'ready',current.reason)
  assert.deepEqual(current.modules,original.modules)
  assert.deepEqual(current.test,original.test)
  assert.equal(h.calls.length,calls+1)
})

test('D02 D04 重开复用模块后审核者与原开发实例相同，换引擎且测试方独立仍禁止自批',async t=>{
  const h=await handoff(t,false,'原执行者复审')
  const view=h.edition()
  const [old,current]=view.editions
  assert.deepEqual(current.modules,old.modules)
  assert.equal(current.modules?.length,2)
  assert.equal(current.stage,'blocked')
  assert.match(current.reason??'',/独立/)
  assert.ok(h.decide(view,{op:'submit'}).error)
  assert.ok((await h.deliver(await h.preview())).error)
})

test('D04 同仓并行开发与测试分占两个引擎，测试方自批不能签收',async t=>{
  const h=await handoff(t,true)
  const view=h.edition()
  const [version]=view.editions
  assert.equal(version.stage,'blocked')
  assert.match(version.reason??'',/独立/)
  assert.ok(h.decide(view,{op:'submit'}).error)
  assert.ok((await h.deliver(await h.preview())).error)
  assert.ok(h.send({kind:'deliver',project:h.plan.project,taskId:h.target.taskId,latest:version.job,push:false}).error)
})

test('D04 同仓双树联测退回两条，原卡复验核销签收后按版交付 Git',async t=>{
  const h=await handoff(t)
  const one=h.edition()
  const [original]=one.editions
  assert.equal(original.stage,'ready',original.reason)
  assert.deepEqual(original.criteria.map(item=>item.id),['v1-1','v1-2'])
  assert.equal(original.author,'Codex')
  assert.equal(original.test?.engine,'Codex')
  assert.equal(original.review?.engine,'Antigravity')
  const first=h.edition(one,{op:'submit'})
  const old=await h.preview()
  const returned=h.edition(first,{op:'return',reasons:['前端缺登录提示','后端缺登录提示']})
  assert.ok(h.decide(first,{op:'accept'}).error)
  assert.ok((await h.deliver(old)).error,'已退回的预览不能继续提交')
  await h.repair()
  await h.verify()
  assert.ok((await h.deliver(old)).error)
  const second=h.edition()
  const current=second.editions[1]
  assert.deepEqual(second.editions[0],returned.editions[0])
  assert.equal(current.stage,'ready',current.reason)
  assert.equal(current.parent,original.id)
  for(const file of current.files)assert.equal(file.before,original.files.find(item=>item.path===file.path)?.after)
  assert.deepEqual(current.criteria.map(item=>item.id),['v2-1','v2-2'])
  assert.deepEqual(current.issues.map(issue=>issue.id),returned.editions[0].returned!.map(issue=>issue.id))
  let view=second
  for(const [i,issue] of current.issues.entries()) {
    assert.ok(h.decide(view,{op:'submit'}).error)
    assert.ok(issue.reply&&issue.test&&issue.review)
    view=h.edition(view,{op:'resolve',issue:issue.id,criterion:current.criteria[i].id,note:'已核实登录提示及对应测试'})
  }
  const pending=h.edition(view,{op:'submit'})
  const stale=await h.preview()
  assert.ok((await h.deliver(stale)).error,'待签收版本不能当作签收版交付')
  assert.ok(h.send({kind:'deliver',project:h.plan.project,taskId:h.target.taskId,latest:current.job,push:false}).error)
  const accepted=h.edition(pending,{op:'accept'})
  assert.equal(accepted.editions[1].stage,'accepted')
  assert.equal(git(h.row().cwd,'rev-parse','HEAD'),h.head)
  assert.ok(h.decide(pending,{op:'accept'}).error)
  assert.ok((await h.deliver(stale)).error)
  assert.ok(h.send({kind:'finish',project:h.plan.project,taskId:h.plan.taskId!,latest:current.job,closed:false}).error)
  const cwd=h.row().cwd
  const file=join(cwd,'web/login.ts')
  const approved=readFileSync(file)
  writeFileSync(file,'签收后修改\n')
  assert.ok((await h.deliver(await h.preview())).error)
  writeFileSync(file,approved)
  writeFileSync(join(cwd,'unrelated.ts'),'其他改动\n')
  const commit=await h.preview()
  assert.ok((await h.deliver({...commit,files:[commit.files[0]]})).error)
  assert.ok((await h.deliver({...commit,files:[...commit.files,{repo:'.',path:'unrelated.ts'}]})).error)
  const delivered=await h.deliver(commit)
  assert.ok(delivered.gitCommit,delivered.error)
  const [receipt]=delivered.gitCommit.results
  assert.equal(receipt.sourceJob,current.job)
  assert.equal(receipt.editionId,current.id)
  assert.equal(receipt.commit,git(h.row().cwd,'rev-parse','HEAD'),receipt.warning)
  assert.equal(receipt.pushed,false)
  const again=await h.deliver({kind:'gitInspect',...h.target})
  assert.equal(again.gitInspect?.editionVersion,current.version)
  assert.deepEqual(again.gitInspect?.receipts,[receipt])
  assert.deepEqual(again.gitInspect?.repos,[])
  assert.ok((await h.deliver(commit)).error)
  const audit=await h.deliver({kind:'audit',project:h.plan.project,taskId:h.plan.taskId!,latest:current.job})
  assert.equal(audit.audit?.state,'verified',audit.audit?.reason??audit.error)
  assert.equal(audit.audit.repositories[0].commit,receipt.commit)
  assert.equal(audit.audit.push,'unknown')
  assert.deepEqual(h.edition().editions,accepted.editions)
  assert.equal(git(h.root,'status','--porcelain'),'')
  assert.equal(git(h.root,'rev-parse','HEAD'),h.head)
})

test('D02 明确许可后仅在联测树整合真实增改，原仓保持原提交，审核看到实物',async t=>{
  const host=await project(t,develop)
  await createTrees(t,host)
  const {root,head,row,calls,idle}=host
  const {job,request,answer}=await permission(t,host,/整合/)
  for(const path of ['web/login.ts','api/login.ts','web/new file.ts'])assert.ok(request.detail.includes(path))
  assert.equal(git(job.cwd,'status','--porcelain'),'')
  assert.ok(answer().accepted)
  await idle()
  const result=row()
  assert.equal(result.state,'ended',result.error)
  assert.ok(result.flow?.every(step=>step.status==='done'))
  assert.equal(result.tree,result.id)
  assert.ok(result.diff.includes('+web')&&result.diff.includes('+api')&&result.diff.includes('+new'))
  assert.equal(git(root,'status','--porcelain'),'')
  assert.equal(git(root,'rev-parse','HEAD'),head)
  assert.equal(git(job.cwd,'diff','--cached'),'')
  assert.equal(readFileSync(join(job.cwd,'web/new file.ts'),'utf8'),'new\n')
  assert.deepEqual(calls.slice(3).map(run=>run.cwd),[job.cwd,job.cwd])
  assert.equal(result.deliveryRequest,undefined)
})

test('D02 审批期间主目录出现未提交修改，拒绝整合并保留现场',async t=>{
  const host=await project(t,develop)
  await createTrees(t,host)
  const {job,answer}=await permission(t,host,/整合/)
  const file=join(host.root,'web/login.ts')
  writeFileSync(file,'manual edit\n')
  assert.ok(answer().accepted)
  await host.idle()
  assert.equal(host.row().state,'failed')
  assert.equal(readFileSync(file,'utf8'),'manual edit\n')
  assert.equal(git(host.root,'rev-parse','HEAD'),host.head)
  assert.equal(git(host.root,'diff','--cached'),'')
  assert.equal(git(job.cwd,'status','--porcelain'),'')
  assert.equal(host.calls.length,3)
})

for(const [source,path] of [['上游','web/login.ts'],['上游','web/extra.ts'],['联测','web/extra.ts'],['上游','web/ignored.ts']])
test('E04 同仓联测握手期间核对上游和联测树 · '+source+' '+path,async t=>{
  let before:boolean|undefined,allowed:boolean|undefined
  const host=await project(t,async run=>{
    if(run.prompt.includes('依赖完成通知')) {
      before=run.canSubmit?.()
      const tree=host.row().flow!.at(source==='上游'?0:-1)!.checkout!.path
      if(path==='web/ignored.ts') {
        mkdirSync(join(host.root,'.git/info'),{recursive:true})
        writeFileSync(join(host.root,'.git/info/exclude'),path+'\n')
      }
      writeFileSync(join(tree,path),'已改版\n')
      allowed=run.canSubmit?.()
    }
    return develop(run)
  })
  await createTrees(t,host)
  const {answer}=await permission(t,host,/整合/)
  assert.ok(answer().accepted)
  await host.idle()
  assert.equal(before,true)
  assert.equal(allowed,false)
  const job=host.row()
  assert.notEqual(job.flow!.at(-1)!.status,'done')
  assert.ok(host.send({kind:'trace',job:job.id}).traces!.every(trace=>!trace.dependencies))
})

for(const change of ['联测冲突','产物替换','原仓前移','联测中改动'])test('D02 拒绝陈旧整合和通过结论 · '+change,async t=>{
  const host=await project(t,async run=>{
    if(change==='联测中改动'&&run.prompt.includes('联测')&&!run.prompt.includes('当前子步骤'))
      writeFileSync(join(run.cwd,'web/login.ts'),'conflict\n')
    return develop(run)
  })
  await createTrees(t,host)
  const {job,answer}=await permission(t,host,/整合/)
  const {row,root,idle,calls}=host
  if(change==='联测冲突')writeFileSync(join(job.cwd,'web/login.ts'),'conflict\n')
  if(change==='产物替换')writeFileSync(join(job.flow![0].checkout!.path,'web/login.ts'),'bad\n')
  if(change==='原仓前移')git(root,'commit','--allow-empty','-qm','moved')
  assert.ok(answer().accepted)
  await idle()
  assert.equal(row().state,'failed',row().error??'整合后变化仍结算通过')
  assert.match(row().error!,/变化|冲突|整合/)
  assert.notEqual(row().flow?.at(-1)?.status,'done')
  assert.equal(calls.length,change==='联测中改动'?4:3)
  if(change!=='联测中改动')assert.equal(readFileSync(join(job.cwd,'api/login.ts'),'utf8'),'base\n')
  if(change.startsWith('联测'))assert.equal(readFileSync(join(job.cwd,'web/login.ts'),'utf8'),'conflict\n')
})

test('D02 模块审批显示真实目录，拒绝无范围操作和审批期间失效的文件',async t=>{
  const decisions:string[]=[]
  let valid=true
  const host=await project(t,async run=>{
    if(basename(run.cwd)!=='web')return develop(run)
    const request={title:'允许修改文件？',detail:'修改 login.ts',options:['拒绝','允许一次']}
    decisions.push(await run.ask(request))
    decisions.push(await run.ask(request,()=>valid))
    run.text('[BLOCKED] 许可不再有效')
  })
  await createTrees(t,host)
  const {request,answer,job}=await permission(t,host,/修改文件/)
  assert.deepEqual(decisions,['拒绝'])
  assert.ok(request.detail.includes(join(job.flow![0].checkout!.path,'web')))
  assert.deepEqual(request.options,['拒绝','允许一次'])
  valid=false
  assert.match(answer().error!,/变化/)
  await host.idle()
  assert.deepEqual(decisions,['拒绝','拒绝'])
  assert.equal(host.row().flow?.at(-1)?.status,'blocked')
})

for(const kind of ['越界','伪完成','分支替换','拒写'])test('D02 阻塞证据 · '+kind,async t=>{
  const host=await project(t,async run=>{
    if(basename(run.cwd)!=='web')return develop(run)
    if(kind==='越界')writeFileSync(join(dirname(run.cwd),'api/login.ts'),'out\n')
    if(kind==='分支替换') {
      // 本例验证两路已经并行后的换件，避免与另一模块的启动前复验竞速。
      await t.waitFor(()=>assert.ok(host.calls.some(call=>basename(call.cwd)==='api')))
      git(run.cwd,'switch','-qc','other')
    }
    if(kind==='拒写') {
      writeFileSync(join(run.cwd,'login.ts'),'partial\n')
      await run.ask({title:'允许修改文件？',detail:'修改 ../api/login.ts',options:['拒绝','允许一次']},()=>false)
    }
    run.text('[PASS] 已完成')
  })
  await createTrees(t,host)
  await t.waitFor(()=>assert.ok(host.row().finished||host.row().approvals.length),{timeout:6000})
  const job=host.row()
  assert.equal(job.state,'failed')
  assert.match(job.flow![0].failure!,/越界|改动|变化|拒绝/)
  assert.equal(job.flow!.at(-1)!.status,'blocked')
  assert.equal(git(job.cwd,'status','--porcelain'),'')
  assert.equal(host.calls.length,3)
})

test('D02 联测失败须保留已整合产物，不能派发不限模块的写入返修',async t=>{
  const host=await project(t,async run=>{
    if(run.prompt.includes('在当前联测树'))return run.text('[FAIL] 登录未通过')
    return develop(run)
  })
  await createTrees(t,host)
  const {answer}=await permission(t,host,/整合/)
  assert.ok(answer().accepted)
  await host.idle()
  const job=host.row()
  assert.equal(job.state,'attention')
  assert.equal(job.flow?.at(-1)?.status,'failed')
  assert.equal(host.calls.filter(run=>run.cwd===job.cwd&&run.permission!=='read').length,1)
  assert.ok(job.diff.includes('+new'))
  assert.equal(job.deliveryRequest,undefined)
})

test('D02 中途拒绝建树，显式重试只申请缺少的树，复用已核实联测树',async t=>{
  const host=await project(t,develop)
  const id=host.confirm()!
  assert.ok((await permission(t,host,/创建联测/)).answer().accepted)
  const next=await permission(t,host,/创建前端/)
  const tree=next.job.flow!.at(-1)!.checkout!.path
  assert.ok(next.answer('拒绝').accepted)
  await host.idle()
  assert.equal(host.row().tree,id)
  const retry=host.send({kind:'control',action:'retry',job:id})
  assert.ok(retry.accepted,retry.error)
  const second=await permission(t,host,/创建前端/)
  assert.equal(second.job.cwd,tree)
  assert.ok(second.answer('拒绝').accepted)
  await host.idle()
  assert.equal(git(host.root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,2)
})

test('D02 联测未知后重试只复核同版整合结果，禁止重复写入',async t=>{
  let tests=0
  const host=await project(t,async run=>{
    if(run.prompt.includes('在当前联测树')&&++tests===1)return run.text('[UNKNOWN] 待重新核查')
    return develop(run)
  })
  await createTrees(t,host)
  const {answer,job}=await permission(t,host,/整合/)
  assert.ok(answer().accepted)
  await host.idle()
  assert.equal(host.row().state,'attention')
  const first=host.row()
  await host.restart()
  const retry=host.send({kind:'control',action:'retry',job:job.id})
  assert.ok(retry.accepted,retry.error)
  await t.waitFor(()=>assert.ok(host.row().finished||host.row().approvals.length),{timeout:10000})
  const result=host.row()
  assert.equal(result.state,'ended',result.error??result.phase)
  assert.equal(tests,2)
  assert.equal(result.cwd,job.cwd)
  assert.equal(host.calls.filter(run=>run.prompt.includes('当前子步骤')).length,2)
  const traces=host.send({kind:'trace',job:first.id}).traces!
  assert.notEqual(result.attempt,first.attempt)
  for(const step of result.flow!.slice(0,-1)) {
    const original=first.flow!.find(row=>row.id===step.id)!
    const receipt=step.receipt
    assert.ok(receipt,step.label+'缺少开发回执')
    assert.deepEqual(receipt,original.receipt)
    assert.equal(receipt.job,first.id)
    assert.equal(receipt.attempt,first.attempt)
    assert.equal(receipt.version,step.version)
    const trace=traces.find(row=>row.id===receipt.trace)!
    assert.equal(trace.attempt,receipt.attempt)
    assert.equal(trace.reply,step.output)
    assert.ok(trace.finished)
    assert.ok(trace.stage.endsWith(step.folder!))
  }
  assert.ok(host.send({kind:'trace',job:result.id}).traces!.every(trace=>trace.role!==result.role))
})

test('D02 整合拒绝后重开重试复用已登记模块，重新申请整合',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const host=await project(t,develop)
  await createTrees(t,host)
  const prior=await permission(t,host,/整合/)
  assert.ok(prior.answer('拒绝').accepted)
  await host.idle()
  await host.restart()
  assert.ok(host.send({kind:'control',action:'retry',job:prior.job.id}).accepted)
  t.mock.timers.tick(1000)
  const next=await permission(t,host,/整合/)
  assert.notEqual(prior.request.id,next.request.id)
  assert.equal(next.job.cwd,prior.job.cwd)
  assert.equal(host.calls.length,3)
  assert.ok(next.answer('拒绝').accepted)
  await host.idle()
})

test('D02 模块复用必须回查原尝试，原回执改写后禁止沿用完成标记',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const host=await project(t,develop)
  await createTrees(t,host)
  const {answer,job}=await permission(t,host,/整合/)
  assert.ok(answer('拒绝').accepted)
  await host.idle()
  const receipt=job.flow![0].receipt!
  // 只在本例隔离库模拟原始调用档案损坏。通过重试入口观察能否进入整合。
  host.db.prepare("UPDATE local_projects.agent_traces SET body=json_set(body,'$.reply','别的回执') WHERE job=? AND id=?")
    .run(receipt.job,receipt.trace)
  assert.ok(host.send({kind:'control',action:'retry',job:job.id}).accepted)
  t.mock.timers.tick(1000)
  await t.waitFor(()=>assert.ok(host.row().finished||host.row().approvals.length),{timeout:8000})
  assert.equal(host.row().state,'failed')
  assert.match(host.row().error!,/前端.*回执/)
  assert.equal(host.row().approvals.length,0)
  assert.equal(host.calls.length,3)
})

test('D02 建树等待期间原模块被替换，禁止提前派发',async t=>{
  const host=await project(t,develop)
  host.confirm()
  for(const title of [/创建联测/,/创建前端/])assert.ok((await permission(t,host,title)).answer().accepted)
  const {answer}=await permission(t,host,/创建后端/)
  const original=join(host.root,'web')
  rmSync(join(original,'login.ts'))
  rmSync(original,{recursive:true})
  mkdirSync(original)
  writeFileSync(join(original,'login.ts'),'base\n')
  assert.ok(answer().accepted)
  await t.waitFor(()=>assert.ok(host.row().finished||host.row().approvals.length),{timeout:10000})
  assert.equal(host.calls.length,1)
  assert.equal(host.row().state,'failed')
  assert.match(host.row().error!,/范围|更换|变化/)
})

test('D02 联测树处于未结束合并时停止整合，不覆盖冲突现场',async t=>{
  const host=await project(t,develop)
  await createTrees(t,host)
  const {job,answer}=await permission(t,host,/整合/)
  const marker=join(git(job.cwd,'rev-parse','--absolute-git-dir'),'MERGE_HEAD')
  writeFileSync(marker,host.head+'\n',{flag:'wx'})
  assert.ok(answer().accepted)
  await host.idle()
  assert.equal(host.row().state,'failed')
  assert.equal(git(job.cwd,'status','--porcelain'),'')
  assert.equal(readFileSync(marker,'utf8'),host.head+'\n')
})

test('D02 单席切换到下一模块前复验上一棵树，分支变化时停止派发',async t=>{
  const host=await project(t,async run=>{
    if(basename(run.cwd)==='web') {
      git(run.cwd,'switch','-qc','other')
      return run.text('已完成')
    }
    return develop(run)
  })
  assert.ok(host.send({kind:'concurrency',limit:1,expected:8}).accepted)
  await createTrees(t,host)
  await host.idle()
  assert.equal(host.row().state,'failed')
  assert.equal(host.row().flow![1].status,'blocked')
  assert.equal(host.calls.length,2)
})

test('D02 同一回合暂停重开，已完成模块保留旧尝试，新模块使用新尝试',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  let paused=false
  const host=await project(t,async run=>{
    if(!paused&&basename(run.cwd)==='api') {
      paused=true
      await new Promise<void>(resolve=>run.signal.addEventListener('abort',()=>resolve(),{once:true}))
      throw Object.assign(Error('已核停'),{code:'TURN_STOPPED'})
    }
    return develop(run)
  })
  await createTrees(t,host)
  await t.waitFor(()=>assert.ok(paused&&host.row().flow![0].status==='done'),{timeout:6000})
  const first=host.row()
  assert.ok(host.send({kind:'control',job:first.id,action:'pause'}).accepted)
  await host.idle()
  await host.restart()
  assert.ok(host.send({kind:'control',job:first.id,action:'resume'}).accepted)
  t.mock.timers.tick(1000)
  const {job,answer}=await permission(t,host,/整合/)
  assert.equal(job.id,first.id)
  assert.notEqual(job.attempt,first.attempt)
  const [web,api]=job.flow!
  assert.equal(web.receipt!.attempt,first.attempt)
  assert.equal(api.receipt!.attempt,job.attempt)
  assert.equal(host.calls.filter(run=>basename(run.cwd)==='web').length,1)
  assert.ok(answer().accepted)
  await host.idle()
  assert.equal(host.row().state,'ended',host.row().error)
})

for(const target of ['api',''])test('D02 并行中另一项目进入子树只能等待，释放后才调度 · '+(target||'树根'),async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const host=await project(t,develop)
  await createTrees(t,host)
  const {job,answer}=await permission(t,host,/整合/)
  const path=join(job.flow![1].checkout!.path,target)
  const other=host.enter(path)
  assert.ok(other.accepted,other.error)
  const pending=()=>host.send({kind:'list'}).view!.jobs.find(row=>row.id===other.target)!
  t.mock.timers.tick(1000)
  assert.equal(pending().phase,'等待目录空闲')
  assert.equal(host.calls.length,3)
  assert.ok(answer('拒绝').accepted)
  await host.idle()
  t.mock.timers.tick(1000)
  await host.idle()
  assert.equal(pending().state,'ended')
  assert.equal(host.calls.at(-1)!.cwd,path)
  assert.equal(git(host.root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,4)
})

test('D02 建树时父目录已有执行占用，不能借新工作树豁免并行写入',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const host=await project(t,async run=>{
    await new Promise<void>(resolve=>run.signal.addEventListener('abort',()=>resolve(),{once:true}))
    throw Object.assign(Error('核停'),{code:'TURN_STOPPED'})
  })
  const other=host.enter(dirname(host.root))
  assert.ok(other.accepted,other.error)
  const id=host.confirm()!
  const current=()=>host.send({kind:'list',taskId:host.plan.taskId}).view!.jobs.find(job=>job.id===id)!
  if(current().approvals.length)assert.ok(host.send({kind:'answer',job:id,approval:current().approvals[0].id,value:'允许一次'}).accepted)
  await t.waitFor(()=>assert.ok(current().finished||current().approvals.length||current().state==='queued'))
  assert.equal(git(host.root,'worktree','list','--porcelain').match(/^worktree /gm)?.length,1)
  assert.match(current().error??current().phase,/占用|目录空闲/)
})

test('D02 重开领取前核验每棵子树，分支切换不能消耗新尝试',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const host=await project(t,develop)
  const id=host.confirm()!
  for(const title of [/创建联测/,/创建前端/])assert.ok((await permission(t,host,title)).answer().accepted)
  const {job}=await permission(t,host,/创建后端/)
  assert.ok(host.send({kind:'control',job:id,action:'pause'}).accepted)
  await host.idle()
  await host.restart()
  assert.ok(host.send({kind:'control',job:id,action:'resume'}).accepted)
  git(job.flow![0].checkout!.path,'switch','-qc','another')
  t.mock.timers.tick(1000)
  assert.equal(host.row().state,'paused')
  assert.equal(host.row().attempt,job.attempt)
  assert.match(host.row().error!,/前端.*变化/)
  assert.equal(host.calls.length,1)
})

for(const held of [false,true])test('D02 重开后恢复先等子树解除'+(held?'失联保占':'在途占用'),async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  let release=()=>{}
  const gate=new Promise<void>(resolve=>{release=resolve})
  const host=await project(t,async run=>{
    if(held)throw Error('OUTCOME_UNKNOWN')
    run.signal.addEventListener('abort',release,{once:true})
    await gate
    run.text('查看完成')
  })
  const id=host.confirm()!
  for(const title of [/创建联测/,/创建前端/])assert.ok((await permission(t,host,title)).answer().accepted)
  const {job}=await permission(t,host,/创建后端/)
  const path=join(job.flow![0].checkout!.path,'web')
  assert.ok(host.send({kind:'control',job:id,action:'pause'}).accepted)
  await host.idle()
  assert.equal(host.row().state,'paused')
  await host.restart()
  const external=host.enter(path)
  assert.ok(external.accepted,external.error)
  if(held) {
    await t.waitFor(()=>assert.equal(host.row().state,'interrupted'))
    await host.restart()
  }
  const current=()=>host.send({kind:'list',taskId:job.taskId}).view!.jobs.find(row=>row.id===id)!
  const resume=host.send({kind:'control',job:id,action:'resume'})
  assert.ok(resume.accepted,resume.error)
  host.sample.load=1
  t.mock.timers.tick(1000)
  host.sample.load=0
  for(let i=0;i<4;i++)t.mock.timers.tick(1000)
  release()
  assert.equal(current().state,'queued')
  assert.equal(current().phase,'等待目录空闲')
  assert.equal(current().approvals.length,0)
  if(held)return
  await host.idle()
  t.mock.timers.tick(1000)
  await t.waitFor(()=>assert.match(current().approvals[0]?.title??'',/创建后端/))
  assert.ok(host.send({kind:'answer',job:id,approval:current().approvals[0].id,value:'拒绝'}).accepted)
  await host.idle()
})

test('D02 失联子工作树单独登记为项目仍受目录互斥保护',async t=>{
  const host=await project(t,async run=>{
    if(basename(run.cwd)==='web')throw Object.assign(Error('合成断管'),{code:'OUTCOME_UNKNOWN'})
    return develop(run)
  })
  await createTrees(t,host)
  await t.waitFor(()=>assert.equal(host.row().state,'interrupted'),{timeout:8000})
  const web=host.row().flow![0].checkout!.path
  const reply=host.enter(join(web,'web'))
  assert.ok(reply.error,JSON.stringify(reply))
})

test('D02 模块文件许可等待期间切换原分支导致本次许可失效',async t=>{
  let decision=''
  const host=await project(t,async run=>{
    if(basename(run.cwd)==='web')decision=await run.ask({title:'修改文件',detail:'修改 login.ts',options:['拒绝','允许一次']},()=>true)
    return develop(run)
  })
  await createTrees(t,host)
  const {answer}=await permission(t,host,/修改文件/)
  git(host.root,'switch','-qc','other')
  const reply=answer()
  await t.waitFor(()=>assert.ok(decision))
  assert.equal(decision,'拒绝')
  assert.match(reply.error!,/变化/)
  await host.idle()
  assert.equal(host.row().state,'failed')
})

test('D02 审核期间原提交前移后联测结果失效',async t=>{
  const host=await project(t,async run=>{
    if(run.permission==='read')git(host.root,'commit','--allow-empty','-qm','changed')
    return develop(run)
  })
  await createTrees(t,host)
  assert.ok((await permission(t,host,/整合/)).answer().accepted)
  await host.idle()
  assert.equal(host.row().state,'failed')
  const joint=host.row().flow!.at(-1)!
  assert.equal(joint.status,'failed')
  assert.match(joint.failure!,/变化/)
})

test('D02 联测树的忽略文件与待新增路径碰撞，保留原件并阻塞整合',async t=>{
  const host=await project(t,develop)
  await createTrees(t,host)
  const {job,answer}=await permission(t,host,/整合/)
  const collision=join(job.cwd,'web/new file.ts')
  mkdirSync(join(host.root,'.git/info'),{recursive:true})
  writeFileSync(join(host.root,'.git/info/exclude'),'web/new file.ts\n')
  writeFileSync(collision,'existing\n')
  assert.equal(git(job.cwd,'status','--porcelain'),'')
  assert.ok(answer().accepted)
  await host.idle()
  assert.equal(host.row().state,'failed')
  assert.equal(readFileSync(collision,'utf8'),'existing\n')
  assert.equal(readFileSync(join(job.cwd,'api/login.ts'),'utf8'),'base\n')
})

test('D02 复核逐个模块真实文件，不能借 Git 属性转换把不同内容当成同一产物',async t=>{
  const host=await project(t,async run=>{
    if(basename(run.cwd)!=='web')return develop(run)
    writeFileSync(join(run.cwd,'normalize.ts'),'example\r\n')
    run.text('已完成')
  })
  await createTrees(t,host)
  await t.waitFor(()=>assert.ok(host.row().finished||host.row().approvals.length),{timeout:8000})
  assert.equal(host.row().state,'failed')
  assert.match(host.row().flow![0].failure!,/内容|转换/)
})

for(const mode of ['按原版签收','来源丢失','原模块版本变化','原模块回执更换'])test('D04 联测重试沿用已核实模块，'+mode,async t=>{
  const h=await handoff(t,false,true)
  const view=h.edition()
  const [old,current]=view.editions
  assert.equal(current.stage,'ready',current.reason)
  assert.notEqual(old.attempt,current.attempt)
  assert.equal(h.calls.filter(run=>run.prompt.includes('当前子步骤')).length,2)
  assert.deepEqual(current.files,old.files)
  assert.equal(current.modules?.length,2)
  assert.ok(current.modules.every(source=>source.job===old.job&&source.attempt===old.attempt))
  assert.deepEqual(current.modules,old.modules)
  const pending=h.edition(view,{op:'submit'})
  if(mode!=='按原版签收') {
    if(mode==='来源丢失')h.db.prepare('DELETE FROM local_projects.agent_traces WHERE job=? AND id=?').run(old.job,old.execution!.trace)
    else if(mode==='原模块回执更换')h.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.flow[0].receipt.seal','changed') WHERE id=?").run(old.job)
    else h.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.flow[0].version','changed') WHERE id=?").run(old.job)
    assert.ok(h.decide(pending,{op:'accept'}).error)
    assert.equal(h.edition().editions.at(-1)?.stage,'stale')
  } else {
    assert.equal(h.edition(pending,{op:'accept'}).editions.at(-1)?.stage,'accepted')
    await h.restart()
    const result=await h.deliver(await h.preview())
    const receipt=result.gitCommit?.results[0]
    assert.equal(receipt?.sourceJob,current.job,result.error)
    assert.equal(receipt?.editionId,current.id)
    assert.equal(receipt?.commit,git(h.row().cwd,'rev-parse','HEAD'))
    assert.equal(git(h.root,'rev-parse','HEAD'),h.head)
  }
})

for(const lost of [false,true])test('D04 只返修后端，仅继承明确关联的核销，'+(lost?'丢失原复核':'前端件改变'),async t=>{
  const h=await handoff(t)
  h.edition(h.edition(),{op:'return',reasons:['前端提示','后端提示','核实联测']})
  await h.repair()
  await h.verify()
  let view=h.edition()
  const second=view.editions[1]
  assert.equal(second.stage,'ready',second.reason)
  for(const [index,issue] of second.issues.entries()) {
    const decision={op:'resolve' as const,issue:issue.id,criterion:second.criteria[index%2].id,note:'已按条件核对登录提示'}
    assert.ok(h.decide(view,{...decision,files:['other.ts']}).error)
    const files=index===2?undefined:[index===0?'web/login.ts':'api/login.ts']
    view=h.edition(view,{...decision,files})
  }
  const returned=h.edition(view,{op:'return',reasons:['完善后端提示']})
  await h.repair()
  await h.verify()
  view=h.edition()
  const third=view.editions[2]
  assert.equal(third.stage,'ready',third.reason)
  assert.deepEqual(view.editions[1],returned.editions[1])
  const front=second.files.find(file=>file.path==='web/login.ts')!
  assert.deepEqual(third.files.find(file=>file.path===front.path),front)
  assert.equal(third.issues[0].resolution?.test,second.test?.trace)
  assert.equal(third.issues[0].resolution?.criterion,'v3-1')
  for(const run of h.calls.slice(-2)) {
    assert.doesNotMatch(run.prompt,/意见 #1：/)
    assert.match(run.prompt,/意见 #2：/)
    assert.match(run.prompt,/意见 #3：/)
  }
  for(const issue of third.issues.slice(1)) {
    assert.ok(h.decide(view,{op:'submit'}).error)
    assert.ok(!issue.resolution&&issue.reply&&issue.test&&issue.review)
    view=h.edition(view,{op:'resolve',issue:issue.id,criterion:third.criteria[1].id,note:'联测已复核'})
  }
  const pending=h.edition(view,{op:'submit'})
  if(lost)h.db.prepare('DELETE FROM local_projects.agent_traces WHERE job=? AND id=?').run(second.job,second.review!.trace)
  else writeFileSync(join(h.row().cwd,front.path),'前端另有修改')
  assert.ok(h.decide(pending,{op:'accept'}).error)
  assert.equal(h.edition().editions.at(-1)?.stage,'stale')
})

test('D03 双文件退回只调整后端也能按完整版本签收',async t=>{
  const h=await handoff(t)
  const one=h.edition()
  h.edition(one,{op:'return',reasons:['只调整后端']})
  await h.repair()
  await h.verify()
  const view=h.edition()
  const second=view.editions[1]
  assert.equal(second.stage,'ready',second.reason)
  assert.equal(second.files.length,2)
  const checked=h.edition(view,{op:'resolve',issue:second.issues[0].id,criterion:second.criteria[1].id,note:'后端提示已确认'})
  const pending=h.edition(checked,{op:'submit'})
  assert.equal(h.edition(pending,{op:'accept'}).editions[1].stage,'accepted')
  const delivered=await h.deliver(await h.preview())
  assert.equal(delivered.gitCommit?.results[0].files,2,delivered.error)
  const audit=await h.deliver({kind:'audit',project:h.plan.project,taskId:h.plan.taskId!,latest:second.job})
  assert.equal(audit.audit?.state,'verified',audit.audit?.reason??audit.error)
})

test('D04 双文件只返修后端，保留的前端原作者也不能审核本版',async t=>{
  const h=await handoff(t,false,true)
  h.edition(h.edition(),{op:'return',reasons:['只调整后端']})
  h.instances.Codex='new-writer'
  h.instances.Antigravity='cli-Codex'
  await h.repair()
  await h.verify()
  const view=h.edition()
  const current=view.editions[2]
  assert.equal(current.files.length,2)
  assert.equal(current.stage,'blocked')
  assert.match(current.reason??'',/独立/)
  assert.ok(h.decide(view,{op:'submit'}).error)
})

test('D04 复用后只返修后端，待签收时前端原回执失效必须撤下签收',async t=>{
  const h=await handoff(t,false,true)
  const old=h.edition()
  const front=old.editions[0].modules!.find(item=>item.label==='前端')!
  h.edition(old,{op:'return',reasons:['只调整后端']})
  await h.repair()
  await h.verify()
  const view=h.edition()
  const current=view.editions[2]
  const checked=h.edition(view,{op:'resolve',issue:current.issues[0].id,criterion:current.criteria[1].id,note:'核对后端提示'})
  const pending=h.edition(checked,{op:'submit'})
  h.db.prepare('DELETE FROM local_projects.agent_traces WHERE job=? AND id=?').run(front.job,front.report.trace)
  assert.ok(h.decide(pending,{op:'accept'}).error)
  assert.equal(h.edition().editions[2].stage,'stale')
})

test('D02–D05 复用后退回一处，按原 HEAD 核实整版，丢失本地回执后只补推一次',async t=>{
  const h=await handoff(t,false,true)
  const prior=h.edition()
  const [first,reused]=prior.editions
  assert.equal(reused.stage,'ready',reused.reason)
  assert.deepEqual(reused.modules,first.modules)
  assert.equal(reused.modules?.length,2)
  h.edition(prior,{op:'return',reasons:['只调整后端']})
  await h.repair()
  await h.verify()
  const view=h.edition()
  const current=view.editions[2]
  assert.equal(current.stage,'ready',current.reason)
  const front=current.files.find(file=>file.path==='web/login.ts')!
  const back=current.files.find(file=>file.path==='api/login.ts')!
  assert.deepEqual(front,reused.files.find(file=>file.path===front.path))
  assert.equal(back.before,reused.files.find(file=>file.path===back.path)?.after)
  assert.equal(back.headBefore,git(h.root,'rev-parse',h.head+':'+back.path))
  assert.notEqual(back.before,back.headBefore)
  const checked=h.edition(view,{op:'resolve',issue:current.issues[0].id,criterion:current.criteria[1].id,note:'核实后端新提示'})
  const accepted=h.edition(h.edition(checked,{op:'submit'}),{op:'accept'}).editions[2]
  assert.equal(accepted.stage,'accepted')
  const cwd=h.row().cwd
  const bare=join(dirname(h.root),'local.git')
  execFileSync('/usr/bin/git',['clone','--bare','--no-hardlinks','--single-branch','-b','dev',h.root,bare],{
    env:{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'}})
  git(cwd,'remote','add','origin',bare)
  git(cwd,'update-ref','refs/remotes/origin/dev',h.head)
  git(cwd,'branch','--set-upstream-to=origin/dev')
  // 模拟旧版本误把返修增量的写前对象当作原 HEAD。仍需依据 Git 原件复验。
  const changed={...accepted,files:accepted.files.map(file=>file.path===back.path?{...file,headBefore:file.before}:file)}
  const replace=(edition:typeof accepted)=>h.db.prepare('UPDATE local_projects.agent_editions SET body=?,seal=? WHERE job=?')
    .run(JSON.stringify(edition),fingerprint(edition),edition.job)
  replace(changed)
  assert.match((await h.deliver(await h.preview())).error??'',/基线/,'原 HEAD 文件证据不符应在写入前拒绝')
  assert.equal(git(cwd,'rev-parse','HEAD'),h.head)
  replace(accepted)
  h.db.exec("CREATE TEMP TRIGGER lose_receipt BEFORE INSERT ON local_projects.quick_receipts "+
    "WHEN json_extract(NEW.result,'$.commit')<>'' BEGIN SELECT RAISE(ABORT,'lost'); END;")
  assert.ok((await h.deliver({...await h.preview(),push:true})).error)
  h.db.exec('DROP TRIGGER lose_receipt')
  const head=git(cwd,'rev-parse','HEAD')
  assert.notEqual(head,h.head)
  assert.equal(git(cwd,'rev-parse','HEAD^'),h.head)
  assert.equal(git(bare,'rev-parse','HEAD'),h.head)
  await h.restart()
  const inspect=async()=>(await h.deliver({kind:'gitInspect',...h.target})).gitInspect!
  replace(changed)
  assert.equal((await inspect()).receipts?.[0].commit,'')
  replace(accepted)
  const recovered=await inspect()
  assert.equal(recovered.receipts?.[0].editionId,accepted.id)
  assert.equal(recovered.receipts?.[0].sourceJob,accepted.job)
  assert.equal(recovered.receipts?.[0].commit,head)
  assert.equal(git(bare,'rev-parse','HEAD'),h.head)
  replace(changed)
  assert.ok(!(await inspect()).repos.some(repo=>repo.pendingPush))
  replace(accepted)
  const scan=await inspect()
  const [repo]=scan.repos
  assert.deepEqual(repo.pendingPush,{head,paths:['api/login.ts','web/login.ts']})
  const push={kind:'gitPush' as const,...h.target,preview:scan.preview,repo:repo.repo,branch:repo.branch,upstream:repo.upstream!,head}
  const reply=await h.deliver(push)
  assert.equal(reply.gitCommit?.results[0].pushed,true,reply.error??reply.gitCommit?.results[0].warning)
  assert.ok((await h.deliver(push)).error)
  assert.equal(git(bare,'rev-parse','HEAD'),head)
  assert.equal(git(h.root,'rev-parse','HEAD'),h.head)
  assert.equal(git(h.root,'status','--porcelain'),'')
})

test('D04 联测暂停再继续核对开发尝试和写前基线',async t=>{
  const host=await deliveryProject(t)
  await createTrees(t,host)
  assert.ok((await permission(t,host,/整合/)).answer().accepted)
  const {job}=await permission(t,host,/执行登录联测/)
  assert.ok(host.send({kind:'control',action:'pause',job:job.id}).accepted)
  await host.idle()
  assert.equal(host.row().state,'paused')
  assert.ok(host.send({kind:'control',action:'resume',job:job.id}).accepted)
  assert.ok((await permission(t,host,/执行登录联测/)).answer().accepted)
  await host.idle()
  const next=host.row()
  assert.equal(next.state,'ended',next.error)
  assert.equal(next.id,job.id)
  assert.notEqual(next.attempt,job.attempt)
  const reply=host.send({kind:'edition',project:job.project,taskId:job.taskId!,latest:job.id,action:{op:'read'}})
  const edition=reply.edition!.editions[0]
  assert.equal(edition.stage,'ready',edition.reason)
  assert.equal(edition.files.length,2)
  assert.ok(edition.modules?.every(source=>source.attempt===job.attempt&&source.job===job.id))
  assert.equal(host.calls.filter(run=>run.prompt.includes('当前子步骤')).length,2)
})
const areas=['alpha/widgets','bravo','gamma']
const dynamicRoles={development:{engine:'Codex' as const,model:''},review:{engine:'Antigravity' as const,model:''}}
function unit(number:number,write:number,after:number[]=[],read:number[]=[]):UnitProposal {
  return {number,write,read,after,role:'development',objective:'独立产物 '+number,reason:'按接口边界拆分',criteria:[1]}
}
const dynamic={task:'实现分片索引与审计',scope:areas.join('、'),areas}

test('总管协调 · 非固定嵌套目录的并发、冲突、依赖、缺证跟进和逐版签收',async t=>{
  const units=[unit(1,4),unit(2,2),unit(3,3,[1]),unit(4,2)]
  const times=new Map<number,{start:number;end:number}>()
  let tests=0,reviews=0
  const host=await project(t,async run=>{
    assert.equal(run.canSubmit?.(),true)
    if(run.prompt.includes('当前子步骤')) {
      const n=Number(/当前子步骤：主力开发 (\d+)/.exec(run.prompt)?.[1])
      const time={start:performance.now(),end:0}
      times.set(n,time)
      if(n<=2)await t.waitFor(()=>assert.ok(times.has(1)&&times.has(2)))
      if(n===4)assert.match(run.prompt,/bravo\/login.ts/)
      await writeFile(join(run.cwd,n===4?'extra.ts':'login.ts'),'登录 '+n+'\n')
      time.end=performance.now()
      return run.text('改动已落盘 '+n)
    }
    if(run.prompt.includes('运行相关测试')) {
      if(++tests===1)return run.text('[PASS]\nv1-1 口头通过')
      assert.match(run.prompt,/只补齐/)
      const step={id:'suite',title:'node --test login.test.mjs'}
      run.step({...step,state:'active',commandStarted:true})
      const detail=execFileSync(process.execPath,['--test','login.test.mjs'],{cwd:run.cwd,encoding:'utf8',env:{...process.env,NODE_TEST_CONTEXT:undefined}})
      assert.match(detail,/pass 1\b/)
      run.step({...step,state:'done',exitCode:0,detail})
      return run.text('[PASS]\nv1-1 实际联测覆盖全部产物')
    }
    assert.equal(run.permission,'read')
    assert.equal(run.client.engine,'Antigravity')
    if(++reviews===1)return run.text('[PASS]\nv1-1 未验证')
    assert.match(run.prompt,/缺少独审依据/)
    run.text('[PASS]\nv1-1 独立检查分片、审计和联测文件差异')
  },dynamicRoles,'联测各产物',{...dynamic,units,mode:'batch'})
  const {plan,confirm,row,idle,send,root}=host
  assert.deepEqual(plan.flow!.map(s=>s.folder),['alpha/widgets','bravo','gamma','bravo',undefined])
  assert.deepEqual(plan.flow![3].unit?.conflicts,[2])
  assert.equal(confirm(),confirm())
  for(let n=0;n<5;n++)assert.ok((await permission(t,host,/创建/)).answer().accepted)
  assert.ok((await permission(t,host,/整合/)).answer().accepted)
  await idle()
  assert.equal(row().state,'ended',row().error)
  assert.equal(times.size,4)
  const interval=(n:number)=>times.get(n)!
  const overlap=Math.min(interval(1).end,interval(2).end)-Math.max(interval(1).start,interval(2).start)
  assert.ok(overlap>0)
  assert.ok(interval(1).end<=interval(3).start)
  assert.ok(interval(2).end<=interval(4).start)
  t.diagnostic('独立成员共同执行 '+overlap.toFixed(2)+' ms，依赖和冲突均零重叠')
  assert.deepEqual([tests,reviews],[2,2])
  assert.equal(git(root,'status','--porcelain'),'')
  assert.equal(send({kind:'list'}).view!.tasks![0].budget?.used,9)
  const job=row()
  assert.ok(job.followUps?.some(step=>step.action==='补测'))
  const cmd={kind:'edition' as const,latest:job.id,taskId:job.taskId!,project:job.project}
  const view=send({...cmd,action:{op:'read'}}).edition!
  const edition=view.editions[0]
  assert.equal(edition.stage,'ready',edition.reason)
  assert.equal(edition.modules?.length,4)
  const submitted=send({...cmd,action:{op:'submit',edition:edition.id,stamp:view.stamp}}).edition!
  assert.equal(submitted.editions[0].stage,'pending')
  assert.equal(send({...cmd,action:{op:'accept',edition:edition.id,stamp:submitted.stamp}}).edition?.editions[0].stage,'accepted')
})

test('总管协调 · 源目录编号、只读冲突、缺项、伪造与循环均由宿主核对',async t=>{
  const host=await project(t,undefined,undefined,'联测；对照',{...dynamic,mode:'batch'})
  assert.equal(host.plan.flow,undefined)
  const root=directory(host.root)
  const options=await workAreas(root)
  const plan=(units:unknown[],acceptance='联测')=>unitPlan(JSON.stringify({...host.plan.proposal!.body,acceptance,units}),options,host.plan.id,1,root)
  const a=unit(1,1,[],[2]),b=unit(2,2)
  assert.deepEqual(plan([a,b])!.steps[1].after,[1])
  for(const change of [{role:'lead'},{command:'echo'},{folder:'../'},{write:99},{after:[2]},{read:[98]},{criteria:[3]},{number:1}])
    assert.throws(()=>plan([a,{...b,...change}]))
  assert.throws(()=>plan([a,b],'联测；对照'))
  for(const evidence of ['实际断言失败','[BLOCKED]','通过','未验证','缺少证据','执行联测\nv2-1 旧版'])
    assert.ok(missingCriteria(host.plan.proposal!,'v1-1 '+evidence+'\nv1-2 已对照代码').includes('v1-1'))
  assert.throws(()=>plan([{...a,after:[2]},{...b,after:[1]}]))
})
for(const action of ['wait','reassign','cycle','decision'] as const)test('总管协调 · 自主受阻后复核原回报 '+action,async t=>{
  let blocked=false
  const execution:number[]=[]
  const host=await project(t,async run=>{
    if(run.prompt.includes('总管只读复查')) {
      assert.equal(run.permission,'read')
      return run.text(JSON.stringify({action:action==='cycle'?'wait':action,after:action==='wait'||action==='cycle'?[3]:[],
        role:action==='reassign'?'docs':'development',reason:'核对格式和来源'}))
    }
    const number=Number(/当前子步骤：\S+ (\d+)/.exec(run.prompt)?.[1])
    execution.push(number)
    if(number===1&&!blocked) {
      blocked=true
      return run.text('[BLOCKED] 需要格式依据')
    }
    const docs=number===1&&action==='reassign'
    if(docs)assert.match(run.prompt,/本轮职责：文档整理/)
    writeFileSync(join(run.cwd,docs?'index.md':'login.ts'),'登录 '+number+'\n')
    run.text('已完成')
  },dynamicRoles,'联测',{...dynamic,mode:'auto',units:[unit(1,4),unit(2,2),unit(3,3,action==='cycle'?[1]:[2])]})
  for(let n=0;n<4;n++)assert.ok((await permission(t,host,/创建/)).answer().accepted)
  if(action==='cycle'||action==='decision') {
    await host.idle()
    assert.equal(host.row().state,'failed')
    assert.match(host.row().error!,action==='cycle'?/依赖/:/用户决定/)
    assert.equal(execution.length,2)
    return
  }
  const merge=await permission(t,host,/整合/)
  assert.ok(merge.answer('拒绝').accepted)
  await host.idle()
  const job=host.row()
  assert.equal(job.adjustments?.[0].action,action,job.error)
  assert.equal(job.flow![0].role,action==='wait'?'development':'docs')
  if(action==='wait')assert.ok(execution.indexOf(3)<execution.lastIndexOf(1))
  assert.equal(execution.filter(n=>n===2).length,1)
  assert.equal(host.send({kind:'list'}).view!.tasks![0].budget?.used,6)
  host.db.prepare('UPDATE local_projects.agent_traces SET body=json_set(body,\'$.finalReply\',\'{}\') WHERE job=? AND id=?')
    .run(job.id,job.adjustments![0].trace)
  assert.ok(host.send({kind:'control',job:job.id,action:'retry'}).error)
})

for(const mode of ['auto','batch'] as const)test('总管协调 · 简单任务单人，测试失败定向返修，无进展停止 '+mode,async t=>{
  let writes=0,tests=0
  const host=await project(t,async run=>{
    if(run.prompt.includes('运行相关测试')) {
      tests++
      assert.equal(loginSuite(run),1)
      return run.text('[FAIL]\nv1-1 缺少审计条目')
    }
    assert.equal(run.permission,'ask')
    assert.doesNotMatch(run.prompt,/当前子步骤/)
    if(++writes===1) {
      writeFileSync(join(run.cwd,'bravo/login.ts'),'待核实\n')
      run.diff(git(run.cwd,'diff','--full-index')+'\n')
    } else assert.match(run.prompt,/仅核对并修复.*\n.*\nv1-1 缺少审计/)
    run.text('开发完成')
  },dynamicRoles,'联测；核对；复查',{...dynamic,mode})
  if(mode==='batch') {
    assert.equal(writes,0)
    host.confirm()
  }
  await host.idle()
  const job=host.row()
  assert.equal(job.flow,undefined)
  assert.equal(job.state,'attention',job.error)
  assert.match(job.error!,/没有产生新改动/)
  assert.equal(writes,2)
  assert.equal(tests,1)
  assert.equal(job.verification?.attempt,1)
  assert.equal(host.send({kind:'list'}).view!.tasks![0].budget?.used,4)
})

test('总管协调 · 自主成员耗尽预算后停止整合，重启不重复领取',async t=>{
  let writes=0
  const host=await project(t,async run=>{
    assert.match(run.prompt,/当前子步骤/)
    writes++
    await writeFile(join(run.cwd,'login.ts'),'登录\n')
    run.text('已写入')
  },dynamicRoles,'联测',{...dynamic,units:[unit(1,4),unit(2,2)],mode:'auto',limit:3})
  for(let n=0;n<3;n++)assert.ok((await permission(t,host,/创建/)).answer().accepted)
  await host.idle()
  assert.match(host.row().error!,/调用预算/)
  assert.equal(host.row().approvals.length,0)
  await host.restart()
  assert.equal(writes,2)
  assert.equal(host.send({kind:'list'}).view!.tasks![0].budget?.used,3)
  assert.equal(git(host.root,'status','--porcelain'),'')
})

test('总管协调 · 同文件真实返修后重新联测独审，签收完整改动',async t=>{
  let writes=0,tests=0
  const host=await project(t,async run=>{
    if(run.prompt.includes('运行相关测试')) {
      tests++
      const step={id:'suite',title:'node --test login.test.mjs'}
      run.step({...step,state:'active',commandStarted:true})
      const options={cwd:run.cwd,env:{...process.env,NODE_TEST_CONTEXT:undefined}}
      const result=spawnSync(process.execPath,['--test','login.test.mjs'],{...options,encoding:'utf8'})
      assert.equal(result.status,tests===1?1:0)
      run.step({...step,state:tests===1?'failed':'done',exitCode:result.status,detail:result.stdout})
      return run.text(tests===1?'[FAIL]\nv1-1 缺少登录条目':'[PASS]\nv1-1 实际联测覆盖登录条目')
    }
    if(run.permission==='read') {
      assert.equal(run.client.engine,'Antigravity')
      return run.text('[PASS]\nv1-1 独立检查通过，新增登录条目')
    }
    if(++writes===2)assert.match(run.prompt,/返修仅限原文件.*bravo\/login.ts/)
    writeFileSync(join(run.cwd,'bravo/login.ts'),writes===1?'待补充\n':'登录\n')
    run.diff(git(run.cwd,'diff','--full-index')+'\n')
    run.text('开发完成')
  },dynamicRoles,'核实登录',{...dynamic,areas:['bravo'],mode:'auto'})
  await host.idle()
  const job=host.row()
  assert.equal(job.state,'ended',job.error)
  assert.deepEqual([writes,tests],[2,2])
  assert.equal(job.diff,git(host.root,'diff','--full-index')+'\n')
  const cmd={kind:'edition' as const,latest:job.id,taskId:job.taskId!,project:job.project}
  const view=host.send({...cmd,action:{op:'read'}}).edition!
  const edition=view.editions[0]
  assert.equal(edition.stage,'ready',edition.reason)
  const submitted=host.send({...cmd,action:{op:'submit',edition:edition.id,stamp:view.stamp}}).edition!
  assert.equal(host.send({...cmd,action:{op:'accept',edition:edition.id,stamp:submitted.stamp}}).edition?.editions[0].stage,'accepted')
})
test('总管协调 · 高风险项目返修上限为零时只保留失败依据',async t=>{
  let writes=0
  const host=await project(t,async run=>{
    if(run.prompt.includes('运行相关测试')) {
      assert.equal(loginSuite(run),1)
      return run.text('[FAIL]\nv1-1 登录权限验证未通过')
    }
    writes++
    writeFileSync(join(run.cwd,'auth/login.ts'),'权限待核实\n')
    run.diff(git(run.cwd,'diff','--full-index')+'\n')
    run.text('登录权限已修改')
  },dynamicRoles,'联测',{...dynamic,areas:['auth'],mode:'auto',fixes:0})
  await host.idle()
  const job=host.row()
  assert.equal(job.state,'attention',job.error)
  assert.match(job.error!,/返修已达上限/)
  assert.equal(job.verification?.attempt,0)
  assert.equal(writes,1)
})
/** 在联测树真实执行夹具，用同一命令的起止事件绑定退出码。 */
function loginSuite(run:AgentRun,file='login.test.mjs') {
  const step={id:'login',title:'node --test '+file}
  run.step({...step,state:'active',commandStarted:true})
  const result=spawnSync(process.execPath,['--test',file],{cwd:run.cwd,encoding:'utf8',env:{...process.env,NODE_TEST_CONTEXT:undefined}})
  assert.ok(result.status===1||result.status===0,result.stderr)
  run.step({...step,state:result.status?'failed':'done',exitCode:result.status,detail:result.stdout})
  return result.status
}

/** 用正式 Codex 适配器回放审批及成对命令事件，退出码取自当前联测树的离线执行。 */
async function replayLogin(t:TestContext,run:AgentRun) {
  const port=peer('Codex',run.cwd,'auto')
  const probe=t.mock.method(cp,'spawn',()=>port.child)
  syncBuiltinESMExports()
  try {
    const turn=projectTurn({...run,client:{...run.client,version:'1.0'}}).catch(error=>error)
    await tick()
    const command={type:'commandExecution',command:'node --test login.test.mjs',id:'login',cwd:run.cwd}
    const decision=new Promise<string>(resolve=>port.child.stdin.on('data',chunk=>{
      const frame=JSON.parse(String(chunk))
      if(frame.id==='permit')resolve(frame.result?.decision)
    }))
    port.notice('item/started',{item:command})
    port.send({method:'item/commandExecution/requestApproval',id:'permit',params:{threadId:'thread',turnId:'turn',
      itemId:command.id,command:command.command,cwd:run.cwd}})
    assert.equal(await decision,'accept')
    const result=spawnSync(process.execPath,['--test','login.test.mjs'],{cwd:run.cwd,encoding:'utf8',env:{...process.env,NODE_TEST_CONTEXT:undefined}})
    assert.ok(result.status===1||result.status===0,result.stderr)
    port.notice('item/completed',{item:{...command,status:result.status?'failed':'completed',exitCode:result.status,aggregatedOutput:result.stdout}})
    port.notice('item/completed',{item:{type:'agentMessage',id:'report',phase:'final_answer',text:result.status?
      '[FAIL]\nv1-1 #2 缺少条目':'[PASS]\nv1-1 两端登录条目联测通过'}})
    port.end('completed')
    const failure=await turn
    if(failure)throw failure
  } finally {probe.mock.restore();syncBuiltinESMExports()}
}

for(const scenario of ['通过','整合暂停重启','拒绝后显式重试','拒绝整合','无进展','达到上限','下游依据过期','决策','冲突结论','错编号','独审否决','审批时漂移'] as const)
test('总管返修 · 联测树定向重做与同版核验 · '+scenario,async t=>{
  const writes=[0,0]
  let tests=0,reviews=0
  let repairRow:ReturnType<typeof host.row>|undefined
  const host=await project(t,async run=>{
    assert.ok(run.canSubmit?.())
    if(run.prompt.includes('当前子步骤')) {
      const i=basename(run.cwd)==='bravo'?1:0
      const repair=++writes[i]>1
      if(repair) {
        repairRow=structuredClone(host.row())
        assert.equal(i,1)
        assert.deepEqual(run.repairFiles,['login.ts'])
        assert.match(run.prompt,/返修仅限原文件.*bravo\/login.ts/)
        assert.match(run.prompt,/缺少条目/)
        if(scenario==='无进展')return run.text('未作更改')
      }
      writeFileSync(join(run.cwd,'login.ts'),i&&!repair?'缺少条目\n':repair&&scenario==='达到上限'?'仍缺少条目\n':'登录\n')
      return run.text(repair?'已修复条目':'已开发')
    }
    if(run.prompt.includes('运行相关测试')) {
      tests++
      if(scenario==='通过')return replayLogin(t,run)
      const result=loginSuite(run)
      if(!result)return run.text('[PASS]\nv1-1 两端登录条目联测通过')
      if(scenario==='决策')return run.text('[FAIL]\n[BLOCKED] 需要用户决定验收规则')
      if(scenario==='冲突结论')return run.text('[PASS]\nv1-1 两端登录条目联测通过')
      if(scenario==='错编号')return run.text('[FAIL]\nv1-1 #99 缺少条目')
      return run.text('[FAIL]\nv1-1 #2 缺少条目')
    }
    assert.equal(run.permission,'read')
    assert.equal(run.client.engine,'Antigravity')
    assert.doesNotMatch(run.prompt,/\+缺少条目/)
    reviews++
    run.text(scenario==='独审否决'?'[FAIL]\nv1-1 #2 条目语义错误':'[PASS]\nv1-1 逐文件独立核对登录条目')
  },dynamicRoles,'核实登录',{...dynamic,areas:['alpha/widgets','bravo'],units:[unit(1,3,scenario==='下游依据过期'?[2]:[]),unit(2,2)],mode:'auto',fixes:scenario==='独审否决'?2:1})
  for(let n=0;n<3;n++)assert.ok((await permission(t,host,/创建/)).answer().accepted)
  const initial=await permission(t,host,/整合/)
  assert.equal(initial.job.decision?.stage,'approval')
  assert.equal(initial.job.decision?.willContinue,false)
  assert.ok(initial.job.decision?.actions.includes('answer'))
  assert.ok(initial.answer().accepted)
  const before=initial.job.flow!.map(step=>step.receipt)
  const approveTest=async()=>{
    const approval=await permission(t,host,/执行此命令/)
    assert.ok(approval.request.detail.includes('node --test login.test.mjs'))
    assert.ok(approval.answer().accepted)
  }
  if(scenario==='通过')await approveTest()
  const blocked=['决策','冲突结论','错编号','下游依据过期'].includes(scenario)
  if(!blocked&&scenario!=='无进展') {
    let approval=await permission(t,host,/重新整合/)
    if(scenario==='整合暂停重启') {
      const job=approval.job.id
      assert.ok(host.send({kind:'control',job,action:'pause'}).accepted)
      await host.idle()
      await host.restart()
      const resume=host.send({kind:'control',job,action:'resume'})
      assert.ok(resume.accepted,resume.error)
      const current=await permission(t,host,/重新整合/)
      assert.notEqual(current.request.id,approval.request.id)
      assert.ok(approval.answer().error)
      approval=current
    }
    assert.match(approval.request.detail,/bravo\/login.ts/)
    assert.doesNotMatch(approval.request.detail,/alpha\/widgets/)
    assert.equal(readFileSync(join(approval.job.cwd,'bravo/login.ts'),'utf8'),'缺少条目\n')
    if(scenario==='拒绝后显式重试') {
      assert.ok(approval.answer('拒绝').accepted)
      await host.idle()
      assert.deepEqual([tests,reviews],[1,0])
      await host.restart()
      assert.ok(host.row().decision?.actions.includes('retry'),JSON.stringify(host.row().decision))
      const retry=host.send({kind:'control',job:approval.job.id,action:'retry'})
      assert.ok(retry.accepted,retry.error)
      approval=await permission(t,host,/重新整合/)
      assert.equal(approval.job.id,retry.target)
      assert.deepEqual(writes,[1,2])
    }
    if(scenario==='审批时漂移')writeFileSync(join(approval.job.cwd,'bravo/login.ts'),'外部改动\n')
    assert.ok(approval.answer(scenario==='拒绝整合'?'拒绝':'允许一次').accepted)
    if(scenario==='通过')await approveTest()
  }
  await host.idle()
  const job=host.row()
  assert.deepEqual(writes,[1,blocked?1:2],job.error)
  if(!blocked) {
    assert.equal(repairRow?.decision?.stage,'repairing')
    assert.equal(repairRow?.decision?.willContinue,true)
    assert.equal(repairRow?.decision?.failure,undefined)
    assert.equal(repairRow?.decision?.actions.includes('repairPlan'),false)
    const noop=()=>{}
    const html=renderToStaticMarkup(createElement(TaskRow,{job:repairRow!,latest:false,names:new Map(),file:noop,answer:noop,
      dispatch:noop,control:noop,history:noop,perform:async()=>false,manage:noop,openSource:noop,stop:noop,retry:noop,resume:noop}))
    assert.match(html,/自动跟进.*执行本版返修/)
    assert.doesNotMatch(html,/继续此工作树|继续任务|>重试<|拟定返修方案/)
  }
  assert.equal(job.decision?.willContinue,false)
  assert.equal(git(host.root,'status','--porcelain'),'')
  if(blocked||['拒绝整合','无进展','审批时漂移'].includes(scenario)) {
    assert.notEqual(job.state,'ended')
    assert.deepEqual([tests,reviews],[1,0])
    assert.equal(readFileSync(join(job.cwd,'bravo/login.ts'),'utf8'),scenario==='审批时漂移'?'外部改动\n':'缺少条目\n')
    if(scenario==='无进展')assert.match(job.error!,/新改动|进展/)
    return
  }
  assert.equal(job.verification?.attempt,scenario==='拒绝后显式重试'?0:1)
  assert.deepEqual(job.flow![0].receipt,before[0])
  assert.notEqual(job.flow![1].receipt!.trace,before[1]!.trace)
  assert.notEqual(job.flow![1].version,before[1]!.version)
  assert.deepEqual([tests,reviews],[2,scenario==='达到上限'?0:1],job.error)
  if(scenario==='达到上限') {
    assert.match(job.error!,/上限/)
    assert.equal(job.decision?.stage,'exhausted',JSON.stringify(job.decision))
    assert.equal(job.decision.failure?.remaining,0)
    assert.ok(job.decision.failure?.reasons[0].includes('缺少条目'))
    assert.deepEqual(job.decision.actions,['return'])
    assert.ok(host.send({kind:'control',job:job.id,action:'retry'}).error)
    await host.restart()
    const task=host.send({kind:'list'}).view!.tasks![0]
    assert.deepEqual(task.decision,job.decision)
    assert.deepEqual(task.failure,job.decision.failure)
    assert.deepEqual(writes,[1,2])
    return
  }
  const cmd={kind:'edition' as const,latest:job.id,taskId:job.taskId!,project:job.project}
  const view=host.send({...cmd,action:{op:'read'}}).edition!
  const edition=view.editions.at(-1)!
  assert.equal(edition.job,job.id)
  if(scenario==='独审否决') {
    assert.ok(edition.denied)
    assert.equal(edition.stage,'blocked')
    assert.ok(host.send({kind:'control',job:job.id,action:'retry'}).error)
    return
  }
  assert.equal(edition.stage,'ready',edition.reason??job.error)
  assert.equal(edition.modules?.[1].report.trace,job.flow![1].receipt!.trace)
  const calls=host.db.prepare('SELECT body FROM local_projects.agent_traces WHERE job=? ORDER BY rowid').all(job.id)
    .map(row=>JSON.parse(String(row.body))).filter(row=>row.role==='测试验证')
  assert.equal(calls.length,scenario==='拒绝后显式重试'?1:2)
  assert.equal(calls.at(-1).dependencies[1].trace,job.flow![1].receipt!.trace)
  assert.equal(edition.test!.trace,calls.at(-1).id)
  assert.equal(host.send({kind:'list'}).view!.tasks![0].budget?.used,7)
  const submitted=host.send({...cmd,action:{op:'submit',edition:edition.id,stamp:view.stamp}}).edition!
  assert.equal(host.send({...cmd,action:{op:'accept',edition:edition.id,stamp:submitted.stamp}}).edition?.editions.at(-1)?.stage,'accepted')
})
for(const stage of ['测试','独审','返修','返修时漂移'] as const)test('总管复核 · 单仓暂停重启后继续原阶段 · '+stage,async t=>{
  let writes=0,tests=0,reviews=0,paused=false
  const fixing=stage.startsWith('返修')
  const host=await project(t,async run=>{
    const testing=run.prompt.includes('运行相关测试'),reviewing=run.permission==='read'
    if(!paused&&(stage==='独审'&&reviewing||stage==='测试'&&testing||fixing&&writes===1&&!testing)) {
      paused=true
      await new Promise<void>(resolve=>run.signal.addEventListener('abort',()=>resolve(),{once:true}))
      throw Object.assign(Error('已核停'),{code:'TURN_STOPPED'})
    }
    if(testing) {
      tests++
      return run.text(loginSuite(run)?'[FAIL]\nv1-1 登录条目缺失':'[PASS]\nv1-1 实际核对登录条目')
    }
    if(reviewing) {
      reviews++
      return run.text('[PASS]\nv1-1 已独立核对登录条目')
    }
    if(writes)assert.match(run.prompt,/返修仅限原文件/)
    writeFileSync(join(run.cwd,'bravo/login.ts'),++writes===1&&fixing?'待实现\n':'登录\n')
    run.diff(git(run.cwd,'diff','--full-index')+'\n')
    run.text('已处理登录入口')
  },dynamicRoles,'核实登录',{...dynamic,areas:['bravo'],mode:'auto'})
  await t.waitFor(()=>assert.ok(paused),{timeout:5000})
  const job=host.row()
  assert.ok(host.send({kind:'control',job:job.id,action:'pause'}).accepted)
  await host.idle()
  await host.restart()
  if(stage==='返修时漂移')writeFileSync(join(host.root,'bravo/login.ts'),'外部变更\n')
  const resume=host.send({kind:'control',job:job.id,action:'resume'})
  assert.ok(resume.accepted,resume.error)
  await t.waitFor(()=>assert.ok(host.row().finished),{timeout:8000})
  await host.idle()
  const next=host.row()
  if(stage==='返修时漂移') {
    assert.equal(writes,1)
    assert.match(next.error!,/已变化/)
    return
  }
  assert.deepEqual([writes,tests,reviews],fixing?[2,2,1]:[1,1,1],next.error)
  assert.equal(next.state,'ended',next.error)
  assert.equal(next.verification?.attempt,fixing?1:0)
  const view=host.send({kind:'edition',project:job.project,taskId:job.taskId!,latest:job.id,action:{op:'read'}}).edition!
  assert.equal(view.editions[0].stage,'ready',view.editions[0].reason)
})

test('总管复核 · 受阻后追加同批已完成前序，只重派受阻成员',async t=>{
  const writes=[0,0]
  const host=await project(t,async run=>{
    if(run.prompt.includes('总管只读复查'))return run.text(JSON.stringify({action:'wait',role:'development',after:[2],reason:'需要同伴格式'}))
    const i=basename(run.cwd)==='bravo'?1:0
    writes[i]++
    if(!i&&writes[i]===1)return run.text('[BLOCKED] 缺少同伴格式')
    if(!i)assert.match(run.prompt,/同伴条目格式/)
    writeFileSync(join(run.cwd,'login.ts'),'登录\n')
    return run.text('同伴条目格式')
  },dynamicRoles,'核实登录',{...dynamic,units:[unit(1,4),unit(2,2)],mode:'auto'})
  for(let n=0;n<3;n++)assert.ok((await permission(t,host,/创建/)).answer().accepted)
  const merge=await permission(t,host,/整合/)
  assert.ok(merge.answer('拒绝').accepted)
  await host.idle()
  assert.deepEqual(writes,[2,1])
  assert.deepEqual(host.row().flow![0].after,[2])
})
test('总管复核 · 自主方案有范围限制时整版确认且建树逐次展示读写目录',async t=>{
  const host=await project(t,undefined,dynamicRoles,'核实登录',{...dynamic,task:'只改 bravo 的登录实现',
    units:[unit(1,4,[],[3]),unit(2,2)],mode:'auto',pending:true})
  assert.equal(host.calls.length,1)
  host.confirm()
  const approval=await permission(t,host,/创建/)
  assert.ok(approval.request.detail.includes('写入 alpha/widgets/ · 只读节选 gamma/'),approval.request.detail)
  assert.ok(approval.answer('拒绝').accepted)
  await host.idle()
  assert.equal(host.calls.length,1)
})

test('总管复核 · 混合文档方案待确认，重启后两个失联成员分引擎保占',async t=>{
  let count=0
  const host=await project(t,async()=>{
    count++
    await t.waitFor(()=>assert.equal(count,2),{timeout:3000})
    throw Object.assign(Error('合成断管'),{code:'OUTCOME_UNKNOWN'})
  },{...dynamicRoles,docs:{engine:'Antigravity',model:''}},'核实登录',{...dynamic,task:'实现登录接口并更新 README',
    units:[unit(1,4),{...unit(2,2),role:'docs'}],mode:'auto',pending:true})
  assert.equal(host.calls.length,1)
  const members=host.row().assignees!
  assert.ok(members.development&&members.docs&&members.test&&members.review)
  host.confirm()
  assert.deepEqual(host.row().assignees?.docs,members.docs)
  for(let n=0;n<3;n++)assert.ok((await permission(t,host,/创建/)).answer().accepted)
  await t.waitFor(()=>assert.equal(host.row().state,'interrupted'),{timeout:8000})
  await host.restart()
  const [held]=new AgentQueue(host.db,host.scopeId).unresolved()
  assert.equal(held.slots,2)
  assert.deepEqual(JSON.parse(String(held.lanes)).map(([engine]:string[])=>engine).sort(),['Antigravity','Codex'])
  assert.equal(count,2)
})
for(const scenario of ['无命令','旧编号','用户决策','漏跑原命令'] as const)test('总管复核 · 只凭原版失败与同命令复验 · '+scenario,async t=>{
  let writes=0,tests=0,reviews=0
  const host=await project(t,async run=>{
    if(run.prompt.includes('运行相关测试')) {
      tests++
      if(tests>1) {
        assert.match(run.prompt,/重新运行先前失败的原测试.*login.test.mjs/)
        assert.equal(loginSuite(run,'other.test.mjs'),0)
        return run.text('[PASS]\nv1-1 另一测试通过')
      }
      if(scenario!=='无命令')assert.equal(loginSuite(run),1)
      if(scenario==='旧编号')return run.text('[FAIL]\nv2-1 登录条目缺失')
      if(scenario==='用户决策')return run.text('[FAIL]\nv1-1 需要用户决定登录方式')
      return run.text('[FAIL]\nv1-1 登录条目缺失')
    }
    if(run.permission==='read') {
      reviews++
      return run.text('[PASS]\nv1-1 已核对登录条目')
    }
    if(writes)assert.deepEqual(run.repairFiles,['bravo/login.ts'])
    writeFileSync(join(run.cwd,'bravo/login.ts'),++writes===1?'待实现\n':'登录\n')
    run.diff(git(run.cwd,'diff','--full-index')+'\n')
    run.text('已处理')
  },dynamicRoles,'核实登录',{...dynamic,areas:['bravo'],mode:'auto'})
  await host.idle()
  const job=host.row()
  assert.equal(job.state,'attention',job.error)
  assert.deepEqual([writes,tests,reviews],scenario==='漏跑原命令'?[2,3,0]:[1,1,0],job.error)
})

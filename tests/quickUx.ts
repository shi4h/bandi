import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AgentManager} from '../desktop/agentManager'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {Channel} from '../desktop/channel'
import {permittedWorkspaceEdit,resolveCheckoutItem} from '../desktop/checkoutFiles'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import type {AgentRun} from '../desktop/providers/projectAgent'
import {defaultPolicy,type AgentCommand,type AgentStart} from '../shared/agent'
import {planCriteria} from '../shared/planCriteria'
import {parseDiffFiles} from '../src/DiffViewer'
import {ApprovalForm,summarizeApproval,TaskRow} from '../src/TaskRow'

const tinyPng=Buffer.from([
  0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,
  0x00,0x00,0x00,0x0d,0x49,0x48,0x44,0x52,
  0x00,0x00,0x00,0x01,0x00,0x00,0x00,0x01,
  0x08,0x06,0x00,0x00,0x00,0x1f,0x15,0xc4,0x89
])

function setup(t:TestContext,reply?:(run:AgentRun)=>Promise<void>) {
  const dir=mkdtempSync(join(tmpdir(),'quick-ux-'))
  let records=new Records(dir)
  const {scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  const projects=records.projects=new LocalProjects(records.db,dir,dir)
  const projectPath=join(dir,'demo')
  mkdirSync(join(projectPath,'src'),{recursive:true})
  writeFileSync(join(projectPath,'src','app.ts'),'export const ok=true\n')
  writeFileSync(join(projectPath,'.env'),'SECRET=123\n')
  const outsideFile=join(dir,'outside.txt')
  writeFileSync(outsideFile,'secret outside')
  symlinkSync(outsideFile,join(projectPath,'escape.txt'))
  const project=projects.add(scopeId,botId,projectPath)
  const generation=randomUUID()
  const connect=()=>records.agents=new AgentManager(records,engine=>({engine,file:join(dir,engine),version:'1',env:{},
    selection:{instanceId:engine,generation},current:()=>true}),async run=>{
    if(reply)return reply(run)
    if(run.prompt.includes('拟定需求方案')) {
      run.text(JSON.stringify({goal:'调整按钮',logic:'更新文案',scope:'src/app.ts',acceptance:'构建通过'}))
      return
    }
    run.text('[PASS] 完成')
  },new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192})))
  let manager=connect()
  let channel=new Channel(records)
  const view={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  assert.equal(channel.handle({...view,revision:records.locate().revision,op:'view.subscribe',requestId:randomUUID()}).error,undefined)
  t.after(async()=>{
    channel.close()
    await manager.close()
    records.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  function send(command:AgentCommand) {
    const response=channel.handle({...view,revision:records.locate().revision,op:'agent',command,requestId:randomUUID()})
    assert.ok(response.agent,response.error)
    return response.agent
  }
  async function waitIdle() {
    for(let i=0;i<80;i++) {
      const state=send({kind:'list',project}).view!
      if(!state.busy.length)return state
      await new Promise(resolve=>setTimeout(resolve,15))
    }
    throw Error('timeout')
  }
  async function startDraft(text:string,extra:Partial<AgentStart>={}) {
    records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run(text,view.chatId)
    return send({kind:'start',project,role:'auto',engine:'',permission:'edit',fresh:false,worktree:false,review:false,test:false,plan:true,...extra})
  }
  async function request(command:AgentCommand) {
    const reply=await channel.receive({...view,revision:records.locate().revision,op:'agent',command,requestId:randomUUID()})
    assert.ok(reply.agent,reply.error)
    return reply.agent
  }
  async function reopen() {
    channel.close()
    await manager.close()
    records.db.close()
    records=new Records(dir)
    records.personalDefault='Codex'
    records.projects=new LocalProjects(records.db,dir,dir)
    manager=connect()
    channel=new Channel(records)
    assert.equal(channel.handle({...view,revision:records.locate().revision,op:'view.subscribe',requestId:randomUUID()}).error,undefined)
  }
  function association(op:'project.remove'|'project.add') {
    const action={...view,revision:records.locate().revision,requestId:randomUUID()}
    return op==='project.remove'?channel.handle({...action,op,projectId:project}):channel.handle({...action,op},[projectPath])
  }
  return {dir,project,projectPath,records,view,send,waitIdle,startDraft,request,reopen,association}
}

test('Diff 解析器按文件拆分 unified diff 并统计增删行数，非标准内容优雅回退',()=>{
  const sample=[
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,2 +1,3 @@',
    ' const a=1',
    '-const b=2',
    '+const b=3',
    '+const c=4',
    'diff --git a/src/b.ts b/src/b.ts',
    '--- a/src/b.ts',
    '+++ b/src/b.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new'
  ].join('\n')
  const files=parseDiffFiles(sample)
  assert.equal(files.length,2)
  assert.equal(files[0].path,'src/a.ts')
  assert.equal(files[0].added,2)
  assert.equal(files[0].removed,1)
  assert.equal(files[1].path,'src/b.ts')
  assert.equal(files[1].added,1)
  assert.equal(files[1].removed,1)
  assert.deepEqual(parseDiffFiles('变更0'),[])
})

test('reveal 路径校验仅放行检出目录内普通文件，严格拦截越界、软链与敏感文件',t=>{
  const {project,projectPath,send}=setup(t)
  const okRoot=send({kind:'reveal',project,app:'finder'})
  assert.equal(okRoot.accepted,true)
  assert.equal(okRoot.location,projectPath)

  const okFile=send({kind:'reveal',project,path:'src/app.ts',app:'editor'})
  assert.equal(okFile.accepted,true)
  assert.equal(okFile.location,join(projectPath,'src','app.ts'))

  assert.throws(()=>resolveCheckoutItem(projectPath,'../outside.txt'),/SCOPE_DENIED/)
  assert.throws(()=>resolveCheckoutItem(projectPath,'escape.txt'),/SCOPE_DENIED/)
  assert.throws(()=>resolveCheckoutItem(projectPath,'.env'),/SCOPE_DENIED/)
  assert.ok(send({kind:'reveal',project,path:'../outside.txt',app:'editor'}).error)
  assert.ok(send({kind:'reveal',project,path:'escape.txt',app:'editor'}).error)
  assert.ok(send({kind:'reveal',project,path:'.env',app:'editor'}).error)
})

test('attachImage 校验图片魔数与大小并写入隔离附件目录，拒绝伪造格式',t=>{
  const {send}=setup(t)
  const ok=send({kind:'attachImage',mime:'image/png',data:tinyPng.toString('base64')})
  assert.equal(ok.accepted,true)
  assert.ok(ok.attachment?.path&&existsSync(ok.attachment.path))
  assert.deepEqual(readFileSync(ok.attachment.path),tinyPng)

  const forged=send({kind:'attachImage',mime:'image/png',data:Buffer.from('not a png at all').toString('base64')})
  assert.equal(forged.accepted,undefined)
  assert.match(forged.error??'',/不支持的图片格式/)
})

test('快捷交付 deliver 不覆盖现有草稿，校验任务版本与分支后进入受控预检',async t=>{
  const {project,records,view,send,waitIdle,startDraft}=setup(t)
  const started=await startDraft('快速改一下按钮文案',{plan:undefined})
  assert.equal(started.accepted,true)
  const afterRun=await waitIdle()
  const task=afterRun.tasks![0]
  assert.ok(task)

  // 写入正在编辑的新草稿，验证 deliver 绝不覆盖它。
  records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run('正在写的另一条草稿',view.chatId)

  const badBranch=send({kind:'deliver',project,taskId:task.id,latest:task.latest,push:false,branch:'refs/heads/bad'})
  assert.match(badBranch.error??'',/分支名格式无效/)

  const stale=send({kind:'deliver',project,taskId:task.id,latest:randomUUID(),push:false})
  assert.match(stale.error??'',/任务已有新进展/)

  const ok=send({kind:'deliver',project,taskId:task.id,latest:task.latest,push:true,branch:'dev'})
  assert.equal(ok.accepted,true)
  await waitIdle()
  assert.equal(records.locate().draft.body,'正在写的另一条草稿')
  const latestJob=send({kind:'list',project,taskId:task.id}).view!.jobs.at(-1)!
  assert.equal(latestJob.confirmedPlan?.delivery?.commit,true)
  assert.equal(latestJob.confirmedPlan?.delivery?.push,true)
  assert.equal(latestJob.confirmedPlan?.delivery?.branch,'dev')
})

test('多仓工作区允许子仓普通源码复用始终允许，但仍拦截 .git、.env、越界与单仓嵌套子仓',t=>{
  const root=mkdtempSync(join(tmpdir(),'multi-repo-edit-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  // 多仓工作区：根目录无 .git，包含子仓 sub/.git
  const ws=join(root,'workspace')
  mkdirSync(join(ws,'sub','.git'),{recursive:true})
  mkdirSync(join(ws,'sub','src'),{recursive:true})
  writeFileSync(join(ws,'sub','src','meal.ts'),'export const a=1\n')
  writeFileSync(join(ws,'sub','.env'),'KEY=1\n')
  writeFileSync(join(root,'outside.txt'),'secret')
  symlinkSync(join(root,'outside.txt'),join(ws,'sub','link.ts'))

  assert.equal(permittedWorkspaceEdit(ws,'sub/src/meal.ts'),true)
  assert.equal(permittedWorkspaceEdit(ws,'sub/.git/config'),false)
  assert.equal(permittedWorkspaceEdit(ws,'sub/.env'),false)
  assert.equal(permittedWorkspaceEdit(ws,'sub/link.ts'),false)
  assert.equal(permittedWorkspaceEdit(ws,'../outside.txt'),false)

  // 单仓项目：根目录有 .git，仍严格拦截嵌套子仓
  const single=join(root,'single')
  mkdirSync(join(single,'.git'),{recursive:true})
  mkdirSync(join(single,'nested','.git'),{recursive:true})
  writeFileSync(join(single,'nested','app.ts'),'export const b=2\n')
  assert.equal(permittedWorkspaceEdit(single,'nested/app.ts'),false)
})

test('审批说明精简器分离短文件列表与可折叠原始 diff',()=>{
  const parsed=summarizeApproval({
    id:'a1',
    title:'允许修改文件？',
    detail:'修改 /Users/demo/azt-toc-badge/aztagent/src/a.ts, /Users/demo/azt-toc-badge/aztagent/src/b.ts\n@@ -1,2 +1,3 @@\n-old\n+new',
    options:['拒绝','允许一次','始终允许'],
    fileScope:'task'
  },'/Users/demo/azt-toc-badge')
  assert.deepEqual(parsed.files,['aztagent/src/a.ts','aztagent/src/b.ts'])
  assert.match(parsed.extra??'',/@@ -1,2 \+1,3 @@/)
})

test('快捷交付 deliver 对上次中断的回合直接拦截并给出明确提示，不浪费模型预检',async t=>{
  const {project,records,send,waitIdle,startDraft}=setup(t)
  await startDraft('临时改动',{plan:undefined})
  const afterRun=await waitIdle()
  const task=afterRun.tasks![0]
  // 模拟重启中断状态
  records.db.prepare(`UPDATE local_projects.jobs SET body=json_set(body,'$.state','interrupted') WHERE id=?`).run(task.latest)
  const blocked=send({kind:'deliver',project,taskId:task.id,latest:task.latest,push:true})
  assert.equal(blocked.accepted,undefined)
  assert.match(blocked.error??'',/中断或异常未正常结束/)
})

test('C09 Antigravity 文件审批在确认时失效，界面与回执都记为拒绝',async t=>{
  let current=true,answer=''
  const {startDraft,waitIdle,send,project}=setup(t,async run=>{
    answer=await run.ask({title:'允许文件工具写入此项目文件？',detail:'marker.txt',options:['拒绝','允许一次']},()=>current)
    run.text('完成')
  })
  assert.ok(send({kind:'save',project,policy:{...defaultPolicy,test:false,review:false,fixes:0}}).accepted)
  const started=await startDraft('@Antigravity 开发，请写入文件',{permission:'ask',plan:undefined})
  assert.ok(started.accepted,started.error)
  const pending=()=>send({kind:'list',project}).view!.jobs.find(row=>row.id===started.target)?.approvals[0]
  await t.waitFor(()=>assert.ok(pending()))
  const request=pending()!
  assert.deepEqual(request.options,['拒绝','允许一次'])
  current=false
  const result=send({kind:'answer',job:started.target!,approval:request.id,value:'允许一次'})
  assert.match(result.error??'',/文件申请已变化/)
  const job=(await waitIdle()).jobs.find(row=>row.id===started.target)!
  assert.equal(answer,'拒绝')
  assert.equal(job.steps.find(step=>step.id===request.id)?.title,'操作许可 · 拒绝')
})

for(const count of [0,151])test('C09 命令拒写后再追加 '+count+' 步，重开仍提示核对产物，正文不能触发提示',async t=>{
  const {startDraft,waitIdle,reopen,send,project}=setup(t,async run=>{
    run.step({id:'tool',title:'node check.mjs',state:'failed',commandWriteDenied:true})
    for(let i=0;i<count;i++)run.step({id:String(i),title:'查看',state:'done'})
    run.text('EPERM')
  })
  assert.ok(send({kind:'save',project,policy:{...defaultPolicy,test:false,review:false,fixes:0}}).accepted)
  const started=await startDraft('@Antigravity 开发，请检查脚本',{permission:'ask',plan:undefined})
  assert.ok(started.accepted,started.error)
  await waitIdle()
  await reopen()
  const job=(await waitIdle()).jobs.find(row=>row.id===started.target)!
  assert.equal(job.engine,'Antigravity')
  assert.equal(job.state,'ended')
  assert.equal(job.steps.some(step=>step.commandWriteDenied),count===0)
  const noop=()=>{}
  const render=()=>renderToStaticMarkup(createElement(TaskRow,{job,latest:true,names:new Map(),file:noop,answer:noop,
    dispatch:noop,control:noop,history:noop,perform:async()=>false,manage:noop,openSource:noop,stop:noop,retry:noop,resume:noop}))
  assert.match(render(),/回合结束.*命令写入被拒.*检查产物.*另行.*项目内文件工具/)
  job.repair=true
  assert.ok(job.verification)
  job.verification.verified=true
  job.verification.checks={test:'pass',review:'pass'}
  assert.doesNotMatch(render(),/验证通过 · 待验收/)
  // 旧记录仅有工具步骤，仍须识别。仅正文含 EPERM 的独立记录不能触发提示。
  delete job.commandWriteDenied
  if(!count)assert.match(render(),/命令写入被拒/)
  job.steps=[]
  assert.doesNotMatch(render(),/命令写入被拒/)
  assert.match(render(),/验证通过 · 待验收/)
})

test('命令审批提示每次确认，分支查询只展示单次选项',()=>{
  const approval={id:'query',title:'允许执行此命令？',detail:'git branch --show-current',command:true,options:['拒绝','允许一次']}
  const html=renderToStaticMarkup(createElement(ApprovalForm,{job:'job',approval,answer:()=>{}}))
  assert.match(html,/再次运行同一命令也需确认/)
  assert.match(html,/允许一次/)
  assert.doesNotMatch(html,/始终允许|恢复命令确认/)
})

function gitSync(cwd:string,args:string[]) {
  return execFileSync('/usr/bin/git',['-c','advice.defaultBranchName=false',...args],{cwd,encoding:'utf8',env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',LC_ALL:'C'}}).trim()
}

test('A03 快捷交付仅提交预览中的文件版本，等长改写、切换分支、HEAD 或任务变化须重览',async t=>{
  const {project,projectPath,request,startDraft,waitIdle}=setup(t)
  const git=(...args:string[])=>gitSync(projectPath,args)
  git('init')
  git('config','user.name','Fixture')
  git('config','user.email','test@example.com')
  git('add','src/app.ts')
  git('commit','-m','init')
  await startDraft('修改入口',{plan:undefined})
  const task=(await waitIdle()).tasks![0]
  const target={project,taskId:task.id}
  const path='src/app.ts'
  writeFileSync(join(projectPath,path),'version a')
  async function preview() {
    const scan=await request({kind:'gitInspect',...target})
    return {kind:'gitCommit' as const,...target,preview:scan.gitInspect!.preview,
      message:'更新入口',files:[{repo:'.',path}],push:false}
  }
  const before=git('rev-parse','HEAD')
  const stale=await preview()
  writeFileSync(join(projectPath,path),'version b')
  assert.match((await request(stale)).error??'',/重新扫描/)
  assert.equal(git('rev-parse','HEAD'),before)
  const switched=await preview()
  git('switch','-c','other')
  assert.match((await request(switched)).error??'',/重新扫描/)
  const moved=await preview()
  git('commit','--allow-empty','-m','advance')
  assert.match((await request(moved)).error??'',/重新扫描/)
  const current=await preview()
  assert.ok((await request({...current,taskId:randomUUID()})).error)
  assert.equal((await request(current)).accepted,true)
  assert.equal(git('show','HEAD:src/app.ts'),'version b')
})

test('A04 无上游时首次提交和后续提交均仅保留在本地，旧历史不会传到空远端',async t=>{
  const {dir,project,projectPath,request,startDraft,waitIdle}=setup(t)
  const origin=join(dir,'empty.git')
  gitSync(dir,['init','--bare',origin])
  gitSync(projectPath,['init'])
  gitSync(projectPath,['remote','add','origin',origin])
  writeFileSync(join(dir,'.gitconfig'),'[user]\n name = Fixture\n email = fixture@example.com\n')
  await startDraft('更新入口',{plan:undefined})
  const target={project,taskId:(await waitIdle()).tasks![0].id}
  for(const version of [1,2]) {
    writeFileSync(join(projectPath,'src/app.ts'),'version '+version)
    const scan=await request({kind:'gitInspect',...target})
    const result=await request({kind:'gitCommit',...target,preview:scan.gitInspect!.preview,
      message:'首次交付',files:[{repo:'.',path:'src/app.ts'}],push:true})
    assert.equal(result.gitCommit?.results[0].pushed,false,result.error)
    assert.match(result.gitCommit!.results[0].warning??'',/上游.*核对/)
    assert.equal(gitSync(projectPath,['rev-list','--count','HEAD']),String(version))
    assert.equal(gitSync(origin,['for-each-ref']),'')
  }
})

/** 仅在临时目录中建子仓与 bare 远端，用首次推送建立干净基线。 */
function childRepo(dir:string,projectPath:string,repo:string) {
  const origin=join(dir,repo+'.git')
  const local=join(projectPath,repo)
  mkdirSync(local)
  gitSync(dir,['init','--bare',origin])
  const git=(...args:string[])=>gitSync(local,args)
  git('init')
  git('config','user.name','Fixture')
  git('config','user.email','test@example.com')
  git('remote','add','origin',origin)
  writeFileSync(join(local,'app.ts'),'initial')
  git('add','app.ts')
  git('commit','-m','init')
  git('push','-u','origin','HEAD')
  return {repo,local,origin,git}
}

test('A03 已完成任务可重新预览，任务状态、上游地址或同名仓库被替换后拒绝旧确认',async t=>{
  const {dir,project,projectPath,startDraft,waitIdle,request,send}=setup(t)
  const child=childRepo(dir,projectPath,'one')
  await startDraft('修改入口',{plan:undefined})
  const task=(await waitIdle()).tasks![0]
  const target={project,taskId:task.id}
  writeFileSync(join(child.local,'app.ts'),'reviewed')
  async function inspect() {
    const scan=await request({kind:'gitInspect',...target})
    assert.ok(scan.gitInspect,scan.error)
    return {kind:'gitCommit' as const,...target,preview:scan.gitInspect.preview,
      message:'提交入口',files:[{repo:'one',path:'app.ts'}],push:false}
  }
  const open=await inspect()
  assert.equal(send({kind:'finish',...target,latest:task.latest,closed:true}).accepted,true)
  assert.match((await request(open)).error??'',/重新扫描/)
  const closed=await inspect()
  child.git('remote','set-url','origin',join(dir,'new.git'))
  assert.match((await request(closed)).error??'',/重新扫描/)
  const old=await inspect()
  renameSync(child.local,join(dir,'old'))
  mkdirSync(child.local)
  renameSync(join(dir,'old/.git'),join(child.local,'.git'))
  renameSync(join(dir,'old/app.ts'),join(child.local,'app.ts'))
  assert.match((await request(old)).error??'',/重新扫描/)
  assert.equal(child.git('rev-list','--count','HEAD'),'1')
  assert.equal((await request(await inspect())).accepted,true)
})

test('A04 同一上游配置多个推送地址时保留本地提交，两个远端均不得更新',async t=>{
  const {dir,project,projectPath,startDraft,waitIdle,request}=setup(t)
  const child=childRepo(dir,projectPath,'one')
  const other=join(dir,'other.git')
  gitSync(dir,['clone','--bare',child.origin,other])
  child.git('remote','set-url','--add','--push','origin',child.origin)
  child.git('remote','set-url','--add','--push','origin',other)
  const before=child.git('rev-parse','HEAD')
  await startDraft('修改入口',{plan:undefined})
  const target={project,taskId:(await waitIdle()).tasks![0].id}
  writeFileSync(join(child.local,'app.ts'),'reviewed')
  const scan=await request({kind:'gitInspect',...target})
  const result=await request({kind:'gitCommit',...target,preview:scan.gitInspect!.preview,
    message:'提交入口',files:[{repo:'one',path:'app.ts'}],push:true})
  assert.equal(result.gitCommit?.results[0].pushed,false)
  assert.match(result.gitCommit!.results[0].warning??'',/推送地址/)
  assert.equal(child.git('rev-parse','HEAD^'),before)
  for(const remote of [child.origin,other])assert.equal(gitSync(remote,['rev-parse','HEAD']),before)
})

test('A03 提交钩子改写选中文件时不推送未预览的内容，续聊重开不能用仅推送绕过',async t=>{
  const {dir,project,projectPath,startDraft,waitIdle,request,reopen}=setup(t,async run=>{
    run.diff('diff --git a/one/app.ts b/one/app.ts\n+reviewed')
    run.text('[PASS] 完成')
  })
  const child=childRepo(dir,projectPath,'one')
  await startDraft('修改入口',{plan:undefined})
  const target={project,taskId:(await waitIdle()).tasks![0].id}
  writeFileSync(join(child.local,'app.ts'),'reviewed')
  const before=child.git('rev-parse','HEAD')
  const scan=await request({kind:'gitInspect',...target})
  writeFileSync(join(child.local,'.git/hooks/pre-commit'),
    '#!/bin/sh\necho changed > app.ts\ngit add app.ts\n',{mode:0o700})
  const result=await request({kind:'gitCommit',...target,preview:scan.gitInspect!.preview,
    message:'提交入口',files:[{repo:'one',path:'app.ts'}],push:true})
  assert.equal(result.gitCommit?.results[0].pushed,false)
  assert.match(result.gitCommit!.results[0].warning??'',/重新扫描/)
  assert.equal(gitSync(child.origin,['rev-parse','HEAD']),before)
  const follow=await startDraft('说明本次改动',{taskId:target.taskId,plan:undefined,infer:false})
  assert.equal(follow.accepted,true,follow.error)
  await waitIdle()
  await reopen()
  writeFileSync(join(child.local,'app.ts'),'draft')
  const again=await request({kind:'gitInspect',...target})
  assert.deepEqual(again.gitInspect?.receipts,result.gitCommit?.results)
  const repo=again.gitInspect!.repos[0]
  assert.equal(repo.files[0].fromTask,true)
  assert.equal(repo.pendingPush,undefined)
  const rejected=await request({kind:'gitPush',...target,preview:again.gitInspect!.preview,repo:repo.repo,
    branch:repo.branch,head:child.git('rev-parse','HEAD'),upstream:repo.upstream!})
  assert.ok(rejected.error)
  assert.equal(gitSync(child.origin,['rev-parse','HEAD']),before)
})

test('A03 移除重加同一目录复用项目编号，旧提交和补推均要求重新预览',async t=>{
  const {dir,project,projectPath,startDraft,waitIdle,request,association}=setup(t)
  const child=childRepo(dir,projectPath,'one')
  await startDraft('更新入口',{plan:undefined})
  const target={project,taskId:(await waitIdle()).tasks![0].id}
  function reattach() {
    assert.equal(association('project.remove').error,undefined)
    assert.equal(association('project.add').openChatId,project)
  }
  const before=child.git('rev-parse','HEAD')
  writeFileSync(join(child.local,'app.ts'),'edited')
  const scan=await request({kind:'gitInspect',...target})
  const commit={kind:'gitCommit' as const,...target,preview:scan.gitInspect!.preview,
    message:'提交入口',files:[{repo:'one',path:'app.ts'}],push:false}
  reattach()
  assert.match((await request(commit)).error??'',/重新扫描/)
  assert.equal(child.git('rev-parse','HEAD'),before)
  const fresh=await request({kind:'gitInspect',...target})
  assert.ok((await request({...commit,preview:fresh.gitInspect!.preview})).gitCommit?.results[0].commit)
  const pending=(await request({kind:'gitInspect',...target})).gitInspect!
  const repo=pending.repos[0]
  reattach()
  const old=await request({kind:'gitPush',...target,preview:pending.preview,repo:repo.repo,
    branch:repo.branch,head:repo.pendingPush!.head,upstream:repo.upstream!})
  assert.match(old.error??'',/重新扫描/)
  assert.equal(gitSync(child.origin,['rev-parse','HEAD']),before)
})

test('A05 提交和补推期间不能移除项目，结束后释放关联',async t=>{
  const {dir,project,projectPath,startDraft,waitIdle,request,association}=setup(t)
  const child=childRepo(dir,projectPath,'one')
  await startDraft('更新入口',{plan:undefined})
  const target={project,taskId:(await waitIdle()).tasks![0].id}
  writeFileSync(join(child.local,'app.ts'),'edited')
  const scan=await request({kind:'gitInspect',...target})
  const commit=request({kind:'gitCommit',...target,preview:scan.gitInspect!.preview,
    message:'提交入口',files:[{repo:'one',path:'app.ts'}],push:false})
  const removal=association('project.remove')
  const result=await commit
  assert.equal(removal.error,'OUTCOME_UNKNOWN')
  assert.ok(result.gitCommit?.results[0].commit)
  const pending=(await request({kind:'gitInspect',...target})).gitInspect!
  const repo=pending.repos[0]
  const push=request({kind:'gitPush',...target,preview:pending.preview,repo:repo.repo,
    branch:repo.branch,head:repo.pendingPush!.head,upstream:repo.upstream!})
  const during=association('project.remove')
  assert.equal((await push).gitCommit?.results[0].pushed,true)
  assert.equal(during.error,'OUTCOME_UNKNOWN')
  assert.equal(association('project.remove').error,undefined)
})

test('A05 多仓交付异步期间排斥另一提交和同目录任务，失败释放后队列可领取',async t=>{
  const {dir,project,projectPath,startDraft,waitIdle,request,send}=setup(t)
  const {local}=childRepo(dir,projectPath,'one')
  await startDraft('修改入口',{plan:undefined})
  const target={project,taskId:(await waitIdle()).tasks![0].id}
  writeFileSync(join(local,'app.ts'),'edited')
  const scan=await request({kind:'gitInspect',...target})
  const cmd={kind:'gitCommit' as const,...target,preview:scan.gitInspect!.preview,
    message:'提交入口',files:[{repo:'one',path:'app.ts'}],push:false}
  writeFileSync(join(local,'.git','hooks','pre-commit'),'#!/bin/sh\nexit 1\n',{mode:0o700})
  const first=request(cmd)
  const second=await request(cmd)
  const next=await startDraft('检查文档',{plan:undefined,fresh:true})
  const during=send({kind:'list',project}).view!
  const failed=await first
  assert.match(second.error??'',/占用|正在执行/)
  assert.equal(next.accepted,true,next.error)
  assert.ok(during.tasks?.some(task=>task.status==='排队中'))
  assert.match(failed.error??failed.gitCommit?.results[0].warning??'',/提交失败/)
  for(let i=0;i<100;i++) {
    if(send({kind:'list',project}).view!.tasks?.every(task=>task.status==='待验收'))return
    await new Promise(resolve=>setTimeout(resolve,40))
  }
  assert.fail('交付失败后未释放同目录任务')
})

test('A05 首仓已推、次仓提交失败、末仓推送失败，重开只补失败操作，保留逐仓回执',async t=>{
  const {dir,project,projectPath,startDraft,waitIdle,request,reopen}=setup(t)
  const repos=['first','second','third'].map(repo=>childRepo(dir,projectPath,repo))
  await startDraft('修改入口',{plan:undefined})
  const target={project,taskId:(await waitIdle()).tasks![0].id}
  const [first,second,third]=repos
  for(const child of repos)writeFileSync(join(child.local,'app.ts'),'change')
  const rejectCommit=join(second.local,'.git/hooks/pre-commit')
  const rejectPush=join(third.origin,'hooks/pre-receive')
  for(const hook of [rejectCommit,rejectPush])writeFileSync(hook,'#!/bin/sh\nexit 1\n',{mode:0o700})
  async function inspect() {
    const scan=await request({kind:'gitInspect',...target})
    assert.ok(scan.gitInspect,scan.error)
    return scan.gitInspect
  }
  const scan=await inspect()
  const commit={kind:'gitCommit' as const,...target,preview:scan.preview,message:'更新入口',push:true,
    files:repos.map(({repo})=>({repo,path:'app.ts'}))}
  const result=await request(commit)
  assert.ok(result.gitCommit,result.error)
  const rows=result.gitCommit.results
  assert.deepEqual(rows.map(row=>[row.repo,!!row.commit,row.pushed]),[
    ['first',true,true],['second',false,false],['third',true,false]])
  assert.match(rows[1].warning??'',/提交失败/)
  assert.match(rows[2].warning??'',/推送/)
  assert.equal(gitSync(first.origin,['rev-parse','HEAD']),rows[0].commit)
  assert.equal(second.git('rev-list','--count','HEAD'),'1')
  assert.notEqual(gitSync(third.origin,['rev-parse','HEAD']),rows[2].commit)
  for(const hook of [rejectCommit,rejectPush])rmSync(hook)
  const follow=await startDraft('说明入口改动',{taskId:target.taskId,plan:undefined,infer:false})
  assert.equal(follow.accepted,true,follow.error)
  assert.equal((await waitIdle()).tasks!.find(task=>task.id===target.taskId)?.latest,follow.target)
  await reopen()
  const retry=await inspect()
  assert.deepEqual(retry.receipts,rows)
  assert.deepEqual(retry.repos.filter(row=>row.files.length).map(row=>row.repo),['second'])
  assert.ok((await request(commit)).error)
  const pending=retry.repos.find(row=>row.repo==='third')!
  assert.equal(pending.pendingPush?.head,rows[2].commit)
  const push={kind:'gitPush' as const,...target,preview:retry.preview,repo:pending.repo,
    branch:pending.branch,head:pending.pendingPush!.head,upstream:pending.upstream!}
  assert.equal((await request(push)).gitCommit?.results[0].pushed,true)
  assert.ok((await request(push)).error)
  const remaining=await inspect()
  assert.deepEqual(remaining.receipts?.map(row=>[row.repo,row.pushed]),[['first',true],['second',false],['third',true]])
  const done=await request({...commit,preview:remaining.preview,files:[commit.files[1]]})
  assert.equal(done.gitCommit?.results[0].pushed,true,done.error)
  await reopen()
  const final=await inspect()
  assert.equal(final.receipts?.filter(row=>row.pushed).length,3)
  assert.equal(final.repos.length,0)
  for(const child of repos) {
    assert.equal(child.git('rev-list','--count','HEAD'),'2')
    assert.equal(gitSync(child.origin,['rev-parse','HEAD']),child.git('rev-parse','HEAD'))
  }
})

async function acceptedPair(t:TestContext) {
  const {dir,projectPath,project,startDraft,send,request,waitIdle,reopen,records}=setup(t,async run=>{
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify({goal:'验证码登录',logic:'更新入口',scope:'两个仓库',acceptance:'构建通过'}))
    if(run.prompt.includes('本轮职责：主力开发')) {
      run.diff([first,second].map(({local,repo,git})=>{
        writeFileSync(join(local,'app.ts'),'updated')
        return git('diff','--full-index','--src-prefix=a/'+repo+'/','--dst-prefix=b/'+repo+'/')+'\n'
      }).join(''))
      return run.text('已更新两个登录入口')
    }
    if(run.prompt.includes('运行相关测试')) {
      const step={id:'test',title:'node --test app.test.js'}
      run.step({...step,state:'active',commandStarted:true})
      run.step({...step,state:'done',detail:'两个入口通过',exitCode:0})
    }
    run.text('[PASS]\n核对两个仓库的登录入口通过')
  })
  writeFileSync(join(projectPath,'app.test.js'),'// 合成测试回执')
  const policy={...defaultPolicy,roles:{review:{engine:'Antigravity' as const,model:''}}}
  assert.ok(send({kind:'save',project,policy}).accepted)
  const first=childRepo(dir,projectPath,'one')
  const second=childRepo(dir,projectPath,'two')
  const draft=await startDraft('新增验证码登录功能',{permission:'ask',test:true,review:true})
  const proposal=(await waitIdle()).jobs.find(job=>job.id===draft.target)!
  assert.equal(proposal.proposal?.status,'pending')
  const target={project,taskId:proposal.taskId!}
  const confirm={kind:'proposal' as const,action:'confirm' as const,...target,job:proposal.id,version:proposal.proposal.version}
  const execution=send(confirm)
  assert.ok(execution.target,execution.error)
  await waitIdle()
  const task={kind:'edition' as const,...target,latest:execution.target}
  const view1=send({...task,action:{op:'read'}}).edition!
  const edition=view1.editions[0].id
  const pending=send({...task,action:{op:'submit',edition,stamp:view1.stamp}})
  assert.ok(pending.edition,view1.editions[0].reason??pending.error)
  assert.equal((await waitIdle()).tasks![0].status,'待验收')
  assert.ok(send({...task,action:{op:'accept',edition,stamp:pending.edition.stamp}}).accepted)
  const files=[first,second].map(({repo})=>({repo,path:'app.ts'}))
  return {first,second,files,edition,execution,target,confirm,proposal,records,request,reopen,send,waitIdle}
}

test('D05 已签收双仓次仓提交号落盘中断，重开只核实本版次仓并显式补推',async t=>{
  const {first,second,files,edition,execution,target,records,request,reopen}=await acceptedPair(t)
  loseLocalReceipt(records,'two')
  const scan=async()=>(await request({kind:'gitInspect',...target})).gitInspect!
  const cmd={kind:'gitCommit' as const,...target,preview:(await scan()).preview,message:'更新登录入口',push:true,files}
  assert.ok((await request(cmd)).error)
  const head=second.git('rev-parse','HEAD')
  assert.equal(gitSync(first.origin,['rev-parse','HEAD']),first.git('rev-parse','HEAD'))
  assert.equal(gitSync(second.origin,['rev-parse','HEAD']),second.git('rev-parse','HEAD^'))
  await reopen()
  const retry=await scan()
  assert.deepEqual(retry.receipts?.map(row=>[row.repo,row.editionId,row.sourceJob,row.pushed]),
    [['one',edition,execution.target,true],['two',edition,execution.target,false]])
  assert.deepEqual(retry.repos.map(row=>row.repo),['two'])
  const [repo]=retry.repos
  assert.deepEqual(repo.pendingPush,{head,paths:['app.ts']})
  assert.equal(gitSync(second.origin,['rev-parse','HEAD']),second.git('rev-parse','HEAD^'))
  const row=(await request({kind:'gitPush',...target,preview:retry.preview,repo:repo.repo,branch:repo.branch,
    upstream:repo.upstream!,head})).gitCommit!.results[0]
  assert.equal(row.editionId,edition)
  assert.equal(row.pushed,true)
  assert.equal(gitSync(second.origin,['rev-parse','HEAD']),head)
  for(const child of [first,second])assert.equal(child.git('rev-list','--count','HEAD'),'2')
})

test('D01 D05 双仓部分交付重开后重复确认不重放，补推仍指向同一执行回合和方案条件',async t=>{
  const {first,second,files,edition,execution,target,confirm,proposal,records,request,reopen,send,waitIdle}=await acceptedPair(t)
  const reject=join(second.origin,'hooks/pre-receive')
  writeFileSync(reject,'#!/bin/sh\nexit 1\n',{mode:0o700})
  const scan=(await request({kind:'gitInspect',...target})).gitInspect!
  const commit={kind:'gitCommit' as const,...target,preview:scan.preview,message:'更新登录入口',push:true,files}
  const rows=(await request(commit)).gitCommit!.results
  assert.deepEqual(rows.map(row=>[row.repo,row.sourceJob,row.pushed]),[['one',execution.target,true],['two',execution.target,false]])
  assert.ok(rows.every(row=>row.editionId===edition))
  rmSync(reject)
  const changeEdition=records.db.prepare("UPDATE local_projects.quick_receipts SET result=json_set(result,'$.editionId',?) WHERE repo='two'")
  changeEdition.run(randomUUID())
  assert.match((await request({kind:'gitInspect',...target})).error??'',/签收版本/)
  changeEdition.run(edition)
  // 同一分支和文件名也可能对应未验收的另一笔提交，回执中的提交号不能单独背书。
  const verified=second.git('rev-parse','HEAD')
  const parent=second.git('rev-parse','HEAD^')
  second.git('reset','--soft',parent)
  writeFileSync(join(second.local,'app.ts'),'unreviewed')
  second.git('commit','-am','different content')
  const change=records.db.prepare("UPDATE local_projects.quick_receipts SET result=json_set(result,'$.commit',?) WHERE repo='two'")
  change.run(second.git('rev-parse','HEAD'))
  const wrong=(await request({kind:'gitInspect',...target})).gitInspect!
  assert.ok(!wrong.repos.some(item=>item.pendingPush),'仅能补推签收版的真实提交')
  second.git('reset','--keep',verified)
  change.run(verified)
  await reopen()
  assert.equal(send(confirm).target,execution.target)
  assert.ok((await request(commit)).error)
  const retry=(await request({kind:'gitInspect',...target})).gitInspect!
  assert.deepEqual(retry.receipts,rows)
  assert.deepEqual(retry.repos.map(row=>row.repo),['two'])
  const repo=retry.repos[0]
  const push={kind:'gitPush' as const,...target,preview:retry.preview,repo:repo.repo,branch:repo.branch,
    upstream:repo.upstream!,head:repo.pendingPush!.head}
  const done=(await request(push)).gitCommit!.results[0]
  assert.equal(done.pushed,true)
  assert.equal(done.sourceJob,execution.target)
  assert.equal(done.editionId,edition)
  assert.ok((await request(push)).error)
  const view=await waitIdle()
  const source=view.jobs.find(job=>job.id===done.sourceJob)!
  assert.equal(source.confirmedPlan?.job,proposal.id)
  assert.equal(source.confirmedPlan?.version,confirm.version)
  assert.deepEqual(planCriteria(source.confirmedPlan),[{id:'v1-1',text:'构建通过'}])
  assert.equal(view.tasks![0].status,'已完成')
  assert.equal(view.tasks![0].edition,'accepted')
  assert.deepEqual((await request({kind:'gitInspect',...target})).gitInspect?.receipts,[rows[0],done])
  for(const child of [first,second])assert.equal(gitSync(child.origin,['rev-list','--count','HEAD']),'2')
})

async function recoveryRepo(t:TestContext) {
  const session=setup(t)
  const {dir,project,projectPath,startDraft,waitIdle,request}=session
  const child=childRepo(dir,projectPath,'one')
  const {repo,local,git}=child
  const parent=git('rev-parse','HEAD')
  const pushes=join(local,'.git/pushes')
  writeFileSync(join(local,'.git/hooks/pre-push'),'#!/bin/sh\necho push >> .git/pushes\n',{mode:0o700})
  const count=()=>existsSync(pushes)?readFileSync(pushes,'utf8').trim().split('\n').length:0
  await startDraft('修改入口',{plan:undefined})
  const task=(await waitIdle()).tasks![0]
  const target={project,taskId:task.id}
  writeFileSync(join(local,'app.ts'),'change')
  assert.equal(task.status,'待验收')
  async function inspect() {
    const scan=await request({kind:'gitInspect',...target})
    assert.ok(scan.gitInspect,scan.error)
    return scan.gitInspect
  }
  async function commit(push:boolean) {
    return request({kind:'gitCommit',...target,preview:(await inspect()).preview,push,message:'更新入口',files:[{repo,path:'app.ts'}]})
  }
  async function retry() {
    const scan=await inspect()
    const row=scan.repos.find(item=>item.repo===repo)
    assert.ok(row?.pendingPush,'丢失远端回执后仍须提供核实入口')
    return {kind:'gitPush' as const,...target,preview:scan.preview,repo,branch:row.branch,upstream:row.upstream!,head:row.pendingPush.head}
  }
  return {...session,...child,task,parent,inspect,commit,retry,count}
}

/** 模拟 Git 已创建提交、首份带提交号的结果尚未持久化时工作台退出。 */
function loseLocalReceipt(records:Records,repo:'one'|'two'='one') {
  records.db.exec("CREATE TEMP TRIGGER lose_local BEFORE INSERT ON local_projects.quick_receipts "+
    "WHEN NEW.repo='"+repo+"' AND json_extract(NEW.result,'$.commit')<>'' BEGIN SELECT RAISE(ABORT,'lost local receipt'); END;")
}

/** 子宿主只打开父用例的临时工作台，在指定回执已提交后退出。 */
function interruptCommit(dir:string,project:string,taskId:string,stop:'prepared'|'committing'|'launch'|'granted'='prepared') {
  const child=spawnSync(process.execPath,['--test','--test-isolation=none','--test-name-pattern=^D05 意图落盘',__filename],{
    cwd:dir,encoding:'utf8',timeout:20000,
    env:{...process.env,NODE_TEST_CONTEXT:undefined,BANDI_COMMIT_CHILD:JSON.stringify({project,taskId,stop})}
  })
  assert.equal(child.status,73,child.stderr+child.stdout)
}

test('D05 意图落盘后宿主退出，重开仅凭新确认恢复原仓原文件一次',async t=>{
  if(process.env.BANDI_COMMIT_CHILD) {
    const {stop,...target}=JSON.parse(process.env.BANDI_COMMIT_CHILD)
    const dir=process.cwd()
    const records=new Records(dir)
    records.personalDefault='Codex'
    records.projects=new LocalProjects(records.db,dir,dir)
    records.agents=new AgentManager(records,()=>undefined)
    const channel=new Channel(records)
    const view={scopeId:records.identity().scopeId,chatId:records.locate().chatId,viewId:randomUUID(),revision:records.locate().revision}
    assert.ok(!channel.handle({...view,op:'view.subscribe',requestId:randomUUID()}).error)
    const send=(command:AgentCommand)=>channel.receive({...view,op:'agent',command,requestId:randomUUID()})
    const scan=await send({kind:'gitInspect',...target})
    if(stop==='prepared') {
      records.db.function('interrupt_commit',()=>process.exit(73))
      records.db.exec('CREATE TEMP TRIGGER interrupt BEFORE INSERT ON local_projects.quick_receipts '+
        'WHEN EXISTS(SELECT 1 FROM quick_receipts WHERE repo=NEW.repo) BEGIN SELECT interrupt_commit(); END;')
    } else if(stop==='committing'||stop==='granted') {
      // SQLite 触发器仍在事务内。只在真正提交返回后退出，避免回滚成 prepared。
      const exec=records.db.exec.bind(records.db)
      const state=records.db.prepare("SELECT json_extract(intent,'$.permit') permit FROM local_projects.quick_receipts "+
        "WHERE json_extract(intent,'$.state')='committing'")
      t.mock.method(records.db,'exec',(sql:string)=>{
        exec(sql)
        if(sql!=='COMMIT')return
        const row=state.get()
        if(row&&(stop==='committing'||!row.permit))process.exit(73)
      })
    } else {
      // 首个写命令已拉起，发放文件清单的事务尚未提交。退出使子进程只读到 EOF。
      records.db.function('interrupt_launch',()=>process.exit(73))
      records.db.exec("CREATE TEMP TRIGGER interrupt BEFORE INSERT ON local_projects.quick_receipts "+
        "WHEN EXISTS(SELECT 1 FROM quick_receipts WHERE repo=NEW.repo AND json_extract(intent,'$.permit') IS NOT NULL) "+
        "BEGIN SELECT interrupt_launch(); END;")
    }
    const reply=await send({kind:'gitCommit',...target,preview:scan.agent!.gitInspect!.preview,push:true,
      message:'更新入口',files:[{repo:'one',path:'app.ts'}]})
    assert.fail(reply.agent?.error??reply.error??'未中断')
  }
  const {dir,local,git,project,task,parent,inspect,reopen,commit,count,request}=await recoveryRepo(t)
  const old={kind:'gitCommit' as const,project,taskId:task.id,preview:(await inspect()).preview,push:true,
    message:'更新入口',files:[{repo:'one',path:'app.ts'}]}
  interruptCommit(dir,project,task.id)
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.ok((await request(old)).error,'旧预览不能覆盖中断的操作')
  await reopen()
  assert.equal((await inspect()).receipts?.[0].commit,'')
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.equal(count(),0)
  writeFileSync(join(local,'app.ts'),'different')
  assert.ok((await commit(true)).error)
  writeFileSync(join(local,'app.ts'),'change')
  const fresh={...old,preview:(await inspect()).preview}
  const result=await request(fresh)
  assert.equal(result.gitCommit?.results[0].pushed,true,result.error)
  assert.ok((await request(fresh)).error)
  assert.equal(git('rev-list','--count','HEAD'),'2')
  assert.equal(count(),1)
})

test('D05 committing 已落盘但未启动 Git，重开复验并重新确认后只交付一次',async t=>{
  const {dir,local,git,project,task,parent,inspect,reopen,count,request}=await recoveryRepo(t)
  const started=join(local,'.git/started')
  writeFileSync(join(local,'.git/hooks/pre-commit'),'#!/bin/sh\necho start >> .git/started\n',{mode:0o700})
  const old={kind:'gitCommit' as const,project,taskId:task.id,preview:(await inspect()).preview,push:true,
    message:'更新入口',files:[{repo:'one',path:'app.ts'}]}
  interruptCommit(dir,project,task.id,'committing')
  assert.ok((await request(old)).error)
  await reopen()
  const scan=await inspect()
  assert.equal(scan.receipts?.[0].commit,'')
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.equal(existsSync(started),false)
  assert.equal(count(),0)
  const fresh={...old,preview:scan.preview}
  const result=await request(fresh)
  assert.equal(result.gitCommit?.results[0].pushed,true,result.error)
  assert.ok((await request(fresh)).error)
  assert.equal(git('rev-parse','HEAD^'),parent)
  assert.equal(readFileSync(started,'utf8'),'start\n')
  assert.equal(count(),1)
})

for(const tracked of [true,false])test('D05 启动许可事务中断，保留无关暂存项，重开新确认仅提交原文件 · '+(tracked?'已跟踪':'新增'),async t=>{
  const {dir,local,git,project,task,reopen,inspect,commit,count}=await recoveryRepo(t)
  if(!tracked) {
    git('rm','--cached','app.ts')
    git('commit','-m','remove')
    git('push','origin','HEAD')
  }
  const before=git('rev-parse','HEAD')
  const initialPushes=count()
  writeFileSync(join(local,'other.ts'),'other')
  git('add','other.ts')
  const status=git('status','--porcelain')
  interruptCommit(dir,project,task.id,'launch')
  await reopen()
  assert.equal((await inspect()).receipts?.[0].commit,'')
  assert.equal(git('rev-parse','HEAD'),before)
  assert.equal(git('status','--porcelain'),status)
  const result=await commit(false)
  assert.ok(result.gitCommit?.results[0].commit,result.error)
  assert.equal(git('diff','--name-only',before,'HEAD'),'app.ts')
  assert.equal(git('diff','--cached','--name-only'),'other.ts')
  assert.equal(git('rev-parse','HEAD^'),before)
  assert.equal(count(),initialPushes)
})

test('D05 新增文件发放许可时 Git 已持索引锁，仍只提交勾选项',async t=>{
  const {records,local,git,project,task,parent,inspect,request,count}=await recoveryRepo(t)
  writeFileSync(join(local,'new.ts'),'new')
  // 让 Git 有机会在宿主提交许可事务之前进入等待输入的阶段。
  records.db.function('wait_for_git',()=>{
    const wait=new Int32Array(new SharedArrayBuffer(4))
    for(let i=0;i<100&&!existsSync(join(local,'.git/index.lock'));i++)Atomics.wait(wait,0,0,5)
    return null
  })
  records.db.exec("CREATE TEMP TRIGGER delay BEFORE INSERT ON local_projects.quick_receipts "+
    "WHEN EXISTS(SELECT 1 FROM quick_receipts WHERE repo=NEW.repo AND json_extract(intent,'$.permit') IS NOT NULL) "+
    "BEGIN SELECT wait_for_git(); END;")
  const result=await request({kind:'gitCommit',project,taskId:task.id,preview:(await inspect()).preview,push:false,
    message:'新增文件',files:[{repo:'one',path:'new.ts'}]})
  const row=result.gitCommit?.results[0]
  assert.ok(row?.commit,result.error??row?.warning)
  assert.equal(git('diff','--name-only',parent,'HEAD'),'new.ts')
  assert.equal(count(),0)
})

for(const fault of ['缺许可','许可已消费','外部回退','同名不同内容','确认时许可丢失'])
test('D05 committing 重开不凭相同 HEAD 放行 · '+fault,async t=>{
  const {dir,local,git,records,project,task,parent,reopen,inspect,request,count}=await recoveryRepo(t)
  const losePermit=()=>records.db.exec("UPDATE local_projects.quick_receipts SET intent=json_remove(intent,'$.permit')")
  interruptCommit(dir,project,task.id,fault==='许可已消费'?'granted':'committing')
  if(fault==='缺许可')losePermit()
  if(fault==='外部回退') {
    git('commit','-am','external')
    git('reset','--soft',parent)
  }
  if(fault==='同名不同内容')writeFileSync(join(local,'app.ts'),'other')
  if(fault!=='确认时许可丢失')await reopen()
  const scan=await inspect()
  if(fault==='确认时许可丢失')losePermit()
  const result=await request({kind:'gitCommit',project,taskId:task.id,preview:scan.preview,push:true,
    message:'更新入口',files:[{repo:'one',path:'app.ts'}]})
  assert.match(result.error??'',/核实|核对|变化/)
  assert.equal((await inspect()).receipts?.[0].commit,'')
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.equal(count(),0)
})

test('D05 准备中断后外部提交再回退到原父，重开不得用相同 HEAD 认领未执行',async t=>{
  const {dir,git,project,task,parent,inspect,reopen,commit,count}=await recoveryRepo(t)
  interruptCommit(dir,project,task.id)
  git('commit','-am','更新入口')
  git('reset','--soft',parent)
  await reopen()
  assert.match((await commit(true)).error??'',/核实/)
  assert.equal((await inspect()).receipts?.[0].commit,'')
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.equal(count(),0)
})

test('D05 重试确认到启动之间再次回退，拒绝覆盖原历史后继续提交',async t=>{
  const {dir,project,task,records,git,parent,commit,count}=await recoveryRepo(t)
  interruptCommit(dir,project,task.id)
  records.db.function('rewind_checkout',()=>{
    git('commit','--allow-empty','-m','external')
    git('reset','--soft',parent)
    return null
  })
  records.db.exec('CREATE TEMP TRIGGER rewind BEFORE INSERT ON local_projects.quick_receipts '+
    "WHEN json_extract(NEW.intent,'$.state')='prepared' BEGIN SELECT rewind_checkout(); END;")
  assert.ok((await commit(true)).error)
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.equal(count(),0)
})

test('D05 意图宿主仍活跃、缺失进程或历史凭据、存在索引锁均不可恢复',async t=>{
  const {records,local,git,parent,commit,count,inspect,reopen}=await recoveryRepo(t)
  records.db.exec('CREATE TEMP TRIGGER block_start BEFORE INSERT ON local_projects.quick_receipts '+
    "WHEN EXISTS(SELECT 1 FROM quick_receipts WHERE repo=NEW.repo) BEGIN SELECT RAISE(ABORT,'stop'); END;")
  assert.ok((await commit(true)).error)
  records.db.exec('DROP TRIGGER block_start')
  assert.match((await commit(true)).error??'',/核实/,'原宿主仍活跃')
  records.db.exec("UPDATE local_projects.quick_receipts SET intent=json_remove(intent,'$.ownerPid')")
  assert.match((await commit(true)).error??'',/核实/,'缺宿主身份')
  const exited=spawnSync('/usr/bin/true')
  assert.equal(exited.status,0)
  records.db.prepare("UPDATE local_projects.quick_receipts SET intent=json_set(intent,'$.ownerPid',?)").run(exited.pid)
  const lock=join(local,'.git/index.lock')
  writeFileSync(lock,'')
  assert.match((await commit(true)).error??'',/核实/,'其他 Git 写操作尚未结束')
  rmSync(lock)
  records.db.exec("UPDATE local_projects.quick_receipts SET intent=json_remove(intent,'$.history')")
  await reopen()
  assert.match((await commit(true)).error??'',/核实/,'缺历史证据')
  assert.equal((await inspect()).receipts?.[0].commit,'')
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.equal(count(),0)
})

test('D05 已进入 committing 后 Git 拒绝且失败回执丢失，HEAD 和日志未变也不释放',async t=>{
  const {records,local,git,parent,commit,count,inspect,reopen}=await recoveryRepo(t)
  const hook=join(local,'.git/hooks/pre-commit')
  writeFileSync(hook,'#!/bin/sh\necho started > .git/started\nexit 1\n',{mode:0o700})
  records.db.exec('CREATE TEMP TRIGGER lose_failure BEFORE INSERT ON local_projects.quick_receipts '+
    "WHEN json_extract(NEW.intent,'$.state')='failed' BEGIN SELECT RAISE(ABORT,'lost failure'); END;")
  const before=git('reflog','show','HEAD')
  assert.ok((await commit(true)).error)
  assert.ok(existsSync(join(local,'.git/started')))
  rmSync(hook)
  await reopen()
  assert.equal(git('reflog','show','HEAD'),before)
  assert.match((await commit(true)).error??'',/核实/)
  assert.equal((await inspect()).receipts?.[0].commit,'')
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.equal(count(),0)
})

test('D05 已执行后丢回执又被外部回退，原父和文件均相同仍保留待核实',async t=>{
  const {records,git,parent,commit,count,inspect,reopen}=await recoveryRepo(t)
  loseLocalReceipt(records)
  assert.ok((await commit(true)).error)
  assert.notEqual(git('rev-parse','HEAD'),parent)
  git('reset','--soft',parent)
  await reopen()
  assert.match((await commit(true)).error??'',/核实/)
  assert.equal((await inspect()).receipts?.[0].commit,'')
  assert.equal(git('rev-parse','HEAD'),parent)
  assert.equal(count(),0)
})

test('D05 已知失败重开只重试原检出、原父提交和原文件版本，旧确认不可重放',async t=>{
  const {local,project,task,request,git,parent,reopen,inspect,commit,count}=await recoveryRepo(t)
  const reject=join(local,'.git/hooks/pre-commit')
  writeFileSync(reject,'#!/bin/sh\nexit 1\n',{mode:0o700})
  const cmd={kind:'gitCommit' as const,project,taskId:task.id,preview:(await inspect()).preview,
    files:[{repo:'one',path:'app.ts'}],message:'更新入口',push:true}
  const failed=(await request(cmd)).gitCommit!.results[0]
  assert.ok(!failed.commit&&failed.warning)
  rmSync(reject)
  assert.ok((await request(cmd)).error,'不得重放旧确认')
  await reopen()
  const branch=git('branch','--show-current')
  git('switch','-c','elsewhere')
  assert.ok((await commit(false)).error,'更换检出')
  git('switch',branch)
  git('commit','--allow-empty','-m','external')
  assert.ok((await commit(false)).error,'父提交变化')
  git('reset','--soft',parent)
  writeFileSync(join(local,'app.ts'),'unreviewed')
  assert.ok((await commit(false)).error,'同路径不同内容')
  assert.deepEqual((await inspect()).receipts,[failed])
  assert.equal(count(),0)
  writeFileSync(join(local,'app.ts'),'change')
  assert.equal((await commit(true)).gitCommit?.results[0].pushed,true)
  assert.equal(count(),1)
})

test('D05 正在提交时并发扫描不能抢先核销本地意图',async t=>{
  const {local,project,task,request,inspect,count}=await recoveryRepo(t)
  const target={project,taskId:task.id}
  const ready=join(local,'.git/ready')
  const done=join(local,'.git/done')
  writeFileSync(join(local,'.git/hooks/post-commit'),[
    '#!/bin/sh','touch .git/ready','i=0',
    'while test ! -f .git/done && test $i -lt 100; do sleep 0.05; i=$((i+1)); done'
  ].join('\n'),{mode:0o700})
  const work=request({kind:'gitCommit',...target,preview:(await inspect()).preview,push:true,
    files:[{repo:'one',path:'app.ts'}],message:'更新入口'})
  for(let i=0;i<100&&!existsSync(ready);i++)await new Promise(resolve=>setTimeout(resolve,40))
  const concurrent=await request({kind:'gitInspect',...target})
  writeFileSync(done,'')
  const reply=await work
  assert.ok(existsSync(ready))
  assert.equal(reply.gitCommit?.results[0].pushed,true,reply.error)
  assert.equal(count(),1)
  assert.ok(concurrent.error||!concurrent.gitInspect?.receipts?.[0].commit)
})

test('D05 旧表无意图列，重开保留原回执，缺提交号不得按同名文件认领或覆盖',async t=>{
  const {records,git,local,reopen,inspect,commit,count}=await recoveryRepo(t)
  assert.ok((await commit(false)).gitCommit?.results[0].commit)
  records.db.exec("ALTER TABLE local_projects.quick_receipts DROP COLUMN intent; "+
    "UPDATE local_projects.quick_receipts SET paths='[]',result=json_set(result,'$.commit','','$.warning','提交结果待核实')")
  await reopen()
  const scan=await inspect()
  assert.equal(scan.receipts?.[0].commit,'')
  assert.ok(!scan.repos.some(row=>row.pendingPush))
  writeFileSync(join(local,'app.ts'),'later')
  assert.match((await commit(false)).error??'',/核实/)
  assert.equal(git('rev-list','--count','HEAD'),'2')
  assert.equal(count(),0)
})

test('D05 本地提交号落盘前中断，重开按原意图核实，仅确认后补推该笔',async t=>{
  const {records,origin,git,parent,task,local,request,reopen,commit,inspect,retry,count}=await recoveryRepo(t)
  loseLocalReceipt(records)
  assert.ok((await commit(true)).error)
  const head=git('rev-parse','HEAD')
  assert.notEqual(head,parent)
  assert.equal(git('log','-1','--format=%s'),'更新入口')
  assert.equal(count(),0)
  writeFileSync(join(local,'app.ts'),'later')
  await reopen()
  const scan=await inspect()
  assert.equal(scan.receipts?.[0].commit,head)
  assert.equal(scan.receipts[0].sourceJob,task.latest)
  assert.equal(scan.receipts[0].pushed,false)
  assert.deepEqual(scan.repos[0].pendingPush,{head,paths:['app.ts']})
  assert.match((await commit(false)).error??'',/核实/)
  await reopen()
  const push=await retry()
  assert.equal(gitSync(origin,['rev-parse','HEAD']),parent)
  assert.equal(count(),0)
  const row=(await request(push)).gitCommit!.results[0]
  assert.equal(row.commit,head)
  assert.equal(row.pushed,true)
  assert.equal(count(),1)
  assert.equal(gitSync(origin,['rev-parse','HEAD']),head)
  assert.equal(git('rev-list','--count','HEAD'),'2')
  assert.equal(readFileSync(join(local,'app.ts'),'utf8'),'later')
})

test('D05 提交钩子同父同树替换 HEAD，不能把外部提交当作原操作推送',async t=>{
  const {local,git,parent,origin,commit,inspect,count,reopen}=await recoveryRepo(t)
  writeFileSync(join(local,'.git/hooks/post-commit'),[
    '#!/bin/sh',
    'other=$(git commit-tree HEAD^{tree} -p HEAD^ -m external)',
    'git update-ref -m external HEAD "$other" HEAD'
  ].join('\n'),{mode:0o700})
  const row=(await commit(true)).gitCommit!.results[0]
  assert.equal(git('log','-1','--format=%s'),'external')
  assert.equal(row.commit,'')
  assert.equal(row.pushed,false)
  await reopen()
  assert.ok(!(await inspect()).repos.some(row=>row.pendingPush))
  assert.equal(gitSync(origin,['rev-parse','HEAD']),parent)
  assert.equal(count(),0)
})

test('D05 同名同父但内容不同的外部提交不能借改号回执补推',async t=>{
  const {records,local,git,parent,commit,reopen,inspect,count}=await recoveryRepo(t)
  assert.ok((await commit(false)).gitCommit?.results[0].commit)
  git('reset','--soft',parent)
  writeFileSync(join(local,'app.ts'),'unreviewed')
  git('commit','-am','更新入口')
  records.db.prepare("UPDATE local_projects.quick_receipts SET result=json_set(result,'$.commit',?)").run(git('rev-parse','HEAD'))
  await reopen()
  assert.ok(!(await inspect()).repos.some(row=>row.pendingPush))
  assert.equal(count(),0)
})

test('D05 中断后同父同树的外部提交不能认领原意图，也不能追加覆盖',async t=>{
  const {records,local,git,parent,commit,reopen,inspect,count}=await recoveryRepo(t)
  loseLocalReceipt(records)
  assert.ok((await commit(false)).error)
  const original=git('rev-parse','HEAD')
  const external=git('commit-tree','HEAD^{tree}','-p',parent,'-m','更新入口','-m','外部重建')
  git('update-ref','-m','external','HEAD',external,original)
  await reopen()
  const scan=await inspect()
  assert.equal(scan.receipts?.[0].commit,'')
  assert.ok(!scan.repos.some(row=>row.pendingPush))
  writeFileSync(join(local,'app.ts'),'later')
  assert.match((await commit(false)).error??'',/核实/)
  assert.equal(git('rev-parse','HEAD'),external)
  assert.equal(count(),0)
})

test('D05 远端已达但最终回执写入失败，重开核实只补回执，不再推送或签收',async t=>{
  const {records,origin,git,task,request,reopen,waitIdle,commit,inspect,retry,count}=await recoveryRepo(t)
  records.db.exec("CREATE TEMP TRIGGER lose_receipt BEFORE INSERT ON local_projects.quick_receipts "+
    "WHEN json_extract(NEW.result,'$.pushed')=1 BEGIN SELECT RAISE(ABORT,'lost receipt'); END;")
  assert.ok((await commit(true)).error)
  const head=git('rev-parse','HEAD')
  assert.equal(gitSync(origin,['rev-parse','HEAD']),head)
  assert.equal(git('rev-parse','@{upstream}'),head)
  assert.equal(count(),1)
  await reopen()
  const push=await retry()
  assert.equal(count(),1)
  const result=(await request(push)).gitCommit?.results[0]
  assert.equal(result?.pushed,true)
  assert.equal(result?.sourceJob,task.latest)
  assert.equal(result?.reconciled,true)
  assert.ok((await request(push)).error)
  await reopen()
  const final=await inspect()
  assert.deepEqual(final.receipts,[result])
  assert.equal(final.repos.length,0)
  assert.equal(count(),1)
  assert.equal((await waitIdle()).tasks![0].status,'待验收')
})

test('D05 续聊后按原回合核实独立 pushurl，跟踪引用滞后也不重复推送',async t=>{
  const {dir,origin,git,task,parent,request,reopen,startDraft,waitIdle,commit,inspect,retry,count}=await recoveryRepo(t)
  const destination=join(dir,'push.git')
  gitSync(dir,['clone','--bare',origin,destination])
  git('remote','set-url','--push','origin',destination)
  const reject=join(destination,'hooks/pre-receive')
  writeFileSync(reject,'#!/bin/sh\nexit 1\n',{mode:0o700})
  const row=(await commit(true)).gitCommit!.results[0]
  assert.equal(row.pushed,false)
  assert.equal(JSON.stringify(row).includes(destination),false,'拒收回执不可带出推送地址')
  assert.equal(count(),1)
  rmSync(reject)
  gitSync(destination,['fetch',git('rev-parse','--show-toplevel'),'HEAD:refs/heads/'+row.branch])
  assert.equal(git('rev-parse','@{upstream}'),parent)
  const follow=await startDraft('继续核对',{taskId:task.id,plan:undefined,infer:false})
  assert.equal(follow.accepted,true)
  await waitIdle()
  await reopen()
  const push=await retry()
  const result=(await request(push)).gitCommit!.results[0]
  assert.equal(result.pushed,true)
  assert.equal(result.reconciled,true)
  assert.equal(result.sourceJob,task.latest)
  assert.equal(count(),1)
  assert.equal(gitSync(origin,['rev-parse','HEAD']),parent)
  assert.equal(gitSync(destination,['rev-parse','HEAD']),row.commit)
  await reopen()
  assert.deepEqual((await inspect()).receipts,[result])
})

test('D05 查询后接收前远端退到祖父，拒绝一次快进两笔，重开须重新确认',async t=>{
  const {local,origin,git,parent,request,commit,retry,reopen}=await recoveryRepo(t)
  git('commit','--allow-empty','-m','parent')
  git('push','origin','HEAD')
  const expected=git('rev-parse','HEAD')
  const row=(await commit(false)).gitCommit!.results[0]
  const ref='refs/heads/'+row.branch
  // 只在 receive-pack 公告引用前回退，ls-remote 仍观察到正确的直接父提交。
  writeFileSync(join(local,'.git/rewind'),[
    '#!/bin/sh','set -eu',
    '/usr/bin/git --git-dir="$1" update-ref '+ref+' '+parent+' '+expected,
    'exec /usr/bin/git receive-pack "$1"'
  ].join('\n'),{mode:0o700})
  git('config','remote.origin.receivepack','./.git/rewind')
  const push=await retry()
  const result=(await request(push)).gitCommit!.results[0]
  assert.equal(gitSync(origin,['rev-parse',ref]),parent)
  assert.equal(result.pushed,false)
  assert.match(result.warning??'',/核实/)
  git('config','--unset','remote.origin.receivepack')
  await reopen()
  assert.ok((await request(push)).error)
  assert.equal((await request(await retry())).gitCommit?.results[0].pushed,false)
  assert.equal(gitSync(origin,['rev-parse',ref]),parent)
  gitSync(origin,['update-ref',ref,expected,parent])
  assert.equal((await request(await retry())).gitCommit?.results[0].pushed,true)
  assert.equal(gitSync(origin,['rev-parse',ref]),row.commit)
})

test('D05 缺失目标、远端漂移均不执行 push，恢复直接父提交后必须重新确认',async t=>{
  const {origin,git,request,parent,commit,retry,count}=await recoveryRepo(t)
  const row=(await commit(false)).gitCommit!.results[0]
  const ref='refs/heads/'+row.branch
  gitSync(origin,['update-ref','-d',ref])
  const missing=await retry()
  const unknown=(await request(missing)).gitCommit!.results[0]
  assert.equal(unknown.pushed,false)
  assert.match(unknown.warning??'',/核实/)
  assert.equal(count(),0)
  const other=git('commit-tree','HEAD^{tree}','-p',parent,'-m','另一笔提交')
  gitSync(origin,['fetch',git('rev-parse','--show-toplevel'),other+':'+ref])
  const drift=await retry()
  assert.equal((await request(drift)).gitCommit?.results[0].pushed,false)
  assert.equal(count(),0)
  gitSync(origin,['update-ref',ref,parent,other])
  assert.ok((await request(drift)).error,'失败回执不得复用原确认')
  assert.equal(count(),0)
  assert.equal((await request(await retry())).gitCommit?.results[0].pushed,true)
  assert.equal(count(),1)
  assert.equal(gitSync(origin,['rev-parse','HEAD']),row.commit)
})

test('D05 拒绝错回合回执，旧版回执沿用原主键，拒收后重复确认无效',async t=>{
  const {records,task,origin,project,request,reopen,commit,retry,count}=await recoveryRepo(t)
  await commit(false)
  records.db.prepare("UPDATE local_projects.quick_receipts SET result=json_set(result,'$.sourceJob',?)").run(randomUUID())
  assert.ok((await request({kind:'gitInspect',project,taskId:task.id})).error)
  records.db.exec("UPDATE local_projects.quick_receipts SET result=json_remove(result,'$.sourceJob')")
  await reopen()
  const push=await retry()
  const reject=join(origin,'hooks/pre-receive')
  writeFileSync(reject,'#!/bin/sh\nexit 1\n',{mode:0o700})
  assert.equal((await request(push)).gitCommit?.results[0].pushed,false)
  rmSync(reject)
  assert.ok((await request(push)).error)
  assert.equal(count(),1)
  const recovered=(await request(await retry())).gitCommit!.results[0]
  assert.equal(recovered.pushed,true)
  assert.equal(recovered.sourceJob,task.latest)
  assert.equal(count(),2)
})

test('D05 预览后源回执失效或推送地址换绑时不得补推',async t=>{
  const {records,git,request,dir,origin,parent,commit,inspect,retry,count}=await recoveryRepo(t)
  await commit(false)
  const push=await retry()
  const other=join(dir,'other.git')
  gitSync(dir,['clone','--bare',origin,other])
  git('remote','set-url','--push','origin',other)
  assert.ok((await request(push)).error)
  assert.equal((await inspect()).repos.length,0)
  git('remote','set-url','--push','origin',origin)
  const fresh=await retry()
  records.db.exec('DELETE FROM local_projects.quick_receipts')
  assert.ok((await request(fresh)).error,'失去来源凭据后应拒绝旧预览')
  assert.equal(count(),0)
  for(const bare of [origin,other])assert.equal(gitSync(bare,['rev-parse','HEAD']),parent)
})

test('D05 跟踪引用漂移后仅可核实，重开后不能用新提交覆盖未核实回执',async t=>{
  const {origin,local,git,parent,request,commit,retry,count,inspect,reopen}=await recoveryRepo(t)
  const reject=join(origin,'hooks/pre-receive')
  writeFileSync(reject,'#!/bin/sh\nexit 1\n',{mode:0o700})
  const row=(await commit(true)).gitCommit!.results[0]
  assert.ok(row.commit&&row.warning&&!row.pushed)
  rmSync(reject)
  const tracking=git('rev-parse','--symbolic-full-name','@{upstream}')
  const other=git('commit-tree','HEAD^{tree}','-p',parent,'-m','分叉')
  git('update-ref',tracking,other,parent)
  writeFileSync(join(local,'app.ts'),'later')
  await reopen()
  assert.match((await commit(false)).error??'',/核实/)
  assert.deepEqual((await inspect()).receipts,[row])
  assert.equal(git('rev-parse','HEAD'),row.commit)
  assert.deepEqual((await inspect()).repos[0].pendingPush,{head:row.commit,paths:['app.ts'],verifyOnly:true})
  const verify=await retry()
  assert.equal((await request(verify)).gitCommit?.results[0].pushed,false)
  assert.equal(gitSync(origin,['rev-parse','HEAD']),parent)
  assert.equal(count(),1)
  git('update-ref',tracking,parent,other)
  assert.ok((await request(verify)).error)
  assert.equal((await request(await retry())).gitCommit?.results[0].pushed,true)
  assert.equal(count(),2)
  assert.equal(gitSync(origin,['rev-parse','HEAD']),row.commit)
})

test('D05 跟踪引用分叉时也可核实远端已达，仅补回执',async t=>{
  const {records,origin,git,parent,commit,reopen,request,retry,count,inspect}=await recoveryRepo(t)
  loseLocalReceipt(records)
  assert.ok((await commit(true)).error)
  const head=git('rev-parse','HEAD')
  const branch=git('symbolic-ref','HEAD')
  gitSync(origin,['fetch',git('rev-parse','--show-toplevel'),'HEAD:'+branch])
  const other=git('commit-tree','HEAD^{tree}','-p',parent,'-m','分叉')
  git('update-ref',git('rev-parse','--symbolic-full-name','@{upstream}'),other,parent)
  await reopen()
  assert.equal((await inspect()).repos[0]?.pendingPush?.verifyOnly,true)
  const row=(await request(await retry())).gitCommit!.results[0]
  assert.equal(row.pushed,true)
  assert.equal(row.reconciled,true)
  assert.equal(row.commit,head)
  assert.equal(git('rev-parse','@{upstream}'),other)
  assert.equal(count(),0)
})

test('D05 仅本地跟踪引用丢失仍可核实已达，禁止自动重建跟踪引用',async t=>{
  const {records,request,git,commit,reopen,retry,inspect,count}=await recoveryRepo(t)
  records.db.exec("CREATE TEMP TRIGGER lose_pushed BEFORE INSERT ON local_projects.quick_receipts "+
    "WHEN json_extract(NEW.result,'$.pushed')=1 BEGIN SELECT RAISE(ABORT,'lost receipt'); END;")
  assert.ok((await commit(true)).error)
  const tracking=git('rev-parse','--symbolic-full-name','@{upstream}')
  git('update-ref','-d',tracking)
  await reopen()
  assert.equal((await inspect()).repos[0]?.pendingPush?.verifyOnly,true)
  assert.equal((await request(await retry())).gitCommit?.results[0].reconciled,true)
  assert.equal(git('for-each-ref',tracking),'')
  assert.equal(count(),1)
})

test('D05 同仓追加提交不能覆盖待核实回执，其他仓仍可独立提交',async t=>{
  const {dir,projectPath,project,local,origin,git,task,request,reopen,commit,inspect,retry,count}=await recoveryRepo(t)
  const reject=join(origin,'hooks/pre-receive')
  writeFileSync(reject,'#!/bin/sh\nexit 1\n',{mode:0o700})
  const first=(await commit(true)).gitCommit!.results[0]
  assert.equal(first.pushed,false)
  rmSync(reject)
  await reopen()
  writeFileSync(join(local,'app.ts'),'next change')
  const second=childRepo(dir,projectPath,'two')
  writeFileSync(join(second.local,'app.ts'),'second change')
  assert.match((await commit(false)).error??'',/核实/)
  assert.equal(git('rev-parse','HEAD'),first.commit)
  const scan=await inspect()
  assert.deepEqual(scan.receipts,[first])
  const next=await request({kind:'gitCommit',project,taskId:task.id,preview:scan.preview,message:'提交第二仓',
    push:false,files:[{repo:second.repo,path:'app.ts'}]})
  assert.ok(next.gitCommit?.results[0].commit,next.error)
  assert.equal(count(),1)
  assert.equal((await request(await retry())).gitCommit?.results[0].pushed,true)
  assert.equal(count(),2)
  assert.equal(gitSync(origin,['rev-parse','HEAD']),first.commit)
  assert.equal(readFileSync(join(local,'app.ts'),'utf8'),'next change')
})

test('D05 远端收下后立即回退，不能把 Git 退出零当作已达或回推',async t=>{
  const {origin,request,parent,commit,retry,count}=await recoveryRepo(t)
  writeFileSync(join(origin,'hooks/post-receive'),'#!/bin/sh\nread old new ref\ngit update-ref "$ref" "$old" "$new"\n',{mode:0o700})
  const result=(await commit(true)).gitCommit!.results[0]
  assert.equal(gitSync(origin,['rev-parse','HEAD']),parent)
  assert.equal(result.pushed,false)
  assert.match(result.warning??'',/核实/)
  assert.equal(count(),1)
  const verify=await retry()
  assert.equal((await request(verify)).gitCommit?.results[0].pushed,false)
  assert.equal(count(),1)
})

test('A05 同路径的外部提交缺少本任务交付证据，扫描和直接补推都拒绝认领',async t=>{
  const {dir,project,projectPath,request,startDraft,waitIdle}=setup(t,async run=>{
    writeFileSync(join(projectPath,'src/app.ts'),'task change')
    run.diff(gitSync(projectPath,['diff','--full-index','--','src/app.ts']))
    run.text('[PASS] 完成')
  })
  const origin=join(dir,'origin.git')
  gitSync(dir,['init','--bare',origin])
  const git=(...args:string[])=>gitSync(projectPath,args)
  git('init')
  git('config','user.name','Fixture')
  git('config','user.email','test@example.com')
  git('remote','add','origin',origin)
  git('add','src/app.ts')
  git('commit','-m','init')
  git('push','-u','origin','HEAD')
  const before=git('rev-parse','HEAD')
  await startDraft('修改入口',{plan:undefined})
  const target={project,taskId:(await waitIdle()).tasks![0].id}
  const initial=await request({kind:'gitInspect',...target})
  assert.equal(initial.gitInspect?.repos[0]?.files.find(file=>file.path==='src/app.ts')?.fromTask,true)
  writeFileSync(join(projectPath,'src/app.ts'),'unrelated change')
  git('commit','--only','-m','external','--','src/app.ts')
  writeFileSync(join(projectPath,'other.ts'),'unrelated')
  const scan=(await request({kind:'gitInspect',...target})).gitInspect!
  const repo=scan.repos[0]
  assert.equal(repo.pendingPush,undefined)
  const rejected=await request({kind:'gitPush',...target,preview:scan.preview,repo:repo.repo,
    branch:repo.branch,head:git('rev-parse','HEAD'),upstream:repo.upstream!})
  assert.ok(rejected.error)
  assert.equal(gitSync(origin,['rev-parse','HEAD']),before)
})

test('快捷提交 · 复用宿主用户目录，干净工作区仅推送已核对的任务提交，拒绝过期提交及夹带历史',async t=>{
  const {dir,project,projectPath,records,request,startDraft,waitIdle}=setup(t)
  const origin=join(dir,'origin.git')
  gitSync(dir,['init','--bare',origin])
  gitSync(projectPath,['init'])
  gitSync(projectPath,['remote','add','origin',origin])
  gitSync(projectPath,['add','src/app.ts'])
  gitSync(projectPath,['-c','user.name=Test','-c','user.email=test@example.com','commit','-m','init'])
  gitSync(projectPath,['push','-u','origin','HEAD'])
  writeFileSync(join(dir,'.gitconfig'),'[user]\n name = Fixture\n email = fixture@example.com\n')
  await startDraft('修改入口',{plan:undefined})
  const task=(await waitIdle()).tasks![0]
  records.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.diff',?) WHERE id=?")
    .run('diff --git a/src/app.ts b/src/app.ts\n',task.latest)
  const target={project,taskId:task.id}
  writeFileSync(join(projectPath,'src/app.ts'),'export const ok=2\n')
  const initial=await request({kind:'gitInspect',...target})
  const commit={kind:'gitCommit' as const,...target,preview:initial.gitInspect!.preview,message:'更新入口',files:[{repo:'.',path:'src/app.ts'}],push:false}
  assert.equal((await request(commit)).accepted,true)
  assert.equal(gitSync(projectPath,['log','-1','--format=%ae']),'fixture@example.com')
  const scan=await request({kind:'gitInspect',...target})
  const repo=scan.gitInspect!.repos[0]
  const head=gitSync(projectPath,['rev-parse','HEAD'])
  assert.deepEqual(repo.pendingPush,{head,paths:['src/app.ts']})
  const retry={kind:'gitPush' as const,...target,preview:scan.gitInspect!.preview,repo:'.',branch:repo.branch,upstream:repo.upstream!,head}
  assert.match((await request({...retry,head:'a'.repeat(40)})).error??'',/已变化/)
  assert.match((await request({...retry,taskId:randomUUID()})).error??'',/任务或工作树/)
  writeFileSync(join(projectPath,'local.json'),'{}')
  gitSync(projectPath,['add','local.json'])
  assert.match((await request({...commit,preview:scan.gitInspect!.preview,push:true})).error??'',/未推送的本地提交/)
  assert.equal((await request(retry)).gitCommit?.results[0].pushed,true)
  assert.equal(gitSync(projectPath,['rev-parse','HEAD']),head)
  assert.equal(gitSync(origin,['rev-parse','refs/heads/'+repo.branch]),head)
  assert.equal(gitSync(projectPath,['diff','--cached','--name-only']),'local.json')
  assert.match((await request(retry)).error??'',/已变化/)
  // 同路径上的无关新提交不能冒充本任务刚刚推送成功的那一笔。
  writeFileSync(join(projectPath,'src/app.ts'),'someone else')
  gitSync(projectPath,['-c','user.name=Other','-c','user.email=other@example.com','commit','--only','-m','other','--','src/app.ts'])
  const changed=await request({kind:'gitInspect',...target})
  assert.equal(changed.gitInspect?.repos[0]?.pendingPush,undefined)
})

test('A04 仅提交勾选文件，远端前移即使无冲突也停止推送并保留提交、暂存区和工作区',async t=>{
  const {dir:root,projectPath:mine,project,startDraft,waitIdle,request,records}=setup(t)
  const origin=join(root,'origin.git')
  const mate=join(root,'mate')
  mkdirSync(origin)
  gitSync(origin,['init','--bare'])
  gitSync(mine,['init'])
  gitSync(mine,['remote','add','origin',origin])
  gitSync(mine,['config','user.name','Tester'])
  gitSync(mine,['config','user.email','tester@example.com'])
  mkdirSync(join(mine,'src'),{recursive:true})
  mkdirSync(join(mine,'.scratch'),{recursive:true})
  writeFileSync(join(mine,'src','meal.ts'),'export const v=1\n')
  writeFileSync(join(mine,'shared.ts'),'line1-base\n')
  writeFileSync(join(mine,'unrelated.json'),'{"a":1}\n')
  writeFileSync(join(mine,'.scratch','note.md'),'init\n')
  gitSync(mine,['add','src','shared.ts','unrelated.json','.scratch'])
  gitSync(mine,['commit','-m','init'])
  const branch=gitSync(mine,['symbolic-ref','--short','HEAD'])
  gitSync(mine,['push','-u','origin',branch])

  // 同事克隆并推送一个无冲突的新文件提交
  gitSync(root,['clone',origin,mate])
  gitSync(mate,['config','user.name','Mate'])
  gitSync(mate,['config','user.email','mate@example.com'])
  writeFileSync(join(mate,'teammate.ts'),'export const mate=true\n')
  gitSync(mate,['add','teammate.ts'])
  gitSync(mate,['commit','-m','teammate feature'])
  gitSync(mate,['push','origin',branch])

  // 我在本地修改业务文件 + 新建测试文件 + 修改 .scratch + 修改无关配置文件
  await startDraft('修改入口',{plan:undefined})
  const task=(await waitIdle()).tasks![0]
  const target={project,taskId:task.id}
  writeFileSync(join(mine,'src','meal.ts'),'export const v=2\n')
  records.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.diff',?) WHERE id=?")
    .run(gitSync(mine,['diff','--','src/meal.ts']),task.latest)
  writeFileSync(join(mine,'src','meal.test.ts'),'export const ok=true\n')
  writeFileSync(join(mine,'.scratch','note.md'),'updated note\n')
  writeFileSync(join(mine,'unrelated.json'),'{"a":999}\n')

  const inspected=(await request({kind:'gitInspect',...target})).gitInspect!
  assert.equal(inspected.repos.length,1)
  const files=inspected.repos[0].files
  assert.equal(files.find(f=>f.path==='src/meal.ts')?.fromTask,true)
  assert.equal(files.find(f=>f.path==='.scratch/note.md')?.scratch,true)
  assert.equal(files.find(f=>f.path==='unrelated.json')?.fromTask,false)

  const parent=gitSync(mine,['rev-parse','HEAD'])
  gitSync(mine,['add','unrelated.json'])
  const committed=(await request({kind:'gitCommit',...target,preview:inspected.preview,
    message:'优化随机维度',push:true,
    files:[{repo:'.',path:'src/meal.ts'},{repo:'.',path:'src/meal.test.ts'}]
  })).gitCommit!
  assert.equal(committed.results.length,1)
  assert.equal(committed.results[0].pushed,false)
  assert.match(committed.results[0].warning??'',/核对/)
  assert.equal(gitSync(mine,['rev-parse','HEAD^']),parent)
  assert.equal(gitSync(mine,['diff','--cached','--name-only']),'unrelated.json')
  // 核验提交内容仅包含所选 2 文件，且无关文件和 .scratch 完整保留在本地工作区
  const committedNames=gitSync(mine,['show','--name-only','--pretty=format:','HEAD']).split('\n').filter(Boolean).sort()
  assert.deepEqual(committedNames,['src/meal.test.ts','src/meal.ts'])
  assert.equal(readFileSync(join(mine,'unrelated.json'),'utf8'),'{"a":999}\n')
  assert.equal(readFileSync(join(mine,'.scratch','note.md'),'utf8'),'updated note\n')
  assert.equal(existsSync(join(mine,'teammate.ts')),false)
  assert.equal(gitSync(origin,['rev-parse','HEAD']),gitSync(mate,['rev-parse','HEAD']))
})

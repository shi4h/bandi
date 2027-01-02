import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import {applyAuthorization} from '../shared/authorization'
import {defaultPolicy,type AgentCommand,type AgentReply,type Job} from '../shared/agent'
import type {BoardAction,BoardScope,BoardAccess} from '../shared/contextBoard'

/** 两个临时项目，实际主会话、任务库和方案确认。客户端只返回合成文本。 */
function fixture(t:TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'oncue-e03-'))
  let records=new Records(dir)
  const {scopeId,botId}=records.identity()
  const main=records.locate().chatId
  const prompts:string[]=[]
  function open() {
    records.personalDefault='Codex'
    records.projects=new LocalProjects(records.db,dir,dir)
    records.agents=new AgentManager(records,engine=>({engine,file:join(dir,engine),version:'1',env:{},current:()=>true}),async run=>{
      prompts.push(run.prompt)
      if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify({goal:'调整列宽',logic:'保留顺序',scope:'导出',acceptance:'列宽为六'}))
      run.text('[PASS] 已检查列宽')
    },new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192})))
    return new Channel(records)
  }
  let channel=open()
  function add(name:string) {
    const path=join(dir,name)
    mkdirSync(path)
    return records.projects!.add(scopeId,botId,path)
  }
  const project=add('alpha'),other=add('beta')
  const address={scopeId,chatId:main,viewId:randomUUID()}
  const view=()=>({...address,revision:records.locate(address).revision,requestId:randomUUID()})
  function bind(chatId=main) {
    address.chatId=chatId
    assert.ok(channel.handle({...view(),op:'view.subscribe'}).snapshot)
  }
  bind()
  async function close() {
    channel.close()
    await records.agents!.close()
    records.db.close()
  }
  t.after(async()=>{await close();rmSync(dir,{recursive:true,force:true})})
  async function reopen() {
    await close()
    records=new Records(dir)
    channel=open()
    bind()
  }
  function send(command:AgentCommand):AgentReply {
    // 看板读写使用已绑定视图，任职核对由通道完成，不提前读取当前身份。
    const sender=command.kind==='contextBoard'?{...address,revision:0,requestId:randomUUID()}:view()
    const reply=channel.handle({...sender,op:'agent',command})
    return reply.agent??{error:reply.error}
  }
  async function start(target=project,taskId?:string,read=false) {
    const body=read?'分析列宽':'新增导出列宽设置'
    assert.ok(channel.handle({...view(),op:'draft.save',body,engine:''}).snapshot)
    const first=send({kind:'start',project:target,taskId,plan:true,role:'auto',engine:'',permission:read?'read':'ask',
      fresh:!taskId,worktree:false,review:true,test:true})
    assert.ok(first.accepted,first.error)
    const idle=async(id:string)=>{
      await t.waitFor(()=>assert.equal(records.agents!.running,0))
      return send({kind:'list',project:target}).view!.jobs.find(job=>job.id===id)!
    }
    const proposal=await idle(first.target!)
    if(read)return proposal
    const result=send({kind:'proposal',project:target,job:proposal.id,taskId:proposal.taskId!,version:proposal.proposal!.version,action:'confirm'})
    assert.ok(result.accepted,result.error)
    return idle(result.target!)
  }
  const scope=(job:Job):BoardScope=>({project:job.project,revision:records.locate().chats.find(chat=>chat.chatId===job.project)!.revision,
    taskId:job.taskId!,latest:job.id})
  function board(target:BoardScope,action:BoardAction) {
    return send({kind:'contextBoard',...target,action})
  }
  function access(target:BoardScope,mode?:BoardAccess) {
    const status=board(target,{op:'inspect'})
    assert.ok(status.boardAccess,status.error)
    if(!mode)return status.boardAccess
    const changed=board(target,{op:'grant',mode,stamp:status.boardAccess.stamp})
    assert.ok(changed.boardAccess,changed.error)
    return changed.boardAccess
  }
  function relink() {
    assert.equal(channel.handle({...view(),op:'project.remove',projectId:project}).error,undefined)
    assert.equal(channel.handle({...view(),op:'project.add'},[join(dir,'alpha')]).openChatId,project)
  }
  return {start,scope,access,board,send,project,other,bind,reopen,prompts,relink,get db(){return records.db}}
}

test('E03 项目看板 · 明确授权后发布发现，同项目只读任务可见宿主绑定的来源，重开保留',async t=>{
  const h=fixture(t)
  const job=await h.start()
  const source=h.scope(job)
  assert.equal(h.access(source).mode,'none')
  const writer=h.access(source,'write')
  const text='导出列与打印列的宽度不同'
  const saved=h.board(source,{op:'write',stamp:writer.stamp,version:0,kind:'finding',body:text})
  assert.ok(saved.contextBoard,saved.error)
  const entry=saved.contextBoard.entries[0]
  assert.equal(entry.body,text)
  assert.equal(entry.kind,'finding')
  assert.equal(entry.version,1)
  assert.ok(entry.updated>0)
  assert.equal(entry.source.project,h.project)
  assert.equal(entry.source.revision,source.revision)
  assert.equal(entry.source.grant,writer.source.grant)
  assert.equal(entry.source.taskId,job.taskId)
  assert.equal(entry.source.job,job.id)
  assert.equal(entry.source.attempt,job.attempt)
  assert.equal(entry.source.plan,job.confirmedPlan!.version)
  assert.equal(entry.source.role,job.role)
  assert.equal(entry.source.permission,'ask')
  const reader=h.scope(await h.start(h.project,undefined,true))
  h.access(reader,'read')
  await h.reopen()
  const access=h.access(reader)
  assert.equal(access.mode,'read')
  const result=h.board(reader,{op:'read',stamp:access.stamp})
  assert.deepEqual(result.contextBoard?.entries,[entry],result.error)
  assert.ok(h.prompts.every(prompt=>!prompt.includes(text)))
  assert.ok(!JSON.stringify(h.send({kind:'list',project:h.project,summary:true})).includes(text))
})

function denied(result:AgentReply) {
  assert.ok(result.error)
  assert.equal(result.contextBoard,undefined)
  assert.equal(result.boardAccess,undefined)
  assert.equal(result.boardHistory,undefined)
}

test('E03 授权绑定任务、成员和当前上限，撤销再许可及权限收紧再恢复均拒绝旧票',async t=>{
  const h=fixture(t)
  const target=h.scope(await h.start())
  const inspect=h.access(target)
  denied(h.board(target,{op:'read',stamp:inspect.stamp}))
  const {stamp}=h.access(target,'write')
  const write={op:'write',kind:'blocker',version:0,body:'还缺少文件',stamp} as const
  const read={op:'read',stamp} as const
  const revoked=h.access(target,'none')
  denied(h.board(target,read))
  denied(h.board(target,write))
  denied(h.board(target,{op:'read',stamp:revoked.stamp}))
  const again=h.access(target,'write')
  denied(h.board(target,read))
  denied(h.board(target,{op:'grant',stamp,mode:'write'}))
  assert.ok(h.send({kind:'save',project:h.project,policy:{...defaultPolicy,permission:'read'}}).accepted)
  denied(h.board(target,{...read,stamp:again.stamp}))
  assert.equal(h.access(target).canWrite,false)
  assert.ok(h.send({kind:'save',project:h.project,policy:defaultPolicy}).accepted)
  denied(h.board(target,{...write,stamp:again.stamp}))
  assert.equal(h.access(target).mode,'none')
  const reader=h.scope(await h.start(h.project,undefined,true))
  const current=h.access(reader,'read')
  denied(h.board(reader,{op:'grant',stamp:current.stamp,mode:'write'}))
  denied(h.board(reader,{...write,stamp:current.stamp}))
  denied(h.board(target,{op:'read',stamp:current.stamp}))
})

test('E03 不同项目互不可见，移除重加复用原编号也不能取回旧共享内容或重放旧授权',async t=>{
  const h=fixture(t)
  const initial=await h.start()
  const target=h.scope(initial)
  const {stamp}=h.access(target,'write')
  const write={op:'write',stamp,kind:'blocker',body:'甲项目待确认金额',version:0} as const
  const entry=h.board(target,write).contextBoard!.entries[0]
  const other=h.scope(await h.start(h.other))
  const reader=h.access(other,'read')
  denied(h.board({...target,project:h.other},{op:'read',stamp}))
  denied(h.board(other,{op:'read',stamp}))
  denied(h.board(other,write))
  denied(h.board(other,{op:'history',stamp:reader.stamp,id:entry.id}))
  assert.deepEqual(h.board(other,{op:'read',stamp:reader.stamp}).contextBoard?.entries,[])
  h.bind(h.other)
  denied(h.board(target,{op:'read',stamp}))
  h.bind()
  h.relink()
  denied(h.board(target,{op:'read',stamp}))
  denied(h.board(h.scope(initial),{op:'read',stamp}))
  denied(h.board(h.scope(initial),{op:'inspect'}))
  assert.equal(h.send({kind:'list',project:h.project}).view!.policy!.permission,'read')
  assert.ok(h.send({kind:'save',project:h.project,policy:defaultPolicy}).accepted)
  const next=h.scope(await h.start())
  const access=h.access(next,'write')
  assert.deepEqual(h.board(next,{op:'read',stamp:access.stamp}).contextBoard?.entries,[])
  denied(h.board(next,{...write,version:1}))
})

test('E03 两份相同底稿仅第一份可更新，修订保留各版证据，异源覆盖和原任务改版后迟到回写被拒',async t=>{
  const h=fixture(t)
  const target=h.scope(await h.start())
  const {stamp}=h.access(target,'write')
  const write={op:'write',stamp,version:0,kind:'blocker',body:'待确认列名'} as const
  const first=h.board(target,write).contextBoard!
  const original=first.entries[0]
  denied(h.board(target,{...write,body:'迟到的新增'}))
  const revise={...write,id:original.id,version:first.version,kind:'finding',body:'列名已核对'} as const
  const next=h.board(target,revise)
  assert.ok(next.contextBoard,next.error)
  assert.equal(next.contextBoard.entries.length,1)
  assert.equal(next.contextBoard.entries[0].id,original.id)
  assert.equal(next.contextBoard.entries[0].version,2)
  assert.equal(next.contextBoard.entries[0].body,revise.body)
  denied(h.board(target,{...revise,body:'迟到的修订'}))
  const foreign=h.scope(await h.start())
  const guest=h.access(foreign,'write')
  denied(h.board(foreign,{...revise,stamp:guest.stamp,version:2}))
  await h.reopen()
  const history=h.board(target,{op:'history',stamp,id:original.id})
  assert.deepEqual(history.boardHistory,[next.contextBoard.entries[0],original],history.error)
  const changed=h.scope(await h.start(h.project,target.taskId))
  assert.equal(changed.taskId,target.taskId)
  denied(h.board(target,{...revise,version:2}))
  denied(h.board(changed,{...revise,version:2}))
  denied(h.board(target,{op:'history',stamp,id:original.id}))
  assert.equal(h.access(changed).mode,'none')
  const fresh=h.access(changed,'write')
  const restored=h.board(changed,{...revise,stamp:fresh.stamp,version:2,body:'新版已复核列名'})
  assert.equal(restored.contextBoard?.entries[0].source.job,changed.latest,restored.error)
  h.access(changed,'none')
  denied(h.board(changed,{op:'history',stamp:fresh.stamp,id:original.id}))
})

test('E03 任务关闭后重新打开，原授权与关闭前尚未提交的授权决定均失效',async t=>{
  const h=fixture(t)
  const target=h.scope(await h.start(h.project,undefined,true))
  const finish={kind:'finish',project:h.project,taskId:target.taskId,latest:target.latest} as const
  const original=h.access(target,'read')
  const read={op:'read',stamp:original.stamp} as const
  assert.ok(h.send({...finish,closed:true}).accepted)
  denied(h.board(target,read))
  assert.ok(h.send({...finish,closed:false}).accepted)
  denied(h.board(target,read))
  const ungranted=h.access(target)
  assert.equal(ungranted.mode,'none')
  assert.ok(h.send({...finish,closed:true}).accepted)
  assert.ok(h.send({...finish,closed:false}).accepted)
  denied(h.board(target,{op:'grant',stamp:ungranted.stamp,mode:'read'}))
})

for(const fault of ['原方案','目录归属','角色','尝试','任职','授权版本'])test('E03 已授权后重核来源 · '+fault,async t=>{
  const h=fixture(t)
  const job=await h.start()
  const target=h.scope(job)
  const {stamp}=h.access(target,'write')
  // 故障注入仅在临时库改变宿主依据。验收走原主会话的读写入口。
  if(fault==='任职')h.db.exec('UPDATE posts SET active=0')
  else if(fault==='授权版本')h.db.prepare('INSERT INTO local_projects.authorization_events(scope,project,task,event) SELECT scope,project,id,? FROM local_projects.agent_tasks WHERE id=?')
    .run(JSON.stringify(applyAuthorization('取消').event),target.taskId)
  else {
    const id=fault==='原方案'?job.confirmedPlan!.job:job.id
    const field=({'原方案':'proposal.body.goal','目录归属':'cwd','角色':'role','尝试':'attempt'})[fault]
    h.db.prepare('UPDATE local_projects.jobs SET body=json_set(body,?,?) WHERE id=?').run('$.'+field,randomUUID(),id)
  }
  denied(h.board(target,{op:'read',stamp}))
  denied(h.board(target,{op:'write',stamp,version:0,kind:'finding',body:'过期结果'}))
})

test('E03 项目角色路由切换再切回也须重新授权，无关偏好保留许可',async t=>{
  const h=fixture(t)
  const source=h.scope(await h.start())
  const read={op:'read',stamp:h.access(source,'read').stamp} as const
  const policy={...defaultPolicy,memory:'本机约定'}
  assert.ok(h.send({kind:'save',project:h.project,policy}).accepted)
  assert.ok(h.board(source,read).contextBoard)
  assert.ok(h.send({kind:'save',project:h.project,policy:{...policy,roles:{development:{engine:'Gemini',model:''}}}}).accepted)
  denied(h.board(source,read))
  assert.ok(h.send({kind:'save',project:h.project,policy}).accepted)
  denied(h.board(source,read))
  assert.equal(h.access(source).mode,'none')
})

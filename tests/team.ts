import {randomUUID} from 'node:crypto'
import {resolve,join} from 'node:path'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {test,type TestContext} from 'node:test'
import {AgentManager} from '../desktop/agentManager'
import {AgentQueue} from '../desktop/agentQueue'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import {Team} from '../desktop/team'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import type {AgentRun} from '../desktop/providers/projectAgent'
import {agentRoles,defaultPolicy,identityOf,type AgentCommand,type AgentReply,type AgentStart,type Job,type MemberChange} from '../shared/agent'
import {initializeOrg} from '../desktop/orgRecords'
import {repliesOf} from '../src/BotHistory'
import {suggestions} from '../src/MentionPicker'
import {boardTasks} from '../src/boardTasks'

/** P0 验收记录。依据 S03、S08 和仓内文档 62 第 107 行 Alma / One 对照，沿用组织任职、工作台队列及客户端会话。
 * 升级按原岗位生成公共模板，项目负责人单独任命。旧配置保留为回退，历史记录缺少身份时沿用岗位署名。
 * 两个视图共用 Channel 协议与 SQLite。内存库控制握手撤权时机，磁盘库验证重开。验收结果见 docs/60。 */
function desk(t:TestContext,org=false,dir=':memory:',reopen=false) {
  if(!reopen)t.mock.timers.enable({apis:['setInterval']})
  const records=new Records(dir,org?{initialize:initializeOrg}:undefined)
  const {scopeId,botId}=records.identity()
  const {db}=records
  const projects=records.projects=new LocalProjects(db,dir)
  const [a,b]=['desktop','shared'].map(name=>projects.add(scopeId,botId,resolve(name)))
  records.personalDefault='Codex'
  const main=records.locate().chatId
  const calls:AgentRun[]=[]
  const client={offline:'',reply:async(run:AgentRun)=>run.text('核对完成')}
  const manager=records.agents=new AgentManager(records,engine=>engine===client.offline?undefined:{engine,file:'fixture',env:{},
    version:'1',selection:{instanceId:engine,generation:'1'},current:()=>true},async run=>{
      calls.push(run)
      await client.reply(run)
    },new AdaptiveConcurrency(()=>({cores:16,load:0,availableMiB:16384})))
  async function close() {
    if(db.isOpen){await manager.close();db.close()}
  }
  t.after(close)
  function open(chatId=main) {
    const channel=new Channel(records),viewId=randomUUID()
    const address=()=>({scopeId,chatId,viewId,revision:records.locate({scopeId,chatId}).revision,requestId:randomUUID()})
    assert.equal(channel.handle({...address(),op:'view.subscribe'}).error,undefined)
    t.after(()=>channel.close())
    return (command:AgentCommand)=>{
      const result=channel.handle({...address(),op:'agent',command})
      assert.ok(result.agent,result.error)
      return result.agent
    }
  }
  const send=open()
  function team(project:string,change?:MemberChange) {
    const before=send({kind:'team',project})
    assert.ok(before.team,before.error)
    if(!change)return before.team
    const result=send({kind:'team',project,edit:{revision:before.team.revision,change}})
    assert.ok(result.team,result.error)
    return result.team
  }
  function start(project:string,options:Partial<AgentStart>={},chat=main,body='核对接口') {
    db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run(body,chat)
    return (chat===main?send:open(chat))({kind:'start',project,role:'analysis',engine:'',permission:'read',review:false,
      test:false,fresh:true,worktree:false,...options})
  }
  function job(id:string):Job {
    return JSON.parse(String(db.prepare('SELECT body FROM local_projects.jobs WHERE id=?').get(id)?.body))
  }
  async function finish(result:AgentReply) {
    assert.ok(result.target,result.error)
    const id=result.target
    await t.waitFor(()=>assert.notEqual(job(id).state,'running'),{interval:5})
    return job(id)
  }
  const analyst=team(a).members.find(p=>p.roles.includes('analysis'))!
  return {a,b,main,records,projects,db,scopeId,botId,analyst,client,calls,send,open,team,start,job,finish,close}
}

test('P0 v1-1 至 5、21 · 默认岗位、迁移、同名点选、跨项目身份与兼岗',async t=>{
  const {records,a,b,db,scopeId,team,analyst,send,calls,start,finish}=desk(t)
  const roster=team(a)
  assert.deepEqual(new Set(roster.members.flatMap(m=>m.roles)),new Set(Object.keys(agentRoles)))
  records.personalRoles={development:{engine:'',model:''},review:{engine:'',model:''},analysis:{engine:'Gemini',model:'legacy'}}
  const peer=team(b).members.find(p=>p.botId===analyst.botId)!
  assert.notEqual(peer.postId,analyst.postId)
  const owner=roster.members.find(m=>m.roles.includes('owner'))!
  assert.ok(send({kind:'team',project:b,edit:{revision:team(b).revision,change:{op:'appoint',role:'analysis',botId:owner.botId,exclusive:false}}}).error)
  new Team(db,scopeId)
  assert.deepEqual(team(a),roster)
  const first=team(a,{op:'appoint',name:'同名',exclusive:false,role:'analysis'}).members.at(-1)!
  const second=team(a,{op:'appoint',name:'同名',exclusive:false,role:'analysis'}).members.at(-1)!
  const members=team(a,{op:'default',role:'analysis',postId:null}).members
  const noop=()=>{}
  const hits=suggestions({members,projects:new Map(),tasks:[],body:'',locked:false,busy:false,fallback:'Codex',update:noop,target:noop,add:noop,error:noop,
    tools:{roles:records.personalRoles,choice:'Codex',versions:{},busy:false,relayAvailable:false}},'同名')
  assert.deepEqual(hits.map(row=>row.member?.postId),[first.postId,second.postId])
  const ambiguous=start(a,{plan:true},undefined,'分析入口')
  assert.ok(ambiguous.error?.includes(second.botId.slice(0,8)),ambiguous.error)
  assert.ok(start(a,{...identityOf(first),botId:second.botId}).error)
  assert.ok(start(a,{...identityOf(first),permissionVersion:2}).error)
  assert.equal(calls.length,0)
  const one=await finish(start(a,identityOf(first)))
  const two=await finish(start(a,identityOf(second)))
  assert.equal(one.model,'legacy')
  assert.equal(one.actor?.botId,first.botId)
  assert.equal(two.replies?.[0].actor?.postId,second.postId)
  assert.deepEqual([one,two].flatMap(job=>repliesOf(job).map(r=>r.botId)),[first.botId,second.botId])
  assert.deepEqual(send({kind:'list',project:a,history:true,query:first.botId}).view?.jobs.map(j=>j.id),[one.id])
  const view=send({kind:'list',project:a}).view!
  const rows=boardTasks(view.tasks!,view.jobs).rows
  assert.equal(new Set(rows.map(row=>row.actor?.botId)).size,2)
  team(a,{op:'assign',postId:first.postId,role:'architect',enabled:true})
  const arch=await finish(start(a,{...identityOf(first),role:'architect'}))
  assert.equal(arch.actor?.postId,first.postId)
  assert.match(calls.at(-1)!.prompt,/本轮职责：架构设计/)
  assert.equal(calls.at(-1)!.permission,'read')
})

test('P0 v1-6 至 8 · 人格恢复、配置层级、原始署名和离线保稿',async t=>{
  const {a,team,analyst,job,calls,send,client,start,finish,records}=desk(t)
  const identity=identityOf(analyst)
  const original=await finish(start(a,identity))
  const profile={op:'profile',name:'李工',avatar:'李',postId:analyst.postId,persona:'先核对约束',route:{engine:'Gemini',model:'member-model'}} as const
  team(a,profile)
  team(a,{...profile,persona:'先画图'})
  team(a,{op:'restore',postId:analyst.postId,version:1})
  assert.equal(job(original.id).actor?.name,analyst.name)
  const current=await finish(start(a,identity))
  assert.equal(current.actor?.name,'李工')
  assert.equal(repliesOf(current)[0].botId,repliesOf(original)[0].botId)
  assert.match(repliesOf(current)[0].author,/李工/)
  assert.doesNotMatch(repliesOf(original)[0].author,/李工/)
  assert.equal(current.actor?.avatar,'李')
  assert.equal(current.actor?.botId,original.actor?.botId)
  assert.equal(current.model,'member-model')
  assert.match(calls.at(-1)!.prompt,/先核对约束/)
  assert.doesNotMatch(calls.at(-1)!.prompt,/先画图/)
  assert.ok(send({kind:'save',project:a,policy:{...defaultPolicy,roles:{analysis:{engine:'Codex',model:'project-model'}}}}).accepted)
  assert.equal((await finish(start(a,identity))).model,'project-model')
  const override=await finish(start(a,{...identity,engine:'Antigravity',model:'task-model'}))
  assert.equal(override.engine,'Antigravity')
  assert.equal(override.actor?.model,'task-model')
  assert.equal(calls.at(-1)?.model,'task-model')
  assert.equal((await finish(start(a,identity))).model,'project-model')
  assert.equal(job(override.id).model,'task-model')
  client.offline='Antigravity'
  const count=calls.length
  assert.ok(start(a,{...identity,engine:'Antigravity'}).error)
  assert.equal(calls.length,count)
  assert.equal(records.locate().draft.body,'核对接口')
})

test('P0 v1-9 至 11、14 · 仅确认后的通用文字可跨项目，撤销及复任隔离旧线程与私有规则',async t=>{
  const {a,b,team,analyst,calls,client,start,finish,db,send}=desk(t)
  const {postId,botId}=analyst
  const peer=team(b).members.find(m=>m.botId===botId)!
  client.reply=async run=>{run.sessionReady('thread-'+calls.length);run.text('已核实')}
  const ask=async()=>{
    await finish(start(b,{...identityOf(peer),fresh:false},b))
    return calls.at(-1)!
  }
  assert.ok(send({kind:'save',project:a,policy:{...defaultPolicy,memory:'甲项目专有资料'}}).accepted)
  team(a,{op:'remember',postId,body:'甲专属约定'})
  const edit=team(a,{op:'suggest',postId,body:'甲私有候选'})
  const id=edit.members.find(m=>m.postId===postId)!.experience[0].id
  await finish(start(a,identityOf(analyst)))
  assert.match(calls.at(-1)!.prompt,/甲专属约定/)
  const before=await ask()
  assert.doesNotMatch(before.prompt,/甲专属|甲私有|甲项目专有/)
  team(a,{op:'confirm',postId,id,body:'分步核实通用条件'})
  const shared=await ask()
  assert.match(shared.prompt,/分步核实通用条件/)
  assert.doesNotMatch(shared.prompt,/甲专属|甲私有|甲项目专有/)
  assert.equal((await ask()).session,'thread-3')
  team(a,{op:'withdraw',postId,id})
  const revoked=await ask()
  assert.equal(revoked.session,undefined)
  assert.doesNotMatch(revoked.prompt,/分步核实通用条件/)
  db.prepare("UPDATE org_posts SET draft='旧稿' WHERE id=?").run(postId)
  team(a,{op:'retire',postId})
  const rejoined=team(a,{op:'appoint',botId,role:'analysis',exclusive:false}).members.find(m=>m.botId===botId)!
  assert.notEqual(rejoined.postId,postId)
  assert.deepEqual(rejoined.rules,[])
  assert.equal(db.prepare('SELECT draft FROM org_posts WHERE id=?').get(rejoined.postId)?.draft,'')
  assert.ok(start(a,identityOf(analyst)).error)
})

async function queued(f:ReturnType<typeof desk>) {
  const {a,client,analyst,send,start,finish,job}=f
  let release!:()=>void
  const hold=new Promise<void>(resolve=>{release=resolve})
  client.reply=async run=>{await hold;run.text('已核实')}
  const first=start(a,identityOf(analyst))
  const next=start(a,identityOf(analyst))
  release()
  assert.ok(next.target,next.error)
  assert.equal(job(next.target).state,'queued')
  await finish(first)
  const query={kind:'offers',project:a,role:'analysis',...identityOf(analyst)} as const
  const [offer]=send(query).offers!
  assert.equal(offer.job,next.target)
  assert.equal(offer.postId,analyst.postId)
  assert.equal(offer.botId,analyst.botId)
  assert.equal(offer.permissionVersion,analyst.permissionVersion)
  return {offer,query}
}

test('P0 v1-12 · 手动和自动领取都复验任职',async t=>{
  const f=desk(t)
  const {offer,query}=await queued(f)
  f.team(f.a,{op:'retire',postId:f.analyst.postId})
  assert.ok(f.send({kind:'claim',offer}).error)
  assert.deepEqual(f.send(query).offers,[])
  t.mock.timers.tick(1000)
  assert.equal(f.job(offer.job).state,'paused')
  assert.equal(f.calls.length,1)
})

test('P0 v1-13 · 握手期间撤权，正文投递次数为零',async t=>{
  const {a,analyst,db,client,start,finish}=desk(t)
  let sent=0
  client.reply=async run=>{
    db.prepare('UPDATE org_posts SET permission=permission+1 WHERE id=?').run(analyst.postId)
    if(run.canSubmit?.())sent++
    else throw Object.assign(Error('权限变化'),{code:'CLI_START'})
  }
  const revoked=await finish(start(a,identityOf(analyst)))
  assert.equal(sent,0)
  assert.equal(revoked.state,'failed')
})

test('P0 v1-15、16 · 确认版本绑定开发和交付人，换岗后禁止本人独审',async t=>{
  const {a,team,client,main,start,send,finish,job,analyst}=desk(t)
  const developer=team(a,{op:'appoint',role:'development',name:'第二开发',exclusive:true}).members.at(-1)!
  client.reply=async run=>run.text(run.prompt.includes('拟定需求方案')?
    JSON.stringify({goal:'新增登录入口',logic:'输入手机号核对验证码',scope:'登录页',acceptance:'正确、错误与过期验证码各测一次'}):'[PASS] 已核实')
  const initial=await finish(start(a,{...identityOf(developer),role:'development',permission:'ask',engine:'Gemini',model:'dev-task',plan:true},main,'新增登录功能'))
  assert.equal(initial.proposal?.status,'pending',initial.error)
  const plan=await finish(start(a,{role:'auto',permission:'ask',plan:true,taskId:initial.taskId,fresh:false},main,'新增验证码登录'))
  assert.equal(plan.proposal?.version,2)
  assert.equal(plan.proposal?.status,'pending',plan.error)
  assert.equal(plan.actor?.role,'analysis')
  assert.notEqual(plan.actor?.model,'dev-task')
  assert.equal(plan.assignees?.development?.postId,developer.postId)
  const old=team(a).members.find(p=>p.roles.includes('owner'))!
  team(a,{op:'assign',postId:analyst.postId,role:'owner',enabled:true})
  const confirmed=await finish(send({kind:'proposal',project:a,taskId:plan.taskId!,job:plan.id,version:plan.proposal!.version,action:'confirm'}))
  assert.equal(confirmed.actor?.postId,developer.postId)
  assert.equal(confirmed.actor?.model,'dev-task')
  assert.equal(job(confirmed.id).deliveryOwner?.postId,old.postId)
  assert.equal(confirmed.assignees?.review?.postId,plan.assignees?.review?.postId)
  team(a,{op:'assign',role:'review',postId:developer.postId,enabled:true})
  const review=start(a,{taskId:confirmed.taskId,fresh:false,role:'review',...identityOf(developer)},main,'审核本次改动')
  assert.match(review.error??'',/独立审核/)
  assert.equal((await finish(start(a,identityOf(analyst)))).deliveryOwner?.postId,analyst.postId)
})

test('P0 v1-17、24 · 主会话、项目页和两个窗口领取共用身份，只有一次有效尝试',async t=>{
  const f=desk(t)
  const {a,open,analyst,send,start,finish,calls}=f
  const {offer,query}=await queued(f)
  const right=open()
  assert.deepEqual(right(query).offers,[offer])
  const incomplete={botId:analyst.botId,postId:analyst.postId}
  assert.deepEqual(send({...query,permissionVersion:undefined}).offers,[])
  assert.ok(send({kind:'claim',offer,...incomplete}).error)
  assert.ok(send({kind:'claim',offer:{...offer,permissionVersion:undefined}}).error)
  assert.ok(send({kind:'claim',offer:{...offer,postId:randomUUID()}}).error)
  assert.ok(send({kind:'claim',offer,botId:randomUUID()}).error)
  assert.ok(send({kind:'claim',offer:{...offer,permissionVersion:2}}).error)
  const claim={kind:'claim',offer,...identityOf(analyst)} as const
  const results=await Promise.all([send,right].map(async window=>window(claim)))
  assert.equal(results.filter(r=>r.accepted).length,1)
  const receipt=results.find(r=>r.accepted)!
  const claimed=await finish(receipt)
  assert.equal(claimed.attempt,receipt.attempt)
  assert.equal(calls.length,2)
  const page=await finish(start(a,identityOf(analyst),a))
  assert.deepEqual(page.actor,claimed.actor)
  assert.deepEqual(send({kind:'trace',job:claimed.id}).traces?.[0].actor,claimed.actor)
})

test('P0 v1-18 · 中断恢复保留占用，禁止重复投递',async t=>{
  const {a,client,analyst,start,finish,send,db,scopeId,calls}=desk(t)
  client.reply=async()=>{throw Object.assign(Error('中断'),{code:'OUTCOME_UNKNOWN'})}
  const lost=await finish(start(a,identityOf(analyst)))
  assert.equal(lost.state,'interrupted')
  new AgentQueue(db,scopeId).recover()
  t.mock.timers.tick(1000)
  assert.ok(send({kind:'control',job:lost.id,action:'retry'}).error)
  assert.ok(send({kind:'list'}).view!.held)
  assert.ok(start(a,identityOf(analyst)).error)
  assert.equal(calls.length,1)
})

test('P0 v1-19 · 重新关联同目录，旧任职、会话和领取票据失效',async t=>{
  const f=desk(t)
  const {a,analyst,projects,scopeId,botId,send,start,finish,client,calls,team}=f
  assert.ok(send({kind:'save',project:a,policy:{...defaultPolicy,permission:'edit',mcp:true}}).accepted)
  client.reply=async run=>{run.sessionReady('previous');run.text('已准备')}
  await finish(start(a,identityOf(analyst),a))
  const {offer}=await queued(f)
  projects.remove({scopeId,chatId:a})
  assert.equal(projects.add(scopeId,botId,resolve('desktop')),a)
  const policy=send({kind:'list',project:a}).view!.policy!
  assert.equal(policy.permission,'read')
  assert.equal(policy.mcp,false)
  assert.equal(policy.parallel,false)
  assert.ok(send({kind:'claim',offer}).error)
  assert.ok(start(a,identityOf(analyst)).error)
  const next=team(a).members.find(p=>p.botId===analyst.botId)!
  assert.notEqual(next.postId,analyst.postId)
  await finish(start(a,{...identityOf(next),fresh:false},a))
  assert.equal(calls.at(-1)!.session,undefined)
})

test('P0 v1-20 · 未知历史保留原岗位和调用证据',async t=>{
  const {a,analyst,db,start,finish,scopeId,send}=desk(t)
  const old=await finish(start(a,identityOf(analyst)))
  db.prepare(`UPDATE local_projects.jobs SET body=json_remove(body,'$.actor','$.assignees','$.attemptActor','$.deliveryOwner','$.replies[0].actor')
    WHERE id=?`).run(old.id)
  db.prepare("UPDATE local_projects.agent_traces SET body=json_remove(body,'$.actor') WHERE job=?").run(old.id)
  new Team(db,scopeId)
  const historical=send({kind:'list',history:true,project:a}).view!.jobs.find(j=>j.id===old.id)!
  assert.equal(historical.actor,undefined)
  assert.equal(historical.role,'需求分析')
  assert.equal(repliesOf(historical)[0].author,'需求分析')
  assert.equal(repliesOf(historical)[0].botId,undefined)
  const trace=send({kind:'trace',job:old.id}).traces![0]
  assert.equal(trace.actor,undefined)
  assert.equal(trace.role,'需求分析')
  assert.ok(trace.finished)
})

test('P0 v1-22 · 映射事务中断不留下半成品，修复后可重跑',t=>{
  const {db,projects,scopeId,botId,calls,start}=desk(t)
  const counts=()=>['org_scopes','org_posts','org_bots','team_projects'].map(table=>Number(db.prepare('SELECT count(*) n FROM '+table).get()?.n))
  const baseline=counts()
  const c=projects.add(scopeId,botId,resolve('src'))
  db.exec("CREATE TEMP TRIGGER fail_migration BEFORE INSERT ON team_projects BEGIN SELECT raise(ABORT,'test_rollback'); END")
  assert.throws(()=>new Team(db,scopeId),/test_rollback/)
  assert.ok(start(c,{plan:true},undefined,'分析项目').error)
  assert.equal(calls.length,0)
  assert.deepEqual(counts(),baseline)
  db.exec('DROP TRIGGER fail_migration')
  new Team(db,scopeId)
  new Team(db,scopeId)
  assert.equal(counts()[3],baseline[3]+1)
})

test('P0 v1-8、22 · 草稿首次关联目录，离线回滚全部新增身份和任职',async t=>{
  const {calls,client,records,start,db,finish}=desk(t)
  const counts=()=>['local_projects.folders','team_projects','org_scopes','org_posts','org_bots'].map(table=>
    Number(db.prepare('SELECT count(*) n FROM '+table).get()?.n))
  const before=counts()
  const body='分析接口 "'+resolve('src')+'"'
  client.offline='Codex'
  assert.match(start('draft',{plan:true},undefined,body).error??'',/客户端/)
  assert.equal(records.locate().draft.body,body)
  assert.equal(calls.length,0)
  assert.deepEqual(counts(),before)
  client.offline=''
  const next=await finish(start('draft',{plan:true},undefined,body))
  assert.equal(next.actor?.project,next.project)
  assert.deepEqual(counts().slice(0,3),before.slice(0,3).map(n=>n+1))
})

test('P0 v1-3、4、24 · 已有组织库复用在任总管，主会话名册只带名片，跨项目错投在调用前拒绝',async t=>{
  const {a,b,send,open,db,scopeId,team,analyst,start,finish,calls}=desk(t,true)
  const lead=db.prepare('SELECT botId FROM org_posts WHERE scope=?').get(scopeId)?.botId
  const {postId}=analyst
  team(a,{op:'remember',postId,body:'内部联测规则'})
  team(a,{op:'assign',postId,role:'development',enabled:true})
  const all=send({kind:'list'}).view!.team!
  assert.equal(all.filter(p=>p.botId===lead&&p.roles.includes('lead')).length,2)
  assert.doesNotMatch(JSON.stringify(all),/内部联测规则|persona|experience/)
  const page=open(b)
  assert.ok(page({kind:'team',project:a}).error)
  assert.ok(page({kind:'list',project:a}).view!.team!.every(p=>p.project===b))
  assert.ok(start(b,identityOf(analyst)).error)
  assert.equal(calls.length,0)
  const read=await finish(start(a,{...identityOf(analyst),role:'development',permission:'ask',plan:true},undefined,'只读检查代码'))
  assert.equal(read.actor?.postId,postId)
  assert.equal(read.actor?.role,'development')
  assert.equal(calls.at(-1)?.permission,'read')
  assert.ok(send({kind:'save',project:a,policy:{...defaultPolicy,permission:'read'}}).accepted)
  const limited=await finish(start(a,{...identityOf(analyst),role:'development',permission:'edit'},a,'查看项目目录'))
  assert.equal(limited.actor?.postId,postId)
  assert.equal(calls.at(-1)?.permission,'read')
})

test('P0 v1-2、17 · 同任务两个同岗成员排队，展示和领取绑定队首身份',async t=>{
  const {a,analyst,team,start,send,client,finish}=desk(t)
  const peer=team(a,{op:'appoint',name:analyst.name,role:'analysis',exclusive:true}).members.at(-1)!
  let release!:()=>void
  const hold=new Promise<void>(resolve=>{release=resolve})
  client.reply=async run=>{await hold;run.text('已核对')}
  const first=start(a,identityOf(analyst))
  const next=start(a,{...identityOf(peer),taskId:first.target,fresh:false})
  const last=start(a,{...identityOf(analyst),taskId:first.target,fresh:false})
  release()
  await finish(first)
  assert.ok(last.target,last.error)
  const view=send({kind:'list',project:a,members:true}).view!
  const [row]=boardTasks(view.tasks!,view.jobs).rows
  assert.equal(row.actor?.postId,peer.postId)
  assert.equal(row.task.offer?.job,next.target)
  assert.equal(row.task.offer?.postId,peer.postId)
  assert.ok(send({kind:'claim',offer:row.task.offer!,...identityOf(analyst)}).error)
  const taken=await finish(send({kind:'claim',offer:row.task.offer!}))
  assert.equal(taken.actor?.postId,peer.postId)
  assert.equal(send({kind:'offers',project:a,role:'analysis'}).offers?.[0]?.postId,analyst.postId)
})

test('P0 v1-7、18、24 · 总管转派后专员离线，重试保持原任职且不重复请求总管',async t=>{
  const {a,team,analyst,start,client,send,finish,calls}=desk(t)
  team(a,{op:'profile',postId:analyst.postId,name:analyst.name,avatar:'',persona:'',route:{engine:'Gemini',model:'analysis'}})
  const other=team(a,{op:'appoint',name:'候补',role:'analysis',exclusive:true}).members.at(-1)!
  client.offline='Gemini'
  client.reply=async run=>run.text(run.prompt.includes('ONCUE_ROLE=')?'ONCUE_ROLE=analysis':'已完成')
  const initial=await finish(start(a,{role:'auto'}))
  assert.equal(initial.state,'failed',initial.error)
  assert.equal(initial.actor?.postId,analyst.postId)
  assert.equal(calls.length,1)
  team(a,{op:'default',postId:other.postId,role:'analysis'})
  client.offline=''
  const retry=send({kind:'control',job:initial.id,action:'retry'})
  assert.ok(retry.accepted,retry.error)
  t.mock.timers.tick(1000)
  const next=await finish(retry)
  assert.equal(next.state,'ended',next.error)
  assert.equal(next.actor?.postId,analyst.postId)
  assert.deepEqual(calls.map(run=>run.client.engine),['Codex','Gemini'])
})

test('P0 v1-23 · 定时只读检查使用项目默认任职',async t=>{
  const {a,team,send,db,finish,calls}=desk(t)
  const person=team(a,{op:'appoint',name:'值班',role:'analysis',exclusive:true}).members.at(-1)!
  team(a,{op:'profile',postId:person.postId,name:person.name,avatar:'',persona:'',route:{engine:'Codex',model:'scheduled'}})
  team(a,{op:'default',role:'analysis',postId:person.postId})
  assert.ok(send({kind:'save',project:a,policy:{...defaultPolicy,schedule:'检查目录',interval:'daily'}}).accepted)
  db.prepare('UPDATE local_projects.options SET due=1 WHERE project=?').run(a)
  t.mock.timers.tick(1000)
  const scheduled=await finish({target:String(db.prepare('SELECT id FROM local_projects.jobs WHERE project=? ORDER BY seq DESC LIMIT 1').get(a)?.id)})
  assert.ok(scheduled.scheduled)
  assert.equal(calls.at(-1)?.model,'scheduled')
  assert.equal(calls.at(-1)?.mcp,false)
  assert.equal(scheduled.actor?.postId,person.postId)
  assert.equal(calls.at(-1)?.permission,'read')
})

test('P0 v1-19 · 从未保存设置也须在重挂后降权',async t=>{
  const {a,scopeId,botId,projects,send,start,calls,finish}=desk(t)
  const stamp=send({kind:'list',project:a}).view!.policyStamp!
  projects.remove({scopeId,chatId:a})
  assert.equal(projects.add(scopeId,botId,resolve('desktop')),a)
  assert.ok(send({kind:'save',project:a,policy:defaultPolicy,stamp}).error)
  const policy=send({kind:'list',project:a}).view!.policy!
  assert.ok(start(a,{role:'development',worktree:true},a).error)
  await finish(start(a,{role:'development',permission:'ask'},a))
  assert.deepEqual([policy.permission,policy.parallel,policy.mcp,policy.interval,calls.at(-1)?.permission],['read',false,false,'off','read'])
})

test('P0 v1-12、24 · 显式身份不得省略权限版本或沿用旧版',async t=>{
  const {a,main,team,analyst,start,calls,finish}=desk(t)
  const {postId,botId}=analyst
  team(a,{op:'assign',postId,role:'architect',enabled:true})
  team(a,{op:'assign',postId,role:'architect',enabled:false})
  const current=team(a,{op:'assign',postId,role:'architect',enabled:true}).members.find(m=>m.postId===postId)!
  assert.notEqual(current.permissionVersion,analyst.permissionVersion)
  for(const chat of [main,a])for(const identity of [identityOf(analyst),{postId,botId}]) {
    const result=start(a,{...identity,role:'architect'},chat)
    if(result.target)await finish(result)
    else assert.ok(result.error)
  }
  assert.equal(calls.length,0)
  for(const chat of [main,a])await finish(start(a,{...identityOf(current),role:'architect'},chat))
  assert.equal(calls.length,2)
})

test('P0 v1-11 · 咨询历史阻断已撤销的跨项目经验，允许新问答续接',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'team-restart-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const firstDesk=desk(t,true,dir)
  const {a,b,team,analyst,client,calls,main}=firstDesk
  const {postId}=analyst
  const experience=team(a,{op:'suggest',postId,body:'候选'}).members.find(m=>m.postId===postId)!.experience[0]
  team(a,{op:'confirm',postId,id:experience.id,body:'银杏通用标记'})
  client.reply=async run=>run.text(calls.length===1?'复述银杏通用标记':'新建议白桦')
  const first=await firstDesk.finish(firstDesk.start(b,{plan:true},main,'请分析两种登录方式的差异，哪种适合离线门店？'))
  assert.equal(first.consultation,true)
  assert.match(calls[0].prompt,/银杏通用标记/)
  team(a,{op:'withdraw',postId,id:experience.id})
  await firstDesk.close()
  const restarted=desk(t,true,dir,true)
  const {start,finish,records}=restarted
  restarted.client.reply=async run=>run.text('新建议白桦')
  assert.equal(restarted.analyst.postId,postId)
  const revision=records.locate().chats.find(chat=>chat.chatId===b)!.revision
  await finish(start('manager',{role:'auto',plan:true,managerScope:{projects:[{project:b,revision}],results:true}},main,'汇报进展'))
  assert.doesNotMatch(restarted.calls.at(-1)!.prompt,/银杏通用标记/)
  let taskId=first.taskId
  for(const body of ['你有啥方案','继续']) {
    taskId=(await finish(start(b,{role:'auto',taskId,plan:true,fresh:false},main,body))).taskId
    assert.doesNotMatch(restarted.calls.at(-1)!.prompt,/银杏通用标记/)
  }
  assert.match(restarted.calls.at(-1)!.prompt,/新建议白桦/)
})

test('P0 v1-4、24 · 方案模式问句遵循点名岗位且保持只读',async t=>{
  const {a,main,start,calls,finish}=desk(t)
  for(const chat of [a,main])for(const plan of [false,true]) {
    for(const [role,body] of [['architect','@架构设计 如何划分模块？'],['review','@代码审核 如何排查超时？'],['review','＠代码审核：如何排查超时？'],['development','＠主力开发　为什么超时?']]) {
      const result=await finish(start(a,{role:'auto',plan:plan||undefined,permission:'ask'},chat,body))
      assert.equal(result.actor?.role,role)
      assert.equal(result.state,'ended',[chat===main,plan,role,result.error,result.phase,result.output].join(' '))
      assert.equal(calls.at(-1)?.permission,'read')
    }
  }
})


test('P0 v1-4、11、24 · 明确换收件人后不转发前一任职的咨询',async t=>{
  const {a,main,start,team,finish,client,calls,analyst}=desk(t)
  client.reply=async run=>run.text('前一位的咨询答复')
  await finish(start(a,{plan:true,...identityOf(analyst)},main,'接口怎么设计？'))
  const peer=team(a,{op:'appoint',role:'analysis',name:'同岗',exclusive:true}).members.at(-1)!
  await finish(start(a,{plan:true,...identityOf(peer),fresh:false},main,'你有啥方案'))
  assert.doesNotMatch(calls.at(-1)!.prompt,/前一位的咨询答复/)
})

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {TaskRow} from '../src/TaskRow'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import {fingerprint} from '../desktop/queueRecords'
import type {AgentRun} from '../desktop/providers/projectAgent'
import {defaultPolicy,type AgentCommand,type AgentStart,type Job} from '../shared/agent'

const content={goal:'新增登录入口',logic:'输入手机号，核对验证码',scope:'登录页面和服务',acceptance:'正确、错误与过期验证码各测一次'}

/** 用 t（TestContext）隔离项目、数据库、通道和模拟执行器。reply（可选异步函数）只替换客户端答复。
 * 返回主会话入口、状态查询、重启和等待接口。用例完成时清除本例目录。 */
function fixture(t:TestContext,reply?:(run:AgentRun)=>Promise<void>,
    policy=new AdaptiveConcurrency(()=>({cores:16,load:0,availableMiB:16384}))) {
  const dir=mkdtempSync(join(tmpdir(),'proposal-'))
  const records=new Records(dir)
  const {scopeId,botId}=records.identity()
  records.personalDefault='Codex'
  const projects=records.projects=new LocalProjects(records.db,dir)
  const ids=['ayt','bandi'].map(name=>{
    const path=join(dir,name)
    mkdirSync(path)
    return projects.add(scopeId,botId,path)
  })
  const [project,other]=ids
  const calls:AgentRun[]=[]
  policy.observe({engine:'Codex',model:''},{remaining:90,account:true})
  const generation=randomUUID()
  /** 重建已附加本机库的任务管理器，使用模拟客户端，返回 AgentManager。 */
  function open() {
    return records.agents=new AgentManager(records,engine=>({engine,file:join(dir,engine),version:'1.0',env:{},
      selection:{instanceId:engine,generation},current:()=>true}),async run=>{
      calls.push(run)
      if(reply)return reply(run)
      if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
      run.text('[PASS] 已核对隔离样本')
    },policy)
  }
  let manager=open()
  const channel=new Channel(records)
  const view={scopeId,chatId:records.locate().chatId,viewId:randomUUID()}
  const subscription=channel.handle({...view,revision:records.locate().revision,op:'view.subscribe',requestId:randomUUID()})
  assert.equal(subscription.error,undefined)
  t.after(async()=>{
    channel.close()
    await manager.close()
    records.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  /** 用 command（AgentCommand）走当前视图同步通道，返回 AgentReply。 */
  function send(command:AgentCommand) {
    const response=channel.handle({...view,revision:records.locate().revision,op:'agent',command,requestId:randomUUID()})
    assert.ok(response.agent,response.error)
    return response.agent
  }
  /** 保存 text（string 合成草稿）并用 options（可选 AgentStart 字段）通过真实归属路由受理，返回异步 AgentReply。 */
  async function submit(text:string,options:Partial<AgentStart>={}) {
    assert.equal(channel.handle({...view,revision:records.locate().revision,requestId:randomUUID(),op:'draft.save',body:text,engine:'Codex'}).error,undefined)
    const command:AgentStart={kind:'start',plan:true,project,role:'auto',engine:'',permission:'ask',test:true,review:true,
      fresh:false,worktree:false,infer:false,...options}
    const response=await channel.receive({...view,revision:records.locate().revision,op:'agent',command,requestId:randomUUID()})
    assert.ok(response.agent,response.error)
    return response.agent
  }
  /** 通过当前列表取 id（可选回合 UUID，缺省最近一轮），返回 Job。 */
  function row(id?:string) {
    const jobs=send({kind:'list'}).view!.jobs
    const result=id?jobs.find(job=>job.id===id):jobs.at(-1)
    assert.ok(result)
    return result
  }
  /** 等待后台分析结束，返回 Promise<void>。 */
  async function idle() {await t.waitFor(()=>assert.equal(manager.running,0),{timeout:5000})}
  /** 模拟服务重启，返回 Promise<void>。 */
  async function restart() {await manager.close();manager=open()}
  const list=()=>send({kind:'list'}).view!
  return {submit,row,calls,project,other,send,list,idle,restart,root:join(dir,'ayt'),db:records.db}
}

function confirm(job:Job) {
  return {kind:'proposal',action:'confirm',job:job.id,taskId:job.taskId!,project:job.project,version:job.proposal!.version} as const
}

test('E01 方案拟定耗尽预算，重开仍保留待确认和原验收条件，禁止确认投递',async t=>{
  const h=fixture(t)
  const receipt=await h.submit('新增登录功能',{callLimit:1})
  assert.ok(receipt.accepted,receipt.error)
  await h.idle()
  await h.restart()
  const job=h.row()
  const budget=h.list().tasks![0].budget
  assert.equal(budget?.used,1)
  assert.equal(budget?.remaining,0)
  assert.equal(job.proposal?.criteria?.length,1)
  assert.match(h.send(confirm(job)).error!,/调用预算/)
  assert.equal(h.row().proposal?.status,'pending')
  assert.equal(h.calls.length,1)
})

test('E01 只追加次数，权限与确认独立，旧票和旧方案不能重放，改范围须重新确认',async t=>{
  const h=fixture(t)
  await h.submit('新增登录功能并提交',{callLimit:1})
  await h.idle()
  const first=h.row()
  const add={kind:'budget',project:h.project,taskId:first.taskId!,latest:first.id,revision:1,amount:2} as const
  assert.ok(h.send({...add,project:h.other}).error)
  assert.ok(h.send(add).accepted)
  assert.ok(h.send(add).error)
  assert.equal(h.calls.length,1)
  assert.equal(h.row().proposal?.status,'pending')
  assert.ok((await h.submit('不要提交',{taskId:first.taskId})).accepted)
  assert.equal(h.row().authorization?.commit,false)
  assert.ok((await h.submit('调整范围，新增短信登录',{taskId:first.taskId})).accepted)
  await h.idle()
  const revised=h.row()
  assert.equal(revised.proposal?.version,2)
  assert.ok(h.send(confirm(first)).error)
  assert.ok(h.send({...add,revision:2}).error)
  assert.equal(h.list().tasks![0].budget?.remaining,1)
  assert.ok(h.send(confirm(revised)).accepted)
  await h.idle()
  assert.equal(h.calls.length,3)
  assert.equal(h.row().confirmedPlan?.version,2)
  assert.equal(h.row().authorization?.commit,false)
  assert.match(h.row().error!,/调用预算/)
  assert.ok(h.send({...add,latest:h.row().id,revision:2}).accepted)
  assert.equal(h.calls.length,3)
  assert.equal(h.row().verification?.verified,false)
})

test('E01 总管分工最后一次只能派发一个项目，重开后按原目标追加，汇总最新方案和权限',async t=>{
  let release!:()=>void
  const waiting=new Promise<void>(resolve=>{release=resolve})
  const h=fixture(t,async run=>{
    if(run.manager)return run.text('分工\n```oncue\n{"tasks":[{"project":1,"request":"新增登录"},{"project":2,"request":"新增验证码"}]}\n```')
    await Promise.race([waiting,new Promise(resolve=>run.signal.addEventListener('abort',resolve))])
    run.text(JSON.stringify(content))
  })
  const request=await h.submit('总管，为两个项目新增登录功能',{project:'manager',callLimit:2,
    managerScope:{projects:[{project:h.project,revision:0},{project:h.other,revision:0}],results:false}})
  await h.idle()
  const goal=h.row(request.target)
  const [a,b]=goal.assignments!
  const dispatch=(assignment:string)=>h.send({kind:'dispatch',job:goal.id,assignment})
  const first=dispatch(a.id)
  assert.ok(first.accepted,first.error)
  assert.equal(dispatch(a.id).target,first.target)
  assert.match(dispatch(b.id).error!,/调用预算/)
  assert.equal(h.list().budgets![goal.id].held,1)
  release()
  await h.idle()
  await h.restart()
  const snapshot=h.row(goal.id).assignments![0].evidence!
  assert.equal(snapshot.goal,content.goal)
  assert.equal(snapshot.criteria[0].id,'v1-1')
  assert.equal(snapshot.permission,'ask')
  assert.equal(snapshot.status,'pending')
  assert.equal(h.list().budgets![goal.id].used,2)
  const noop=()=>{}
  const html=renderToStaticMarkup(createElement(TaskRow,{job:h.row(goal.id),latest:false,budget:h.list().budgets![goal.id],
    names:new Map(),file:noop,answer:noop,dispatch:noop,control:noop,history:noop,perform:async()=>false,
    manage:noop,openSource:noop,stop:noop,retry:noop,resume:noop}))
  assert.match(html,/已用 2.*剩余 0.*追加额度/)
  assert.match(html,/新增登录入口.*登录页面和服务.*v1-1.*过期验证码/)
  assert.ok(h.send({kind:'budget',project:goal.project,latest:goal.id,taskId:goal.id,revision:1,amount:1}).accepted)
  assert.equal(h.calls.length,2)
  assert.ok(dispatch(b.id).accepted)
  await h.idle()
  assert.equal(h.calls.length,3)
  assert.ok(h.list().tasks!.every(task=>task.budget?.remaining===0&&task.budget.id===goal.id))
  assert.ok(h.calls.every(call=>call.permission==='read'))
})

test('E01 自动归属判断也占一次，剩余为零拒绝后续投递，不能回落总管或覆盖旧任务',async t=>{
  const h=fixture(t,async run=>run.text(run.manager?'{"target":1}':JSON.stringify(content)))
  await h.submit('新增登录功能',{callLimit:2})
  await h.idle()
  const original=h.row()
  const follow={taskId:original.taskId,infer:true}
  const next=await h.submit('调整为另一种方式',follow)
  await h.idle()
  assert.equal(h.calls.length,2)
  assert.ok(h.calls[1].manager)
  assert.match(next.error!,/调用预算/)
  assert.equal(h.row().id,original.id)
  assert.equal(h.list().tasks![0].budget?.used,2)
  assert.match((await h.submit('调整为另一种方式',follow)).error!,/调用预算/)
  assert.equal(h.calls.length,2)
})

for(const code of ['TURN_FAILED','CLI_START','OUTCOME_UNKNOWN'] as const)test('E01 按原回执核算重试，重开保留已用和待核实 · '+code,async t=>{
  const h=fixture(t,async run=>{
    if(h.calls.length===1)throw Object.assign(Error('合成调用'),{code})
    run.text(JSON.stringify(content))
  })
  await h.submit('新增登录功能',{callLimit:1})
  await t.waitFor(()=>assert.ok(['failed','interrupted'].includes(h.row().state)))
  await h.restart()
  const failed=h.row()
  const budget=h.list().tasks![0].budget!
  const retry={kind:'control',job:failed.id,action:'retry'} as const
  assert.equal(failed.decision?.stage,code==='OUTCOME_UNKNOWN'?'interrupted':'blocked')
  assert.equal(failed.decision?.willContinue,false)
  assert.equal(failed.decision?.actions.includes('retry'),code==='CLI_START')
  assert.equal(budget.held,code==='OUTCOME_UNKNOWN'?1:0)
  assert.equal(budget.used,code==='TURN_FAILED'?1:0)
  assert.equal(budget.remaining,code==='CLI_START'?1:0)
  if(code!=='CLI_START') {
    assert.ok(h.send(retry).error)
    assert.ok(h.send({kind:'budget',project:h.project,taskId:failed.taskId!,latest:failed.id,revision:1,amount:1}).accepted)
    assert.equal(h.calls.length,1)
  }
  if(code==='OUTCOME_UNKNOWN') {
    assert.ok(h.send(retry).error)
    assert.equal(h.list().held,1)
    assert.equal(h.list().tasks![0].budget?.held,1)
    return
  }
  assert.ok(h.send(retry).accepted)
  await t.waitFor(()=>assert.equal(h.row().proposal?.status,'pending'),{timeout:5000})
  assert.equal(h.list().tasks![0].budget?.remaining,0)
  assert.equal(h.calls.length,2)
})

for(const automatic of [false,true])test('E01 同目标最后一席与最后一次调用竞争 · '+(automatic?'自动调度':'成员领取'),async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const gates=new Map<string,()=>void>()
  const policy=new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192}))
  const h=fixture(t,async run=>{
    if(run.manager)return run.text('分工\n```oncue\n{"tasks":[{"project":1,"request":"新增登录"},{"project":2,"request":"新增注册"}]}\n```')
    await new Promise<void>(resolve=>{
      gates.set(run.cwd,resolve)
      run.signal.addEventListener('abort',()=>resolve(),{once:true})
    })
    run.mark?.('started')
    run.text(JSON.stringify(content))
  },policy)
  const {send,project,other,row,list,calls}=h
  assert.ok(send({kind:'concurrency',limit:1,expected:8}).accepted)
  const request=await h.submit('总管，新增登录注册',{project:'manager',callLimit:2,
    managerScope:{projects:[{project,revision:0},{project:other,revision:0}],results:false}})
  await h.idle()
  const goal=row(request.target)
  const budget=()=>list().budgets![goal.id]
  const blocker=await h.submit('新增临时占位任务',{fresh:true})
  const release=async(job:string)=>{
    const cwd=row(job).cwd
    await t.waitFor(()=>assert.ok(gates.has(cwd)))
    gates.get(cwd)!()
    gates.delete(cwd)
    await t.waitFor(()=>assert.equal(row(job).proposal?.status,'pending'))
  }
  const [first,last]=goal.assignments!.map(item=>send({kind:'dispatch',job:goal.id,assignment:item.id}).target!)
  await release(blocker.target!)
  const tickets=()=>send({kind:'list',members:true}).view!.tasks!.flatMap(task=>task.offer??[])
  const offers=tickets()
  assert.equal(offers.length,2)
  const claim=(job:string)=>send({kind:'claim',offer:offers.find(ticket=>ticket.job===job)!})
  assert.ok(claim(first).accepted)
  assert.ok(claim(last).error)
  await t.waitFor(()=>assert.equal(budget().held,1))
  assert.equal(budget().remaining,0)
  assert.ok(send({kind:'concurrency',limit:2,expected:1}).accepted)
  policy.tick(2)
  policy.tick(2)
  if(!automatic) {
    assert.deepEqual(tickets(),[])
    assert.ok(claim(last).error)
  }
  t.mock.timers.tick(3000)
  assert.equal(row(last).attempt,undefined)
  assert.equal(calls.length,3)
  await release(first)
  assert.equal(row(last).state,'paused')
  assert.equal(budget().used,2)
  assert.ok(send({kind:'budget',project:goal.project,taskId:goal.id,latest:goal.id,revision:1,amount:1}).accepted)
  t.mock.timers.tick(3000)
  assert.ok(claim(last).error)
  assert.equal(row(last).state,'paused')
  assert.equal(calls.length,3)
  assert.ok(send({kind:'control',action:'resume',job:last}).accepted)
  if(automatic)t.mock.timers.tick(2000)
  else assert.ok(send({kind:'claim',offer:tickets().find(ticket=>ticket.job===last)!}).accepted)
  await release(last)
  assert.equal(calls.length,4)
  assert.ok(calls.every(run=>run.permission==='read'))
  assert.deepEqual([budget().held,budget().used,budget().remaining],[0,3,0])
})

test('E01 跨引擎互换最后一席，等待不扣次数、原尝试各启动一次',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const policy=new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192}))
  const h=fixture(t,async run=>{
    run.mark?.('started')
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    if(run.model==='dev')await run.ask({title:'核对',detail:'等待',options:['拒绝']})
    run.text('[PASS] 已核对')
  },policy)
  const {send,row,project,other}=h
  assert.ok(send({kind:'concurrency',limit:2,expected:8}).accepted)
  const plans:Job[]=[]
  for(const [id,from,to] of [[project,'Codex','Antigravity'],[other,'Antigravity','Codex']] as const) {
    policy.observe({engine:from,model:''},{account:true,remaining:5})
    const roles={development:{engine:from,model:'dev'},test:{engine:to,model:'check'}}
    assert.ok(send({kind:'save',project:id,policy:{...defaultPolicy,roles}}).accepted)
    const plan=await h.submit('新增登录功能',{project:id,fresh:true,callLimit:3})
    assert.ok(plan.accepted,plan.error)
    await h.idle()
    plans.push(row(plan.target))
  }
  const jobs=plans.map(plan=>send(confirm(plan)).target!)
  const attempts=jobs.map(job=>row(job).attempt)
  const counts=()=>plans.map(plan=>{
    const budget=h.list().tasks!.find(task=>task.id===plan.taskId)!.budget!
    return [budget.used,budget.held,budget.remaining]
  })
  const release=(job:string)=>assert.ok(send({kind:'answer',job,approval:row(job).approvals[0].id,value:'拒绝'}).accepted)
  for(const job of jobs)await t.waitFor(()=>assert.equal(row(job).approvals.length,1))
  release(jobs[0])
  await t.waitFor(()=>assert.match(row(jobs[0]).phase,/等待.*Antigravity/))
  t.mock.timers.tick(3000)
  assert.deepEqual(counts(),[[2,0,1],[2,0,1]])
  release(jobs[1])
  await t.waitFor(()=>assert.equal(h.calls.length,5))
  t.mock.timers.tick(3000)
  await h.idle()
  assert.deepEqual(h.calls.slice(4).map(run=>[run.client.engine,run.model]),[['Codex','check'],['Antigravity','check']])
  assert.deepEqual(counts(),[[3,0,0],[3,0,0]])
  assert.deepEqual(jobs.map(job=>row(job).attempt),attempts)
})

test('E01 已耗尽时换席不挂起，追加后资源恢复也不自动投递',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  let availableMiB=1024
  const h=fixture(t,undefined,new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB})))
  const {project,send,row}=h
  const roles={test:{engine:'Antigravity' as const,model:'check'}}
  assert.ok(send({kind:'save',project,policy:{...defaultPolicy,roles}}).accepted)
  await h.submit('新增登录功能',{callLimit:2})
  await h.idle()
  const plan=row()
  const job=send(confirm(plan)).target!
  await t.waitFor(()=>assert.equal(h.list().tasks![0].budget?.used,2))
  assert.ok(send({kind:'budget',project,taskId:plan.taskId!,latest:job,revision:1,amount:1}).accepted)
  availableMiB=8192
  t.mock.timers.tick(3000)
  await h.idle()
  assert.equal(h.calls.length,2)
  assert.match(row(job).error!,/调用预算/)
  assert.equal(h.list().tasks![0].budget?.remaining,1)
})

test('E01 等位期间另一项目取走最后一次，采样前增额也不能唤醒旧调用',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  let now=1000
  const policy=new AdaptiveConcurrency(()=>({cores:8,load:0,availableMiB:8192}),()=>now)
  const h=fixture(t,async run=>{
    if(run.manager)return run.text('分工\n```oncue\n{"tasks":[{"project":1,"request":"新增登录"},{"project":2,"request":"新增注册"}]}\n```')
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    run.text('[PASS] 已核对')
  },policy)
  const {project,other,send,row}=h
  const roles={test:{engine:'Antigravity' as const,model:'check'}}
  policy.observe(roles.test,{remaining:0,until:2000})
  assert.ok(send({kind:'save',project,policy:{...defaultPolicy,roles}}).accepted)
  await h.submit('总管，新增登录注册',{project:'manager',callLimit:4,
    managerScope:{projects:[{project,revision:0},{project:other,revision:0}],results:false}})
  await h.idle()
  const goal=row()
  const dispatch=(index:number)=>send({kind:'dispatch',job:goal.id,assignment:goal.assignments![index].id})
  const plan=dispatch(0)
  await h.idle()
  const job=send(confirm(row(plan.target))).target!
  await t.waitFor(()=>assert.match(row(job).phase,/等待.*Antigravity/))
  assert.equal(h.list().budgets![goal.id].remaining,1)
  const sibling=dispatch(1)
  assert.ok(sibling.accepted,sibling.error)
  await t.waitFor(()=>assert.equal(row(sibling.target).proposal?.status,'pending'))
  assert.equal(h.list().budgets![goal.id].used,4)
  assert.ok(send({kind:'budget',project:goal.project,latest:goal.id,taskId:goal.id,revision:1,amount:1}).accepted)
  now=3000
  t.mock.timers.tick(3000)
  await h.idle()
  assert.equal(h.calls.length,4)
  assert.match(row(job).error!,/调用预算/)
  assert.equal(h.list().budgets![goal.id].remaining,1)
})

test('E01 同目标排队不扣次数，最后一次被先行任务取走，重开和增额都不能代用户恢复',async t=>{
  let atLimit:Job['state']|undefined
  let last:string|undefined
  const h=fixture(t,async run=>{
    if(last) {
      run.mark?.('started')
      atLimit=h.row(last).state
    }
    if(run.manager)return run.text('分工\n```oncue\n{"tasks":[{"project":1,"request":"新增登录"},{"project":2,"request":"新增注册"}]}\n```')
    run.text(JSON.stringify(content))
  })
  assert.ok(h.send({kind:'concurrency',limit:1,expected:8}).accepted)
  await h.submit('总管，新增登录注册',{project:'manager',callLimit:2,
    managerScope:{projects:[{project:h.project,revision:0},{project:h.other,revision:0}],results:false}})
  await h.idle()
  const goal=h.row()
  const blocker=await h.submit('新增临时占位任务',{fresh:true})
  assert.ok(blocker.accepted)
  const targets=goal.assignments!.map(item=>h.send({kind:'dispatch',job:goal.id,assignment:item.id}))
  assert.ok(targets.every(row=>row.accepted))
  assert.equal(h.list().budgets![goal.id].remaining,1)
  last=targets[1].target!
  await t.waitFor(()=>assert.equal(h.row(last).state,'paused'),{timeout:4000})
  assert.equal(atLimit,'paused')
  assert.match(h.row(last).error!,/调用预算/)
  await h.restart()
  assert.ok(h.send({kind:'control',action:'resume',job:last}).error)
  assert.ok(h.send({kind:'budget',project:goal.project,latest:goal.id,taskId:goal.id,revision:1,amount:1}).accepted)
  assert.equal(h.row(last).state,'paused')
  assert.equal(h.calls.length,3)
  assert.ok(h.send({kind:'control',action:'resume',job:last}).accepted)
  await t.waitFor(()=>assert.equal(h.row(last).proposal?.status,'pending'),{timeout:4000})
  assert.equal(h.calls.length,4)
  assert.equal(h.list().budgets![goal.id].remaining,0)
})

test('E01 有预算的目标不能用快速直跑或故障修复绕过确认，权限上限延续到修订',async t=>{
  const h=fixture(t)
  assert.ok(h.send({kind:'save',project:h.project,policy:{...defaultPolicy,permission:'edit'}}).accepted)
  await h.submit('修复登录验证码加载失败',{plan:undefined,callLimit:4,permission:'ask'})
  await h.idle()
  assert.equal(h.calls.length,1)
  assert.equal(h.row().proposal?.status,'pending')
  const taskId=h.row().taskId!
  assert.ok(h.send({...confirm(h.row()),action:'cancel'}).accepted)
  await h.submit('修复登录验证码加载失败',{taskId,permission:'edit'})
  await h.idle()
  assert.equal(h.row().proposal?.status,'pending')
  assert.equal(h.row().proposal?.permission,'ask')
  assert.equal(h.calls.length,2)
  assert.ok(h.calls.every(run=>run.permission==='read'))
})

test('E01 旧任务从显式设置后累计，初次设置不替代方案，隐藏的项目负责人派发受限',async t=>{
  const h=fixture(t,async run=>run.text(run.prompt.includes('结合任务记录判断')?'ONCUE_ROLE=development':JSON.stringify(content)))
  await h.submit('新增登录功能')
  await h.idle()
  const job=h.row()
  const set={kind:'budget',project:h.project,taskId:job.taskId!,latest:job.id,revision:0,amount:1} as const
  assert.ok(h.send(set).accepted)
  assert.ok(h.send(set).error)
  assert.equal(h.list().tasks![0].budget?.used,0)
  assert.equal(h.row().proposal?.status,'pending')
  assert.ok(h.send({...confirm(job),action:'cancel'}).accepted)
  assert.ok((await h.submit('登录还有些问题',{taskId:job.taskId})).accepted)
  await h.idle()
  assert.match(h.row().error!,/调用预算/)
  assert.equal(h.calls.length,2)
  assert.equal(h.list().tasks![0].budget?.remaining,0)
})

for(const change of ['用户签收','自主派发后本人签收','原件漂移','测试脚本漂移','旧核销缺证'] as const)
test('E01 总管汇总本版，测试后用尽不得发起独审，追加后显式只审原版 · '+change,async t=>{
  const automatic=change==='自主派发后本人签收'
  const h=fixture(t,async run=>{
    if(run.manager)return run.text('分工\n```oncue\n{"tasks":[{"project":1,"request":"新增登录功能"}]}\n```')
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    if(run.prompt.includes('本轮职责：主力开发')) {
      writeFileSync(join(run.cwd,'login.ts'),'enabled\n')
      run.diff(git('diff','--full-index','HEAD','--','login.ts'))
      return run.text('已启用登录')
    }
    if(run.prompt.includes('运行相关测试')) {
      const step={id:'check',title:'node --test login.test.js'}
      run.step({...step,state:'active',commandStarted:true})
      run.step({...step,state:'done',detail:'验证码通过',exitCode:0})
    }
    run.text(automatic?'[PASS]\nv1-1 已核对正确、错误与过期验证码':'[PASS]\n验证码有效期通过')
  })
  const git=(...args:string[]):string=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null',...args],{cwd:h.root,encoding:'utf8',
    env:{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',
      GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'test@example.invalid'}})
  git('init','-q','--template=','-b','dev')
  writeFileSync(join(h.root,'login.ts'),'base\n')
  writeFileSync(join(h.root,'login.test.js'),'// 离线入口')
  git('add','login.ts','login.test.js')
  git('commit','-qm','base')
  assert.ok(h.send({kind:'save',project:h.project,policy:{...defaultPolicy,roles:{review:{engine:'Gemini',model:''}}}}).accepted)
  const result=await h.submit('总管，新增登录功能',{project:'manager',callLimit:4,managerScope:{projects:[{project:h.project,revision:0}],results:false},
    delegation:automatic?{mode:'auto'}:undefined})
  await h.idle()
  const lead=h.row(result.target)
  if(!automatic) {
    assert.ok(h.send({kind:'dispatch',job:lead.id,assignment:lead.assignments![0].id}).accepted)
    await h.idle()
    assert.ok(h.send(confirm(h.row())).accepted)
    await h.idle()
  }
  const job=h.row()
  if(automatic)assert.equal(job.confirmedPlan?.automatic,true,job.error)
  const target={project:h.project,latest:job.id,taskId:job.taskId!}
  const read=()=>h.send({kind:'edition',...target,action:{op:'read'}}).edition!
  const decide=(op:'review'|'submit'|'accept')=>{
    const view=read()
    return h.send({kind:'edition',...target,action:{op,edition:view.editions[0].id,stamp:view.stamp}})
  }
  assert.equal(h.calls.length,4)
  const decision=()=>{
    const view=h.list()
    const task=view.tasks!.find(item=>item.id===target.taskId)!
    const summary=view.jobs.find(item=>item.id===lead.id)!.assignments![0].decision
    assert.deepEqual(summary,task.decision)
    assert.deepEqual(summary,view.jobs.find(item=>item.id===job.id)!.decision)
    assert.deepEqual(summary,read().decision)
    return task.decision!
  }
  assert.equal(decision().stage,'blocked')
  assert.equal(decision().willContinue,false)
  assert.equal(decision().remainingCalls,0)
  assert.deepEqual(decision().actions,['return'])
  assert.equal(read().editions[0].stage,'blocked')
  assert.match(read().reviewBlock!,/调用预算/)
  assert.match(decide('review').error!,/调用预算/)
  assert.ok(h.send({kind:'budget',...target,revision:1,amount:1}).accepted)
  assert.equal(h.calls.length,4)
  assert.equal(read().canReview,true)
  assert.ok(decision().actions.includes('review'))
  assert.ok(decide('review').accepted)
  await h.idle()
  const evidence=()=>h.row(lead.id).assignments![0].evidence!.edition!
  assert.equal(evidence().stage,'ready')
  assert.deepEqual(decision().actions,['submit','return'])
  assert.ok(evidence().test&&evidence().execution&&evidence().review)
  assert.equal(evidence().command,'node --test login.test.js')
  assert.equal(h.calls.length,5)
  assert.ok(decide('submit').accepted)
  assert.equal(evidence().stage,'pending')
  assert.deepEqual(decision().actions,['accept','return'])
  if(change==='旧核销缺证') {
    const old=read().editions[0]
    old.issues.push({id:randomUUID(),number:1,from:1,body:'核对登录',resolution:{at:Date.now(),
      criterion:old.criteria[0].id,note:'旧核销',test:old.test!.trace,review:randomUUID()}})
    h.db.prepare('UPDATE local_projects.agent_editions SET body=?,seal=? WHERE job=?')
      .run(JSON.stringify(old),fingerprint(old),job.id)
    const summary=evidence()
    assert.equal(summary.stage,'blocked')
    assert.equal(summary.unresolved,1)
    const current=read().editions[0]
    assert.equal(current.stage,summary.stage)
    assert.equal(current.issues[0].resolution,undefined)
    return
  }
  if(change!=='用户签收'&&!automatic) {
    writeFileSync(join(h.root,change==='原件漂移'?'login.ts':'login.test.js'),'changed\n')
    const summary=evidence()
    assert.equal(summary.stage,'stale')
    assert.match(summary.reason!,/依据已变化/)
    assert.equal(summary.unresolved,undefined)
    const original=h.db.prepare('SELECT body FROM local_projects.agent_editions WHERE job=?').get(job.id)!
    assert.equal(JSON.parse(String(original.body)).stage,'pending')
    assert.equal(read().editions[0].stage,summary.stage)
    assert.ok(decide('accept').error)
    assert.equal(h.calls.length,5)
    return
  }
  assert.ok(decide('accept').accepted)
  assert.equal(evidence().stage,'accepted')
  assert.equal(decision().stage,'accepted')
  assert.deepEqual(decision().actions,['inspectGit'])
  if(automatic)assert.equal(h.row(lead.id).decision?.stage,'accepted')
  assert.equal(h.list().budgets![lead.id].remaining,0)
  h.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.confirmedPlan.body.scope','替换后的范围') WHERE id=?").run(job.id)
  assert.equal(h.row(lead.id).assignments![0].evidence?.edition,undefined)
})

test('E01 启动回执即时计入已用，重复回执和迟到的启动失败不能退回已启动次数',async t=>{
  const h=fixture(t,async run=>{
    run.mark?.('started')
    run.mark?.('started')
    await new Promise(resolve=>run.signal.addEventListener('abort',resolve))
    throw Object.assign(Error('回执矛盾'),{code:'CLI_START'})
  })
  await h.submit('新增登录功能',{callLimit:1})
  await t.waitFor(()=>assert.equal(h.calls.length,1))
  const budget=()=>h.list().tasks![0].budget!
  assert.equal(budget().used,1)
  assert.equal(budget().remaining,0)
  assert.ok(h.send({kind:'stop',job:h.row().id}).accepted)
  await h.idle()
  assert.equal(budget().used,1)
  assert.equal(budget().remaining,0)
})

test('E01 已选原卡补问不会因另存只读咨询脱离预算，原版待确认保留',async t=>{
  const h=fixture(t)
  await h.submit('新增登录功能',{callLimit:2})
  await h.idle()
  const original=h.row()
  assert.ok((await h.submit('只读解释登录方案',{taskId:original.taskId})).accepted)
  await h.idle()
  assert.equal(h.calls.length,2)
  const view=h.list()
  assert.equal(view.tasks!.find(row=>row.id===original.taskId)?.budget?.remaining,0)
  assert.equal(h.row(original.id).proposal?.status,'pending')
  assert.match(h.send(confirm(original)).error!,/调用预算/)
})

test('E01 已翻页的总管分工仍可核对和追加，撤销方案不再显示待确认',async t=>{
  const h=fixture(t,async run=>{
    if(run.manager)return run.text('分工\n```oncue\n{"tasks":[{"project":1,"request":"新增登录"}]}\n```')
    run.text(JSON.stringify(content))
  })
  await h.submit('总管，新增登录功能',{project:'manager',callLimit:2,managerScope:{projects:[{project:h.project,revision:0}],results:false}})
  await h.idle()
  const lead=h.row()
  assert.ok(h.send({kind:'dispatch',job:lead.id,assignment:lead.assignments![0].id}).accepted)
  await h.idle()
  assert.ok(h.send({...confirm(h.row()),action:'cancel'}).accepted)
  const cancelled=h.row(lead.id).assignments![0].evidence
  for(let n=0;n<14;n++) {
    assert.ok((await h.submit('新增独立功能 '+n,{fresh:true,project:h.other})).accepted)
    await h.idle()
  }
  assert.ok(!h.list().jobs.some(item=>item.id===lead.id))
  assert.equal(h.list().budgets?.[lead.id]?.remaining,0)
  assert.ok(h.send({kind:'budget',project:lead.project,taskId:lead.id,latest:lead.id,revision:1,amount:1}).accepted)
  assert.equal(h.list().budgets?.[lead.id]?.remaining,1)
  assert.equal(cancelled?.status,'cancelled')
})

test('E01 总管只读上限约束实际派发与增额后原任务，旧版独立额度不能被新分工覆盖',async t=>{
  const h=fixture(t,async run=>{
    if(run.manager) {
      const task=h.calls.length>1?{task:1}:{}
      return run.text('分工\n```oncue\n'+JSON.stringify({tasks:[{project:1,request:'新增登录',...task}]})+'\n```')
    }
    run.text('只读核对登录入口')
  })
  const scope={projects:[{project:h.project,revision:0}],results:false}
  await h.submit('总管，新增登录功能',{project:'manager',permission:'read',plan:undefined,callLimit:2,managerScope:scope})
  await h.idle()
  const dispatch=(job:Job)=>h.send({kind:'dispatch',job:job.id,assignment:job.assignments![0].id})
  const lead=h.row()
  assert.ok(dispatch(lead).accepted)
  await h.idle()
  const original=h.row()
  assert.ok(h.send({kind:'budget',project:lead.project,latest:lead.id,taskId:lead.id,revision:1,amount:1}).accepted)
  assert.ok((await h.submit('新增登录入口',{taskId:original.taskId,permission:'edit'})).accepted)
  await h.idle()
  assert.equal(h.calls.length,3)
  assert.ok(h.calls.every(run=>run.permission==='read'))
  assert.equal(h.row().proposal,undefined)
  await h.submit('总管，再来一次',{project:'manager',callLimit:8,managerScope:scope})
  await h.idle()
  assert.match(dispatch(h.row()).error!,/调用预算/)
  assert.equal(h.calls.length,4)
  assert.equal(h.list().tasks![0].budget?.remaining,0)
})

test('E01 从有预算的原卡另提提交范围，保留待确认方案并允许零余额撤权',async t=>{
  const h=fixture(t)
  assert.ok((await h.submit('新增登录入口并提交',{callLimit:1})).accepted)
  await h.idle()
  const first=h.row()
  assert.ok((await h.submit('不要提交',{taskId:first.taskId})).accepted)
  assert.equal(h.row().authorization?.commit,false)
  assert.ok(h.send({...confirm(first),action:'cancel'}).accepted)
  assert.ok(h.send({kind:'budget',project:h.project,taskId:first.taskId!,latest:first.id,revision:1,amount:3}).accepted)
  assert.ok((await h.submit('提交代码',{taskId:first.taskId,deliveryFor:first.id})).accepted)
  await h.idle()
  assert.equal(h.row().proposal?.status,'pending')
  assert.equal(h.calls.length,1)
  assert.equal(h.list().tasks![0].budget?.remaining,3)
})

for(const [input,expected] of [['ask','ask'],['read','read'],['edit','ask'],['旧卡','read']] as const)
test('E01 总管快速直跑未设预算，重启后派给自主项目仍受原权限约束 · '+input,async t=>{
  const h=fixture(t,async run=>{
    if(run.manager)return run.text('分工\n```oncue\n{"tasks":[{"project":1,"request":"新增登录功能"}]}\n```')
    run.text(run.prompt.includes('ONCUE_ROLE=')?'ONCUE_ROLE=development':'[PASS] 完成')
  })
  assert.ok(h.send({kind:'save',project:h.project,policy:{...defaultPolicy,permission:'edit'}}).accepted)
  await h.submit('修复入口并提交并推送',{project:'manager',permission:input==='旧卡'?'ask':input,plan:undefined,
    managerScope:{projects:[{project:h.project,revision:0}],results:false}})
  await h.idle()
  const lead=h.row()
  if(input==='旧卡')h.db.prepare("UPDATE local_projects.jobs SET body=json_remove(body,'$.planPermission') WHERE id=?").run(lead.id)
  await h.restart()
  assert.ok(h.send({kind:'dispatch',job:lead.id,assignment:lead.assignments![0].id}).accepted)
  await h.idle()
  const development=h.calls.find(run=>run.prompt.includes('本轮职责：主力开发'))
  assert.equal(development?.permission,expected)
  assert.ok(h.calls.every(run=>run.permission==='read'||run.permission===expected))
  if(input!=='旧卡')assert.equal(h.row(lead.id).planPermission,expected)
  if(input==='read')assert.deepEqual(lead.assignments![0].deliveryActions,[])
  if(expected==='read') {
    assert.deepEqual(h.row(lead.id).assignments![0].deliveryActions,[])
    assert.equal(h.row().authorization?.commit,false)
    assert.equal(h.row().authorization?.push,false)
    assert.ok(h.calls.every(run=>!run.prompt.includes('用户本轮明确授权的操作：')))
  }
})
const goals=['ayt 新增分片导入','bandi 修改缓存策略']
const scopeFor=(h:ReturnType<typeof fixture>)=>({projects:[h.project,h.other].map(project=>({project,revision:0})),results:false})
const proposeGoals=(run:AgentRun)=>run.text('\x60\x60\x60oncue\n'+JSON.stringify({tasks:goals.map((request,i)=>({request,project:i+1}))})+'\n\x60\x60\x60')
function batchAction(job:Job,action:Extract<AgentCommand,{kind:'batch'}>['action']='confirm') {
  assert.ok(job.batch?.version,job.error)
  return {kind:'batch' as const,job:job.id,version:job.batch.version,revision:job.batch.revision,action}
}

for(const mode of ['manual','batch','auto'] as const)test('总管协调 · '+mode+' 的派发入口、原文隔离和重放',async t=>{
  const h=fixture(t,async run=>{
    if(run.manager)return proposeGoals(run)
    assert.equal(run.permission,'read')
    assert.equal(goals.filter(goal=>run.prompt.includes(goal)).length,1)
    run.text('检查完成')
  })
  const result=await h.submit(goals.join('\n'),{project:'manager',permission:'read',callLimit:4,managerScope:scopeFor(h),
    delegation:mode==='manual'?undefined:{mode}})
  assert.ok(result.accepted,result.error)
  await h.idle()
  const plan=h.row(result.target)
  const dispatch={kind:'dispatch' as const,job:plan.id,assignment:plan.assignments![0].id}
  if(mode==='manual') {
    assert.equal(h.calls.length,1)
    assert.ok(h.send(dispatch).accepted)
    await h.idle()
    assert.equal(h.calls.length,2)
    return
  }
  assert.ok(h.send(dispatch).error)
  const cmd=batchAction(plan)
  if(mode==='batch') {
    assert.equal(h.calls.length,1)
    await h.restart()
    assert.ok(h.send({...cmd,version:'f'.repeat(64)}).error)
    assert.equal(h.list().tasks?.length,0)
    const accepted=h.send(cmd)
    assert.ok(accepted.accepted,accepted.error)
  }
  await h.idle()
  await h.restart()
  assert.ok(h.send(cmd).accepted)
  assert.equal(h.calls.length,3,h.row(plan.id).error)
  assert.equal(h.list().budgets![plan.id].used,3)
  assert.ok(h.row(plan.id).assignments!.every(a=>a.started))
})

test('总管协调 · 拒绝无预算、自选项目缺失、越权写入、旧项目和历史分工',async t=>{
  const h=fixture(t,async run=>proposeGoals(run))
  const cmd={project:'manager',callLimit:5,managerScope:scopeFor(h),delegation:{mode:'auto' as const}}
  for(const change of [{callLimit:undefined},{managerScope:undefined},{permission:'edit' as const},
    {managerScope:{projects:[{project:h.project,revision:1}],results:false}}]) {
    assert.ok((await h.submit('总管继续',{...cmd,...change})).error)
  }
  assert.equal(h.calls.length,0)
  assert.match((await h.submit('继续',cmd)).error!,/新目标/)
  await h.submit('总管继续',cmd)
  await h.idle()
  assert.equal(h.calls.length,1)
  assert.equal(h.row().assignments,undefined)
  assert.match(h.row().error!,/原话/)
})

test('总管协调 · 整批确认时撤权整批拒绝，旧版和重复点击不扣费',async t=>{
  const h=fixture(t,async run=>proposeGoals(run))
  await h.submit(goals.join('\n'),{project:'manager',callLimit:5,managerScope:scopeFor(h),delegation:{mode:'batch'}})
  await h.idle()
  const cmd=batchAction(h.row())
  assert.ok(h.send({kind:'save',project:h.other,policy:{...defaultPolicy,permission:'read'}}).accepted)
  assert.ok(h.send(cmd).error)
  assert.ok(h.send({kind:'save',project:h.other,policy:defaultPolicy}).accepted)
  assert.ok(h.send(cmd).error)
  assert.equal(h.list().tasks?.length,0)
  assert.equal(h.calls.length,1)
})

test('总管协调 · 暂停、重启、恢复和停止同时覆盖已启动和队列，迟到结果不派发',async t=>{
  const h=fixture(t,async run=>{
    if(run.manager)return proposeGoals(run)
    run.posted?.()
    await new Promise<void>(resolve=>run.signal.addEventListener('abort',()=>resolve(),{once:true}))
    throw Object.assign(Error('已核停'),{code:'TURN_STOPPED'})
  })
  assert.ok(h.send({kind:'concurrency',limit:1,expected:8}).accepted)
  const result=await h.submit(goals.join('\n'),{project:'manager',callLimit:8,managerScope:scopeFor(h),delegation:{mode:'auto'}})
  await t.waitFor(()=>assert.equal(h.calls.length,2))
  const parent=()=>h.row(result.target)
  const stages=()=>parent().assignments!.map(item=>item.decision?.stage).sort()
  assert.deepEqual(stages(),['queued','running'])
  assert.ok(parent().decision?.willContinue)
  const archived=h.send({kind:'list',history:true}).view!.jobs.find(job=>job.id===result.target)!
  assert.equal(archived.decision?.willContinue,false)
  assert.deepEqual(archived.decision?.actions,[])
  assert.ok(h.list().tasks!.every(task=>task.decision?.willContinue&&!task.failure))
  const pause=batchAction(parent(),'pause')
  assert.ok(h.send(pause).accepted)
  await h.idle()
  await h.restart()
  assert.ok(h.list().jobs.filter(j=>!j.manager).every(j=>j.state==='paused'))
  assert.deepEqual(stages(),['paused','paused'])
  assert.equal(parent().decision?.willContinue,false)
  assert.ok(h.list().tasks!.every(task=>!task.decision?.actions.includes('resume')))
  const resume=h.send(batchAction(parent(),'resume'))
  assert.ok(resume.accepted,resume.error)
  await t.waitFor(()=>assert.equal(h.calls.length,3))
  assert.ok(h.send(pause).error)
  assert.ok(h.send(batchAction(parent(),'stop')).accepted)
  await h.idle()
  h.calls[1].text(JSON.stringify(content))
  h.calls[1].posted?.()
  await h.restart()
  assert.equal(parent().batch!.state,'stopped')
  assert.deepEqual(stages(),['stopped','stopped'])
  assert.equal(parent().decision?.stage,'stopped')
  assert.deepEqual(parent().decision?.actions,[])
  assert.equal(h.list().budgets![result.target!].used,3)
  assert.equal(h.calls.length,3)
  assert.ok(h.list().jobs.filter(j=>!j.manager).every(j=>j.state==='cancelled'))
})

test('总管协调 · 自主方案用尽额度停在待确认，增额和重启不重派',async t=>{
  const h=fixture(t)
  await h.submit('新增简单入口',{callLimit:1,delegation:{mode:'auto',projectRevision:0}})
  await h.idle()
  const job=h.row()
  assert.equal(job.proposal?.status,'pending')
  assert.match(job.error!,/调用预算/)
  assert.equal(job.decision?.stage,'proposal')
  assert.equal(job.decision?.actions.includes('confirm'),false)
  assert.match(job.decision!.blocker!,/调用预算/)
  assert.ok(h.send({kind:'budget',taskId:job.id,project:h.project,latest:job.id,revision:1,amount:2}).accepted)
  await h.restart()
  assert.equal(h.calls.length,1)
  assert.equal(h.row().proposal?.status,'pending')
  assert.equal(h.row().decision?.actions.includes('confirm'),true)
  assert.equal(h.row().decision?.willContinue,false)
  assert.equal(h.row().decision?.blocker,undefined)
})
test('总管协调 · 本轮单项目多行限定随方案进入自主执行，缺少改动停在原卡',async t=>{
  const h=fixture(t,async run=>{
    if(run.manager)return run.text('\x60\x60\x60oncue\n'+JSON.stringify({tasks:[{project:1,request:goals[0]}]})+'\n\x60\x60\x60')
    assert.match(run.prompt,/仅限本地样本/)
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify(content))
    assert.equal(run.permission,'ask')
    run.text('已经完成')
  })
  const managerScope={projects:[{project:h.project,revision:0}],results:false}
  const command={project:'manager',callLimit:5,managerScope,delegation:{mode:'auto' as const}}
  const result=await h.submit(goals[0]+'\n仅限本地样本',command)
  assert.ok(result.accepted,result.error)
  await h.idle()
  const child=h.row()
  assert.equal(child.state,'attention',child.error)
  assert.equal(child.confirmedPlan?.automatic,true,child.error)
  assert.equal(h.row(child.confirmedPlan!.job).proposal?.automatic,true)
  assert.equal(child.delegation?.parent,result.target)
  assert.match(child.error!,/完整改动/)
  assert.equal(child.decision?.stage,'blocked')
  assert.ok(h.send({kind:'finish',project:child.project,taskId:child.taskId!,latest:child.id,closed:true}).error)
  assert.equal(h.list().budgets![result.target!].used,3)
  await h.restart()
  assert.equal(h.calls.length,3)
  const wrong=await h.submit(goals.join('\n'),command)
  await h.idle()
  assert.equal(h.row(wrong.target).assignments,undefined)
  assert.equal(h.calls.length,4)
})
test('总管协调 · 同一目标调宽权限也中止原尝试，重启后旧答复不能自动派发',async t=>{
  const h=fixture(t,async run=>{
    run.posted?.()
    await new Promise<void>(resolve=>run.signal.addEventListener('abort',()=>resolve(),{once:true}))
    throw Object.assign(Error('已核停'),{code:'TURN_STOPPED'})
  })
  const result=await h.submit('新增登录入口',{callLimit:4,delegation:{mode:'auto',projectRevision:0}})
  assert.ok(result.accepted,result.error)
  await t.waitFor(()=>assert.equal(h.calls.length,1))
  assert.ok(h.send({kind:'save',project:h.project,policy:{...defaultPolicy,permission:'edit'}}).accepted)
  await h.idle()
  assert.equal(h.row().state,'paused')
  await h.restart()
  assert.equal(h.row().decision?.stage,'paused')
  assert.equal(h.row().decision?.willContinue,false)
  assert.equal(h.row().decision?.actions.includes('resume'),false)
  assert.ok(h.row().decision?.blocker)
  assert.ok(h.send({kind:'control',job:h.row().id,action:'resume'}).error)
  h.calls[0].text(JSON.stringify(content))
  h.calls[0].posted?.()
  assert.equal(h.calls.length,1)
  assert.equal(h.list().tasks![0].budget!.used,1)
})
test('总管复核 · 半自动子卡修订仍随父卡暂停和停止，重开不能确认旧票',async t=>{
  const h=fixture(t,async run=>{
    if(run.manager)return proposeGoals(run)
    run.text(JSON.stringify(content))
  })
  const root=await h.submit(goals.join('\n'),{project:'manager',callLimit:9,managerScope:scopeFor(h),delegation:{mode:'batch'}})
  await h.idle()
  const parent=()=>h.row(root.target)
  assert.ok(h.send(batchAction(parent())).accepted)
  await h.idle()
  const original=h.row(parent().assignments![0].id)
  const updated=await h.submit('修改登录入口样式',{project:h.project,taskId:original.taskId,expected:original.id})
  assert.ok(updated.accepted,updated.error)
  await h.idle()
  const draft=h.row(updated.target)
  assert.equal(draft.proposal?.version,2,draft.error)
  assert.equal(draft.proposal.status,'pending')
  assert.equal(h.row(original.id).decision?.stage,'history')
  assert.deepEqual(h.row(original.id).decision?.actions,[])
  assert.equal(parent().assignments![0].decision?.version,2)
  assert.ok(h.send(batchAction(parent(),'pause')).accepted)
  assert.ok(h.send(confirm(draft)).error)
  await h.restart()
  assert.ok(h.send(batchAction(parent(),'stop')).accepted)
  assert.equal(h.row(draft.id).state,'cancelled')
  assert.ok(h.send(confirm(draft)).error)
  assert.equal(h.calls.length,4)
})

test('总管复核 · 截图附件中的目录名称不能替正文指定项目',async t=>{
  const line='新增分片导入 [截图附件: /tmp/ayt/a.png]'
  const h=fixture(t,async run=>run.text('\x60\x60\x60oncue\n'+JSON.stringify({tasks:[{request:line,project:1}]})+'\n\x60\x60\x60'))
  await h.submit(line,{project:'manager',callLimit:5,managerScope:scopeFor(h),delegation:{mode:'auto'}})
  await h.idle()
  assert.equal(h.calls.length,1)
  assert.equal(h.row().assignments,undefined)
})

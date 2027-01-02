import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test,type TestContext} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {AdaptiveConcurrency} from '../desktop/adaptiveConcurrency'
import {AgentManager} from '../desktop/agentManager'
import {Channel} from '../desktop/channel'
import {LocalProjects} from '../desktop/localProjects'
import {Records} from '../desktop/records'
import type {AgentRun} from '../desktop/providers/projectAgent'
import {defaultPolicy,type AgentCommand,type AgentStart} from '../shared/agent'
import {TaskBoard} from '../src/TaskBoard'

/** 用临时项目和两个工作台窗口竞争同一份队列。只替换外部客户端，手动推进宿主轮询。 */
function desk(t:TestContext,reply:(run:AgentRun)=>Promise<void>) {
  t.mock.timers.enable({apis:['setInterval']})
  const dir=mkdtempSync(join(tmpdir(),'claims-'))
  function database() {
    const records=new Records(dir)
    records.personalDefault='Codex'
    records.projects=new LocalProjects(records.db,dir)
    return records
  }
  let records=database()
  const {scopeId,botId}=records.identity()
  const [project,other]=['alpha','beta'].map(name=>{
    const path=join(dir,name)
    mkdirSync(path)
    return records.projects!.add(scopeId,botId,path)
  })
  const calls:AgentRun[]=[]
  function open() {
    return records.agents=new AgentManager(records,engine=>({engine,file:join(dir,engine),version:'1',env:{},current:()=>true}),async run=>{
      calls.push(run)
      await reply(run)
    },new AdaptiveConcurrency(()=>({cores:16,load:0,availableMiB:16384})))
  }
  open()
  function window(chatId=records.locate().chatId) {
    const channel=new Channel(records)
    const view={scopeId,chatId,viewId:randomUUID()}
    const address=()=>({...view,revision:records.locate(view).revision,requestId:randomUUID()})
    assert.equal(channel.handle({...address(),op:'view.subscribe'}).error,undefined)
    t.after(()=>channel.close())
    return (command:AgentCommand)=>{
      const result=channel.handle({...address(),op:'agent',command})
      assert.ok(result.agent,result.error)
      return result.agent
    }
  }
  let primary=window()
  const send=(command:AgentCommand)=>primary(command)
  function start(text:string,options:Partial<AgentStart>={}) {
    records.db.prepare('UPDATE chats SET body=?,revision=revision+1 WHERE id=?').run(text,records.locate().chatId)
    const result=send({kind:'start',project,role:'analysis',engine:'',permission:'read',review:false,test:false,
      fresh:false,worktree:false,...options})
    assert.ok(result.target,result.error)
    return result.target
  }
  const row=(id:string)=>send({kind:'list'}).view!.jobs.find(job=>job.id===id)!
  async function restart() {
    await records.agents!.close()
    records.db.close()
    records=database()
    open()
    primary=window()
    return records
  }
  t.after(async()=>{
    await records.agents!.close()
    records.db.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {project,other,send,start,row,window,calls,restart,records}
}

test('E02 工作台只向本项目已派职责展示就绪回合，前序失败须先手动复核',async t=>{
  const {start,send,row,project,other,window,calls}=desk(t,async run=>{
    await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    throw Object.assign(Error('前序失败'),{code:'TURN_FAILED'})
  })
  const first=start('@Codex 分析入口')
  await t.waitFor(()=>assert.equal(row(first).approvals.length,1))
  const next=start('继续检查',{taskId:first})
  const inspect=()=>send({kind:'list'}).view!.tasks!.find(task=>task.id===first)!.decision!
  assert.equal(inspect().latest,next)
  assert.equal(inspect().job,first)
  assert.equal(inspect().stage,'approval')
  const query={kind:'offers',project,role:'analysis'} as const
  assert.deepEqual(send(query).offers,[])
  assert.ok(send({kind:'answer',job:first,approval:row(first).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.equal(row(first).state,'failed'))
  assert.deepEqual(send(query).offers,[])
  assert.equal(row(next).state,'queued')
  assert.equal(inspect().job,next)
  assert.equal(inspect().stage,'queued')
  assert.equal(inspect().willContinue,false)
  assert.match(inspect().blocker!,/前序/)
  assert.deepEqual(row(first).decision?.actions,[])
  t.mock.timers.tick(1000)
  assert.equal(row(next).state,'paused')
  assert.ok(send({kind:'control',job:next,action:'resume'}).accepted)
  assert.deepEqual(send({...query,role:'development'}).offers,[])
  assert.deepEqual(send({...query,project:other}).offers,[])
  assert.ok(window(other)(query).error)
  const offers=send(query).offers!
  assert.deepEqual(offers.map(ticket=>ticket.job),[next])
  assert.equal(offers[0].taskId,first)
  assert.ok(!JSON.stringify(offers).includes('检查'))
  assert.equal(calls.length,1)
})

test('E02 已确认方案重开后按版本抢最后一项，两个窗口和自动调度只启动一个尝试',async t=>{
  const {start,send,row,project,window,calls,restart}=desk(t,async run=>{
    if(run.prompt.includes('拟定需求方案'))return run.text(JSON.stringify({goal:'新增登录入口',logic:'输入手机号核对验证码',scope:'登录页',acceptance:'正确、错误与过期验证码各测一次'}))
    if(run.permission!=='read')return run.text('[PASS] 已完成')
    if(run.prompt.includes('占用样本'))await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    run.text('[PASS] 已核对')
  })
  const plan=start('新增登录功能',{plan:true,role:'auto',permission:'ask'})
  await t.waitFor(()=>assert.equal(row(plan).proposal?.status,'pending'))
  const blocker=start('@Codex 分析占用样本',{fresh:true})
  await t.waitFor(()=>assert.equal(row(blocker).approvals.length,1))
  const version=row(plan).proposal!.version
  const accepted=send({kind:'proposal',project,taskId:plan,job:plan,version,action:'confirm'})
  assert.ok(accepted.target,accepted.error)
  const job=accepted.target
  const query={kind:'offers',project,role:'development'} as const
  assert.deepEqual(send(query).offers,[])
  assert.ok(send({kind:'answer',job:blocker,approval:row(blocker).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.equal(row(blocker).state,'ended'))
  const [offer]=send(query).offers!
  assert.equal(offer.job,job)
  assert.equal(offer.version,version)
  assert.equal(offer.attempt,null)
  const records=await restart()
  const rival=window()
  assert.deepEqual(rival(query).offers,[offer])
  const members=()=>{
    const view=send({kind:'list',members:true}).view!
    const noop=()=>{}
    return renderToStaticMarkup(createElement(TaskBoard,{view:'members',tasks:view.tasks!,jobs:view.jobs,names:new Map(),
      theme:'light',toggleTheme:noop,onProject:noop,open:noop,locate:noop,onChat:noop,create:noop,showNav:noop,perform:async()=>true}))
  }
  assert.match(members(),/主力开发领取第 1 版/)
  for(const change of [{role:'review' as const},{version:version+1},{attempt:randomUUID()},{taskId:randomUUID()}])
    assert.ok(send({kind:'claim',offer:{...offer,...change}}).error)
  const claim={kind:'claim',offer} as const
  assert.ok(send({kind:'save',project,policy:{...defaultPolicy,permission:'read'}}).accepted)
  assert.deepEqual(send(query).offers,[])
  assert.doesNotMatch(members(),/主力开发领取/)
  assert.ok(rival(claim).error)
  assert.ok(send({kind:'save',project,policy:defaultPolicy}).accepted)
  const reserved:string[]=[]
  let duplicate:string|undefined
  records.agents!.onTiming=e=>{
    if(e.stage==='reserved') {
      reserved.push(e.attempt)
      duplicate=rival(claim).error
    }
  }
  const receipt=send(claim)
  assert.ok(receipt.accepted,receipt.error)
  assert.equal(receipt.target,job)
  assert.deepEqual(reserved,[receipt.attempt])
  assert.match(duplicate??'',/领取条件已变化/)
  assert.ok(rival(claim).error)
  t.mock.timers.tick(3000)
  await t.waitFor(()=>assert.equal(row(job).state,'ended'),{timeout:5000})
  assert.equal(row(job).attempt,receipt.attempt)
  assert.equal(calls.filter(run=>run.permission!=='read'&&run.prompt.includes('本轮职责：主力开发')).length,1)
  assert.deepEqual(send(query).offers,[])
})

test('E02 成员队列与主动发现返回同一票，暂停恢复淘汰旧票，迟到与重复结算只记本次',async t=>{
  const {start,send,row,project,calls,records,restart}=desk(t,async run=>{
    if(calls.length<3) {
      await run.ask({title:'核对',detail:'等待',options:['拒绝']})
      if(run.signal.aborted)throw Object.assign(Error('核停'),{code:'TURN_STOPPED'})
    }
    run.tokens(7)
    run.tokens(7)
    run.text('本次完成')
    run.text('本次完成')
  })
  const first=start('@Codex 分析入口')
  await t.waitFor(()=>assert.equal(row(first).approvals.length,1))
  const job=start('继续检查',{taskId:first})
  assert.ok(send({kind:'answer',job:first,approval:row(first).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.equal(row(first).state,'ended'))
  const query={kind:'offers',role:'analysis',project} as const
  const board=()=>send({kind:'list',members:true}).view!.tasks!.find(task=>task.id===first)!.offer
  const [old]=send(query).offers!
  assert.deepEqual(board(),old)
  for(let i=0;i<2;i++) {
    const previous=board()!
    assert.ok(send({kind:'control',job,action:'pause'}).accepted)
    assert.equal(board(),undefined)
    assert.ok(send({kind:'control',job,action:'resume'}).accepted)
    assert.ok(send({kind:'claim',offer:previous}).error)
  }
  const prior=send({kind:'claim',offer:board()!})
  assert.ok(prior.accepted,prior.error)
  await t.waitFor(()=>assert.equal(row(job).approvals.length,1))
  const former=calls[1]
  assert.ok(send({kind:'control',job,action:'pause'}).accepted)
  await t.waitFor(()=>assert.equal(row(job).state,'paused'))
  assert.ok(send({kind:'control',job,action:'resume'}).accepted)
  const offer=board()!
  assert.equal(offer.attempt,prior.attempt)
  const settled:string[]=[]
  records.agents!.onTiming=e=>{if(e.stage==='settled')settled.push(e.attempt)}
  const current=send({kind:'claim',offer})
  assert.ok(current.accepted,current.error)
  assert.notEqual(current.attempt,prior.attempt)
  former.tokens(125)
  former.text('过期结果')
  await t.waitFor(()=>assert.equal(row(job).state,'ended'))
  calls[2].tokens(100)
  calls[2].text('追加结算')
  await restart()
  assert.deepEqual(settled,[current.attempt])
  assert.equal(row(job).output,'本次完成')
  assert.equal(row(job).tokens,7)
  assert.deepEqual(send({kind:'trace',job}).traces!.map(trace=>trace.attempt),[prior.attempt,current.attempt])
  assert.ok(send({kind:'claim',offer}).error)
})

test('E02 核实过的前序同号同终态换了尝试，后继须再次核实',async t=>{
  const {start,send,row,project,records,calls}=desk(t,async run=>{
    await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    throw Object.assign(Error('前序失败'),{code:'TURN_FAILED'})
  })
  const first=start('@Codex 分析入口')
  await t.waitFor(()=>assert.equal(row(first).approvals.length,1))
  const next=start('继续检查',{taskId:first})
  assert.ok(send({kind:'answer',job:first,approval:row(first).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.equal(row(first).state,'failed'))
  t.mock.timers.tick(1000)
  assert.ok(send({kind:'control',job:next,action:'resume'}).accepted)
  const query={kind:'offers',role:'analysis',project} as const
  const [offer]=send(query).offers!
  assert.ok(offer)
  // 模拟旧窗口核实后，队列恢复了同一执行回合的另一次失败。
  records.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.attempt',?) WHERE id=?").run(randomUUID(),first)
  assert.ok(send({kind:'claim',offer}).error)
  assert.deepEqual(send(query).offers,[])
  t.mock.timers.tick(1000)
  assert.equal(row(next).state,'paused')
  assert.equal(calls.length,1)
})

test('E02 已有阶段终态时迟到回执不能替换原档案或结算冲突为成功，重启保占',async t=>{
  const {start,send,row,records,calls,restart,project}=desk(t,async run=>{
    await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    run.text('迟到的另一份结果')
  })
  const job=start('@Codex 分析入口')
  await t.waitFor(()=>assert.equal(row(job).approvals.length,1))
  const [trace]=send({kind:'trace',job}).traces!
  // 模拟原终态已入库，但派发者尚未处理完对应的完成通知。
  const sealed={...trace,finished:Date.now(),reply:'原回执',tokens:0}
  records.db.prepare('UPDATE local_projects.agent_traces SET body=? WHERE job=? AND id=?').run(JSON.stringify(sealed),job,trace.id)
  const next=start('继续核对',{taskId:job})
  assert.ok(send({kind:'answer',job,approval:row(job).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.notEqual(row(job).state,'running'))
  assert.deepEqual(send({kind:'trace',job}).traces,[sealed])
  assert.equal(row(job).state,'interrupted')
  await restart()
  t.mock.timers.tick(60000)
  assert.equal(send({kind:'list'}).view!.held,1)
  assert.equal(row(next).state,'paused')
  assert.deepEqual(send({kind:'offers',project,role:'analysis'}).offers,[])
  assert.equal(calls.length,1)
})

test('E02 相同阶段回执再到只结算一次，保留原完成时刻和用量',async t=>{
  const {start,send,row,records,restart}=desk(t,async run=>{
    await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    run.tokens(7)
    run.text('已完成')
  })
  const job=start('@Codex 分析入口')
  await t.waitFor(()=>assert.equal(row(job).approvals.length,1))
  const [trace]=send({kind:'trace',job}).traces!
  const sealed={...trace,finished:trace.created+1,reply:'已完成',tokens:7}
  records.db.prepare('UPDATE local_projects.agent_traces SET body=? WHERE job=? AND id=?').run(JSON.stringify(sealed),job,trace.id)
  assert.ok(send({kind:'answer',job,approval:row(job).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.equal(row(job).state,'ended'))
  await restart()
  assert.deepEqual(send({kind:'trace',job}).traces,[sealed])
  assert.equal(row(job).tokens,7)
  assert.equal(send({kind:'list'}).view!.total,1)
})

test('E02 两位成员竞争最后一席，失联重启跨项目保占阻止补派',async t=>{
  const {start,send,row,project,other,restart,calls}=desk(t,async run=>{
    if(calls.length<=2) {
      await run.ask({title:'核对',detail:'等待',options:['拒绝']})
      return run.text('[PASS] 核对完成')
    }
    throw Object.assign(Error('失联'),{code:'OUTCOME_UNKNOWN',reason:'pipe'})
  })
  const a=start('@Codex 分析入口')
  const b=start('@Codex 复核入口',{project:other})
  await t.waitFor(()=>assert.ok(row(a).approvals.length&&row(b).approvals.length))
  const next=start('继续分析',{taskId:a})
  const last=start('继续复核',{project:other,taskId:b})
  assert.ok(send({kind:'concurrency',limit:1,expected:8}).accepted)
  for(const job of [a,b]) {
    assert.ok(send({kind:'answer',job,approval:row(job).approvals[0].id,value:'拒绝'}).accepted)
    await t.waitFor(()=>assert.equal(row(job).state,'ended'))
  }
  const [analysis]=send({kind:'offers',project,role:'analysis'}).offers!
  const [review]=send({kind:'offers',project:other,role:'review'}).offers!
  assert.equal(analysis.job,next)
  assert.equal(review.job,last)
  const receipt=send({kind:'claim',offer:analysis})
  assert.ok(receipt.accepted,receipt.error)
  assert.ok(send({kind:'claim',offer:review}).error)
  await t.waitFor(()=>assert.equal(row(next).state,'interrupted'))
  await restart()
  t.mock.timers.tick(60000)
  const view=send({kind:'list',members:true}).view!
  assert.equal(view.held,1)
  assert.equal(view.concurrency?.limit,1)
  assert.equal(row(next).attempt,receipt.attempt)
  assert.equal(row(last).state,'queued')
  assert.ok(!view.tasks!.some(task=>task.offer))
  assert.ok(send({kind:'claim',offer:review}).error)
  assert.equal(calls.length,3)
})

test('E02 领取后版本变动，定时写进度也不能恢复旧尝试的回执资格',async t=>{
  const {start,send,row,records,calls,restart}=desk(t,async run=>{
    await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    run.text('旧尝试')
  })
  const job=start('@Codex 分析入口')
  await t.waitFor(()=>assert.equal(row(job).approvals.length,1))
  const run=calls[0]
  run.text('未完成的流式结果')
  records.db.prepare("UPDATE local_projects.jobs SET body=json_set(body,'$.confirmedPlan.version',2,'$.output','新版现场') WHERE id=?").run(job)
  assert.equal(run.valid(),false)
  t.mock.timers.tick(2000)
  assert.equal(run.valid(),false)
  await restart()
  assert.equal(row(job).state,'interrupted')
  assert.equal(row(job).output,'新版现场')
  assert.equal(send({kind:'list'}).view!.held,1)
})

test('E02 总管已派只读工作重开后若项目解绑再关联，旧分工不可见也不能自动领取',async t=>{
  const {start,send,row,project,records,calls,restart}=desk(t,async run=>{
    if(run.manager)return run.text('核对入口。\n```oncue\n{"tasks":[{"project":1,"request":"请分析登录入口"}]}\n```')
    await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    run.text('已核对')
  })
  const lead=start('请分析 alpha 登录入口',{project:'manager',role:'auto',plan:true,managerScope:{projects:[{project,revision:0}],results:false}})
  await t.waitFor(()=>assert.equal(row(lead).state,'ended'))
  const assignment=row(lead).assignments![0].id
  const blocker=start('@Codex 分析占用样本',{fresh:true})
  await t.waitFor(()=>assert.equal(row(blocker).approvals.length,1))
  assert.ok(send({kind:'dispatch',job:lead,assignment}).accepted)
  assert.ok(send({kind:'answer',job:blocker,approval:row(blocker).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.equal(row(blocker).state,'ended'))
  const query={kind:'offers',role:'analysis',project} as const
  const [offer]=send(query).offers!
  assert.equal(offer.job,assignment)
  const {scopeId,botId}=records.identity()
  const path=row(assignment).cwd
  const reopened=await restart()
  // 正常窗口会拦截占用中的移除。用临时库的项目入口模拟重开时遇到已变更的关联。
  reopened.projects!.remove({scopeId,chatId:project})
  assert.equal(reopened.projects!.add(scopeId,botId,path),project)
  assert.deepEqual(send(query).offers,[])
  assert.ok(send({kind:'claim',offer}).error)
  t.mock.timers.tick(2000)
  assert.equal(row(assignment).state,'paused')
  assert.equal(calls.length,2)
})

test('E02 任务主记录丢失后撤下领取票，旧票和自动调度都不能启动孤立回合',async t=>{
  const {start,send,row,project,records,calls}=desk(t,async run=>{
    await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    run.text('已核对')
  })
  const first=start('@Codex 分析入口')
  await t.waitFor(()=>assert.equal(row(first).approvals.length,1))
  const next=start('继续分析',{taskId:first})
  assert.ok(send({kind:'answer',job:first,approval:row(first).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.equal(row(first).state,'ended'))
  const query={kind:'offers',project,role:'analysis'} as const
  const [offer]=send(query).offers!
  assert.equal(offer.job,next)
  records.db.prepare('DELETE FROM local_projects.agent_tasks WHERE id=?').run(first)
  assert.deepEqual(send(query).offers,[])
  assert.ok(send({kind:'claim',offer}).error)
  t.mock.timers.tick(3000)
  assert.equal(row(next).state,'queued')
  assert.equal(row(next).attempt,undefined)
  assert.equal(calls.length,1)
})

test('E02 前序的队列索引缺失时不能把后继当作首轮领取',async t=>{
  const {start,send,row,project,records,calls}=desk(t,async run=>{
    await run.ask({title:'等待',detail:'核对',options:['拒绝']})
    throw Object.assign(Error('失败'),{code:'TURN_FAILED'})
  })
  const first=start('@Codex 分析入口')
  await t.waitFor(()=>assert.equal(row(first).approvals.length,1))
  const next=start('继续分析',{taskId:first})
  assert.ok(send({kind:'answer',job:first,approval:row(first).approvals[0].id,value:'拒绝'}).accepted)
  await t.waitFor(()=>assert.equal(row(first).state,'failed'))
  records.db.prepare('DELETE FROM local_projects.agent_runs WHERE seq=(SELECT seq FROM local_projects.jobs WHERE id=?)').run(first)
  assert.deepEqual(send({kind:'offers',project,role:'analysis'}).offers,[])
  t.mock.timers.tick(3000)
  assert.equal(row(next).state,'paused')
  assert.equal(calls.length,1)
})
